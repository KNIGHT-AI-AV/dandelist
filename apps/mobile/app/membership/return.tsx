import { useEffect,useRef,useState } from "react";
import { router } from "expo-router";
import { Platform,ScrollView } from "react-native";
import { pollMembership } from "../../lib/membership/checkout";
import { useMembershipUI } from "../../lib/membership/ui";
import { ReturnStatus } from "../../components/membership/return-status";
export default function MembershipReturn(){
  const ui=useMembershipUI(),[state,setState]=useState<"waiting"|"confirmed"|"timeout">("waiting"),[attempt,setAttempt]=useState(0);
  const confirmed=useRef(ui.confirmed);confirmed.current=ui.confirmed;
  useEffect(()=>{
    if(Platform.OS!=="web")return;
    const abort=new AbortController();
    void pollMembership(ui.refresh,abort.signal,s=>{setState(s);if(s==="confirmed")void confirmed.current();});
    return()=>abort.abort();
  },[attempt,ui.refresh]);
  return Platform.OS==="web"&&ui.value&&!ui.display?<ScrollView contentContainerStyle={{flexGrow:1,justifyContent:"center",padding:16}}><ReturnStatus state={state} onRetry={()=>setAttempt(n=>n+1)} onClose={()=>router.replace("/wishes")}/></ScrollView>:null;
}
