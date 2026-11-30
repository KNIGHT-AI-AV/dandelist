import { createElement,useEffect } from "react";
import { act,create,type ReactTestRenderer } from "react-test-renderer";
import { afterEach,beforeEach,expect,it,vi } from "vitest";
import type { Membership } from "./state";
import type { UI,PendingResearch } from "./ui";
import type { SurfaceId } from "./schedule";
(globalThis as {IS_REACT_ACT_ENVIRONMENT?:boolean}).IS_REACT_ACT_ENVIRONMENT=true;
const h=vi.hoisted(()=>({owner:"a" as string|null,session:1,consent:"accepted",route:"/wishes/new",platform:"web",status:200,api:vi.fn(),link:vi.fn(),replace:vi.fn(),help:false,eventWait:null as Promise<Response>|null,billing:"trial",value:null as Membership|null,tasks:[] as object[],appState:null as ((s:string)=>void)|null,probe:null as SurfaceId|null,notBefore:0,identity:"",consume:false,eventStatus:204}));
vi.mock("react-native",()=>({Platform:{get OS(){return h.platform;}},Linking:{openURL:(url:string)=>h.link(url)},AppState:{addEventListener:(_n:string,fn:(s:string)=>void)=>{h.appState=fn;return {remove(){}};}}}));
vi.mock("expo-router",()=>({usePathname:()=>h.route,useFocusEffect:(fn:()=>void)=>useEffect(fn,[fn]),router:{replace:(url:unknown)=>h.replace(url)}}));
vi.mock("../auth",()=>({currentSignIn:()=>h.session,bindToSignIn:(api:unknown)=>api,useAuth:()=>({status:h.owner?"signedIn":"signedOut",user:h.owner?{id:h.owner}:null,api:h.api})}));
vi.mock("../account-consent",()=>({useAccountConsent:()=>({state:h.consent})}));
vi.mock("../activity",()=>({useTasks:()=>h.tasks}));
vi.mock("../wishes",()=>({useWishes:()=>({wishes:[]})}));
vi.mock("../help-sheet",()=>({useHelpSheet:()=>h.help?{}:null}));
vi.mock("./checkout",async()=>{const actual=await vi.importActual<typeof import("./checkout")>("./checkout");return {...actual,redirectBilling:(url:string)=>h.link(url)};});
vi.mock("../../components/membership/membership-sheet",()=>({MembershipOverlay:(props:object)=>createElement("Sheet",props)}));
vi.mock("../../components/home/pager",()=>({usePageShown:()=>true}));
const {MembershipProvider}=await import("./provider");
const {useMembershipUI,useMembershipTasks}=await import("./ui");
const {useSurface}=await import("./use-surface");
const base=():Membership=>({tier:"free",state:"none",source:null,trialEligible:true,available:true,surfaces:["S2","S4","S8","S14"],billing:{platform:null,plan:null,expiresAt:null,trialEndsAt:null,cancelAtPeriodEnd:false},allowances:Object.fromEntries(["hunt","concierge","pick","retake"].map(k=>[k,{used:3,left:0,cap:3,resetAt:"2026-12-01T00:00:00Z"}])) as Membership["allowances"]});
let renders=0,taskRenders=0;
let root:ReactTestRenderer|null=null,ui:UI,probeVisible=false,probeDismiss:()=>void;
function TaskProbe(){useMembershipTasks();taskRenders++;return null;}
const taskNode=createElement(TaskProbe);
function Probe(){renders++;ui=useMembershipUI();const s=useSurface(h.probe??"S3",{active:!!h.probe,notBefore:h.notBefore,identity:h.identity});probeVisible=s.visible;probeDismiss=s.dismiss;return createElement("Probe",{value:ui.value},taskNode);}
const mount=async()=>act(async()=>{const node=createElement(MembershipProvider,{children:createElement(Probe)});if(root)root.update(node);else root=create(node);});
const sheets=()=>root!.root.findAllByType("Sheet" as never);
const pending=():PendingResearch=>({kind:"hunt",title:"Synthetic wish",resume:vi.fn(),free:vi.fn(),intent:{type:"wish",text:"Synthetic wish"}});
beforeEach(()=>{
  Object.assign(h,{owner:"a",session:1,consent:"accepted",route:"/wishes/new",platform:"web",status:200,help:false,eventWait:null,billing:"trial",value:base(),tasks:[],probe:null,notBefore:0,identity:"",consume:false,eventStatus:204});vi.clearAllMocks();
  h.api.mockImplementation(async(path:string,init?:RequestInit)=>{
    if(path==="/me/membership")return h.status===200?Response.json(h.value):new Response("{}",{status:h.status});
    if(path.endsWith("/events")){
      const b=JSON.parse(String(init?.body));
      if(b.action!=="app_open"&&h.eventWait)return h.eventWait;
      if(b.surface==="S17"&&["shown","opened"].includes(b.action))h.value={...h.value!,surfaces:[]};
      if(h.consume&&b.action==="shown")h.value={...h.value!,surfaces:h.value!.surfaces.filter(id=>id!==b.surface)};
      return new Response(null,{status:h.eventStatus});
    }
    if(path==="/me/billing/trial"){
      h.value={...base(),tier:"trial",state:"trialing",trialEligible:false,surfaces:["S17"]};return Response.json({access:{state:"trialing"}});
    }
    if(path==="/me/billing/checkout")return h.billing==="redirect"?Response.json({url:"https://checkout.stripe.com/c/test"}):Response.json({code:h.billing,platform:"ios"},{status:h.billing==="ai_unavailable"?503:409});
    if(path==="/me/billing/portal")return Response.json({url:"https://billing.stripe.com/p/session/test"});
    throw Error("unexpected local request");
  });
});
afterEach(async()=>{await act(async()=>root?.unmount());root=null;vi.useRealTimers();vi.unstubAllGlobals();});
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
it.each(["already_member","ai_unavailable"])("%s turns an open sales surface into information only",async code=>{await mount();await act(async()=>{await ui.open();});h.billing=code;await act(async()=>ui.purchase("yearly"));expect(sheets()[0]!.props.display.information).toBe(true);if(code==="already_member")expect(sheets()[0]!.props.display.billedBy).toBe("Apple");else expect(ui.message).toContain("compare prices you enter");const n=h.api.mock.calls.length;await act(async()=>ui.purchase("monthly"));expect(h.api.mock.calls).toHaveLength(n);});

