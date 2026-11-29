import { useEffect,useMemo,useRef,useState,type ReactNode } from "react";
import { Linking,Platform } from "react-native";
import { router,usePathname } from "expo-router";
import { useAccountConsent } from "../account-consent";
import { bindToSignIn,currentSignIn,useAuth } from "../auth";
import { useTasks } from "../activity";
import { useHelpSheet } from "../help-sheet";
import { billingService } from "../billing/service";
import { MembershipOverlay } from "../../components/membership/membership-sheet";
import { MembershipSchedule,type Suppression,type SurfaceId } from "./schedule";
import { useMembership,type Membership } from "./state";
import { keepContinuation,takeContinuation,handoffWish,type Continuation } from "./continuation";
import { actionKey,canSell,copy,platformName,words } from "./words";
import type { Plan } from "./checkout";
import { useWishes } from "../wishes";

import { MembershipContext,type UI,type Display,type PendingResearch } from "./ui";
/** Mounted once, inside account consent. No launch flag or persisted entitlement can open this gate. */
export function MembershipProvider({children}:{children:ReactNode}){
  const {wishes}=useWishes();
  const auth=useAuth(),consent=useAccountConsent(),route=usePathname(),session=currentSignIn();
  const owner=auth.status==="signedIn"&&consent.state==="accepted"?auth.user?.id??null:null;
  const membership=useMembership({enabled:!!owner,lifetime:true});
  const tasks=useTasks(owner),help=useHelpSheet(owner);
  const schedule=useMemo(()=>new MembershipSchedule(),[owner,session]);
  const protectedCount=useRef(0),claim=useRef(false),purchase=useRef(false),seenLimit=useRef(false);
  const [protection,setProtection]=useState(0);
  const [display,setDisplay]=useState<Display|null>(null),[inline,setInline]=useState<PendingResearch|null>(null);
  const [busy,setBusy]=useState(false),[message,setMessage]=useState<string|null>(null);
  const pending=useRef<PendingResearch|null>(null),welcome=useRef(false);
  const bound=useMemo(()=>bindToSignIn(auth.api,session),[auth.api,session]);
  const billing=useMemo(()=>billingService(bound,owner??"").web,[bound,owner]);
  const latest=useRef({owner,session,route,help,protection,membership});
  latest.current={owner,session,route,help,protection,membership};
  const context=()=>({signedIn:!!latest.current.owner,consented:!!latest.current.owner,route:latest.current.route,protectedScreen:!!latest.current.help||protectedCount.current>0});
  const permitted=()=>schedule.canPresent(context());
  const current=()=>latest.current.owner&&currentSignIn()===latest.current.session?latest.current.membership.read():{value:null,checkedAt:0};
  const begin=useMemo(()=>schedule.begin.bind(schedule),[schedule]);
  const protect=useMemo(()=>()=>{protectedCount.current++;setProtection(protectedCount.current);let active=true;return()=>{if(active){active=false;protectedCount.current--;setProtection(protectedCount.current);}};},[]);
  useEffect(()=>{setDisplay(null);setInline(null);setMessage(null);pending.current=null;welcome.current=false;seenLimit.current=false;},[owner,session]);
  useEffect(()=>{if(owner)void membership.refresh();},[route]);
  useEffect(()=>tasks.length?begin("hunt"):undefined,[tasks.length,begin]);
  useEffect(()=>{if(help||protection){setDisplay(null);setInline(null);}},[help,protection]);

  const open=async(surface:"S4"|"S8"="S8",action?:PendingResearch)=>{
    if(surface==="S4"&&!permitted())await new Promise(resolve=>setTimeout(resolve,2250));
    const before=current();
    if(claim.current||!before.value||!permitted())return false;
    if(Date.now()-before.checkedAt>=30000){await membership.refresh();return false;}
    if(surface==="S4"&&seenLimit.current){setInline(action??null);pending.current=action??null;return true;}
    claim.current=true;const at=session;
    try{
      const ack=await membership.record(surface,"opened");
      if(!ack||currentSignIn()!==at||!current().value||!permitted())return false;
      pending.current=action??null;setMessage(null);setDisplay({surface,pending:action});
      if(surface==="S4")seenLimit.current=true;
      return true;
    }finally{claim.current=false;}
  };
  const resume=()=>{
    welcome.current=false;
    if(!current().value||current().value?.tier==="free"){void membership.refresh();return;}
    const action=pending.current;pending.current=null;setDisplay(null);setInline(null);
    if(action){if(owner)takeContinuation(owner);action.resume();return;}
    const intent=owner?takeContinuation(owner):null;
    if(intent?.type==="wish"){if(intent.request&&owner)handoffWish(owner,intent.request);router.replace({pathname:"/wishes/new",params:{text:intent.text,membershipResume:"1"}});}
    else if(intent)router.replace({pathname:"/wishes/[id]",params:{id:intent.wishId,membershipResume:intent.type}});
    else if(route==="/membership/return")router.replace("/wishes");
  };
  const confirmed=async()=>{
    if(welcome.current||!current().value||current().value?.tier==="free")return;
    welcome.current=true;
    const original=display;
    if(original&&original.surface!=="S17")await membership.record(original.surface,"converted");
    if(current().value?.surfaces.includes("S17")&&permitted()&&await membership.record("S17","shown")&&current().value&&permitted())setDisplay({surface:"S17"});
    else resume();
  };
  useEffect(()=>{
    if(!membership.value||membership.value.tier==="free"||(!membership.value.surfaces.includes("S17")&&!pending.current))return;
    const timer=setInterval(()=>{if(permitted()&&!purchase.current&&!welcome.current)void confirmed();},1000);
    return()=>clearInterval(timer);
  },[membership.checkedAt,busy,tasks.length,route,protection,help]);
  const dismiss=()=>{
    const shown=display;setDisplay(null);setMessage(null);
    if(shown?.surface==="S17")resume();
    if(shown)void membership.record(shown.surface,"dismissed");
    if(route==="/membership")router.replace("/wishes");
  };
  const continueWelcome=()=>{resume();void membership.record("S17","converted");};
  // Acknowledgement first, then continue the blocked action automatically. No duplicate callback survives dismissal.
  useEffect(()=>{if(display?.surface!=="S17")return;const timer=setTimeout(()=>continueWelcome(),2400);return()=>clearTimeout(timer);},[display]);
  const buy=async(plan:Plan,trial=false)=>{
    const m=current().value;
    if(Platform.OS!=="web"||purchase.current||!m||!canSell(m)||!permitted()||display?.pending?.information||display?.information)return;
    purchase.current=true;setBusy(true);setMessage(null);const release=begin("purchase"),at=session;
    let verified=false;
    try{
      const result=await (trial?billing.trial():billing.checkout(plan));
      if(currentSignIn()!==at)return;
      if(result.kind==="redirect"){
        if(owner&&pending.current?.intent)keepContinuation(owner,pending.current.intent);
        await Linking.openURL(result.url);
      }else if(result.kind==="trial"){
        const fresh=await membership.refresh();verified=fresh?.tier==="trial"||fresh?.tier==="member";
      }else if(result.kind==="already_member"){
        setMessage(words(copy.billedBy,{platform:platformName(result.platform)}));setDisplay(d=>d?{...d,information:true}:null);await membership.refresh();
      }else if(result.kind==="ai_unavailable"){
        await membership.refresh();setDisplay(d=>d?{...d,information:true}:null);setMessage(copy.aiUnavailable);
      }else {setMessage(result.kind==="billing_busy"?copy.billingBusy:copy.billingUnavailable);await membership.refresh();}
    }finally{release();purchase.current=false;setBusy(false);}
    if(verified)await confirmed();
  };
  const portal=async()=>{
    if(Platform.OS!=="web"||purchase.current||!current().value||current().value?.billing?.platform!=="web")return;
    purchase.current=true;setBusy(true);const release=begin("purchase"),at=session;
    try{const result=await billing.portal();if(currentSignIn()!==at)return;if(result.kind==="redirect")await Linking.openURL(result.url);else setMessage(copy.billingUnavailable);}
    finally{release();purchase.current=false;setBusy(false);}
  };
  const handle=async(error:unknown,action:PendingResearch)=>{
    const e=error as {status?:number;code?:string;resetAt?:string};
    if(e.status===409&&["duplicate","conflict"].includes(e.code??"")){await membership.refresh();return true;}
    if(!current().value)return false;
    if(e.status===429&&e.code?.startsWith("allowance_")){
      await membership.refresh();return open("S4",{...action,resetAt:e.resetAt,information:e.code==="allowance_pool"});
    }
    return false;
  };
  const value=owner&&schedule.canPresent({...context(),protectedScreen:!!help||protection>0})?membership.value:null;
  // G3 suppresses sheets, but never hides the informational allowance meter during an ordinary task.
  const visible=owner&&!help&&!protection&&!/(?:^|\/)(legal|terms|privacy|export|delete|sign-out|help|report)(?:\/|$)/.test(route)?membership.value:null;
  const ui:UI={value:visible,checkedAt:membership.checkedAt,display,inline,busy,message,refresh:membership.refresh,open,begin,protect,key:()=>current().value?actionKey():undefined,handle,purchase:buy,portal,dismiss,confirmed};
  return <MembershipContext.Provider value={ui}>{children}{value&&display?<MembershipOverlay membership={value} display={display} photo={wishes.find(w=>w.details.agent?.imageUrl)?.details.agent?.imageUrl} busy={busy} message={message} onClose={dismiss} onPurchase={buy} onPortal={portal} onContinue={continueWelcome}/>:null}</MembershipContext.Provider>;
}

