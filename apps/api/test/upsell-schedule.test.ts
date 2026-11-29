import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { afterAll,beforeAll,beforeEach,expect,it,vi } from "vitest";
import { migrate,type Db } from "../src/db";
import { createApp } from "../src/app";
import { EntitlementService,PRODUCTS } from "../src/entitlements";
import { eligibleSurfaces,scheduleSnapshot,recordUpsell,surfaceCycle,SURFACES,type Surface,type UpsellAction } from "../src/membership-schedule";
import { membershipRoutes } from "../src/membership";
import { signAccess } from "../src/tokens";
import { fixturePolicy } from "./fixture-app";

let pg:PGlite,db:Db,user:string,token:string,now:number;
const DAY=86400000,HOUR=3600000;
const jwtSecret="synthetic-secret-at-least-32-characters";
const deps=()=>({db,jwtSecret,codePepper:"synthetic-pepper-16",now:()=>new Date(now),webOrigins:[],mailer:{sendCode:async()=>{}},entitlementsEnabled:true,
  inference:{apiKey:"synthetic-unused",keyOrganizationVerified:true,policy:{...fixturePolicy(new Date(now),{dailyUsd:1,totalUsd:10}),limits:{...fixturePolicy(new Date(now),{dailyUsd:1,totalUsd:10}).limits,callUsd:0.05}},fetch:async()=>{throw Error("provider forbidden");}}});
