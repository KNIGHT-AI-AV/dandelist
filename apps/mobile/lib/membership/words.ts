import copy from "./copy.json";
import type { Membership } from "./state";
export { copy };
export const words=(text:string,values:Record<string,string|number>)=>text.replace(/\{(\w+)\}/g,(_,key:string)=>String(values[key]??""));
export const localDate=(date:string)=>new Date(date).toLocaleDateString(undefined,{year:"numeric",month:"long",day:"numeric"});
export const platformName=(platform:string|null|undefined)=>platform==="web"?copy.platformWeb:platform==="ios"?copy.platformIos:platform==="android"?copy.platformAndroid:copy.platformUnknown;
export const canSell=(m:Membership)=>m.tier==="free" && m.available===true && m.surfaces.includes("S8");
let actions=0;
/** Request identity, never a credential. New on every deliberate action, never reused by a retry. */
export const actionKey=()=>`membership_${Date.now().toString(36)}_${(++actions).toString(36)}_${Math.random().toString(36).slice(2,12)}`;
