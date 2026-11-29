import { createElement } from "react";
import { act,create,type ReactTestRenderer } from "react-test-renderer";
import { afterEach,beforeEach,expect,it,vi } from "vitest";
import type { LegalDocument } from "../components/legal";
import { PRIVACY,PRIVACY_UPDATED,TERMS,TERMS_UPDATED,CHAT_CONTINUITY_PRIVACY,SUPPORT_EMAIL,renderLegalText } from "./legal";
import copy from "./drafts/copy.json";

(globalThis as {IS_REACT_ACT_ENVIRONMENT?:boolean}).IS_REACT_ACT_ENVIRONMENT=true;
const h=vi.hoisted(()=>({clientHistory:false,documents:undefined as LegalDocument[]|undefined}));
vi.mock("./auth",()=>({API_URL:"https://public.fixture.invalid/"}));
vi.mock("./drafts/features",()=>({DRAFT_FEATURES:{get MODEL_HISTORY_ENABLED(){return h.clientHistory;},ENTITLEMENTS_ENABLED:false}}));
vi.mock("expo-router",()=>({useLocalSearchParams:()=>({}),Redirect:({href}:{href:unknown})=>createElement("Redirect",{href})}));
vi.mock("@dandelist/catalogue",()=>({entries:[]}));
vi.mock("react-native",()=>({Text:"Text",View:"View"}));
vi.mock("./theme",()=>({layout:{stack:{section:24,base:16}},type:{},usePalette:()=>({}),useType:()=>({})}));
vi.mock("../components/lux",()=>({Hairline:()=>null}));
vi.mock("../components/photo-credit",()=>({PhotoCredit:()=>null}));
vi.mock("../components/legal",()=>({LegalPage:({documents}:{documents:LegalDocument[]})=>{
  h.documents=documents;return createElement("Policy",null,documents.flatMap(d=>d.sections.flatMap(s=>[s.heading,...s.body.map(renderLegalText)])));
}}));
const {default:Legal}=await import("../app/legal");
const request=vi.fn(async(_url:unknown,_init?:RequestInit)=>Response.json({chatContinuity:false}));
let root:ReactTestRenderer|undefined;
beforeEach(()=>{h.clientHistory=false;h.documents=undefined;request.mockReset();request.mockImplementation(async()=>Response.json({chatContinuity:false}));vi.stubGlobal("fetch",request);});
afterEach(async()=>{await act(async()=>root?.unmount());root=undefined;vi.useRealTimers();vi.unstubAllGlobals();});
const mount=async()=>{await act(async()=>{root=create(createElement(Legal));});};
const today=()=>{
  expect(h.documents?.[0]?.sections).toBe(PRIVACY);expect(h.documents?.[1]?.sections).toBe(TERMS);
  expect(h.documents?.[0]?.updated).toBe(PRIVACY_UPDATED);expect(h.documents?.[1]?.updated).toBe(TERMS_UPDATED);
};
const continuity=()=>{
  expect(h.documents?.[0]?.sections).toContainEqual({id:"chat-continuity",heading:copy.legal.privacyHeading,body:[CHAT_CONTINUITY_PRIVACY,...copy.legal.privacyBody.slice(1)]});
  expect(h.documents?.[1]?.sections).toContainEqual({id:"chat-continuity-terms",heading:copy.legal.termsHeading,body:copy.legal.termsBody});
  expect(JSON.stringify(root?.toJSON())).toContain(copy.legal.privacyHeading);
  expect(h.documents?.[0]?.sections.slice(0,PRIVACY.length)).toEqual(PRIVACY);
  expect(h.documents?.[1]?.updated).toBe(TERMS_UPDATED);
};
it("server on shows the continuity sections in the legal page without a client flag",async()=>{request.mockResolvedValueOnce(Response.json({chatContinuity:true}));await mount();continuity();});
it("server off shows today's text and dates exactly",async()=>{await mount();today();});
it("network failure shows today's text",async()=>{request.mockRejectedValueOnce(new Error("fixture offline"));await mount();today();});
it("HTTP failure shows today's text",async()=>{request.mockResolvedValueOnce(new Response(null,{status:503}));await mount();today();});
it("malformed feature data cannot turn the legal section on",async()=>{request.mockResolvedValueOnce(Response.json({chatContinuity:"true"}));await mount();today();});
it("loading leaves today's text visible, then adds the sections on a positive reply",async()=>{
  let complete!:(response:Response)=>void;request.mockImplementationOnce(()=>new Promise<Response>(resolve=>{complete=resolve;}));
  await mount();today();await act(async()=>complete(Response.json({chatContinuity:true})));continuity();
});
it.each(["off","unavailable"])("client draft override still shows the sections when server is %s",async state=>{
  h.clientHistory=true;if(state==="unavailable")request.mockRejectedValueOnce(new Error("fixture offline"));await mount();continuity();
});
it("makes a public credential-free GET without using the account API",async()=>{
  await mount();expect(request).toHaveBeenCalledWith("https://public.fixture.invalid/config/features",expect.objectContaining({method:"GET",credentials:"omit",headers:{Accept:"application/json"}}));
  expect(request.mock.calls[0]?.[1]?.headers).not.toHaveProperty("Authorization");
});
it("an already open page follows a later server flag change",async()=>{
  vi.useFakeTimers();request.mockResolvedValueOnce(Response.json({chatContinuity:false})).mockResolvedValueOnce(Response.json({chatContinuity:true}));
  await mount();today();await act(async()=>{await vi.advanceTimersByTimeAsync(60_000);});continuity();expect(request).toHaveBeenCalledTimes(2);
});
it("times out without hiding today's text and cancels all timers on unmount",async()=>{
  vi.useFakeTimers();request.mockImplementationOnce(()=>new Promise<Response>(()=>{}));await mount();today();
  await act(async()=>{await vi.advanceTimersByTimeAsync(5000);});expect(request.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);today();
  await act(async()=>root?.unmount());root=undefined;expect(vi.getTimerCount()).toBe(0);
});
it("ignores a reply arriving after the legal page unmounts",async()=>{
  let complete!:(response:Response)=>void;request.mockImplementationOnce(()=>new Promise<Response>(resolve=>{complete=resolve;}));
  await mount();const documents=h.documents;await act(async()=>root?.unmount());root=undefined;
  await act(async()=>complete(Response.json({chatContinuity:true})));expect(h.documents).toBe(documents);
});
it.each([false,true])("renders the direct-Claude pilot disclosure with history=%s and keeps Facebook login separate",async history=>{
  h.clientHistory=history;await mount();
  const visible=JSON.stringify(root?.toJSON());
  expect(visible).toContain("Claude Haiku 5.5");expect(visible).toContain("real photos it checks");
  expect(visible).toContain("no Meta AI fallback");expect(visible).toContain("cutouts are unavailable");
  expect(visible).toContain("$0.05 per request");expect(visible).toContain("$0.25 per person per UTC day");
  expect(visible).toContain("The free plan has a $0.25");expect(visible).toContain("trial and member plans have their own daily limits");
  expect(visible).not.toContain("$0.05 per wish");
  expect(visible).toContain("Facebook sign-in is only for accounts already linked");
  expect(visible).not.toContain("When Meta can't take more");expect(visible).not.toContain("recording goes to Meta");
  expect(visible).not.toContain("when a different AI service answers");
  expect(h.documents?.[0]?.updated).toBe(PRIVACY_UPDATED);
});

