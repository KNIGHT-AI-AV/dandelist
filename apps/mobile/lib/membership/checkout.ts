import { actionKey } from "./words";
export type Api=(path:string,init?:RequestInit)=>Promise<Response>;
export type Plan="monthly"|"yearly";
export type BillingResult={kind:"redirect";url:string}|{kind:"trial"}|{kind:"already_member";platform?:string}|{kind:"billing_busy"|"ai_unavailable"|"unavailable"};
/** Stay in this tab: Linking.openURL defaults to a noopener tab, which loses tab-local continuation. */
export function redirectBilling(url:string){if(typeof window!=="undefined")window.location.assign(url);}
/** No provider SDK. All ownership, price validation and billing operations stay on the server. */
export function webBilling(api:Api){
  const request=async(kind:"checkout"|"trial"|"portal",body:unknown):Promise<BillingResult>=>{
    const abort=new AbortController(),timer=setTimeout(()=>abort.abort(),15000);
    try{
      const r=await api(`/me/billing/${kind}`,{method:"POST",headers:{"Content-Type":"application/json","Idempotency-Key":actionKey()},body:JSON.stringify(body),signal:abort.signal});
      const b=await r.json().catch(()=>null) as {code?:string;platform?:string;url?:string}|null;
      if(b?.code==="already_member")return {kind:"already_member",platform:b.platform};
      if(b?.code==="ai_unavailable")return {kind:"ai_unavailable"};
      if(r.status===409)return {kind:"billing_busy"};
      if(r.status!==200)return {kind:"unavailable"};
      if(kind==="trial")return {kind:"trial"};
      const url=new URL(b?.url??"");
      if(url.protocol!=="https:" || url.username || url.password || url.hostname!==(kind==="portal"?"billing.stripe.com":"checkout.stripe.com"))return {kind:"unavailable"};
      return {kind:"redirect",url:url.href};
    }catch{return {kind:"unavailable"};}finally{clearTimeout(timer);}
  };
  return {
    checkout: (plan: Plan): Promise<BillingResult> =>
      plan === "monthly" ? request("checkout", { plan }) : Promise.resolve({ kind: "unavailable" }),
    trial: () => request("trial", { platform: "web" }),
    portal: () => request("portal", {}),
  };
}
/** The redirect parameters are deliberately not inputs. Only a fresh server response can confirm membership. */
export async function pollMembership(refresh:()=>Promise<import("./state").Membership|null>,signal:AbortSignal,onState:(state:"waiting"|"confirmed"|"timeout")=>void,now=Date.now){
  const deadline=now()+60000;
  onState("waiting");
  while(!signal.aborted){
    const value=await refresh();
    if(signal.aborted)return;
    if(value?.tier==="member"){onState("confirmed");return;}
    if(now()>=deadline){onState("timeout");return;}
    await new Promise<void>(resolve=>{const done=()=>{clearTimeout(timer);signal.removeEventListener("abort",done);resolve();};const timer=setTimeout(done,1500);signal.addEventListener("abort",done,{once:true});});
  }
}
