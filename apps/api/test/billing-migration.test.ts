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
    await db.query("insert into user_identities(provider,subject,user_id,email,name) values('apple','migration-apple-subject',$1,'paid@fixture.invalid','Fixture')", [paid]);
    const tables = ["entitlements", "entitlement_purchases", "entitlement_events", "entitlement_hunts", "spend_ledger", "user_identities"];
    const before = await Promise.all(tables.map(async table => (await db.query(`select * from ${table} order by 1`)).rows));
    expect(await migrate(db)).toEqual([...(first==="038"?["038_web_billing.sql", "039_web_refund_state.sql"]:[]),"040_pick_day.sql","041_upsell_events.sql","042_apple_refresh_token.sql","043_native_purchase_recovery.sql"]);
    const after = await Promise.all(tables.map(async table => (await db.query(`select * from ${table} order by 1`)).rows.map(row => {
      const {pick_day,upsell_renewals,upsell_paid,apple_refresh_token_encrypted,...old}=row;
      if(table==="user_identities")expect(apple_refresh_token_encrypted).toBeNull();
      if(table==="entitlement_hunts")expect(pick_day).toBeNull();
      if(table==="entitlement_purchases"){expect(upsell_renewals).toBe(0);expect(upsell_paid).toBe(false);}
      if(first==="038")delete old.web_refunded_until;return old;
    })));
    expect(after).toEqual(before); expect(await migrate(db)).toEqual([]);
  } finally { await lite.close(); }
});
