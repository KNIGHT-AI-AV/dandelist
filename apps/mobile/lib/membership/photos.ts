import type { Wish } from "../wishes";
import { TIER_RANK } from "../words";

/** Highest wanted tier first; ties retain the person's own list order. */
export function mostWantedPhoto(wishes:readonly Wish[]):string|undefined{
  return [...wishes].sort((a,b)=>TIER_RANK[a.tier]-TIER_RANK[b.tier]).find(w=>w.details.agent?.imageUrl)?.details.agent?.imageUrl;
}

// Tiny, process-only copies of photographs already decoded by Photo. Never fetch or persist an image here.
const loaded=new Map<string,string>();
export function rememberLoadedPhoto(uri:string){
  if(typeof document==="undefined"||loaded.has(uri))return;
  const image=Array.from(document.images).find(img=>(img.currentSrc===uri||img.src===uri)&&img.complete&&img.naturalWidth>0);
  if(!image)return;
  try{
    const canvas=document.createElement("canvas");canvas.width=48;canvas.height=48;
    canvas.getContext("2d")?.drawImage(image,0,0,48,48);
    loaded.set(uri,canvas.toDataURL("image/jpeg",0.6));
    if(loaded.size>32)loaded.delete(loaded.keys().next().value!);
  }catch{/* A cross-origin image that cannot be read stays private; use the atmosphere. */}
}
export function cachedPhoto(uri:string|undefined):string|undefined{
  if(!uri)return undefined;
  if(/^(data:image\/|blob:)/.test(uri))return uri;
  rememberLoadedPhoto(uri);return loaded.get(uri);
}
