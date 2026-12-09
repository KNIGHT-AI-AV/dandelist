import { PGlite } from "@electric-sql/pglite";
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { migrate, type Db } from "../src/db";
import { ensureSantaUser, SANTA_USER_ID } from "../src/santa";

// Production 2026-12-09: a Rolex research found no price; typing the same wish again within a day replayed that empty
// answer from the cache in 19 s, with no new research. A research that found nothing to price is never reused.
let db: Db;
beforeAll(async () => {
  const pg = new PGlite();
  db = { query: (sql: string, params?: unknown[]) => pg.query(sql, params), exec: (sql: string) => pg.exec(sql) } as unknown as Db;
  await migrate(db);
  await ensureSantaUser(db);
});

const since = "2026-12-08T00:00:00Z";
async function done(key: string, worth: string, result: unknown) {
  await db.query(
    "insert into agent_runs (id, user_id, cache_key, status, draft, answers, steps, result, cost_usd, created_at, updated_at, intent_key) values ($1,$2,$3,'done',$4::jsonb,'[]'::jsonb,'[]'::jsonb,$5::jsonb,0,$6,$6,$7)",
    [randomUUID(), SANTA_USER_ID, key, JSON.stringify({ title: "Rolex Cosmograph Daytona", kind: "buy", worth }), JSON.stringify(result), "2026-12-09T13:23:00Z", key],
  );
}
const reuse = async (key: string) =>
  (await db.query<{ cache_key: string }>("select cache_key from agent_reusable_run($1,$2,$3,$4,$5,$6,$7)", [SANTA_USER_ID, key, null, false, since, "none", since])).rows[0]?.cache_key;

describe("research reuse", () => {
  it("never replays a research that found no price", async () => {
    await done("empty", "priced", { options: [], questions: [] });
    expect(await reuse("empty")).toBeUndefined();
  });

  it("replays one that found prices, and a money or priceless answer that needs none", async () => {
    await done("priced", "priced", { options: [{ label: "New", upfront: { amount: 6000000 } }] });
    await done("priceless", "priceless", { options: [], line: "Some things are not for sale." });
    expect(await reuse("priced")).toBe("priced");
    expect(await reuse("priceless")).toBe("priceless");
  });
});
