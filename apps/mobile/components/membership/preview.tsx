// This module is excluded from production's route context and import graph by metro.config.js.
import { ScrollView,Text,View } from "react-native";
import { PageSizeProvider } from "../../lib/page-size";
import { ThemeScope,THEMES,type,usePalette } from "../../lib/theme";
import { copy } from "../../lib/membership/words";
import type { Membership } from "../../lib/membership/state";
import { MemberCardView } from "./member-card";
import { MembershipSheet } from "./membership-sheet";
import { ReturnStatus } from "./return-status";
const noop=()=>{};
const allowance=(caps:number[],used:number[],resetAt="2026-12-01T00:00:00Z")=>Object.fromEntries(["hunt","concierge","pick","retake"].map((kind,i)=>[kind,{used:used[i]!,left:caps[i]!-used[i]!,cap:caps[i]!,resetAt}])) as Membership["allowances"];
export default function MembershipPreview(){
  const outer=usePalette();
  if(!__DEV__)return null;
  const base:Membership={tier:"free",state:"none",source:null,trialEligible:true,available:true,surfaces:["S2","S4","S8","S14"],billing:{platform:null,plan:null,expiresAt:null,trialEndsAt:null,cancelAtPeriodEnd:false},allowances:allowance([3,10,1,0],[3,2,0,0])};
  const trial:Membership={...base,tier:"trial",state:"trialing",trialEligible:false,surfaces:["S17"],billing:{...base.billing!,platform:"web",trialEndsAt:"2026-12-12T20:00:00Z"},allowances:allowance([10,60,1,5],[2,8,0,1],"2026-12-12T20:00:00Z")};
  const member:Membership={...base,tier:"member",state:"active",trialEligible:false,surfaces:["S17"],billing:{...base.billing!,platform:"web",plan:"monthly",expiresAt:"2026-12-28T20:00:00Z"},allowances:allowance([20,200,1,15],[4,12,0,2])};
  const sheets=[{label:copy.previewEligible,m:base},{label:copy.previewIneligible,m:{...base,trialEligible:false}},{label:copy.previewMember,m:member},{label:copy.previewUnavailable,m:{...base,available:false,surfaces:[]}}];
  return <ScrollView><Text style={[type.title1,{color:outer.ink}]}>{copy.previewTitle}</Text>{(["ivory","emerald"] as const).flatMap(theme=>([390,960] as const).map(width=><ThemeScope key={`${theme}-${width}`} id={theme}><PageSizeProvider width={width} height={844}><ScrollView horizontal><View testID="MG0180_DEV_FIXTURES_ONLY" style={{width,padding:16,gap:24,backgroundColor:THEMES[theme].palette.bg}}><Text style={type.title2}>{copy.previewHeading.replace("{theme}",THEMES[theme].name).replace("{size}",width===390?copy.previewPhone:copy.previewDesktop)}</Text>
    {sheets.map(({label,m})=><View key={label}><Text style={[type.label,{color:THEMES[theme].palette.ink}]}>{label}</Text><MembershipSheet membership={m} display={{surface:"S8"}} onClose={noop} onPurchase={noop} onPortal={noop} onContinue={noop}/></View>)}
    <Text style={[type.label,{color:THEMES[theme].palette.ink}]}>{copy.previewLimit}</Text><MembershipSheet membership={base} display={{surface:"S4",pending:{kind:"hunt",title:copy.previewWish,free:noop,resume:noop}}} onClose={noop} onPurchase={noop} onPortal={noop} onContinue={noop}/>
    {[{label:copy.previewFree,m:base},{label:copy.previewTrial,m:trial},{label:copy.previewPaid,m:member}].map(({label,m})=><View key={label}><Text style={[type.label,{color:THEMES[theme].palette.ink}]}>{label}</Text><MemberCardView membership={m} onOpen={noop} onPortal={noop}/></View>)}
    {(["waiting","confirmed","timeout"] as const).map(state=><View key={state}><ReturnStatus state={state} onClose={noop} onRetry={noop}/></View>)}
    <Text style={[type.label,{color:THEMES[theme].palette.ink}]}>{copy.previewWelcome}</Text><MembershipSheet membership={member} display={{surface:"S17"}} onClose={noop} onPurchase={noop} onPortal={noop} onContinue={noop}/>
  </View></ScrollView></PageSizeProvider></ThemeScope>))}</ScrollView>;
}


