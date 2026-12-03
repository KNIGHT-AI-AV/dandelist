import { randomUUID } from "node:crypto";
import type { Db } from "../db";
import { MEMBERSHIP_PRICES, PRODUCTS, type EntitlementState } from "../entitlements";
import { STRIPE_VERSION, StripeError, type StripeTransport, verifyStripeSignature } from "./stripe-rest";

export type WebPlan = "monthly" | "yearly";
export const BILLING_TERMS_VERSION = "dandelist-membership-2026-11-28";
export interface StripeSettings { monthlyPrice: string; yearlyPrice?: string; portalConfiguration: string; managedPayments?: boolean; webOrigin: string; webhookSecret: string }
interface Price { id: string; active: boolean; currency: string; unit_amount: number; recurring?: { interval: string; interval_count: number }; type: string }
interface Subscription {
  id: string; customer: string | { id: string }; status: string; cancel_at_period_end: boolean; ended_at?: number | null;
  metadata?: { user_id?: string };
  items: { data: { price: Price; current_period_start: number; current_period_end: number; quantity: number }[]; has_more?: boolean };
}
interface Session { id: string; url: string; expires_at: number; status?: string; customer?: string; subscription?: string; client_reference_id?: string }
interface CustomerRow {
  user_id: string; customer_id: string | null; creation_key: string; creation_started_at: string | Date | null;
  lease_token: string;
  deleting: boolean; checkout_key: string | null; checkout_started_at: string | Date | null; checkout_plan: WebPlan | null;
  checkout_id: string | null; checkout_url: string | null; checkout_expires_at: string | Date | null;
}
export class BillingRefusal extends Error {
  constructor(readonly code: "already_member" | "billing_busy" | "billing_unavailable" | "no_customer" | "ai_unavailable", readonly platform?: string) { super(code); }
}
const id = (value: unknown): string | undefined => typeof value === "string" ? value : value && typeof value === "object" && "id" in value && typeof value.id === "string" ? value.id : undefined;
const seconds = (value: number) => { if (!Number.isSafeInteger(value) || value <= 0) throw new Error("stripe_period"); return new Date(value * 1000); };

