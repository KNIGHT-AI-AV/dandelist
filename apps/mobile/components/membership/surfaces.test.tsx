import { createElement } from "react";
import { act,create,type ReactTestRenderer } from "react-test-renderer";
import { afterEach,beforeEach,expect,it,vi } from "vitest";
import { THEMES,type,THEME_ORDER } from "../../lib/palette";
import type { Wish } from "../../lib/wishes";
import type { Membership } from "../../lib/membership/state";
import type { SurfaceId } from "../../lib/membership/schedule";
import { allowanceResetDate,copy,localDate } from "../../lib/membership/words";
import retailCopy from "../../lib/billing/retail-copy.json";
import type { NativeMembership } from "../../lib/billing/retail";
(globalThis as {IS_REACT_ACT_ENVIRONMENT?:boolean}).IS_REACT_ACT_ENVIRONMENT=true;
const h=vi.hoisted(()=>({wishes:[] as Wish[],past:vi.fn(),api:vi.fn(),picksRequest:vi.fn(),platform:"web",zoom:1,reduced:false,fontScale:1,theme:"emerald",page:"list",route:"/wishes",ui:{value:null as Membership|null,inline:null as unknown,open:vi.fn(),portal:vi.fn(),scope:"owner:session",checkedAt:0,permits:vi.fn(),claim:vi.fn(),dismissSurface:vi.fn(),dismiss:vi.fn()},close:vi.fn(),buy:vi.fn(),portal:vi.fn(),next:vi.fn()}));
vi.mock("react-native",()=>({Platform:{get OS(){return h.platform;}},PanResponder:{create:(p:object)=>({panHandlers:p})},useWindowDimensions:()=>({fontScale:h.fontScale,height:844}),Text:"Text",View:"View",Pressable:"Pressable",ScrollView:"ScrollView",Modal:"Modal",StyleSheet:{absoluteFill:{},flatten:(s:unknown)=>s},Animated:{View:"AnimatedView",Value:class{constructor(public value:number){}setValue(n:number){this.value=n;}interpolate(v:{outputRange:number[]}){return v.outputRange.at(-1);}},timing:()=>({start(){},stop(){}}),spring:()=>({start(){},stop(){}})}}));
vi.mock("expo-blur",()=>({BlurView:"BlurView"}));
vi.mock("expo-image",()=>({Image:"Image"}));
vi.mock("../../lib/viewport",()=>({zoom:()=>h.zoom}));
vi.mock("expo-router",()=>({usePathname:()=>h.route,router:{push:vi.fn()}}));
vi.mock("../home/pager",()=>({usePageShown:(page:string)=>page===h.page}));
vi.mock("../../lib/motion",()=>({ease:{sheet:{}},spring:{settle:{},snap:{}},step:{staggerMs:50},haptic:{success:vi.fn(),select:vi.fn()},native:false,useReducedMotion:()=>h.reduced,usePress:()=>({scale:1})}));
vi.mock("../../lib/theme",async()=>{const tokens=await import("../../lib/palette");return {...tokens,usePalette:()=>tokens.THEMES[h.theme as keyof typeof tokens.THEMES].palette};});
vi.mock("../../lib/wishes",()=>({useWishes:()=>({wishes:h.wishes})}));
vi.mock("../../lib/auth",()=>({useAuth:()=>({user:{id:"a"},api:h.api}),currentSignIn:()=>1}));
vi.mock("../../lib/picks",()=>({pastPickPhoto:h.past,fetchTodayPick:h.picksRequest}));
vi.mock("../../lib/sound",()=>({play:vi.fn()}));
vi.mock("../../lib/membership/ui",()=>({useMembershipUI:()=>h.ui}));
vi.mock("../lux",()=>({Eyebrow:(p:object)=>createElement("Text",p),Hairline:"Hairline",PrimaryButton:(p:object)=>createElement("Button",p),QuietButton:(p:object)=>createElement("Button",p),Photo:"Photo",Shade:"Shade",Grain:"Grain",Icon:"Icon"}));
vi.mock("./hero",()=>({MembershipHero:"Hero"}));
vi.mock("../atmosphere",()=>({Atmosphere:"Atmosphere"}));
vi.mock("../odometer",()=>({Odometer:(p:{size:number;format:()=>string;announce?:()=>string})=>createElement("RollingPrice",{},createElement("Text",{testID:"rendered-price",style:{fontSize:p.size},accessibilityLabel:p.announce?.()},p.format()))}));
const {MembershipSheet}=await import("./membership-sheet");
const {MemberCard,MemberCardView}=await import("./member-card");
const {AllowanceMeter,AllowanceMeterView}=await import("./allowance-meter");
const {LimitFacts}=await import("./limit-sheet");
const {previewMembership}=await import("./preview");
const {isoWeek}=await import("./benefit-rows");
const {LimitNotice}=await import("./limit-sheet");
const {WebPill}=await import("./web-pill");
const {ReturnStatus}=await import("./return-status");
const {AfterSuccessCardView,MemberMark,MemberMarkView,PlanLine,LastResearchNoteView,PlanLineView,LastResearchNote,PickTeaser,PickTeaserView,BillingBannerView}=await import("./inline-surfaces");
const {TrialTimelineView,TrialBannerView}=await import("./trial-timeline");
const {CompactLimitView}=await import("./limit-sheet");
const base=():Membership=>({tier:"free",state:"none",source:null,trialEligible:true,available:true,surfaces:["S2","S4","S8","S14"],billing:{platform:null,plan:null,expiresAt:null,trialEndsAt:null,cancelAtPeriodEnd:false},allowances:Object.fromEntries(["hunt","concierge","pick","retake"].map(k=>[k,{used:3,left:0,cap:3,resetAt:"2026-12-01T00:00:00Z"}])) as Membership["allowances"]});
let root:ReactTestRenderer;
const render=async(node:ReturnType<typeof createElement>)=>act(async()=>{root=create(node);});
const text=()=>JSON.stringify(root.toJSON());
const sheet=async(m=base(),surface:"S4"|"S8"|"S15"|"S17"="S8")=>render(createElement(MembershipSheet,{membership:m,display:{surface,...(surface==="S4"?{pending:{kind:"hunt" as const,title:"A Leica Q3",resume:h.next,free:h.next}}:{})},onClose:h.close,onPurchase:h.buy,onPortal:h.portal,onContinue:h.next}));
const buttons=()=>root.root.findAll(n=>n.type==="Button" as never);
beforeEach(()=>{h.wishes=[];h.past.mockReset();h.platform="web";h.zoom=1;h.reduced=false;h.fontScale=1;h.theme="emerald";h.page="list";h.route="/wishes";h.ui.value=null;h.ui.inline=null;vi.clearAllMocks();h.ui.permits.mockReturnValue(false);h.ui.claim.mockResolvedValue(true);});
afterEach(async()=>{if(root)await act(async()=>root.unmount());});
it("G6 rendered paywall has close first, Not now, free path, Terms, Privacy, equal plans and no toggle",async()=>{
  await sheet();
  const actions=root.root.findAll(n=>n.type==="Button" as never||n.type==="Pressable" as never);
  expect(actions[0]!.props.testID).toBe("membership-close");
  expect(actions[0]!.props.style.alignSelf).toBe("flex-start");
  for(const c of [copy.notNow,copy.freePath,copy.terms,copy.privacy])expect(text()).toContain(c);
  const order=text();
  expect(order.indexOf(copy.renewal)).toBeLessThan(order.indexOf(copy.trialStart));
  expect(order.indexOf(copy.notNow)).toBeLessThan(order.indexOf(copy.researchBenefit));
  expect(root.root.findAll(n=>n.props.accessibilityRole==="switch"||n.type==="Switch" as never)).toHaveLength(0);
  const plans=root.root.findAll(n=>/^plan-/.test(n.props.testID??""));expect(plans.map(n=>n.props.testID)).toEqual(["plan-monthly"]);
  expect(root.root.findAll(n=>n.props.accessibilityRole==="radio").map(n=>n.props.accessibilityState.selected)).toEqual([]);
});
it("billed prices are the largest rendered price text and are read in full",async()=>{
  await sheet();const price=root.root.findAll(n=>n.props.testID==="rendered-price");
  expect(price).toHaveLength(1);expect(price[0]!.props.accessibilityLabel).toBe(copy.monthPriceSpoken);
  expect(text()).not.toContain("$59.99 / year");
});
it("G7 retains web management but removes the yearly offer while AI is unavailable",async()=>{await render(createElement(MemberCardView,{membership:{...base(),available:false,tier:"member",state:"active",billing:{...base().billing!,platform:"web",plan:"monthly"}},onPortal:h.portal}));expect(text()).toContain(copy.manage);expect(text()).not.toContain("Switch to yearly");});
it("native-only web account shows paid status without offering a disabled portal or annual switch",async()=>{
  await render(createElement(MemberCardView,{membership:{...base(),webCheckoutAvailable:false,tier:"member",state:"active",billing:{...base().billing!,platform:"web",plan:"monthly"}},onPortal:h.portal}));
  expect(text()).toContain(copy.member);
  expect(text()).not.toContain(copy.manage);
  expect(text()).not.toContain("Switch to yearly");
});
it("store trials show their end date without a no-charge promise",async()=>{await render(createElement(MemberCardView,{membership:{...base(),tier:"trial",state:"trialing",billing:{...base().billing!,platform:"ios",trialEndsAt:"2026-12-12T20:00:00Z"}}}));expect(text()).toContain(localDate("2026-12-12T20:00:00Z"));expect(text()).not.toContain("Nothing will be charged");});
function retailStore(platform:"ios"|"android"="ios"):NativeMembership{
  return {platform,plans:[{plan:"yearly",price:"49,99 €",appleTrial:platform==="ios"},{plan:"monthly",price:"8,99 €",appleTrial:platform==="ios"}],status:"ready",busy:false,
    load:vi.fn(),purchase:vi.fn(),startTrial:vi.fn(),restore:vi.fn(),manage:vi.fn()};
}
it("native membership lists the localized billed terms before the App Store action, plus restore and a free exit",async()=>{
  h.platform="ios";const store=retailStore();
  await render(createElement(MembershipSheet,{membership:base(),display:{surface:"S8"},nativeStore:store,onClose:h.close,onPurchase:h.buy,onPortal:h.portal,onContinue:h.next}));
  const shown=text();
  expect(shown.indexOf("8,99 € per month")).toBeLessThan(shown.indexOf(retailCopy.continueApple));
  expect(shown).toContain("14 days free, then 8,99 € per month");
  for(const value of [copy.terms,copy.privacy,copy.notNow,copy.freePath,retailCopy.restore])expect(shown).toContain(value);
  expect(shown).not.toContain("$59.99 / year");expect(shown).not.toContain(copy.renewal);
  await act(async()=>{buttons().find(item=>item.props.label===retailCopy.continueApple)!.props.onPress();});
  expect(store.purchase).toHaveBeenCalledWith(store.plans[1]);expect(h.buy).not.toHaveBeenCalled();
});
it("native Settings offers restore and opens only the verified store management destination, with paid-through access after cancel",async()=>{
  h.platform="android";const store=retailStore("android");const expiresAt="2026-12-12T20:00:00Z";
  const m={...base(),tier:"member",state:"active",billing:{...base().billing!,platform:"android",plan:"yearly",expiresAt,cancelAtPeriodEnd:true}} as const;
  await render(createElement(MemberCardView,{membership:m,nativeStore:store,onOpen:h.next,onPortal:h.portal}));
  expect(text()).toContain(`Access until ${localDate(expiresAt)}`);
  expect(buttons().map(item=>item.props.label)).toEqual([copy.manage,retailCopy.restore]);
  await act(async()=>{for(const button of buttons())button.props.onPress();});
  expect(store.manage).toHaveBeenCalledWith("android","yearly");expect(store.restore).toHaveBeenCalledTimes(1);expect(h.portal).not.toHaveBeenCalled();
});
it("a recovering native purchase cannot resubmit while pending",async()=>{
  h.platform="android";const store={...retailStore("android"),status:"pending" as const};
  await render(createElement(MembershipSheet,{membership:base(),display:{surface:"S8"},nativeStore:store,onClose:h.close,onPurchase:h.buy,onPortal:h.portal,onContinue:h.next}));
  expect(text()).toContain(retailCopy.pending);expect(text()).not.toContain(retailCopy.continueApple);
  expect(buttons().find(button=>button.props.label===retailCopy.continuePlay)!.props.disabled).toBe(true);
  expect(buttons().find(button=>button.props.label===retailCopy.restore)!.props.disabled).toBe(false);
});
it("trial shows only the monthly price and passes it to checkout",async()=>{
  await sheet();expect(text()).not.toContain("$59.99 / year");
  expect(text()).toContain(copy.trialTerms.replace("{price}",copy.monthPrice));
  await act(async()=>buttons().find(n=>n.props.label===copy.trialStart)!.props.onPress());expect(h.buy).toHaveBeenCalledWith("monthly",true);
});
it("ineligible accounts see a purchase action without trial terms",async()=>{await sheet({...base(),trialEligible:false});expect(text()).not.toContain(copy.trialStart);expect(text()).not.toContain("14 days free");expect(text()).toContain(copy.checkoutMonth);});
it.each(["member","trial"] as const)("G2 rendered %s is never sold plans",async tier=>{await sheet({...base(),tier,state:tier==="trial"?"trialing":"active"});expect(text()).not.toMatch(/\$|Choose yearly|Start 14 days/);expect(root.root.findAll(n=>n.props.accessibilityRole==="radio")).toHaveLength(0);});
it("G7 AI unavailable is information only even with old eligible surface IDs",async()=>{await sheet({...base(),available:false});expect(text()).toContain(copy.aiUnavailable);expect(text()).not.toMatch(/\$|Choose yearly|Start 14 days/);});
it("store-only web explains the monthly offer before the free meters and has no billing action",async()=>{
  await sheet({...base(),webCheckoutAvailable:false});
  const contents=text();
  expect(contents).toContain(copy.webPlanUnavailable);
  expect(contents).toContain(copy.webPlanSummary);
  expect(contents.indexOf(copy.webPlanPrice)).toBeLessThan(contents.indexOf(copy.freePlan));
  expect(contents).not.toContain(copy.checkoutMonth);
  expect(contents).not.toContain(copy.trialStart);
  expect(root.root.findAllByProps({testID:"member-identity-card"})).toHaveLength(0);
});
it("a free pick uses the actual weekly reset without claiming a daily allowance",async()=>{
  const m=base();
  m.allowances.pick={used:0,left:1,cap:1,resetAt:"2026-12-07T00:00:00Z"};
  await render(createElement(AllowanceMeterView,{membership:m,kind:"pick"}));
  expect(text()).toContain("1 of 1 pick left");
  expect(text()).toContain(allowanceResetDate(m.allowances.pick.resetAt));
  expect(text()).not.toContain("left today");
});
it("a UTC month boundary shows its true local time in both calendar days",()=>{
  const reset="2027-01-01T00:00:00Z";
  expect(allowanceResetDate(reset,"en-US","America/Los_Angeles")).toMatch(/Dec 31.*4:00 PM PST/);
  expect(allowanceResetDate(reset,"en-US","UTC")).toMatch(/Jan 1.*12:00 AM UTC/);
});
it("already-member information does not contradict billing with a stale free-plan label",async()=>{await render(createElement(MembershipSheet,{membership:base(),display:{surface:"S8",information:true,billedBy:copy.platformIos},onClose:h.close,onPurchase:h.buy,onPortal:h.portal,onContinue:h.next}));expect(text()).toContain("Apple");expect(text()).not.toContain(copy.freePlan);expect(text()).not.toMatch(/\$|Choose yearly|Start 14 days/);});
it("Dynamic Type uses wrapping native price text and wrapping primary labels",async()=>{h.fontScale=2.5;await sheet();expect(root.root.findAllByType("RollingPrice" as never)).toHaveLength(0);const prices=root.root.findAll(n=>n.props.testID==="rendered-price");expect(prices).toHaveLength(1);for(const price of prices){expect(price.type).toBe("Text");expect(price.props.numberOfLines).toBeUndefined();expect(price.props.allowFontScaling).not.toBe(false);}expect(buttons().find(n=>n.props.label===copy.trialStart)!.props.wrap).toBe(true);});
it.each(["ios","android"])("native %s shows facts and no price, purchase, trial, manage or link",async platform=>{
  h.platform=platform;await sheet();expect(text()).toContain(copy.reset.replace("{date}",allowanceResetDate(base().allowances.hunt.resetAt)));expect(text()).not.toMatch(/\$|Choose yearly|Start 14 days|Manage membership|Switch to yearly|Terms|Privacy|https?:/);
  expect(root.root.findAll(n=>n.props.accessibilityRole==="radio"||n.props.accessibilityRole==="link")).toHaveLength(0);
});
it("S4 keeps the typed wish, local reset date and free path",async()=>{await sheet(base(),"S4");for(const c of ["A Leica Q3",copy.kept,copy.saveFree,allowanceResetDate(base().allowances.hunt.resetAt)])expect(text()).toContain(c);await act(async()=>buttons().find(n=>n.props.label===copy.saveFree)!.props.onPress());expect(h.close).toHaveBeenCalled();expect(h.next).toHaveBeenCalled();});
it.each(["free","trial","member"] as const)("S8 %s card renders its factual state",async tier=>{await render(createElement(MemberCardView,{membership:{...base(),tier,state:tier==="free"?"none":tier==="trial"?"trialing":"active",billing:{platform:"web",plan:"monthly",expiresAt:"2026-12-28T20:00:00Z",trialEndsAt:"2026-12-12T20:00:00Z",cancelAtPeriodEnd:false}},onOpen:h.next,onPortal:h.portal}));expect(text()).toContain(tier==="free"?copy.freePlan:tier==="trial"?copy.trial:copy.member);expect(text()).not.toContain("Switch to yearly");expect(buttons().some(button=>button.props.label===copy.manage)).toBe(tier==="member");});
it.each(["ios","android"])("S8 native member billed on %s has no management or purchase path",async platform=>{h.platform=platform;await render(createElement(MemberCardView,{membership:{...base(),tier:"member",state:"active",billing:{platform:"web",plan:"monthly",expiresAt:null,trialEndsAt:null,cancelAtPeriodEnd:false}},onOpen:h.next,onPortal:h.portal}));expect(text()).toContain("Stripe");expect(buttons()).toHaveLength(0);});
it.each(["composer","research","settings","chrome","limit"])("200 gate returns nothing new in %s before consent, on sign-out, error or 404",async place=>{
  const node=place==="composer"||place==="research"?createElement(AllowanceMeter):place==="settings"?createElement(MemberCard):place==="chrome"?createElement(WebPill):createElement(LimitNotice);
  await render(node);expect(root.toJSON()).toBeNull();
});
it("S14 only exists on web and is not shown to members",async()=>{h.ui.value=base();await render(createElement(WebPill));expect(text()).toContain(copy.membership);await act(async()=>{h.platform="ios";root.update(createElement(WebPill));});expect(root.toJSON()).toBeNull();await act(async()=>{h.platform="web";h.ui.value={...base(),tier:"member",state:"active"};root.update(createElement(WebPill));});expect(root.toJSON()).toBeNull();});
it("S2 rendered meter shows the count and local reset only after a membership 200",async()=>{h.ui.value=base();await render(createElement(AllowanceMeter));expect(text()).toContain("0 of 3");expect(text()).toContain(allowanceResetDate(base().allowances.hunt.resetAt));});
it("reduced motion uses opacity without transforms on every new animated surface",async()=>{h.reduced=true;await sheet();const nodes=root.root.findAll(n=>["membership-motion","plan-monthly"].includes(n.props.testID));expect(nodes.length).toBeGreaterThan(2);for(const n of nodes)expect(n.props.style.transform).toBeUndefined();});
it.each(THEME_ORDER)("%s rendered text uses the membership palette",async theme=>{h.theme=theme;await sheet();const p=THEMES[theme].palette;expect(text()).toContain(p.membershipInk);expect(text()).not.toContain(p.danger);});
it.each(["waiting","confirmed","timeout"] as const)("return %s keeps close first and offers calm retry only on timeout",async state=>{await render(createElement(ReturnStatus,{state,onClose:h.close,onRetry:h.next}));expect(root.root.findAll(n=>n.type==="Pressable" as never)[0]!.props.testID).toBe("membership-close");expect(buttons().some(n=>n.props.label===copy.retry)).toBe(state==="timeout");});
it("S17 acknowledges membership and continues the action",async()=>{await sheet({...base(),tier:"member",state:"active"},"S17");expect(text()).toContain(copy.welcomeTitle);expect(text()).not.toMatch(/\$|Choose yearly/);await act(async()=>buttons().find(n=>n.props.label===copy.continue)!.props.onPress());expect(h.next).toHaveBeenCalledTimes(1);});
it("S17 close uses dismissal rather than the Continue event",async()=>{await sheet({...base(),tier:"member",state:"active"},"S17");await act(async()=>root.root.findByProps({testID:"membership-close"}).props.onPress());expect(h.close).toHaveBeenCalledTimes(1);expect(h.next).not.toHaveBeenCalled();});
it.each([1,1.42,1.67,1.75])("R2 desktop web sheets have a centered 560 px cap at page zoom %s",async scale=>{
  h.zoom=scale;await sheet();const style=root.root.findByProps({testID:"membership-frame"}).props.style;
  expect(style).toMatchObject({width:"100%",maxWidth:560/scale,alignSelf:"center"});expect(style.maxWidth*scale).toBeCloseTo(560);
});
it.each(["free","trial","member"] as const)("R2 %s identity card has a centered 420 px cap and grows for Dynamic Type",async tier=>{
  const membership={...base(),tier};await render(createElement(MemberCardView,{membership}));
  const card=()=>root.root.findByProps({testID:"member-identity-card"}).props.style;
  expect(card()).toMatchObject({width:"100%",maxWidth:420,alignSelf:"center",aspectRatio:1.586});
  await act(async()=>{h.fontScale=2.5;root.update(createElement(MemberCardView,{membership}));});
  expect(card().maxWidth).toBe(420);expect(card().aspectRatio).toBeUndefined();
});
it.each(["trial","member"] as const)("R2 S17 %s has only close and Continue, with a capped card and trace",async tier=>{
  await sheet({...base(),tier,state:tier==="trial"?"trialing":"active"},"S17");
  expect(text()).not.toContain(copy.notNow);expect(text()).not.toContain(copy.freePath);
  expect(buttons().map(n=>n.props.label)).toEqual([copy.continue]);
  expect(root.root.findAllByType("Pressable" as never).map(n=>n.props.testID)).toEqual(["membership-close"]);
  expect(root.root.findByProps({testID:"member-identity-card"}).props.style.maxWidth).toBe(420);
  expect(root.root.findByProps({testID:"member-welcome-trace"}).parent!.props.style).toMatchObject({maxWidth:420,alignSelf:"center"});
});
it.each(["waiting","confirmed","timeout"] as const)("R2 return %s has state-specific body and footer actions",async state=>{
  await render(createElement(ReturnStatus,{state,onClose:h.close,onRetry:h.next}));
  expect(text()).not.toContain(copy.notNow);expect(text()).not.toContain(copy.freePath);
  expect(buttons().map(n=>n.props.label)).toEqual(state==="confirmed"?[copy.continue]:state==="timeout"?[copy.retry,copy.dismiss]:[copy.dismiss]);
  expect(text()).toContain(state==="confirmed"?copy.returnConfirmedBody:state==="timeout"?copy.returnTimeoutBody:copy.returnBody);
  if(state==="confirmed")expect(text()).not.toContain(copy.returnBody);
  await act(async()=>buttons().at(-1)!.props.onPress());expect(h.close).toHaveBeenCalledTimes(1);
  if(state==="timeout"){await act(async()=>buttons()[0]!.props.onPress());expect(h.next).toHaveBeenCalledTimes(1);}
});
it.each(["unavailable","billed-by","member","native"])("R2 %s information sheet offers Close without a sales footer",async info=>{
  if(info==="native")h.platform="ios";
  const membership=info==="unavailable"?{...base(),available:false}:info==="member"?{...base(),tier:"member" as const,state:"active" as const}:base();
  await render(createElement(MembershipSheet,{membership,display:{surface:"S8",...(info==="billed-by"?{information:true,billedBy:copy.platformIos}:{})},onClose:h.close,onPurchase:h.buy,onPortal:h.portal,onContinue:h.next}));
  expect(text()).not.toContain(copy.notNow);expect(text()).not.toContain(copy.freePath);
  expect(buttons().map(n=>n.props.label)).toEqual([copy.dismiss]);
  await act(async()=>buttons()[0]!.props.onPress());expect(h.close).toHaveBeenCalledTimes(1);
});
it("R2 S4 keeps Save without research as its own secondary action",async()=>{
  await sheet(base(),"S4");expect(text()).toContain(copy.saveFree);expect(text()).not.toContain(copy.notNow);expect(text()).not.toContain(copy.freePath);expect(text()).not.toContain(`"label":"${copy.dismiss}"`);
});
it.each(["hunt","concierge","pick","retake"] as const)("R2 zero-cap %s allowance renders nothing",async kind=>{
  const membership=base();membership.allowances[kind]={used:0,left:0,cap:0,resetAt:"2026-12-01T00:00:00Z"};
  await render(createElement(AllowanceMeterView,{membership,kind,onPress:h.next}));expect(root.toJSON()).toBeNull();
});
it.each([["hunt",8,10,"8 of 10 researched wishes left"],["concierge",52,60,"52 of 60 concierge messages left"],["pick",1,1,"1 of 1 pick left"],["retake",4,5,"4 of 5 photo retakes left"]] as const)("R2 %s meter uses lowercase benefit nouns",async(kind,left,cap,label)=>{
  const membership=base();membership.allowances[kind]={used:cap-left,left,cap,resetAt:"2026-12-01T00:00:00Z"};
  await render(createElement(AllowanceMeterView,{membership,kind,onPress:h.next}));expect(text()).toContain(label);expect(root.root.findByProps({testID:"membership-meter"}).props.accessibilityLabel).toBe(label);
});
it("R2 staff allowance with a null cap remains visible",async()=>{
  const membership=base();membership.allowances.hunt={used:0,left:null,cap:null,resetAt:"2026-12-01T00:00:00Z"};
  await render(createElement(AllowanceMeterView,{membership}));expect(text()).toContain("researched wishes: staff allowance");
});
it.each([1.42,1.67,1.75])("R2 identity and welcome trace caps compensate for page zoom %s",async scale=>{
  h.zoom=scale;await sheet({...base(),tier:"member",state:"active"},"S17");
  const card=root.root.findByProps({testID:"member-identity-card"}).props.style;
  expect(card.maxWidth*scale).toBeCloseTo(420);expect(card.minHeight*scale).toBeCloseTo(200);
  expect(root.root.findByProps({testID:"member-welcome-trace"}).parent!.props.style.maxWidth*scale).toBeCloseTo(420);
});