const remaining:SurfaceId[]=["S1","S3","S5","S6","S7","S9","S10","S11","S12","S13","S15","S16"];
const fixture=(surface:SurfaceId):Membership=>{
  const m={...base(),surfaces:[surface]};
  if(surface==="S11")return {...m,tier:"trial",state:"trialing",billing:{...m.billing!,platform:"web",trialEndsAt:new Date(Date.now()+86400000).toISOString()}};
  if(surface==="S15"||surface==="S16")return {...m,tier:"member",state:surface==="S16"?"grace":"active",billing:{...m.billing!,platform:"web",plan:"monthly"}};
  return m;
};
const events=()=>h.api.mock.calls.filter(([p,i])=>String(p).endsWith("/events")&&JSON.parse(String(i?.body)).surface).map(([,i])=>JSON.parse(String(i?.body)));
it.each(remaining)("MG181 %s acknowledges before presenting and keeps the acknowledged display after eligibility is consumed",async id=>{
  h.route="/membership";h.probe=id;h.value=fixture(id);let finish!:(r:Response)=>void;h.eventWait=new Promise(r=>{finish=r;});
  await mount();expect(probeVisible).toBe(false);expect(events()).toContainEqual({surface:id,action:"shown"});
  h.value={...h.value,surfaces:[]};await act(async()=>finish(new Response(null,{status:204})));
  expect(probeVisible).toBe(true);
});
it.each(remaining)("MG181 %s never infers missing server eligibility",async id=>{h.route="/membership";h.probe=id;h.value={...fixture(id),surfaces:[]};await mount();expect(probeVisible).toBe(false);expect(events()).toHaveLength(0);});
it.each(remaining)("MG181 %s hard gate survives consent and 404",async id=>{
  h.route="/membership";h.probe=id;h.value=fixture(id);h.consent="required";await mount();expect(probeVisible).toBe(false);expect(h.api).not.toHaveBeenCalled();
  h.consent="accepted";h.status=404;await mount();expect(probeVisible).toBe(false);expect(events()).toHaveLength(0);
});
it.each(remaining)("MG181 %s suppresses during typing and after an unavailable read",async id=>{
  h.route="/membership";h.probe=id;h.value={...fixture(id),surfaces:[]};await mount();let release!:()=>void;
  await act(async()=>{release=ui.begin("typing");h.value=fixture(id);await ui.refresh();});expect(probeVisible).toBe(false);expect(events()).toHaveLength(0);
  h.value={...h.value!,available:false};await act(async()=>{release();await ui.refresh();});expect(probeVisible).toBe(false);expect(events()).toHaveLength(0);
});
it.each(remaining)("MG181 %s rejects a refused display claim without retry flooding",async id=>{h.route="/membership";h.probe=id;h.value=fixture(id);h.eventStatus=409;vi.useFakeTimers();await mount();await act(async()=>{await vi.advanceTimersByTimeAsync(1000);});expect(probeVisible).toBe(false);expect(events().length).toBeLessThanOrEqual(2);});
it.each(remaining)("MG181 %s is native information only when allowed",async id=>{h.route="/membership";h.platform="ios";h.probe=id;h.value=fixture(id);h.consume=true;await mount();expect(probeVisible).toBe(["S11","S16"].includes(id));if(!["S11","S16"].includes(id))expect(events()).toHaveLength(0);});
it.each(["S1","S3","S5","S6","S7","S9","S10","S12","S13"] as const)("MG181 G2 never sells %s to trial or member",async id=>{
  h.route="/membership";h.probe=id;for(const tier of ["trial","member"] as const){h.value={...fixture(tier==="trial"?"S11":"S15"),surfaces:[]};await mount();expect(probeVisible).toBe(false);expect(ui.permits?.(id,true)).toBe(false);expect(events()).toHaveLength(0);}
});
it.each(["S1","S7","S12","S13"] as const)("MG181 automatic %s awaits shown then reports dismissal exactly once",async id=>{
  h.route="/wishes";h.value=fixture(id);let finish!:(r:Response)=>void;h.eventWait=new Promise(r=>{finish=r;});await mount();expect(sheets()).toHaveLength(0);
  h.value={...h.value,surfaces:[]};await act(async()=>finish(new Response(null,{status:204})));expect(sheets()[0]!.props.display.surface).toBe(id);
  h.eventWait=null;await act(async()=>ui.dismiss());expect(events().filter(e=>e.surface===id&&e.action==="dismissed")).toHaveLength(1);expect(sheets()).toHaveLength(0);
});
it("MG181 a late automatic acknowledgement cannot cross routes",async()=>{h.route="/wishes";h.value=fixture("S7");let finish!:(r:Response)=>void;h.eventWait=new Promise(r=>{finish=r;});await mount();h.route="/wishes/new";await mount();await act(async()=>finish(new Response(null,{status:204})));expect(sheets()).toHaveLength(0);});
it("MG181 S5 waits at least 1.2 seconds after the price lands",async()=>{
  vi.useFakeTimers();h.route="/membership";h.probe="S5";h.value=fixture("S5");h.notBefore=Date.now()+1200;h.consume=true;await mount();await act(async()=>{await vi.advanceTimersByTimeAsync(1199);});expect(probeVisible).toBe(false);expect(events()).toHaveLength(0);await act(async()=>{await vi.advanceTimersByTimeAsync(51);});expect(probeVisible).toBe(true);
});
it("MG181 S5 also obeys the longer G3 hunt settle",async()=>{
  vi.useFakeTimers();h.route="/membership";h.probe="S5";h.value={...fixture("S5"),surfaces:[]};await mount();let end!:()=>void;await act(async()=>{end=ui.begin("hunt");end();h.value=fixture("S5");await ui.refresh();});await act(async()=>{await vi.advanceTimersByTimeAsync(1999);});expect(probeVisible).toBe(false);await act(async()=>{await vi.advanceTimersByTimeAsync(1);});expect(probeVisible).toBe(true);
});
it("MG181 S10 dismissal hides today and a fresh server day can show tomorrow",async()=>{
  h.route="/membership";h.probe="S10";h.value=fixture("S10");h.consume=true;h.identity="2026-11-28";await mount();expect(probeVisible).toBe(true);await act(async()=>probeDismiss());expect(probeVisible).toBe(false);expect(events()).toContainEqual({surface:"S10",action:"dismissed"});await mount();expect(probeVisible).toBe(false);
  h.identity="2026-11-29";h.value=fixture("S10");await act(async()=>{await ui.refresh();});await mount();expect(probeVisible).toBe(true);
});
it("MG181 a sheet revokes an acknowledged S5 so it cannot return after dismiss",async()=>{h.route="/membership";h.probe="S5";h.value={...fixture("S5"),surfaces:["S5","S8"]};h.consume=true;await mount();expect(probeVisible).toBe(true);await act(async()=>{await ui.open();});expect(probeVisible).toBe(false);await act(async()=>ui.dismiss());expect(probeVisible).toBe(false);});
it.each(["retake","concierge","pick"] as const)("MG181 member mark opening focuses %s after acknowledgement",async kind=>{h.route="/membership";h.value={...base(),surfaces:["S6","S8"]};await mount();await act(async()=>expect(await ui.open("S6",undefined,kind)).toBe(true));expect(sheets()[0]!.props.display).toMatchObject({surface:"S6",focus:kind});expect(events()).toContainEqual({surface:"S6",action:"opened"});});
it.each(["S11","S15"] as const)("MG181 deliberate %s works before the automatic window with an opened acknowledgement",async id=>{h.route="/membership";h.value={...fixture(id),surfaces:[]};await mount();await act(async()=>expect(await ui.open(id)).toBe(true));expect(sheets()[0]!.props.display.surface).toBe(id);expect(events()).toContainEqual({surface:id,action:"opened"});});
it.each(["ios","android"] as const)("MG181 S15 %s billing cannot lead to a web plan change",async platform=>{h.route="/membership";h.value=fixture("S15");h.value.billing!.platform=platform;await mount();expect(ui.permits?.("S15",true)).toBe(false);await act(async()=>{expect(await ui.open("S15")).toBe(false);});expect(events()).toHaveLength(0);});
it("MG181 web typing in ordinary fields suppresses every new surface and releases after blur",async()=>{
  const listeners=new Map<string,()=>void>(),doc={activeElement:null as {matches(s:string):boolean}|null,addEventListener:(name:string,fn:()=>void)=>listeners.set(name,fn),removeEventListener:(name:string)=>listeners.delete(name)};
  vi.stubGlobal("document",doc);h.route="/membership";h.probe="S3";h.value={...fixture("S3"),surfaces:["S3","S8"]};h.consume=true;await mount();expect(probeVisible).toBe(true);
  await act(async()=>{doc.activeElement={matches:s=>s.includes("textarea")};listeners.get("focusin")!();});expect(probeVisible).toBe(false);
  await act(async()=>{listeners.get("focusout")!();});expect(probeVisible).toBe(false);
  await act(async()=>{doc.activeElement=null;listeners.get("focusout")!();});expect(probeVisible).toBe(true);expect(events().filter(e=>e.action==="shown")).toHaveLength(1);
});
it("MG181 an already focused ordinary text field prevents automatic invitations on mount",async()=>{const listeners=new Map<string,()=>void>();vi.stubGlobal("document",{activeElement:{matches:(s:string)=>s.includes("textarea")},addEventListener:(name:string,fn:()=>void)=>listeners.set(name,fn),removeEventListener:(name:string)=>listeners.delete(name)});h.route="/wishes";h.value=fixture("S7");await mount();expect(sheets()).toHaveLength(0);expect(events()).toHaveLength(0);});
it.each(["S5","S10"] as const)("MG181 acknowledged %s remains deliberately openable after automatic eligibility is consumed",async id=>{h.route="/membership";h.probe=id;h.value={...fixture(id),surfaces:[id,"S8"]};h.consume=true;await mount();expect(probeVisible).toBe(true);expect(ui.value?.surfaces).not.toContain(id);await act(async()=>{expect(await ui.open(id,undefined,id==="S5"?"hunt":"pick")).toBe(true);});expect(sheets()[0]!.props.display.surface).toBe(id);expect(events()).toContainEqual({surface:id,action:"opened"});});
it("MG181 concierge limit uses an acknowledged compact form on the second attempt",async()=>{h.route="/membership";await mount();const action={...pending(),kind:"concierge" as const};await act(async()=>{await ui.open("S4",action);});expect(sheets()[0]!.props.display.pending.kind).toBe("concierge");await act(async()=>ui.dismiss());await act(async()=>{await ui.open("S4",action);});expect(ui.inline?.kind).toBe("concierge");expect(sheets()).toHaveLength(0);expect(events().filter(e=>e.surface==="S4"&&e.action==="opened")).toHaveLength(2);await act(async()=>ui.dismiss());expect(ui.inline).toBeNull();expect(events().filter(e=>e.surface==="S4"&&e.action==="dismissed")).toHaveLength(2);});


