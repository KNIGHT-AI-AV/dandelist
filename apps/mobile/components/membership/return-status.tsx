import { type } from "../../lib/theme";
import { copy } from "../../lib/membership/words";
import { PrimaryButton,QuietButton } from "../lux";
import { Frame,MemberText } from "./frame";
export function ReturnStatus({state,onRetry,onClose}:{state:"waiting"|"confirmed"|"timeout";onRetry():void;onClose():void}){
  return <Frame footer="none" onClose={onClose}><MemberText style={type.title1}>{state==="confirmed"?copy.returnConfirmed:state==="timeout"?copy.returnTimeout:copy.returnWaiting}</MemberText><MemberText muted>{state==="confirmed"?copy.returnConfirmedBody:state==="timeout"?copy.returnTimeoutBody:copy.returnBody}</MemberText>{state==="confirmed"?<PrimaryButton commit accent wrap label={copy.continue} onPress={onClose}/>:<>{state==="timeout"?<QuietButton label={copy.retry} onPress={onRetry}/>:null}<QuietButton label={copy.dismiss} onPress={onClose}/></>}</Frame>;
}