it.each(["S1","S7","S12","S13"] as SurfaceId[])("MG181 %s reuses the sales footer and close-first price hierarchy",async surface=>{
  await render(createElement(MembershipSheet,{membership:base(),display:{surface},onClose:h.close,onPurchase:h.buy,onPortal:h.portal,onContinue:h.next}));
  const actions=root.root.findAll(n=>n.type==="Button" as never||n.type==="Pressable" as never);expect(actions[0]!.props.testID).toBe("membership-close");
  for(const line of [copy.notNow,copy.freePath,copy.terms,copy.privacy])expect(text()).toContain(line);
  expect(root.root.findAllByProps({testID:"plan-monthly"})).toHaveLength(1);expect(text()).not.toContain("$59.99 / year");
});
it.each(["S1","S7","S12","S13"] as SurfaceId[])("MG181 %s renders nothing on native or for a member",async surface=>{
  h.platform="ios";await render(createElement(MembershipSheet,{membership:base(),display:{surface},onClose:h.close,onPurchase:h.buy,onPortal:h.portal,onContinue:h.next}));expect(root.toJSON()).toBeNull();
  h.platform="web";await act(async()=>root.update(createElement(MembershipSheet,{membership:{...base(),tier:"member",state:"active"},display:{surface},onClose:h.close,onPurchase:h.buy,onPortal:h.portal,onContinue:h.next})));expect(root.toJSON()).toBeNull();
});
it.each(["hunt","pick","concierge","retake"] as const)("MG181 feature focus highlights only %s",async focus=>{await render(createElement(MembershipSheet,{membership:base(),display:{surface:"S6",focus},onClose:h.close,onPurchase:h.buy,onPortal:h.portal,onContinue:h.next}));const selected=root.root.findAll(n=>n.props.testID==="membership-focused-benefit");expect(selected).toHaveLength(1);const labels={hunt:copy.researchBenefit,pick:copy.pickBenefit,concierge:copy.conciergeBenefit,retake:copy.retakeBenefit};expect(selected[0]!.findAllByType("Text" as never).flatMap(n=>n.children.filter(c=>typeof c==="string")).join(" ")).toContain(labels[focus]);});
it.each(["retake","concierge","pick"] as const)("MG181 %s mark is an Eyebrow and a dot without a padlock",async kind=>{await render(createElement(MemberMarkView,{kind,onPress:h.next}));expect(text()).toContain(copy.memberMark);expect(text()).not.toMatch(/padlock|lock|🔒/);await act(async()=>root.root.findByProps({testID:`member-mark-${kind}`}).props.onPress());expect(h.next).toHaveBeenCalledOnce();});
it("MG181 S5 uses 16 px rise and swipe dismissal, and reduced motion removes the transform",async()=>{
  await render(createElement(AfterSuccessCardView,{onOpen:h.next,onDismiss:h.close}));let motion=root.root.findByProps({testID:"after-success-motion"});expect(motion.props.style.transform).toBeDefined();await act(async()=>motion.props.onPanResponderRelease({}, {dx:61,dy:0}));expect(h.close).toHaveBeenCalledOnce();
  h.reduced=true;await act(async()=>root.update(createElement(AfterSuccessCardView,{onOpen:h.next,onDismiss:h.close})));motion=root.root.findByProps({testID:"after-success-motion"});expect(motion.props.style.transform).toBeUndefined();
});
it("MG181 S10 shows the real reset, a member mark, and a reachable daily dismissal",async()=>{await render(createElement(PickTeaserView,{membership:base(),onOpen:h.next,onDismiss:h.close}));expect(text()).toContain(allowanceResetDate(base().allowances.pick.resetAt));expect(text()).toContain(copy.memberMark);await act(async()=>buttons().find(n=>n.props.label===copy.notNow)!.props.onPress());expect(h.close).toHaveBeenCalledOnce();});
const trialFixture=():Membership=>({...base(),tier:"trial",state:"trialing",billing:{...base().billing!,platform:"web",trialEndsAt:"2026-12-12T20:00:00Z"}});
it("MG181 S11 has three exact dates and web no-charge information",async()=>{await render(createElement(TrialTimelineView,{membership:trialFixture()}));for(const day of ["2026-12-10T20:00:00Z","2026-12-11T20:00:00Z","2026-12-12T20:00:00Z"])expect(text()).toContain(localDate(day));expect(text()).toContain(copy.trialNoCharge);expect(text()).not.toMatch(/\$|Choose|Manage/);});
it.each(["ios","android"])("MG181 native %s trial dates have no prices, charge promises, actions or directions",async platform=>{h.platform=platform;await render(createElement(TrialTimelineView,{membership:trialFixture()}));expect(text()).toContain(localDate("2026-12-12T20:00:00Z"));expect(text()).not.toMatch(/Nothing is charged|\$|Choose|Manage|web|cancel/i);expect(buttons()).toHaveLength(0);});
it.each([["2026-12-10T20:00:00Z",copy.trialSoonBanner],["2026-12-12T08:00:00Z",copy.trialFinalBanner]])("MG181 S11 banner chooses the correct stage at %s",async(now,label)=>{await render(createElement(TrialBannerView,{membership:trialFixture(),now:Date.parse(now!),onOpen:h.next}));expect(text()).toContain(label!.replace("{date}",localDate("2026-12-12T20:00:00Z")));expect(text()).toContain(copy.trialNoCharge);});
it("MG181 S11 timeline sheet has only Close, not a sales footer",async()=>{await render(createElement(MembershipSheet,{membership:trialFixture(),display:{surface:"S11"},onClose:h.close,onPurchase:h.buy,onPortal:h.portal,onContinue:h.next}));expect(text()).toContain(copy.trialTimeline);expect(text()).not.toContain(copy.notNow);expect(buttons().map(n=>n.props.label)).toEqual([copy.dismiss]);});
it("S15 never renders an old yearly sales surface", async () => { await sheet({...base(), tier:"member", state:"active"}, "S15"); expect(root.toJSON()).toBeNull(); });
it.each([true,false])("MG181 S16 billing banner web=%s stays quiet and native stays information only",async web=>{await render(createElement(BillingBannerView,{web,onManage:h.portal}));expect(text()).toContain(web?copy.billingProblemWeb:copy.billingProblemNative);expect(root.root.findByProps({testID:"surface-S16"}).props.style.backgroundColor).toBe(THEMES.emerald.palette.membershipBg);expect(text()).not.toMatch(/danger|warning|grace/);expect(buttons()).toHaveLength(web?1:0);});
it.each(["ios","android"])("MG182 S16 on %s never gives web payment directions",async platform=>{h.platform=platform;await render(createElement(BillingBannerView,{web:true,onManage:h.portal}));expect(text()).toContain(copy.billingProblemNative);expect(text()).not.toContain(copy.billingProblemWeb);expect(text()).not.toMatch(/Stripe|payment method|web/i);expect(buttons()).toHaveLength(0);});
it("MG181 compact concierge S4 keeps the conversation and provides a web entry",async()=>{await render(createElement(CompactLimitView,{membership:base(),pending:{kind:"concierge",title:"A Leica Q3",resume:h.next,free:h.close},onOpen:h.next}));for(const line of [copy.keepChat,copy.conciergeKept,copy.seeMembership,allowanceResetDate(base().allowances.concierge.resetAt)])expect(text()).toContain(line);expect(text()).not.toContain(copy.saveFree);});
it.each(["hunt","concierge","pick","retake"] as const)("MG181 singular and plural %s allowance wording is grammatical",async kind=>{
  const m=base();m.allowances[kind]={used:0,left:1,cap:1,resetAt:m.allowances[kind].resetAt};await render(createElement(AllowanceMeterView,{membership:m,kind}));expect(text()).toContain(`1 of 1 ${copy[`${kind}Singular`]} left`);
  m.allowances[kind]={...m.allowances[kind],used:0,left:2,cap:2};await act(async()=>root.update(createElement(AllowanceMeterView,{membership:m,kind})));expect(text()).toContain(`2 of 2 ${copy[`${kind}Allowance`]} left`);
});
it.each([1,1.42,1.75])("MG181 whole Settings membership column is capped at zoom %s",async scale=>{h.zoom=scale;await render(createElement(MemberCardView,{membership:base()}));const column=root.root.findByProps({testID:"membership-card-free"}).props.style;expect(column.maxWidth*scale).toBeCloseTo(420);expect(column.width).toBe("100%");expect(column.alignSelf).toBe("center");expect(root.root.findAll(n=>n.props.testID==="membership-meter").every(n=>n.parent?.parent!==null)).toBe(true);});
it("MG181 offscreen Details and covered home never consume S9",async()=>{h.ui.value={...base(),surfaces:["S9"]};h.ui.permits.mockReturnValue(true);h.page="list";await render(createElement(PlanLine));expect(h.ui.claim).not.toHaveBeenCalled();h.page="details";h.route="/wishes/synthetic";await act(async()=>root.update(createElement(PlanLine)));expect(h.ui.claim).not.toHaveBeenCalled();h.route="/wishes";await act(async()=>root.update(createElement(PlanLine)));expect(h.ui.claim).toHaveBeenCalledWith("S9");expect(text()).toContain(copy.planLine);});
it.each(["ios","android"])("MG181 raw sales views also fail closed on native %s",async platform=>{
  h.platform=platform;
  const views=[createElement(MemberMarkView,{kind:"retake",onPress:h.next}),createElement(LastResearchNoteView),createElement(PlanLineView,{onPress:h.next}),createElement(AfterSuccessCardView,{onOpen:h.next,onDismiss:h.close}),createElement(PickTeaserView,{membership:base(),onOpen:h.next,onDismiss:h.close}),createElement(CompactLimitView,{membership:base(),pending:{kind:"concierge",title:"Synthetic",resume:h.next,free:h.close},onOpen:h.next})];
  for(const view of views){await render(view);expect(root.toJSON()).toBeNull();await act(async()=>root.unmount());}
});
it("MG181 keeping a compact conversation closes its notice and invokes the free action",async()=>{h.ui.value=base();h.ui.permits.mockReturnValue(true);h.ui.inline={kind:"concierge",title:"Synthetic kept message",resume:h.next,free:h.close};await render(createElement(LimitNotice,{kind:"concierge"}));await act(async()=>buttons().find(n=>n.props.label===copy.keepChat)!.props.onPress());expect(h.ui.dismiss).toHaveBeenCalledOnce();expect(h.close).toHaveBeenCalledOnce();});
it.each(["ios","android"] as const)("MG181 web Settings keeps %s billing factual without a Stripe yearly offer",async platform=>{await render(createElement(MemberCardView,{membership:{...base(),tier:"member",state:"active",billing:{...base().billing!,platform,plan:"monthly"}},onPortal:h.portal}));expect(text()).not.toContain("Switch to yearly");expect(text()).not.toContain("$59.99 / year");});
it("MG181 the pick member mark remains after the daily teaser is dismissed",async()=>{h.ui.value=base();h.ui.permits.mockReturnValue(true);await render(createElement(PickTeaser,{day:"2026-11-28"}));expect(text()).toContain("A daily pick with membership.");await act(async()=>buttons().find(n=>n.props.label===copy.notNow)!.props.onPress());expect(text()).not.toContain("A daily pick with membership.");const marks=root.root.findAllByProps({testID:"member-mark-pick"});expect(marks).toHaveLength(1);await act(async()=>marks[0]!.props.onPress());expect(h.ui.open).toHaveBeenCalledWith("S6",undefined,"pick");expect(h.ui.dismissSurface).toHaveBeenCalledWith("S10");});

