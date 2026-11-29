import { PGlite } from "@electric-sql/pglite";
import { readdir, readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { migrate, type Db } from "../src/db";
import { EntitlementService, PRODUCTS } from "../src/entitlements";

it("038 and 039 upgrade 567e1e4 additively without rewriting purchases, trials, admissions or ledger rows", async () => {
  const lite = new PGlite(), db: Db = { query: (q, p) => lite.query(q, p) as never, exec: q => lite.exec(q) };
  try {
    const dir = new URL("../sql/", import.meta.url);
    await db.exec("create table schema_migrations(id text primary key,applied_at timestamptz not null default now())");
    for (const file of (await readdir(dir)).filter(f => /^\d+_.*\.sql$/.test(f) && f < "038").sort()) {
      await db.exec(await readFile(new URL(file, dir), "utf8")); await db.query("insert into schema_migrations(id)values($1)", [file]);
    }
    const [trial, paid] = (await db.query<{ id: string }>("insert into users(email)values('trial@fixture.invalid'),('paid@fixture.invalid')returning id")).rows.map(r => r.id);
    const service = new EntitlementService(db, { enabled: true }); await service.startTrial(trial!, "web");
    await service.admit(trial!, "hunt", "migration_fixture_1", "a".repeat(64));
    await db.query("select entitlement_apply_event($1,'ios','fixture-original','fixture-event','fixture-original',$2,'active',clock_timestamp()+interval '1 month',clock_timestamp(),false,null,null,null)", [paid, PRODUCTS.monthly]);
    await db.query("insert into spend_ledger(user_id,model,kind,cost_usd,tier)values($1,'claude-fixture','fixture',.01,'trial')", [trial]);
    const before = await Promise.all(["entitlements", "entitlement_purchases", "entitlement_events", "entitlement_hunts", "spend_ledger"].map(async table => (await db.query(`select * from ${table} order by 1`)).rows));
    expect(await migrate(db)).toEqual(["038_web_billing.sql", "039_web_refund_state.sql"]);
    const after = await Promise.all(["entitlements", "entitlement_purchases", "entitlement_events", "entitlement_hunts", "spend_ledger"].map(async table => (await db.query(`select * from ${table} order by 1`)).rows.map(row => { const { web_refunded_until: _, ...old } = row; return old; })));
    expect(after).toEqual(before); expect(await migrate(db)).toEqual([]);
  } finally { await lite.close(); }
});
