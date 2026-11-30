import { createContext,useContext,useEffect } from "react";
import type { Membership,MembershipStatus } from "./state";
import type { Continuation } from "./continuation";
import type { Plan } from "./checkout";
import type { Suppression,SurfaceId } from "./schedule";
import type { NativeMembership } from "../billing/retail";
export type Kind=keyof Membership["allowances"];
export interface PendingResearch {kind:Kind;title:string;resume():void;free():void;intent?:Continuation;resetAt?:string;information?:boolean}
export interface Display {surface:SurfaceId;pending?:PendingResearch;focus?:Kind;information?:boolean;billedBy?:string}
export interface UI {
  value:Membership|null;checkedAt:number;status?:MembershipStatus;revalidating?:boolean;display:Display|null;inline:PendingResearch|null;busy:boolean;message:string|null;
  nativeStore?:NativeMembership;
  refresh():Promise<Membership|null>;open(surface?:SurfaceId,pending?:PendingResearch,focus?:Kind):Promise<boolean>;
  scope?:string;permits?(surface:SurfaceId,acknowledged?:boolean):boolean;
  retryAt?(surface:SurfaceId):number;
  claim?(surface:SurfaceId):Promise<boolean>;dismissSurface?(surface:SurfaceId):void;
  begin(kind:Suppression):()=>void;protect():()=>void;key():string|undefined;
  handle(error:unknown,pending:PendingResearch):Promise<boolean>;
  purchase(plan:Plan,trial?:boolean):Promise<void>;portal():Promise<void>;dismiss():void;confirmed():Promise<void>;
}
const noop=()=>{};
const fallback:UI={value:null,checkedAt:0,status:"off",display:null,inline:null,busy:false,message:null,refresh:async()=>null,open:async()=>false,begin:()=>noop,protect:()=>noop,key:()=>undefined,handle:async()=>false,purchase:async()=>{},portal:async()=>{},dismiss:noop,confirmed:async()=>{}};
export const MembershipContext=createContext<UI>(fallback);
export type MembershipTasks=Pick<UI,"begin"|"protect"|"key">;
export const MembershipTaskContext=createContext<MembershipTasks>(fallback);
export const useMembershipTasks=()=>useContext(MembershipTaskContext);
export const useMembershipUI=()=>useContext(MembershipContext);
export function useMembershipTask(kind:Suppression,active:boolean){
  const begin=useMembershipTasks().begin;
  useEffect(()=>active?begin(kind):undefined,[active,begin,kind]);
}
export function useMembershipProtection(active:boolean){
  const protect=useMembershipTasks().protect;
  useEffect(()=>active?protect():undefined,[active,protect]);
}


