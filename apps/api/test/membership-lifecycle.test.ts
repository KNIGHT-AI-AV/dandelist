import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { HAIKU_MODEL, parseResponses } from "@dandelist/meta";
import { createApp } from "../src/app";
import { migrate, type Db } from "../src/db";
import { EntitlementService, PRODUCTS, type AllowanceKind } from "../src/entitlements";
import { inferenceAvailable, type InferenceSetup } from "../src/inference";
import { reserve, type BudgetPolicy } from "../src/spend-reservations";
import { fixturePolicy } from "./fixture-app";
import { accepted } from "./consent-helper";
import type { Alive } from "../src/alive";
import { membershipFingerprint } from "../src/membership";
import { emptyState } from "../src/dream/types";

let pg: PGlite, db: Db, app: ReturnType<typeof createApp>, service: EntitlementService;
let clock: Date, token: string, userId: string, setup: InferenceSetup;
let background: Promise<unknown>[], enabled: boolean;
const respond = vi.fn<NonNullable<InferenceSetup["transport"]>["respond"]>(async () => { throw Error("Synthetic provider failure"); });
const fp = "a".repeat(64);
const paths = [
  ["hunt", "/agent/runs", { text: "A camera" }],
  ["concierge", "/dream/turn", { action: { type: "message", text: "A camera" } }],
  ["retake", "/agent/photo", { title: "A camera", kind: "buy" }],
  ["pick", "/picks/today", { day: "2026-11-28" }],
] as const;
const call = async (path: string, body: unknown, key?: string) => app.request(path, { method: "POST",
  headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...(key ? { "Idempotency-Key": key } : {}) }, body: JSON.stringify(body) });
function rebuild(nativeOnlyBilling = false) {
  app = createApp({ db, now: () => clock, entitlementsEnabled: enabled, inference: setup, nativeOnlyBilling,
    jwtSecret: "synthetic-secret-that-is-32-characters", codePepper: "synthetic-pepper-16", webOrigins: ["https://web.example.invalid"],
    mailer: { sendCode: async () => {} }, archive: null,
    alive: { noteOrigin() {}, keep<T>(p: Promise<T>) { background.push(p); return p; } } as unknown as Alive,
    webFetch: (async () => new Response("", { status: 404 })) as typeof fetch });
}
async function researchRun(response: Response) {
  const { run } = await response.json() as { run: { id: string; status: string; result: unknown; error: string | null } };
  return run;
}
async function finish(response: Response) { await response.text(); await Promise.all(background); }
async function usage(kind: AllowanceKind) { return (await service.allowance(userId)).allowances[kind].used; }
async function charge(usd: number, owner: string | null = null, at = clock.toISOString(), tier = "member") {
  await db.query("insert into spend_ledger(user_id,model,kind,cost_usd,created_at,tier)values($1,$2,'fixture',$3,$4,$5)", [owner, HAIKU_MODEL, usd, at, tier]);
}
async function advance(ms: number) { clock = new Date(clock.getTime() + ms); await db.query("update test_clock set at=$1", [clock.toISOString()]); }
beforeAll(async () => {
  pg = new PGlite(); db = { query: (q, p) => pg.query(q, p) as never, exec: q => pg.exec(q) }; await migrate(db);
  await db.exec("create table test_clock(at timestamptz);insert into test_clock values('2026-11-28T20:00Z');create function test_now() returns timestamptz language sql as $$select at from test_clock$$");
  // Move only this disposable database's clock. All admission/start/release/pool SQL remains production SQL.
  for (const file of ["032_entitlements.sql", "035_free_tier.sql", "036_spend_tier.sql", "040_pick_day.sql"]) {
    const sql = await readFile(new URL(`../sql/${file}`, import.meta.url), "utf8");
    for (const fn of sql.match(/create (?:or replace )?function[\s\S]*?\$\$;/g) ?? [])
      await db.exec(fn.replace("create function", "create or replace function").replaceAll("clock_timestamp()", "test_now()"));
  }
});
beforeEach(async () => {
  await db.exec("truncate users cascade; truncate email_codes,spend_reservations,inference_month_warnings"); clock = new Date("2026-11-28T20:00:00Z"); await advance(0);
  enabled = true; background = []; respond.mockClear();
  setup = { apiKey: "synthetic-only", keyOrganizationVerified: true, policy: fixturePolicy(clock, { dailyUsd: 1, totalUsd: 10 }),
    transport: { quote: () => .02, respond } };
  service = new EntitlementService(db, { enabled: true });
  userId = (await db.query<{id: string}>("insert into users(email,ai_consent_version,ai_consent_at)values('synthetic@example.invalid',2,$1)returning id", [clock.toISOString()])).rows[0]!.id;
  // Use the real session signer through the existing auth routes, with a captured synthetic code.
  let code = "";
  rebuild();
  const authApp = createApp({ db, now: () => clock, jwtSecret: "synthetic-secret-that-is-32-characters", codePepper: "synthetic-pepper-16", webOrigins: [], mailer: { sendCode: async (_to, c) => { code = c; } } });
  await authApp.request("/auth/email/start", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: "synthetic@example.invalid" }) });
  const auth: any = await (await authApp.request("/auth/email/verify", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: "synthetic@example.invalid", code }) })).json();
  expect(auth.accessToken).toBeTypeOf("string"); token = auth.accessToken; await accepted(app, token);
  await db.query("insert into wishes(user_id,name,kind,upfront_cents)values($1,'A bike','buy',100)", [userId]);
});
afterAll(async () => { await pg.close(); });

