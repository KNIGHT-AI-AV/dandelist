import { View } from "react-native";
import { step } from "../../lib/motion";
import { copy } from "../../lib/membership/words";
import { type,usePalette } from "../../lib/theme";
import { Eyebrow,Hairline } from "../lux";
import { MemberText,Mono,Motion } from "./frame";
import type { Kind } from "../../lib/membership/ui";
export function isoWeek(date=new Date()):number{
  const d=new Date(Date.UTC(date.getUTCFullYear(),date.getUTCMonth(),date.getUTCDate()));
  d.setUTCDate(d.getUTCDate()+4-(d.getUTCDay()||7));
  return Math.ceil(((d.getTime()-Date.UTC(d.getUTCFullYear(),0,1))/86400000+1)/7);
}
export function BenefitRows({highlight=false,focus,weekly=false}:{highlight?:boolean;focus?:Kind;weekly?:boolean}){
  const p=usePalette();
  const rows=[[copy.researchBenefit,copy.researchFigures],[copy.pickBenefit,copy.pickFigures],[copy.conciergeBenefit,copy.conciergeFigures],[copy.retakeBenefit,copy.retakeFigures]];
  const selected=focus?["hunt","pick","concierge","retake"].indexOf(focus):highlight?0:-1;
  return <View>{rows.filter((_row,i)=>!weekly||i===(isoWeek()-1)%rows.length).map(([label,figures],i)=><Motion key={label} delay={i*step.staggerMs}><View testID={weekly?"weekly-benefit":i===selected?"membership-focused-benefit":undefined} style={{paddingVertical:12,paddingHorizontal:i===selected?12:0,backgroundColor:i===selected?p.track:"transparent",gap:8}}>{i===selected?<Eyebrow>{copy.entryReason}</Eyebrow>:null}<View style={{flexDirection:"row",flexWrap:"wrap",justifyContent:"space-between",gap:8}}><MemberText style={type.footnote}>{label}</MemberText><Mono>{figures}</Mono></View></View><Hairline/></Motion>)}</View>;
}
