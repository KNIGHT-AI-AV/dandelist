import { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";
import { accepted } from "./consent-helper";
import { ADMIN_DIGESTS, adminDigest, issueOf } from "../src/admin";
import { createApp } from "../src/app";
import { migrate, type Db } from "../src/db";
import { memoryMediaStore } from "../src/media-store";
import { reserve, settle } from "../src/spend-reservations";
import { fixturePolicy } from "./fixture-app";

it("MG0177 admin read exposes current UTC-month spend, attested ceiling and percent with membership off",async()=>{
  const owner=await signIn(OWNER),policy=fixturePolicy(now);
  const at=new Date((await db.query<{at:string}>("select statement_timestamp() as at")).rows[0]!.at),monthStart=new Date(Date.UTC(at.getUTCFullYear(),at.getUTCMonth(),1)).toISOString();policy.limits.monthlyUsd=25;policy.limits.dailyUsd=.8;policy.limits.callUsd=.05;
  Object.assign(policy.funding,{paymentMethodOnFile:false,workspaceMonthlyCapUsd:25,keyExpiresAtMs:now.getTime()+3600000});
  app=createApp({db,mailer:{sendCode:async()=>{}},jwtSecret:"test-secret-that-is-at-least-32-chars-long",codePepper:PEPPER,now:()=>now,webOrigins:[],admins:new Set([adminDigest(OWNER,PEPPER)]),entitlementsEnabled:false,inference:{policy}});
  await db.query("insert into spend_ledger(model,kind,cost_usd,created_at)values('claude-test','fixture',20,$1),('claude-test','old',50,$2),('muse-spark','other',50,$1)",[at.toISOString(),new Date(Date.parse(monthStart)-1).toISOString()]);
  const response=await call("/admin/inference-readiness",owner.token);expect(response.status).toBe(200);
  expect((await response.json() as Json).claude.month).toEqual({monthStart,spendUsd:20,ceilingUsd:25,percent:80});
  expect((await db.query("select * from inference_month_warnings")).rows).toHaveLength(0);
});

/** GET /admin/*: the owner's read-only view of use, accounts and issues (src/admin.ts); a 404 to anyone else. */
let db: Db;
let mail: { to: string; code: string }[];
let app: ReturnType<typeof createApp>;
let now: Date;
type Json = Record<string, any>;
type Deps = Parameters<typeof createApp>[0];

const OWNER = "owner@example.com";
const PEPPER = "test-pepper-16-chars";
const store = memoryMediaStore("https://api.test/media");
const make = (admins?: ReadonlySet<string>, cohortExcludedEmails: string[] = [OWNER]) =>
  createApp({
    db,
    mailer: { sendCode: async (to: string, code: string) => void mail.push({ to, code }) },
    jwtSecret: "test-secret-that-is-at-least-32-chars-long",
    codePepper: PEPPER,
    now: () => now,
    webOrigins: [],
    spendCaps: { dailyUsd: 10, totalUsd: 120 },
    media: { store, cutoutsPerDay: 0, imagesPerDay: 0 },
    oauth: { apiUrl: "https://api.test", production: false },
    admins,
    cohortExcludedEmails,
  } as Deps);

beforeEach(async () => {
  const pg = new PGlite();
  db = { query: (t, p) => pg.query(t, p) as never, exec: (s) => pg.exec(s) };
  await migrate(db);
  mail = [];
  now = new Date("2026-11-02T06:00:00Z");
  app = make(new Set([adminDigest(OWNER, PEPPER)]));
});

const call = (path: string, token: string | null) => app.request(path, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
async function signIn(email: string) {
  const post = (path: string, body: unknown) => app.request(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  await post("/auth/email/start", { email });
  const body = (await (await post("/auth/email/verify", { email, code: mail.at(-1)!.code })).json()) as { accessToken: string; user: { id: string } };
  await accepted(app, body.accessToken);
  return { token: body.accessToken, id: body.user.id };
}
const spend = (userId: string | null, kind: string, usd: number, at: string, tokens = [1000, 200]) =>
  db.query("insert into spend_ledger (user_id, model, kind, input_tokens, output_tokens, searches, cost_usd, created_at) values ($1, 'muse-spark-1.3', $2, $3, $4, 1, $5, $6)", [userId, kind, tokens[0], tokens[1], usd, at]);

describe("the admin view", () => {
  it("is the plain 404 of a missing path to everyone but the owner: signed out, a bad token, or any other account", async () => {
    const other = await signIn("ada@example.com");
    const missing = await app.request("/no-such-path");
    for (const path of ["/admin/usage", "/admin/accounts", "/admin/issues", "/admin/inference-readiness", "/admin/cohorts"]) {
      for (const res of [await call(path, null), await call(path, "not-a-token"), await call(path, other.token)]) {
        expect(res.status).toBe(404);
        expect(await res.text()).toBe(await missing.clone().text());
      }
    }
    const owner = await signIn(OWNER);
    expect((await call("/admin/usage", owner.token)).status).toBe(200);
  });

  it("matches the owner's address whatever its case or spaces, keyed so a guess can't be checked without the pepper", async () => {
    expect(adminDigest("  Owner@Example.COM ", PEPPER)).toBe(adminDigest(OWNER, PEPPER));
    expect(adminDigest(OWNER, "another-pepper-16")).not.toBe(adminDigest(OWNER, PEPPER));
    // Its own prefix: never the plain HMAC the same pepper gives an agent key of the same text.
    expect(adminDigest(OWNER, PEPPER)).not.toBe((await import("node:crypto")).createHmac("sha256", PEPPER).update(OWNER).digest("hex"));
    for (const h of ADMIN_DIGESTS) expect(h).toMatch(/^[0-9a-f]{64}$/);
    const owner = await signIn("OWNER@example.com");
    expect((await call("/admin/accounts", owner.token)).status).toBe(200);
  });

  it("is never cached and asks not to be indexed", async () => {
    const owner = await signIn(OWNER);
    const res = await call("/admin/usage", owner.token);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-robots-tag")).toBe("noindex");
  });

  it("reports mature UTC cohorts and tier-tagged costs without identities, content or internal test accounts", async () => {
    now = new Date("2027-01-04T00:01:00Z");
    const owner = await signIn(OWNER);
    app = make(new Set([adminDigest(OWNER, PEPPER)]), [OWNER, "test-cohort@example.com", "judge-cohort@example.com"]);
    await db.exec("set timezone = 'Pacific/Honolulu'");
    const day = 86_400_000;
    const insert = async (email: string, signup: string, accepts: boolean, team = false) => {
      const { rows } = await db.query<{ id: string }>(`
        insert into users(email, created_at, ai_consent_version, ai_consent_at, team)
        values ($1, $2, $3, $4, $5) returning id
      `, [email, signup, accepts ? 2 : null, accepts ? signup : null, team]);
      return rows[0]!.id;
    };
    const addWish = async (id: string, signup: string, early: number, late: number, price?: unknown) => {
      const at = (offset: number) => new Date(Date.parse(signup) + day * offset).toISOString();
      await db.query(`
        insert into wishes(user_id,name,kind,created_at,updated_at,note_updated_at,details)
        values ($1,'Private fixture wish','buy',$2,$3,$4,$5)
      `, [id, at(0), at(late || early), early && late ? at(early) : null, JSON.stringify({ agent: price })]);
    };
    const spendFor = (id: string, tier: string | null, cost: number, kind = "test") =>
      db.query(`
        insert into spend_ledger(user_id, model, kind, cost_usd, created_at, tier)
        values ($1, 'claude-test', $2, $3, '2026-12-10T12:00:00Z', $4)
      `, [id, kind, cost, tier]);

    const sunday = "2026-11-29T23:50:00Z";
    for (let i = 0; i < 20; i++) {
      const id = await insert(`regular-${i}@example.com`, sunday, true);
      // Full four-way partition. Day 35 for Sunday signups ends immediately before the Monday cutoff.
      const early = i < 5 ? 7 : i < 10 ? 14 : 15;
      const late = i < 5 ? 35 : i < 10 ? 36 : i < 15 ? 22 : 0;
      await addWish(id, sunday, early, late, {
        status: i < 5 ? "verified" : i < 10 ? "estimate" : "verified",
        checkedAt: i < 5 ? "2026-11-29T23:50:00Z" : i < 10 ? "2026-11-29" : "2026-11-31T23:50:00Z",
        url: "https://example.com/private",
      });
      if (i === 0) await addWish(id, sunday, 7, 35);
      if (i < 5) {
        await spendFor(id, "free", .02, i === 0 ? "test:unconfirmed" : "test");
        await spendFor(id, null, 10);
        await spendFor(id, "member", 10);
        await db.query("insert into agent_runs(user_id, cache_key, draft, created_at) values ($1,'private','{}',$2)", [id, sunday]);
      }
    }
    const monday = "2026-11-16T00:00:00Z";
    for (let i = 0; i < 16; i++) {
      const id = await insert(`partition-${i}@example.com`, monday, false);
      await addWish(id, monday, i < 6 ? 7 : 0, i === 0 || (i > 5 && i < 11) ? 35 : 0);
    }
    for (let i = 0; i < 5; i++) await insert(`no-wish-${i}@example.com`, sunday, true);
    for (let i = 0; i < 5; i++) {
      const id = await insert(`immature-${i}@example.com`, "2026-12-01T00:00:00Z", false);
      await addWish(id, "2026-12-01T00:00:00Z", 7, 22);
    }
    for (const email of ["test-cohort@example.com", "judge-cohort@example.com", "team@example.com", "staff-ledger@example.com", "staff-source@example.com"]) {
      const id = await insert(email, sunday, true, email.startsWith("team"));
      await addWish(id, sunday, 7, 35, { status: "verified", checkedAt: "2026-11-29" });
      await spendFor(id, "free", 10);
      if (email.startsWith("staff-ledger")) await spendFor(id, "staff", 10);
      if (email.startsWith("staff-source")) await db.query("insert into entitlement_staff_sources values ($1,'judge')", [id]);
    }
    await db.query("update users set created_at=$1, ai_consent_at=$1 where id=$2", [sunday, owner.id]);
    await addWish(owner.id, sunday, 7, 35, { status: "verified", checkedAt: "2026-11-29" });
    await spendFor(owner.id, "free", 10);

    await db.exec("begin read only");
    const response = await call("/admin/cohorts?from=1970-01-01&exclude=regular-0", owner.token);
    await db.exec("rollback");
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-robots-tag")).toBe("noindex");
    const output = await response.text();
    expect(output).not.toMatch(/@example|Private fixture wish|https:|staff-source/);
    const report = JSON.parse(output);
    const share = (numerator: number, denominator: number) => ({ status: "available", numerator, denominator, ratio: numerator / denominator });
    const hidden = { status: "unavailable_or_suppressed" };
    expect(report.throughExclusiveUtc).toBe("2027-01-04T00:00:00.000Z");
    expect(report.accounts.count).toBe(46);
    expect(report.currentAiNotice.acceptance).toEqual(share(25, 46));
    expect(report.currentAiNotice.historicalAcceptance.status).toBe("unavailable");
    expect(report.survivingWishAmongAccepted).toEqual(share(20, 25));
    expect(report.runsPerActivatedAccount).toMatchObject({ activatedAccounts: 20, recordedRuns: 5, average: .25 });
    expect(report.returnToSavedWish.status).toBe("unavailable");
    expect(report.recordedEditsBySignupWeek.slice(0, 2)).toEqual([
      { signupWeekStartUtc: "2026-11-23", days7to14: share(10, 20), days22to35: share(10, 20) },
      { signupWeekStartUtc: "2026-11-16", days7to14: hidden, days22to35: hidden },
    ]);
    expect(report.savedAgentPrices.verified).toEqual(share(5, 10));
    expect(report.aiCostPerActiveFreeAccount.status).toBe("unavailable");
    expect(report.recordedAiCostPerFreeAiAccount.recorded).toEqual({ status: "available", activeAccounts: 5, averageUsd: .02 });
  });

  it("does not disclose complement counts or whether a small cohort contains any accounts", async () => {
    now = new Date("2027-01-04T00:01:00Z");
    const owner = await signIn(OWNER);
    const empty = await (await call("/admin/cohorts", owner.token)).json();
    await db.query("insert into users(email,created_at) values ('below-cell@example.test','2026-11-25T11:00:00Z')");
    expect(await (await call("/admin/cohorts", owner.token)).json()).toEqual(empty);
    await db.query(`
      insert into users(email,created_at,ai_consent_version,ai_consent_at)
      select 'subtraction-' || value || '@example.test','2026-11-25T11:00:00Z',2,'2026-11-25T11:00:00Z'
      from generate_series(1, 5) value
    `);
    const report = await (await call("/admin/cohorts", owner.token)).json() as Json;
    expect(report.accounts).toEqual({ status: "available", count: 6 });
    expect(report.currentAiNotice.acceptance).toEqual({ status: "unavailable_or_suppressed" });
    expect(report.survivingWishAmongAccepted).toEqual({ status: "unavailable_or_suppressed" });
  });

  it("withholds the report when an existing admin identity is missing from the trusted roster", async () => {
    const owner = await signIn(OWNER);
    const secondOwner = "second-owner@example.com";
    const admins = new Set([adminDigest(OWNER, PEPPER), adminDigest(secondOwner, PEPPER)]);
    app = make(admins);
    const unavailable = await call("/admin/cohorts?exclude=second-owner%40example.com", owner.token);
    expect(unavailable.status).toBe(503);
    expect(unavailable.headers.get("cache-control")).toBe("no-store");
    expect(await unavailable.json()).toEqual({ status: "unavailable", reason: "The runtime exclusion roster is incomplete." });
    app = make(admins, [OWNER, secondOwner]);
    expect((await call("/admin/cohorts", owner.token)).status).toBe(200);
  });

  it("reads a real empty readiness baseline without granting permission to infer", async () => {
    const owner = await signIn(OWNER);
    const res = await call("/admin/inference-readiness", owner.token);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-robots-tag")).toBe("noindex");
    const body = await res.json() as Json;
    expect(body).toEqual({
      asOf: expect.any(String), utcDayStart: `${body.asOf.slice(0, 10)}T00:00:00.000Z`, currency: "USD",
      ledgerAudit: { reservationUnlinkedTotalCalls: 0, nonPilotModelTotalCalls: 0, ownerReservationUnlinkedTodayCalls: 0, ownerNonPilotModelTodayCalls: 0 },
      claude: {
        month:{monthStart:`${body.asOf.slice(0,7)}-01T00:00:00.000Z`,spendUsd:0,ceilingUsd:null,percent:null},
        poolTotalUsd: 0, ledgerTotalUsd: 0, ledgerTotalCalls: 0, ledgerTodayUsd: 0, ledgerTodayCalls: 0,
        ledgerTotalInputTokens: 0, ledgerTotalOutputTokens: 0, ledgerTotalSearches: 0,
        unconfirmedTotalUsd: 0, unconfirmedTotalCalls: 0, unconfirmedTodayUsd: 0, unconfirmedTodayCalls: 0,
        activeHolds: { count: 0, usd: 0 }, expiredHolds: { count: 0, usd: 0 },
      },
      owner: {
        ledgerTodayUsd: 0, ledgerTodayCalls: 0, unconfirmedTodayUsd: 0, unconfirmedTodayCalls: 0,
        ledgerTodayInputTokens: 0, ledgerTodayOutputTokens: 0, ledgerTodaySearches: 0,
        activeHolds: { count: 0, usd: 0 }, expiredHolds: { count: 0, usd: 0 }, savedNoteCount: 0,
      },
    });
  });

  it("counts the shared Claude pool, UTC-inclusive spend, unknown charges and holds without disclosing account content", async () => {
    const other = await signIn("ada@example.com");
    const owner = await signIn(OWNER);
    // Database UTC, independent of the connection timezone or the test auth clock.
    await db.exec("set timezone = 'Pacific/Honolulu'");
    const start = (await (await call("/admin/inference-readiness", owner.token)).json() as Json).utcDayStart as string;
    const yesterday = new Date(Date.parse(start) - 1).toISOString();
    for (const [userId, model, kind, usd, at, input, output, searches] of [
      [owner.id, "claude-haiku-5-5", "facts", .01, start, 11, 2, 1],
      [owner.id, "claude-haiku-5-5", "facts:unconfirmed", .05, start, 13, 3, 2],
      [owner.id, "claude-opus-5-5", "old:unconfirmed", .03, yesterday, 17, 5, 3],
      [other.id, "claude-haiku-5-5", "photo", .02, start, 19, 7, 4],
      [other.id, "claude-haiku-5-5", "photo:unconfirmed", .04, start, 23, 11, 5],
      [owner.id, "claude-opus-5-5", "legacy", .005, start, 29, 13, 6],
      [null, "claude-opus-5-5", "legacy", .07, yesterday, 31, 17, 7],
      [owner.id, "muse-spark-1.3", "old-meta", .9, start, 1000, 2000, 100],
      [owner.id, "apify:test", "tool", .8, start, 3000, 4000, 200],
    ]) {
      await db.query("insert into spend_ledger(user_id, model, kind, cost_usd, created_at, input_tokens, output_tokens, searches) values ($1,$2,$3,$4,$5,$6,$7,$8)", [userId, model, kind, usd, at, input, output, searches]);
    }
    for (const [userId, pool, usd, mineUsd, state, expired] of [
      [owner.id, "claude", .04, .02, "held", false],
      [other.id, "claude", .03, .01, "held", false],
      [null, "claude", .02, .005, "held", false],
      [owner.id, "claude", .06, .03, "held", true],
      [other.id, "claude", .07, .04, "expired", true],
      [owner.id, "claude", .08, .05, "released", false],
      [owner.id, "claude", .09, .06, "settled", false],
      [owner.id, "meta", .4, .2, "held", false],
    ]) {
      await db.query(`insert into spend_reservations(id, user_id, pool, usd, mine_usd, state, created_at, expires_at)
        values (gen_random_uuid(),$1,$2,$3,$4,$5,$6,statement_timestamp() + ($7::int * interval '1 hour'))`,
        [userId, pool, usd, mineUsd, state, yesterday, expired ? -1 : 1]);
    }
    await db.query(`update spend_ledger set reservation_id =
      (select id from spend_reservations where user_id = $1::text and pool = 'claude' and state = 'settled')
      where user_id = $1::uuid and kind = 'facts'`, [owner.id]);
    for (const [userId, note] of [[owner.id, "private-owner-note"], [owner.id, "second-private-note"], [owner.id, ""], [owner.id, null], [other.id, "private-other-note"]]) {
      await db.query("insert into wishes(user_id,name,kind,tier,note) values ($1,'private-wish-title','buy','nice',$2)", [userId, note]);
    }
    // No query parameter can select another person's ledger or notes.
    const body = await (await call(`/admin/inference-readiness?userId=${other.id}`, owner.token)).json() as Json;
    expect(body.utcDayStart).toBe(start);
    expect(body.ledgerAudit).toEqual({ reservationUnlinkedTotalCalls: 8, nonPilotModelTotalCalls: 5, ownerReservationUnlinkedTodayCalls: 4, ownerNonPilotModelTodayCalls: 3 });
    expect(body.claude).toEqual({
      month:{monthStart:`${body.asOf.slice(0,7)}-01T00:00:00.000Z`,spendUsd:start.slice(8,10)==="01"?.125:.225,ceilingUsd:null,percent:null},
      poolTotalUsd: .225, ledgerTotalUsd: .225, ledgerTotalCalls: 7, ledgerTodayUsd: .125, ledgerTodayCalls: 5,
      ledgerTotalInputTokens: 143, ledgerTotalOutputTokens: 58, ledgerTotalSearches: 28,
      unconfirmedTotalUsd: .12, unconfirmedTotalCalls: 3, unconfirmedTodayUsd: .09, unconfirmedTodayCalls: 2,
      activeHolds: { count: 3, usd: .09 }, expiredHolds: { count: 2, usd: .13 },
    });
    expect(body.owner).toEqual({
      ledgerTodayUsd: .065, ledgerTodayCalls: 3, unconfirmedTodayUsd: .05, unconfirmedTodayCalls: 1,
      ledgerTodayInputTokens: 53, ledgerTodayOutputTokens: 18, ledgerTodaySearches: 9,
      activeHolds: { count: 1, usd: .02 }, expiredHolds: { count: 1, usd: .03 }, savedNoteCount: 2,
    });
    for (const content of [owner.id, other.id, OWNER, "ada@example.com", "private-", "userId", "note:"]) expect(JSON.stringify(body)).not.toContain(content);
  });

  it("observes real reservation settlement once, includes unknown charges in spend, and cannot write even in a read-only transaction", async () => {
    const owner = await signIn(OWNER);
    const held = await reserve(db, { userId: owner.id, pool: "claude", usd: .05 });
    if (held === "slots") throw new Error("Unexpected fixture concurrency");
    const before = await (await call("/admin/inference-readiness", owner.token)).json() as Json;
    expect(before.claude.activeHolds).toEqual({ count: 1, usd: .05 });
    expect(before.claude.ledgerTotalUsd).toBe(0);
    await settle(db, held.id, owner.id, "facts:unconfirmed", { model: "claude-haiku-5-5", inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, searches: 0 }, .05, new Date(before.asOf));
    const confirmed = await reserve(db, { userId: owner.id, pool: "claude", usd: .05 });
    if (confirmed === "slots") throw new Error("Unexpected fixture concurrency");
    await settle(db, confirmed.id, owner.id, "facts", { model: "claude-haiku-5-5", inputTokens: 17, cachedInputTokens: 0, outputTokens: 5, searches: 2 }, .02, new Date(before.asOf));
    await db.exec("begin read only");
    try {
      const res = await call("/admin/inference-readiness", owner.token);
      expect(res.status).toBe(200);
      const body = await res.json() as Json;
      expect(body.claude).toMatchObject({ poolTotalUsd: .07, ledgerTotalUsd: .07, ledgerTotalCalls: 2, unconfirmedTotalUsd: .05, activeHolds: { count: 0, usd: 0 } });
      expect(body.owner).toMatchObject({ ledgerTodayUsd: .07, unconfirmedTodayUsd: .05, activeHolds: { count: 0, usd: 0 } });
      expect(body.ledgerAudit).toEqual({ reservationUnlinkedTotalCalls: 0, nonPilotModelTotalCalls: 0, ownerReservationUnlinkedTodayCalls: 0, ownerNonPilotModelTodayCalls: 0 });
      // Compare before/after counters without any model, credential or customer-content path.
      for (const [section, window] of [["claude", "Total"], ["owner", "Today"]] as const) {
        for (const [metric, delta] of [["InputTokens", 17], ["OutputTokens", 5], ["Searches", 2]] as const) {
          const field = `ledger${window}${metric}`;
          expect(body[section][field] - before[section][field]).toBe(delta);
        }
      }
      for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
        expect((await app.request("/admin/inference-readiness", { method, headers: { Authorization: `Bearer ${owner.token}` } })).status).toBe(404);
      }
    } finally {
      await db.exec("rollback");
    }
  });

  it("retains current-consent and live-session checks for the owner and the default admin allowlist", async () => {
    const owner = await signIn(OWNER);
    const path = "/admin/inference-readiness";
    for (const version of [null, 1, 3]) {
      await db.query("update users set ai_consent_version = $1 where id = $2", [version, owner.id]);
      const res = await call(path, owner.token);
      expect(res.status).toBe(404);
      expect(await res.text()).toBe("404 Not Found");
    }
    await accepted(app, owner.token);
    expect((await call(path, owner.token)).status).toBe(200);
    await db.query("update sessions set revoked_at = $1 where user_id = $2", [now.toISOString(), owner.id]);
    expect((await call(path, owner.token)).status).toBe(404);
    await db.query("update sessions set revoked_at = null, expires_at = $1 where user_id = $2", [new Date(now.getTime() - 1).toISOString(), owner.id]);
    expect((await call(path, owner.token)).status).toBe(404);
    const fresh = await signIn(OWNER);
    app = make();
    expect((await call(path, fresh.token)).status).toBe(404);
  });

  it("reports a missing pool total as unknown rather than inventing a zero baseline", async () => {
    const owner = await signIn(OWNER);
    await db.query("delete from spend_pool_totals where pool = 'claude'");
    const res = await call("/admin/inference-readiness", owner.token);
    expect(res.status).toBe(200);
    expect((await res.json() as Json).claude.poolTotalUsd).toBeNull();
    expect((await db.query("select 1 from spend_pool_totals where pool = 'claude'")).rows).toEqual([]);
  });

  it("shows model use by day and kind, with today's and all-time totals against the caps", async () => {
    const owner = await signIn(OWNER);
    await spend(null, "guest", 0.25, "2026-11-02T01:00:00Z");
    await spend(owner.id, "research", 0.1, "2026-11-02T02:00:00Z");
    await spend(owner.id, "research", 0.05, "2026-11-01T09:00:00Z");
    await spend(owner.id, "research", 9, "2026-10-01T09:00:00Z"); // outside the window, but in the all-time total
    const body = (await (await call("/admin/usage?days=2", owner.token)).json()) as Json;
    expect(body.from).toBe("2026-11-01");
    expect(body.days).toEqual([
      { day: "2026-11-02", kind: "guest", calls: 1, inputTokens: 1000, outputTokens: 200, searches: 1, usd: 0.25 },
      { day: "2026-11-02", kind: "research", calls: 1, inputTokens: 1000, outputTokens: 200, searches: 1, usd: 0.1 },
      { day: "2026-11-01", kind: "research", calls: 1, inputTokens: 1000, outputTokens: 200, searches: 1, usd: 0.05 },
    ]);
    expect(body.totals).toEqual({ todayUsd: 0.35, guestsTodayUsd: 0.25, totalUsd: 9.4, totalCalls: 4 });
    expect(body.caps).toEqual({ dailyUsd: 10, totalUsd: 120, guestDailyUsd: 6 });
  });

  it("counts Meta's totals on Meta's rows, as its caps do, and shows Claude's on a line of their own", async () => {
    app = createApp({
      db,
      mailer: { sendCode: async (to: string, code: string) => void mail.push({ to, code }) },
      jwtSecret: "test-secret-that-is-at-least-32-chars-long",
      codePepper: PEPPER,
      now: () => now,
      webOrigins: [],
      spendCaps: { dailyUsd: 10, totalUsd: 120 },
      claude: { apiKey: "k", dailyUsd: 5 },
      oauth: { apiUrl: "https://api.test", production: false },
      admins: new Set([adminDigest(OWNER, PEPPER)]),
    } as Deps);
    const owner = await signIn(OWNER);
    await spend(owner.id, "research", 0.1, "2026-11-02T02:00:00Z");
    const row = (userId: string | null, model: string, usd: number, at: string) =>
      db.query("insert into spend_ledger (user_id, model, kind, cost_usd, created_at) values ($1, $2, 'guest', $3, $4)", [userId, model, usd, at]);
    await row(null, "claude-opus-5-5", 0.5, "2026-11-02T03:00:00Z");
    await row(owner.id, "claude-opus-5-5", 0.25, "2026-11-01T03:00:00Z");
    await row(null, "apify:google-shopping", 0.02, "2026-11-02T03:00:00Z");
    const body = (await (await call("/admin/usage?days=2", owner.token)).json()) as Json;
    expect(body.totals).toEqual({ todayUsd: 0.1, guestsTodayUsd: 0, totalUsd: 0.1, totalCalls: 1 });
    expect(body.claude).toEqual({ todayUsd: 0.5, guestsTodayUsd: 0.5, totalUsd: 0.75, totalCalls: 2, dailyUsd: 5, guestDailyUsd: 3 });
  });

  it("lists every account with how it signs in, what it holds and its tokens, and signed-out visitors as one line", async () => {
    const ada = await signIn("ada@example.com");
    const owner = await signIn(OWNER);
    await db.query("insert into user_identities (provider, subject, user_id, email) values ('apple', 'sub-1', $1, 'ada@example.com')", [ada.id]);
    await app.request("/wishes", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${ada.token}` }, body: JSON.stringify({ name: "Leica Q3", kind: "buy", tier: "nice", upfrontCents: 699_500, recurring: [] }) });
    await spend(ada.id, "research", 0.2, "2026-11-01T09:00:00Z", [5000, 600]);
    await spend(ada.id, "dream", 0.1, "2026-10-20T09:00:00Z", [3000, 400]);
    await spend(null, "guest", 0.3, "2026-11-02T01:00:00Z", [2000, 100]);
    const body = (await (await call("/admin/accounts", owner.token)).json()) as Json;
    const a = body.accounts.find((x: Json) => x.email === "ada@example.com");
    expect(a).toMatchObject({ providers: ["apple"], wishes: 1, runs: 0, memories: 0, reports: 0, calls: 2, inputTokens: 8000, outputTokens: 1000, usdWeek: 0.2 });
    expect(a.usd).toBeCloseTo(0.3);
    expect(a.lastUsed).toBe("2026-11-01T09:00:00.000Z");
    expect(a.lastSignIn).toBeTruthy();
    expect(body.accounts.find((x: Json) => x.email === OWNER)).toMatchObject({ calls: 0, usd: 0, providers: [] });
    expect(body.guests).toMatchObject({ calls: 1, inputTokens: 2000, outputTokens: 100, usd: 0.3, usdWeek: 0.3 });
  });

  it("lists help reports with where they were and what was last said, and hunts that ended in an error", async () => {
    const ada = await signIn("ada@example.com");
    const owner = await signIn(OWNER);
    const report = { app: { route: "/wishes", platform: "ios", version: "1.0.0", build: "45", logs: [{ at: "t", level: "error", text: "boom" }] }, chat: { transcript: [{ role: "user", text: "Louis Vuitton green Christopher mm" }, { role: "assistant", text: "On it" }] }, replay: "ph-1" };
    await db.query("insert into help_reports (id, user_id, report, status, has_screen, created_at) values ('d1412af5-fb19-47ab-8c07-093849e11e19', $1, $2::jsonb, 'complete', true, $3)", [ada.id, JSON.stringify(report), now.toISOString()]);
    await db.query("insert into agent_runs (user_id, cache_key, status, draft, error, created_at) values ($1, 'k', 'error', $2::jsonb, 'Meta Model API returned 500', $3)", [ada.id, JSON.stringify({ title: "Rolex Submariner" }), now.toISOString()]);
    const body = (await (await call("/admin/issues", owner.token)).json()) as Json;
    expect(body.reports).toEqual([
      { id: "d1412af5-fb19-47ab-8c07-093849e11e19", code: "D1412A", at: now.toISOString(), email: "ada@example.com", route: "/wishes", platform: "ios", os: null, version: "1.0.0", build: "45", lastSaid: "Louis Vuitton green Christopher mm", logs: [{ at: "t", level: "error", text: "boom" }], replay: "ph-1", screen: true },
    ]);
    expect(body.failedRuns).toEqual([expect.objectContaining({ email: "ada@example.com", title: "Rolex Submariner", error: "Meta Model API returned 500" })]);
  });

  it("only reads: nothing under /admin changes data", async () => {
    const owner = await signIn(OWNER);
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      const res = await app.request("/admin/accounts", { method, headers: { Authorization: `Bearer ${owner.token}` } });
      expect(res.status).toBe(404);
    }
  });

  it("lists a help report in any shape without failing, and never shows the app's own notes as what was said", () => {
    const row = { id: "abcdef12-0000-0000-0000-000000000000", created_at: "2026-11-02T06:00:00Z", email: "ada@example.com", has_screen: false, replay: null };
    expect(issueOf({ ...row, app: "not json", transcript: { not: "an array" } })).toMatchObject({ code: "ABCDEF", route: null, logs: [], lastSaid: null });
    expect(issueOf({ ...row, app: { route: 7, logs: [null, "x", { level: "error", text: "boom" }] }, transcript: null })).toMatchObject({ route: null, logs: [{ level: "error", text: "boom" }] });
    expect(issueOf({ ...row, app: {}, transcript: [{ role: "user", text: "A Leica Q3" }, { role: "user", text: "[picked l_3]" }, null] }).lastSaid).toBe("A Leica Q3");
  });
});
