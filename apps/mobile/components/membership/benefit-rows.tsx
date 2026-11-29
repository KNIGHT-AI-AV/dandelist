import { View } from "react-native";
import { step } from "../../lib/motion";
import { copy } from "../../lib/membership/words";
import { type,usePalette } from "../../lib/theme";
import { Eyebrow,Hairline } from "../lux";
import { MemberText,Mono,Motion } from "./frame";
export function BenefitRows({highlight=false}:{highlight?:boolean}){
  const p=usePalette();
  const rows=[[copy.researchBenefit,copy.researchFigures],[copy.pickBenefit,copy.pickFigures],[copy.conciergeBenefit,copy.conciergeFigures],[copy.retakeBenefit,copy.retakeFigures]];
  return <View>{rows.map(([label,figures],i)=><Motion key={label} delay={i*step.staggerMs}><View style={{paddingVertical:12,paddingHorizontal:highlight&&i===0?12:0,backgroundColor:highlight&&i===0?p.track:"transparent",gap:8}}>{highlight&&i===0?<Eyebrow>{copy.entryReason}</Eyebrow>:null}<View style={{flexDirection:"row",flexWrap:"wrap",justifyContent:"space-between",gap:8}}><MemberText style={type.footnote}>{label}</MemberText><Mono>{figures}</Mono></View></View><Hairline/></Motion>)}</View>;
}