it.each([false,true])("MG182 legal membership facts remain visible with history=%s",async history=>{
  h.clientHistory=history;await mount();
  const visible=JSON.stringify(root?.toJSON());
  for(const fact of [
    "Creating an account is free.","3 researched wishes and 10 concierge messages a month","one pick a week and no photo retakes",
    "20 researched wishes a month","200 concierge messages a month","15 photo retakes a month","one pick a day",
    "UTC calendar month","Unused allowances do not carry over.","$9.99 a month or $59.99 a year","in US dollars",
    "web trial lasts 14 days and needs no payment method","Nothing is charged","There is one trial per account; an account with a previous purchase cannot start this trial.",
    "the app shows when your next pick is available",
    "Paid plans renew automatically at the billed price until cancelled.","You can cancel at any time.","Access continues to the end of the paid period",
    "Cancelling membership deletes nothing","Settings, then Manage membership","Apple's subscription settings","Google Play subscriptions",
    "Apple's refund process","Google Play's refund process","requests are reviewed case by case","EU or UK","within 14 days","through Help",
    "7 to 30 days","automatically cancels a web subscription","processed by Stripe",
    "Dandelist is operated by Knight AI+AV LLC,","Knight AI+AV LLC isn't liable","app from Knight AI+AV LLC,",
    "at least 3 years","your account ID is replaced with a one-way hash of that ID","no automatic deletion","kept until you delete your account","income, comfort or savings",
  ])expect(visible).toContain(fact);
  expect(visible).not.toMatch(/enforced by the server|the server shows the next daily reset in UTC|SHA-256|a fixed Dandelist prefix/);
  expect(visible).not.toMatch(/unlimited/i);
});
it.each([false,true])("MG182 resolves all three contact placeholders exactly with history=%s",async history=>{
  h.clientHistory=history;await mount();
  const paragraphs=root!.root.findByType("Policy" as any).props.children as string[];
  expect(paragraphs).toContain(`If you can't open the app, email ${SUPPORT_EMAIL} from the address on your account and we will delete it within 30 days.`);
  expect(paragraphs).toContain(`Questions about privacy: ${SUPPORT_EMAIL}.`);
  expect(paragraphs).toContain(`We may update these terms and will change the date above when we do. Questions: ${SUPPORT_EMAIL}.`);
  expect(paragraphs.filter(text=>text.includes(SUPPORT_EMAIL))).toHaveLength(3);
  expect(paragraphs.join("\n")).not.toContain("{supportEmail}");
});
it("MG182 old Terms and Privacy routes still reach the shared legal documents",async()=>{
  const {default:TermsRoute}=await import("../app/terms");const {default:PrivacyRoute}=await import("../app/privacy");
  for(const [Route,section] of [[TermsRoute,"terms"],[PrivacyRoute,"privacy"]] as const){
    await act(async()=>{root=create(createElement(Route));});
    expect(root!.root.find(node=>String(node.type)==="Redirect").props.href).toEqual({pathname:"/legal",params:{section}});
    await act(async()=>root?.unmount());root=undefined;
  }
});
