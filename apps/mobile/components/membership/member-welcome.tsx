import { useEffect,useRef } from "react";
import { Animated,Platform,StyleSheet,View,useWindowDimensions } from "react-native";
import type { Membership } from "../../lib/membership/state";
import { copy } from "../../lib/membership/words";
import { ease,haptic,native,useReducedMotion } from "../../lib/motion";
import { play } from "../../lib/sound";
import { radius,type,usePalette } from "../../lib/theme";
import { zoom } from "../../lib/viewport";
import { PrimaryButton } from "../lux";
import { Frame,MemberText } from "./frame";
import { MemberCardView } from "./member-card";
import { TrialTimelineView } from "./trial-timeline";
export function MemberWelcome({membership,onContinue,onClose=onContinue,celebrate=false}:{membership:Membership;onContinue():void;onClose?():void;celebrate?:boolean}){
  const p=usePalette(),reduced=useReducedMotion(),trace=useRef(new Animated.Value(0)).current;
  useWindowDimensions(); // Recompute the trace cap when a web resize changes the page zoom.
  const scale=Platform.OS==="web"?zoom():1;
  useEffect(()=>{if(celebrate){haptic.success();play("done");}const animation=Animated.timing(trace,{toValue:1,duration:reduced?180:800,easing:ease.expo,useNativeDriver:native});animation.start();return()=>animation.stop();},[celebrate,reduced,trace]);
  return <Frame welcome footer="none" onClose={onClose}><MemberText style={type.title1}>{membership.tier==="trial"?copy.welcomeTrialTitle:copy.welcomeTitle}</MemberText><MemberText muted>{copy.welcomeBody}</MemberText><View style={{width:"100%",maxWidth:420/scale,alignSelf:"center"}}><MemberCardView compact membership={membership}/><Animated.View testID="member-welcome-trace" pointerEvents="none" style={[StyleSheet.absoluteFill,{borderWidth:1,borderColor:p.shine,borderRadius:radius.lg,opacity:trace,...(reduced?{}:{transform:[{scaleX:trace}],transformOrigin:"left"})}]}/></View>{membership.tier==="trial"?<TrialTimelineView membership={membership}/>:null}<PrimaryButton commit accent wrap label={copy.continue} onPress={onContinue}/></Frame>;
}
