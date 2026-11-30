import { useState } from "react";
import { BlurView } from "expo-blur";
import { router } from "expo-router";
import { Modal,Platform,ScrollView,StyleSheet,Text,View } from "react-native";
import type { Display } from "../../lib/membership/ui";
import type { Membership } from "../../lib/membership/state";
import type { Plan } from "../../lib/membership/checkout";
import type { NativeMembership } from "../../lib/billing/retail";
import { canSell,copy,words } from "../../lib/membership/words";
import { fonts,type,usePalette } from "../../lib/theme";
import { Atmosphere } from "../atmosphere";
import { Backdrop,Eyebrow,Grain,Hairline,PrimaryButton,QuietButton,Shade } from "../lux";
import { BenefitRows } from "./benefit-rows";
import { Frame,MemberText,SalesExit,SheetFocus } from "./frame";
import { LimitFacts } from "./limit-sheet";
import { MemberCardView } from "./member-card";
import { MemberWelcome } from "./member-welcome";
import { PlanCards } from "./plan-cards";
import { MembershipHero } from "./hero";
import { TrialTimelineView } from "./trial-timeline";
import { YearlyCardView } from "./inline-surfaces";
import { NativeOffer, NativeRestore, NativeStatus } from "./native-offer";
export interface SheetProps {membership:Membership;display:Display;nativeStore?:NativeMembership;busy?:boolean;message?:string|null;photo?:string;celebrate?:boolean;onClose():void;onPurchase(plan:Plan,trial?:boolean):void;onPortal():void;onContinue():void}
export function MembershipSheet({membership:m,display,nativeStore,busy=false,message,photo,celebrate=false,onClose,onPurchase,onPortal,onContinue}:SheetProps){
  const p=usePalette(),[plan,setPlan]=useState<Plan>("yearly"),web=Platform.OS==="web";
  if(!web&&!["S4","S8","S11","S17"].includes(display.surface))return null;
  if(m.tier!=="free"&&!["S4","S8","S11","S15","S16","S17"].includes(display.surface))return null;
  if(display.surface==="S17")return <MemberWelcome membership={m} celebrate={celebrate} onContinue={onContinue} onClose={onClose}/>;
  const sales=web&&canSell(m)&&!display.pending?.information&&!display.information;
  const nativeEntry=!web&&nativeStore&&["S4","S8"].includes(display.surface)?nativeStore:undefined;
  const nativeSales=nativeEntry&&canSell(m)&&!display.pending?.information&&!display.information;
  if(display.surface==="S11")return <Frame onClose={onClose}><TrialTimelineView membership={m}/></Frame>;
  if(display.surface==="S15"&&web&&m.tier==="member"&&m.state==="active"&&m.billing?.plan==="monthly"&&m.billing.platform==="web"&&m.available===true)return <Frame footer="sales" onClose={onClose}><YearlyCardView onOpen={onPortal}/><MemberText muted style={type.footnote}>{copy.renewal}</MemberText></Frame>;
  const invitation=display.surface==="S1"?copy.firstTitle:display.surface==="S7"?copy.weeklyTitle:display.surface==="S12"?copy.endedTitle:display.surface==="S13"?copy.winbackTitle:copy.title;
  const subtitle=display.surface==="S12"?copy.endedBody:display.surface==="S13"?copy.winbackBody:copy.subtitle;
  return <Frame compact={display.surface==="S4"} footer={display.surface==="S4"||sales||nativeSales?"none":"close"} onClose={onClose} headerAction={nativeEntry?<NativeRestore store={nativeEntry}/>:null}>
    {display.surface==="S4"?<><MemberText style={type.title1}>{copy.limitTitle}</MemberText>{display.pending?<LimitFacts membership={m} pending={{...display.pending,free:()=>{onClose();display.pending!.free();}}}/>:null}</>:sales||nativeSales?<>
      <Eyebrow style={{fontFamily:fonts.sansDisplay}}>{copy.membership}</Eyebrow><MemberText style={type.title1}>{invitation}</MemberText>
    </>:null}
    {sales?<><PlanCards plan={plan} onSelect={setPlan}/>
      {m.trialEligible?<MemberText style={type.footnote}>{copy.trialTerms.replace("{price}",plan==="yearly"?copy.yearPrice:copy.monthPrice)}</MemberText>:null}
      <MemberText muted style={type.footnote}>{copy.renewal}</MemberText>
      <PrimaryButton commit accent wrap label={m.trialEligible?copy.trialStart:plan==="yearly"?copy.checkoutYear:copy.checkoutMonth} busyLabel={copy.busy} busy={busy} onPress={()=>onPurchase(plan,m.trialEligible)}/>
      {display.surface!=="S4"?<SalesExit onClose={onClose}/>:null}
      {m.trialEligible?<QuietButton label={plan==="yearly"?copy.checkoutYear:copy.checkoutMonth} onPress={()=>{if(!busy)onPurchase(plan,false);}}/>:null}
      <View style={{flexDirection:"row",gap:24,justifyContent:"center"}}><QuietButton label={copy.terms} onPress={()=>router.push("/terms")}/><QuietButton label={copy.privacy} onPress={()=>router.push("/privacy")}/></View>
      <MemberText muted style={type.footnote}>{copy.fairUse}</MemberText>
      {display.surface!=="S4"?<><Hairline/><MemberText muted>{subtitle}</MemberText><BenefitRows focus={display.focus} weekly={display.surface==="S7"}/><MembershipHero photo={photo}/></>:null}
    </>:nativeSales?<><NativeOffer membership={m} store={nativeEntry} compact={display.surface==="S4"} onClose={onClose}/>{display.surface!=="S4"?<BenefitRows/>:null}</>:<>{display.billedBy?<MemberText>{words(copy.billedBy,{platform:display.billedBy})}</MemberText>:<MemberCardView membership={m} onPortal={onPortal} nativeStore={nativeEntry}/ >}{m.available===false?<MemberText>{copy.aiUnavailable}</MemberText>:null}{nativeEntry?<NativeStatus store={nativeEntry}/>:null}</>}
    {message?<Text accessibilityLiveRegion="polite" style={[type.callout,{color:p.membershipInk}]}>{message}</Text>:null}
  </Frame>;
}
export function MembershipOverlay(props:SheetProps){
  const p=usePalette();
  return <Modal transparent visible animationType="none" onRequestClose={props.onClose}><View style={{flex:1,backgroundColor:p.glass}}><BlurView intensity={35} tint={p.scheme} style={StyleSheet.absoluteFill}/><ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{flexGrow:1,justifyContent:"center",padding:16}}><SheetFocus.Provider value={true}><MembershipSheet {...props} celebrate/></SheetFocus.Provider></ScrollView></View></Modal>;
}
