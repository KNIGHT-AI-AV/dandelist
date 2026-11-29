import { useEffect,useRef } from "react";
import { useMembershipUI } from "../lib/membership/ui";
/** The same acknowledged sheet can be reached directly. A flag-off read leaves this route empty. */
export default function MembershipPage(){
  const ui=useMembershipUI();
  const asked=useRef(false);
  useEffect(()=>{if(ui.value&&!asked.current){asked.current=true;void ui.open();}},[ui.value]);
  return null;
}
