import { createHash,randomUUID } from "node:crypto";
import { Hono, type Context } from "hono";
import { requireAuth, type AuthDeps, type AuthVars } from "./auth";
import { EntitlementService,PRODUCTS,type AllowanceKind } from "./entitlements";
import { MembershipError } from "./membership-errors";
import { bindMembershipAdmission } from "./membership-lifecycle";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { SURFACES, eligibleSurfaces, recordUpsell, scheduleSnapshot } from "./membership-schedule";
import { isBrowserRequest } from "./billing/browser-request";

export interface MembershipDeps extends AuthDeps {entitlementsEnabled?:boolean; nativeOnlyBilling?:boolean; available?:()=>boolean|Promise<boolean>}
export const membershipService=(deps:{db:AuthDeps["db"];entitlementsEnabled?:boolean;judge?:{email:string}})=>new EntitlementService(deps.db,{enabled:deps.entitlementsEnabled===true,judge:deps.judge});
// Stable even when clients reorder JSON object keys; hashes never leave the server.
function canonical(value:unknown):unknown {
  if(Array.isArray(value))return value.map(canonical);
  if(value&&typeof value==="object")return Object.fromEntries(Object.entries(value).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>[k,canonical(v)]));
  return value;
}
export const membershipFingerprint=(kind:AllowanceKind,body:unknown)=>createHash("sha256").update(JSON.stringify([kind,canonical(body)])).digest("hex");
/** No reads or writes with the flag off. Only a daily pick may continue on matching admission. */
export async function admitMembership(deps:MembershipDeps,c:Context<{Variables:AuthVars}>,kind:AllowanceKind,body:unknown,defaultRequest?:string):Promise<void>{
  if(!deps.entitlementsEnabled)return;
  const request=c.req.header("Idempotency-Key")??defaultRequest??randomUUID();
  if(!/^[a-zA-Z0-9_-]{8,100}$/.test(request))throw new MembershipError("invalid");
  const service=membershipService(deps),userId=c.get("userId");
  const token=randomUUID(),fingerprint=membershipFingerprint(kind,body);
  const pickDay=kind==="pick"&&body&&typeof body==="object"&&"day" in body?String(body.day):undefined;
  const result=await service.admit(userId,kind,request,fingerprint,token,pickDay);
  if(result==="admitted"){
    bindMembershipAdmission(deps.db,{userId,request,token,owned:true});
    return;
  }
  if(result==="duplicate"&&kind==="pick"){
    const row=(await deps.db.query<{admission_token:string|null}>("select admission_token from entitlement_hunts where user_id=$1 and request_id=$2 and kind=$3 and fingerprint=$4",[userId,request,kind,fingerprint])).rows[0];
    if(!row)throw new Error("Admission unavailable");
    bindMembershipAdmission(deps.db,{userId,request,token:row.admission_token??token,owned:false});
    return;
  }
  if(result==="allowance_free"||result==="allowance_member")throw new MembershipError(result,(await service.allowance(userId)).allowances[kind].resetAt);
  if(result==="conflict"||result==="duplicate")throw new MembershipError(result);
  throw new Error("Admission unavailable");
}
/** Validate a reused key even on a cache hit, without charging the cached result. */
export async function validateCachedMembership(deps:MembershipDeps,c:Context<{Variables:AuthVars}>,kind:AllowanceKind,body:unknown,rejectDuplicate=false){
  if(!deps.entitlementsEnabled)return;
  const request=c.req.header("Idempotency-Key");if(!request)return;
  if(!/^[a-zA-Z0-9_-]{8,100}$/.test(request))throw new MembershipError("invalid");
  const result=await membershipService(deps).cache(c.get("userId"),kind,request,membershipFingerprint(kind,body));
  if(result==="conflict")throw new MembershipError("conflict");
  if(result==="duplicate"&&rejectDuplicate)throw new MembershipError("duplicate");
}
export async function requireResearchLeft(deps:MembershipDeps,userId:string){
  if(!deps.entitlementsEnabled)return;
  const a=await membershipService(deps).allowance(userId);
  if(!a.source&&a.tier==="free"&&a.allowances.hunt.left===0)throw new MembershipError("allowance_free",a.allowances.hunt.resetAt);
}
export function membershipRoutes(deps:MembershipDeps){
  const app=new Hono<{Variables:AuthVars}>();
  if(!deps.entitlementsEnabled)return app;
  app.use("/events",bodyLimit({maxSize:512,onError:c=>c.json({code:"invalid"},413)}));
  app.use("*",requireAuth(deps));
  app.get("/",async c=>{
    c.header("Cache-Control","no-store");
    const storeOnlyWeb=deps.nativeOnlyBilling && isBrowserRequest(c.req.raw.headers);
    // Old web bundles ignore webCheckoutAvailable and may offer an unavailable checkout.
    if(storeOnlyWeb && c.req.query("checkoutState")!=="1")return c.json({error:"Not found."},404);
    const allowance=await membershipService(deps).allowance(c.get("userId"));
    const snapshot=await scheduleSnapshot(deps.db,c.get("userId"),allowance);
    const available=(await deps.available?.())===true, e=snapshot.entitlement;
    // An expired entitlement can still have a renewed subscription on the customer's store.
    // Only previously verified native member history can invite the device to check.
    const recoveryPlatforms=allowance.tier==="free"&&allowance.state==="expired"
      ? (["ios","android"] as const).filter(platform=>snapshot.purchases.some(p=>p.platform===platform&&p.state!=="revoked"&&
        (p.upsell_paid||p.state==="active"||p.state==="grace")))
      : [];
    const surfaces=eligibleSurfaces(snapshot,deps.now().getTime(),available);
    return c.json({...allowance,available,...(deps.nativeOnlyBilling ? {webCheckoutAvailable:false} : {}),billing:{platform:e.platform,plan:e.product===PRODUCTS.monthly?"monthly":e.product===PRODUCTS.annual?"yearly":null,
      expiresAt:e.expires_at?new Date(e.expires_at).toISOString():null,trialEndsAt:e.trial_ends_at?new Date(e.trial_ends_at).toISOString():null,
      cancelAtPeriodEnd:e.cancel_at_period_end,...(recoveryPlatforms.length?{recoveryPlatforms}:{})},
      surfaces:storeOnlyWeb ? surfaces.filter(surface=>surface==="S16" || surface==="S17") : surfaces});
  });
  const eventBody=z.union([
    z.object({action:z.literal("app_open"),at:z.string().datetime().optional()}).strict(),
    z.object({surface:z.enum(SURFACES),action:z.enum(["shown","dismissed","converted","opened"]),at:z.string().datetime().optional()}).strict(),
  ]);
  app.post("/events",async c=>{
    c.header("Cache-Control","no-store");
    const now=deps.now().getTime();
    const rate=await deps.db.query<{allowed:boolean}>("select membership_take_upsell_request($1,$2) as allowed",[c.get("userId"),new Date(now).toISOString()]);
    if(!rate.rows[0]?.allowed)return c.json({code:"rate_limited"},429);
    const parsed=eventBody.safeParse(await c.req.json().catch(()=>null));
    if(!parsed.success || (parsed.data.at && Math.abs(Date.parse(parsed.data.at)-now)>120_000))return c.json({code:"invalid"},400);
    const allowance=await membershipService(deps).allowance(c.get("userId"));
    const s=await scheduleSnapshot(deps.db,c.get("userId"),allowance);
    const result=await recordUpsell(deps.db,c.get("userId"),s,"surface" in parsed.data?parsed.data.surface:null,parsed.data.action,now,(await deps.available?.())===true);
    if(result==="recorded"||result==="duplicate")return c.body(null,204);
    return c.json({code:result},result==="rate_limited"?429:409);
  });
  return app;
}