it.each(["hunt","concierge","pick","retake"] as const)("V5 grammatical reset fact for %s",async kind=>{
  await render(createElement(LimitFacts,{membership:base(),pending:{kind,title:"Synthetic wish",resume:h.next,free:h.close}}));
  const expected={hunt:"Research resets",concierge:"Concierge messages reset",pick:"Your pick allowance resets",retake:"Photo retakes reset"};
  expect(text()).toContain(`${expected[kind]} on ${allowanceResetDate(base().allowances[kind].resetAt)}.`);
});
it.each(["S12","S13"] as const)("V7 post-trial %s never offers another trial",async surface=>{
  await render(createElement(MembershipSheet,{membership:previewMembership(base(),surface),display:{surface},onClose:h.close,onPurchase:h.buy,onPortal:h.portal,onContinue:h.next}));
  expect(text()).not.toContain(copy.trialStart);expect(text()).not.toContain("14 days free");expect(text()).toContain(copy.checkoutMonth);
});
it("V2 S7 renders exactly one benefit by ISO week and retains G6",async()=>{
  vi.useFakeTimers();vi.setSystemTime(new Date("2026-01-01T12:00:00Z"));expect(isoWeek()).toBe(1);
  const node=()=>createElement(MembershipSheet,{membership:base(),display:{surface:"S7" as const},photo:"data:image/png;base64,synthetic",onClose:h.close,onPurchase:h.buy,onPortal:h.portal,onContinue:h.next});
  await render(node());expect(root.root.findAllByProps({testID:"weekly-benefit"})).toHaveLength(1);expect(text()).toContain(copy.researchBenefit);expect(text()).not.toContain(copy.conciergeBenefit);
  for(const line of [copy.notNow,copy.freePath,copy.trialTerms.replace("{price}",copy.monthPrice),copy.terms,copy.privacy])expect(text()).toContain(line);
  expect(root.root.findByType("Hero" as never).props.photo).toBe("data:image/png;base64,synthetic");
  vi.setSystemTime(new Date("2026-01-08T12:00:00Z"));await act(async()=>root.update(node()));expect(text()).toContain(copy.pickFigures);expect(text()).not.toContain(copy.researchBenefit);vi.useRealTimers();
});
it("V4 S11 uses the same InlineCard material as S16",async()=>{
  const m={...base(),tier:"trial" as const,state:"trialing" as const,billing:{...base().billing!,trialEndsAt:"2026-12-12T20:00:00Z"}};
  await render(createElement(TrialBannerView,{membership:m}));const style=root.root.findByProps({testID:"surface-S11-banner"}).props.style;
  await act(async()=>root.update(createElement(BillingBannerView,{web:false})));expect(root.root.findByProps({testID:"surface-S16"}).props.style).toEqual(style);
});
it("V1 teaser composes a blurred photo, shade and grain without a skeleton",async()=>{
  await render(createElement(PickTeaserView,{membership:base(),photo:"data:image/png;base64,synthetic",onOpen:h.next,onDismiss:h.close}));
  expect(root.root.findByType("Image" as never).props.source.uri).toBe("data:image/png;base64,synthetic");expect(root.root.findByType("BlurView" as never).props.intensity).toBeGreaterThanOrEqual(90);expect(root.root.findAllByType("Shade" as never)).toHaveLength(1);expect(root.root.findAllByType("Grain" as never)).toHaveLength(1);
});
it("R2-2 meters and Settings retain their rendered content during revalidation and disappear with no value",async()=>{
  h.ui.value=base();const node=createElement("Content",{},createElement(AllowanceMeter,{kind:"hunt"}),createElement(MemberCard));await render(node);
  const before=JSON.stringify((root.toJSON() as {children:unknown}).children);await act(async()=>root.update(createElement("Content",{revalidating:true},createElement(AllowanceMeter,{kind:"hunt"}),createElement(MemberCard))));
  expect(JSON.stringify((root.toJSON() as {children:unknown}).children)).toBe(before);expect(root.root.findAllByProps({testID:"membership-card-free"})).toHaveLength(1);
  h.ui.value=null;await act(async()=>root.update(createElement("Content",{},createElement(AllowanceMeter,{kind:"hunt"}),createElement(MemberCard))));expect(root.root.findAllByProps({testID:"membership-meter"})).toHaveLength(0);expect(root.root.findAllByProps({testID:"membership-card-free"})).toHaveLength(0);
});

