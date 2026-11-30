import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { beforeAll,beforeEach,afterAll,expect,it,vi } from "vitest";
import { migrate,type Db } from "../src/db";
import { ALLOWANCE_CAPS,EntitlementService,PRODUCTS,type AllowanceKind,type MembershipTier } from "../src/entitlements";
import { reserve,settle,withHold,type BudgetPolicy } from "../src/spend-reservations";
import { assertFreePool } from "../src/spend";
import { inferenceFor,inferenceReady,membershipSalesAvailable } from "../src/inference";
import { reportInferenceMonth,inferenceMonthStatus } from "../src/inference-month";
import { HAIKU_MODEL } from "@dandelist/meta";
import { fixturePolicy } from "./fixture-app";
import { membershipFingerprint } from "../src/membership";
import { readEnv } from "../src/env";

let pg:PGlite,db:Db,user:string,service:EntitlementService;
let now:Date;
const fp="a".repeat(64);
it.each(["development","test","production"])("membership defaults off in %s",NODE_ENV=>{
  expect(readEnv({NODE_ENV,DATABASE_URL:"pglite:",JWT_SECRET:"synthetic-secret-at-least-32-characters",CODE_PEPPER:"synthetic-pepper-16",RESEND_API_KEY:"synthetic-unused"}).ENTITLEMENTS_ENABLED).toBe(false);
});
const cases:[MembershipTier,AllowanceKind,number][]=[
  ["free","hunt",3],["free","concierge",10],["free","pick",1],["free","retake",0],
  ["trial","hunt",10],["trial","concierge",60],["trial","pick",1],["trial","retake",5],
  ["member","hunt",20],["member","concierge",200],["member","pick",1],["member","retake",15],
];
beforeAll(async()=>{
  pg=new PGlite();db={query:(q,p)=>pg.query(q,p) as never,exec:q=>pg.exec(q)};await migrate(db);
  // A database-owned test clock, replacing only function bodies in this disposable database.
  await db.exec("create table test_clock(at timestamptz);insert into test_clock values('2026-11-28T20:00Z');create function test_now() returns timestamptz language sql as $$select at from test_clock$$;");
  // Inserts must use the same clock as the functions, including after real UTC midnight passes the fixture date.
  await db.exec("alter table entitlement_hunts alter column admitted_at set default test_now()");
  for(const file of ["032_entitlements.sql","035_free_tier.sql"]){
    const sql=await readFile(new URL(`../sql/${file}`,import.meta.url),"utf8");
    for(const fn of sql.match(/create (?:or replace )?function[\s\S]*?\$\$;/g)??[])await db.exec(fn.replace("create function","create or replace function").replaceAll("clock_timestamp()","test_now()"));
  }
});
beforeEach(async()=>{
  await db.exec("truncate entitlement_hunts,entitlements,entitlement_purchases,native_purchase_recovery,entitlement_events,entitlement_staff_sources,spend_ledger,spend_reservations,inference_month_warnings;delete from users");
  user=(await db.query<{id:string}>("insert into users(email,ai_consent_version)values('fixture@example.invalid',2)returning id")).rows[0]!.id;
  service=new EntitlementService(db,{enabled:true});await clock("2026-11-28T20:00:00Z");
});
afterAll(async()=>{vi.restoreAllMocks();await pg.close();});
async function clock(at:string){now=new Date(at);await db.query("update test_clock set at=$1",[at]);}
async function tier(t:MembershipTier){
  if(t==="trial")await service.startTrial(user,"web");
  if(t==="member")await db.query("select entitlement_apply_event($1,'ios','fixture','event','fixture',$2,'active',$3,$4,false,null,null)",[user,PRODUCTS.monthly,new Date(now.getTime()+90*86400000).toISOString(),now.toISOString()]);
}
const admit=(kind:AllowanceKind,id=randomUUID(),fingerprint=fp)=>service.admit(user,kind,id,fingerprint);
it.each(cases)("cap %s %s is %i, mirrored in SQL and enforced at the boundary",async(t,k,cap)=>{
  await tier(t);
  expect(ALLOWANCE_CAPS[t][k]).toBe(cap);
  expect((await db.query<{cap:number}>("select entitlement_cap($1,$2) as cap",[t,k])).rows[0]!.cap).toBe(cap);
  for(let i=0;i<cap;i++)expect(await admit(k)).toBe("admitted");
  expect(await admit(k)).toBe(t==="free"?"allowance_free":"allowance_member");
  expect((await service.allowance(user)).allowances[k]).toMatchObject({used:cap,left:0,cap});
});
it("duplicate IDs count once even after exhaustion; changed fingerprints and kinds conflict",async()=>{
  const id=randomUUID();expect(await admit("hunt",id)).toBe("admitted");
  await admit("hunt");await admit("hunt");
  expect(await admit("hunt",id)).toBe("duplicate");expect(await admit("hunt",id,"b".repeat(64))).toBe("conflict");
  expect(await admit("concierge",id)).toBe("conflict");expect((await service.allowance(user)).allowances.hunt.used).toBe(3);
});
it("10 parallel account admissions never pass the free cap",async()=>{
  const r=await Promise.all(Array.from({length:10},()=>admit("hunt")));
  expect(r.filter(x=>x==="admitted")).toHaveLength(3);expect(r.filter(x=>x==="allowance_free")).toHaveLength(7);
});
it("10 parallel copies admit only once",async()=>{
  const id=randomUUID(),r=await Promise.all(Array.from({length:10},()=>admit("hunt",id)));
  expect(r.filter(x=>x==="admitted")).toHaveLength(1);expect(r.filter(x=>x==="duplicate")).toHaveLength(9);
});
it("cached request IDs bind their fingerprint without counting and serialize against admission",async()=>{
  const id=randomUUID();expect(await service.cache(user,"hunt",id,fp)).toBe("cached");
  expect(await service.cache(user,"hunt",id,fp)).toBe("duplicate");expect(await service.cache(user,"hunt",id,"b".repeat(64))).toBe("conflict");
  expect(await admit("hunt",id)).toBe("duplicate");expect(await admit("retake",id)).toBe("conflict");expect((await service.allowance(user)).allowances.hunt.used).toBe(0);
  const raceId=randomUUID(),r=await Promise.all(Array.from({length:10},(_,i)=>i%2?admit("hunt",raceId):service.cache(user,"hunt",raceId,fp)));
  expect(r.filter(x=>x==="duplicate")).toHaveLength(9);expect((await db.query("select request_id from entitlement_hunts where request_id=$1 union all select request_id from entitlement_cached_requests where request_id=$1",[raceId])).rows).toHaveLength(1);
});
it.each(["free","member"] as const)("UTC monthly rollover for %s ignores session time zone",async t=>{
  await db.exec("set time zone 'America/Los_Angeles'");await clock("2026-11-30T23:59:59.999Z");await tier(t);
  await admit("hunt");let a=await service.allowance(user);expect(new Date(a.allowances.hunt.resetAt).toISOString()).toBe("2026-12-01T00:00:00.000Z");
  await clock("2026-12-01T00:00:00.000Z");a=await service.allowance(user);expect(a.allowances.hunt.used).toBe(0);expect(a.allowances.hunt.left).toBe(t==="free"?3:20);
  const periods=(await db.query<{period_key:string}>("select period_key from entitlement_hunts")).rows;expect(periods[0]!.period_key).toBe(t==="free"?"free:2026-11":"2026-11");
});
it("free picks reset at ISO Monday in UTC across an ISO year boundary",async()=>{
  await clock("2027-01-03T23:59:59.999Z");expect(await admit("pick")).toBe("admitted");
  expect((await db.query<{period_key:string}>("select period_key from entitlement_hunts")).rows[0]!.period_key).toBe("free:2026-53");
  expect(new Date((await service.allowance(user)).allowances.pick.resetAt).toISOString()).toBe("2027-01-04T00:00:00.000Z");
  expect(await admit("pick")).toBe("allowance_free");await clock("2027-01-04T00:00:00Z");expect(await admit("pick")).toBe("admitted");
});
it.each(["trial","member"] as const)("%s picks reset daily while other allowances keep their period",async t=>{
  await tier(t);await admit("pick");await admit("hunt");expect(await admit("pick")).toBe("allowance_member");
  expect(new Date((await service.allowance(user)).allowances.pick.resetAt).toISOString()).toBe("2026-11-29T00:00:00.000Z");
  await clock("2026-11-29T00:00:00Z");expect(await admit("pick")).toBe("admitted");expect((await service.allowance(user)).allowances.hunt.used).toBe(1);
});
it("trial allowances span months, keep legacy hunts, and never reset on a second platform",async()=>{
  await clock("2026-11-30T23:00:00Z");await tier("trial");
  await service.admitHunt(user,"legacy_hunt",fp);await admit("concierge");await admit("retake");
  await clock("2026-12-01T01:00:00Z");await service.startTrial(user,"android");
  const a=await service.allowance(user);expect(a.trialEligible).toBe(false);expect(a.allowances.hunt.used).toBe(1);expect(a.allowances.concierge.used).toBe(1);expect(a.allowances.retake.used).toBe(1);
  expect(new Date(a.allowances.hunt.resetAt).toISOString()).toBe("2026-12-14T23:00:00.000Z");
});
it("a later store trial cannot extend the account's first 14-day trial",async()=>{
  await tier("trial");await clock("2026-12-12T20:00:00Z");
  await db.query("select entitlement_apply_event($1,'ios','second-trial','event','second-trial',$2,'trialing',$3,$4,false,$4,$3)",[user,PRODUCTS.monthly,"2026-12-26T20:00:00Z",now.toISOString()]);
  expect(await service.allowance(user)).toMatchObject({tier:"free",trialEligible:false});
  expect((await db.query("select * from entitlement_purchases")).rows).toHaveLength(1);
  // A verified store offer can describe a longer period; the server allowance still ends after 14 days.
  const native=(await db.query<{id:string}>("insert into users(email)values('native-trial@example.invalid')returning id")).rows[0]!.id;
  await clock("2026-11-28T20:00:00Z");
  await db.query("select entitlement_apply_event($1,'ios','long-trial','event-native','long-trial',$2,'trialing','2026-12-26T20:00Z',$3,false,$3,'2026-12-26T20:00Z')",[native,PRODUCTS.monthly,now.toISOString()]);
  await clock("2026-12-12T20:00:00Z");expect((await service.allowance(native)).tier).toBe("free");
});
it.each(["none","expired","revoked"])("%s falls back to free",async state=>{
  if(state==="expired"){await tier("trial");await clock("2026-12-12T20:00:00Z");}
  if(state==="revoked")await db.query("select entitlement_apply_event($1,'ios','revoked','event','revoked',$2,'revoked',$3,$4,false,null,null)",[user,PRODUCTS.monthly,new Date(now.getTime()+86400000).toISOString(),now.toISOString()]);
  const a=await service.allowance(user);expect(a.tier).toBe("free");expect(a.state).toBe(state);expect(a.allowances.hunt.left).toBe(3);expect(await admit("retake")).toBe("allowance_free");
});
it("staff source is named and cannot be supplied by the caller",async()=>{
  await db.query("update users set team=true where id=$1",[user]);
  for(let i=0;i<10;i++)expect(await admit("hunt")).toBe("admitted");
  expect(await service.allowance(user)).toMatchObject({tier:"free",source:"team",allowances:{hunt:{cap:null,left:null}}});
  await db.query("update users set team=false where id=$1",[user]);
  const judge=new EntitlementService(db,{enabled:true,judge:{email:"fixture@example.invalid"}});expect((await judge.allowance(user)).source).toBe("judge");
  expect((await service.allowance(user)).source).toBeNull();
});
it("new service flag off performs no reads or writes",async()=>{
  const query=vi.fn(async()=>{throw Error("No database work");});
  const off=new EntitlementService({query,exec:async()=>{}});
  expect(await off.admit(user,"hunt","fixture_key",fp)).toBe("disabled");expect(query).not.toHaveBeenCalled();
});
it("fingerprints are canonical and kind-bound",()=>{
  expect(membershipFingerprint("hunt",{a:1,b:2})).toBe(membershipFingerprint("hunt",{b:2,a:1}));
  expect(membershipFingerprint("hunt",{})).not.toBe(membershipFingerprint("retake",{}));
});
const poolPolicies=(t:"free"|"trial"|"member",daily=.8):BudgetPolicy[]=>[
  {pool:"claude",type:"global",since:"2026-11-28T00:00:00Z",cap:daily,total:25},
  {pool:"claude",type:"user",since:"2026-11-28T00:00:00Z",cap:10,userId:randomUUID(),tier:t},
  ...(t==="free"?[{pool:"claude" as const,type:"free_pool" as const,since:"2026-11-28T00:00:00Z",cap:daily*.5,tier:"free" as const}]:[]),
];
it("free pool holds are atomic under 10 parallel reservations and paid tiers use the remaining half",async()=>{
  const r=await Promise.allSettled(Array.from({length:10},()=>reserve(db,{pool:"claude",usd:.1,policies:poolPolicies("free")})));
  expect(r.filter(x=>x.status==="fulfilled")).toHaveLength(4);expect(r.filter(x=>x.status==="rejected")).toHaveLength(6);
  expect((await db.query("select tier from spend_reservations where pool='claude'")).rows).toEqual(Array.from({length:4},()=>({tier:"free"})));
  for(const x of r)if(x.status==="rejected"){expect(x.reason).toHaveProperty("getResponse",expect.any(Function));expect(await x.reason.getResponse().json()).toMatchObject({code:"allowance_pool",resetAt:"2026-11-29T00:00:00.000Z"});}
  const paid=await reserve(db,{pool:"claude",usd:.4,policies:poolPolicies("member")});expect(paid).not.toBe("slots");
  await expect(reserve(db,{pool:"claude",usd:.01,policies:poolPolicies("trial")})).rejects.toMatchObject({scope:"daily"});
});
it("free pool counts settled free usage, excludes known paid rows, and preserves the settlement tier",async()=>{
  await db.query("insert into spend_ledger(model,kind,cost_usd,created_at,tier)values('claude-old','fixture',.2,$1,'trial'),('claude-paid','fixture',.1,$1,'member')",[now.toISOString()]);
  const r=await reserve(db,{pool:"claude",usd:.1,policies:poolPolicies("free")});if(r==="slots")throw Error("slots");
  const usage={model:HAIKU_MODEL,inputTokens:1,cachedInputTokens:0,outputTokens:1,searches:0};await settle(db,r.id,null,"fixture",usage,.1,now);
  expect((await db.query("select tier from spend_ledger where reservation_id=$1",[r.id])).rows).toEqual([{tier:"free"}]);
  await expect(reserve(db,{pool:"claude",usd:.3,policies:poolPolicies("free")})).resolves.toHaveProperty("id");
  await expect(reserve(db,{pool:"claude",usd:.001,policies:poolPolicies("free")})).rejects.toBeDefined();
});
it("free pool SQL includes settled free spend when pending is zero",async()=>{
  await db.query("insert into spend_ledger(model,kind,cost_usd,created_at,tier)values('claude-test','fixture',.39,$1,'free')",[now.toISOString()]);
  await expect(reserve(db,{pool:"claude",usd:.02,policies:poolPolicies("free")})).rejects.toHaveProperty("status",429);
});
it.each(["spend","hold"])("legacy unclassified %s counts conservatively in free-pool SQL and readiness",async kind=>{
  let id:string|undefined;
  if(kind==="spend")await db.query("insert into spend_ledger(model,kind,cost_usd,created_at)values('claude-legacy','fixture',.39,$1)",[now.toISOString()]);
  else {const held=await reserve(db,{pool:"claude",usd:.39});if(held==="slots")throw Error("slots");id=held.id;}
  await expect(reserve(db,{pool:"claude",usd:.02,policies:poolPolicies("free")})).rejects.toHaveProperty("status",429);
  await expect(reserve(db,{pool:"claude",usd:.1,policies:poolPolicies("member")})).resolves.toHaveProperty("id");
  if(kind==="spend")await db.query("update spend_ledger set cost_usd=.4");else await db.query("update spend_reservations set usd=.4 where id=$1",[id]);
  await expect(assertFreePool(db,.8,now)).rejects.toHaveProperty("status",429);
});
it("free pool readiness uses half of the attested daily limit and resets at UTC midnight",async()=>{
  await db.query("insert into spend_ledger(model,kind,cost_usd,created_at,tier)values('claude-test','fixture',.4,$1,'free')",[now.toISOString()]);
  await expect(assertFreePool(db,.8,now)).rejects.toHaveProperty("status",429);
  await expect(assertFreePool(db,.8,new Date("2026-11-29T00:00:00Z"))).resolves.toBeUndefined();
});
it("membership sales ignore the free and personal caps while counting current global holds", async () => {
  const funding = fixturePolicy(now, { dailyUsd: 0.8, totalUsd: 10 });
  const deps = { db, now: () => now, inference: { apiKey: "fixture", keyOrganizationVerified: true, policy: {
    ...funding, limits: { ...funding.limits, callUsd: 0.05 },
  } } };
  await db.query("insert into spend_ledger(user_id,model,kind,cost_usd,created_at,tier) values ($1,$2,'fixture',.4,$3,'free')", [user, HAIKU_MODEL, now.toISOString()]);
  await expect(assertFreePool(db, 0.8, now)).rejects.toHaveProperty("status", 429);
  await expect(membershipSalesAvailable(deps)).resolves.toBe(true);
  const held = await reserve(db, { pool: "claude", usd: 0.4 });
  if (held === "slots") throw Error("unexpected slots");
  await expect(membershipSalesAvailable(deps)).resolves.toBe(false);
  await db.query("update spend_reservations set expires_at=statement_timestamp() where id=$1", [held.id]);
  await expect(membershipSalesAvailable(deps)).resolves.toBe(true);
  expect((await db.query("select state from spend_reservations")).rows).toEqual([{ state: "held" }]);
});
it("membership sales use UTC-month and lifetime headroom without writing warnings or holds", async () => {
  const policy = fixturePolicy(now, { dailyUsd: 1, totalUsd: 10 });
  const deps = { db, now: () => now, inference: { apiKey: "fixture", keyOrganizationVerified: true, policy: {
    ...policy,
    funding: { ...policy.funding, paymentMethodOnFile: false, workspaceMonthlyCapUsd: 2,
      expiresAtMs: now.getTime() + 5 * 86400000, keyExpiresAtMs: now.getTime() + 6 * 86400000 },
    limits: { ...policy.limits, callUsd: 0.05, monthlyUsd: 2 },
  } } };
  await db.query("insert into spend_ledger(model,kind,cost_usd,created_at) values ($1,'fixture',2,'2026-11-27T20:00Z')", [HAIKU_MODEL]);
  await expect(membershipSalesAvailable(deps)).resolves.toBe(false);
  await clock("2026-12-01T00:00:00Z");
  await expect(membershipSalesAvailable(deps)).resolves.toBe(true);
  await db.query("insert into spend_ledger(model,kind,cost_usd,created_at) values ($1,'fixture',8,'2026-10-27T20:00Z')", [HAIKU_MODEL]);
  await expect(membershipSalesAvailable(deps)).resolves.toBe(false);
  expect((await db.query("select * from inference_month_warnings")).rows).toHaveLength(0);
  expect((await db.query("select * from spend_reservations")).rows).toHaveLength(0);
});
it.each([["free",.25],["trial",.40],["member",.40]] as const)("%s account has the %s UTC-day dollar ceiling",async(t,cap)=>{
  await tier(t);const policy=fixturePolicy(now),respond=vi.fn(async()=>({id:"fixture",functionCalls:[],usage:{model:HAIKU_MODEL,inputTokens:1,cachedInputTokens:0,outputTokens:1,searches:0},costUsd:.01,text:"fixture",output:[],citations:[],searchQueries:[],raw:{}}));
  const deps={db,now:()=>now,entitlementsEnabled:true,inference:{apiKey:"synthetic",keyOrganizationVerified:true,policy,transport:{quote:()=>.01,respond}}};
  await db.query("insert into spend_ledger(user_id,model,kind,cost_usd,created_at,tier)values($1,$2,'fixture',$3,$4,$5)",[user,HAIKU_MODEL,cap-.005,now.toISOString(),t]);
  await inferenceReady(deps,user);await expect(inferenceFor(deps,user,"fixture").responses({input:"fixture"})).rejects.toMatchObject({scope:"user"});expect(respond).not.toHaveBeenCalled();
  await db.query("update spend_ledger set cost_usd=$1",[cap-.02]);await inferenceFor(deps,user,"fixture").responses({input:"fixture"});expect(respond).toHaveBeenCalledOnce();
  expect((await db.query("select tier from spend_reservations")).rows).toEqual([{tier:t}]);
  expect((await db.query("select tier from spend_ledger where reservation_id is not null")).rows).toEqual([{tier:t}]);
});
it("flag-off inference keeps the old person cap and null tier on holds and ledger",async()=>{
  await tier("member");const policy=fixturePolicy(now),respond=vi.fn(async()=>({id:"fixture",functionCalls:[],usage:{model:HAIKU_MODEL,inputTokens:1,cachedInputTokens:0,outputTokens:1,searches:0},costUsd:.01,text:"fixture",output:[],citations:[],searchQueries:[],raw:{}}));
  const deps={db,now:()=>now,entitlementsEnabled:false,inference:{apiKey:"synthetic",keyOrganizationVerified:true,policy,transport:{quote:()=>.01,respond}}};
  await db.query("insert into spend_ledger(user_id,model,kind,cost_usd,created_at)values($1,$2,'fixture',.245,$3)",[user,HAIKU_MODEL,now.toISOString()]);
  await expect(inferenceFor(deps,user,"fixture").responses({input:"fixture"})).rejects.toMatchObject({scope:"user"});
  await db.exec("truncate spend_ledger");await inferenceFor(deps,user,"fixture").responses({input:"fixture"});
  expect((await db.query("select tier from spend_reservations")).rows).toEqual([{tier:null}]);expect((await db.query("select tier from spend_ledger")).rows).toEqual([{tier:null}]);
});
it("staff keeps the selected pilot dollar limit and never takes the free pool",async()=>{
  await db.query("update users set team=true where id=$1",[user]);
  const policy=fixturePolicy(now),respond=vi.fn(async()=>({id:"fixture",functionCalls:[],usage:{model:HAIKU_MODEL,inputTokens:1,cachedInputTokens:0,outputTokens:1,searches:0},costUsd:.01,text:"fixture",citations:[],searchQueries:[],raw:{}}));
  const deps={db,now:()=>now,entitlementsEnabled:true,inference:{apiKey:"synthetic",keyOrganizationVerified:true,policy,transport:{quote:()=>.01,respond}}};
  await db.query("insert into spend_ledger(user_id,model,kind,cost_usd,created_at,tier)values(null,$2,'fixture',5,$3,'free'),($1,$2,'fixture',.245,$3,'staff')",[user,HAIKU_MODEL,now.toISOString()]);
  await expect(inferenceFor(deps,user,"fixture").responses({input:"fixture"})).rejects.toMatchObject({scope:"user"});
  await db.query("update spend_ledger set cost_usd=.20 where user_id=$1",[user]);await inferenceFor(deps,user,"fixture").responses({input:"fixture"});
  expect((await db.query("select tier from spend_reservations")).rows).toEqual([{tier:"staff"}]);
});
it("monthly warning fires at 80 percent only once under concurrency and again after UTC month rollover",async()=>{
  const warn=vi.spyOn(console,"warn").mockImplementation(()=>{});
  await db.query("insert into spend_ledger(model,kind,cost_usd,created_at)values('claude-unconfirmed','fixture',19.99,$1),('muse-spark','fixture',100,$1)",[now.toISOString()]);
  await reportInferenceMonth(db,now,25);expect(warn).not.toHaveBeenCalled();
  await db.query("insert into spend_ledger(model,kind,cost_usd,created_at)values('claude-haiku-5-5','fixture',.01,$1)",[now.toISOString()]);
  await Promise.all(Array.from({length:10},()=>reportInferenceMonth(db,now,25)));expect(warn).toHaveBeenCalledTimes(1);
  const event=JSON.parse(warn.mock.calls[0]![0]);expect(event).toEqual({event:"inference_month_80pct",monthStartMs:Date.parse("2026-11-01T00:00:00Z"),spendUsd:20,ceilingUsd:25,percent:80});
  expect(Object.entries(event).filter(([k])=>k!=="event").every(([,v])=>typeof v==="number")).toBe(true);
  const next=new Date("2026-12-01T00:00:00Z");await reportInferenceMonth(db,next,25);expect(warn).toHaveBeenCalledTimes(1);
  await db.query("insert into spend_ledger(model,kind,cost_usd,created_at)values('claude-test','fixture',20,$1)",[next.toISOString()]);
  await reportInferenceMonth(db,next,25);expect(warn).toHaveBeenCalledTimes(2);expect(await inferenceMonthStatus(db,next,25)).toMatchObject({spendUsd:20,ceilingUsd:25,percent:80});warn.mockRestore();
});
it("warning diagnostic failure does not change inference behavior",async()=>{
  await expect(reportInferenceMonth({query:async()=>{throw Error("fixture");},exec:db.exec},now,25)).resolves.toBeUndefined();
});
it.each([false,true])("monthly warning is wired after settlement, including unconfirmed=%s, with membership off",async fail=>{
  const policy=fixturePolicy(now);Object.assign(policy.funding,{paymentMethodOnFile:false,workspaceMonthlyCapUsd:25,keyExpiresAtMs:now.getTime()+3600000});policy.limits.monthlyUsd=25;
  const warn=vi.spyOn(console,"warn").mockImplementation(()=>{});
  await db.query("insert into spend_ledger(model,kind,cost_usd,created_at)values($1,'fixture',19.99,'2026-11-01T00:00Z')",[HAIKU_MODEL]);
  const deps={db,now:()=>now,entitlementsEnabled:false,inference:{apiKey:"synthetic",keyOrganizationVerified:true,policy,transport:{quote:()=>.01,respond:async()=>{if(fail)throw Error("Synthetic offline failure");return {id:"fixture",functionCalls:[],usage:{model:HAIKU_MODEL,inputTokens:1,cachedInputTokens:0,outputTokens:1,searches:0},costUsd:.01,text:"fixture",citations:[],searchQueries:[],raw:{}};}}}};
  await inferenceFor(deps,user,"research").responses({input:"fixture"}).catch(e=>{if(!fail)throw e;});
  expect(warn.mock.calls.filter(([line])=>String(line).includes('"event":"inference_month_80pct"'))).toHaveLength(1);warn.mockRestore();
});
