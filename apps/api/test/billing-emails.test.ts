import { PGlite } from "@electric-sql/pglite";
import { beforeAll, beforeEach, afterAll, expect, it, vi } from "vitest";
import { migrate, type Db } from "../src/db";
import { BillingEmails } from "../src/billing/emails";
import { MEMBERSHIP_EMAIL_COPY } from "../src/billing/email-copy";
import { EntitlementService, PRODUCTS } from "../src/entitlements";
import { resendMailer } from "../src/mailer";
import { billingJobRoutes } from "../src/billing/notifications";

let lite: PGlite, db: Db, user: string, emails: BillingEmails, at: Date, fail: boolean;
const sent: { to: string; subject: string; text: string; key: string }[] = [];
const mailer = { sendCode: async () => {}, sendMembership: async (to: string, mail: { subject: string; text: string; key: string }) => { if (fail) throw Error("synthetic provider failure"); sent.push({ to, ...mail }); } };
beforeAll(async () => { lite = new PGlite(); db = { query: (q, p) => lite.query(q, p) as never, exec: s => lite.exec(s) }; await migrate(db); });
afterAll(async () => { await lite.close(); });
beforeEach(async () => {
  await db.exec("truncate users cascade"); at = new Date(); sent.length = 0; fail = false;
  user = (await db.query<{ id: string }>("insert into users(email)values('email@fixture.invalid')returning id")).rows[0]!.id;
  emails = new BillingEmails(db, mailer, true);
});
async function trial(hours: number, platform = "web") {
  await db.query(`insert into entitlements(user_id,state,trial_platform,trial_started_at,trial_ends_at)
    values($1,'trialing',$2,$3::timestamptz+($4::text||' hours')::interval-interval '14 days',$3::timestamptz+($4::text||' hours')::interval)`, [user, platform, at.toISOString(), hours]);
}
async function annual(days: number, platform = "web", cancel = false, state = "active", product: string = PRODUCTS.annual) {
  await db.query(`insert into entitlement_purchases(platform,external_key,user_id,original_transaction_id,product,state,expires_at,event_at,cancel_at_period_end)
    values($1,'sub_mail',$2,'sub_mail',$3,$4,$5::timestamptz+($6::text||' days')::interval,$5,$7)`, [platform, user, product, state, at.toISOString(), days, cancel]);
}
it("email sweep sends trial-ending once across concurrent runs and restarts", async () => {
  await trial(48); await expect(Promise.all([emails.sweep(at), new BillingEmails(db, mailer, true).sweep(at), emails.sweep(at)])).resolves.toBeDefined();
  expect(sent).toHaveLength(1); expect(sent[0]).toMatchObject({ to: "email@fixture.invalid", subject: MEMBERSHIP_EMAIL_COPY.trial_ending.subject });
  expect(sent[0]?.text).toContain("Nothing will be charged."); expect((await db.query("select outcome from billing_email_events")).rows).toEqual([{ outcome: "sent" }]);
});
it.each([24, 48.01, 72])("trial-ending is outside its timing window at %s hours", async hours => {
  await trial(hours); expect(await emails.sweep(at)).toEqual({ sent: 0 }); expect(sent).toHaveLength(0);
});
it.each([0, -23.99])("trial-ended sends once within the day after expiry: %s", async hours => {
  await trial(hours); await emails.sweep(at); await emails.sweep(at);
  expect(sent).toHaveLength(1); expect(sent[0]?.subject).toBe(MEMBERSHIP_EMAIL_COPY.trial_ended.subject);
});
it.each([-24, -48])("old trial endings are skipped: %s hours", async hours => { await trial(hours); expect(await emails.sweep(at)).toEqual({ sent: 0 }); });
it("each trial notice has a distinct durable event identity", async () => {
  await trial(48); await emails.sweep(at); await emails.sweep(new Date(at.getTime() + 48 * 3600000));
  expect(sent.map(m => m.subject)).toEqual([MEMBERSHIP_EMAIL_COPY.trial_ending.subject, MEMBERSHIP_EMAIL_COPY.trial_ended.subject]);
  expect((await db.query("select * from billing_email_events")).rows).toHaveLength(2);
});
it.each(["ios", "web-paid", "android-paid"])("no misleading no-card trial notices for %s", async mode => {
  await trial(48, mode === "ios" ? "ios" : mode.startsWith("android") ? "android" : "web");
  if (mode !== "ios") await annual(40);
  expect(await emails.sweep(at)).toEqual({ sent: 0 });
});
it.each([15, 20, 30])("yearly renewal reminder is once ahead of renewal at %s days", async days => {
  await annual(days); await emails.sweep(at); await emails.sweep(at);
  expect(sent).toHaveLength(1); expect(sent[0]?.subject).toBe(MEMBERSHIP_EMAIL_COPY.yearly_renewal.subject); expect(sent[0]?.text).toContain("$59.99 USD for one year");
});
it.each([14.99, 30.01])("yearly renewal outside window: %s days", async days => { await annual(days); expect(await emails.sweep(at)).toEqual({ sent: 0 }); });
it.each(["ios", "android", "canceled", "grace", "monthly"])("yearly reminders exclude %s", async kind => {
  await annual(20, ["ios", "android"].includes(kind) ? kind : "web", kind === "canceled", kind === "grace" ? "grace" : "active", kind === "monthly" ? PRODUCTS.monthly : PRODUCTS.annual);
  expect(await emails.sweep(at)).toEqual({ sent: 0 });
});
it("a later yearly renewal gets a new event key", async () => {
  await annual(20); await emails.sweep(at);
  await db.exec("update entitlement_purchases set expires_at=expires_at+interval '1 year'");
  await emails.sweep(new Date(at.getTime() + 365 * 86400000)); expect(sent).toHaveLength(2);
});
it("flag off sends nothing and performs no database work", async () => {
  const query = vi.fn(async () => { throw Error("unexpected DB"); }); const off = new BillingEmails({ query, exec: async () => {} }, mailer, false);
  await expect(off.sweep(at)).resolves.toEqual({ sent: 0 });
  await expect(off.priceNotice({ noticeId: "fixture_notice", effectiveAt: new Date(at.getTime() + 10 * 86400000).toISOString(), amountCents: 1099, currency: "usd", plan: "yearly" }, at)).resolves.toEqual({ sent: 0 });
  expect(query).not.toHaveBeenCalled(); expect(sent).toHaveLength(0);
});
it("price notice is operator-triggered, deduped, plan-targeted and changes no subscription", async () => {
  await annual(20); expect(await emails.sweep(at)).toEqual({ sent: 1 }); sent.length = 0;
  const notice = { noticeId: "fixture_notice", effectiveAt: new Date(at.getTime() + 10 * 86400000).toISOString(), amountCents: 6999, currency: "usd" as const, plan: "yearly" as const };
  expect(await emails.priceNotice(notice, at)).toEqual({ sent: 1 }); expect(await emails.priceNotice(notice, at)).toEqual({ sent: 0 });
  expect(sent[0]?.subject).toBe(MEMBERSHIP_EMAIL_COPY.price_change.subject); expect(sent[0]?.text).toContain("$69.99 USD per year");
  expect((await db.query("select state from entitlement_purchases")).rows).toEqual([{ state: "active" }]);
  expect(await emails.priceNotice({ ...notice, noticeId: "another_notice", plan: "monthly" }, at)).toEqual({ sent: 0 });
});
it.each([6.99, 30.01])("price notice outside 7-30 days is rejected: %s", async days => {
  await expect(emails.priceNotice({ noticeId: "fixture_notice", effectiveAt: new Date(at.getTime() + days * 86400000).toISOString(), amountCents: 999, currency: "usd", plan: "monthly" }, at)).rejects.toThrow("price_notice_invalid");
  expect(sent).toHaveLength(0);
});
it("ambiguous mail failure stays durable and is never sent twice", async () => {
  await trial(48); fail = true; await emails.sweep(at); fail = false; await emails.sweep(at);
  expect(sent).toHaveLength(0); expect((await db.query("select outcome from billing_email_events")).rows).toEqual([{ outcome: "failed" }]);
});
it("Resend membership messages use the existing mailer and provider dedupe header", async () => {
  const fetcher = vi.fn(async () => Response.json({ id: "synthetic" }));
  await resendMailer("synthetic-never-sent", "fixture@fixture.invalid", fetcher).sendMembership!("email@fixture.invalid", { subject: "synthetic", text: "synthetic", key: "synthetic-key" });
  const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
  expect(url).toBe("https://api.resend.com/emails"); expect(init.headers).toMatchObject({ "Idempotency-Key": "synthetic-key" });
  const sentBody = JSON.parse(String(init.body));
  expect(sentBody).toMatchObject({ from: "fixture@fixture.invalid", to: ["email@fixture.invalid"], subject: "synthetic" });
  expect(sentBody.text).toContain("synthetic"); expect(sentBody.html).toContain("Dandelist"); expect(sentBody.reply_to).toBeUndefined();
});
it("internal sweep and price notice require a separate protected bearer and are idempotent", async () => {
  await trial(48); const secret = "fixture-internal-token-over-32-characters";
  const retryCancellations = vi.fn(async () => ({ remaining: 0 }));
  const routes = billingJobRoutes({ enabled: true, apple: false, google: false, service: new EntitlementService(db, { enabled: true }), stripe: { retryCancellations } as never }, { token: secret, emails }, () => at);
  const request = (path: string, auth?: string, body?: unknown) => routes.request(path, { method: "POST", headers: auth ? { Authorization: auth, "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
  expect((await request("/sweep")).status).toBe(404); expect((await request("/sweep", "Bearer user-jwt")).status).toBe(404); expect(retryCancellations).not.toHaveBeenCalled();
  expect((await request("/sweep", `Bearer ${secret}`)).status).toBe(200); expect((await request("/sweep", `Bearer ${secret}`)).status).toBe(200);
  expect(sent).toHaveLength(1); expect(retryCancellations).toHaveBeenCalledTimes(2);
  expect((await request("/price-notice", `Bearer ${secret}`, { noticeId: "bad" })).status).toBe(400);
});