it("resumes the same research after a lost response in the free pilot", async () => {
  enabled = false;
  rebuild();
  let unblock!: () => void;
  const waiting = new Promise<void>(resolve => { unblock = resolve; });
  respond.mockImplementation(async () => { await waiting; throw Error("Synthetic provider failure"); });
  const body = { text: "A synthetic camera" };
  try {
    // Keep the provider pending while the phone sends the same request again.
    const first = await call("/agent/runs", body);
    const retries = await Promise.all([call("/agent/runs", body), call("/agent/runs", body)]);
    expect([first, ...retries].map(r => r.status)).toEqual([202, 202, 202]);
    const ids = await Promise.all([first, ...retries].map(async r => (await researchRun(r)).id));
    const rows = await db.query("select id from agent_runs where user_id=$1", [userId]);
    unblock();
    await Promise.all(background);
    // This failed hunt makes four calls (including its own draft retry). There is still just one hunt.
    expect({ ids: new Set(ids).size, rows: rows.rows.length, jobs: background.length, providerDispatches: respond.mock.calls.length })
      .toEqual({ ids: 1, rows: 1, jobs: 1, providerDispatches: 4 });
  } finally {
    unblock();
    await Promise.all(background);
    respond.mockImplementation(async () => { throw Error("Synthetic provider failure"); });
  }
});

it("coalesces competing member claims without changing keyed duplicate and conflict responses", async () => {
  await db.query("select entitlement_apply_event($1,'ios','fixture-purchase','fixture-event','fixture-original',$2,'active',$3,$4,false,null,null)",
    [userId, PRODUCTS.monthly, new Date(clock.getTime() + 86_400_000), clock]);
  let unblock!: () => void;
  const waiting = new Promise<void>(resolve => { unblock = resolve; });
  respond.mockImplementation(async () => { await waiting; throw Error("Synthetic provider failure"); });
  const body = { text: "A synthetic camera" };
  const key = "synthetic_camera_first";
  try {
    const competing = await Promise.all([call("/agent/runs", body, key), call("/agent/runs", body, key)]);
    expect(competing.map(r => r.status).sort()).toEqual([202, 409]);
    const id = (await researchRun(competing.find(r => r.status === 202)!)).id;
    expect(await competing.find(r => r.status === 409)!.json()).toMatchObject({ code: "duplicate" });
    const conflict = await call("/agent/runs", { ...body, persona: "heir" }, key);
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toMatchObject({ code: "conflict" });

    const attachedKey = "synthetic_camera_attached";
    const joined = await Promise.all([call("/agent/runs", body), call("/agent/runs", body, attachedKey)]);
    expect(joined.map(r => r.status)).toEqual([202, 202]);
    for (const r of joined) expect((await researchRun(r)).id).toBe(id);
    expect((await call("/agent/runs", body, attachedKey)).status).toBe(409);
    expect(await usage("hunt")).toBe(1);
    expect(background).toHaveLength(1);
    expect((await db.query("select admission_tier from agent_runs where id=$1", [id])).rows).toEqual([{ admission_tier: "member" }]);

    // A changed request gets separate work even when the completed-cache fingerprint matches.
    const changed = await call("/agent/runs", { ...body, persona: "heir" });
    expect(changed.status).toBe(202);
    const changedId = (await researchRun(changed)).id;
    expect(changedId).not.toBe(id);
    expect(await usage("hunt")).toBe(2);
    // The earlier job can finish before the second one. The second device still polls its own in-flight work.
    await db.query("update agent_runs set status='done' where id=$1", [id]);
    const retry = await call("/agent/runs", { ...body, persona: "heir" });
    expect(retry.status).toBe(202);
    expect((await researchRun(retry)).id).toBe(changedId);
  } finally {
    unblock();
    await Promise.all(background);
    respond.mockImplementation(async () => { throw Error("Synthetic provider failure"); });
  }
});

