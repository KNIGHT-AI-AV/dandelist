import { createContext,useContext,useEffect,useRef,type ReactNode } from "react";
import { Animated,Platform,Pressable,ScrollView,Text,View,useWindowDimensions,type ViewStyle } from "react-native";
import { ease,native,spring,useReducedMotion } from "../../lib/motion";
import { fonts,layout,radius,type,usePalette } from "../../lib/theme";
import { copy } from "../../lib/membership/words";
import { zoom } from "../../lib/viewport";
import { Icon,QuietButton } from "../lux";
export const SheetFocus=createContext(false);

export function Motion({children,welcome=false,delay=0}:{children:ReactNode;welcome?:boolean;delay?:number}){
  const reduced=useReducedMotion(),v=useRef(new Animated.Value(0)).current;
  useEffect(()=>{const animation=welcome&&!reduced?Animated.spring(v,{toValue:1,...spring.settle,delay,useNativeDriver:native}):Animated.timing(v,{toValue:1,duration:reduced?180:400,delay:reduced?0:delay,easing:ease.sheet,useNativeDriver:native});animation.start();return()=>animation.stop();},[v,reduced,welcome,delay]);
  return <Animated.View testID="membership-motion" style={{opacity:v,...(reduced?{}:{transform:[{translateY:v.interpolate({inputRange:[0,1],outputRange:[32,0]})}]})}}>{children}</Animated.View>;
}
export function Frame({children,onClose,welcome=false,compact=false,footer="close",headerAction}:{children:ReactNode;onClose():void;welcome?:boolean;compact?:boolean;footer?:"sales"|"close"|"none";headerAction?:ReactNode}){
  const p=usePalette(),close=useRef<View>(null),focus=useContext(SheetFocus);
  const {height}=useWindowDimensions();
  useEffect(()=>{if(focus&&Platform.OS==="web")close.current?.focus();},[focus]);
  const body=<Motion welcome={welcome}><View style={{paddingHorizontal:24,paddingBottom:24,gap:16}}>{children}{footer==="sales"?<SalesExit onClose={onClose}/>:footer==="close"?<QuietButton label={copy.dismiss} onPress={onClose}/>:null}</View></Motion>;
  const closeButton=<Pressable ref={close} testID="membership-close" accessibilityRole="button" accessibilityLabel={copy.close} onPress={onClose} style={{minHeight:layout.control.icon,minWidth:layout.control.icon,alignSelf:"flex-start",alignItems:"center",justifyContent:"center",marginLeft:12,marginTop:12}}><Icon name="close" color={p.membershipInk}/></Pressable>;
  return <View testID="membership-frame" style={{width:"100%",maxWidth:Platform.OS==="web"?560/zoom():layout.column,maxHeight:focus?(compact?height*0.65:height-32):undefined,backgroundColor:p.membershipBg,borderRadius:radius.sheet,borderWidth:1,borderColor:p.hair,overflow:"hidden",alignSelf:"center"}}>
    {/* First in source, focus and screen-reader order. Never waits for the entrance animation. */}
    {headerAction?<View style={{flexDirection:"row",alignItems:"center",justifyContent:"space-between",paddingRight:24}}>{closeButton}{headerAction}</View>:closeButton}
    {focus?<ScrollView keyboardShouldPersistTaps="handled" style={{flexShrink:1}}>{body}</ScrollView>:body}
  </View>;
}
export function SalesExit({onClose}:{onClose():void}){
  return <>
    <QuietButton label={copy.notNow} onPress={onClose}/>
    <MemberText muted style={type.footnote}>{copy.freePath}</MemberText>
  </>;
}
export function MemberText({children,muted=false,style,accessibilityLabel}:{children:ReactNode;muted?:boolean;style?:ViewStyle|object;accessibilityLabel?:string}){
  const p=usePalette();return <Text accessibilityLabel={accessibilityLabel} style={[type.callout,{color:muted?p.membershipMuted:p.membershipInk},style]}>{children}</Text>;
}
export function Mono({children}:{children:ReactNode}){return <MemberText style={{...type.figure15,fontFamily:fonts.figure}}>{children}</MemberText>;}
