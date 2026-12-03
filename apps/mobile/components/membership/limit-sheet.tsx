import { Platform,View } from "react-native";
import { useMembershipUI,type PendingResearch } from "../../lib/membership/ui";
import type { Membership } from "../../lib/membership/state";
import { allowanceResetDate,copy,words } from "../../lib/membership/words";
import { radius,type,usePalette } from "../../lib/theme";
import { Eyebrow,QuietButton } from "../lux";
import { MemberText } from "./frame";
export function LimitFacts({membership,pending}:{membership:Membership;pending:PendingResearch}){
  const p=usePalette(),date=pending.resetAt??membership.allowances[pending.kind].resetAt;
  return <View style={{gap:12}}><View style={{padding:16,borderWidth:1,borderColor:p.line,borderRadius:radius.sm,gap:8}}><Eyebrow>{copy.kept}</Eyebrow><MemberText style={type.title3}>{pending.title}</MemberText></View><MemberText>{words(copy[`${pending.kind}LimitFact`],{date:allowanceResetDate(date)})}</MemberText><QuietButton label={pending.kind==="concierge"?copy.keepChat:copy.saveFree} onPress={pending.free}/></View>;
}
export function CompactLimitView({membership,pending,onOpen}:{membership:Membership;pending:PendingResearch;onOpen?():void}){
  if(pending.kind==="concierge"&&Platform.OS!=="web")return null;
  return <View testID="compact-limit" style={{gap:8}}><LimitFacts membership={membership} pending={pending}/>{pending.kind==="concierge"?<MemberText muted>{copy.conciergeKept}</MemberText>:null}{Platform.OS==="web"&&membership.tier==="free"&&membership.available===true&&!pending.information&&onOpen?<QuietButton label={copy.seeMembership} onPress={onOpen}/>:null}</View>;
}
export function LimitNotice({kind="hunt"}:{kind?:PendingResearch["kind"]}){const ui=useMembershipUI(),pending=ui.inline;return ui.value&&pending?.kind===kind&&(kind!=="concierge"||Platform.OS==="web"&&ui.permits?.("S4",true))?<CompactLimitView membership={ui.value} pending={{...pending,free:()=>{ui.dismiss();pending.free();}}} onOpen={()=>void ui.open("S8",pending,kind)}/>:null;}
