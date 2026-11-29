import type { Db } from "./db";
import { accepted } from "./consent";
import { PRODUCTS, type Entitlement, type MembershipAllowance } from "./entitlements";

export const SURFACES = ["S1","S2","S3","S4","S5","S6","S7","S8","S9","S10","S11","S12","S13","S14","S15","S16","S17"] as const;
export type Surface = typeof SURFACES[number];
export type UpsellAction = "shown"|"dismissed"|"converted"|"opened"|"app_open";
export const INTERRUPTIVE: readonly Surface[] = ["S1","S7","S12","S13"];
const SHEETS: readonly Surface[] = [...INTERRUPTIVE,"S4"];
const HOUR = 3_600_000, DAY = 24 * HOUR;
export interface UpsellEvent { id: string; surface: Surface|null; action: UpsellAction; at: string|Date; cycle: string|null }
interface Purchase { platform: string; external_key: string; product: string; state: string; expires_at: string|Date; event_at: string|Date; upsell_renewals: number; upsell_paid: boolean }
export interface ScheduleSnapshot {
  consent: boolean; created: number; priced: number; membership: MembershipAllowance; entitlement: Entitlement;
  purchases: Purchase[]; events: UpsellEvent[];
}
const time = (v: string|Date|null) => v === null ? 0 : new Date(v).getTime();
const stamp = (v: string|Date|null) => v === null ? null : new Date(v).toISOString();

/** Explicit projection: only consent, membership, successful kept research and this account's surface history. */
export async function scheduleSnapshot(db: Db, userId: string, membership: MembershipAllowance): Promise<ScheduleSnapshot> {
  const events = (await db.query<UpsellEvent>("select id,surface,action,at,cycle from membership_upsell_events where user_id=$1 order by id limit 10000", [userId])).rows;
  const user = (await db.query<{created_at:string|Date;ai_consent_version:number}>("select created_at,ai_consent_version from users where id=$1", [userId])).rows[0];
  const entitlement = (await db.query<Entitlement>("select user_id,state,platform,product,original_transaction_id,expires_at,trial_started_at,trial_ends_at,cancel_at_period_end from entitlements where user_id=$1", [userId])).rows[0]!;
  const purchases = (await db.query<Purchase>("select platform,external_key,product,state,expires_at,event_at,upsell_renewals,upsell_paid from entitlement_purchases where user_id=$1", [userId])).rows;
  const priced = Number((await db.query<{n:string}>(`select count(distinct r.id) as n from wishes w join agent_runs r
    on r.user_id=w.user_id and r.id::text=w.details->'agent'->>'runId'
    where w.user_id=$1 and r.status='done' and case when jsonb_typeof(r.result->'options')='array' then jsonb_array_length(r.result->'options')>0 else false end`, [userId])).rows[0]!.n);
  return {consent:accepted(user?.ai_consent_version),created:time(user?.created_at??null),priced,membership,entitlement,purchases,events};
}

export function surfaceCycle(s: ScheduleSnapshot, surface: Surface): string|null {
  if (surface === "S17") {
    if (s.membership.tier === "trial") return s.entitlement.trial_started_at ? `trial:${stamp(s.entitlement.trial_started_at)}` : null;
    if (s.membership.tier !== "member") return null;
    const purchase = s.purchases.filter(p => ["active","grace"].includes(p.state) && p.platform === s.entitlement.platform)
      .sort((a,b) => time(b.event_at)-time(a.event_at))[0];
    return purchase ? `purchase:${purchase.platform}:${purchase.external_key}` : null;
  }
  if (surface === "S11" || surface === "S12") return stamp(s.entitlement.trial_started_at);
  if (surface === "S13") {
    const ends = s.purchases.filter(p => p.upsell_paid || p.state==="active" || p.state==="grace").map(p => p.state === "revoked" ? Math.min(time(p.expires_at),time(p.event_at)) : time(p.expires_at));
    return ends.length ? new Date(Math.max(...ends)).toISOString() : null;
  }
  return null;
}