it.each(["past","wish","none"])("R3-3 teaser source order: %s, with no picks lookup",async source=>{
  h.ui.value=base();h.ui.permits.mockReturnValue(true);
  const past="https://fixture.invalid/shown-past.jpg",wish="https://fixture.invalid/shown-wish.jpg";
  if(source==="past")h.past.mockReturnValue(past);
  if(source!=="none")h.wishes=[{tier:"must",details:{agent:{imageUrl:wish}}} as Wish];
  await render(createElement(PickTeaser,{day:"2026-11-28"}));
  expect(h.past).toHaveBeenCalledWith({account:"a",at:1},"2026-11-28");
  const images=root.root.findAllByType("Image" as never);
  if(source==="none"){expect(images).toHaveLength(0);expect(root.root.findAllByType("Atmosphere" as never)).toHaveLength(1);}
  else expect(images[0]!.props.source.uri).toBe(source==="past"?past:wish);
  expect(h.api).not.toHaveBeenCalled();expect(h.picksRequest).not.toHaveBeenCalled();
});
it("R3-3 failed teaser image uses atmosphere and a different URL can load",async()=>{
  const node=(photo:string)=>createElement(PickTeaserView,{membership:base(),photo,onOpen:h.next,onDismiss:h.close});
  await render(node("https://fixture.invalid/failed.jpg"));
  await act(async()=>root.root.findByType("Image" as never).props.onError());
  expect(root.root.findAllByType("Image" as never)).toHaveLength(0);expect(root.root.findAllByType("Atmosphere" as never)).toHaveLength(1);
  await act(async()=>root.update(node("https://fixture.invalid/another.jpg")));
  expect(root.root.findByType("Image" as never).props.source.uri).toBe("https://fixture.invalid/another.jpg");
});
it("one checkout at a time: a second tap on either purchase button before the first has finished starts nothing (button patterns, 2026-12-09)",async()=>{
  await sheet();
  const trial=()=>buttons().find(n=>n.props.label===copy.trialStart)!, direct=()=>buttons().find(n=>n.props.label===copy.checkoutMonth)!;
  await act(async()=>{trial().props.onPress();trial().props.onPress();direct().props.onPress();});
  expect(h.buy).toHaveBeenCalledTimes(1);
  // The purchase ran and ended (busy came and went, a failure say): it can be tried again.
  await act(async()=>root.update(createElement(MembershipSheet,{membership:base(),display:{surface:"S8"},busy:true,onClose:h.close,onPurchase:h.buy,onPortal:h.portal,onContinue:h.next})));
  await act(async()=>{direct().props.onPress();});
  expect(h.buy).toHaveBeenCalledTimes(1);
  await act(async()=>root.update(createElement(MembershipSheet,{membership:base(),display:{surface:"S8"},busy:false,onClose:h.close,onPurchase:h.buy,onPortal:h.portal,onContinue:h.next})));
  await act(async()=>{direct().props.onPress();});
  expect(h.buy).toHaveBeenCalledTimes(2);
});
