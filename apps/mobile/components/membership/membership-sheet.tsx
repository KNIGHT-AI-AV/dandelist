import { useEffect,useRef } from "react";
import { BlurView } from "expo-blur";
import { router } from "expo-router";
import { Modal,Platform,ScrollView,StyleSheet,Text,View } from "react-native";
import type { Display } from "../../lib/membership/ui";
import type { Membership } from "../../lib/membership/state";
import type { Plan } from "../../lib/membership/checkout";
import { pressGuard } from "../../lib/feedback";
import type { NativeMembership } from "../../lib/billing/retail";
import { canSell,canSellOnWeb,copy,words } from "../../lib/membership/words";
import { fonts,type,usePalette } from "../../lib/theme";
import { MembershipStoreOptions } from "../native-first";
import { Backdrop,Eyebrow,Grain,Hairline,PrimaryButton,QuietButton,Shade } from "../lux";
import { BenefitRows } from "./benefit-rows";
import { Frame,MemberText,SalesExit,SheetFocus } from "./frame";
import { LimitFacts } from "./limit-sheet";
import { MemberCardView } from "./member-card";
import { MemberWelcome } from "./member-welcome";
import { MonthlyPlanCard } from "./plan-cards";
import { MembershipHero } from "./hero";
import { TrialTimelineView } from "./trial-timeline";
import { NativeOffer, NativeRestore, NativeStatus } from "./native-offer";
export interface SheetProps {membership:Membership;display:Display;nativeStore?:NativeMembership;busy?:boolean;message?:string|null;photo?:string;celebrate?:boolean;onClose():void;onPurchase(plan:Plan,trial?:boolean):void;onPortal():void;onContinue():void}
export function MembershipSheet({membership:m,display,nativeStore,busy=false,message,photo,celebrate=false,onClose,onPurchase,onPortal,onContinue}:SheetProps){
  const p=usePalette(),web=Platform.OS==="web";
  // One checkout at a time across both purchase buttons (button patterns, 2026-12-09): a second tap before the first has
  // finished starts nothing, so a quick double tap can never open two checkouts or two charges.
  const guard=useRef(pressGuard(1500)).current;
  useEffect(()=>guard.busy(busy),[busy,guard]);
  const buy=(chosen:Plan,trial:boolean)=>{if(!busy&&guard.tryPress())onPurchase(chosen,trial);};
  if(display.surface==="S15")return null;
  if(!web&&!["S4","S8","S11","S17"].includes(display.surface))return null;
  if(m.tier!=="free"&&!["S4","S8","S11","S16","S17"].includes(display.surface))return null;
  if(display.surface==="S17")return <MemberWelcome membership={m} celebrate={celebrate} onContinue={onContinue} onClose={onClose}/>;
  const sales=web&&canSellOnWeb(m)&&!display.pending?.information&&!display.information;
  const webPlanInfo=web&&m.tier==="free"&&display.surface==="S8"&&!display.billedBy&&m.webCheckoutAvailable===false;
  const nativeEntry=!web&&nativeStore&&["S4","S8"].includes(display.surface)?nativeStore:undefined;
  const nativeSales=nativeEntry&&canSell(m)&&!display.pending?.information&&!display.information;
  if(display.surface==="S11")return <Frame onClose={onClose}><TrialTimelineView membership={m}/></Frame>;
  const invitation=display.surface==="S1"?copy.firstTitle:display.surface==="S7"?copy.weeklyTitle:display.surface==="S12"?copy.endedTitle:display.surface==="S13"?copy.winbackTitle:copy.title;
  const subtitle=display.surface==="S12"?copy.endedBody:display.surface==="S13"?copy.winbackBody:copy.subtitle;
  return <Frame compact={display.surface==="S4"} footer={display.surface==="S4"||sales||nativeSales?"none":"close"} onClose={onClose} headerAction={nativeEntry?<NativeRestore store={nativeEntry}/>:null}>
    {display.surface==="S4"?<><MemberText style={type.title1}>{copy.limitTitle}</MemberText>{display.pending?<LimitFacts membership={m} pending={{...display.pending,free:()=>{onClose();display.pending!.free();}}}/>:null}</>:sales||nativeSales?<>
      <Eyebrow style={{fontFamily:fonts.sansDisplay}}>{copy.membership}</Eyebrow><MemberText style={type.title1}>{invitation}</MemberText>
    </>:null}
    {sales?<><MonthlyPlanCard/>
      {m.trialEligible?<MemberText style={type.footnote}>{copy.trialTerms.replace("{price}",copy.monthPrice)}</MemberText>:null}
      <MemberText muted style={type.footnote}>{copy.renewal}</MemberText>
      <PrimaryButton commit accent wrap label={m.trialEligible?copy.trialStart:copy.checkoutMonth} busyLabel={copy.busy} busy={busy} onPress={()=>buy("monthly",m.trialEligible)}/>
      {display.surface!=="S4"?<SalesExit onClose={onClose}/>:null}
      {m.trialEligible?<QuietButton label={copy.checkoutMonth} onPress={()=>buy("monthly",false)}/>:null}
      <View style={{flexDirection:"row",gap:24,justifyContent:"center"}}><QuietButton label={copy.terms} onPress={()=>router.push("/terms")}/><QuietButton label={copy.privacy} onPress={()=>router.push("/privacy")}/></View>
      <MemberText muted style={type.footnote}>{copy.fairUse}</MemberText>
      {display.surface!=="S4"?<><Hairline/><MemberText muted>{subtitle}</MemberText><BenefitRows focus={display.focus} weekly={display.surface==="S7"}/><MembershipHero photo={photo}/></>:null}
    </>:nativeSales?<><NativeOffer membership={m} store={nativeEntry} compact={display.surface==="S4"} onClose={onClose}/>{display.surface!=="S4"?<BenefitRows/>:null}</>:<>
      {webPlanInfo?<><MemberText style={type.title1}>{copy.membership}</MemberText><MemberText style={type.title2}>{copy.webPlanPrice}</MemberText>
        <MemberText muted>{copy.webPlanSummary}</MemberText><MemberText>{copy.webPlanUnavailable}</MemberText><MembershipStoreOptions/><Hairline/></>:null}
      {display.billedBy?<MemberText>{words(copy.billedBy,{platform:display.billedBy})}</MemberText>:<MemberCardView membership={m} onPortal={onPortal} nativeStore={nativeEntry} simpleIdentity={webPlanInfo}/>}{m.available===false?<MemberText>{copy.aiUnavailable}</MemberText>:null}{nativeEntry?<NativeStatus store={nativeEntry}/>:null}</>}
    {message?<Text accessibilityLiveRegion="polite" style={[type.callout,{color:p.membershipInk}]}>{message}</Text>:null}
  </Frame>;
}
export function MembershipOverlay(props:SheetProps){
  const p=usePalette();
  return <Modal transparent visible animationType="none" onRequestClose={props.onClose}><View style={{flex:1,backgroundColor:p.glass}}><BlurView intensity={35} tint={p.scheme} style={StyleSheet.absoluteFill}/><ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{flexGrow:1,justifyContent:"center",padding:16}}><SheetFocus.Provider value={true}><MembershipSheet {...props} celebrate/></SheetFocus.Provider></ScrollView></View></Modal>;
}
