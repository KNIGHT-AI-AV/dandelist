import { Platform,View } from "react-native";
import { useMembershipPage,useSurface } from "../../lib/membership/use-surface";
import { useMembershipUI } from "../../lib/membership/ui";
import type { Membership } from "../../lib/membership/state";
import { copy,localDate,words } from "../../lib/membership/words";
import { type } from "../../lib/theme";
import { Eyebrow,QuietButton } from "../lux";
import { InlineCard } from "./inline-surfaces";
import { MemberText,Mono } from "./frame";

export function TrialTimelineView({membership:m}:{membership:Membership}){
  const end=m.billing?.trialEndsAt;
  if(m.tier!=="trial"||!end)return null;
  return <View testID="surface-S11" style={{gap:12}}><Eyebrow>{copy.trialTimeline}</Eyebrow>{[
    [copy.trialReminder,localDate(new Date(Date.parse(end)-2*86400000).toISOString())],
    [copy.trialLastDay,localDate(new Date(Date.parse(end)-86400000).toISOString())],
    [copy.trialEnd,localDate(end)],
  ].map(([label,date])=><View key={label} style={{gap:4}}><MemberText muted style={type.footnote}>{label}</MemberText><Mono>{date}</Mono></View>)}{Platform.OS==="web"&&m.billing?.platform!=="ios"&&m.billing?.platform!=="android"?<MemberText>{copy.trialNoCharge}</MemberText>:null}</View>;
}
export function TrialBannerView({membership:m,onOpen,now=Date.now()}:{membership:Membership;onOpen?():void;now?:number}){
  const end=m.billing?.trialEndsAt;if(!end)return null;
  const left=Date.parse(end)-now;
  return <InlineCard id="surface-S11-banner"><View testID="trial-banner" style={{gap:8}}><MemberText>{words(left<=86400000?copy.trialFinalBanner:copy.trialSoonBanner,{date:localDate(end)})}</MemberText>{Platform.OS==="web"&&m.billing?.platform!=="ios"&&m.billing?.platform!=="android"?<MemberText muted>{copy.trialNoCharge}</MemberText>:null}{Platform.OS==="web"&&onOpen?<QuietButton label={copy.trialTimeline} onPress={onOpen}/>:null}</View></InlineCard>;
}
export function TrialBanner(){
  const s=useSurface("S11",{active:useMembershipPage("list")});return s.visible&&s.ui.value?<TrialBannerView membership={s.ui.value} onOpen={()=>void s.ui.open("S11")}/>:null;
}
export function TrialTimelineEntry(){
  const ui=useMembershipUI();return Platform.OS==="web"&&ui.value?.tier==="trial"&&ui.permits?.("S11",true)?<QuietButton label={copy.trialTimeline} onPress={()=>void ui.open("S11")}/>:null;
}
