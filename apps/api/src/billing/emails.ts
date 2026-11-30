import type { Db } from "../db";
import type { Mailer } from "../mailer";
import { PRODUCTS } from "../entitlements";
import { MEMBERSHIP_EMAIL_COPY, membershipPriceText } from "./email-copy";

type Kind = keyof typeof MEMBERSHIP_EMAIL_COPY;
export interface PriceNotice { noticeId: string; effectiveAt: string; plan: "monthly" | "yearly"; amountCents: number; currency: "usd" }
interface Due { user_id: string; email: string; event_key: string; kind: Kind; date: string | Date }

/** At-most-once provider attempt: claim is durable before send, including concurrent sweep instances. */
export class BillingEmails {
  constructor(private db: Db, private mailer: Mailer, private enabled: boolean) {}
  private async deliver(rows: Due[], price?: string): Promise<number> {
    let sent = 0;
    for (const row of rows) {
      const claim = await this.db.query(`insert into billing_email_events(user_id,event_key,kind) values($1,$2,$3)
        on conflict do nothing returning user_id`, [row.user_id, row.event_key, row.kind]);
      if (!claim.rows.length) continue;
      try {
        if (!this.mailer.sendMembership) throw new Error("membership_mailer_missing");
        const copy = MEMBERSHIP_EMAIL_COPY[row.kind];
        await this.mailer.sendMembership(row.email, { subject: copy.subject, text: copy.body(readableDate(row.date), price ?? ""), key: `membership:${row.user_id}:${row.event_key}` });
        await this.db.query("update billing_email_events set outcome='sent' where user_id=$1 and event_key=$2", [row.user_id, row.event_key]);
        sent++;
      } catch {
        await this.db.query("update billing_email_events set outcome='failed' where user_id=$1 and event_key=$2", [row.user_id, row.event_key]);
      }
    }
    return sent;
  }
  async sweep(at: Date): Promise<{ sent: number }> {
    if (!this.enabled) return { sent: 0 };
    // No-card trials only. A paid member never receives a notice claiming they reverted to free.
    const trials = await this.db.query<Due>(`select e.user_id,u.email,
      case when e.trial_ends_at>$1 then 'trial_ending' else 'trial_ended' end as kind,
      (case when e.trial_ends_at>$1 then 'trial_ending:' else 'trial_ended:' end)||extract(epoch from e.trial_ends_at)::text as event_key,
      e.trial_ends_at as date from entitlements e join users u on u.id=e.user_id
      where e.trial_platform in ('web','android') and
        ((e.trial_ends_at>$1::timestamptz+interval '1 day' and e.trial_ends_at<=$1::timestamptz+interval '2 days')
          or (e.trial_ends_at<=$1 and e.trial_ends_at>$1::timestamptz-interval '1 day'))
        and not exists(select 1 from entitlement_purchases p where p.user_id=e.user_id and p.state in ('active','grace','trialing') and p.expires_at>$1)
        and not exists(select 1 from billing_email_events b where b.user_id=e.user_id and b.event_key=
          (case when e.trial_ends_at>$1 then 'trial_ending:' else 'trial_ended:' end)||extract(epoch from e.trial_ends_at)::text)
      order by e.user_id limit 1000`, [at.toISOString()]);
    const annual = await this.db.query<Due>(`select p.user_id,u.email,'yearly_renewal' as kind,
      'yearly_renewal:'||p.external_key||':'||extract(epoch from p.expires_at)::text as event_key,p.expires_at as date
      from entitlement_purchases p join users u on u.id=p.user_id
      where p.platform='web' and p.product=$2 and p.state='active' and not p.cancel_at_period_end
        and p.expires_at>=$1::timestamptz+interval '15 days' and p.expires_at<=$1::timestamptz+interval '30 days'
        and not exists(select 1 from billing_email_events b where b.user_id=p.user_id and b.event_key='yearly_renewal:'||p.external_key||':'||extract(epoch from p.expires_at)::text)
      order by p.user_id limit 1000`, [at.toISOString(), PRODUCTS.annual]);
    return { sent: await this.deliver([...trials.rows, ...annual.rows]) };
  }
  /** Explicit operator action only. No Stripe price/subscription mutation is made by this notice. */
  async priceNotice(notice: PriceNotice, at: Date): Promise<{ sent: number }> {
    if (!this.enabled) return { sent: 0 };
    const ahead = new Date(notice.effectiveAt).getTime() - at.getTime();
    if (!/^[a-zA-Z0-9_-]{8,80}$/.test(notice.noticeId) || !Number.isSafeInteger(notice.amountCents) || notice.amountCents <= 0 ||
      notice.currency !== "usd" || !["monthly", "yearly"].includes(notice.plan) || !Number.isFinite(ahead) || ahead < 7 * 86400000 || ahead > 30 * 86400000) throw new Error("price_notice_invalid");
    const rows = await this.db.query<Due>(`select p.user_id,u.email,'price_change' as kind,$3::text as event_key,$4::timestamptz as date
      from entitlement_purchases p join users u on u.id=p.user_id where p.platform='web' and p.product=$2
        and p.state in ('active','grace') and p.expires_at>$1 and not p.cancel_at_period_end`,
    [at.toISOString(), notice.plan === "monthly" ? PRODUCTS.monthly : PRODUCTS.annual, `price_change:${notice.noticeId}`, notice.effectiveAt]);
    return { sent: await this.deliver(rows.rows, membershipPriceText(notice.amountCents, notice.plan)) };
  }
}

/** "December 14, 2026" rather than an ISO stamp in customer email (owner, 2026-11-30: no weird formatting). */
export const readableDate = (value: string | Date) =>
  new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" }).format(new Date(value));
