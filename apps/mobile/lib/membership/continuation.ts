import type { Answer,Draft } from "../agent";
import type { DreamAction } from "../dream";
export type HuntInput={text:string;price?:boolean}|{draft:Draft;answers:Answer[]};
export type ChatContinuation={type:"concierge";action:DreamAction;sessionId:string|null;echo?:string};
export type Continuation={type:"wish";text:string;request?:HuntInput}|{type:"recheck"|"retake";wishId:string}|ChatContinuation;
let chatHandoff:{owner:string;intent:ChatContinuation}|null=null;
export function handoffChat(owner:string,intent:ChatContinuation){chatHandoff={owner,intent};}
export function takeChat(owner:string){const value=chatHandoff;chatHandoff=null;return value?.owner===owner?value.intent:null;}
let handoff:{owner:string;request:HuntInput}|null=null;
export function handoffWish(owner:string,request:HuntInput){handoff={owner,request};}
export function takeWish(owner:string){const value=handoff;handoff=null;return value?.owner===owner?value.request:null;}
const KEY="dandelist.membership.continuation";
/** The manual free path inherits the same 200 gate and never replaces words already being typed. */
export const keptWishName=(ready:boolean,name:unknown,typed:string)=>ready&&typeof name==="string"&&!typed?name.slice(0,300):null;
/** Tab-local, owner-scoped and short lived. No membership authority or billing data is persisted. */
export function keepContinuation(owner:string,intent:Continuation){try{sessionStorage.setItem(KEY,JSON.stringify({owner,intent,until:Date.now()+30*60_000}));}catch{/* Same-page trial still resumes in memory. */}}
export function takeContinuation(owner:string):Continuation|null{
  try{
    const raw=sessionStorage.getItem(KEY);sessionStorage.removeItem(KEY);
    if(raw&&raw.length>20000)return null;
    const v=raw?JSON.parse(raw):null,i=v?.intent;
    if(v?.owner!==owner || !Number.isFinite(v.until) || v.until<Date.now() || v.until>Date.now()+30*60_000 || !i)return null;
    if(i.type==="wish"&&typeof i.text==="string"&&i.text.length<=300){
      const r=i.request;
      if(r!==undefined && !(r&&typeof r==="object"&&((typeof r.text==="string"&&r.text.length<=300) || (r.draft&&typeof r.draft.title==="string"&&Array.isArray(r.answers)&&r.answers.length<=30))))return null;
      return i;
    }
    if(["recheck","retake"].includes(i.type)&&typeof i.wishId==="string"&&/^[a-zA-Z0-9_-]{1,100}$/.test(i.wishId))return i;
    if(i.type==="concierge"&&(i.sessionId===null||typeof i.sessionId==="string"&&/^[a-zA-Z0-9_-]{1,100}$/.test(i.sessionId))&&(i.echo===undefined||typeof i.echo==="string"&&i.echo.length<=8000)){
      const a=i.action,id=(v:unknown)=>typeof v==="string"&&/^[a-zA-Z0-9_-]{1,100}$/.test(v);
      if(a&&((a.type==="message"&&typeof a.text==="string"&&a.text.length<=8000)||
        (a.type==="builder"&&id(a.widgetId)&&a.values&&typeof a.values==="object"&&!Array.isArray(a.values))||
        (a.type==="swipe"&&id(a.widgetId)&&id(a.listingId)&&["yes","no"].includes(a.verdict))||
        (a.type==="search_now"&&id(a.widgetId))||(a.type==="pick"&&id(a.widgetId)&&(a.listingId===undefined||id(a.listingId)))||
        (a.type==="region"&&a.home&&typeof a.home==="object")))return i;
    }
  }catch{}
  return null;
}