it("snapshots the tier at serialized admission even when it changes after preflight and before settlement", async () => {
  const initialQuery = db.query.bind(db);
  const chooseTrial = vi.spyOn(db, "query").mockImplementation(async <T>(sql: string, values?: unknown[]) => {
    if (sql.startsWith("select outcome, run from agent_claim_run(")) {
      await initialQuery("select entitlement_start_trial($1,'android')", [userId]);
    }
    return initialQuery<T>(sql, values);
  });
  let unblock!: () => void, firstAttempt!: () => void;
  const pending = new Promise<void>(resolve => { unblock = resolve; });
  const attempted = new Promise<void>(resolve => { firstAttempt = resolve; });
  respond.mockImplementation(async () => { firstAttempt(); await pending; throw Error("Synthetic provider failure"); });
  try {
    const request = await call("/agent/runs", { text: "A synthetic camera" });
    expect(request.status).toBe(202);
    const run = await researchRun(request);
    expect(run).not.toHaveProperty("admission_tier");
    await attempted;
    await initialQuery("update entitlements set trial_ends_at=$2,expires_at=$2 where user_id=$1", [userId, clock]);
    expect((await service.allowance(userId)).tier).toBe("free");
    unblock();
    await Promise.all(background);
    expect((await initialQuery("select admission_tier,status from agent_runs where id=$1", [run.id])).rows)
      .toEqual([{ admission_tier: "trial", status: "error" }]);
    const costs = await initialQuery<{ kind: string; tier: string; scope: string }>(
      "select l.kind,l.tier,r.scope from spend_ledger l join spend_reservations r on r.id=l.reservation_id where l.user_id=$1",
      [userId]);
    expect(costs.rows).toHaveLength(respond.mock.calls.length);
    expect(costs.rows.some(row => row.tier === "free")).toBe(true);
    expect(costs.rows.every(row => row.scope === `research:${run.id}:hunt` && row.kind === "research:unconfirmed")).toBe(true);
  } finally {
    unblock();
    await Promise.all(background);
    chooseTrial.mockRestore();
    respond.mockImplementation(async () => { throw Error("Synthetic provider failure"); });
  }
});

it("isolates accounts and replaces stale or failed work with a new run", async () => {
  enabled = false;
  rebuild();
  const body = { text: "A synthetic camera" };
  const first = await researchRun(await call("/agent/runs", body));
  await Promise.all(background);
  const getRun = (id: string) => app.request(`/agent/runs/${id}`, { headers: { Authorization: `Bearer ${token}` } });
  expect((await researchRun(await getRun(first.id))).status).toBe("error");

  // Simulate an abandoned worker. A second user's fresh run with the same intent is also off-limits.
  await db.query("update agent_runs set status='running',created_at=$2,updated_at=$2 where id=$1", [first.id, new Date(clock.getTime() - 121_000)]);
  const other = (await db.query<{ id: string }>("insert into users(email) values('other@example.invalid') returning id")).rows[0]!.id;
  const foreign = (await db.query<{ id: string }>(`insert into agent_runs(user_id,cache_key,intent_key,draft,created_at,updated_at)
    select $2,cache_key,intent_key,draft,$3,$3 from agent_runs where id=$1 returning id`, [first.id, other, clock])).rows[0]!.id;
  expect((await getRun(foreign)).status).toBe(404);
  expect((await researchRun(await getRun(first.id)))).toMatchObject({ status: "error", result: null });

  const retry = await call("/agent/runs", body);
  expect(retry.status).toBe(202);
  const own = (await researchRun(retry)).id;
  expect(own).not.toBe(first.id);
  expect(own).not.toBe(foreign);
  await Promise.all(background);
  expect((await db.query("select status from agent_runs where id=$1", [first.id])).rows).toEqual([{ status: "error" }]);
  expect((await db.query("select status from agent_runs where id=$1", [foreign])).rows).toEqual([{ status: "running" }]);

  const next = await call("/agent/runs", body);
  expect(next.status).toBe(202);
  expect((await researchRun(next)).id).not.toBe(own);
  await Promise.all(background);
});

