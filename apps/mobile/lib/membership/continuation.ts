import type { Answer,Draft } from "../agent";
export type HuntInput={text:string;price?:boolean}|{draft:Draft;answers:Answer[]};
export type Continuation={type:"wish";text:string;request?:HuntInput}|{type:"recheck"|"retake";wishId:string};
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
  }catch{}
  return null;
}
