import { useCallback,useEffect,useMemo,useRef,useSyncExternalStore } from "react";
import { AppState,Platform } from "react-native";
import { useFocusEffect } from "expo-router";
import { useAuth,bindToSignIn,currentSignIn } from "../auth";
import { useTasks } from "../activity";
import type { SurfaceId } from "./schedule";

type Api=(path:string,init?:RequestInit)=>Promise<Response>;
type Kind="hunt"|"concierge"|"pick"|"retake";
export interface Membership {
  tier:"free"|"trial"|"member"; state:"none"|"trialing"|"active"|"grace"|"expired"|"revoked";
  source:"team"|"judge"|null; trialEligible:boolean;
  allowances:Record<Kind,{used:number;left:number|null;cap:number|null;resetAt:string}>;
  surfaces:SurfaceId[];
  available?:boolean;
  webCheckoutAvailable?:boolean;
  billing?:{platform:"web"|"ios"|"android"|null;plan:"monthly"|"yearly"|null;expiresAt:string|null;trialEndsAt:string|null;cancelAtPeriodEnd:boolean;recoveryPlatforms?:("ios"|"android")[]};
}
export type MembershipStatus="off"|"unknown"|"pending"|"valid"|"error";
export interface MembershipSnapshot { value:Membership|null; checkedAt:number; status:MembershipStatus; revalidating:boolean }
interface AppOpenSession { opened:boolean; backgroundAt:number|null }
// Process lifetime, shared across hook mounts and navigation. This is neither persisted nor sent as an ID.
const appOpenSession:AppOpenSession={opened:false,backgroundAt:null};
const membershipPath=()=>Platform.OS==="web"?"/me/membership?checkoutState=1":"/me/membership";
async function bounded<T>(work:(signal:AbortSignal)=>Promise<T>):Promise<T>{
  const abort=new AbortController();let timer:ReturnType<typeof setTimeout>;
  const timeout=new Promise<never>((_resolve,reject)=>{timer=setTimeout(()=>{abort.abort();reject(new Error("Membership timeout"));},15000);});
  try{return await Promise.race([work(abort.signal),timeout]);}finally{clearTimeout(timer!);}
}
function parse(value:unknown):Membership|null {
  const v=value as Membership|null;
  if(!v || !["free","trial","member"].includes(v.tier) || !["none","trialing","active","grace","expired","revoked"].includes(v.state) ||
    ![null,"team","judge"].includes(v.source) || typeof v.trialEligible!=="boolean" || !Array.isArray(v.surfaces) || !v.surfaces.every(id=>typeof id==="string"&&/^S([1-9]|1[0-7])$/.test(id)))return null;
  for(const kind of ["hunt","concierge","pick","retake"] as const){
    const a=v.allowances?.[kind];
    if(!a || !Number.isSafeInteger(a.used) || a.used<0 || ![a.left,a.cap].every(n=>n===null||(Number.isSafeInteger(n)&&n>=0)) || typeof a.resetAt!=="string" || !Number.isFinite(Date.parse(a.resetAt)))return null;
  }
  if(v.tier!=="free" && v.surfaces.some(id=>!["S11","S15","S16","S17"].includes(id)))return null;
  if(v.available!==undefined && typeof v.available!=="boolean")return null;
  if(v.billing && (![null,"web","ios","android"].includes(v.billing.platform) || ![null,"monthly","yearly"].includes(v.billing.plan) ||
    ![v.billing.expiresAt,v.billing.trialEndsAt].every(d=>d===null||(typeof d==="string"&&Number.isFinite(Date.parse(d)))) || typeof v.billing.cancelAtPeriodEnd!=="boolean"))return null;
  const recovery=v.billing?.recoveryPlatforms;
  if(recovery!==undefined && (!Array.isArray(recovery)||recovery.length>2||!recovery.every(p=>p==="ios"||p==="android")))return null;
  if((v.tier==="trial"&&v.state!=="trialing") || (v.tier==="member"&&!["active","grace"].includes(v.state)) || (v.tier==="free"&&!["none","expired","revoked"].includes(v.state)))return null;
  if(v.webCheckoutAvailable!==undefined && typeof v.webCheckoutAvailable!=="boolean")return null;
  if(v.webCheckoutAvailable===false && Platform.OS==="web")
    return {...v,surfaces:v.surfaces.filter(surface=>surface==="S16" || surface==="S17")};
  return v;
}