it.each(["replacement", "timeout poll"])("keeps a run expired by %s failed even if its original provider returns a result later", async expiresBy => {
  enabled = false;
  rebuild();
  let unblock!: () => void, seen!: () => void, firstDraft = true;
  const waiting = new Promise<void>(resolve => { unblock = resolve; });
  const dispatched = new Promise<void>(resolve => { seen = resolve; });
  respond.mockImplementation(async body => {
    if (!firstDraft || (body.text as { format?: { name?: string } })?.format?.name !== "wish_draft") throw Error("Synthetic provider failure");
    firstDraft = false;
    seen();
    await waiting;
    const text = JSON.stringify({ title: "One hundred dollars", kind: "buy", summary: "One hundred dollars", specifics: [],
      region: "US", currency: "USD", unknowns: [], worth: "money", amount: 100, line: "" });
    const fixture = parseResponses({ id: "synthetic-late-draft", output: [{ type: "message", content: [{ type: "output_text", text }] }],
      usage: { input_tokens: 1, output_tokens: 1 } }, "muse-spark-1.3");
    return { ...fixture, usage: { ...fixture.usage, model: HAIKU_MODEL } };
  });
  const spy = vi.spyOn(db, "query");
  try {
    const body = { text: "One hundred dollars" };
    const response = await call("/agent/runs", body);
    expect(response.status).toBe(202);
    const old = await researchRun(response);
    await dispatched;
    await db.query("update agent_runs set created_at=$2 where id=$1", [old.id, new Date(clock.getTime() - 121_000)]);
    if (expiresBy === "replacement") {
      const replacement = await call("/agent/runs", body);
      expect(replacement.status).toBe(202);
      expect((await researchRun(replacement)).id).not.toBe(old.id);
    } else {
      const poll = await app.request(`/agent/runs/${old.id}`, { headers: { Authorization: `Bearer ${token}` } });
      expect(poll.status).toBe(200);
      expect((await researchRun(poll))).toMatchObject({ id: old.id, status: "error", result: null });
      expect((await db.query("select status from agent_runs")).rows).toEqual([{ status: "error" }]);
    }
    unblock();
    await Promise.all(background);
    expect(spy.mock.calls.some(([query, params]) => query.startsWith("update agent_runs set status = 'done'") && params?.[2] === old.id)).toBe(true);
    expect((await db.query("select status,error,result from agent_runs where id=$1", [old.id])).rows)
      .toEqual([{ status: "error", error: "That took too long. Try again.", result: null }]);
    if (expiresBy === "timeout poll") {
      const replacement = await call("/agent/runs", body);
      expect(replacement.status).toBe(202);
      expect((await researchRun(replacement)).id).not.toBe(old.id);
    }
  } finally {
    unblock();
    await Promise.all(background);
    spy.mockRestore();
    respond.mockImplementation(async () => { throw Error("Synthetic provider failure"); });
  }
});

it("returns the actual result if settlement beats a timeout poll to the row", async () => {
  const { rows: [old] } = await db.query<{ id: string }>(`insert into agent_runs(user_id,cache_key,draft,created_at,updated_at)
    values($1,'synthetic-cache','{}',$2,$2) returning id`, [userId, new Date(clock.getTime() - 121_000)]);
  const finalResult = { options: [], provisional: false };
  const spy = vi.spyOn(db, "query").mockImplementation(async <T>(query: string, params?: unknown[]) => {
    if (query.startsWith("update agent_runs set status = 'error'") && query.includes("user_id = $2")) {
      await pg.query("update agent_runs set status='done',result=$2::jsonb where id=$1 and status='running'", [old!.id, JSON.stringify(finalResult)]);
    }
    return pg.query(query, params) as Promise<{ rows: T[] }>;
  });
  try {
    const poll = await app.request(`/agent/runs/${old!.id}`, { headers: { Authorization: `Bearer ${token}` } });
    expect(poll.status).toBe(200);
    expect((await researchRun(poll))).toMatchObject({ id: old!.id, status: "done", error: null, result: finalResult });
  } finally {
    spy.mockRestore();
  }
});

