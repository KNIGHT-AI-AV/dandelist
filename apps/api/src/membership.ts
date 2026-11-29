import { createHash,randomUUID } from "node:crypto";
import { Hono, type Context } from "hono";
import { requireAuth, type AuthDeps, type AuthVars } from "./auth";
import { EntitlementService,type AllowanceKind } from "./entitlements";
import { MembershipError } from "./membership-errors";
import { bindMembershipAdmission } from "./membership-lifecycle";

export interface MembershipDeps extends AuthDeps {entitlementsEnabled?:boolean}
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
export async function validateCachedMembership(deps:MembershipDeps,c:Context<{Variables:AuthVars}>,kind:AllowanceKind,body:unknown){
  if(!deps.entitlementsEnabled)return;
  const request=c.req.header("Idempotency-Key");if(!request)return;
  if(!/^[a-zA-Z0-9_-]{8,100}$/.test(request))throw new MembershipError("invalid");
  const result=await membershipService(deps).cache(c.get("userId"),kind,request,membershipFingerprint(kind,body));
  if(result==="conflict")throw new MembershipError("conflict");
}
export async function requireResearchLeft(deps:MembershipDeps,userId:string){
  if(!deps.entitlementsEnabled)return;
  const a=await membershipService(deps).allowance(userId);
  if(!a.source&&a.tier==="free"&&a.allowances.hunt.left===0)throw new MembershipError("allowance_free",a.allowances.hunt.resetAt);
}
export function membershipRoutes(deps:MembershipDeps){
  const app=new Hono<{Variables:AuthVars}>();
  app.use("*",requireAuth(deps));
  app.get("/",async c=>{c.header("Cache-Control","no-store");return c.json(await membershipService(deps).allowance(c.get("userId")));});
  return app;
}
