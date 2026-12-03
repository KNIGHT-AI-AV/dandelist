import { PGlite } from "@electric-sql/pglite";
import { createHmac, createHash, randomUUID } from "node:crypto";
import { beforeAll, beforeEach, afterAll, expect, it, vi } from "vitest";
import { createApp } from "../src/app";
import { migrate, type Db } from "../src/db";
import { EntitlementService, PRODUCTS } from "../src/entitlements";
import { StripeBilling, BILLING_TERMS_VERSION, BillingRefusal } from "../src/billing/stripe";
import { stripeTransport, STRIPE_VERSION, StripeError, verifyStripeSignature, type StripeTransport } from "../src/billing/stripe-rest";
import { AI_CONSENT_VERSION } from "../src/consent";
import { adminDigest } from "../src/admin";
import { HAIKU_MODEL } from "@dandelist/meta";
import { signAccess } from "../src/tokens";

let lite: PGlite, db: Db, a: string, b: string, token: string, otherToken: string, app: ReturnType<typeof createApp>, billing: StripeBilling, service: EntitlementService;
let instant: number, failCancel: boolean, failCheckout: boolean, pricePatch: Record<string, unknown>;
const secret = "synthetic-webhook-secret", jwtSecret = "fixture-secret-over-32-characters-long", pepper = "fixture-pepper-over-16";
const settings = { monthlyPrice: "price_month", yearlyPrice: "price_year", portalConfiguration: "bpc_dandelist", webhookSecret: secret, webOrigin: "https://web.fixture.invalid" };
const calls: { method: string; path: string; fields: Record<string, string>; key?: string }[] = [];
const sessions = new Map<string, { id: string; url: string; status: string; expires_at: number }>();
let subscription: ReturnType<typeof sub>;
const price = (yearly = false) => ({ id: yearly ? settings.yearlyPrice : settings.monthlyPrice, active: true, type: "recurring", currency: "usd", unit_amount: yearly ? 5999 : 999, recurring: { interval: yearly ? "year" : "month", interval_count: 1 }, ...pricePatch });
function sub(patch: Record<string, unknown> = {}) {
  return { id: "sub_fixture", customer: "cus_fixture", metadata: {}, status: "active", cancel_at_period_end: false,
    items: { data: [{ price: price(), current_period_start: instant - 3600, current_period_end: instant + 30 * 86400, quantity: 1 }] }, ...patch };
}
const request: StripeTransport["request"] = async <T>(method: "GET" | "POST" | "DELETE", path: string, fields: Record<string, string> = {}, key?: string): Promise<T> => {
  calls.push({ method, path, fields, key });
  let value: unknown;
  if (path.startsWith("/v1/prices/")) value = price(path.endsWith(settings.yearlyPrice));
  else if (path === "/v1/customers") { await new Promise(resolve => setTimeout(resolve, 15)); value = { id: "cus_fixture" }; }
  else if (path === "/v1/checkout/sessions") {
    if (failCheckout) throw new StripeError(503);
    const session = sessions.get(key!) ?? { id: "cs_" + randomUUID().replaceAll("-", ""), url: "https://checkout.stripe.com/c/pay/synthetic", status: "open", expires_at: instant + 3600 };
    sessions.set(key!, session); value = session;
  } else if (path.startsWith("/v1/checkout/sessions/")) value = [...sessions.values()].find(s => s.id === path.split("/").at(-1));
  else if (path === "/v1/billing_portal/sessions") value = { url: "https://billing.stripe.com/p/session/synthetic" };
  else if (path.startsWith("/v1/subscriptions/")) {
    if (method === "DELETE" && failCancel) throw new StripeError(503);
    value = subscription;
  } else if (path === "/v1/invoice_payments") value = { data: [{ invoice: "in_fixture" }], has_more: false };
  else if (path === "/v1/invoices/in_fixture") value = invoice();
  else throw new Error("unexpected synthetic Stripe request");
  return structuredClone(value) as T;
};
const invoice = () => ({ id: "in_fixture", customer: "cus_fixture", parent: { type: "subscription_details", subscription_details: { subscription: "sub_fixture" } } });
const event = (type: string, object: unknown = subscription, at = instant, eventId = "evt_" + randomUUID().replaceAll("-", "")) => ({ id: eventId, type, created: at, api_version: STRIPE_VERSION, data: { object } });
const sign = (raw: string | Uint8Array, at = instant) => `t=${at},v1=${createHmac("sha256", secret).update(`${at}.`).update(raw).digest("hex")}`;
const postEvent = (payload: unknown, signature?: string, raw?: string) => {
  const bytes = raw ?? JSON.stringify(payload);
  return app.request("/billing/stripe/webhook", { method: "POST", headers: { "stripe-signature": signature ?? sign(bytes) }, body: bytes });
};
const call = (path: string, body?: unknown, who = token, method = "POST") => app.request(path, { method,
  headers: { Authorization: `Bearer ${who}`, "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
function rebuild(enabled = true, available = true, appDb = db) {
  const clock = Date.now();
  app = createApp({ db: appDb, now: () => new Date(), jwtSecret, codePepper: pepper, mailer: { sendCode: async () => {} }, webOrigins: [], entitlementsEnabled: enabled,
    admins: new Set([adminDigest("a@fixture.invalid", pepper)]),
    inference: available ? { apiKey: "synthetic-never-sent", keyOrganizationVerified: true,
      policy: { provider: "anthropic-api", billingAccountId: "synthetic-org", modelId: HAIKU_MODEL,
        funding: { verified: true, provider: "anthropic-api", billingAccountId: "synthetic-org", receiptId: "synthetic", modelIds: [HAIKU_MODEL], capabilities: ["text", "vision", "app-tools", "web-search"], checkedAtMs: clock - 1000, expiresAtMs: clock + 3600000, eligibleRemainingUsd: 100 },
        limits: { callUsd: 0.05, dailyUsd: 1, totalUsd: 10, inputBytes: 8_388_608, outputTokens: 2048, toolCalls: 8 } },
      fetch: async () => { throw new Error("AI must never be called by billing"); } } : undefined,
    billing: { enabled: true, service, apple: false, google: false, stripe: billing } });
}
beforeAll(async () => { lite = new PGlite(); db = { query: (q, p) => lite.query(q, p) as never, exec: s => lite.exec(s) }; await migrate(db); });
afterAll(async () => { await lite.close(); });
beforeEach(async () => {
  await db.exec("truncate users cascade; truncate billing_purchase_consents,billing_pending_cancellations; truncate spend_ledger,spend_reservations");
  instant = Math.floor(Date.now() / 1000) - 10; failCancel = false; failCheckout = false; pricePatch = {}; calls.length = 0; sessions.clear();
  a = (await db.query<{ id: string }>("insert into users(email,ai_consent_version) values('a@fixture.invalid',$1) returning id", [AI_CONSENT_VERSION])).rows[0]!.id;
  b = (await db.query<{ id: string }>("insert into users(email,ai_consent_version) values('b@fixture.invalid',$1) returning id", [AI_CONSENT_VERSION])).rows[0]!.id;
  const makeToken = async (userId: string) => {
    const session = (await db.query<{ id: string }>("insert into sessions(user_id,refresh_hash,expires_at) values($1,$2,clock_timestamp()+interval '1 day') returning id", [userId, randomUUID()])).rows[0]!.id;
    return signAccess(jwtSecret, userId, session, instant);
  };
  token = await makeToken(a); otherToken = await makeToken(b);
  service = new EntitlementService(db, { enabled: true }); billing = new StripeBilling(db, { request }, settings, true); subscription = sub(); rebuild();
});
async function mapped(userId = a, customer = "cus_fixture") { await db.query("insert into billing_customers(user_id,customer_id)values($1,$2)", [userId, customer]); }
async function purchased(platform = "web", state = "active", userId = a) {
  await db.query(`select entitlement_apply_event($1,$2,$3,$4,$3,$5,$6,clock_timestamp()+interval '30 days',clock_timestamp()-interval '1 minute',false,null,null,null)`, [userId, platform, platform === "web" ? "sub_fixture" : "store_fixture", randomUUID(), PRODUCTS.monthly, state]);
}

it("REST uses form encoding, Bearer restricted credential, explicit pinned version and idempotency header", async () => {
  const fetcher = vi.fn(async (_input: Parameters<typeof fetch>[0], _init?: RequestInit) => Response.json({ id: "synthetic" }));
  const transport = stripeTransport("synthetic-restricted-credential", fetcher);
  await transport.request("POST", "/v1/checkout/sessions", { "metadata[user_id]": "one + two" }, "synthetic-idempotency");
  const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
  expect(url).toBe("https://api.stripe.com/v1/checkout/sessions");
  expect(init).toMatchObject({ method: "POST", redirect: "error", headers: { Authorization: "Bearer synthetic-restricted-credential", "Stripe-Version": "2026-11-18.endive", "Content-Type": "application/x-www-form-urlencoded", "Idempotency-Key": "synthetic-idempotency" } });
  expect(new URLSearchParams(String(init.body)).get("metadata[user_id]")).toBe("one + two");
  await transport.request("GET", "/v1/prices/price_fixture", { expand: "product" });
  expect(fetcher.mock.calls[1]?.[0]).toBe("https://api.stripe.com/v1/prices/price_fixture?expand=product");
  await expect(transport.request("GET", "https://evil.invalid")).rejects.toThrow("stripe_path");
});
it("REST hides provider errors and bounds timeouts", async () => {
  const fetcher = vi.fn(async () => new Response("PRIVATE_PROVIDER_DETAILS", { status: 403 }));
  await expect(stripeTransport("PRIVATE_KEY", fetcher).request("POST", "/v1/customers")).rejects.toThrow(/^stripe_http_403$/);
  expect((fetcher.mock.calls[0] as unknown as [string, RequestInit])[1].signal).toBeInstanceOf(AbortSignal);
});
it("signature accepts every v1 candidate and original non-ASCII raw bytes", () => {
  const raw = Buffer.from('{ "note" : "café 🌼" }\n');
  expect(() => verifyStripeSignature(raw, sign(raw) + ",v1=" + "0".repeat(64), secret, instant * 1000)).not.toThrow();
  const header = sign(raw).replace(",v1=", ",v1=" + "0".repeat(64) + ",v1=");
  expect(() => verifyStripeSignature(raw, header, secret, instant * 1000)).not.toThrow();
});
it.each(["invalid", "stale", "future", "tampered", "reserialized", "duplicate-t", "missing", "v0"])("signature rejects %s", async kind => {
  await mapped(); const raw = JSON.stringify(event("customer.subscription.created"), null, 2);
  let signature = sign(raw), sent = raw;
  if (kind === "invalid") signature = `t=${instant},v1=${"0".repeat(64)}`;
  if (kind === "stale") signature = sign(raw, instant - 301);
  if (kind === "future") signature = sign(raw, instant + 400);
  if (kind === "tampered") sent = raw.replace('"active"', '"past_due"');
  if (kind === "reserialized") sent = JSON.stringify(JSON.parse(raw));
  if (kind === "duplicate-t") signature += `,t=${instant}`;
  if (kind === "missing") signature = "";
  if (kind === "v0") signature = signature.replace("v1=", "v0=");
  expect((await postEvent(null, signature, sent)).status).toBe(400);
  expect((await db.query("select * from entitlement_purchases")).rows).toHaveLength(0);
});
it.each(["monthly"] as const)("checkout %s uses only server ownership, price, metadata and origin, without a Stripe trial", async plan => {
  expect((await service.read(a)).state).toBe("none");
  const response = await call("/me/billing/checkout", { plan }); expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ url: "https://checkout.stripe.com/c/pay/synthetic" });
  const fields = calls.find(c => c.path === "/v1/checkout/sessions")!.fields;
  expect(fields).toMatchObject({ mode: "subscription", customer: "cus_fixture", client_reference_id: a, "metadata[user_id]": a, "subscription_data[metadata][user_id]": a,
    "line_items[0][price]": plan === "monthly" ? settings.monthlyPrice : settings.yearlyPrice, "line_items[0][quantity]": "1",
    success_url: "https://web.fixture.invalid/membership/return?checkout=success", cancel_url: "https://web.fixture.invalid/membership/return?checkout=cancel" });
  expect(Object.keys(fields).some(k => /trial|discount|coupon|promotion|payment_method_types/.test(k))).toBe(false);
  expect((await service.read(a)).state).toBe("none");
  const consent = (await db.query<{ subject: string; amount_cents: number; recorded_at: Date; retain_until: Date }>("select * from billing_purchase_consents")).rows[0]!;
  expect(consent).toMatchObject({ subject: a, terms_version: BILLING_TERMS_VERSION, plan, amount_cents: plan === "monthly" ? 999 : 5999, currency: "usd" });
  expect(new Date(consent.retain_until).getTime() - new Date(consent.recorded_at).getTime()).toBeGreaterThanOrEqual(3 * 365 * 86400000);
});
it.each(["customer", "price", "userId", "success_url", "trial_period_days"])("checkout rejects client-supplied %s", async key => {
  expect((await call("/me/billing/checkout", { plan: "monthly", [key]: "synthetic" })).status).toBe(400); expect(calls).toHaveLength(0);
});
it.each([undefined, false, true].flatMap(managedPayments => (["monthly"] as const).map(plan => ({ managedPayments, plan }))))("checkout encoded body preserves legacy bytes and excludes Managed Payments conflicts: %j", async ({ managedPayments, plan }) => {
  await mapped();
  await db.query("update billing_customers set checkout_key=$2,checkout_plan=$3,checkout_started_at=clock_timestamp() where user_id=$1", [a, "01234567-89ab-4cde-8f01-23456789abcd", plan]);
  const fetcher = vi.fn(async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = new URL(String(input));
    return Response.json(await request(init?.method as "GET" | "POST" | "DELETE", url.pathname,
      Object.fromEntries(new URLSearchParams(init?.body ? String(init.body) : url.search)), (init?.headers as Record<string, string>)["Idempotency-Key"]));
  });
  await new StripeBilling(db, stripeTransport("synthetic-never-sent", fetcher), { ...settings, managedPayments }, true).checkout(a, plan);
  const init = fetcher.mock.calls.find(([url]) => String(url) === "https://api.stripe.com/v1/checkout/sessions")![1]!;
  // Fixed attempt UUID gives a fixed integration identifier, so this is the complete pre-switch wire body.
  const legacy = new URLSearchParams({
    mode: "subscription", customer: "cus_fixture", client_reference_id: a, "metadata[user_id]": a,
    "metadata[terms_version]": BILLING_TERMS_VERSION, "subscription_data[metadata][user_id]": a,
    "line_items[0][price]": plan === "monthly" ? settings.monthlyPrice : settings.yearlyPrice, "line_items[0][quantity]": "1",
    success_url: "https://web.fixture.invalid/membership/return?checkout=success", cancel_url: "https://web.fixture.invalid/membership/return?checkout=cancel",
    integration_identifier: "dandelist_web_abcdefgh",
  }).toString();
  expect(init.body).toBe(legacy + (managedPayments ? "&managed_payments%5Benabled%5D=true" : ""));
  const fields = new URLSearchParams(String(init.body));
  const forbidden = ["adaptive_pricing", "automatic_tax", "tax_id_collection", "subscription_data[default_tax_rates]",
    "payment_method_types", "payment_method_configuration", "excluded_payment_method_types", "customer_update[name]", "customer_update[address]",
    "shipping_address_collection", "shipping_options", "subscription_data[application_fee_percent]", "subscription_data[on_behalf_of]",
    "subscription_data[transfer_data]", "subscription_data[invoice_settings]", "invoice_creation"];
  for (const name of fields.keys()) expect(forbidden.some(prefix => name === prefix || name.startsWith(prefix + "["))).toBe(false);
});
it("Managed Payments keeps subscription and invoice authority and full-refund revocation", async () => {
  billing = new StripeBilling(db, { request }, { ...settings, managedPayments: true }, true); rebuild();
  await billing.checkout(a, "monthly");
  subscription.status = "incomplete";
  const checkout = { id: [...sessions.values()][0]!.id, customer: "cus_fixture", client_reference_id: a, subscription: "sub_fixture", mode: "subscription", payment_status: "unpaid" };
  expect((await postEvent(event("checkout.session.completed", checkout))).status).toBe(200);
  expect((await service.allowance(a)).tier).toBe("free");
  expect((await postEvent(event("checkout.session.async_payment_succeeded", checkout))).status).toBe(200);
  expect((await service.allowance(a)).tier).toBe("free");
  subscription.status = "active";
  expect((await postEvent(event("invoice.paid", { ...invoice(), total: 1099, amount_paid: 1099 }))).status).toBe(200);
  expect((await service.read(a)).state).toBe("active");
  const charge = { customer: "cus_fixture", payment_intent: "pi_fixture", amount: 1099, amount_refunded: 100, refunded: false };
  expect((await postEvent(event("charge.refunded", charge))).status).toBe(200);
  expect((await service.read(a)).state).toBe("active");
  expect((await postEvent(event("charge.refunded", { ...charge, amount_refunded: 1099, refunded: true }))).status).toBe(200);
  expect((await service.read(a)).state).toBe("revoked");
});
it("billing errors use the UNCLEANED copy module", async () => {
  const { MEMBERSHIP_COPY } = await import("../src/membership-copy");
  expect(await (await call("/me/billing/checkout", { plan: "invalid" })).json()).toMatchObject({ error: MEMBERSHIP_COPY.billingInvalid });
  rebuild(true, false); expect(await (await call("/me/billing/checkout", { plan: "monthly" })).json()).toMatchObject({ error: MEMBERSHIP_COPY.billingUnavailable });
});
it("checkout requires a signed-in, consented account", async () => {
  expect((await call("/me/billing/checkout", { plan: "monthly" }, "bad")).status).toBe(401);
  await db.query("update users set ai_consent_version=null where id=$1", [a]);
  expect((await call("/me/billing/checkout", { plan: "monthly" })).status).toBe(403); expect(calls).toHaveLength(0);
});
it.each(["ios", "android", "web"])("checkout refuses active membership billed on %s", async platform => {
  await purchased(platform); const response = await call("/me/billing/checkout", { plan: "monthly" });
  expect(response.status).toBe(409); expect(await response.json()).toMatchObject({ code: "already_member", platform }); expect(calls).toHaveLength(0);
});
it.each(["grace", "trialing"])("checkout refuses existing store membership in %s", async state => {
  await purchased("ios", state); expect((await call("/me/billing/checkout", { plan: "monthly" })).status).toBe(409); expect(calls).toHaveLength(0);
});
it("checkout allows the no-card server trial, retaining its first dates", async () => {
  const before = await service.startTrial(a, "web"); expect((await call("/me/billing/checkout", { plan: "monthly" })).status).toBe(200);
  expect((await service.read(a)).trial_started_at).toEqual(before.trial_started_at);
});
it("checkout refuses while AI is unavailable before Stripe or consent writes", async () => {
  rebuild(true, false); const response = await call("/me/billing/checkout", { plan: "monthly" });
  expect(response.status).toBe(503); expect(await response.json()).toMatchObject({ code: "ai_unavailable" });
  expect(calls).toHaveLength(0); expect((await db.query("select * from billing_purchase_consents")).rows).toHaveLength(0);
});
it("web trial refuses unavailable AI before changing trial history",async()=>{
  rebuild(true,false);const response=await call("/me/billing/trial",{platform:"web"});
  expect(response.status).toBe(503);expect(await response.json()).toMatchObject({code:"ai_unavailable"});
  expect((await service.read(a)).trial_started_at).toBeNull();expect(calls).toHaveLength(0);
});
it("exhausted daily budget suppresses sales and refuses checkout and trials without blocking a member's portal", async () => {
  const headers = { Authorization: `Bearer ${token}` };
  expect(await (await app.request("/me/membership", { headers })).json()).toMatchObject({ available: true });
  await db.exec("insert into spend_ledger(model,kind,cost_usd,created_at) values ('claude-fixture','fixture',1,clock_timestamp())");
  expect(await (await app.request("/me/membership", { headers })).json()).toMatchObject({ available: false, surfaces: [] });
  for (const [path, body] of [["checkout", { plan: "monthly" }], ["trial", { platform: "web" }], ["trial", { platform: "android" }]] as const) {
    const response = await call(`/me/billing/${path}`, body);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ code: "ai_unavailable" });
  }
  expect((await service.read(a)).trial_started_at).toBeNull();
  expect((await db.query("select id from spend_reservations")).rows).toHaveLength(0);
  expect((await db.query("select id from billing_purchase_consents")).rows).toHaveLength(0);
  expect(calls).toHaveLength(0);
  expect((await call("/wishes", { name: "Synthetic wish", kind: "do", upfrontCents: 0 })).status).toBe(201);
  await purchased(); await mapped();
  expect(await (await app.request("/me/membership", { headers })).json()).toMatchObject({ tier: "member", state: "active", billing: { platform: "web" } });
  expect((await call("/me/billing/portal", {})).status).toBe(200);
});
it.each(["/v1/prices/price_month", "/v1/customers"])("checkout rechecks a ceiling reached during Stripe %s", async exhaustedAt => {
  const withSpend: StripeTransport["request"] = async (method, path, fields, key) => {
    if (path === exhaustedAt) await db.exec("insert into spend_ledger(model,kind,cost_usd,created_at) values ('claude-fixture','fixture',1,clock_timestamp())");
    return request(method, path, fields, key);
  };
  billing = new StripeBilling(db, { request: withSpend }, settings, true);
  rebuild();
  const response = await call("/me/billing/checkout", { plan: "monthly" });
  expect(response.status).toBe(503);
  expect(await response.json()).toMatchObject({ code: "ai_unavailable" });
  expect(calls.at(-1)?.path).toBe(exhaustedAt);
  expect(calls.some(({ path }) => path === "/v1/checkout/sessions")).toBe(false);
  expect((await db.query("select checkout_key from billing_customers where user_id=$1", [a])).rows).toEqual([{ checkout_key: null }]);
  expect((await db.query("select id from billing_purchase_consents")).rows).toHaveLength(0);
});
it("a missing budget read closes sales while retaining existing access and management", async () => {
  await purchased(); await mapped();
  rebuild(true, true, { ...db, query: (sql, params) => {
    if (sql.includes("as total_exhausted")) throw new Error("synthetic spend read unavailable");
    return db.query(sql, params);
  } });
  const response = await call("/me/membership", undefined, token, "GET");
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ tier: "member", state: "active", available: false, billing: { platform: "web" } });
  expect((await call("/me/billing/portal", {})).status).toBe(200);
});
it("flag off omits web checkout, portal, notifications, jobs and admin read with no billing effects", async () => {
  rebuild(false);
  for (const path of ["/me/billing/checkout", "/me/billing/portal", "/billing/stripe/webhook", "/billing/apple/notifications", "/billing/google/rtdn", "/internal/billing/sweep", "/internal/billing/price-notice"]) expect((await call(path, { plan: "monthly" })).status).toBe(404);
  expect((await call("/admin/billing-pending", undefined, token, "GET")).status).toBe(404);
  await mapped(); await purchased(); expect((await call("/me", undefined, token, "DELETE")).status).toBe(204);
  expect(calls).toHaveLength(0); expect((await db.query("select * from billing_pending_cancellations")).rows).toHaveLength(0);
});
it("concurrent checkouts across service instances create one mapped customer, one session and one consent", async () => {
  const second = new StripeBilling(db, { request }, settings, true);
  const pending = Promise.all(Array.from({ length: 8 }, (_, i) => (i % 2 ? second : billing).checkout(a, "monthly")));
  await expect(pending).resolves.toBeDefined(); const results = await pending;
  expect(results.every(r => r.url === results[0]!.url)).toBe(true);
  expect(calls.filter(c => c.path === "/v1/customers")).toHaveLength(1);
  expect(calls.filter(c => c.method === "POST" && c.path === "/v1/checkout/sessions")).toHaveLength(1);
  expect((await db.query("select * from billing_customers")).rows).toHaveLength(1);
  expect((await db.query("select * from billing_purchase_consents")).rows).toHaveLength(1);
});
it("ambiguous checkout retries reuse the durable session key and consent across restart", async () => {
  failCheckout = true; await expect(billing.checkout(a, "monthly")).rejects.toThrow();
  const first = calls.find(c => c.path === "/v1/checkout/sessions")!;
  failCheckout = false; await new StripeBilling(db, { request }, settings, true).checkout(a, "monthly");
  expect(calls.filter(c => c.path === "/v1/checkout/sessions").map(c => c.key)).toEqual([first.key, first.key]);
  expect((await db.query("select * from billing_purchase_consents")).rows).toHaveLength(1);
});
it("a stale checkout lease cannot clear a replacement attempt or start a provider mutation", async () => {
  await billing.checkout(a, "monthly"); [...sessions.values()][0]!.status = "expired"; calls.length = 0;
  const replacement = randomUUID(), owner = randomUUID();
  const takeover: StripeTransport = { async request<T>(method: "GET" | "POST" | "DELETE", path: string, fields?: Record<string, string>, key?: string): Promise<T> {
    const result = await request<T>(method, path, fields, key);
    if (path.startsWith("/v1/checkout/sessions/")) await db.query("update billing_customers set lease_token=$2,lease_until=clock_timestamp()+interval '2 minutes',checkout_key=$3 where user_id=$1", [a, owner, replacement]);
    return result;
  } };
  await expect(new StripeBilling(db, takeover, settings, true).checkout(a, "monthly")).rejects.toMatchObject({ code: "billing_busy" });
  expect((await db.query("select checkout_key,lease_token from billing_customers where user_id=$1", [a])).rows).toEqual([{ checkout_key: replacement, lease_token: owner }]);
  expect(calls.every(c => c.method === "GET")).toBe(true);
});
it("a yearly purchase is rejected before looking up any Stripe resource", async () => {
  expect((await call("/me/billing/checkout", { plan: "yearly" })).status).toBe(400);
  await expect(billing.checkout(a, "yearly")).rejects.toMatchObject({ code: "billing_unavailable" });
  expect(calls).toHaveLength(0);
});
it("expired sessions may be replaced without creating a second customer", async () => {
  await billing.checkout(a, "monthly"); [...sessions.values()][0]!.status = "expired";
  await billing.checkout(a, "monthly");
  expect(calls.filter(c => c.path === "/v1/customers")).toHaveLength(1);
  expect(calls.filter(c => c.path === "/v1/checkout/sessions")).toHaveLength(2);
  expect((await db.query("select * from billing_purchase_consents")).rows).toHaveLength(2);
});
it("an open session blocks a second plan and a completed unprocessed session blocks duplicate payment", async () => {
  await billing.checkout(a, "monthly"); await expect(billing.checkout(a, "yearly")).rejects.toMatchObject({ code: "billing_unavailable" });
  Object.assign([...sessions.values()][0]!, { status: "complete", subscription: "sub_fixture" });
  await expect(billing.checkout(a, "monthly")).rejects.toMatchObject({ code: "already_member", platform: "web" });
});
it("a member may buy again after the old subscription has ended", async () => {
  await billing.checkout(a, "monthly"); Object.assign([...sessions.values()][0]!, { status: "complete", subscription: "sub_fixture" });
  subscription = sub({ status: "canceled", ended_at: instant });
  expect(await billing.checkout(a, "monthly")).toHaveProperty("url");
  expect(calls.filter(c => c.path === "/v1/checkout/sessions")).toHaveLength(2);
});
it("ambiguous customer creation outside Stripe's retention bound fails closed", async () => {
  await db.query("insert into billing_customers(user_id,creation_started_at)values($1,clock_timestamp()-interval '24 hours')", [a]);
  await expect(billing.checkout(a, "monthly")).rejects.toBeInstanceOf(BillingRefusal);
  expect(calls.filter(c => c.path === "/v1/customers")).toHaveLength(0);
});
it.each([{ unit_amount: 1000 }, { currency: "eur" }, { recurring: { interval: "week", interval_count: 1 } }, { active: false }])("misconfigured prices fail closed: %j", async patch => {
  pricePatch = patch; expect((await call("/me/billing/checkout", { plan: "monthly" })).status).toBe(503);
  expect(calls.filter(c => c.method === "POST")).toHaveLength(0);
});
it("portal serves only the caller's mapped customer and remains available without AI", async () => {
  await mapped(); await mapped(b, "cus_other"); rebuild(true, false);
  expect((await call("/me/billing/portal")).status).toBe(200); expect(calls.at(-1)?.fields).toEqual({ customer: "cus_fixture", return_url: settings.webOrigin + "/membership/return", configuration: settings.portalConfiguration });
  expect((await call("/me/billing/portal", undefined, otherToken)).status).toBe(200); expect(calls.at(-1)?.fields).toEqual({ customer: "cus_other", return_url: settings.webOrigin + "/membership/return", configuration: settings.portalConfiguration });
});
it.each(["customer", "return_url", "configuration"])("portal rejects client-supplied %s before provider I/O", async key => {
  await mapped();
  expect((await call("/me/billing/portal", { [key]: "foreign" })).status).toBe(400);
  expect(calls).toHaveLength(0);
});
it("portal never creates a customer for an unmapped account", async () => {
  expect((await call("/me/billing/portal")).status).toBe(409); expect(calls).toHaveLength(0);
});
it("portal cancellation remains reachable before AI consent", async () => {
  await mapped(); await db.query("update users set ai_consent_version=null where id=$1", [a]);
  expect((await call("/me/billing/portal")).status).toBe(200);
  expect((await call("/me/billing/checkout", { plan: "monthly" })).status).toBe(403);
});
it("flag off retains the 567e1e4 consent response for unknown billing paths", async () => {
  rebuild(false); await db.query("update users set ai_consent_version=null where id=$1", [a]);
  expect((await call("/me/billing/portal")).status).toBe(403); expect(calls).toHaveLength(0);
});
it("verified checkout completed uses the subscription status, never the return URL or payment status alone", async () => {
  await billing.checkout(a, "monthly"); const checkout = [...sessions.values()][0]!;
  const obj = { id: checkout.id, customer: "cus_fixture", client_reference_id: a, subscription: "sub_fixture", mode: "subscription", payment_status: "paid" };
  expect((await postEvent(event("checkout.session.completed", obj))).status).toBe(200); expect((await service.read(a)).state).toBe("active");
});
it("checkout completed rejects a cross-account binding", async () => {
  await billing.checkout(a, "monthly"); expect((await postEvent(event("checkout.session.completed", { id: [...sessions.values()][0]!.id, customer: "cus_fixture", client_reference_id: b, subscription: "sub_fixture", mode: "subscription" }))).status).toBe(400);
  expect((await service.read(a)).state).toBe("none");
});
it("replay dedupe is durable and concurrent", async () => {
  await mapped(); const payload = event("customer.subscription.created");
  expect((await Promise.all([postEvent(payload), postEvent(payload)])).map(r => r.status)).toEqual([200, 200]);
  expect((await db.query("select * from entitlement_events where platform='web'")).rows).toHaveLength(1);
  expect((await db.query("select * from entitlement_purchases")).rows).toHaveLength(1);
  expect((await service.read(a)).state).toBe("active");
});
it("web purchase SQL returns false for a replayed event ID", async () => {
  const apply = () => db.query<{ applied: boolean }>("select billing_apply_stripe_event($1,'sub_replay','evt_replay',$2,'active',$3,$4,false)as applied", [a, PRODUCTS.monthly, new Date((instant + 86400) * 1000).toISOString(), new Date(instant * 1000).toISOString()]);
  expect((await apply()).rows[0]?.applied).toBe(true); expect((await apply()).rows[0]?.applied).toBe(false);
});
it("out of order updated before created and old events never overwrite newer state", async () => {
  await mapped();
  await postEvent(event("customer.subscription.updated", sub({ status: "past_due" }), instant + 2));
  await postEvent(event("customer.subscription.created", sub(), instant));
  expect((await service.read(a)).state).toBe("grace");
  await postEvent(event("customer.subscription.updated", sub({ status: "canceled", ended_at: instant + 4 }), instant + 4));
  await postEvent(event("customer.subscription.updated", sub(), instant + 3)); expect((await service.read(a)).state).toBe("expired");
});
it("cancel at period end retains access until the subscription's period ends, then free", async () => {
  await mapped(); await postEvent(event("customer.subscription.updated", sub({ cancel_at_period_end: true })));
  expect(await service.read(a)).toMatchObject({ state: "active", cancel_at_period_end: true });
  expect((await service.allowance(a)).tier).toBe("member");
  await db.exec("update entitlement_purchases set expires_at=clock_timestamp()-interval '1 second'");
  expect((await service.allowance(a)).tier).toBe("free");
});
it("payment failure grants grace, paid invoice recovers, and subscription deletion expires", async () => {
  await mapped(); await postEvent(event("customer.subscription.created"));
  subscription = sub({ status: "past_due" }); await postEvent(event("invoice.payment_failed", invoice(), instant + 1));
  expect((await service.read(a)).state).toBe("grace"); expect((await service.allowance(a)).tier).toBe("member");
  subscription = sub(); await postEvent(event("invoice.paid", invoice(), instant + 2)); expect((await service.read(a)).state).toBe("active");
  await postEvent(event("customer.subscription.deleted", sub({ status: "canceled", ended_at: instant + 3 }), instant + 3));
  expect((await service.read(a)).state).toBe("expired"); expect((await service.allowance(a)).tier).toBe("free");
});
it.each(["incomplete", "incomplete_expired", "unpaid", "paused", "trialing", "unknown"])("subscription status %s never grants access", async status => {
  await mapped(); await postEvent(event("customer.subscription.created", sub({ status })));
  expect((await service.allowance(a)).tier).toBe("free");
});
it("invoice.paid never resurrects an ended subscription", async () => {
  await mapped(); subscription = sub({ status: "canceled", ended_at: instant });
  await postEvent(event("invoice.paid", invoice())); expect((await service.allowance(a)).tier).toBe("free");
});
it.each([false, true])("refund full=%s preserves partial access or revokes full membership through the invoice graph", async full => {
  await mapped(); await postEvent(event("customer.subscription.created"));
  expect((await postEvent(event("charge.refunded", { id: "ch_fixture", customer: "cus_fixture", payment_intent: "pi_fixture", refunded: full, amount: 999, amount_refunded: full ? 999 : 100 }, instant + 1))).status).toBe(200);
  expect((await service.read(a)).state).toBe(full ? "revoked" : "active"); expect((await service.allowance(a)).tier).toBe(full ? "free" : "member");
  expect(calls.some(c => c.path === "/v1/invoice_payments")).toBe(full);
});
it("unknown events return 200 with no state or provider activity", async () => {
  expect((await postEvent(event("synthetic.unknown", {}))).status).toBe(200); expect(calls).toHaveLength(0);
  expect((await db.query("select * from entitlement_events")).rows).toHaveLength(0);
});

