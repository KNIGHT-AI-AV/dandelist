import { createElement,useSyncExternalStore } from "react";
import { act,create,type ReactTestRenderer } from "react-test-renderer";
import { afterEach,beforeEach,expect,it,vi } from "vitest";
import { MembershipContext,type UI } from "../../lib/membership/ui";
import { MembershipState,useMembership,type Membership } from "../../lib/membership/state";
import { planReminders as legacyPlan } from "../../lib/test-oracles/reminders-bd39978";
import { planReminders } from "../../lib/reminders";
(globalThis as {IS_REACT_ACT_ENVIRONMENT?:boolean}).IS_REACT_ACT_ENVIRONMENT=true;
const h=vi.hoisted(()=>({replace:vi.fn(),prefs:{daily:true,hour:9,minute:0,nudges:"weekly" as const},ask:{answer:"yes"},api:vi.fn(),listeners:new Set<(state:string)=>void>(),session:1}));
vi.mock("expo-router",()=>({router:{push:vi.fn()},useFocusEffect:()=>{}}));
vi.mock("react-native",()=>({AppState:{addEventListener:(_event:string,fn:(state:string)=>void)=>{h.listeners.add(fn);return{remove(){h.listeners.delete(fn);}};}}}));
vi.mock("../../lib/auth",()=>({useAuth:()=>({status:"signedIn",user:{id:"a"},api:h.api}),currentSignIn:()=>h.session,bindToSignIn:(api:unknown)=>api}));
vi.mock("../../lib/activity",()=>({useTasks:()=>[]}));
vi.mock("../../lib/dandy",()=>({useDandy:()=>({name:"Hugo"})}));
vi.mock("../../lib/wishes",()=>({useWishes:()=>({status:"ready",wishes:[]})}));
vi.mock("../../lib/notifications",()=>({notifier:{available:true,replace:h.replace,openedBy:async()=>null,permission:async()=>"granted",onTap:()=>()=>{}}}));
vi.mock("../../lib/reminder-state",()=>({EMPTY_REMINDERS:{},useReminderState:()=>({prefs:h.prefs,ask:h.ask}),loadReminders:async()=>({prefs:h.prefs,ask:h.ask,planned:[],delivered:[],tapped:[],nudgesSent:0}),updateReminders:async()=>{}}));
import { Reminders } from "./reminders";
let root:ReactTestRenderer;
beforeEach(()=>{h.session=1;h.api.mockReset();});
afterEach(async()=>{await act(async()=>root?.unmount());root=undefined!;h.replace.mockClear();vi.useRealTimers();vi.restoreAllMocks();});
it("R2-1 pending and transient failures never replace the existing notifications",async()=>{
  for(const status of ["pending","error"] as const){
    await act(async()=>{const node=createElement(MembershipContext.Provider,{value:{value:null,status} as UI},createElement(Reminders));if(root)root.update(node);else root=create(node);});
    expect(h.replace).not.toHaveBeenCalled();
  }
  await act(async()=>root.update(createElement(MembershipContext.Provider,{value:{value:null,status:"off"} as UI},createElement(Reminders))));
  expect(h.replace).toHaveBeenCalledTimes(1);expect(h.replace.mock.calls[0]![0].some((n:{kind:string})=>n.kind==="pick")).toBe(true);
});

const membership=(tier:Membership["tier"]):Membership=>({tier,state:tier==="free"?"none":tier==="trial"?"trialing":"active",source:null,trialEligible:false,surfaces:[],available:true,
  allowances:Object.fromEntries(["hunt","concierge","pick","retake"].map(k=>[k,{used:0,left:1,cap:1,resetAt:"2026-12-01T00:00:00Z"}])) as Membership["allowances"],
  billing:{platform:"web",plan:"monthly",expiresAt:"2026-12-02T00:00:00Z",trialEndsAt:"2026-12-02T00:00:00Z",cancelAtPeriodEnd:false}});
function WithStore({store}:{store:MembershipState}){
  const snapshot=useSyncExternalStore(store.subscribe,store.read,store.read);
  return createElement(MembershipContext.Provider,{value:snapshot as UI},createElement(Reminders));
}
it.each(["free","trial","member"] as const)("R3-1 local background clear after a valid %s answer never replaces notifications",async tier=>{
  vi.useFakeTimers();vi.setSystemTime(new Date("2026-11-28T12:00:00Z"));
  const store=new MembershipState();store.setOwner("a:1",async()=>Response.json(membership(tier)));await store.refresh();
  await act(async()=>{root=create(createElement(WithStore,{store}));});expect(h.replace).toHaveBeenCalledOnce();h.replace.mockClear();
  await act(async()=>store.background());
  expect(store.read()).toMatchObject({value:null,status:"unknown"});expect(h.replace).not.toHaveBeenCalled();
});

