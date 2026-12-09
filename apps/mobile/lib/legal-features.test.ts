import { createElement } from "react";
import { act,create,type ReactTestRenderer } from "react-test-renderer";
import { afterEach,beforeEach,describe,expect,it,vi } from "vitest";
import type { LegalDocument } from "../components/legal";
import { PRIVACY,PRIVACY_UPDATED,TERMS,TERMS_UPDATED,CHAT_CONTINUITY_PRIVACY,SUPPORT_EMAIL,renderLegalText } from "./legal";
import { PUBLISHED_PRIVACY,PUBLISHED_PRIVACY_UPDATED,PUBLISHED_TERMS,PUBLISHED_TERMS_UPDATED,PUBLISHED_CHAT_CONTINUITY_PRIVACY } from "./legal-published";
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
/** Every reply, the first and each minute's refresh, says this. */
const serve=(body:unknown)=>request.mockImplementation(async()=>Response.json(body));
/**
 * Membership off, missing or unreadable: the published text the live bundle (331c2f5) shows, with its own dates. With
 * chat history on, that bundle took the Terms date from the history draft (lib/drafts/legal.ts).
 */
const today=()=>{
  expect(h.documents?.[0]?.sections).toBe(PUBLISHED_PRIVACY);expect(h.documents?.[1]?.sections).toBe(PUBLISHED_TERMS);
  expect(h.documents?.[0]?.updated).toBe(PUBLISHED_PRIVACY_UPDATED);expect(h.documents?.[1]?.updated).toBe(PUBLISHED_TERMS_UPDATED);
  expect(JSON.stringify(root?.toJSON())).not.toContain("$9.99");
};
const continuity=()=>{
  expect(h.documents?.[0]?.sections).toContainEqual({id:"chat-continuity",heading:copy.legal.privacyHeading,body:[PUBLISHED_CHAT_CONTINUITY_PRIVACY,...copy.legal.privacyBody.slice(1)]});
  expect(h.documents?.[1]?.sections).toContainEqual({id:"chat-continuity-terms",heading:copy.legal.termsHeading,body:copy.legal.termsBody});
  expect(JSON.stringify(root?.toJSON())).toContain(copy.legal.privacyHeading);
  expect(h.documents?.[0]?.sections.slice(0,PUBLISHED_PRIVACY.length)).toEqual(PUBLISHED_PRIVACY);
  expect(h.documents?.[1]?.sections.slice(0,PUBLISHED_TERMS.length)).toEqual(PUBLISHED_TERMS);
  expect(h.documents?.[0]?.updated).toBe(PUBLISHED_PRIVACY_UPDATED);expect(h.documents?.[1]?.updated).toBe(copy.legal.updated);
  expect(JSON.stringify(root?.toJSON())).not.toContain("$9.99");
};
/** Membership on: the new, cleaned membership text and its dates. */
const member=()=>{
  expect(h.documents?.[0]?.sections).toBe(PRIVACY);expect(h.documents?.[1]?.sections).toBe(TERMS);
  expect(h.documents?.[0]?.updated).toBe(PRIVACY_UPDATED);expect(h.documents?.[1]?.updated).toBe(TERMS_UPDATED);
};
const memberContinuity=()=>{
  expect(h.documents?.[0]?.sections).toContainEqual({id:"chat-continuity",heading:copy.legal.privacyHeading,body:[CHAT_CONTINUITY_PRIVACY,...copy.legal.privacyBody.slice(1)]});
  expect(h.documents?.[1]?.sections).toContainEqual({id:"chat-continuity-terms",heading:copy.legal.termsHeading,body:copy.legal.termsBody});
  expect(h.documents?.[0]?.sections.slice(0,PRIVACY.length)).toEqual(PRIVACY);expect(h.documents?.[1]?.sections.slice(0,TERMS.length)).toEqual(TERMS);
  expect(h.documents?.[0]?.updated).toBe(PRIVACY_UPDATED);expect(h.documents?.[1]?.updated).toBe(TERMS_UPDATED);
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

describe("membership gating",()=>{
  it.each([false,true])("membership on shows the membership text with chat history %s",async history=>{
    serve({chatContinuity:history,membership:true});await mount();(history?memberContinuity:member)();
    expect(JSON.stringify(root?.toJSON())).toContain("Membership is billed monthly through Apple or Google.");
  });
  it.each([false,true])("membership off shows the published text with chat history %s",async history=>{
    serve({chatContinuity:history,membership:false});await mount();(history?continuity:today)();
  });
  it.each([false,true])("membership missing shows the published text with chat history %s",async history=>{
    serve({chatContinuity:history});await mount();(history?continuity:today)();
  });
  it.each(["true",1,{},null])("a membership value that isn't exactly true (%s) shows the published text",async membership=>{
    serve({chatContinuity:false,membership});await mount();today();
  });
  it.each([
    ["network failure",()=>request.mockRejectedValue(new Error("fixture offline"))],
    ["HTTP failure",()=>request.mockResolvedValue(new Response(null,{status:503}))],
    ["a body that isn't JSON",()=>request.mockResolvedValue(new Response("<html>",{status:200}))],
  ] as const)("%s shows the published text, with the client's history draft on or off",async(_name,fail)=>{
    for(const history of [false,true]){
      h.clientHistory=history;fail();await mount();(history?continuity:today)();
      await act(async()=>root?.unmount());root=undefined;
    }
  });
  it("times out to the published text",async()=>{
    vi.useFakeTimers();request.mockImplementation(()=>new Promise<Response>(()=>{}));await mount();
    await act(async()=>{await vi.advanceTimersByTimeAsync(5000);});today();
  });
  it("an open page follows membership turning on and off again",async()=>{
    vi.useFakeTimers();
    request.mockResolvedValueOnce(Response.json({chatContinuity:false})).mockResolvedValueOnce(Response.json({chatContinuity:false,membership:true})).mockResolvedValueOnce(Response.json({chatContinuity:false}));
    await mount();today();
    await act(async()=>{await vi.advanceTimersByTimeAsync(60_000);});member();
    await act(async()=>{await vi.advanceTimersByTimeAsync(60_000);});today();
  });
  it("a failed refresh after membership was on goes back to the published text",async()=>{
    vi.useFakeTimers();
    request.mockResolvedValueOnce(Response.json({chatContinuity:true,membership:true})).mockRejectedValueOnce(new Error("fixture offline"));
    await mount();memberContinuity();
    await act(async()=>{await vi.advanceTimersByTimeAsync(60_000);});today();
  });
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
it.each([[false,false],[true,false],[false,true],[true,true]])("renders the direct-Claude pilot disclosure with history=%s, membership=%s, and keeps Facebook login separate",async(history,membership)=>{
  h.clientHistory=history;serve({chatContinuity:false,membership});await mount();
  const visible=JSON.stringify(root?.toJSON());
  expect(visible).toContain("Claude Haiku 5.5");expect(visible).toContain("real photos it checks");
  // The live policy no longer names Meta (retired 2026-12-08); only the frozen published copy, shown while membership is off, still does.
  if(membership)expect(visible).not.toContain("Meta AI");else expect(visible).toContain("no Meta AI fallback");expect(visible).toContain("cutouts are unavailable");
  expect(visible).toContain("$0.05 per request");expect(visible).toContain("$0.25 per person per UTC day");
  if(membership){expect(visible).toContain("The free plan has a $0.25");expect(visible).toContain("trial and member plans have their own daily limits");}
  else {expect(visible).toContain("AI spending is limited to $0.05 per request and $0.25 per person per UTC day.");expect(visible).not.toContain("The free plan has a $0.25");}
  expect(visible).not.toContain("$0.05 per wish");
  // Facebook Login was retired on 2026-12-09: the membership text names no Facebook; the pinned pre-membership text is unchanged.
  if(membership)expect(visible).not.toMatch(/Facebook/);else expect(visible).toContain("Facebook sign-in is only for accounts already linked");
  expect(visible).not.toContain("When Meta can't take more");expect(visible).not.toContain("recording goes to Meta");
  expect(visible).not.toContain("when a different AI service answers");
  expect(h.documents?.[0]?.updated).toBe(membership?PRIVACY_UPDATED:PUBLISHED_PRIVACY_UPDATED);
});

it.each([false,true])("MG182 legal membership facts remain visible with history=%s when membership is on",async history=>{
  h.clientHistory=history;serve({chatContinuity:false,membership:true});await mount();
  const visible=JSON.stringify(root?.toJSON());
  for(const fact of [
    "Creating an account is free.","3 researched wishes and 10 concierge messages a month","one pick a week and no photo retakes",
    "20 researched wishes a month","200 concierge messages a month","15 photo retakes a month","one pick a day",
    "UTC calendar month","Unused allowances do not carry over.","Membership is billed monthly through Apple or Google.","The store shows the price and billing terms before you buy.",
    "web trial lasts 14 days and needs no payment method","Nothing is charged","There is one trial per account; an account with a previous purchase cannot start this trial.",
    "the app shows when your next pick is available",
    "Paid plans renew automatically at the billed price until cancelled.","You can cancel at any time.","Access continues to the end of the paid period",
    "Cancelling membership deletes nothing","Settings, then Manage membership","Apple's subscription settings","Google Play subscriptions",
    "Apple's refund process","Google Play's refund process","requests are reviewed case by case","EU or UK","within 14 days","through Help",
    "7 to 30 days","automatically cancels a web subscription","If web checkout is offered, Stripe processes web payments.",
    "Dandelist is operated by Knight AI+AV LLC,","Knight AI+AV LLC isn't liable","app from Knight AI+AV LLC,",
    "at least 3 years","your account ID is replaced with a one-way hash of that ID","no automatic deletion","kept until you delete your account","income, comfort or savings",
  ])expect(visible).toContain(fact);
  expect(visible).not.toMatch(/enforced by the server|the server shows the next daily reset in UTC|SHA-256|a fixed Dandelist prefix/);
  expect(visible).not.toMatch(/unlimited/i);
});
it.each([[false,false],[true,false],[false,true],[true,true]])("MG182 shows the real support address in all three places with history=%s, membership=%s",async(history,membership)=>{
  h.clientHistory=history;serve({chatContinuity:false,membership});await mount();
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
