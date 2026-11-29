import { useEffect,useRef } from "react";
import { Animated,Pressable,Text,View,useWindowDimensions } from "react-native";
import { haptic,native,spring,usePress,useReducedMotion } from "../../lib/motion";
import { copy } from "../../lib/membership/words";
import type { Plan } from "../../lib/membership/checkout";
import { radius,type,usePalette } from "../../lib/theme";
import { Odometer } from "../odometer";
export function PlanCards({plan,onSelect}:{plan:Plan;onSelect(plan:Plan):void}){
  return <View accessibilityRole="radiogroup" style={{flexDirection:"row",alignItems:"stretch",gap:12}}>{(["yearly","monthly"] as const).map(id=><PlanCard key={id} id={id} selected={plan===id} onSelect={()=>onSelect(id)}/>)}</View>;
}
function PlanCard({id,selected,onSelect}:{id:Plan;selected:boolean;onSelect():void}){
  const p=usePalette(),reduced=useReducedMotion(),press=usePress(0.97),v=useRef(new Animated.Value(selected?1:0)).current;
  useEffect(()=>{if(reduced){v.setValue(selected?1:0);return;}Animated.spring(v,{toValue:selected?1:0,...spring.snap,useNativeDriver:native}).start();},[selected,reduced,v]);
  const yearly=id==="yearly",spoken=yearly?copy.yearPriceSpoken:copy.monthPriceSpoken;
  const {fontScale}=useWindowDimensions(),price=yearly?copy.yearPrice.split(" / ")[0]!:copy.monthPrice.split(" / ")[0]!;
  return <Pressable accessibilityRole="radio" accessibilityLabel={spoken} accessibilityState={{selected}} onPress={()=>{haptic.select();onSelect();}} onPressIn={press.onPressIn} onPressOut={press.onPressOut} style={{flex:1,minWidth:0}}>
    <Animated.View testID={`plan-${id}`} style={{flex:1,borderRadius:radius.control,borderWidth:1.5,borderColor:selected?p.membershipAction:p.line,padding:12,gap:12,...(reduced?{}:{transform:[{scale:press.scale}]})}}>
      <View style={{flexDirection:"row",alignItems:"center",justifyContent:"space-between",gap:4}}><Text style={[type.label,{color:p.membershipInk}]}>{yearly?copy.yearly:copy.monthly}</Text><Animated.View style={{width:12,height:12,borderRadius:6,borderColor:p.membershipInk,borderWidth:1,backgroundColor:p.membershipInk,opacity:v}}/></View>
      <View testID={`billed-price-${id}`} accessible accessibilityLabel={spoken}>
        {fontScale>1.1?<Text testID="rendered-price" accessibilityLabel={spoken} style={[type.title2,{color:p.membershipInk}]}>{price}</Text>:<Odometer cents={yearly?5999:999} format={()=>price} size={type.title2.fontSize} family="bodoni" rollOnMount="ui" announce={()=>spoken}/>}
        <Text style={[type.footnote,{color:p.membershipMuted}]}>{yearly?copy.yearPrice:copy.monthPrice}</Text>
      </View>
      {yearly?<Text testID="price-breakdown" accessibilityLabel={copy.breakdownSpoken} style={[type.footnote,{color:p.membershipMuted}]}>{copy.breakdown}</Text>:null}
    </Animated.View>
  </Pressable>;
}