it.each(["customer.subscription.created", "customer.subscription.updated", "customer.subscription.deleted", "invoice.paid", "invoice.payment_failed", "charge.refunded", "checkout.session.completed"])("F4 foreign %s is acknowledged with no writes or queue", async type => {
  subscription.items.data[0]!.price.id = "price_other_product";
  const writes = vi.spyOn(db, "query");
  const object = type.startsWith("customer.subscription") ? subscription : type.startsWith("invoice") ? invoice() : type === "charge.refunded"
    ? { customer: "cus_fixture", refunded: true, amount: 1000, amount_refunded: 1000, payment_intent: "pi_foreign" }
    : { id: "cs_foreign", mode: "subscription", customer: "cus_fixture", subscription: "sub_fixture", client_reference_id: "foreign" };
  expect((await postEvent(event(type, object))).status).toBe(200);
  expect(writes.mock.calls.filter(([q]) => /\b(insert|update|delete|billing_apply_stripe_event)\b/i.test(q))).toEqual([]);
  writes.mockRestore();
  for (const table of ["entitlement_events", "entitlement_purchases", "entitlements", "billing_pending_cancellations", "billing_customers"]) expect((await db.query(`select * from ${table}`)).rows).toEqual([]);
  expect(calls.every(c => c.method === "GET")).toBe(true);
});
it.each(["live", "deleting", "historical"])("F4 %s Dandelist customer with foreign price still fails loudly", async state => {
  await mapped();
  if (state === "deleting") await db.query("update billing_customers set deleting=true where user_id=$1", [a]);
  if (state === "historical") await purchased("web", "expired");
  subscription.items.data[0]!.price.id = "price_other_product";
  expect((await postEvent(event("customer.subscription.updated"))).status).toBe(400);
});
it.each(["quantity", "shape"])("F4 mapped Dandelist %s anomaly still fails loudly", async anomaly => {
  await mapped();
  if (anomaly === "quantity") subscription.items.data[0]!.quantity = 2;
  else subscription.items.data.push(structuredClone(subscription.items.data[0]!));
  expect((await postEvent(event("customer.subscription.updated"))).status).toBe(400);
});
it.each(["purchase", "deletion_queue"])("F4 known %s with lost mapping remains Dandelist-bound", async history => {
  if (history === "purchase") await purchased("web", "expired");
  else await db.query("insert into billing_pending_cancellations values('sub_fixture')");
  subscription.items.data[0]!.price.id = "price_other_product";
  expect((await postEvent(event("customer.subscription.updated"))).status).toBe(400);
});
it("full refund remains revoked through ordinary updates of the refunded period, with recovery only for a new paid period", async () => {
  await mapped(); await postEvent(event("customer.subscription.created"));
  await postEvent(event("charge.refunded", { id: "ch_fixture", customer: "cus_fixture", payment_intent: "pi_fixture", refunded: true, amount: 999, amount_refunded: 999 }, instant + 1));
  await postEvent(event("customer.subscription.updated", sub(), instant + 2));
  expect((await service.read(a)).state).toBe("revoked"); expect((await service.allowance(a)).tier).toBe("free");
  subscription = sub(); subscription.items.data[0]!.current_period_end += 30 * 86400;
  await postEvent(event("invoice.paid", invoice(), instant + 3)); expect((await service.read(a)).state).toBe("active");
});
it("an old full refund event cannot override a newer subscription state", async () => {
  await mapped(); await postEvent(event("customer.subscription.updated", sub(), instant + 2));
  await postEvent(event("charge.refunded", { id: "ch_fixture", customer: "cus_fixture", payment_intent: "pi_fixture", refunded: true, amount: 999, amount_refunded: 999 }, instant + 1));
  expect((await service.read(a)).state).toBe("active");
  expect((await db.query("select web_refunded_until from entitlement_purchases")).rows).toEqual([{ web_refunded_until: null }]);
});
it("archived membership prices still allow cancellation and full-refund state synchronization", async () => {
  await mapped(); pricePatch = { active: false }; subscription = sub({ cancel_at_period_end: true });
  expect((await postEvent(event("customer.subscription.updated"))).status).toBe(200);
  expect((await service.read(a)).cancel_at_period_end).toBe(true);
});
it("subscription deleted is expired even if a contradictory status was supplied", async () => {
  await mapped(); await postEvent(event("customer.subscription.deleted", sub()));
  expect((await service.read(a)).state).toBe("expired");
});
it("disabled billing service touches neither database nor transport", async () => {
  const query = vi.fn(async () => { throw Error("unexpected database"); }); const provider = vi.fn(request);
  const off = new StripeBilling({ query, exec: async () => {} }, { request: provider as StripeTransport["request"] }, settings, false);
  await expect(off.checkout(a, "monthly")).rejects.toThrow(); await expect(off.portal(a)).rejects.toThrow();
  await expect(off.webhook(Buffer.from("{}"), "", Date.now())).rejects.toThrow(); await expect(off.prepareDeletion(a)).rejects.toThrow(); await expect(off.retryCancellations()).rejects.toThrow();
  expect(query).not.toHaveBeenCalled(); expect(provider).not.toHaveBeenCalled();
});
it("unmapped customers and deleted accounts cannot be linked by metadata", async () => {
  await postEvent(event("customer.subscription.created", sub({ metadata: { user_id: a } })));
  expect((await db.query("select * from entitlement_purchases")).rows).toHaveLength(0);
});
it("a verified membership completed after deletion queues only its subscription ID without provider mutation", async () => {
  await db.query("delete from users where id=$1", [a]);
  expect((await postEvent(event("customer.subscription.created", sub({ metadata: { user_id: a } })))).status).toBe(200);
  expect((await db.query("select * from entitlement_purchases")).rows).toHaveLength(0);
  expect((await db.query("select * from billing_pending_cancellations")).rows).toEqual([{ subscription_id: "sub_fixture" }]); expect(calls).toHaveLength(0);
});
it("webhooks never mutate subscriptions or money", async () => {
  await mapped(); for (const type of ["customer.subscription.created", "customer.subscription.updated", "customer.subscription.deleted", "invoice.paid", "invoice.payment_failed"]) expect((await postEvent(event(type, type.startsWith("invoice") ? invoice() : subscription))).status).toBe(200);
  await postEvent(event("charge.refunded", { id: "ch_fixture", customer: "cus_fixture", payment_intent: "pi_fixture", refunded: true, amount: 999, amount_refunded: 999 }));
  expect(calls.every(c => c.method === "GET")).toBe(true);
});
it.each(["active", "past_due", "incomplete", "trialing"])("deletion race queues verified checkout and subscription while users row exists: %s", async status => {
  await billing.checkout(a, "monthly");
  await purchased();
  let release!: () => void, started!: () => void;
  const waiting = new Promise<void>(r => { release = r; });
  const cancelling = new Promise<void>(r => { started = r; });
  const delayed: StripeTransport = { request: async <T>(method: "GET"|"POST"|"DELETE", path: string, fields?: Record<string,string>, key?: string): Promise<T> => {
    if (method === "DELETE") { started(); await waiting; }
    return request<T>(method, path, fields, key);
  } };
  const deleting = new StripeBilling(db, delayed, settings, true).prepareDeletion(a);
  await cancelling;
  subscription = sub({ id: "sub_racing", status });
  const checkout = { id: [...sessions.values()][0]!.id, customer: "cus_fixture", client_reference_id: a, subscription: "sub_racing", mode: "subscription" };
  try {
    expect((await db.query("select 1 from users where id=$1", [a])).rows).toHaveLength(1);
    for (const payload of [event("checkout.session.completed", checkout), event("customer.subscription.created")]) expect((await postEvent(payload)).status).toBe(200);
    expect((await db.query("select 1 from billing_pending_cancellations where subscription_id='sub_racing'")).rows).toHaveLength(1);
    expect(calls.filter(c => c.method !== "GET").slice(2).every(c => c.method !== "DELETE")).toBe(true);
  } finally { release(); await deleting; }
  await db.query("delete from users where id=$1", [a]);
  expect(await billing.retryCancellations()).toEqual({ remaining: 0 });
  expect(calls.some(c => c.method === "DELETE" && c.path === "/v1/subscriptions/sub_racing")).toBe(true);
});
it.each(["active", "past_due", "incomplete", "trialing"])("unmapped verified subscription queues even without account metadata: %s", async status => {
  expect((await postEvent(event("customer.subscription.updated", sub({status})))).status).toBe(200);
  expect((await db.query("select * from billing_pending_cancellations")).rows).toEqual([{subscription_id:"sub_fixture"}]);
  expect(calls).toHaveLength(0);
});
it("checkout after completed deletion still queues a verified subscription", async () => {
  await db.query("delete from users where id=$1", [a]);
  expect((await postEvent(event("checkout.session.completed", {customer:"cus_fixture",subscription:"sub_fixture",mode:"subscription"}))).status).toBe(200);
  expect((await db.query("select * from billing_pending_cancellations")).rows).toEqual([{subscription_id:"sub_fixture"}]);
});
it.each([false, true])("deletion cancels before account rows go, Stripe failure=%s retains only a durable ID and deidentifies consent", async failure => {
  await billing.checkout(a, "monthly"); await purchased(); failCancel = failure;
  const observe = vi.spyOn(db, "query");
  expect((await call("/me", undefined, token, "DELETE")).status).toBe(204);
  expect(calls.find(c => c.method === "DELETE")).toMatchObject({ path: "/v1/subscriptions/sub_fixture", fields: { invoice_now: "false", prorate: "false" } });
  expect(observe.mock.calls.findIndex(([q]) => q.includes("billing_pending_cancellations(subscription_id)"))).toBeLessThan(observe.mock.calls.findIndex(([q]) => q.includes("with gone as (delete from users")));
  observe.mockRestore();
  expect((await db.query("select * from users where id=$1", [a])).rows).toHaveLength(0);
  expect((await db.query("select * from entitlement_purchases")).rows).toHaveLength(0);
  expect((await db.query("select * from billing_pending_cancellations")).rows).toEqual(failure ? [{ subscription_id: "sub_fixture" }] : []);
  const consent = (await db.query<{ subject: string }>("select * from billing_purchase_consents")).rows[0]!;
  expect(consent.subject).toBe("sha256:" + createHash("sha256").update("dandelist-consent:" + a).digest("hex"));
  expect(Object.keys(consent).sort()).toEqual(["amount_cents", "currency", "id", "plan", "recorded_at", "retain_until", "subject", "terms_version"]);
  expect(JSON.stringify(consent)).not.toContain(a); expect(JSON.stringify(consent)).not.toContain("fixture.invalid");
  if (failure) { failCancel = false; expect(await billing.retryCancellations()).toEqual({ remaining: 0 }); expect(await billing.retryCancellations()).toEqual({ remaining: 0 }); }
});
it("pending cancellations are admin-only and read-only", async () => {
  await db.query("insert into billing_pending_cancellations values('sub_pending')");
  expect((await call("/admin/billing-pending", undefined, otherToken, "GET")).status).toBe(404);
  const response = await call("/admin/billing-pending", undefined, token, "GET"); expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toBe("no-store"); expect(await response.json()).toMatchObject({ cancellations: [{ subscription_id: "sub_pending" }] });
  expect(calls).toHaveLength(0);
});
it("retry recognizes cancellation that succeeded before its original response was lost", async () => {
  await db.query("insert into billing_pending_cancellations values('sub_fixture')"); failCancel = true; subscription = sub({ status: "canceled" });
  expect(await billing.retryCancellations()).toEqual({ remaining: 0 });
});
it("deletion cancels a refunded web subscription that may still renew at Stripe", async () => {
  await mapped(); await purchased("web", "revoked");
  expect((await call("/me", undefined, token, "DELETE")).status).toBe(204);
  expect(calls.some(c => c.method === "DELETE" && c.path === "/v1/subscriptions/sub_fixture")).toBe(true);
});