it.each([404,500,"error"])("R2-2 acknowledged display and membership content survive revalidation then disappear on %s",async result=>{
  h.route="/membership";h.probe="S3";h.value={...fixture("S3"),surfaces:["S3","S8"]};h.consume=true;await mount();expect(probeVisible).toBe(true);
  const previous=ui.value;let resolve!:(r:Response)=>void,reject!:(e:Error)=>void;
  h.api.mockImplementationOnce(()=>new Promise((a,b)=>{resolve=a;reject=b;}));let pending!:Promise<Membership|null>;
  await act(async()=>{pending=ui.refresh();});expect(ui.value).toBe(previous);expect(probeVisible).toBe(true);expect(ui.revalidating).toBe(true);
  await act(async()=>{expect(await ui.claim?.("S8")).toBe(false);await ui.purchase("yearly");await ui.portal();});
  expect(ui.value).toBe(previous);expect(h.api.mock.calls.some(([p])=>p.includes("billing"))).toBe(false);
  await act(async()=>{if(result==="error")reject(Error("synthetic"));else resolve(new Response(null,{status:result as number}));await pending;});
  expect(ui.value).toBeNull();expect(probeVisible).toBe(false);
});

it.each([404,200])("R2-3 status %s has no polling or idle consumer renders for two minutes",async status=>{
  vi.useFakeTimers();h.status=status;await mount();const requests=h.api.mock.calls.length,rendered=renders;
  await act(async()=>{await vi.advanceTimersByTimeAsync(120000);});
  expect(h.api.mock.calls).toHaveLength(requests);expect(renders).toBe(rendered);
  if(status===404){expect(ui.value).toBeNull();expect(sheets()).toHaveLength(0);expect(probeVisible).toBe(false);}
});
it("R2-3 task-only consumers do not render across a membership refresh",async()=>{
  await mount();const count=taskRenders,begin=ui.begin;h.value={...base(),trialEligible:false};
  await act(async()=>{await ui.refresh();});expect(taskRenders).toBe(count);expect(ui.begin).toBe(begin);
});
it("R2-3 shown inline survives aging and a stale open refreshes once then opens",async()=>{
  vi.useFakeTimers();h.route="/membership";h.probe="S10";h.value={...fixture("S10"),surfaces:["S10","S8"]};h.consume=true;await mount();
  await act(async()=>{await vi.advanceTimersByTimeAsync(60000);});expect(probeVisible).toBe(true);h.api.mockClear();
  await act(async()=>{expect(await ui.open("S10")).toBe(true);});
  expect(h.api.mock.calls.filter(([p])=>p==="/me/membership")).toHaveLength(2); // freshness read, then event read
});

