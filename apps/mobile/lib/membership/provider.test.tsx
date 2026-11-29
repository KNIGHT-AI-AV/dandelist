import { createElement,useEffect } from "react";
import { act,create,type ReactTestRenderer } from "react-test-renderer";
import { afterEach,beforeEach,expect,it,vi } from "vitest";
import type { Membership } from "./state";
import type { UI,PendingResearch } from "./ui";
(globalThis as {IS_REACT_ACT_ENVIRONMENT?:boolean}).IS_REACT_ACT_ENVIRONMENT=true;
const h=vi.hoisted(()=>({owner:"a" as string|null,session:1,consent:"accepted",route:"/wishes/new",platform:"web",status:200,api:vi.fn(),link:vi.fn(),replace:vi.fn(),help:false,eventWait:null as Promise<Response>|null,billing:"trial",value:null as Membership|null,tasks:[] as object[],appState:null as ((s:string)=>void)|null}));
vi.mock("react-native",()=>({Platform:{get OS(){return h.platform;}},Linking:{openURL:(url:string)=>h.link(url)},AppState:{addEventListener:(_n:string,fn:(s:string)=>void)=>{h.appState=fn;return {remove(){}};}}}));
vi.mock("expo-router",()=>({usePathname:()=>h.route,useFocusEffect:(fn:()=>void)=>useEffect(fn,[fn]),router:{replace:(url:unknown)=>h.replace(url)}}));
vi.mock("../auth",()=>({currentSignIn:()=>h.session,bindToSignIn:(api:unknown)=>api,useAuth:()=>({status:h.owner?"signedIn":"signedOut",user:h.owner?{id:h.owner}:null,api:h.api})}));
vi.mock("../account-consent",()=>({useAccountConsent:()=>({state:h.consent})}));
vi.mock("../activity",()=>({useTasks:()=>h.tasks}));
vi.mock("../wishes",()=>({useWishes:()=>({wishes:[]})}));
vi.mock("../help-sheet",()=>({useHelpSheet:()=>h.help?{}:null}));
vi.mock("./checkout",async()=>{const actual=await vi.importActual<typeof import("./checkout")>("./checkout");return {...actual,redirectBilling:(url:string)=>h.link(url)};});
vi.mock("../../components/membership/membership-sheet",()=>({MembershipOverlay:(props:object)=>createElement("Sheet",props)}));
const {MembershipProvider}=await import("./provider");
const {useMembershipUI}=await import("./ui");
const base=():Membership=>({tier:"free",state:"none",source:null,trialEligible:true,available:true,surfaces:["S2","S4","S8","S14"],billing:{platform:null,plan:null,expiresAt:null,trialEndsAt:null,cancelAtPeriodEnd:false},allowances:Object.fromEntries(["hunt","concierge","pick","retake"].map(k=>[k,{used:3,left:0,cap:3,resetAt:"2026-12-01T00:00:00Z"}])) as Membership["allowances"]});
let root:ReactTestRenderer|null=null,ui:UI;
function Probe(){ui=useMembershipUI();return createElement("Probe",{value:ui.value});}
const mount=async()=>act(async()=>{const node=createElement(MembershipProvider,{children:createElement(Probe)});if(root)root.update(node);else root=create(node);});
const sheets=()=>root!.root.findAllByType("Sheet" as never);
const pending=():PendingResearch=>({kind:"hunt",title:"Synthetic wish",resume:vi.fn(),free:vi.fn(),intent:{type:"wish",text:"Synthetic wish"}});
beforeEach(()=>{
  Object.assign(h,{owner:"a",session:1,consent:"accepted",route:"/wishes/new",platform:"web",status:200,help:false,eventWait:null,billing:"trial",value:base(),tasks:[]});vi.clearAllMocks();
  h.api.mockImplementation(async(path:string,init?:RequestInit)=>{
    if(path==="/me/membership")return h.status===200?Response.json(h.value):new Response("{}",{status:h.status});
    if(path.endsWith("/events")){
      const b=JSON.parse(String(init?.body));
      if(b.action!=="app_open"&&h.eventWait)return h.eventWait;
      if(b.surface==="S17"&&["shown","opened"].includes(b.action))h.value={...h.value!,surfaces:[]};
      return new Response(null,{status:204});
    }
    if(path==="/me/billing/trial"){
      h.value={...base(),tier:"trial",state:"trialing",trialEligible:false,surfaces:["S17"]};return Response.json({access:{state:"trialing"}});
    }
    if(path==="/me/billing/checkout")return h.billing==="redirect"?Response.json({url:"https://checkout.stripe.com/c/test"}):Response.json({code:h.billing,platform:"ios"},{status:h.billing==="ai_unavailable"?503:409});
    if(path==="/me/billing/portal")return Response.json({url:"https://billing.stripe.com/p/session/test"});
    throw Error("unexpected local request");
  });
});
afterEach(async()=>{await act(async()=>root?.unmount());root=null;vi.useRealTimers();});
it.each(["composer","research","settings","chrome","membership","return"])("200 gate suppresses every connected %s entry on 404",async _place=>{h.status=404;await mount();expect(ui.value).toBeNull();await act(async()=>{expect(await ui.open()).toBe(false);});expect(sheets()).toHaveLength(0);expect(h.api.mock.calls.filter(([p])=>String(p).includes("billing"))).toHaveLength(0);});
it.each(["required","checking","failed","none"])("consent %s performs no membership, event or billing work",async consent=>{h.consent=consent;await mount();expect(ui.value).toBeNull();expect(h.api).not.toHaveBeenCalled();});
it("signed out has no new surface or network work",async()=>{h.owner=null;await mount();expect(ui.value).toBeNull();expect(h.api).not.toHaveBeenCalled();});
it("one lifetime mount reports no app open on navigation",async()=>{await mount();const count=h.api.mock.calls.filter(([p,i])=>p.endsWith("events")&&JSON.parse(String(i.body)).action==="app_open").length;h.route="/wishes/example";await mount();expect(h.api.mock.calls.filter(([p,i])=>p.endsWith("events")&&JSON.parse(String(i.body)).action==="app_open")).toHaveLength(count);});
it("a sheet waits for acknowledgement and a refreshed 200 before rendering",async()=>{
  await mount();let resolve!:(r:Response)=>void;h.eventWait=new Promise(r=>{resolve=r;});let opening!:Promise<boolean>;
  await act(async()=>{opening=ui.open();});expect(sheets()).toHaveLength(0);
  await act(async()=>{resolve(new Response(null,{status:204}));expect(await opening).toBe(true);});expect(sheets()).toHaveLength(1);
});
it("stale acknowledgement refreshes and presents no sheet",async()=>{await mount();h.eventWait=Promise.resolve(Response.json({code:"stale"},{status:409}));h.api.mockClear();await act(async()=>{expect(await ui.open()).toBe(false);});expect(sheets()).toHaveLength(0);expect(h.api.mock.calls.some(([p])=>p==="/me/membership")).toBe(true);});
it("acknowledged event followed by 404 cannot open a sheet",async()=>{await mount();h.status=404;await act(async()=>{expect(await ui.open()).toBe(false);});expect(sheets()).toHaveLength(0);expect(ui.value).toBeNull();});
it("late display acknowledgement cannot cross sign-ins",async()=>{await mount();let resolve!:(r:Response)=>void;h.eventWait=new Promise(r=>{resolve=r;});let opening!:Promise<boolean>;await act(async()=>{opening=ui.open();});h.owner="b";h.session++;await mount();await act(async()=>{resolve(new Response(null,{status:204}));expect(await opening).toBe(false);});expect(sheets()).toHaveLength(0);});
it.each(["/terms","/privacy","/help","/account/delete"])("G1 protects %s even after a 200",async route=>{h.route=route;await mount();expect(ui.value).toBeNull();await act(async()=>expect(await ui.open()).toBe(false));expect(sheets()).toHaveLength(0);});
it("G1 help and deletion overlays suppress surfaces without a route change",async()=>{await mount();let release!:()=>void;await act(async()=>{release=ui.protect();});expect(ui.value).toBeNull();await act(async()=>expect(await ui.open()).toBe(false));await act(async()=>release());expect(ui.value).not.toBeNull();h.help=true;await mount();expect(ui.value).toBeNull();});
it.each(["hunt","reveal","typing","concierge","purchase","restore","welcome"] as const)("G3 blocks a sheet during %s",async kind=>{await mount();const release=ui.begin(kind);await act(async()=>expect(await ui.open()).toBe(false));expect(sheets()).toHaveLength(0);release();});
it("409 duplicate refreshes state without a sheet or an error message",async()=>{await mount();h.api.mockClear();await act(async()=>expect(await ui.handle({status:409,code:"duplicate"},pending())).toBe(true));expect(ui.message).toBeNull();expect(sheets()).toHaveLength(0);expect(h.api.mock.calls.some(([p])=>p==="/me/membership")).toBe(true);});
it("S4 resumes once after a verified trial and an acknowledged welcome, without another research tap",async()=>{
  vi.useFakeTimers();await mount();const action=pending();await act(async()=>expect(await ui.open("S4",action)).toBe(true));
  await act(async()=>ui.purchase("yearly",true));expect(ui.value?.tier).toBe("trial");expect(sheets()[0]!.props.display.surface).toBe("S17");expect(action.resume).not.toHaveBeenCalled();
  expect(h.api.mock.calls.some(([p,i])=>p.endsWith("events")&&JSON.parse(String(i.body)).action==="converted")).toBe(true);
  await act(async()=>{await vi.advanceTimersByTimeAsync(2400);});expect(action.resume).toHaveBeenCalledTimes(1);await act(async()=>{await vi.advanceTimersByTimeAsync(5000);});expect(action.resume).toHaveBeenCalledTimes(1);
  expect(h.api.mock.calls.some(([p,i])=>p.endsWith("events")&&JSON.parse(String(i.body)).surface==="S17"&&JSON.parse(String(i.body)).action==="converted")).toBe(true);
});
it("S17 dismissal records dismissed and resumes a pending action once",async()=>{vi.useFakeTimers();await mount();const action=pending();await act(async()=>{await ui.open("S4",action);await ui.purchase("yearly",true);});await act(async()=>ui.dismiss());expect(action.resume).toHaveBeenCalledTimes(1);expect(h.api.mock.calls.some(([p,i])=>p.endsWith("events")&&JSON.parse(String(i.body)).surface==="S17"&&JSON.parse(String(i.body)).action==="dismissed")).toBe(true);await act(async()=>{await vi.advanceTimersByTimeAsync(5000);});expect(action.resume).toHaveBeenCalledTimes(1);});
it("S4 second attempt becomes compact inline facts",async()=>{await mount();const action=pending();await act(async()=>{await ui.open("S4",action);});await act(async()=>ui.dismiss());await act(async()=>{await ui.open("S4",action);});expect(ui.inline?.title).toBe(action.title);expect(sheets()).toHaveLength(0);});
it("S4 transport limit preserves the authoritative reset and a pool pause stays information only",async()=>{await mount();const action=pending(),resetAt="2026-12-02T00:00:00Z";await act(async()=>{expect(await ui.handle({status:429,code:"allowance_pool",resetAt},action)).toBe(true);});expect(sheets()[0]!.props.display.pending).toMatchObject({title:action.title,resetAt,information:true});await act(async()=>ui.purchase("yearly",true));expect(h.api.mock.calls.some(([p])=>p.includes("billing"))).toBe(false);});
it.each(["ios","android"])("native %s never invokes trial, checkout or portal",async platform=>{h.platform=platform;await mount();await act(async()=>{await ui.open();});await act(async()=>{await ui.purchase("yearly",true);await ui.purchase("monthly");await ui.portal();});expect(h.api.mock.calls.some(([p])=>p.includes("billing"))).toBe(false);expect(h.link).not.toHaveBeenCalled();});
it("native member cannot open web management even when billed by Stripe",async()=>{h.platform="ios";h.value={...base(),tier:"member",state:"active",surfaces:[],billing:{...base().billing!,platform:"web",plan:"monthly"}};await mount();await act(async()=>ui.portal());expect(h.link).not.toHaveBeenCalled();expect(h.api.mock.calls.some(([p])=>p.includes("billing"))).toBe(false);});
it("S17 waits through a task and acknowledges a verified purchase when the app becomes calm",async()=>{vi.useFakeTimers();h.value={...base(),tier:"member",state:"active",surfaces:["S17"]};await mount();const release=ui.begin("typing");await act(async()=>{await vi.advanceTimersByTimeAsync(1000);});expect(sheets()).toHaveLength(0);release();await act(async()=>{await vi.advanceTimersByTimeAsync(1000);});expect(sheets()[0]!.props.display.surface).toBe("S17");});
it.each(["already_member","ai_unavailable"])("%s turns an open sales surface into information only",async code=>{await mount();await act(async()=>{await ui.open();});h.billing=code;await act(async()=>ui.purchase("yearly"));expect(sheets()[0]!.props.display.information).toBe(true);if(code==="already_member")expect(sheets()[0]!.props.display.billedBy).toBe("Apple");else expect(ui.message).toContain("unavailable");const n=h.api.mock.calls.length;await act(async()=>ui.purchase("monthly"));expect(h.api.mock.calls).toHaveLength(n);});