const app=()=>createApp(deps());
const request=(action:unknown,who=token,target=app())=>target.request("/me/membership/events",{method:"POST",headers:{Authorization:`Bearer ${who}`,"Content-Type":"application/json"},body:JSON.stringify(action)});
const snapshot=async()=>scheduleSnapshot(db,user,await new EntitlementService(db,{enabled:true}).allowance(user));
const eligible=async()=>eligibleSurfaces(await snapshot(),now,true);
const event=async(surface:Surface|null,action:UpsellAction,ago=0,cycle:string|null=null)=>db.query("insert into membership_upsell_events(user_id,surface,action,at,cycle)values($1,$2,$3,$4,$5)",[user,surface,action,new Date(now-ago).toISOString(),cycle]);
async function openReady(){for(const ago of [2*HOUR,HOUR,0])await event(null,"app_open",ago);}
async function priced(n=1){for(let i=0;i<n;i++){
  const id=(await db.query<{id:string}>("insert into agent_runs(user_id,cache_key,status,draft,result)values($1,$2,'done','{}','{\"options\":[{}]}')returning id",[user,randomUUID()])).rows[0]!.id;
  await db.query("insert into wishes(user_id,name,kind,details)values($1,'Synthetic','buy',$2)",[user,JSON.stringify({agent:{runId:id}})]);
}}
async function tier(t:"trial"|"member"|"grace"){
  const service=new EntitlementService(db,{enabled:true});
  if(t==="trial")await service.startTrial(user,"web");
  else await db.query("select entitlement_apply_event($1,'web','sub_schedule',$2,'sub_schedule',$3,$4,$5,$6,false,null,null,null)",[user,randomUUID(),PRODUCTS.monthly,t==="grace"?"grace":"active",new Date(now+30*DAY).toISOString(),new Date(now).toISOString()]);
}
beforeAll(async()=>{
  pg=new PGlite();db={query:(q,p)=>pg.query(q,p) as never,exec:q=>pg.exec(q)};await migrate(db);
  await db.exec("create table test_clock(at timestamptz);create function test_now()returns timestamptz language sql as $$select at from test_clock$$");
  for(const file of ["032_entitlements.sql","035_free_tier.sql","040_pick_day.sql","041_upsell_events.sql"]){
    const sql=await readFile(new URL(`../sql/${file}`,import.meta.url),"utf8");
    for(const fn of sql.match(/create (?:or replace )?function[\s\S]*?\$\$;/g)??[])await db.exec(fn.replace("create function","create or replace function").replaceAll("clock_timestamp()","test_now()"));
  }
});
afterAll(async()=>{await pg.close();});
beforeEach(async()=>{
  await db.exec("truncate users cascade;truncate test_clock");now=Date.parse("2026-11-28T20:00:00Z");await db.query("insert into test_clock values($1)",[new Date(now).toISOString()]);
  user=(await db.query<{id:string}>("insert into users(email,ai_consent_version,created_at)values('schedule@fixture.invalid',2,$1)returning id",[new Date(now-3*DAY).toISOString()])).rows[0]!.id;
  const sid=(await db.query<{id:string}>("insert into sessions(user_id,refresh_hash,expires_at)values($1,'synthetic',$2)returning id",[user,new Date(now+100*DAY).toISOString()])).rows[0]!.id;
  token=await signAccess(jwtSecret,user,sid,Math.floor(now/1000));
});
it("G1 no authentication or consent means no surface or event",async()=>{
  expect((await request({action:"app_open"},"")).status).toBe(401);
  await db.query("update users set ai_consent_version=null where id=$1",[user]);
  expect((await request({action:"app_open"})).status).toBe(403);
  expect((await app().request("/me/membership",{headers:{Authorization:`Bearer ${token}`}})).status).toBe(403);
  expect(await eligible()).toEqual([]);
  expect((await db.query("select * from membership_upsell_events")).rows).toEqual([]);
});
it.each(["trial","member","grace"] as const)("G2 never sells other surfaces to %s",async t=>{
  await tier(t);await priced(2);await openReady();
  const ids=await eligible();expect(ids.every(id=>["S11","S15","S16","S17"].includes(id))).toBe(true);
  expect((await request({surface:"S7",action:"opened"})).status).toBe(409);
});
it.each([DAY-1,DAY,7*DAY-1,7*DAY])("G4 rolling windows boundary %s",async ago=>{
  await openReady();await event("S1","shown",ago);
  if(ago>=DAY)await event("S12","shown",2*DAY);
  expect((await eligible()).includes("S7")).toBe(ago>=7*DAY);
});
it("G4 cross-device atomic display counts one successful claim",async()=>{
  await priced();const s=await snapshot();
  const results=await Promise.all([recordUpsell(db,user,s,"S1","shown",now,true),recordUpsell({...db},user,s,"S1","shown",now,true)]);
  expect(results.sort()).toEqual(["recorded","stale"]);
  expect((await eligible()).includes("S1")).toBe(false);
});
it("G4 user-opened sheets remain available and uncounted after caps",async()=>{
  await openReady();await event("S1","shown");await event("S12","shown",2*DAY);
  for(let i=0;i<3;i++)expect((await request({surface:"S7",action:"opened"})).status).toBe(204);
  const s=await snapshot();expect(s.events.filter(e=>e.action==="shown")).toHaveLength(2);
  s.events=s.events.filter(e=>e.action!=="shown");expect(eligibleSurfaces(s,now,true)).toContain("S7");
});
it.each([[1,7],[2,30],[3,30],[4,90]] as const)("G5 %s dismissals backs off %s days with exact boundary",async(count,gap)=>{
  await openReady();
  for(let i=0;i<count;i++)await event("S7","dismissed",gap*DAY-1+i);
  expect(await eligible()).not.toContain("S7");
  await db.query("update membership_upsell_events set at=at-interval '1 millisecond' where action='dismissed'");
  expect(await eligible()).toContain("S7");
});
it("G5 opening membership resets the dismissal sequence",async()=>{
  await openReady();for(let i=0;i<4;i++)await event("S7","dismissed",DAY+i);
  expect(await eligible()).not.toContain("S7");await event("S8","opened");expect(await eligible()).toContain("S7");
});
it.each(["unavailable","expired-key"])("G7 %s removes every surface and refuses events",async reason=>{
  await priced();const d=deps();
  if(reason==="unavailable")d.inference.apiKey="";
  else {now=Date.parse("2026-12-14T00:00:00Z");d.inference.policy=fixturePolicy(new Date(now-2*HOUR),{dailyUsd:1,totalUsd:10});}
  const target=createApp(d);const sid=(await db.query<{id:string}>("select id from sessions where user_id=$1",[user])).rows[0]!.id;
  const fresh=await signAccess(jwtSecret,user,sid,Math.floor(now/1000));
  const res=await target.request("/me/membership",{headers:{Authorization:`Bearer ${fresh}`}});
  expect((await res.json() as {surfaces:string[]}).surfaces).toEqual([]);
  expect((await request({surface:"S1",action:"shown"},fresh,target)).status).toBe(409);
});
it("S1 waits for successful kept research and shows once per account",async()=>{
  expect(await eligible()).not.toContain("S1");await priced();expect(await eligible()).toContain("S1");
  await event("S1","shown",8*DAY);expect(await eligible()).not.toContain("S1");
});
it("free static surfaces stay present and S17 waits for verification",async()=>{
  expect(await eligible()).toEqual(["S2","S4","S6","S8","S9","S14"]);
});
it.each(["trial","member","grace"] as const)("S17 acknowledges verified %s once per cycle for either display action",async t=>{
  await tier(t);expect(await eligible()).toContain("S17");
  const cycle=surfaceCycle(await snapshot(),"S17");expect(cycle).not.toBeNull();
  expect((await request({surface:"S17",action:t==="trial"?"shown":"opened"})).status).toBe(204);
  expect(await eligible()).not.toContain("S17");
  expect((await request({surface:"S17",action:"opened"})).status).toBe(409);
  expect((await request({surface:"S17",action:"shown"})).status).toBe(409);
  expect((await snapshot()).events.filter(e=>e.surface==="S17")).toHaveLength(1);
});
it("S17 trial replay and paid renewals do not create a welcome; a new purchase does",async()=>{
  await tier("trial");await request({surface:"S17",action:"shown"});
  await new EntitlementService(db,{enabled:true}).startTrial(user,"web");expect(await eligible()).not.toContain("S17");
  await tier("member");expect(await eligible()).toContain("S17");await request({surface:"S17",action:"opened"});
  await db.query("update entitlement_purchases set expires_at=expires_at+interval '1 month',event_at=event_at+interval '1 day' where user_id=$1",[user]);
  expect(await eligible()).not.toContain("S17");
  await db.query("select entitlement_apply_event($1,'web','sub_new_purchase','evt_new_purchase','sub_new_purchase',$2,'active',$3,$4,false,null,null,null)",[user,PRODUCTS.annual,new Date(now+60*DAY).toISOString(),new Date(now+2*DAY).toISOString()]);
  expect(await eligible()).toContain("S17");
});
it("S17 concurrent claims acknowledge a verified purchase once across devices",async()=>{
  await tier("member");const s=await snapshot();
  expect((await Promise.all([recordUpsell(db,user,s,"S17","shown",now,true),recordUpsell(db,user,s,"S17","opened",now,true)])).sort()).toEqual(["recorded","stale"]);
});
it("S17 free accounts cannot manufacture a welcome by opening it",async()=>{
  expect((await request({surface:"S17",action:"opened"})).status).toBe(409);
  expect((await snapshot()).events).toEqual([]);
});
it.each(["S4","S8"] as const)("%s can acknowledge paid account information with no automatic sales eligibility",async surface=>{
  await tier("member");expect(await eligible()).not.toContain(surface);
  expect((await request({surface,action:"opened"})).status).toBe(204);
});
it("membership returns only server billing facts for a verified purchase",async()=>{
  await tier("member");const res=await app().request("/me/membership",{headers:{Authorization:`Bearer ${token}`}});
  expect(await res.json()).toMatchObject({tier:"member",available:true,billing:{platform:"web",plan:"monthly",expiresAt:new Date(now+30*DAY).toISOString(),cancelAtPeriodEnd:false}});
});
it("unavailable AI still permits a manual informational S8 acknowledgement",async()=>{
  const s=await snapshot();expect(eligibleSurfaces(s,now,false)).toEqual([]);
  expect(await recordUpsell(db,user,s,"S8","opened",now,false)).toBe("recorded");
});
it("G4 one sheet per 24 hours allows the exact daily boundary",async()=>{
  await openReady();await event("S1","shown",DAY-1);expect(await eligible()).not.toContain("S7");
  await db.query("update membership_upsell_events set at=at-interval '1 millisecond' where action='shown'");expect(await eligible()).toContain("S7");
});
it("S5 also skips membership opened through inline entry surfaces",async()=>{
  await priced(2);await event("S8","opened",DAY-1);expect(await eligible()).not.toContain("S5");
});
it("S3 last research appears once per UTC calendar month",async()=>{
  const s=await snapshot();s.membership.allowances.hunt.left=1;expect(eligibleSurfaces(s,now,true)).toContain("S3");
  await event("S3","shown");s.events=(await snapshot()).events;expect(eligibleSurfaces(s,now,true)).not.toContain("S3");
  expect(eligibleSurfaces(s,Date.parse("2026-12-01T00:00Z"),true)).toContain("S3");
});
it.each([72*HOUR-1,72*HOUR])("S5 waits for second kept result and 72 hours: %s",async ago=>{
  expect(await eligible()).not.toContain("S5");await priced(2);await event("S5","shown",ago);
  expect((await eligible()).includes("S5")).toBe(ago>=72*HOUR);
});
it.each(["shown","opened"] as const)("S5 skips any sheet %s within 24 hours including user opened",async action=>{
  await priced(2);await event("S4",action,DAY-1);expect(await eligible()).not.toContain("S5");
  await db.query("update membership_upsell_events set at=at-interval '1 millisecond'");expect(await eligible()).toContain("S5");
});
it("S7 third app open and 48-hour signup boundaries, only on app open",async()=>{
  await event(null,"app_open",HOUR);await event(null,"app_open");expect(await eligible()).not.toContain("S7");
  await event(null,"app_open",2*HOUR);await db.query("update users set created_at=$2 where id=$1",[user,new Date(now-48*HOUR+1).toISOString()]);
  expect(await eligible()).not.toContain("S7");await db.query("update users set created_at=created_at-interval '1 millisecond' where id=$1",[user]);
  expect(await eligible()).toContain("S7");expect(eligibleSurfaces(await snapshot(),now+5*60_000,true)).not.toContain("S7");
});
it("S7 weekly show cadence ends exactly at seven rolling days",async()=>{
  await openReady();await event("S7","shown",7*DAY-1);expect(await eligible()).not.toContain("S7");
  await db.query("update membership_upsell_events set at=at-interval '1 millisecond' where action='shown'");expect(await eligible()).toContain("S7");
});
it.each(["shown","dismissed"] as const)("S10 %s suppresses teaser for a rolling day",async action=>{
  const s=await snapshot();s.membership.allowances.pick.left=0;expect(eligibleSurfaces(s,now,true)).toContain("S10");
  await event("S10",action,DAY-1);s.events=(await snapshot()).events;expect(eligibleSurfaces(s,now,true)).not.toContain("S10");
  expect(eligibleSurfaces(s,now+1,true)).toContain("S10");
});
it("S11 only in the final two trial days",async()=>{
  await tier("trial");const s=await snapshot();s.entitlement.trial_ends_at=new Date(now+2*DAY+1).toISOString();
  expect(eligibleSurfaces(s,now,true)).not.toContain("S11");expect(eligibleSurfaces(s,now+1,true)).toContain("S11");
  expect(eligibleSurfaces(s,now+2*DAY+1,true)).not.toContain("S11");
});
it("S12 is once per ended trial, with no-card history retained",async()=>{
  await tier("trial");await db.query("update entitlements set trial_started_at=$2,trial_ends_at=$3,expires_at=$3 where user_id=$1",[user,new Date(now-15*DAY).toISOString(),new Date(now-DAY).toISOString()]);
  await openReady();const s=await snapshot();expect(eligibleSurfaces(s,now,true)).toContain("S12");
  await event("S12","shown",8*DAY,surfaceCycle(s,"S12"));expect(await eligible()).not.toContain("S12");
});
it("S13 is once per lapse after 30 days and resets on a new lapse",async()=>{
  await tier("member");await db.query("update entitlement_purchases set state='expired',expires_at=$2 where user_id=$1",[user,new Date(now-30*DAY+1).toISOString()]);await openReady();
  expect(await eligible()).not.toContain("S13");await db.query("update entitlement_purchases set expires_at=expires_at-interval '1 millisecond'");
  const s=await snapshot();expect(eligibleSurfaces(s,now,true)).toContain("S13");await event("S13","shown",8*DAY,surfaceCycle(s,"S13"));
  expect(await eligible()).not.toContain("S13");await db.query("update entitlement_purchases set expires_at=expires_at-interval '1 day'");expect(await eligible()).toContain("S13");
});
it("S13 never treats an expired store trial as a paid lapse",async()=>{
  const trialStart=new Date(now-45*DAY).toISOString(),trialEnd=new Date(now-31*DAY).toISOString();
  await db.query("select entitlement_apply_event($1,'ios','store_trial_only','trial_start','store_trial_only',$2,'trialing',$3,$4,false,$4,$3,null)",[user,PRODUCTS.monthly,trialEnd,trialStart]);
  await db.query("select entitlement_apply_event($1,'ios','store_trial_only','trial_end','store_trial_only',$2,'expired',$3,$3,false,null,null,null)",[user,PRODUCTS.monthly,trialEnd]);
  await openReady();expect(await eligible()).not.toContain("S13");expect((await snapshot()).purchases[0]!.upsell_paid).toBe(false);
});
it("S15 two verified period extensions, no replay or recovery renewal, once",async()=>{
  await tier("member");expect(await eligible()).not.toContain("S15");
  await db.query("update entitlement_purchases set expires_at=expires_at+interval '1 month',event_at=event_at+interval '1 day' where user_id=$1",[user]);
  expect(await eligible()).not.toContain("S15");
  await db.query("update entitlement_purchases set state='grace' where user_id=$1",[user]);
  await db.query("update entitlement_purchases set state='active',event_at=event_at+interval '1 hour' where user_id=$1",[user]);
  expect((await snapshot()).purchases[0]!.upsell_renewals).toBe(1);
  await db.query("update entitlement_purchases set expires_at=expires_at,event_at=event_at where user_id=$1",[user]);
  expect((await snapshot()).purchases[0]!.upsell_renewals).toBe(1);
  await db.query("update entitlement_purchases set expires_at=expires_at+interval '1 month',event_at=event_at+interval '1 day' where user_id=$1",[user]);
  expect(await eligible()).toContain("S15");await event("S15","shown",100*DAY);expect(await eligible()).not.toContain("S15");
  await db.query("update entitlement_purchases set upsell_renewals=0,state='grace' where user_id=$1",[user]);
  // Trigger owns the renewal value and preserves it on same-period recovery.
  const before=(await snapshot()).purchases[0]!.upsell_renewals;
  await db.query("update entitlement_purchases set state='active',event_at=event_at+interval '1 hour' where user_id=$1",[user]);
  expect((await snapshot()).purchases[0]!.upsell_renewals).toBe(before);
});
it("S16 only during billing grace",async()=>{expect(await eligible()).not.toContain("S16");await tier("grace");expect(await eligible()).toContain("S16");});
it("G8 G9 IDs only, no copy or marketing channel in the schedule contract",async()=>{
  const res=await app().request("/me/membership",{headers:{Authorization:`Bearer ${token}`}});const body=await res.json() as Record<string,unknown>;
  expect(Object.keys(body).sort()).toEqual(["tier","state","source","trialEligible","allowances","surfaces","available","billing"].sort());
  expect(body).toMatchObject({available:true,billing:{platform:null,plan:null,expiresAt:null,trialEndsAt:null,cancelAtPeriodEnd:false}});
  expect((body.surfaces as string[]).every(id=>SURFACES.includes(id as Surface))).toBe(true);expect(res.headers.get("Cache-Control")).toBe("no-store");
  expect((await request({surface:"S7",action:"shown",channel:"push"})).status).toBe(400);
});
it("G10 eligibility reads no income comfort or savings tables or columns",async()=>{
  const spy=vi.spyOn(db,"query");await snapshot();const sql=spy.mock.calls.map(([q])=>q).join("\n");spy.mockRestore();
  expect(sql).not.toMatch(/\b(income|comfort|savings|money|notes|profiles|spend_ledger)\b/i);
  const source=await readFile(new URL("../src/membership-schedule.ts",import.meta.url),"utf8");expect(source).not.toMatch(/\b(income|comfort|savings)\b/i);
});
it.each([{surface:"S0",action:"shown"},{surface:"S18",action:"shown"},{surface:"S7",action:"click"},{surface:"S7",action:"app_open"},{action:"app_open",at:"2026-11-28T19:57:59Z"},{action:"app_open",at:"2026-11-28T20:02:01Z"},{action:"app_open",account:"other"}])("events reject invalid or untrusted payload %j",async body=>{
  expect((await request(body)).status).toBe(400);expect((await snapshot()).events).toHaveLength(0);
});
it("events enforce body bound before parsing",async()=>{expect((await request({action:"app_open",extra:"x".repeat(600)})).status).toBe(413);});
it("events use server time within skew and count client reported opens",async()=>{
  expect((await request({action:"app_open",at:new Date(now+120000).toISOString()})).status).toBe(204);
  expect((await request({action:"app_open"})).status).toBe(204);expect((await snapshot()).events).toHaveLength(2);expect(new Date((await snapshot()).events[0]!.at).getTime()).toBe(now);
  const s=await snapshot();expect(await recordUpsell(db,user,s,null,"app_open",now+30*60_000,true)).toBe("recorded");
});
it("events rate limit across devices at exact hourly boundary",async()=>{
  for(let i=0;i<120;i++)await event("S8","opened",HOUR-1);
  expect((await request({surface:"S8",action:"opened"})).status).toBe(429);
  now+=1;expect((await request({surface:"S8",action:"opened"})).status).toBe(204);
});
it("events daily bound is independent of the hourly rate",async()=>{
  await db.query("insert into membership_upsell_events(user_id,surface,action,at)select $1,'S8','opened',$2 from generate_series(1,1000)",[user,new Date(now-2*HOUR).toISOString()]);
  expect((await request({surface:"S8",action:"opened"})).status).toBe(429);
});
it("events storage bound fails closed at 10000 retained account events",async()=>{
  await db.query("insert into membership_upsell_events(user_id,surface,action,at)select $1,'S8','opened',$2 from generate_series(1,10000)",[user,new Date(now-100*DAY).toISOString()]);
  expect(await eligible()).toEqual([]);expect((await request({surface:"S8",action:"opened"})).status).toBe(429);
});
it("event admission refuses a tier change since the eligibility snapshot",async()=>{
  await priced();const s=await snapshot();await tier("member");expect(await recordUpsell(db,user,s,"S1","shown",now,true)).toBe("stale");
});
it("G7 actual key-expiry attestation suppresses at 2026-12-14 boundary",async()=>{
  await priced();const d=deps(),expires=Date.parse("2026-12-14T00:00:00Z");
  Object.assign(d.inference.policy.funding,{paymentMethodOnFile:false,workspaceMonthlyCapUsd:25,keyExpiresAtMs:expires,expiresAtMs:expires});d.inference.policy.limits.monthlyUsd=25;
  const target=createApp(d),sid=(await db.query<{id:string}>("select id from sessions where user_id=$1",[user])).rows[0]!.id;
  for(const [at,expected] of [[expires-1,true],[expires,false]] as const){
    now=at;const fresh=await signAccess(jwtSecret,user,sid,Math.floor(now/1000));
    const res=await target.request("/me/membership",{headers:{Authorization:`Bearer ${fresh}`}});
    expect(((await res.json() as {surfaces:string[]}).surfaces).includes("S1")).toBe(expected);
  }
});
it("events require a displayed surface before dismissal or conversion",async()=>{
  expect((await request({surface:"S7",action:"dismissed"})).status).toBe(409);
  expect((await request({surface:"S8",action:"opened"})).status).toBe(204);
  for(const action of ["dismissed","converted"])expect((await request({surface:"S8",action})).status).toBe(204);
});
it("events cascade with account deletion",async()=>{
  await request({action:"app_open"});await event("S7","dismissed");await expect(db.query("delete from users where id=$1",[user])).resolves.toBeDefined();
  expect((await db.query("select * from membership_upsell_events")).rows).toEqual([]);
  expect((await db.query("select * from membership_upsell_requests")).rows).toEqual([]);
});
it("replayed dismissal counts once for its displayed sheet",async()=>{
  await priced();expect((await request({surface:"S1",action:"shown"})).status).toBe(204);
  for(let i=0;i<3;i++)expect((await request({surface:"S1",action:"dismissed"})).status).toBe(204);
  expect((await snapshot()).events.filter(e=>e.action==="dismissed")).toHaveLength(1);
});
it("request limiter bounds invalid requests across service instances",async()=>{
  for(let i=0;i<120;i++)expect((await request({action:"invalid"})).status).toBe(400);
  expect((await request({action:"invalid"})).status).toBe(429);expect((await snapshot()).events).toHaveLength(0);
  now+=60_000;expect((await request({action:"invalid"})).status).toBe(400);
});
it("S7 third reported cold start counts even within 30 minutes",async()=>{
  for(let i=0;i<3;i++){
    expect((await request({action:"app_open"})).status).toBe(204);
    expect((await eligible()).includes("S7")).toBe(i===2);
  }
});
it("user-opened trial timeline and monthly settings card ignore automatic timing",async()=>{
  await tier("trial");expect(await eligible()).not.toContain("S11");
  expect((await request({surface:"S11",action:"opened"})).status).toBe(204);
  await tier("member");expect(await eligible()).not.toContain("S15");
  expect((await request({surface:"S15",action:"opened"})).status).toBe(204);
});
it("converted telemetry never grants membership or invokes a provider",async()=>{
  expect((await request({surface:"S8",action:"opened"})).status).toBe(204);
  expect((await request({surface:"S8",action:"converted"})).status).toBe(204);
  expect((await new EntitlementService(db,{enabled:true}).allowance(user)).tier).toBe("free");
  expect((await db.query("select * from spend_ledger")).rows).toEqual([]);
});
it("flag off mounts nothing and schedule queries never run",async()=>{
  const spy=vi.spyOn(db,"query");const off=createApp({...deps(),entitlementsEnabled:false});
  expect((await request({action:"app_open"},token,off)).status).toBe(404);
  expect((await off.request("/me/membership")).status).toBe(404);
  expect((await membershipRoutes({...deps(),entitlementsEnabled:false}).request("/" )).status).toBe(404);
  expect(spy).not.toHaveBeenCalled();spy.mockRestore();
});
