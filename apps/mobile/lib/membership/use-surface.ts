import { useEffect,useRef,useState } from "react";
import { useMembershipUI } from "./ui";
import type { SurfaceId } from "./schedule";
import { usePathname } from "expo-router";
import { usePageShown } from "../../components/home/pager";
import type { PageId } from "../pager";

/** Ring pages stay mounted offscreen and beneath detail modals; neither is a visible placement. */
export function useMembershipPage(page:PageId){return usePageShown(page)===true&&usePathname()==="/wishes";}

/** Keep only an acknowledged display, never an entitlement or a cached eligibility decision. */
export function useSurface(surface:SurfaceId,{active=true,identity="",notBefore=0}:{active?:boolean;identity?:string;notBefore?:number}={}){
  const ui=useMembershipUI(),key=`${ui.scope}:${surface}:${identity}`;
  const [lease,setLease]=useState<string|null>(null),[hidden,setHidden]=useState<string|null>(null);
  const latest=useRef(key),attempt=useRef({key:"",at:0}),pending=useRef(false),mounted=useRef(true);
  latest.current=key;
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  useEffect(()=>{
    if(!active||hidden===key||lease===key||pending.current||Date.now()<notBefore||!ui.permits?.(surface))return;
    if(attempt.current.key===key&&Date.now()-attempt.current.at<30000)return;
    pending.current=true;attempt.current={key,at:Date.now()};
    void ui.claim?.(surface).then(ok=>{if(ok&&mounted.current&&latest.current===key)setLease(key);}).finally(()=>{pending.current=false;});
  });
  return {visible:active&&hidden!==key&&lease===key&&!!ui.permits?.(surface,true),ui,dismiss(){setHidden(key);ui.dismissSurface?.(surface);}};
}
