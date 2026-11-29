// This module is excluded from production's route context and import graph by metro.config.js.
import { ScrollView,Text,View,useWindowDimensions } from "react-native";
import { PageSizeProvider } from "../../lib/page-size";
import { ThemeScope,THEMES,type,usePalette } from "../../lib/theme";
import { copy } from "../../lib/membership/words";
import type { Membership } from "../../lib/membership/state";
import { MemberCardView } from "./member-card";
import { MembershipSheet } from "./membership-sheet";
import { ReturnStatus } from "./return-status";
import { AfterSuccessCardView,BillingBannerView,MemberMarkView,PickTeaserView,YearlyCardView,LastResearchNoteView,PlanLineView } from "./inline-surfaces";
import { TrialBannerView,TrialTimelineView } from "./trial-timeline";
import { CompactLimitView } from "./limit-sheet";
import { MemberText } from "./frame";
import { zoom } from "../../lib/viewport";
import type { SurfaceId } from "../../lib/membership/schedule";
// Development labels are deliberately outside the production copy-cleaning list.
export const previewCopy={
  "previewHeading": "{theme} · {size}",
  "previewTitle": "Membership preview",
  "previewPhone": "Phone fixture",
  "previewDesktop": "Desktop fixture",
  "previewWish": "Fixture wish: a Leica Q3",
  "previewWaiting": "Return: waiting",
  "previewConfirmed": "Return: confirmed",
  "previewTimeout": "Return: timeout",
  "previewEligible": "Paywall: trial eligible",
  "previewIneligible": "Paywall: no trial",
  "previewMember": "Paywall: member",
  "previewUnavailable": "Paywall: research unavailable",
  "previewLimit": "S4: limit reached",
  "previewFree": "S8: free",
  "previewTrial": "S8: trial",
  "previewPaid": "S8: member",
  "previewWelcome": "S17: welcome",
  "previewFirst": "S1: first priced wish",
  "previewLast": "S3: last research",
  "previewSuccess": "S5: after success",
  "previewMarks": "S6: member marks",
  "previewWeekly": "S7: weekly invitation",
  "previewPlan": "S9: plan line",
  "previewPick": "S10: pick teaser",
  "previewTimeline": "S11: trial timeline",
  "previewTrialSoon": "S11: two days before",
  "previewTrialLast": "S11: last day",
  "previewEnded": "S12: trial ended",
  "previewWinback": "S13: win-back",
  "previewYearly": "S15: yearly invitation",
  "previewBilling": "S16: billing grace",
  "previewConcierge": "S4: compact concierge"
} as const;
export function previewMembership(base:Membership,surface:SurfaceId):Membership{
  return {...base,trialEligible:surface!=="S12"&&surface!=="S13",state:surface==="S12"||surface==="S13"?"expired":"none",surfaces:["S8",surface]};
}
const noop=()=>{};
const allowance=(caps:number[],used:number[],resetAt="2026-12-01T00:00:00Z")=>Object.fromEntries(["hunt","concierge","pick","retake"].map((kind,i)=>[kind,{used:used[i]!,left:caps[i]!-used[i]!,cap:caps[i]!,resetAt}])) as Membership["allowances"];
export default function MembershipPreview(){
  const outer=usePalette();useWindowDimensions();
  const previewStyle={width:"100%" as const,maxWidth:560/zoom(),alignSelf:"center" as const,gap:12};
  if(!__DEV__)return null;
  const base:Membership={tier:"free",state:"none",source:null,trialEligible:true,available:true,surfaces:["S2","S4","S8","S14"],billing:{platform:null,plan:null,expiresAt:null,trialEndsAt:null,cancelAtPeriodEnd:false},allowances:allowance([3,10,1,0],[3,2,0,0])};
  const trial:Membership={...base,tier:"trial",state:"trialing",trialEligible:false,surfaces:["S17"],billing:{...base.billing!,platform:"web",trialEndsAt:"2026-12-12T20:00:00Z"},allowances:allowance([10,60,1,5],[2,8,0,1],"2026-12-12T20:00:00Z")};
  const member:Membership={...base,tier:"member",state:"active",trialEligible:false,surfaces:["S15","S17"],billing:{...base.billing!,platform:"web",plan:"monthly",expiresAt:"2026-12-28T20:00:00Z"},allowances:allowance([20,200,1,15],[4,12,0,2])};
  const photo="data:image/svg+xml,"+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="500" height="300"><rect width="500" height="300" fill="#44382d"/><ellipse cx="300" cy="140" rx="170" ry="100" fill="#a39376"/><rect x="120" y="85" width="250" height="130" rx="30" fill="#252a28"/><circle cx="280" cy="150" r="62" fill="#b8aa8a"/><circle cx="280" cy="150" r="42" fill="#263736"/></svg>');
  const sheets=[{label:previewCopy.previewEligible,m:base},{label:previewCopy.previewIneligible,m:{...base,trialEligible:false}},{label:previewCopy.previewMember,m:member},{label:previewCopy.previewUnavailable,m:{...base,available:false,surfaces:[]}}];
  return <ScrollView><Text style={[type.title1,{color:outer.ink}]}>{previewCopy.previewTitle}</Text>{(["ivory","emerald"] as const).flatMap(theme=>([390,960] as const).map(width=><ThemeScope key={`${theme}-${width}`} id={theme}><PageSizeProvider width={width} height={844}><ScrollView horizontal><View testID="MG0180_DEV_FIXTURES_ONLY" style={{width,padding:16,gap:24,backgroundColor:THEMES[theme].palette.bg}}><Text style={type.title2}>{previewCopy.previewHeading.replace("{theme}",THEMES[theme].name).replace("{size}",width===390?previewCopy.previewPhone:previewCopy.previewDesktop)}</Text>
    {sheets.map(({label,m})=><View key={label}><Text style={[type.label,{color:THEMES[theme].palette.ink}]}>{label}</Text><MembershipSheet membership={m} display={{surface:"S8"}} onClose={noop} onPurchase={noop} onPortal={noop} onContinue={noop}/></View>)}
    <Text style={[type.label,{color:THEMES[theme].palette.ink}]}>{previewCopy.previewLimit}</Text><MembershipSheet membership={base} display={{surface:"S4",pending:{kind:"hunt",title:previewCopy.previewWish,free:noop,resume:noop}}} onClose={noop} onPurchase={noop} onPortal={noop} onContinue={noop}/>
    {[{label:previewCopy.previewFree,m:base},{label:previewCopy.previewTrial,m:trial},{label:previewCopy.previewPaid,m:member}].map(({label,m})=><View key={label}><Text style={[type.label,{color:THEMES[theme].palette.ink}]}>{label}</Text><MemberCardView membership={m} onOpen={noop} onPortal={noop}/></View>)}
    {(["waiting","confirmed","timeout"] as const).map(state=><View key={state}><ReturnStatus state={state} onClose={noop} onRetry={noop}/></View>)}
    <Text style={[type.label,{color:THEMES[theme].palette.ink}]}>{previewCopy.previewWelcome}</Text><MembershipSheet membership={member} display={{surface:"S17"}} onClose={noop} onPurchase={noop} onPortal={noop} onContinue={noop}/>
    {([["S1",previewCopy.previewFirst],["S7",previewCopy.previewWeekly],["S12",previewCopy.previewEnded],["S13",previewCopy.previewWinback]] as [SurfaceId,string][]).map(([surface,label])=><View testID={`preview-${surface}`} key={surface} style={previewStyle}><Text style={[type.label,{color:THEMES[theme].palette.ink}]}>{label}</Text><MembershipSheet membership={previewMembership(base,surface)} photo={photo} display={{surface}} onClose={noop} onPurchase={noop} onPortal={noop} onContinue={noop}/></View>)}
    <View testID="preview-S3" style={previewStyle}><MemberText style={type.label}>{previewCopy.previewLast}</MemberText><LastResearchNoteView/></View>
    <View testID="preview-S5" style={previewStyle}><MemberText style={type.label}>{previewCopy.previewSuccess}</MemberText><AfterSuccessCardView onOpen={noop} onDismiss={noop}/></View>
    <View testID="preview-S6" style={previewStyle}><MemberText style={type.label}>{previewCopy.previewMarks}</MemberText>{(["retake","concierge","pick"] as const).map(kind=><MemberMarkView key={kind} kind={kind} onPress={noop}/>)}</View>
    <View testID="preview-S9" style={previewStyle}><MemberText style={type.label}>{previewCopy.previewPlan}</MemberText><PlanLineView onPress={noop}/></View>
    <View testID="preview-S10" style={previewStyle}><MemberText style={type.label}>{previewCopy.previewPick}</MemberText><PickTeaserView photo={photo} membership={{...base,allowances:allowance([3,10,1,0],[1,10,1,0],"2026-11-30T00:00:00Z")}} onOpen={noop} onDismiss={noop}/></View>
    <View testID="preview-S11-timeline" style={previewStyle}><MemberText style={type.label}>{previewCopy.previewTimeline}</MemberText><MembershipSheet membership={trial} display={{surface:"S11"}} onClose={noop} onPurchase={noop} onPortal={noop} onContinue={noop}/></View>
    <View testID="preview-S11-soon" style={previewStyle}><MemberText style={type.label}>{previewCopy.previewTrialSoon}</MemberText><TrialBannerView membership={trial} now={Date.parse("2026-12-10T20:00:00Z")} onOpen={noop}/></View>
    <View testID="preview-S11-last" style={previewStyle}><MemberText style={type.label}>{previewCopy.previewTrialLast}</MemberText><TrialBannerView membership={trial} now={Date.parse("2026-12-12T08:00:00Z")} onOpen={noop}/></View>
    <View testID="preview-S15" style={previewStyle}><MemberText style={type.label}>{previewCopy.previewYearly}</MemberText><YearlyCardView onOpen={noop}/></View>
    <View testID="preview-S15-sheet" style={previewStyle}><MembershipSheet membership={member} display={{surface:"S15"}} onClose={noop} onPurchase={noop} onPortal={noop} onContinue={noop}/></View>
    <View testID="preview-S16" style={previewStyle}><MemberText style={type.label}>{previewCopy.previewBilling}</MemberText><BillingBannerView web onManage={noop}/></View>
    <View testID="preview-concierge" style={previewStyle}><MemberText style={type.label}>{previewCopy.previewConcierge}</MemberText><CompactLimitView membership={base} pending={{kind:"concierge",title:previewCopy.previewWish,resume:noop,free:noop}} onOpen={noop}/></View>
  </View></ScrollView></PageSizeProvider></ThemeScope>))}</ScrollView>;
}