it.each(["ios", "android"] as const)("keeps AI, allowances and %s renewal recovery available while removing browser sales", async platform => {
  rebuild(true);
  await db.query(`select entitlement_apply_event($1,$2,'fixture-purchase','fixture-event','fixture-original',$3,'active',$4,$5,false,null,null)`,
    [userId, platform, PRODUCTS.monthly, new Date(clock.getTime()-1000), new Date(clock.getTime()-86_400_000)]);
  const auth = {Authorization: `Bearer ${token}`};
  const path = "/me/membership";
  expect((await app.request(path)).status).toBe(401);
  const crossOrigin={...auth,Origin:"https://web.example.invalid"};
  const sameOrigin={...auth,"Sec-Fetch-Mode":"same-origin"};
  const legacyBrowser=await app.request(path,{headers:crossOrigin});
  expect(legacyBrowser.status).toBe(404);
  expect(legacyBrowser.headers.get("cache-control")).toBe("no-store");
  expect((await app.request(path,{headers:sameOrigin})).status).toBe(404);
  const browser = await app.request(`${path}?checkoutState=1`,{headers:crossOrigin});
  const sameOriginBrowser = await app.request(`${path}?checkoutState=1`,{headers:sameOrigin});
  const native = await app.request(path,{headers:auth});
  expect([browser.status,sameOriginBrowser.status,native.status]).toEqual([200,200,200]);
  const web = await browser.json();
  const store = await native.json() as {surfaces:string[];allowances:unknown};
  const membership = {available:true,webCheckoutAvailable:false,tier:"free",state:"expired",billing:{recoveryPlatforms:[platform]}};
  expect(web).toMatchObject({...membership,surfaces:[],allowances:store.allowances});
  expect(await sameOriginBrowser.json()).toEqual(web);
  expect(store).toMatchObject(membership);
  expect(store.surfaces).toContain("S8");
  expect((await app.request("/me",{headers:{...auth,Origin:"https://web.example.invalid"}})).status).toBe(200);
});

