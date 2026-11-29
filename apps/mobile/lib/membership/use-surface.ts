import { useEffect,useRef,useState } from "react";
import { useMembershipUI } from "./ui";
import type { SurfaceId } from "./schedule";
import { usePathname } from "expo-router";
import { usePageShown } from "../../components/home/pager";
import type { PageId } from "../pager";

/** Ring pages stay mounted offscreen and beneath detail modals; neither is a visible placement. */
// Both hooks run on every render: a short-circuit here skipped usePathname whenever the page was hidden, which broke
// React's hook order and blanked the app on the list-to-Settings switch (42c7fea web regression, 2026-11-29).
export function useMembershipPage(page:PageId){const shown=usePageShown(page),pathname=usePathname();return shown===true&&pathname==="/wishes";}

/** Keep only an acknowledged display, never an entitlement or a cached eligibility decision. */
export function useSurface(surface:SurfaceId,{active=true,identity="",notBefore=0}:{active?:boolean;identity?:string;notBefore?:number}={}){
  const ui=useMembershipUI(),key=`${ui.scope}:${surface}:${identity}`;
  const [,wake]=useState(0);
  const [lease,setLease]=useState<string|null>(null),[hidden,setHidden]=useState<string|null>(null);
  const latest=useRef(key),attempt=useRef({key:"",at:0}),pending=useRef(false),mounted=useRef(true);
  latest.current=key;
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  useEffect(()=>{
    if(!active||hidden===key||lease===key||pending.current)return;
    const retryAt=attempt.current.key===key?attempt.current.at:0;
    const delay=Math.max(notBefore,retryAt)-Date.now();
    if(delay>0){const timer=setTimeout(()=>wake(n=>n+1),delay);return()=>clearTimeout(timer);}
    if(ui.revalidating||!ui.value||!ui.permits?.(surface))return;
    pending.current=true;attempt.current={key,at:0};
    void ui.claim?.(surface).then(ok=>{if(mounted.current&&latest.current===key){if(ok)setLease(key);else attempt.current={key,at:ui.retryAt?.(surface)??Date.now()+30000};}}).finally(()=>{pending.current=false;if(mounted.current)wake(n=>n+1);});
  });
  return {visible:active&&hidden!==key&&lease===key&&!!ui.permits?.(surface,true),ui,dismiss(){setHidden(key);ui.dismissSurface?.(surface);}};
}