/** One owner/session per store. Never persist offers, and discard late responses after owner or request changes. */
export class MembershipState {
  private snapshot:MembershipSnapshot={value:null,checkedAt:0,status:"unknown",revalidating:false};
  private listeners=new Set<()=>void>();
  private request=0;
  private actionRefreshAt=-Infinity;
  private owner:string|null=null;
  private api:Api|null=null;
  constructor(private opens:AppOpenSession={opened:false,backgroundAt:null},pending=false) {if(pending)this.snapshot={value:null,checkedAt:0,status:"pending",revalidating:true};}
  readonly read=()=>this.snapshot;
  readonly subscribe=(listener:()=>void)=>{this.listeners.add(listener);return ()=>{this.listeners.delete(listener);};};
  private publish(value:Membership|null,checkedAt=0,status:MembershipStatus=value?"valid":"unknown"){this.snapshot={value,checkedAt,status,revalidating:status==="pending"};this.listeners.forEach(l=>l());}
  setOwner(owner:string|null,api:Api|null){
    if(owner!==this.owner){this.request++;this.owner=owner;this.publish(null);}
    this.api=api;
  }
  clear(){this.request++;this.publish(null);}
  async refresh():Promise<Membership|null>{
    const api=this.api,owner=this.owner,seq=++this.request;
    if(!owner||!api)return null;
    this.publish(this.snapshot.value,this.snapshot.checkedAt,"pending");
    try{
      const {res,value}=await bounded(async signal=>{const res=await api(membershipPath(),{signal});return {res,value:res.status===200?parse(await res.json()):null};});
      if(seq===this.request && owner===this.owner)this.publish(value,value?Date.now():0,value?"valid":res.status===404?"off":"error");
      return seq===this.request && owner===this.owner?value:null;
    }catch{if(seq===this.request && owner===this.owner)this.publish(null,0,"error");}
    return null;
  }
  /** Task/event callers cannot repeatedly probe a flag known to be off. Lifecycle callers use refresh directly. */
  recheck():Promise<Membership|null>{return this.snapshot.status==="off"?Promise.resolve(null):this.refresh();}
  /** Only a new action needs a recent read. A definitive off answer waits for lifecycle refresh. */
  async fresh(waitForRevalidation=false):Promise<Membership|null>{
    if(waitForRevalidation&&this.snapshot.revalidating){
      const owner=this.owner;let stop=()=>{};
      try{
        await bounded(()=>new Promise<void>(resolve=>{stop=this.subscribe(()=>{if(!this.snapshot.revalidating)resolve();});}));
      }catch{/* A deliberate open has the same bounded wait as the membership request. */}
      finally{stop();}
      return owner===this.owner&&this.snapshot.status==="valid"?this.snapshot.value:null;
    }
    if(this.snapshot.status==="off"||this.snapshot.status==="unknown"||this.snapshot.revalidating)return null;
    const now=Date.now();
    if(now-this.snapshot.checkedAt>=30000){
      if(now-this.actionRefreshAt<30000)return null;
      this.actionRefreshAt=now;return this.refresh();
    }
    return this.snapshot.value;
  }
  background(now=Date.now()){if(this.opens.backgroundAt===null)this.opens.backgroundAt=now;this.clear();}
  /** Cold start, or return after >=30 minutes in background. Screen focus alone is not an app open. */
  async focus(now=Date.now()):Promise<void>{
    const owner=this.owner;
    const cold=!this.opens.opened,returned=this.opens.backgroundAt!==null && now-this.opens.backgroundAt>=30*60_000;
    this.opens.backgroundAt=null;this.opens.opened=true;
    if((cold||returned)&&this.owner&&this.api){
      try{await bounded(signal=>this.api!("/me/membership/events",{signal,method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"app_open"})}));}catch{/* No offer is inferred from a missed event. */}
    }
    if(owner===this.owner)await this.refresh();
  }
  async record(surface:SurfaceId,action:"shown"|"dismissed"|"converted"|"opened"):Promise<boolean>{
    if(this.snapshot.revalidating)return false;
    const api=this.api,owner=this.owner,seq=++this.request;
    if(!owner||!api)return false;
    this.publish(this.snapshot.value,this.snapshot.checkedAt,"pending");
    try{
      const res=await bounded(signal=>api("/me/membership/events",{signal,method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({surface,action})}));
      if(owner!==this.owner||seq!==this.request)return false;
      if(res.status!==204){await this.refresh();return false;}
      return !!(await this.refresh());
    }catch{if(owner===this.owner&&seq===this.request)this.publish(null,0,"error");return false;}
  }
}

/** Unmounted until Job 4. Focus, foreground returns and completed activity/hunt revisions refresh authority. */
export function useMembership(options:{enabled?:boolean;huntRevision?:unknown;lifetime?:boolean}={}){
  const {status,user,api}=useAuth();
  const owner=options.enabled!==false&&status==="signedIn"?user?.id??null:null;
  const session=currentSignIn(),key=owner?`${owner}:${session}`:null;
  const store=useMemo(()=>new MembershipState(appOpenSession,!!key),[key]);
  const bound=useMemo(()=>bindToSignIn(api,session),[api,session]);
  const tasks=useTasks(owner),previousTasks=useRef(tasks.length);
  const snapshot=useSyncExternalStore(store.subscribe,store.read,store.read);
  useEffect(()=>{store.setOwner(key,bound);return ()=>store.setOwner(null,null);},[store,key,bound]);
  useFocusEffect(useCallback(()=>{if(options.lifetime)return; if(key)void store.focus();return ()=>store.clear();},[store,key,options.lifetime]));
  useEffect(()=>{
    const subscription=AppState.addEventListener("change",state=>{if(state==="active"){if(key)void store.focus();}else if(state==="background")store.background();});
    return ()=>subscription.remove();
  },[store,key]);
  useEffect(()=>{if(key)void (options.lifetime?store.focus():store.refresh());},[store,key,options.huntRevision,options.lifetime]);
  useEffect(()=>{if(key&&tasks.length<previousTasks.current&&store.read().status!=="off")void store.refresh();previousTasks.current=tasks.length;},[store,key,tasks.length]);
  return {...snapshot,read:store.read,fresh:useCallback((waitForRevalidation=false)=>store.fresh(waitForRevalidation),[store]),lifecycleRefresh:useCallback(()=>store.refresh(),[store]),refresh:useCallback(()=>store.recheck(),[store]),afterHunt:useCallback(()=>store.recheck(),[store]),record:useCallback((surface:SurfaceId,action:"shown"|"dismissed"|"converted"|"opened")=>store.record(surface,action),[store])};
}