describe("F1 pre-dispatch refusals", () => {
  for (const [kind, path, body] of paths) {
    it.each(["daily", "monthly", "total", "personal", "unavailable", "consent"])(`${kind} returns the unit on %s refusal`, async reason => {
      if (kind === "retake") await service.startTrial(userId, "web");
      const policy = setup.policy as ReturnType<typeof fixturePolicy>;
      if (reason === "daily") await charge(1);
      if (reason === "total") await charge(10, null, "2026-10-01T00:00:00Z");
      if (reason === "monthly") {
        policy.limits.monthlyUsd = 2;
        Object.assign(policy.funding, { paymentMethodOnFile: false, workspaceMonthlyCapUsd: 2, keyExpiresAtMs: policy.funding.expiresAtMs });
        await charge(2, null, "2026-11-02T00:00:00Z");
      }
      if (reason === "personal") await charge(kind === "retake" ? .4 : .25, userId);
      if (reason === "unavailable") setup.apiKey = undefined;
      if (reason === "consent") await db.query("update users set ai_consent_version=1 where id=$1", [userId]);
      expect(inferenceAvailable({ db, now: () => clock, inference: setup })).toBe(reason !== "unavailable");
      const spy = vi.spyOn(db, "query");
      try {
        await finish(await call(path, body));
        expect(await usage(kind)).toBe(0); expect(respond).not.toHaveBeenCalled();
        if (kind === "hunt") expect((await db.query("select id from agent_runs where user_id=$1", [userId])).rows).toEqual([]);
        else if (reason === "unavailable" || reason === "consent") expect(spy.mock.calls.some(([q]) => q.includes("select entitlement_admit("))).toBe(false);
        else expect(spy.mock.calls.some(([q]) => q.includes("select entitlement_admit("))).toBe(true);
      } finally { spy.mockRestore(); }
    });
    if (kind !== "retake") it(`${kind} returns the unit when the free pool is exhausted`, async () => {
      await charge(.5, null, clock.toISOString(), "free");
      const r = await call(path, body); expect(r.status).toBe(429); await finish(r);
      expect(await usage(kind)).toBe(0); expect(respond).not.toHaveBeenCalled();
    });
    it(`${kind} keeps its unit when a provider attempt fails`, async () => {
      if (kind === "retake") await service.startTrial(userId, "web");
      await finish(await call(path, body));
      expect(respond).toHaveBeenCalled(); expect(await usage(kind)).toBe(1);
      expect((await db.query("select started_at from entitlement_hunts where user_id=$1", [userId])).rows).toEqual([{ started_at: expect.any(Date) }]);
    });
    it(`${kind} returns the unit on a preparation error before reservation`, async () => {
      if (kind === "retake") await service.startTrial(userId, "web");
      setup.transport!.quote = () => { throw Error("Synthetic preparation error"); };
      await finish(await call(path, body));
      expect(respond).not.toHaveBeenCalled(); expect(await usage(kind)).toBe(0);
    });
    if (kind !== "pick") it(`${kind} still refuses a client-supplied duplicate key`, async () => {
      if (kind === "retake") await service.startTrial(userId, "web");
      await finish(await call(path, body, "client_duplicate_key"));
      const before = respond.mock.calls.length;
      const duplicate = await call(path, body, "client_duplicate_key"); expect(duplicate.status).toBe(409); await finish(duplicate);
      expect(respond).toHaveBeenCalledTimes(before); expect(await usage(kind)).toBe(1);
    });
  }
  it("ten parallel free hunts with the pool exhausted leave all three units", async () => {
    await charge(.5, null, clock.toISOString(), "free");
    await Promise.all(Array.from({ length: 10 }, (_, i) => call("/agent/runs", { text: `A camera ${i}` }).then(finish)));
    expect(await usage("hunt")).toBe(0); expect((await service.allowance(userId)).allowances.hunt.left).toBe(3); expect(respond).not.toHaveBeenCalled();
  });
  it("a returned route key can be admitted again", async () => {
    const key = "returned_hunt_key";
    await charge(.5, null, clock.toISOString(), "free");
    await finish(await call("/agent/runs", { text: "A camera" }, key)); expect(await usage("hunt")).toBe(0);
    await db.exec("truncate spend_ledger");
    await finish(await call("/agent/runs", { text: "A camera" }, key)); expect(respond).toHaveBeenCalled(); expect(await usage("hunt")).toBe(1);
  });
  it("pick claim refusal releases only this unstarted admission", async () => {
    const spy = vi.spyOn(db, "query").mockImplementation(async <T>(q: string, p?: unknown[]) => q.includes("insert into daily_picks (user_id, day, status, attempts") ? { rows: [] } as never : pg.query(q, p) as Promise<any>);
    try { await finish(await call("/picks/today", { day: "2026-11-28" })); expect(await usage("pick")).toBe(0); expect(respond).not.toHaveBeenCalled(); }
    finally { spy.mockRestore(); }
  });
  it("retake returns the unit on free pool refusal after its trial expires during admission", async () => {
    await service.startTrial(userId,"web");
    await db.query("update entitlements set trial_ends_at=$2,expires_at=$2 where user_id=$1",[userId,new Date(clock.getTime()+1000).toISOString()]);
    await charge(.5,null,clock.toISOString(),"free");
    const spy=vi.spyOn(db,"query").mockImplementation(async<T>(q:string,p?:unknown[])=>{
      const result=await pg.query(q,p);
      if(q.startsWith("select entitlement_admit("))await advance(2000);
      return result as any;
    });
    try{
      const response=await call("/agent/photo",{title:"A camera",kind:"buy"});
      expect(response.status).toBe(429); expect(await response.json()).toMatchObject({code:"allowance_pool"});
      expect(respond).not.toHaveBeenCalled(); expect((await db.query("select * from entitlement_hunts where user_id=$1",[userId])).rows).toHaveLength(0);
    }finally{spy.mockRestore();}
  });
  it.each(["pool", "daily", "monthly", "total", "personal"])("returns the unit if %s fills between readiness and atomic reservation", async reason => {
    const policy = setup.policy as ReturnType<typeof fixturePolicy>;
    if (reason === "monthly") {
      policy.limits.monthlyUsd = 2;
      Object.assign(policy.funding, { paymentMethodOnFile: false, workspaceMonthlyCapUsd: 2, keyExpiresAtMs: policy.funding.expiresAtMs });
    }
    let injected = false;
    const spy = vi.spyOn(db, "query").mockImplementation(async <T>(q: string, p?: unknown[]) => {
      if (!injected && q.startsWith("select spend_reserve(")) {
        injected = true;
        await pg.query("insert into spend_ledger(user_id,model,kind,cost_usd,created_at,tier)values($1,$2,'fixture',$3,$4,$5)", [
          reason === "personal" ? userId : null, HAIKU_MODEL,
          reason === "pool" ? .5 : reason === "personal" ? .25 : reason === "monthly" ? 2 : reason === "total" ? 10 : 1,
          reason === "total" ? "2026-10-01T00:00Z" : reason === "monthly" ? "2026-11-02T00:00Z" : clock.toISOString(), reason === "pool" ? "free" : "member",
        ]);
      }
      return pg.query(q, p) as Promise<any>;
    });
    try {
      await finish(await call("/agent/runs", { text: "A camera" })); expect(injected).toBe(true);
      expect(respond).not.toHaveBeenCalled(); expect(await usage("hunt")).toBe(0);
      expect((await db.query("select * from spend_reservations")).rows).toHaveLength(0);
    } finally { spy.mockRestore(); }
  });
  it("cleanup failure after a claimed run falls back to the bounded crash lease", async () => {
    setup.transport!.quote = () => { throw Error("Synthetic preparation error"); };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const spy = vi.spyOn(db, "query").mockImplementation(async <T>(q: string, p?: unknown[]) => {
      if (q.startsWith("select entitlement_release(")) throw Error("Synthetic database interruption");
      return pg.query(q, p) as Promise<any>;
    });
    try { await finish(await call("/agent/runs", { text: "A camera" })); expect(await usage("hunt")).toBe(1); }
    finally { spy.mockRestore(); warn.mockRestore(); }
    await advance(10 * 60_000 + 1); expect(await usage("hunt")).toBe(0); expect(respond).not.toHaveBeenCalled();
  });
});

