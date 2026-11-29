import { Platform,Pressable,Text,View } from "react-native";
import { useMembershipUI,type Kind } from "../../lib/membership/ui";
import type { Membership } from "../../lib/membership/state";
import { copy,localDate,words } from "../../lib/membership/words";
import { fonts,type,usePalette } from "../../lib/theme";
export function AllowanceMeterView({membership,kind="hunt",onPress}:{membership:Membership;kind?:Kind;onPress?():void}){
  const p=usePalette(),a=membership.allowances[kind];
  if(a.cap===0)return null;
  const noun=a.cap===1?copy[`${kind}Singular`]:copy[`${kind}Allowance`];
  const label=a.left===null?words(copy.staffMeter,{kind:noun}):words(kind==="pick"?copy.pickMeter:copy.meter,{left:a.left,cap:a.cap??0,kind:noun});
  const content=<View style={{gap:4}}><Text style={[type.footnote,{fontFamily:fonts.figure,color:p.membershipInk}]}>{label}</Text><View style={{height:2,backgroundColor:p.track}}><View style={{height:2,width:`${a.cap?Math.min(100,(a.left??0)/a.cap*100):0}%`,backgroundColor:p.membershipInk}}/></View><Text style={[type.footnote,{color:p.membershipMuted}]}>{words(copy.reset,{date:localDate(a.resetAt)})}</Text></View>;
  return onPress&&Platform.OS==="web"&&membership.tier==="free"?<Pressable testID="membership-meter" accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={{minHeight:44,justifyContent:"center"}}>{content}</Pressable>:<View testID="membership-meter">{content}</View>;
}
export function AllowanceMeter({kind="hunt"}:{kind?:Kind}){const ui=useMembershipUI();return ui.value?<AllowanceMeterView membership={ui.value} kind={kind} onPress={()=>void ui.open()}/>:null;}