it("R2-4 concurrent S10 and S6 claims queue and settle without a retry delay",async()=>{
  vi.useFakeTimers();h.route="/membership";h.value={...base(),surfaces:["S10","S6","S8"]};await mount();
  let finish!:(r:Response)=>void;h.eventWait=new Promise(r=>{finish=r;});let teaser!:Promise<boolean>,mark!:Promise<boolean>;
  await act(async()=>{teaser=ui.claim!("S10");mark=ui.claim!("S6");});
  expect(events().filter(e=>e.action==="shown")).toEqual([{surface:"S10",action:"shown"}]);
  await act(async()=>{finish(new Response(null,{status:204}));expect(await teaser).toBe(true);expect(await mark).toBe(true);});
  expect(events().filter(e=>e.action==="shown")).toEqual([{surface:"S10",action:"shown"},{surface:"S6",action:"shown"}]);
  expect(ui.retryAt?.("S6")).toBe(0);
});
it("R2-4 queued claims recheck eligibility after the preceding response",async()=>{
  h.route="/membership";h.value={...base(),surfaces:["S10","S6","S8"]};await mount();
  let finish!:(r:Response)=>void;h.eventWait=new Promise(r=>{finish=r;});let first!:Promise<boolean>,second!:Promise<boolean>;
  await act(async()=>{first=ui.claim!("S10");second=ui.claim!("S6");});h.value={...base(),surfaces:["S8"]};
  await act(async()=>{finish(new Response(null,{status:204}));await first;expect(await second).toBe(false);});
  expect(events().filter(e=>e.action==="shown")).toHaveLength(1);expect(ui.retryAt?.("S6")).toBe(0);
});

