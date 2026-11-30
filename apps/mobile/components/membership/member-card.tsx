import { Platform,View,useWindowDimensions } from "react-native";
import { useMembershipUI } from "../../lib/membership/ui";
import type { Membership } from "../../lib/membership/state";
import type { NativeMembership } from "../../lib/billing/retail";
import { canSell,copy,localDate,platformName,words } from "../../lib/membership/words";
import { radius,type,usePalette } from "../../lib/theme";
import { zoom } from "../../lib/viewport";
import { Eyebrow,QuietButton } from "../lux";
import { MemberText } from "./frame";
import { AllowanceMeterView } from "./allowance-meter";
import { YearlyCardView } from "./inline-surfaces";
import { TrialTimelineEntry } from "./trial-timeline";
import { NativeManage, NativeRestore, NativeStatus } from "./native-offer";

export function MemberCardView({membership,name,onOpen,onPortal,onYearly,nativeStore,compact=false,yearlyAllowed=true}:{membership:Membership;name?:string|null;onOpen?():void;onPortal?():void;onYearly?():void;nativeStore?:NativeMembership;compact?:boolean;yearlyAllowed?:boolean}){
  const p=usePalette(),m=membership,web=Platform.OS==="web",{fontScale}=useWindowDimensions(),scale=web?zoom():1;
  return <View testID={`membership-card-${m.tier}`} style={{width:"100%",maxWidth:420/scale,alignSelf:"center",backgroundColor:p.membershipBg,gap:16}}><View testID="member-identity-card" style={{width:"100%",maxWidth:420/scale,alignSelf:"center",borderColor:m.tier==="member"?p.membershipAction:p.line,borderWidth:1,borderRadius:radius.lg,padding:20,gap:16,minHeight:200/scale,aspectRatio:fontScale>1.1?undefined:1.586,justifyContent:"center"}}>
    <Eyebrow>{m.tier==="free"?copy.freePlan:m.tier==="trial"?copy.trial:copy.member}</Eyebrow>
    {name?<MemberText style={type.title2}>{name}</MemberText>:null}
    {m.tier==="member"?<MemberText>{words(copy.billedBy,{platform:platformName(m.billing?.platform)})}</MemberText>:null}
    {m.tier==="trial"&&m.billing?.trialEndsAt?<MemberText>{words(m.billing.platform==="ios"||m.billing.platform==="android"&&m.billing.plan?copy.trialDate:copy.trialUntil,{date:localDate(m.billing.trialEndsAt)})}</MemberText>:null}
    {m.tier==="member"&&m.billing?.expiresAt?<MemberText muted>{words(m.billing.cancelAtPeriodEnd?copy.accessUntil:copy.renews,{date:localDate(m.billing.expiresAt)})}</MemberText>:null}
    </View>
    {!compact?(["hunt","concierge","pick","retake"] as const).map(kind=><AllowanceMeterView key={kind} membership={m} kind={kind}/>):null}
    {(web||nativeStore)&&canSell(m)&&onOpen?<QuietButton label={copy.seeMembership} onPress={onOpen}/>:null}
    {web&&m.webCheckoutAvailable!==false&&m.tier==="member"&&m.billing?.platform==="web"&&onPortal?<QuietButton label={copy.manage} onPress={onPortal}/>:null}
    {yearlyAllowed&&web&&m.webCheckoutAvailable!==false&&m.tier==="member"&&m.state==="active"&&m.billing?.platform==="web"&&m.billing.plan==="monthly"&&m.available===true&&(onYearly||onPortal)?<YearlyCardView onOpen={onYearly??onPortal!}/>:null}
    {nativeStore?<><NativeManage membership={m} store={nativeStore}/>{onOpen?<><NativeRestore store={nativeStore}/><NativeStatus store={nativeStore}/></>:null}</>:null}
  </View>;
}
export function MemberCard({ name }: { name?: string | null }) {
  const ui = useMembershipUI();
  if (!ui.value) return null;

  return (
    <View style={{ width: "100%", maxWidth: Platform.OS === "web" ? 420 / zoom() : undefined, alignSelf: "center", gap: 16 }}>
      {ui.value.available === false ? <MemberText>{copy.aiUnavailable}</MemberText> : null}
      <MemberCardView
        membership={ui.value}
        name={name}
        nativeStore={ui.nativeStore}
        yearlyAllowed={!!ui.permits?.("S15", true)}
        onOpen={() => void ui.open()}
        onPortal={() => void ui.portal()}
        onYearly={() => void ui.open("S15")}
      />
      <TrialTimelineEntry />
    </View>
  );
}
