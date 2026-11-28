import { HTTPException } from "hono/http-exception";
import { MEMBERSHIP_COPY } from "./membership-copy";

export class MembershipError extends HTTPException {
  constructor(code:"allowance_free"|"allowance_member"|"allowance_pool"|"conflict"|"duplicate"|"invalid",resetAt?:string){
    const error=MEMBERSHIP_COPY[code==="allowance_free"?"free":code==="allowance_member"?"member":code==="allowance_pool"?"pool":code];
    super(code.startsWith("allowance_")?429:code==="invalid"?400:409,{res:Response.json({code,...(resetAt?{resetAt}:{}),error},{status:code.startsWith("allowance_")?429:code==="invalid"?400:409})});
  }
}
