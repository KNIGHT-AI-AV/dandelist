import { createHash } from "node:crypto";
import type { Db } from "./db";
import type { JWSTransactionDecodedPayload } from "@apple/app-store-server-library";
import { AppleVerifier } from "./billing/apple";
import type { GooglePlayClient,GooglePushAuthenticator,GoogleRTDN } from "./billing/google";
import { googlePhaseIsTrial } from "./billing/google";

export const PRODUCTS={monthly:"com.knightaiav.dandelist.premium.monthly",annual:"com.knightaiav.dandelist.premium.annual"}as const;
export const MEMBERSHIP_PRICES={monthlyUsdCents:999,annualUsdCents:5999,trialDays:14,paidHunts:20,trialHunts:10}as const;
export const ALLOWANCE_CAPS={free:{hunt:3,concierge:10,pick:1,retake:0},trial:{hunt:10,concierge:60,pick:1,retake:5},member:{hunt:20,concierge:200,pick:1,retake:15}} as const;
export type MembershipTier=keyof typeof ALLOWANCE_CAPS;
export type AllowanceKind=keyof typeof ALLOWANCE_CAPS.free;
export type AdmissionResult="admitted"|"duplicate"|"conflict"|"allowance_free"|"allowance_member"|"disabled";
export interface MembershipAllowance {tier:MembershipTier;state:EntitlementState;source:"team"|"judge"|null;trialEligible:boolean;allowances:Record<AllowanceKind,{used:number;left:number|null;cap:number|null;resetAt:string}>}
export type EntitlementState="none"|"trialing"|"active"|"grace"|"expired"|"revoked";
export interface Entitlement {user_id:string;state:EntitlementState;platform:"web"|"android"|"ios"|null;product:string|null;original_transaction_id:string|null;expires_at:string|Date|null;trial_started_at:string|Date|null;trial_ends_at:string|Date|null;cancel_at_period_end:boolean}
interface Purchase {platform:"ios"|"android";key:string;original:string;product:string;state:EntitlementState;expires:Date;eventAt:Date;cancel?:boolean;trialStart?:Date;trialEnd?:Date}
export interface EntitlementOptions {enabled?:boolean;apple?:AppleVerifier;appleReviewEmail?:string;google?:GooglePlayClient;googlePush?:GooglePushAuthenticator;googleTestOnly?:true;packageName?:string;judge?:{email:string}}
const hash=(s:string)=>createHash("sha256").update(s).digest("hex");
export const googleAccountId=(userId:string)=>hash(userId);
const allowedProducts=new Set<string>(Object.values(PRODUCTS));
/** Used only by explicitly mounted transports. All mutations require the default-off service flag. */
export class EntitlementService {
  constructor(private db:Db,private opts:EntitlementOptions={}){}
  private enabled(){if(!this.opts.enabled)throw new Error("Entitlement feature disabled");}
  private async clock(){return new Date((await this.db.query<{time:string|Date}>("select clock_timestamp() as time")).rows[0]!.time);}
  private product(product:unknown):string {if(typeof product!=="string"||!allowedProducts.has(product))throw new Error("Unknown product");return product;}
  async read(userId:string):Promise<Entitlement>{this.enabled();return (await this.db.query<Entitlement>("select * from entitlement_refresh($1)",[userId])).rows[0]!;}
  async startTrial(userId:string,platform:"web"|"android"):Promise<Entitlement>{this.enabled();return (await this.db.query<Entitlement>("select * from entitlement_start_trial($1,$2)",[userId,platform])).rows[0]!;}
  private async staff(userId:string){
    // Only trusted server configuration can name a judge. HTTP/body fields never enter this source.
    if(this.opts.judge) await this.db.query("insert into entitlement_staff_sources(user_id,source) select id,'judge' from users where id=$1 and lower(email)=lower($2) on conflict do nothing",[userId,this.opts.judge.email]);
    await this.db.query("delete from entitlement_staff_sources s using users u where s.user_id=$1 and u.id=s.user_id and ($2::text is null or lower(u.email)<>lower($2))",[userId,this.opts.judge?.email??null]);
  }
  async allowance(userId:string):Promise<MembershipAllowance>{this.enabled();await this.staff(userId);return (await this.db.query<{value:MembershipAllowance}>("select entitlement_allowance($1) as value",[userId])).rows[0]!.value;}
  async admit(userId:string,kind:AllowanceKind,requestId:string,requestFingerprint:string,token?:string,pickDay?:string):Promise<AdmissionResult>{
    if(!this.opts.enabled)return "disabled";
    if(!/^[a-zA-Z0-9_-]{8,100}$/.test(requestId)||!/^[a-f0-9]{64}$/.test(requestFingerprint)||!Object.hasOwn(ALLOWANCE_CAPS.free,kind))throw new Error("Invalid admission key");
    await this.staff(userId);
    return (await this.db.query<{result:AdmissionResult}>(pickDay ? "select entitlement_admit($1,$2,$3,$4,$5,$6::date) as result" : "select entitlement_admit($1,$2,$3,$4,$5) as result",[userId,kind,requestId,requestFingerprint,token??null,...(pickDay?[pickDay]:[])])).rows[0]!.result;
  }
  async cache(userId:string,kind:AllowanceKind,requestId:string,requestFingerprint:string):Promise<"cached"|"duplicate"|"conflict"|"disabled">{
    if(!this.opts.enabled)return "disabled";
    if(!/^[a-zA-Z0-9_-]{8,100}$/.test(requestId)||!/^[a-f0-9]{64}$/.test(requestFingerprint)||!Object.hasOwn(ALLOWANCE_CAPS.free,kind))throw new Error("Invalid cache key");
    return (await this.db.query<{result:"cached"|"duplicate"|"conflict"}>("select entitlement_cache($1,$2,$3,$4) as result",[userId,kind,requestId,requestFingerprint])).rows[0]!.result;
  }
  /** Free account/data operations never consult entitlements, including after expiry or provider failure. */
  async authorize(userId:string,action:"signin"|"read"|"export"|"delete"|"privacy"|"cancel"|"premium-update"):Promise<boolean>{
    if(action!=="premium-update"||!this.opts.enabled)return true;
    return ["trialing","active","grace"].includes((await this.read(userId)).state);
  }
  async admitHunt(userId:string,requestId:string,requestFingerprint:string):Promise<"admitted"|"duplicate"|"quota"|"expired"|"disabled">{
    if(!this.opts.enabled)return "disabled";
    if(!/^[a-zA-Z0-9_-]{8,100}$/.test(requestId)||!/^[a-f0-9]{64}$/.test(requestFingerprint))throw new Error("Invalid hunt key");
    return (await this.db.query<{result:"admitted"|"duplicate"|"quota"|"expired"}>("select entitlement_admit_hunt($1,$2,$3) as result",[userId,requestId,requestFingerprint])).rows[0]!.result;
  }
  private async apply(userId:string,event:string,p:Purchase,transactionEvent?:string){
    this.product(p.product);
    if(!Number.isFinite(p.expires.getTime())||!Number.isFinite(p.eventAt.getTime()))throw new Error("Invalid store timestamp");
    if(p.eventAt.getTime()>(await this.clock()).getTime()+5*60_000)throw new Error("Future store event");
    return !!(await this.db.query<{applied:boolean}>("select entitlement_apply_event($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) as applied",[userId,p.platform,p.key,event,p.original,p.product,p.state,p.expires.toISOString(),p.eventAt.toISOString(),p.cancel??null,p.trialStart?.toISOString()??null,p.trialEnd?.toISOString()??null,transactionEvent??null])).rows[0]?.applied;
  }
  private applePurchase(tx:JWSTransactionDecodedPayload):Purchase {
    if(!tx.originalTransactionId||!tx.transactionId||!tx.expiresDate||!tx.signedDate||!tx.purchaseDate||tx.type!=="Auto-Renewable Subscription")throw new Error("Incomplete Apple subscription");
    if(tx.expiresDate<=tx.purchaseDate||tx.purchaseDate>tx.signedDate+5*60_000)throw new Error("Invalid Apple subscription dates");
    const trial=tx.offerType===1&&tx.offerDiscountType==="FREE_TRIAL";
    return {platform:"ios",key:tx.originalTransactionId,original:tx.originalTransactionId,product:this.product(tx.productId),state:tx.revocationDate?"revoked":trial?"trialing":"active",expires:new Date(tx.expiresDate),eventAt:new Date(tx.signedDate),...(trial?{trialStart:new Date(tx.purchaseDate),trialEnd:new Date(tx.expiresDate)}:{})};
  }
  async linkAppleTransaction(userId:string,signedTransaction:string){
    this.enabled();if(!this.opts.apple)throw new Error("Apple verifier unavailable");
    const tx=await this.opts.apple.transaction(signedTransaction);
    if(tx.appAccountToken?.toLowerCase()!==userId.toLowerCase())throw new Error("Apple account binding mismatch");
    return this.apply(userId,"transaction:"+tx.transactionId,this.applePurchase(tx));
  }
  async processAppleNotification(signedPayload:string){
    this.enabled();if(!this.opts.apple)throw new Error("Apple verifier unavailable");
    const {notification:n,transaction:tx,renewal}=await this.opts.apple.notification(signedPayload);
    if(!n.notificationUUID||!n.signedDate)throw new Error("Missing Apple notification identity");
    if(!tx){
      if(n.notificationType==="TEST")return false;
      throw new Error("Missing Apple notification transaction");
    }
    const p=this.applePurchase(tx);
    const linked=(await this.db.query<{user_id:string}>("select user_id from entitlement_purchases where platform='ios' and external_key=$1",[p.key])).rows[0];
    let userId=linked?.user_id;
    if(!userId&&n.notificationType==="SUBSCRIBED"&&tx.appAccountToken&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(tx.appAccountToken)){
      // Both JWS layers have already passed verification. Only an existing account
      // named by the signed transaction may acquire an otherwise unlinked purchase.
      userId=(await this.db.query<{id:string}>("select id from users where id=$1",[tx.appAccountToken])).rows[0]?.id;
    }
    if(!userId)throw new Error("Unlinked Apple purchase");
    if(tx.appAccountToken?.toLowerCase()!==userId.toLowerCase())throw new Error("Apple account binding mismatch");
    if(this.opts.appleReviewEmail){
      const enrolled=await this.db.query("select id from users where id=$1 and lower(email)=$2",[userId,this.opts.appleReviewEmail]);
      if(!enrolled.rows.length)throw new Error("Apple review account is not enrolled");
    }
    p.eventAt=new Date(n.signedDate);p.cancel=renewal?renewal.autoRenewStatus===0:undefined;
    if(["REFUND","REVOKE"].includes(String(n.notificationType)))p.state="revoked";
    else if(["EXPIRED","GRACE_PERIOD_EXPIRED"].includes(String(n.notificationType)))p.state="expired";
    else if(n.notificationType==="REFUND_REVERSED")p.state="active";
    else if(n.notificationType==="DID_FAIL_TO_RENEW"){
      if(renewal?.gracePeriodExpiresDate){p.state="grace";p.expires=new Date(renewal.gracePeriodExpiresDate);}else p.state="expired";
    }else if(!["SUBSCRIBED","DID_RENEW","DID_CHANGE_RENEWAL_STATUS","DID_CHANGE_RENEWAL_PREF","OFFER_REDEEMED","REFUND_REVERSED"].includes(String(n.notificationType)))throw new Error("Unsupported Apple notification");
    return this.apply(userId,n.notificationUUID,p,n.notificationType==="SUBSCRIBED"?"transaction:"+tx.transactionId:undefined);
  }
  private async googlePurchase(userId:string,token:string,eventAt:Date):Promise<Purchase>{
    if(!this.opts.google||!this.opts.packageName)throw new Error("Play client unavailable");
    const g=await this.opts.google.getSubscription(this.opts.packageName,token);
    // Google includes this marker only on test purchases. The isolated review router explicitly opts in to those.
    if(this.opts.googleTestOnly){
      const marker=g.testPurchase;
      if(!marker||typeof marker!=="object"||Array.isArray(marker))throw new Error("Play purchase is not a test purchase");
    }else if(Object.hasOwn(g,"testPurchase")){
      throw new Error("Play purchase is not a production purchase");
    }
    if(g.externalAccountIdentifiers?.obfuscatedExternalAccountId!==googleAccountId(userId))throw new Error("Play account binding mismatch");
    if(g.linkedPurchaseToken){const old=(await this.db.query<{user_id:string}>("select user_id from entitlement_purchases where platform='android' and external_key=$1",[hash(g.linkedPurchaseToken)])).rows[0];if(old&&old.user_id!==userId)throw new Error("Linked Play purchase belongs to another account");}
    if(g.lineItems.length!==1||!g.latestOrderId)throw new Error("Unsupported Play subscription shape");
    const line=g.lineItems[0]!;
    const running=g.subscriptionState==="SUBSCRIPTION_STATE_ACTIVE"||g.subscriptionState==="SUBSCRIPTION_STATE_CANCELED";
    const trial=running&&googlePhaseIsTrial(line);
    const state:EntitlementState=running?(trial?"trialing":"active"):g.subscriptionState==="SUBSCRIPTION_STATE_IN_GRACE_PERIOD"?"grace":g.subscriptionState==="SUBSCRIPTION_STATE_EXPIRED"?"expired":g.subscriptionState==="SUBSCRIPTION_STATE_ON_HOLD"||g.subscriptionState==="SUBSCRIPTION_STATE_PAUSED"?"revoked":"none";
    const expires=new Date(line.expiryTime),trialStart=trial?new Date(g.startTime??""):undefined;
    if(trialStart&&(!Number.isFinite(trialStart.getTime())||trialStart>=expires||trialStart.getTime()>eventAt.getTime()+5*60_000))throw new Error("Invalid Play trial dates");
    return {platform:"android",key:hash(token),original:g.latestOrderId.split('..')[0]!,product:this.product(line.productId),state,expires,eventAt,cancel:line.autoRenewingPlan?.autoRenewEnabled===false,...(trial?{trialStart,trialEnd:expires}:{})};
  }
  async linkGooglePurchase(userId:string,token:string){
    this.enabled();const p=await this.googlePurchase(userId,token,await this.clock());
    return this.apply(userId,"purchase:"+hash(token)+":"+p.expires.toISOString()+":"+p.state,p);
  }
  async processGoogleRTDN(authorization:string,event:GoogleRTDN){
    this.enabled();if(!this.opts.googlePush)throw new Error("Pub/Sub verifier unavailable");await this.opts.googlePush.verify(authorization);
    if(!this.opts.packageName||event?.packageName!==this.opts.packageName||!/^\d+$/.test(event.eventTimeMillis))throw new Error("Invalid RTDN");
    if("testNotification" in event){
      // Only the authenticated Dandelist push delivery may acknowledge this mutually exclusive test message.
      const purchaseFields=["subscriptionNotification","oneTimeProductNotification","voidedPurchaseNotification","pendingRefundReviewNotification"];
      if(event.version!=="1.0"||event.testNotification?.version!=="1.0"||purchaseFields.some(field=>Object.hasOwn(event,field)))throw new Error("Invalid Play test notification");
      return false;
    }
    if(!event.subscriptionNotification?.purchaseToken)throw new Error("Invalid RTDN");
    const token=event.subscriptionNotification.purchaseToken,key=hash(token);
    const linked=(await this.db.query<{user_id:string}>("select user_id from entitlement_purchases where platform='android' and external_key=$1",[key])).rows[0];
    if(!linked)throw new Error("Unlinked Play purchase");
    // Purchase tokens persist through renewals. Dedupe the token + event, not every future use of the token.
    const p=await this.googlePurchase(linked.user_id,token,new Date(Number(event.eventTimeMillis)));
    return this.apply(linked.user_id,"rtdn:"+key+":"+event.eventTimeMillis+":"+event.subscriptionNotification.notificationType,p);
  }
}
