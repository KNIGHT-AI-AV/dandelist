import { type } from "../../lib/theme";
import { copy } from "../../lib/membership/words";
import { QuietButton } from "../lux";
import { Frame,MemberText } from "./frame";
export function ReturnStatus({state,onRetry,onClose}:{state:"waiting"|"confirmed"|"timeout";onRetry():void;onClose():void}){
  return <Frame onClose={onClose}><MemberText style={type.title1}>{state==="confirmed"?copy.returnConfirmed:state==="timeout"?copy.returnTimeout:copy.returnWaiting}</MemberText><MemberText muted>{copy.returnBody}</MemberText>{state==="timeout"?<QuietButton label={copy.retry} onPress={onRetry}/>:null}</Frame>;
}