/** Pure server policy. A missing prerequisite only removes a surface; it never invents a reason to sell. */
export function eligibleSurfaces(s: ScheduleSnapshot, now: number, available: boolean): Surface[] {
  if (!s.consent || !available || !s.entitlement || s.events.length >= 10000) return [];
  const events = s.events.filter(e => time(e.at) <= now);
  const recent = (surface: Surface, window: number, actions: UpsellAction[] = ["shown"]) => events.some(e => e.surface === surface && actions.includes(e.action) && time(e.at) > now-window);
  const seen = (surface: Surface, cycle?: string|null) => events.some(e => e.surface === surface && e.action === "shown" && (cycle === undefined || e.cycle === cycle));
  const paid = s.membership.tier !== "free";
  const shownSheets = events.filter(e => e.action === "shown" && e.surface && INTERRUPTIVE.includes(e.surface));
  const sheetAllowed = !shownSheets.some(e => time(e.at)>now-DAY) && shownSheets.filter(e => time(e.at)>now-7*DAY).length<2;
  const opens = events.filter(e => e.action === "app_open");
  const onOpen = opens.some(e => time(e.at)>now-5*60_000);
  const lastReset = Math.max(0,...events.filter(e => e.action === "opened" || e.action === "converted").map(e => time(e.at)));
  const dismissals = events.filter(e => e.surface === "S7" && e.action === "dismissed" && time(e.at)>lastReset).sort((a,b)=>time(a.at)-time(b.at));
  const lastDismissal = time(dismissals.at(-1)?.at??null);
  const backoff = dismissals.length>=4 ? 90*DAY : dismissals.length>=2 ? 30*DAY : 7*DAY;
  const weekly = !recent("S7",7*DAY) && (!dismissals.length || now-lastDismissal>=backoff);
  const trialEnd = time(s.entitlement.trial_ends_at);
  const lapse = surfaceCycle(s,"S13");
  const month = new Date(now).toISOString().slice(0,7);
  return SURFACES.filter(surface => {
    if (paid && !(["S11","S15","S16","S17"] as Surface[]).includes(surface)) return false;
    if (INTERRUPTIVE.includes(surface) && !sheetAllowed) return false;
    switch(surface) {
      case "S1": return s.priced>=1 && !seen("S1");
      case "S3": return s.membership.allowances.hunt.left===1 && !events.some(e => e.surface==="S3" && e.action==="shown" && new Date(e.at).toISOString().slice(0,7)===month);
      case "S5": return s.priced>=2 && !recent("S5",72*HOUR) && !events.some(e => ((e.surface && SHEETS.includes(e.surface) && e.action==="shown") || e.action==="opened") && time(e.at)>now-DAY);
      case "S7": return onOpen && opens.length>=3 && now-s.created>=48*HOUR && weekly;
      case "S10": return s.membership.allowances.pick.left===0 && !recent("S10",DAY,["shown","dismissed"]);
      case "S11": return s.membership.tier==="trial" && trialEnd>now && trialEnd-now<=2*DAY;
      case "S12": return onOpen && s.membership.tier==="free" && trialEnd>0 && trialEnd<=now && !seen("S12",surfaceCycle(s,"S12"));
      case "S13": return onOpen && s.membership.tier==="free" && lapse!==null && now-time(lapse)>=30*DAY && !seen("S13",lapse);
      case "S15": return s.membership.tier==="member" && s.purchases.some(p => p.product===PRODUCTS.monthly && p.state==="active" && time(p.expires_at)>now && p.upsell_renewals>=2) && !seen("S15");
      case "S16": return s.membership.state==="grace";
      case "S17": {
        const cycle = surfaceCycle(s,"S17");
        return paid && cycle !== null && !events.some(e => e.surface === "S17" && ["shown","opened"].includes(e.action) && e.cycle === cycle);
      }
      default: return true;
    }
  });
}

export async function recordUpsell(db: Db, userId: string, s: ScheduleSnapshot, surface: Surface|null, action: UpsellAction, now: number, available: boolean): Promise<string> {
  // S4/S8 can be opened as allowance/account information, even when no sales are available.
  const information=action==="opened" && (surface==="S4" || surface==="S8");
  if (!s.consent || (!available && !information)) return "unavailable";
  const allowed = eligibleSurfaces(s,now,available);
  if (surface === "S17" && ["shown","opened"].includes(action) && !allowed.includes("S17")) return "ineligible";
  // 'opened' is the user-initiated display acknowledgement; do not also send 'shown'. G1/G2/G7 still apply.
  if (action === "opened") {
    const paidOpened=information || (surface==="S11"&&s.membership.tier==="trial") ||
      (surface==="S15"&&s.membership.tier==="member"&&s.purchases.some(p=>p.product===PRODUCTS.monthly&&p.state==="active"&&time(p.expires_at)>now)) ||
      (surface==="S16"&&s.membership.state==="grace") || (surface==="S17"&&allowed.includes("S17"));
    if (s.membership.tier !== "free" && !paidOpened) return "ineligible";
  } else if (action === "shown" && !allowed.includes(surface!)) return "ineligible";
  if (action === "dismissed" || action === "converted") {
    const display=s.events.filter(e => e.surface===surface && ["shown","opened"].includes(e.action) && time(e.at)>now-DAY && time(e.at)<=now).at(-1);
    if(!display)return "ineligible";
    if(s.events.some(e => e.surface===surface && e.action===action && BigInt(e.id)>BigInt(display.id)))return "duplicate";
  }
  const revision = s.events.at(-1)?.id??"0";
  return (await db.query<{result:string}>("select membership_record_upsell($1,$2,$3,$4,$5,$6,$7) as result",[userId,surface,action,new Date(now).toISOString(),surface?surfaceCycle(s,surface):null,revision,s.membership.tier])).rows[0]!.result;
}
