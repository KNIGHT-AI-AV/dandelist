import { act,createElement,useEffect } from "react";
import { create,type ReactTestRenderer } from "react-test-renderer";
import { afterEach,beforeEach,expect,it,vi } from "vitest";
const globals=globalThis as {IS_REACT_ACT_ENVIRONMENT?:boolean;IS_REACT_NATIVE_TEST_ENVIRONMENT?:boolean};
globals.IS_REACT_ACT_ENVIRONMENT=true;globals.IS_REACT_NATIVE_TEST_ENVIRONMENT=true;
const mocks=vi.hoisted(()=>({
  api:vi.fn(),session:1,platform:"web",owner:"a" as string|null,tasks:[] as {id:string;text:string;startedAt:number}[],
  focus:null as (()=>(()=>void)|void)|null,appState:null as ((state:string)=>void)|null,
}));
vi.mock("../auth",()=>({useAuth:()=>({status:mocks.owner?"signedIn":"signedOut",user:mocks.owner?{id:mocks.owner}:null,api:mocks.api}),currentSignIn:()=>mocks.session,bindToSignIn:(api:unknown)=>api}));
vi.mock("../activity",()=>({useTasks:()=>mocks.tasks}));
vi.mock("react-native",()=>({Platform:{get OS(){return mocks.platform;}},AppState:{addEventListener:(_name:string,fn:(state:string)=>void)=>{mocks.appState=fn;return{remove:()=>{mocks.appState=null;}};}}}));
vi.mock("expo-router",()=>({useFocusEffect:(callback:()=>void)=>{useEffect(callback,[callback]);mocks.focus=callback;}}));
import { MembershipState,useMembership,type Membership } from "./state";
import { surfaceAllowed } from "./surfaces";
const membership=():Membership=>({tier:"free",state:"none",source:null,trialEligible:true,surfaces:["S2","S8"],allowances:Object.fromEntries(["hunt","concierge","pick","retake"].map(k=>[k,{used:0,left:1,cap:1,resetAt:"2026-12-01T00:00:00Z"}])) as Membership["allowances"]});
const api=()=>vi.fn(async(path:string)=>path.endsWith("events")?new Response(null,{status:204}):Response.json(membership()));
const deferred=()=>{let resolve!:(response:Response)=>void;const promise=new Promise<Response>(r=>{resolve=r;});return{promise,resolve};};
let root:ReactTestRenderer|null=null;
beforeEach(()=>{mocks.owner="a";mocks.session=1;mocks.platform="web";mocks.tasks=[];mocks.api.mockReset().mockImplementation(api());});
afterEach(async()=>{await act(async()=>root?.unmount());root=null;vi.useRealTimers();});
it("state refresh reads server authority and emits changes",async()=>{
  const f=api(),s=new MembershipState(),heard=vi.fn();s.setOwner("a",f);const stop=s.subscribe(heard);await s.refresh();
  expect(s.read().value).toEqual(membership());expect(s.read().checkedAt).toBeGreaterThan(0);expect(heard).toHaveBeenCalled();stop();
});
it("state clears immediately on owner change and ignores late responses",async()=>{
  const wait=deferred(),s=new MembershipState();s.setOwner("a",()=>wait.promise);const old=s.refresh();s.setOwner("b",api());
  expect(s.read().value).toBeNull();await s.refresh();const current=s.read();wait.resolve(Response.json({...membership(),surfaces:["S1"]}));await old;expect(s.read()).toBe(current);
  s.setOwner(null,null);await s.refresh();expect(s.read().value).toBeNull();
});
it.each(["web","ios","android"])("keeps store-only offers on the appropriate platform and preserves the recovery hint (%s)",async platform=>{
  mocks.platform=platform;
  const s=new MembershipState();
  const billing:Membership["billing"]={platform:"ios",plan:"monthly",expiresAt:null,trialEndsAt:null,cancelAtPeriodEnd:false,recoveryPlatforms:["ios","android"]};
  s.setOwner("a",async()=>Response.json({...membership(),state:"expired",available:true,webCheckoutAvailable:false,billing}));
  await s.refresh();
  expect(s.read().value?.surfaces).toEqual(platform==="web"?[]:["S2","S8"]);
  expect(s.read().value).toMatchObject({available:true,webCheckoutAvailable:false,billing});
});
it("explicitly opening a web sales sheet cannot restore checkout in native-only mode",()=>{
  const m:Membership={...membership(),available:true,webCheckoutAvailable:false,tier:"member",state:"active",billing:{platform:"web",plan:"monthly",expiresAt:null,trialEndsAt:null,cancelAtPeriodEnd:false}};
  expect(surfaceAllowed(m,"S15",true,true,true)).toBe(false);
  expect(surfaceAllowed({...m,state:"grace",surfaces:["S16"]},"S16",true)).toBe(true);
});
it("state newest refresh wins within the same account",async()=>{
  const wait=deferred(),f=api(),s=new MembershipState();f.mockImplementationOnce(()=>wait.promise);s.setOwner("a",f);
  const old=s.refresh();await s.refresh();const current=s.read();wait.resolve(Response.json({...membership(),surfaces:["S1"]}));await old;expect(s.read()).toBe(current);
});
it.each([401,403,404,429,500])("state HTTP %s fails closed and clears earlier offers",async status=>{
  const f=api(),s=new MembershipState();s.setOwner("a",f);await s.refresh();f.mockResolvedValueOnce(new Response("{}",{status}));await s.refresh();expect(s.read()).toMatchObject({value:null,checkedAt:0});
});
it("only an exact 200 can supply membership authority",async()=>{const s=new MembershipState();s.setOwner("a",async()=>Response.json(membership(),{status:201}));await s.refresh();expect(s.read().value).toBeNull();});
it.each([null,{tier:"other"},{...membership(),surfaces:["S18"]},{...membership(),surfaces:[["S2"]]},{...membership(),state:"active"},{...membership(),tier:"member",surfaces:["S7"]},{...membership(),allowances:{}},{...membership(),allowances:{...membership().allowances,hunt:{used:-1}}}])("state invalid response fails closed %j",async payload=>{
  const s=new MembershipState();s.setOwner("a",async()=>Response.json(payload));await s.refresh();expect(s.read().value).toBeNull();
});
it("state transport failure leaves no offers",async()=>{const s=new MembershipState();s.setOwner("a",async()=>{throw Error("synthetic");});await s.refresh();expect(s.read().value).toBeNull();});
it("R3-1 only a server 404 establishes off; local clears and owner/session changes are unknown",async()=>{
  const s=new MembershipState(),f=vi.fn(async()=>new Response(null,{status:404}));expect(s.read().status).toBe("unknown");s.setOwner("a:1",f);
  expect(s.read().status).toBe("unknown");await s.refresh();expect(s.read().status).toBe("off");
  s.clear();expect(s.read()).toMatchObject({value:null,status:"unknown",revalidating:false});
  f.mockClear();expect(await s.fresh()).toBeNull();expect(await s.fresh(true)).toBeNull();expect(f).not.toHaveBeenCalled();
  s.setOwner("a:2",api());expect(s.read().status).toBe("unknown");await s.recheck();expect(s.read().status).toBe("valid");
});
it.each(["trial","member"])("S17 verified welcome is accepted for %s without accepting sales surfaces",async tier=>{
  const s=new MembershipState();s.setOwner("a",async()=>Response.json({...membership(),tier,state:tier==="trial"?"trialing":"active",surfaces:["S17"]}));
  await s.refresh();expect(s.read().value?.surfaces).toEqual(["S17"]);
});
it("app opens are cold start or return at 30-minute boundary",async()=>{
  const f=api(),s=new MembershipState();s.setOwner("a",f);await s.focus(0);await s.focus(1);
  s.background(100);await s.focus(100+30*60_000-1);
  expect(f.mock.calls.filter(([p])=>p.endsWith("events"))).toHaveLength(1);
  s.background(2_000_000);await s.focus(2_000_000+30*60_000);
  expect(f.mock.calls.filter(([p])=>p.endsWith("events"))).toHaveLength(2);
  expect(JSON.parse((f.mock.calls.find(([p])=>p.endsWith("events")) as unknown as [string,RequestInit])[1].body as string)).toEqual({action:"app_open"});
});
it("record requires server success, sends only IDs and refreshes membership",async()=>{
  const f=vi.fn(async(path:string,_init?:RequestInit)=>path.endsWith("events")?new Response(null,{status:204}):Response.json(membership())),s=new MembershipState();
  s.setOwner("a",f);expect(await s.record("S1","shown")).toBe(true);expect(f.mock.calls[0]?.[0]).toBe("/me/membership/events");
  expect(JSON.parse(String(f.mock.calls[0]?.[1]?.body))).toEqual({surface:"S1",action:"shown"});expect(f.mock.calls[1]?.[0]).toBe("/me/membership?checkoutState=1");
  f.mockResolvedValueOnce(new Response("{}",{status:409}));expect(await s.record("S7","shown")).toBe(false);expect(s.read().value).toEqual(membership());
});
it("late record acknowledgement cannot authorize another session",async()=>{
  const wait=deferred(),s=new MembershipState();s.setOwner("a",()=>wait.promise);const pending=s.record("S1","shown");s.setOwner("b",api());wait.resolve(new Response(null,{status:204}));expect(await pending).toBe(false);
});
it("late app-open acknowledgement cannot refresh another owner",async()=>{
  const wait=deferred(),s=new MembershipState(),other=api();s.setOwner("a",()=>wait.promise);const old=s.focus();s.setOwner("b",other);
  wait.resolve(new Response(null,{status:204}));await old;expect(other).not.toHaveBeenCalled();
});
it("request abort clears offers after the 15-second timeout",async()=>{
  vi.useFakeTimers();const s=new MembershipState();let aborted=false;
  s.setOwner("a",(_path,init)=>new Promise((_resolve,reject)=>{init?.signal?.addEventListener("abort",()=>{aborted=true;reject(Error("synthetic abort"));});}));
  const refresh=s.refresh();await vi.advanceTimersByTimeAsync(15000);expect(aborted).toBe(true);await refresh;expect(s.read().value).toBeNull();
});
it("hook refreshes on focus, foreground and hunt completion without screen wiring",async()=>{
  let value:ReturnType<typeof useMembership>|null=null;
  function Probe({revision}:{revision:number}){value=useMembership({huntRevision:revision});return null;}
  await act(async()=>{root=create(createElement(Probe,{revision:0}));});
  expect(mocks.api.mock.calls.some(([p])=>p==="/me/membership?checkoutState=1")).toBe(true);mocks.api.mockClear();
  await act(async()=>{mocks.focus?.();});expect(mocks.api).toHaveBeenCalledWith("/me/membership?checkoutState=1",expect.anything());mocks.api.mockClear();
  await act(async()=>{root!.update(createElement(Probe,{revision:1}));});expect(mocks.api).toHaveBeenCalled();mocks.api.mockClear();
  await act(async()=>{mocks.appState?.("background");mocks.appState?.("active");});expect(mocks.api).toHaveBeenCalled();
  mocks.tasks=[{id:"hunt",text:"",startedAt:0}];await act(async()=>{root!.update(createElement(Probe,{revision:1}));});mocks.api.mockClear();
  mocks.tasks=[];await act(async()=>{root!.update(createElement(Probe,{revision:1}));});expect(mocks.api).toHaveBeenCalled();
  mocks.owner="b";mocks.session++;await act(async()=>{root!.update(createElement(Probe,{revision:1}));});
  expect(value).not.toBeNull();
});
it("hook disabled never queries membership",async()=>{
  function Probe(){useMembership({enabled:false});return null;}
  await act(async()=>{root=create(createElement(Probe));});expect(mocks.api).not.toHaveBeenCalled();
});
it("navigation remounts do not become cold app opens after 30 minutes of foreground use",async()=>{
  vi.useFakeTimers();
  function Probe(){useMembership();return null;}
  await act(async()=>{root=create(createElement(Probe));});mocks.api.mockClear();
  await act(async()=>{await vi.advanceTimersByTimeAsync(31*60_000);root!.unmount();});
  await act(async()=>{root=create(createElement(Probe));});
  expect(mocks.api.mock.calls.filter(([path])=>path.endsWith("events"))).toHaveLength(0);
});

