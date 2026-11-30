import type { Membership } from "./state";
import type { SurfaceId } from "./schedule";

export const automaticSheets:readonly SurfaceId[]=["S12","S13","S1","S7"];
/** Server authority plus the stricter pre-Job-7 platform boundary. No client cadence is inferred. */
export function surfaceAllowed(m:Membership|null,surface:SurfaceId,web:boolean,acknowledged=false,manual=false):boolean{
  if(!m||m.available!==true)return false;
  if(web && m.webCheckoutAvailable===false && surface!=="S16" && surface!=="S17")return false;
  if(!web&&surface!=="S11"&&surface!=="S16")return false;
  if(m.tier!=="free"&&!["S11","S15","S16","S17"].includes(surface))return false;
  if(surface==="S11"&&(m.tier!=="trial"||!m.billing?.trialEndsAt||Date.parse(m.billing.trialEndsAt)<=Date.now()))return false;
  if(surface==="S15"&&(m.tier!=="member"||m.state!=="active"||m.billing?.platform!=="web"||m.billing.plan!=="monthly"))return false;
  if(surface==="S16"&&m.state!=="grace")return false;
  // The API explicitly permits deliberate timeline/yearly entries before their automatic windows.
  return acknowledged || m.surfaces.includes(surface) || manual&&(surface==="S11"||surface==="S15");
}