it("R2-4 mounted pick teaser and mark both settle in serialized round trips",async()=>{
  vi.useFakeTimers();h.route="/membership";h.value={...base(),surfaces:["S10","S6","S8"]};h.consume=true;
  let finish!:(r:Response)=>void;h.eventWait=new Promise(r=>{finish=r;});let teaser=false,mark=false;
  function PickSlot(){teaser=useSurface("S10").visible;mark=useSurface("S6").visible;return null;}
  await act(async()=>{root=create(createElement(MembershipProvider,{children:createElement(PickSlot)}));});
  expect(teaser).toBe(false);expect(mark).toBe(false);
  await act(async()=>finish(new Response(null,{status:204})));expect(teaser).toBe(true);expect(mark).toBe(true);
  expect(events().filter(e=>e.action==="shown").map(e=>e.surface)).toEqual(["S10","S6"]);
});

it("R2-3 after 404 only route, foreground or sign-in can request membership again",async()=>{
  h.status=404;await mount();h.api.mockClear();await act(async()=>{await ui.refresh();await ui.open();await ui.claim?.("S10");});expect(h.api).not.toHaveBeenCalled();
  h.tasks=[{}];await mount();h.tasks=[];await mount();expect(h.api).not.toHaveBeenCalled();
  h.route="/wishes/example";await mount();expect(h.api.mock.calls.filter(([p])=>p==="/me/membership")).toHaveLength(1);h.api.mockClear();
  await act(async()=>{h.appState?.("active");});expect(h.api.mock.calls.filter(([p])=>p==="/me/membership")).toHaveLength(1);
});

