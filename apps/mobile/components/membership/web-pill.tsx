import { Platform,Pressable,Text,type ViewStyle } from "react-native";
import { useMembershipUI } from "../../lib/membership/ui";
import { copy,words } from "../../lib/membership/words";
import { radius,type,usePalette } from "../../lib/theme";
export function WebPill({style}:{style?:ViewStyle}){const ui=useMembershipUI(),p=usePalette();const end=ui.value?.billing?.trialEndsAt;return Platform.OS==="web"&&ui.value&&ui.value.tier!=="member"?<Pressable accessibilityRole="button" onPress={()=>void ui.open()} style={[{minHeight:44,paddingHorizontal:12,justifyContent:"center",borderRadius:radius.pill,borderWidth:1,borderColor:p.line},style]}><Text style={[type.footnote,{color:p.membershipInk}]}>{ui.value.tier==="trial"&&end?words(copy.trialDays,{days:Math.max(0,Math.ceil((Date.parse(end)-Date.now())/86400000))}):ui.value.tier==="trial"?copy.trial:copy.membership}</Text></Pressable>:null;}