/** All ownership comes from the server map. Provider I/O is injected and never runs on flag-off paths. */
export class StripeBilling {
  constructor(readonly db: Db, readonly transport: StripeTransport, readonly settings: StripeSettings, readonly enabled: boolean) {}
  private on() { if (!this.enabled) throw new BillingRefusal("billing_unavailable"); }
  private priceId(plan: WebPlan) { return plan === "monthly" ? this.settings.monthlyPrice : this.settings.yearlyPrice; }
  private validatePrice(price: Price, plan: WebPlan, checkout = false) {
    if (price.id !== this.priceId(plan) || (checkout && !price.active) || price.type !== "recurring" || price.currency !== "usd" ||
      price.unit_amount !== (plan === "monthly" ? MEMBERSHIP_PRICES.monthlyUsdCents : MEMBERSHIP_PRICES.annualUsdCents) ||
      price.recurring?.interval !== (plan === "monthly" ? "month" : "year") || price.recurring.interval_count !== 1) throw new Error("stripe_price_configuration");
  }
  /** Database lease serializes instances; durable Stripe idempotency keys survive process crashes. */
  private async locked<T>(userId: string, work: (row: CustomerRow) => Promise<T>): Promise<T> {
    this.on();
    await this.db.query("insert into billing_customers(user_id) values($1) on conflict do nothing", [userId]);
    const token = randomUUID();
    for (let attempt = 0; attempt < 200; attempt++) {
      const row = (await this.db.query<CustomerRow>(`update billing_customers set lease_token=$2,lease_until=clock_timestamp()+interval '2 minutes'
        where user_id=$1 and not deleting and (lease_until is null or lease_until<clock_timestamp()) returning *`, [userId, token])).rows[0];
      if (row) {
        try { return await work(row); }
        finally { await this.db.query("update billing_customers set lease_token=null,lease_until=null where user_id=$1 and lease_token=$2", [userId, token]); }
      }
      if (!(await this.db.query("select 1 from billing_customers where user_id=$1 and not deleting", [userId])).rows.length) throw new BillingRefusal("billing_unavailable");
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new BillingRefusal("billing_busy");
  }
  private async customer(row: CustomerRow) {
    if (row.customer_id) return row.customer_id;
    // Stripe retains idempotency keys for at least 24h. Never replay an ambiguous creation beyond that bound.
    const timing = (await this.db.query<{ safe: boolean }>(`update billing_customers set creation_started_at=coalesce(creation_started_at,clock_timestamp())
      where user_id=$1 and lease_token=$2 and lease_until>clock_timestamp() and not deleting
      returning creation_started_at>clock_timestamp()-interval '23 hours' as safe`, [row.user_id, row.lease_token])).rows[0];
    if (!timing?.safe) throw new BillingRefusal("billing_unavailable");
    const created = await this.transport.request<{ id: string }>("POST", "/v1/customers", { "metadata[user_id]": row.user_id }, `customer:${row.creation_key}`);
    if (!/^cus_[a-z0-9_]+$/i.test(created.id)) throw new Error("stripe_customer");
    const saved = await this.db.query(`update billing_customers set customer_id=$2 where user_id=$1 and lease_token=$3
      and lease_until>clock_timestamp() and not deleting returning user_id`, [row.user_id, created.id, row.lease_token]);
    if (!saved.rows.length) throw new BillingRefusal("billing_busy");
    return created.id;
  }
  private async assertLease(row: CustomerRow) {
    if (!(await this.db.query(`select 1 from billing_customers where user_id=$1 and lease_token=$2
      and lease_until>clock_timestamp() and not deleting`, [row.user_id, row.lease_token])).rows.length) throw new BillingRefusal("billing_busy");
  }
  async checkout(userId: string, plan: WebPlan, available?: () => boolean | Promise<boolean>): Promise<{ url: string }> {
    if (plan !== "monthly") throw new BillingRefusal("billing_unavailable");
    const priceId = this.settings.monthlyPrice;
    const checkSales = async () => {
      if (available && !await available()) throw new BillingRefusal("ai_unavailable");
    };
    return this.locked(userId, async row => {
      const member = (await this.db.query<{ platform: string }>(`select platform from entitlement_purchases where user_id=$1
        and state in ('active','grace','trialing') and expires_at>clock_timestamp() limit 1`, [userId])).rows[0];
      if (member) throw new BillingRefusal("already_member", member.platform);
      if (row.checkout_id) {
        const old = await this.transport.request<Session>("GET", `/v1/checkout/sessions/${row.checkout_id}`);
        if (old.status === "complete") {
          // A completed session is not a permanent ban on resubscribing after a paid membership lapses.
          if (!old.subscription) throw new BillingRefusal("billing_busy");
          const previous = await this.subscription(old.subscription);
          if (!["canceled", "unpaid", "incomplete_expired"].includes(previous.status) && !previous.ended_at) throw new BillingRefusal("already_member", "web");
        }
        if (old.status === "open") {
          if (row.checkout_plan !== plan) throw new BillingRefusal("billing_busy");
          await checkSales();
          return { url: old.url };
        }
        if (old.status !== "expired" && old.status !== "complete") throw new BillingRefusal("billing_unavailable");
        const cleared = await this.db.query(`update billing_customers set checkout_key=null,checkout_started_at=null,checkout_id=null where user_id=$1
          and lease_token=$2 and lease_until>clock_timestamp() and not deleting returning user_id`, [userId, row.lease_token]);
        if (!cleared.rows.length) throw new BillingRefusal("billing_busy");
        row.checkout_key = null;
      }
      const price = await this.transport.request<Price>("GET", `/v1/prices/${priceId}`);
      this.validatePrice(price, plan, true);
      await checkSales();
      await this.assertLease(row);
      const customer = await this.customer(row);
      // Make the final check after provider lookups and before allocating a durable checkout attempt.
      await checkSales();
      const attempt = (await this.db.query<{ checkout_key: string; safe: boolean; checkout_plan: WebPlan }>(`update billing_customers
        set checkout_key=coalesce(checkout_key,gen_random_uuid()),checkout_started_at=coalesce(checkout_started_at,clock_timestamp()),
          checkout_plan=case when checkout_key is null then $2 else checkout_plan end
        where user_id=$1 and lease_token=$3 and lease_until>clock_timestamp() and not deleting
        returning checkout_key,checkout_plan,checkout_started_at>clock_timestamp()-interval '23 hours' as safe`, [userId, plan, row.lease_token])).rows[0];
      if (!attempt?.safe || attempt.checkout_plan !== plan) throw new BillingRefusal("billing_unavailable");
      await this.db.query(`insert into billing_purchase_consents(id,subject,terms_version,plan,amount_cents,currency)
        values($1,$2,$3,$4,$5,'usd') on conflict(id) do nothing`, [attempt.checkout_key, userId, BILLING_TERMS_VERSION, plan, price.unit_amount]);
      await this.assertLease(row);
      const session = await this.transport.request<Session>("POST", "/v1/checkout/sessions", {
        mode: "subscription", customer, client_reference_id: userId, "metadata[user_id]": userId,
        "metadata[terms_version]": BILLING_TERMS_VERSION, "subscription_data[metadata][user_id]": userId,
        "line_items[0][price]": priceId, "line_items[0][quantity]": "1",
        success_url: `${this.settings.webOrigin}/membership/return?checkout=success`,
        cancel_url: `${this.settings.webOrigin}/membership/return?checkout=cancel`,
        // Eight random letters derived from the durable random attempt ID; stable across idempotent retries.
        integration_identifier: "dandelist_web_" + [...attempt.checkout_key.replaceAll("-", "").slice(0, 8)].map(c => String.fromCharCode(97 + parseInt(c, 16))).join(""),
        ...(this.settings.managedPayments ? { "managed_payments[enabled]": "true" } : {}),
      }, `checkout:${attempt.checkout_key}`);
      if (!/^cs_[a-z0-9_]+$/i.test(session.id) || !session.url?.startsWith("https://checkout.stripe.com/")) throw new Error("stripe_checkout");
      const saved = await this.db.query(`update billing_customers set checkout_id=$2,checkout_url=$3,checkout_expires_at=$4
        where user_id=$1 and lease_token=$5 and lease_until>clock_timestamp() and not deleting returning user_id`, [userId, session.id, session.url, seconds(session.expires_at).toISOString(), row.lease_token]);
      if (!saved.rows.length) throw new BillingRefusal("billing_unavailable");
      return { url: session.url };
    });
  }
  async portal(userId: string): Promise<{ url: string }> {
    this.on();
    const customer = (await this.db.query<{ customer_id: string }>("select customer_id from billing_customers where user_id=$1 and not deleting", [userId])).rows[0]?.customer_id;
    if (!customer) throw new BillingRefusal("no_customer");
    const session = await this.transport.request<{ url: string }>("POST", "/v1/billing_portal/sessions", { customer, return_url: `${this.settings.webOrigin}/membership/return`, configuration: this.settings.portalConfiguration });
    return { url: session.url };
  }
  private async subscription(subId: string) {
    if (!/^sub_[a-z0-9_]+$/i.test(subId)) throw new Error("stripe_subscription");
    return this.transport.request<Subscription>("GET", `/v1/subscriptions/${subId}`);
  }
  private async apply(eventId: string, eventAt: number, sub: Subscription, override?: EntitlementState) {
    const mapping = (await this.db.query<{ user_id: string; deleting: boolean }>("select b.user_id,b.deleting from billing_customers b join users u on u.id=b.user_id where b.customer_id=$1", [id(sub.customer)])).rows[0];
    // This Stripe account also sells other products. An expired/deleting customer map still binds Dandelist;
    // so does a previously verified subscription (including the minimal post-deletion cancellation queue).
    const lines = sub.items?.data;
    const dandelistPrice = Array.isArray(lines) && lines.some(line =>
      line.price?.id === this.settings.monthlyPrice || (!!this.settings.yearlyPrice && line.price?.id === this.settings.yearlyPrice));
    const known = !mapping && (await this.db.query(`select 1 from entitlement_purchases where platform='web' and external_key=$1
      union all select 1 from billing_pending_cancellations where subscription_id=$1 limit 1`, [sub.id])).rows.length > 0;
    if (!mapping && !known && !dandelistPrice && Array.isArray(lines) && !sub.items.has_more && lines.every(line => typeof line.price?.id === "string")) return false;
    const userId = mapping?.deleting ? undefined : mapping?.user_id;
    if (!/^sub_[a-z0-9_]+$/i.test(sub.id) || sub.items.has_more || sub.items.data.length !== 1) throw new Error("stripe_subscription_shape");
    const line = sub.items.data[0]!;
    const plan = line.price.id === this.settings.monthlyPrice ? "monthly" : line.price.id === this.settings.yearlyPrice ? "yearly" : undefined;
    if (!plan || line.quantity !== 1) throw new Error("stripe_subscription_price");
    this.validatePrice(line.price, plan);
    const end = seconds(line.current_period_end), start = seconds(line.current_period_start);
    if (end <= start) throw new Error("stripe_subscription_period");
    // A Checkout may finish while deletion is in progress. Queue its verified membership ID for the later sweep.
    if (!userId) {
      if (["active", "past_due", "incomplete", "trialing"].includes(sub.status)) {
        await this.db.query("insert into billing_pending_cancellations(subscription_id)values($1)on conflict do nothing", [sub.id]);
      }
      return false;
    }
    if (sub.metadata?.user_id && sub.metadata.user_id !== userId) throw new Error("stripe_binding");
    const terminal = !!sub.ended_at || ["canceled", "unpaid", "incomplete_expired", "paused"].includes(sub.status);
    let state: EntitlementState = terminal ? "expired" : sub.status === "active" ? "active" : sub.status === "past_due" ? "grace" : "none";
    if (override === "revoked") state = "revoked";
    else if (override && !terminal && ["active", "past_due"].includes(sub.status)) state = override;
    // No Stripe trial is granted. Unknown/incomplete states never confer paid access.
    return !!(await this.db.query<{ applied: boolean }>("select billing_apply_stripe_event($1,$2,$3,$4,$5,$6,$7,$8) as applied",
      [userId, sub.id, eventId, plan === "monthly" ? PRODUCTS.monthly : PRODUCTS.annual, state, end.toISOString(), seconds(eventAt).toISOString(), sub.cancel_at_period_end])).rows[0]?.applied;
  }
  async webhook(raw: Uint8Array, signature: string, nowMs: number): Promise<void> {
    this.on(); verifyStripeSignature(raw, signature, this.settings.webhookSecret, nowMs);
    const event = JSON.parse(Buffer.from(raw).toString("utf8")) as { id: string; type: string; created: number; api_version: string; data: { object: Record<string, unknown> } };
    const supported = ["checkout.session.completed", "customer.subscription.created", "customer.subscription.updated", "customer.subscription.deleted", "invoice.paid", "invoice.payment_failed", "charge.refunded"];
    if (!supported.includes(event.type)) return;
    if (!/^evt_[a-z0-9_]+$/i.test(event.id) || event.api_version !== STRIPE_VERSION || !event.data?.object || seconds(event.created).getTime() > nowMs + 300_000) throw new Error("stripe_event");
    if ((await this.db.query("select 1 from entitlement_events where platform='web' and event_id=$1", [event.id])).rows.length) return;
    const obj = event.data.object;
    if (event.type.startsWith("customer.subscription.")) {
      await this.apply(event.id, event.created, obj as unknown as Subscription, event.type === "customer.subscription.deleted" ? "expired" : undefined); return;
    }
    let subId: string | undefined;
    let override: EntitlementState | undefined;
    if (event.type === "checkout.session.completed") {
      if (obj.mode !== "subscription") return;
      subId = id(obj.subscription);
      const owner = (await this.db.query<{ user_id: string; checkout_id: string }>("select user_id,checkout_id from billing_customers where customer_id=$1", [id(obj.customer)])).rows[0];
      if (owner && (obj.client_reference_id !== owner.user_id || obj.id !== owner.checkout_id)) throw new Error("stripe_checkout_binding");
    } else if (event.type === "charge.refunded") {
      if (obj.refunded !== true || !Number.isSafeInteger(obj.amount) || Number(obj.amount) <= 0 || obj.amount_refunded !== obj.amount) return;
      const intent = id(obj.payment_intent);
      if (!intent) return;
      // Endive removed charge.invoice: traverse InvoicePayment -> Invoice -> Subscription.
      const payments = await this.transport.request<{ data: { invoice: string }[]; has_more: boolean }>("GET", "/v1/invoice_payments", { "payment[type]": "payment_intent", "payment[payment_intent]": intent, limit: "100" });
      if (payments.has_more || payments.data.length > 1) throw new Error("stripe_refund_ambiguous");
      if (!payments.data.length) return;
      const invoice = await this.transport.request<{ customer: string; parent?: { subscription_details?: { subscription?: string } } }>("GET", `/v1/invoices/${payments.data[0]!.invoice}`);
      if (id(invoice.customer) !== id(obj.customer)) throw new Error("stripe_refund_customer");
      subId = invoice.parent?.subscription_details?.subscription; override = "revoked";
    } else {
      const parent = obj.parent as { subscription_details?: { subscription?: string } } | undefined;
      subId = parent?.subscription_details?.subscription;
      override = event.type === "invoice.paid" ? "active" : "grace";
    }
    if (!subId) return;
    const sub = await this.subscription(subId);
    if (id(sub.customer) !== id(obj.customer)) throw new Error("stripe_customer_binding");
    await this.apply(event.id, event.created, sub, override);
  }
  /** Queue first, attempt before deleting account rows. Provider failure leaves only subscription IDs. */
  async prepareDeletion(userId: string): Promise<void> {
    this.on();
    await this.db.query("update billing_customers set deleting=true where user_id=$1", [userId]);
    const queued = await this.db.query<{ subscription_id: string }>(`insert into billing_pending_cancellations(subscription_id)
      select external_key from entitlement_purchases where user_id=$1 and platform='web'
      on conflict do nothing returning subscription_id`, [userId]);
    for (const row of queued.rows) await this.cancel(row.subscription_id);
  }
  private async cancel(subscriptionId: string): Promise<boolean> {
    try {
      await this.transport.request("DELETE", `/v1/subscriptions/${subscriptionId}`, { invoice_now: "false", prorate: "false" });
    } catch (error) {
      // An already-absent subscription is also cancelled. No provider details are retained.
      if (!(error instanceof StripeError && error.status === 404)) {
        try { if ((await this.subscription(subscriptionId)).status !== "canceled") return false; }
        catch { return false; }
      }
    }
    await this.db.query("delete from billing_pending_cancellations where subscription_id=$1", [subscriptionId]);
    return true;
  }
  async retryCancellations(): Promise<{ remaining: number }> {
    this.on();
    const pending = await this.db.query<{ subscription_id: string }>("select subscription_id from billing_pending_cancellations order by subscription_id limit 100");
    for (const row of pending.rows) await this.cancel(row.subscription_id);
    return { remaining: Number((await this.db.query<{ n: string }>("select count(*) as n from billing_pending_cancellations")).rows[0]!.n) };
  }
}