function WithLifecycle(){
  const snapshot=useMembership({lifetime:true});
  return createElement(MembershipContext.Provider,{value:snapshot as unknown as UI},createElement(Reminders));
}
const emit=async(state:string)=>{await act(async()=>{for(const listener of h.listeners)listener(state);});};
async function start(value:Membership|null){
  vi.useFakeTimers();vi.setSystemTime(new Date("2026-11-28T12:00:00Z"));vi.spyOn(Math,"random").mockReturnValue(0.5);
  h.api.mockImplementation(async(path:string)=>path.endsWith("events")?new Response(null,{status:204}):value?Response.json(value):new Response(null,{status:404}));
  await act(async()=>{root=create(createElement(WithLifecycle));});expect(h.replace).toHaveBeenCalledOnce();h.replace.mockClear();
}
const inputs=()=>({now:new Date(),prefs:h.prefs,delivered:[],lastWishAt:null,nudgesSent:0,dandyName:"Hugo",random:()=>0.5});
it.each(["404","offline"])("R3-2 flag off foreground waits for %s then replaces exactly once with bd39978 at that time",async result=>{
  await start(null);await emit("background");expect(h.replace).not.toHaveBeenCalled();
  await act(async()=>{vi.setSystemTime(new Date("2026-11-29T12:00:00Z"));});
  let resolve!:(r:Response)=>void,reject!:(e:Error)=>void;
  h.api.mockImplementation((path:string)=>path.endsWith("events")?Promise.resolve(new Response(null,{status:204})):new Promise<Response>((a,b)=>{resolve=a;reject=b;}));
  await emit("active");expect(h.replace).not.toHaveBeenCalled();
  await act(async()=>{if(result==="404")resolve(new Response(null,{status:404}));else reject(Error("synthetic offline"));});
  expect(h.replace).toHaveBeenCalledOnce();expect(h.replace.mock.calls[0]![0]).toEqual(legacyPlan(inputs()));
  h.replace.mockClear();await act(async()=>{await vi.advanceTimersByTimeAsync(120000);});expect(h.replace).not.toHaveBeenCalled();
});
it.each(["free","trial","member"] as const)("R3-2 %s foreground with unchanged fields replaces exactly once after valid 200",async tier=>{
  const value=membership(tier);await start(value);await emit("background");expect(h.replace).not.toHaveBeenCalled();
  vi.setSystemTime(new Date("2026-11-29T12:00:00Z"));
  let resolve!:(r:Response)=>void;h.api.mockImplementation((path:string)=>path.endsWith("events")?Promise.resolve(new Response(null,{status:204})):new Promise<Response>(r=>{resolve=r;}));
  await emit("active");expect(h.replace).not.toHaveBeenCalled();
  await act(async()=>{resolve(Response.json(value));});expect(h.replace).toHaveBeenCalledOnce();
  expect(h.replace.mock.calls[0]![0]).toEqual(planReminders({...inputs(),membership:value}));
  h.replace.mockClear();await act(async()=>{root.update(createElement(WithLifecycle));});expect(h.replace).not.toHaveBeenCalled();
});
it.each(["free","trial","member"] as const)("R3-2 %s foreground error defers until a later valid answer",async tier=>{
  const value=membership(tier);await start(value);await emit("background");h.api.mockRejectedValueOnce(Error("synthetic offline"));
  await emit("active");expect(h.replace).not.toHaveBeenCalled();
  await emit("active");expect(h.replace).toHaveBeenCalledOnce();
  expect(h.replace.mock.calls[0]![0]).toEqual(planReminders({...inputs(),membership:value}));
});
it("R3-2 a new sign-in cannot reuse the prior sign-in's off answer after an error",async()=>{
  await start(null);h.session++;h.api.mockImplementation(async(path:string)=>{if(path.endsWith("events"))return new Response(null,{status:204});throw Error("synthetic offline");});
  await act(async()=>{root.update(createElement(WithLifecycle));});await emit("active");
  expect(h.replace).not.toHaveBeenCalled();
});
