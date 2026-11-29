import { View } from "react-native";
import { useMembershipUI,type PendingResearch } from "../../lib/membership/ui";
import type { Membership } from "../../lib/membership/state";
import { copy,localDate,words } from "../../lib/membership/words";
import { radius,type,usePalette } from "../../lib/theme";
import { Eyebrow,QuietButton } from "../lux";
import { MemberText } from "./frame";
export function LimitFacts({membership,pending}:{membership:Membership;pending:PendingResearch}){
  const p=usePalette(),date=pending.resetAt??membership.allowances[pending.kind].resetAt;
  return <View style={{gap:12}}><View style={{padding:16,borderWidth:1,borderColor:p.line,borderRadius:radius.sm,gap:8}}><Eyebrow>{copy.kept}</Eyebrow><MemberText style={type.title3}>{pending.title}</MemberText></View><MemberText>{words(copy.limitFact,{kind:copy[pending.kind],date:localDate(date)})}</MemberText><QuietButton label={copy.saveFree} onPress={pending.free}/></View>;
}
export function LimitNotice({kind="hunt"}:{kind?:PendingResearch["kind"]}){const ui=useMembershipUI();return ui.value&&ui.inline?.kind===kind?<LimitFacts membership={ui.value} pending={ui.inline}/>:null;}
