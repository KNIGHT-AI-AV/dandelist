import { useEffect,useMemo,useRef,useState,type ReactNode } from "react";
import { Platform } from "react-native";
import { router,usePathname } from "expo-router";
import { useAccountConsent } from "../account-consent";
import { bindToSignIn,currentSignIn,useAuth } from "../auth";
import { useTasks } from "../activity";
import { useHelpSheet } from "../help-sheet";
import { billingService } from "../billing/service";
import { useNativeMembership } from "../billing/retail";
import { MembershipOverlay } from "../../components/membership/membership-sheet";
import { MembershipSchedule,type Suppression,type SurfaceId } from "./schedule";
import { useMembership,type Membership } from "./state";
import { keepContinuation,takeContinuation,handoffWish,handoffChat,type Continuation } from "./continuation";
import { actionKey,canSell,canSellOnWeb,copy,platformName,words } from "./words";
import { redirectBilling,type Plan } from "./checkout";
import { mostWantedPhoto } from "./photos";
import { useWishes } from "../wishes";

import { MembershipContext,MembershipTaskContext,type UI,type Display,type PendingResearch } from "./ui";
import { automaticSheets,surfaceAllowed } from "./surfaces";
import type { Kind } from "./ui";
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
  const [gateRevision,tick]=useState(0);
  const settleTimers=useRef(new Set<ReturnType<typeof setTimeout>>());
  const [presentation,setPresentation]=useState(0);
  const claimQueue=useRef<Promise<unknown>>(Promise.resolve());
  const refusedAt=useRef(new Map<SurfaceId,number>());
  const automaticSeen=useRef(new Set<SurfaceId>());
  const automaticAttempt=useRef(new Map<SurfaceId,number>());
  const acknowledged=useRef(new Set<SurfaceId>());
  const pending=useRef<PendingResearch|null>(null),welcome=useRef(false);
  const bound=useMemo(()=>bindToSignIn(auth.api,session),[auth.api,session]);
  const billing=useMemo(()=>billingService(bound,owner??"").web,[bound,owner]);
  const latest=useRef({owner,session,route,help,protection,membership,display});
  latest.current={owner,session,route,help,protection,membership,display};
  const context=()=>({signedIn:!!latest.current.owner,consented:!!latest.current.owner,route:latest.current.route,protectedScreen:!!latest.current.help||protectedCount.current>0});
  const permitted=()=>schedule.canPresent(context());
  const current=()=>latest.current.owner&&currentSignIn()===latest.current.session?latest.current.membership.read():{value:null,checkedAt:0,revalidating:false,status:"off" as const};
  const nativeStore=useNativeMembership({owner,session,api:bound,membership,
    salesOpen:!!display&&["S4","S8"].includes(display.surface)&&!display.information&&!display.pending?.information&&!!membership.value&&canSell(membership.value),
    canAct:()=>permitted()&&current().status==="valid",
  });
  const begin=useMemo(()=>(kind:Suppression)=>{const release=schedule.begin(kind);tick(n=>n+1);let active=true;return()=>{if(!active)return;active=false;release();tick(n=>n+1);if(kind==="hunt"||kind==="reveal"){const timer=setTimeout(()=>{settleTimers.current.delete(timer);tick(n=>n+1);},2000);settleTimers.current.add(timer);}};},[schedule]);
  const protect=useMemo(()=>()=>{protectedCount.current++;setProtection(protectedCount.current);let active=true;return()=>{if(active){active=false;protectedCount.current--;setProtection(protectedCount.current);}};},[]);
  useEffect(()=>{
    if(Platform.OS!=="web"||!owner||typeof document==="undefined")return;
    const doc=document;let release:(()=>void)|null=null,live=true;
    const update=()=>{
      if(!live)return;
      const el=doc.activeElement;
      const typing=!!el?.matches('textarea,input:not([type]),input[type="text"],input[type="search"],input[type="email"],input[type="tel"],input[type="url"],input[type="password"],input[type="number"],[contenteditable]:not([contenteditable="false"]),[role="textbox"]')&&!el.matches('[readonly],[disabled]');
      if(typing&&!release)release=begin("typing");
      if(!typing&&release){release();release=null;}
    };
    const afterFocus=()=>queueMicrotask(update);
    doc.addEventListener("focusin",update,true);doc.addEventListener("focusout",afterFocus,true);update();
    return()=>{live=false;doc.removeEventListener("focusin",update,true);doc.removeEventListener("focusout",afterFocus,true);release?.();};
  },[owner,begin]);
  useEffect(()=>{setDisplay(null);setInline(null);setMessage(null);pending.current=null;welcome.current=false;seenLimit.current=false;automaticSeen.current.clear();automaticAttempt.current.clear();},[owner,session]);
  useEffect(()=>{if(owner)void membership.lifecycleRefresh();},[route]);
  useEffect(()=>{acknowledged.current.clear();},[owner,session,route]);
  useEffect(()=>tasks.length?begin("hunt"):undefined,[tasks.length,begin]);
  useEffect(()=>{if(help||protection){setDisplay(null);setInline(null);}},[help,protection]);
  useEffect(()=>()=>{settleTimers.current.forEach(clearTimeout);settleTimers.current.clear();},[schedule]);
  const allowed=(surface:SurfaceId,acknowledged=false,manual=false)=>{
    const m=current();
    return (acknowledged||!m.revalidating)&&permitted()&&surfaceAllowed(m.value,surface,Platform.OS==="web",acknowledged,manual);
  };
  const claimSurface=(surface:SurfaceId)=>{
    const at=session,atRoute=latest.current.route,atOwner=latest.current.owner;
    const run=claimQueue.current.then(async()=>{
      if(currentSignIn()!==at||latest.current.owner!==atOwner||latest.current.route!==atRoute||latest.current.display||current().revalidating)return false;
      if(!await membership.fresh()||!allowed(surface))return false;
      claim.current=true;
      try{
        const ack=await membership.record(surface,"shown");
        if(!ack&&current().status==="valid")refusedAt.current.set(surface,Date.now()+30000);
        const ok=!!ack&&currentSignIn()===at&&latest.current.owner===atOwner&&latest.current.route===atRoute&&allowed(surface,true);
        if(ok)acknowledged.current.add(surface);
        return ok;
      }finally{claim.current=false;}
    });
    claimQueue.current=run.catch(()=>{});return run;
  };
  useEffect(()=>{
    if(Platform.OS!=="web"||display||busy||route.startsWith("/membership")||claim.current)return;
    const surface=automaticSheets.find(id=>!automaticSeen.current.has(id)&&Date.now()-(automaticAttempt.current.get(id)??0)>=30000&&allowed(id));
    if(!surface)return;
    automaticAttempt.current.set(surface,Date.now());
    void (async()=>{
      if(await claimSurface(surface)){
        automaticSeen.current.add(surface);
        acknowledged.current.clear();setPresentation(n=>n+1);setDisplay({surface});
      }
    })();
    // record() clears the read during its request; the claim itself fences route and owner changes.
  });

  const open=async(surface:SurfaceId="S8",action?:PendingResearch,focus?:Kind)=>{
    const at=session,atRoute=route,atOwner=owner;
    if(surface==="S4"&&!permitted())await new Promise(resolve=>setTimeout(resolve,2250));
    if(!await membership.fresh(true)||currentSignIn()!==at||latest.current.owner!==atOwner||latest.current.route!==atRoute)return false;
    const before=current();
    if(claim.current||before.revalidating||!before.value||!permitted())return false;
    if(surface!=="S4"&&surface!=="S8"&&!(allowed(surface,false,true)||acknowledged.current.has(surface)&&allowed(surface,true)))return false;
    claim.current=true;
    try{
      const ack=await membership.record(surface,"opened");
      if(!ack||currentSignIn()!==at||latest.current.route!==atRoute||!current().value||!permitted())return false;
      if(surface!=="S4"&&surface!=="S8"&&!allowed(surface,true,true))return false;
      pending.current=action??null;setMessage(null);
      if(surface==="S4"&&seenLimit.current){setInline(action??null);setDisplay(null);return true;}
      acknowledged.current.clear();setPresentation(n=>n+1);setDisplay({surface,pending:action,focus:focus??action?.kind});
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
    else if(intent?.type==="concierge"){if(owner)handoffChat(owner,intent);router.replace({pathname:"/wishes",params:{page:"chat",membershipResume:"concierge"}});}
    else if(intent)router.replace({pathname:"/wishes/[id]",params:{id:intent.wishId,membershipResume:intent.type}});
    else if(route==="/membership/return")router.replace("/wishes");
  };
  const confirmed=async()=>{
    if(welcome.current||!current().value||current().value?.tier==="free")return;
    welcome.current=true;
    const original=display;
    if(original&&original.surface!=="S17")await membership.record(original.surface,"converted");
    if(current().value?.surfaces.includes("S17")&&permitted()&&await membership.record("S17","shown")&&current().value&&permitted()){acknowledged.current.clear();setPresentation(n=>n+1);setDisplay({surface:"S17"});}
    else resume();
  };
  useEffect(()=>{
    if(!membership.value||membership.value.tier==="free"||(!membership.value.surfaces.includes("S17")&&!pending.current))return;
    if(permitted()&&!purchase.current&&!nativeStore?.busy&&!welcome.current&&!membership.revalidating)void confirmed();
  },[membership.checkedAt,membership.revalidating,busy,nativeStore?.busy,tasks.length,route,protection,help,gateRevision]);
  const dismiss=()=>{
    const shown=display??(inline?{surface:"S4" as const}:null);setDisplay(null);setInline(null);setMessage(null);
    if(shown?.surface==="S17")resume();
    if(nativeStore&&shown?.surface==="S4")pending.current=null;
    if(shown)void membership.record(shown.surface,"dismissed");
    if(route==="/membership")router.replace("/wishes");
  };
  const continueWelcome=()=>{resume();void membership.record("S17","converted");};
  // Acknowledgement first, then continue the blocked action automatically. No duplicate callback survives dismissal.
  useEffect(()=>{if(display?.surface!=="S17")return;const timer=setTimeout(()=>continueWelcome(),2400);return()=>clearTimeout(timer);},[display]);
  const buy=async(plan:Plan,trial=false)=>{
    const m=current().value;
    if(Platform.OS!=="web"||purchase.current||current().revalidating||!m||!canSellOnWeb(m)||!permitted()||display?.pending?.information||display?.information)return;
    purchase.current=true;setBusy(true);setMessage(null);const release=begin("purchase"),at=session;
    let verified=false;
    try{
      const result=await (trial?billing.trial():billing.checkout(plan));
      if(currentSignIn()!==at)return;
      if(result.kind==="redirect"){
        if(owner&&pending.current?.intent)keepContinuation(owner,pending.current.intent);
        redirectBilling(result.url);
      }else if(result.kind==="trial"){
        const fresh=await membership.refresh();verified=fresh?.tier==="trial"||fresh?.tier==="member";
      }else if(result.kind==="already_member"){
        setMessage(null);setDisplay(d=>d?{...d,information:true,billedBy:platformName(result.platform)}:null);await membership.refresh();
      }else if(result.kind==="ai_unavailable"){
        await membership.refresh();setDisplay(d=>d?{...d,information:true}:null);setMessage(copy.aiUnavailable);
      }else {setMessage(result.kind==="billing_busy"?copy.billingBusy:copy.billingUnavailable);await membership.refresh();}
    }finally{release();purchase.current=false;setBusy(false);}
    if(verified)await confirmed();
  };
  const portal=async()=>{
    const m=current().value;
    if(Platform.OS!=="web"||purchase.current||current().revalidating||!m||!permitted()||m.webCheckoutAvailable===false||m.billing?.platform!=="web")return;
    purchase.current=true;setBusy(true);const release=begin("purchase"),at=session;
    try{const result=await billing.portal();if(currentSignIn()!==at)return;if(result.kind==="redirect")redirectBilling(result.url);else setMessage(copy.billingUnavailable);}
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
  const taskApi=useMemo(()=>({begin,protect,key:()=>current().value?actionKey():undefined}),[begin,protect]);
  const ui=useMemo<UI>(()=>({value:visible,checkedAt:membership.checkedAt,status:owner?membership.status:"off",revalidating:membership.revalidating,display,inline,busy,message,nativeStore,scope:`${owner}:${session}:${route}:${presentation}`,permits:(id,ack)=>!display&&allowed(id,ack),claim:claimSurface,retryAt:id=>refusedAt.current.get(id)??0,dismissSurface:id=>{void membership.record(id,"dismissed");},refresh:membership.refresh,open,...taskApi,handle,purchase:buy,portal,dismiss,confirmed}),[visible,membership.checkedAt,membership.status,membership.revalidating,display,inline,busy,message,nativeStore,owner,session,route,presentation,gateRevision,protection,help,taskApi]);
  return <MembershipTaskContext.Provider value={taskApi}><MembershipContext.Provider value={ui}>{children}{value&&display?<MembershipOverlay membership={value} display={display} nativeStore={nativeStore} photo={mostWantedPhoto(wishes)} busy={busy} message={message} onClose={dismiss} onPurchase={buy} onPortal={portal} onContinue={continueWelcome}/>:null}</MembershipContext.Provider></MembershipTaskContext.Provider>;
}

