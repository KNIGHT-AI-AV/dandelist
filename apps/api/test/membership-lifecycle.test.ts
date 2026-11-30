import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { HAIKU_MODEL } from "@dandelist/meta";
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
const respond = vi.fn(async () => { throw Error("Synthetic provider failure"); });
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

it.each(["ios", "android"] as const)("keeps AI, allowances and %s renewal recovery available while removing browser sales", async platform => {
  rebuild(true);
  await db.query(`select entitlement_apply_event($1,$2,'fixture-purchase','fixture-event','fixture-original',$3,'active',$4,$5,false,null,null)`,
    [userId, platform, PRODUCTS.monthly, new Date(clock.getTime()-1000), new Date(clock.getTime()-86_400_000)]);
  const auth = {Authorization: `Bearer ${token}`};
  const path = "/me/membership";
  expect((await app.request(path)).status).toBe(401);
  const browser = await app.request(path,{headers:{...auth,Origin:"https://web.example.invalid"}});
  const sameOriginBrowser = await app.request(path,{headers:{...auth,"Sec-Fetch-Mode":"same-origin"}});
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
        if (reason === "unavailable" || reason === "consent") expect(spy.mock.calls.some(([q]) => q.includes("select entitlement_admit("))).toBe(false);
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
  it("cleanup failure falls back to the bounded crash lease", async () => {
    await charge(.5, null, clock.toISOString(), "free");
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

it.each([false,true])("a concierge job retains admission beyond its stream (preparation failure %s)",async preparationFailure=>{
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
    expect(respond).not.toHaveBeenCalled(); expect(await usage("concierge")).toBe(1);
    unblock(); await Promise.all(background);
    expect(respond.mock.calls.length>0).toBe(!preparationFailure); expect(await usage("concierge")).toBe(preparationFailure?0:1);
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