it.each([false, true])("a stale making pick recovers its unstarted admission (preparation failure %s)", async preparationFailure => {
  const key = "pick_2026-11-28";
  await service.admit(userId, "pick", key, membershipFingerprint("pick", {day:"2026-11-28"}), randomUUID());
  await db.query("insert into daily_picks(user_id,day,status,attempts,created_at,updated_at)values($1,'2026-11-28','making',1,$2,$2)", [userId, new Date(clock.getTime()-3*60_000).toISOString()]);
  if (preparationFailure) setup.transport!.quote = () => { throw Error("Synthetic preparation error"); };
  await finish(await call("/picks/today", {day:"2026-11-28"}));
  expect((await db.query("select status,attempts from daily_picks where user_id=$1", [userId])).rows)
    .toEqual([{ status: preparationFailure ? "failed" : "none", attempts: 2 }]);
  expect(await usage("pick")).toBe(preparationFailure ? 0 : 1);
  expect(respond.mock.calls.length).toBe(preparationFailure ? 0 : 1);

  await advance(5*60_000+1);
  setup.transport!.quote=()=>.02;
  await finish(await call("/picks/today", {day:"2026-11-28"}));
  expect(respond).toHaveBeenCalledTimes(1);
  expect(await usage("pick")).toBe(1);
});

it("a duplicate pick cannot bind a different request that replaced its released admission", async () => {
  const key="pick_2026-11-28", original=randomUUID(), replacement=randomUUID();
  await service.admit(userId,"pick",key,membershipFingerprint("pick",{day:"2026-11-28"}),original);
  const spy=vi.spyOn(db,"query").mockImplementation(async <T>(q:string,p?:unknown[])=>{
    if(q.startsWith("select admission_token from entitlement_hunts")) {
      await pg.query("select entitlement_release($1,$2,$3)",[userId,key,original]);
      await pg.query("select entitlement_admit($1,'hunt',$2,$3,$4)",[userId,key,fp,replacement]);
    }
    return pg.query(q,p) as Promise<any>;
  });
  try {
    await finish(await call("/picks/today",{day:"2026-11-28"}));
    expect(respond).not.toHaveBeenCalled(); expect(await usage("pick")).toBe(0); expect(await usage("hunt")).toBe(1);
    expect((await db.query("select * from daily_picks")).rows).toHaveLength(0);
  } finally {spy.mockRestore();}
});

