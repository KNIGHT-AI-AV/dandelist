import { PGlite } from "@electric-sql/pglite";
import { readdir, readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { migrate, type Db } from "../src/db";
import { EntitlementService, PRODUCTS } from "../src/entitlements";

it.each(["038","040"])("migrations from %s upgrade additively without rewriting purchases, trials, admissions or ledger rows", async first => {
  const lite = new PGlite(), db: Db = { query: (q, p) => lite.query(q, p) as never, exec: q => lite.exec(q) };
  try {
    const dir = new URL("../sql/", import.meta.url);
    await db.exec("create table schema_migrations(id text primary key,applied_at timestamptz not null default now())");
    for (const file of (await readdir(dir)).filter(f => /^\d+_.*\.sql$/.test(f) && f < first).sort()) {
      await db.exec(await readFile(new URL(file, dir), "utf8")); await db.query("insert into schema_migrations(id)values($1)", [file]);
    }
    const [trial, paid] = (await db.query<{ id: string }>("insert into users(email)values('trial@fixture.invalid'),('paid@fixture.invalid')returning id")).rows.map(r => r.id);
    const service = new EntitlementService(db, { enabled: true }); await service.startTrial(trial!, "web");
    await service.admit(trial!, "hunt", "migration_fixture_1", "a".repeat(64));
    await db.query("select entitlement_apply_event($1,'ios','fixture-original','fixture-event','fixture-original',$2,'active',clock_timestamp()+interval '1 month',clock_timestamp(),false,null,null,null)", [paid, PRODUCTS.monthly]);
    await db.query("insert into spend_ledger(user_id,model,kind,cost_usd,tier)values($1,'claude-fixture','fixture',.01,'trial')", [trial]);
    const before = await Promise.all(["entitlements", "entitlement_purchases", "entitlement_events", "entitlement_hunts", "spend_ledger"].map(async table => (await db.query(`select * from ${table} order by 1`)).rows));
    expect(await migrate(db)).toEqual([...(first==="038"?["038_web_billing.sql", "039_web_refund_state.sql"]:[]),"040_pick_day.sql","041_upsell_events.sql","043_native_purchase_recovery.sql","044_agent_run_claim.sql"]);
    const after = await Promise.all(["entitlements", "entitlement_purchases", "entitlement_events", "entitlement_hunts", "spend_ledger"].map(async table => (await db.query(`select * from ${table} order by 1`)).rows.map(row => {
      const {pick_day,upsell_renewals,upsell_paid,...old}=row;
      if(table==="entitlement_hunts")expect(pick_day).toBeNull();
      if(table==="entitlement_purchases"){expect(upsell_renewals).toBe(0);expect(upsell_paid).toBe(false);}
      if(first==="038")delete old.web_refunded_until;return old;
    })));
    expect(after).toEqual(before); expect(await migrate(db)).toEqual([]);
  } finally { await lite.close(); }
});

it("replays migration 044 after a crash before recording it and keeps old research SQL compatible", async () => {
  const lite = new PGlite(), db: Db = { query: (q, p) => lite.query(q, p) as never, exec: q => lite.exec(q) };
  try {
    await migrate(db);
    const file = "044_agent_run_claim.sql";
    await db.query("delete from schema_migrations where id=$1", [file]);
    const applied = await Promise.all([migrate(db), migrate(db)]);
    expect(applied.flat()).toEqual([file]);
    expect(await migrate(db)).toEqual([]);

    const user = (await db.query<{ id: string }>("insert into users(email) values('legacy@fixture.invalid') returning id")).rows[0]!.id;
    const row = (await db.query<{ id: string }>(`insert into agent_runs(user_id, cache_key, draft, answers, created_at, updated_at)
      select $1, $2, $3::jsonb, '[]'::jsonb, $4, $4 where (select count(*) from agent_runs where user_id=$1 and created_at > $5) < 40
      returning id`, [user, "legacy-cache", JSON.stringify({ kind: "do" }), "2026-11-30T01:00Z", "2026-11-29T01:00Z"])).rows[0]!;
    await db.query("update agent_runs set status='done', result=$1::jsonb, updated_at=$2 where id=$3", [JSON.stringify({ options: [] }), "2026-11-30T01:01Z", row.id]);
    expect((await db.query("select id, status, intent_key from agent_runs where id=$1 and user_id=$2", [row.id, user])).rows)
      .toEqual([{ id: row.id, status: "done", intent_key: null }]);
    expect((await db.query("select id from agent_reusable_run($1,$2,$3,$4,$5,$6,$7)",
      [user, "current-cache", "legacy-cache", false, "2026-11-29T01:00Z", "intent", "2026-11-30T00:59Z"])).rows).toEqual([{ id: row.id }]);
  } finally { await lite.close(); }
});