it.each([404,500,"error","invalid"])("R2-2 keeps a valid read while pending, then removes it on %s",async result=>{
  const f=api(),s=new MembershipState();s.setOwner("a",f);await s.refresh();const original=s.read().value;
  let resolve!:(r:Response)=>void,reject!:(e:Error)=>void;f.mockImplementationOnce(()=>new Promise((a,b)=>{resolve=a;reject=b;}));
  const pending=s.refresh();expect(s.read().value).toBe(original);expect(s.read().revalidating).toBe(true);
  expect(await s.record("S8","opened")).toBe(false);expect(s.read().value).toBe(original);
  if(result==="error")reject(Error("synthetic"));else resolve(result==="invalid"?Response.json({}):new Response(null,{status:result as number}));
  await pending;expect(s.read().value).toBeNull();expect(s.read().revalidating).toBe(false);
});
it("R2-2 a timeout removes the retained read even if transport ignores abort",async()=>{
  vi.useFakeTimers();const f=api(),s=new MembershipState();s.setOwner("a",f);await s.refresh();f.mockImplementationOnce(()=>new Promise(()=>{}));
  const pending=s.refresh();expect(s.read().value).not.toBeNull();await vi.advanceTimersByTimeAsync(15000);await pending;expect(s.read()).toMatchObject({value:null,status:"error"});
});

it("R2-2 event timeout clears the retained snapshot and releases its request",async()=>{
  vi.useFakeTimers();const f=api(),s=new MembershipState();s.setOwner("a",f);await s.refresh();f.mockImplementationOnce(()=>new Promise(()=>{}));
  const pending=s.record("S6","shown");expect(s.read().value).not.toBeNull();await vi.advanceTimersByTimeAsync(15000);expect(await pending).toBe(false);expect(s.read()).toMatchObject({value:null,status:"error"});
});