// A tap on a card is not a concierge message (production 2026-12-09: a home wish's builder search was a second charge):
// its job still runs in the background, and the allowance is untouched whether it succeeds or fails.
it.each([false,true])("a tap-started concierge job runs beyond its stream without a concierge charge (preparation failure %s)",async preparationFailure=>{
  const state=emptyState(); state.car={kind:"car",make:"Porsche",model:"911",trim:"",colour:"",condition:"any",maxPrice:null,currency:"USD",notes:""};
  const sessionId=(await db.query<{id:string}>("insert into dream_sessions(user_id,state,transcript,created_at,updated_at)values($1,$2::jsonb,'[]',$3,$3)returning id",[userId,JSON.stringify(state),clock.toISOString()])).rows[0]!.id;
  let unblock!:()=>void; const gate=new Promise<void>(resolve=>{unblock=resolve;}); let waiting=false;
  if(preparationFailure) setup.transport!.quote=()=>{throw Error("Synthetic preparation error");};
  const spy=vi.spyOn(db,"query").mockImplementation(async<T>(q:string,p?:unknown[])=>{
    if(q.startsWith("select listings, created_at from listing_searches")){waiting=true;await gate;}
    return pg.query(q,p) as Promise<any>;
  });
  try{
    const response=await call("/dream/turn",{sessionId,follow:true,action:{type:"search_now",widgetId:"car_fixture"}});
    expect(response.status).toBe(200); await response.text(); expect(waiting).toBe(true);
    expect(respond).not.toHaveBeenCalled(); expect(await usage("concierge")).toBe(0);
    unblock(); await Promise.all(background);
    expect(respond.mock.calls.length>0).toBe(!preparationFailure); expect(await usage("concierge")).toBe(0);
  }finally{unblock();await Promise.all(background);spy.mockRestore();}
});

it("unstarted crash leases expire within ten minutes; a stale owner cannot release or start the replacement", async () => {
  const request = "crashed_hunt_key", old = randomUUID(), fresh = randomUUID();
  expect(await service.admit(userId, "hunt", request, fp, old)).toBe("admitted");
  await advance(10 * 60_000 + 1); expect(await usage("hunt")).toBe(0);
  expect(await service.admit(userId, "hunt", request, fp, fresh)).toBe("admitted");
  await db.query("select entitlement_release($1,$2,$3)", [userId, request, old]); expect(await usage("hunt")).toBe(1);
  const policies: BudgetPolicy[] = [{ pool: "claude", type: "user", userId, cap: .25, since: "2026-11-28T00:00Z", admissionRequest: request, admissionToken: old }];
  await expect(reserve(db, { pool: "claude", userId, usd: .01, policies })).rejects.toThrow();
  expect((await db.query("select * from spend_reservations")).rows).toHaveLength(0);
  policies[0]!.admissionToken = fresh;
  const hold = await reserve(db, { pool: "claude", userId, usd: .01, policies }); expect(hold).not.toBe("slots");
  await db.query("select entitlement_release($1,$2,$3)", [userId, request, fresh]);
  await advance(11 * 60_000); expect(await usage("hunt")).toBe(1);
});

it("release is atomic and idempotent with parallel readmission on the account lock", async () => {
  const request = "parallel_release_key", owner = randomUUID();
  await service.admit(userId, "hunt", request, fp, owner);
  await Promise.all(Array.from({ length: 10 }, () => db.query("select entitlement_release($1,$2,$3)", [userId, request, owner])));
  expect(await usage("hunt")).toBe(0);
  const results = await Promise.all(Array.from({ length: 10 }, () => service.admit(userId, "hunt", request, fp, randomUUID())));
  expect(results.filter(r => r === "admitted")).toHaveLength(1); expect(results.filter(r => r === "duplicate")).toHaveLength(9); expect(await usage("hunt")).toBe(1);
});

it("flag off performs no admission, start or release bookkeeping on failed work", async () => {
  enabled = false; rebuild(); const spy = vi.spyOn(db, "query");
  try {
    await finish(await call("/agent/runs", { text: "A camera" })); expect(respond).toHaveBeenCalled();
    expect(spy.mock.calls.some(([q]) => /entitlement_|admissionRequest/.test(q))).toBe(false);
    const holds=(await db.query<{tier: string|null}>("select tier from spend_reservations")).rows;
    expect(holds.length).toBeGreaterThan(0); expect(holds.every(h=>h.tier===null)).toBe(true);
  } finally { spy.mockRestore(); }
});
