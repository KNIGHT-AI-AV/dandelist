import { BlurView } from "expo-blur";
import { Image } from "expo-image";
import { useWishes } from "../../lib/wishes";
import { useAuth,currentSignIn } from "../../lib/auth";
import { pastPickPhoto } from "../../lib/picks";
import { mostWantedPhoto } from "../../lib/membership/photos";
import { Atmosphere } from "../atmosphere";
import { useEffect,useRef,useState } from "react";
import { Animated,PanResponder,Platform,Pressable,View } from "react-native";
import { useMembershipPage,useSurface } from "../../lib/membership/use-surface";
import { useMembershipUI,type Kind } from "../../lib/membership/ui";
import type { Membership } from "../../lib/membership/state";
import { copy,localDate,words } from "../../lib/membership/words";
import { ease,native,useReducedMotion } from "../../lib/motion";
import { radius,type,usePalette } from "../../lib/theme";
import { zoom } from "../../lib/viewport";
import { Eyebrow,QuietButton,Shade,Grain } from "../lux";
import { MemberText } from "./frame";

export function InlineCard({children,id}:{children:React.ReactNode;id:string}){
  const p=usePalette();return <View testID={id} style={{width:"100%",maxWidth:Platform.OS==="web"?560/zoom():undefined,alignSelf:"center",backgroundColor:p.membershipBg,borderColor:p.hair,borderWidth:1,borderRadius:radius.md,padding:16,gap:12}}>{children}</View>;
}
export function MemberMarkView({kind,onPress}:{kind:Kind;onPress():void}){
  const p=usePalette();if(Platform.OS!=="web")return null;return <Pressable testID={`member-mark-${kind}`} accessibilityRole="button" accessibilityLabel={words(copy.memberFeature,{feature:copy[kind]})} onPress={onPress} style={{minHeight:44,flexDirection:"row",alignItems:"center",gap:8}}><View style={{width:4,height:4,borderRadius:2,backgroundColor:p.membershipAction}}/><Eyebrow color={p.membershipMuted}>{copy.memberMark}</Eyebrow></Pressable>;
}
export function MemberMark({kind}:{kind:Kind}){
  const chat=useMembershipPage("chat"),ui=useMembershipUI(),s=useSurface("S6",{active:(kind!=="concierge"||chat)&&ui.value?.tier==="free"&&ui.value?.allowances[kind].left===0});
  return s.visible?<MemberMarkView kind={kind} onPress={()=>void s.ui.open("S6",undefined,kind)}/>:null;
}
export function LastResearchNoteView(){
  const p=usePalette();
  return Platform.OS==="web"?<View testID="surface-S3" style={{flexDirection:"row",alignItems:"center",gap:8}}><View style={{width:4,height:4,borderRadius:2,backgroundColor:p.membershipAction}}/><MemberText muted style={{flexShrink:1}}>{copy.lastResearch}</MemberText></View>:null;
}
export function LastResearchNote(){
  const ui=useMembershipUI(),s=useSurface("S3",{active:ui.value?.allowances.hunt.left===1});
  return s.visible?<LastResearchNoteView/>:null;
}
export function PlanLineView({onPress}:{onPress():void}){
  return Platform.OS==="web"?<Pressable testID="surface-S9" accessibilityRole="button" onPress={onPress} style={{minHeight:44,justifyContent:"center"}}><MemberText muted style={type.footnote}>{copy.planLine}</MemberText></Pressable>:null;
}
export function PlanLine(){
  const s=useSurface("S9",{active:useMembershipPage("details")});return s.visible?<PlanLineView onPress={()=>void s.ui.open("S9",undefined,"hunt")}/>:null;
}
export function AfterSuccessCardView({onOpen,onDismiss}:{onOpen():void;onDismiss():void}){
  const reduced=useReducedMotion(),v=useRef(new Animated.Value(0)).current;
  useEffect(()=>{const a=Animated.timing(v,{toValue:1,duration:reduced?180:400,easing:ease.out,useNativeDriver:native});a.start();return()=>a.stop();},[v,reduced]);
  const swipe=useMemoSwipe(onDismiss);
  if(Platform.OS!=="web")return null;
  return <Animated.View testID="after-success-motion" {...swipe} style={{opacity:v,...(reduced?{}:{transform:[{translateY:v.interpolate({inputRange:[0,1],outputRange:[16,0]})}]})}}><InlineCard id="surface-S5"><MemberText>{copy.successBody}</MemberText><QuietButton label={copy.seeMembership} onPress={onOpen}/><QuietButton label={copy.notNow} onPress={onDismiss}/></InlineCard></Animated.View>;
}
function useMemoSwipe(dismiss:()=>void){
  const latest=useRef(dismiss);latest.current=dismiss;
  return useRef(PanResponder.create({onMoveShouldSetPanResponder:(_e,g)=>Math.abs(g.dx)>24&&Math.abs(g.dx)>Math.abs(g.dy)*2,onPanResponderRelease:(_e,g)=>{if(Math.abs(g.dx)>60)latest.current();}})).current.panHandlers;
}
/** The price must have landed; G3's two-second settle can delay this further than the minimum 1.2s. */
export function AfterSuccessCard({resultKey,landedAt}:{resultKey:string;landedAt?:number}){
  const [mountedAt]=useState(Date.now),s=useSurface("S5",{identity:resultKey,notBefore:(landedAt??mountedAt)+1200});
  return s.visible?<AfterSuccessCardView onOpen={()=>void s.ui.open("S5",undefined,"hunt")} onDismiss={s.dismiss}/>:null;
}
export function PickTeaserView({membership,onOpen,onDismiss,photo}:{membership:Membership;onOpen():void;onDismiss():void;photo?:string}){
  const p=usePalette(),[failedPhoto,setFailedPhoto]=useState<string>();
  if(Platform.OS!=="web")return null;
  return <InlineCard id="surface-S10"><View testID="pick-placeholder" accessible={false} importantForAccessibility="no-hide-descendants" style={{height:112,borderRadius:radius.sm,overflow:"hidden"}}>{photo&&photo!==failedPhoto?<Image source={{uri:photo}} accessibilityLabel="" contentFit="cover" style={{position:"absolute",inset:0}} onError={()=>setFailedPhoto(photo)}/>:<Atmosphere/>}<BlurView intensity={95} tint={p.scheme} style={{position:"absolute",inset:0}}/><Shade/><Grain/></View><MemberMarkView kind="pick" onPress={onOpen}/><MemberText>{words(copy.pickTeaser,{date:localDate(membership.allowances.pick.resetAt)})}</MemberText><QuietButton label={copy.notNow} onPress={onDismiss}/></InlineCard>;
}
export function PickTeaser({day}:{day:string}){
  const ui=useMembershipUI(),active=useMembershipPage("list")&&ui.value?.allowances.pick.left===0;
  const {wishes}=useWishes(),auth=useAuth();
  const past=pastPickPhoto(auth.user?{account:auth.user.id,at:currentSignIn()}:null,day);
  const photo=past??mostWantedPhoto(wishes);
  const s=useSurface("S10",{identity:day,active}),mark=useSurface("S6",{identity:`pick:${day}`,active});
  return ui.value?(s.visible?<PickTeaserView photo={photo} membership={ui.value} onOpen={()=>void ui.open("S10",undefined,"pick")} onDismiss={s.dismiss}/>:mark.visible?<MemberMarkView kind="pick" onPress={()=>void ui.open("S6",undefined,"pick")}/>:null):null;
}
export function YearlyCardView({onOpen}:{onOpen():void}){
  if(Platform.OS!=="web")return null;
  return <InlineCard id="surface-S15"><Eyebrow>{copy.yearlyTitle}</Eyebrow><MemberText accessibilityLabel={copy.yearPriceSpoken} style={type.title2}>{copy.yearPrice}</MemberText><MemberText muted style={type.footnote}>{copy.breakdown}</MemberText><QuietButton label={copy.switchYearly} onPress={onOpen}/></InlineCard>;
}
export function YearlyInvitation(){
  const s=useSurface("S15",{active:useMembershipPage("list")});return s.visible?<YearlyCardView onOpen={()=>void s.ui.open("S15")}/>:null;
}
export function BillingBannerView({web,onManage}:{web:boolean;onManage?():void}){
  return <InlineCard id="surface-S16"><MemberText>{web&&Platform.OS==="web"?copy.billingProblemWeb:copy.billingProblemNative}</MemberText>{web&&onManage&&Platform.OS==="web"?<QuietButton label={copy.manage} onPress={onManage}/>:null}</InlineCard>;
}
export function BillingBanner(){
  const s=useSurface("S16",{active:useMembershipPage("list")});return s.visible?<BillingBannerView web={Platform.OS==="web"&&s.ui.value?.billing?.platform==="web"} onManage={s.ui.value?.webCheckoutAvailable===false?undefined:()=>void s.ui.portal()}/>:null;
}
