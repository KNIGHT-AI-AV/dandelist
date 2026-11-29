import { createElement,useSyncExternalStore } from "react";
import { act,create,type ReactTestRenderer } from "react-test-renderer";
import { afterEach,expect,it,vi } from "vitest";
import { MembershipContext,type UI } from "../../lib/membership/ui";
import { MembershipState,type Membership } from "../../lib/membership/state";
(globalThis as {IS_REACT_ACT_ENVIRONMENT?:boolean}).IS_REACT_ACT_ENVIRONMENT=true;
const h=vi.hoisted(()=>({replace:vi.fn(),prefs:{daily:true,hour:9,minute:0,nudges:"weekly"},ask:{answer:"yes"},api:vi.fn()}));
vi.mock("expo-router",()=>({router:{push:vi.fn()}}));
vi.mock("react-native",()=>({AppState:{addEventListener:()=>({remove(){}})}}));
vi.mock("../../lib/auth",()=>({useAuth:()=>({status:"signedIn",user:{id:"a"}}),currentSignIn:()=>1}));
vi.mock("../../lib/activity",()=>({useTasks:()=>[]}));
vi.mock("../../lib/dandy",()=>({useDandy:()=>({name:"Hugo"})}));
vi.mock("../../lib/wishes",()=>({useWishes:()=>({status:"ready",wishes:[]})}));
vi.mock("../../lib/notifications",()=>({notifier:{available:true,replace:h.replace,openedBy:async()=>null,permission:async()=>"granted",onTap:()=>()=>{}}}));
vi.mock("../../lib/reminder-state",()=>({EMPTY_REMINDERS:{},useReminderState:()=>({prefs:h.prefs,ask:h.ask}),loadReminders:async()=>({prefs:h.prefs,ask:h.ask,planned:[],delivered:[],tapped:[],nudgesSent:0}),updateReminders:async()=>{}}));
import { Reminders } from "./reminders";
let root:ReactTestRenderer;
afterEach(async()=>{await act(async()=>root?.unmount());h.replace.mockClear();});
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