it.each([200,404,"error"])("R3-4 a member mark tapped during revalidation waits for %s before opening",async result=>{
  vi.useFakeTimers();h.route="/membership";h.value={...base(),surfaces:["S6","S8"]};await mount();h.api.mockClear();
  let resolve!:(r:Response)=>void,reject!:(e:Error)=>void;
  h.api.mockImplementationOnce(()=>new Promise<Response>((a,b)=>{resolve=a;reject=b;}));
  let refresh!:Promise<Membership|null>,opened!:Promise<boolean>,settled=false;
  await act(async()=>{refresh=ui.refresh();});
  await act(async()=>{opened=ui.open("S6",undefined,"pick").then(value=>{settled=true;return value;});});
  expect(settled).toBe(false);expect(sheets()).toHaveLength(0);
  expect(events().filter(e=>e.action==="opened")).toHaveLength(0);expect(await ui.claim?.("S6")).toBe(false);
  await act(async()=>{if(result==="error")reject(Error("synthetic offline"));else resolve(result===200?Response.json(h.value):new Response(null,{status:404}));await refresh;});
  await act(async()=>{expect(await opened).toBe(result===200);});
  expect(sheets()).toHaveLength(result===200?1:0);
  expect(events().filter(e=>e.action==="opened")).toHaveLength(result===200?1:0);
  if(result===200)expect(sheets()[0]!.props.display).toMatchObject({surface:"S6",focus:"pick"});
});
it("R3-4 a user open is bounded to 15 seconds and a late 200 opens nothing",async()=>{
  vi.useFakeTimers();h.route="/membership";h.value={...base(),surfaces:["S6","S8"]};await mount();
  let resolve!:(r:Response)=>void;h.api.mockImplementationOnce(()=>new Promise<Response>(r=>{resolve=r;}));
  let refresh!:Promise<Membership|null>,opened!:Promise<boolean>;
  await act(async()=>{refresh=ui.refresh();});await act(async()=>{opened=ui.open("S6",undefined,"pick");});
  await act(async()=>{await vi.advanceTimersByTimeAsync(15000);});expect(await opened).toBe(false);await refresh;
  await act(async()=>{resolve(Response.json(h.value));});expect(sheets()).toHaveLength(0);
});
it.each(["route","session"])("R3-4 a waiting open cannot follow a changed %s",async change=>{
  vi.useFakeTimers();h.route="/membership";h.value={...base(),surfaces:["S6","S8"]};await mount();
  let resolve!:(r:Response)=>void;h.api.mockImplementationOnce(()=>new Promise<Response>(r=>{resolve=r;}));
  let opened!:Promise<boolean>;
  await act(async()=>{void ui.refresh();});await act(async()=>{opened=ui.open("S6",undefined,"pick");});
  if(change==="route")h.route="/wishes";else h.session++;
  await mount();await act(async()=>{resolve(Response.json(h.value));});expect(await opened).toBe(false);expect(sheets()).toHaveLength(0);
});
