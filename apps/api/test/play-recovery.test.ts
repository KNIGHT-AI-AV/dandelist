import { createHash } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { migrate, type Db } from "../src/db";
import { EntitlementService, PRODUCTS, googleAccountId } from "../src/entitlements";
import { NativePurchaseRecovery, type NativeRecoveryClaim, type NativeRecoveryFact } from "../src/billing/native-recovery";
import { DANDELIST_PLAY_PACKAGE, PlaySubscriptionClient } from "../src/billing/play-client";
import { createPlayRecoveryAdapter } from "../src/billing/play-recovery";
import { billingJobRoutes } from "../src/billing/notifications";
import { BillingEmails } from "../src/billing/emails";

const HOUR = 3_600_000;
const TOKEN = "fictional-recovery-subscription-token";
const ORDER = "GPA.1234-5678-9012-34567";
const PACKAGE = DANDELIST_PLAY_PACKAGE;
const JOB_TOKEN = "synthetic-internal-token-longer-than-thirty-two";
const keyFor = (token: string) => createHash("sha256").update(token).digest("hex");
let lite: PGlite;
let db: Db;
let userId: string;
let expiry: Date;
let event: Date;

beforeAll(async () => {
  lite = new PGlite();
  db = { query: (sql, params) => lite.query(sql, params), exec: sql => lite.exec(sql) };
  await migrate(db);
});
afterAll(async () => { await lite.close(); });
beforeEach(async () => {
  await db.exec("truncate users cascade");
  userId = await makeUser("subscriber");
  expiry = new Date(Date.now() - HOUR);
  event = new Date(Date.now() - 2 * HOUR);
});
async function makeUser(name: string) {
  return (await db.query<{ id: string }>("insert into users(email) values ($1) returning id",
    [name + "@example.invalid"])).rows[0]!.id;
}
async function fixturePurchase(opts: {
  user?: string; token?: string; platform?: "ios" | "android"; order?: string;
  state?: string; expiresAt?: Date; eventAt?: Date; cancel?: boolean; eventId?: string;
} = {}) {
  const { user = userId, token = TOKEN, platform = "android", order = ORDER,
    state = "active", expiresAt = expiry, eventAt = event, cancel = false, eventId = "seed:" + token } = opts;
  await db.query("select entitlement_apply_event($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,null,null)",
    [user, platform, platform === "ios" ? order : keyFor(token), eventId, order, PRODUCTS.monthly,
      state, expiresAt.toISOString(), eventAt.toISOString(), cancel]);
}
const member = () => new EntitlementService(db, { enabled: true }).read(userId);
function provider(user: string, overrides: Record<string, unknown> = {}) {
  return {
    subscriptionState: "SUBSCRIPTION_STATE_ACTIVE", latestOrderId: ORDER + "..1",
    externalAccountIdentifiers: { obfuscatedExternalAccountId: googleAccountId(user) },
    lineItems: [{
      productId: PRODUCTS.monthly, expiryTime: new Date(Date.now() + 24 * HOUR).toISOString(),
      latestSuccessfulOrderId: ORDER + "..0", autoRenewingPlan: { autoRenewEnabled: true },
      offerPhase: { basePrice: {} },
    }], ...overrides,
  };
}
function playFixture(orderPatch: Record<string, unknown> = {}, reply = provider(userId)) {
  const request = vi.fn(async (href: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(href));
    expect(init?.method).toBe("GET");
    expect(url.origin).toBe("https://androidpublisher.googleapis.com");
    expect(url.pathname).toContain("/applications/" + PACKAGE + "/");
    if (url.pathname.includes("/orders/")) {
      expect(url.pathname.endsWith("/orders/" + ORDER)).toBe(true);
      expect(url.searchParams.get("fields")).toBe("orderId,purchaseToken");
      return Response.json({ orderId: ORDER, purchaseToken: TOKEN, ...orderPatch });
    }
    expect(url.pathname.endsWith("/purchases/subscriptionsv2/tokens/" + TOKEN)).toBe(true);
    expect(url.searchParams.get("fields")).toContain("testPurchase");
    expect(url.searchParams.get("fields")).not.toContain("subscribeWithGoogleInfo");
    return Response.json(reply);
  });
  const adapter = createPlayRecoveryAdapter(new PlaySubscriptionClient(async () => "fixture-bearer", request), PACKAGE);
  return { adapter, request, job: new NativePurchaseRecovery(db, { android: adapter }) };
}
const fact = (claim: NativeRecoveryClaim, patch: Partial<NativeRecoveryFact> = {}): NativeRecoveryFact => ({
  state: "active", product: claim.product, expiresAt: new Date(Date.now() + 24 * HOUR),
  eventAt: claim.claimedAt, cancelAtPeriodEnd: false, eventId: "fixture:approved-period", ...patch,
});
function barrier() {
  let run!: () => void;
  const reached = new Promise<void>(resolve => { run = resolve; });
  return { reached, open: run };
}

it("recovers an expired paid grant from the root order and the current bound subscription, without retaining receipts", async () => {
  await fixturePurchase();
  expect((await member()).state).toBe("expired");
  const { job, request } = playFixture();
  expect(await job.sweep()).toEqual({ claimed: 1, applied: 1, skipped: 0, unavailable: 0 });
  expect((await member()).state).toBe("active");
  expect(request).toHaveBeenCalledTimes(2);
  expect(await job.sweep()).toEqual({ claimed: 0, applied: 0, skipped: 0, unavailable: 0 });
  const { rows } = await db.query("select * from native_purchase_recovery");
  const ledger = await db.query("select * from entitlement_events where event_id like 'native-recovery:%'");
  expect(ledger.rows).toHaveLength(1);
  expect(JSON.stringify([rows, ledger.rows])).not.toContain(TOKEN);
  expect(JSON.stringify([rows, ledger.rows])).not.toContain(ORDER);
});

it("rejects wrong app and order before exposing the token lookup, and rejects a mismatched token before subscription read", async () => {
  await expect(new PlaySubscriptionClient(async () => "fixture").getPurchaseTokenForOrder("other.app", ORDER))
    .rejects.toThrow("Invalid Play order request");
  await fixturePurchase();
  const wrongOrder = playFixture({ orderId: "GPA.1234-5678-9012-00000" });
  expect(await wrongOrder.job.sweep()).toMatchObject({ applied: 0, unavailable: 1 });
  expect(wrongOrder.request).toHaveBeenCalledTimes(1);
  await db.exec("update native_purchase_recovery set check_after = now() - interval '1 second'");
  const wrongToken = playFixture({ purchaseToken: "other-purchase-token" });
  expect(await wrongToken.job.sweep()).toMatchObject({ applied: 0, skipped: 1 });
  expect(wrongToken.request).toHaveBeenCalledTimes(1);
  expect((await member()).state).toBe("expired");
});

it.each(["account", "product", "order", "missing successful order", "test", "null test", "trial", "unextended"] as const)(
  "rejects the %s result outside the paid renewal contract", async kind => {
    await fixturePurchase();
    const reply = provider(userId);
    let patch: Record<string, unknown>;
    switch (kind) {
      case "account": patch = provider(await makeUser("other-account")); break;
      case "product": patch = { lineItems: [{ ...reply.lineItems[0], productId: PRODUCTS.annual }] }; break;
      case "order": patch = { lineItems: [{ ...reply.lineItems[0], latestSuccessfulOrderId: "GPA.1234-5678-9012-00000..0" }] }; break;
      case "missing successful order": patch = { lineItems: [{ ...reply.lineItems[0], latestSuccessfulOrderId: undefined }] }; break;
      case "test": patch = { testPurchase: {} }; break;
      case "null test": patch = { testPurchase: null }; break;
      case "trial": patch = { lineItems: [{ ...reply.lineItems[0], offerPhase: { freeTrial: {} } }] }; break;
      case "unextended": patch = { lineItems: [{ ...reply.lineItems[0], expiryTime: expiry.toISOString() }] }; break;
    }
    const { job } = playFixture({}, { ...reply, ...patch });
    expect(await job.sweep()).toMatchObject({ applied: 0, skipped: 1 });
    expect((await member()).state).toBe("expired");
  },
);

it.each([["EXPIRED", "expired"], ["ON_HOLD", "revoked"], ["PAUSED", "revoked"]])(
  "applies authoritative %s as %s through the existing reducer and retires the candidate", async (status, state) => {
    await fixturePurchase({ expiresAt: new Date(Date.now() + HOUR) });
    const { job, request } = playFixture({}, provider(userId, { subscriptionState: "SUBSCRIPTION_STATE_" + status }));
    expect(await job.sweep()).toMatchObject({ applied: 1 });
    expect((await member()).state).toBe(state);
    await db.exec("update native_purchase_recovery set check_after = now() - interval '1 second'");
    expect(await job.sweep()).toMatchObject({ claimed: 0 });
    expect(request).toHaveBeenCalledTimes(2);
  },
);

it("claims a bounded fair set across overlapping workers and moves past failed or excluded rows", async () => {
  for (let i = 0; i < 6; i++) await fixturePurchase({ token: "paid-" + i });
  await fixturePurchase({ token: "canceled", cancel: true });
  await fixturePurchase({ token: "revoked", state: "revoked" });
  await fixturePurchase({ token: "trial", state: "trialing" });
  await fixturePurchase({ token: "too-old", expiresAt: new Date(Date.now() - 8 * 24 * HOUR) });
  const waiting = barrier(), response = barrier();
  let reached = 0;
  const lookup = vi.fn(async () => {
    if (++reached === 4) waiting.open();
    await response.reached;
    throw new Error("sensitive synthetic token");
  });
  const first = new NativePurchaseRecovery(db, { android: lookup }).sweep();
  await waiting.reached;
  const tailLookup = vi.fn(async () => null);
  const second = await new NativePurchaseRecovery(db, { android: tailLookup }).sweep();
  expect(second).toMatchObject({ claimed: 2, skipped: 2 });
  expect(tailLookup).toHaveBeenCalledTimes(2);
  response.open();
  expect(await first).toEqual({ claimed: 4, applied: 0, skipped: 0, unavailable: 4 });
  const claimRows = await db.query("select distinct external_key from native_purchase_recovery");
  expect(claimRows.rows).toHaveLength(6);
});

it.each(["refund", "cancellation", "delete"])("fences a late positive lookup after %s", async transition => {
  await fixturePurchase();
  const started = barrier(), answer = barrier();
  const job = new NativePurchaseRecovery(db, { android: async claim => {
    started.open();
    await answer.reached;
    return fact(claim);
  } });
  const pending = job.sweep();
  await started.reached;
  if (transition === "delete") {
    await db.query("delete from users where id=$1", [userId]);
  } else {
    await fixturePurchase({ state: transition === "refund" ? "revoked" : "active",
      cancel: transition === "cancellation", eventAt: new Date(Date.now() - HOUR), eventId: "store-transition" });
  }
  answer.open();
  expect(await pending).toMatchObject({ claimed: 1, applied: 0, skipped: 1 });
  const recoveryEvents = await db.query("select * from entitlement_events where event_id like 'native-recovery:%'");
  expect(recoveryEvents.rows).toHaveLength(0);
  if (transition === "delete") {
    for (const table of ["entitlements", "entitlement_purchases", "entitlement_events", "native_purchase_recovery"]) {
      expect((await db.query("select * from " + table)).rows).toHaveLength(0);
    }
  } else {
    expect((await member()).state).toBe(transition === "refund" ? "revoked" : "expired");
  }
});

it("fences a reclaimed lease and settles equal-time revocation with the normal reducer precedence", async () => {
  await fixturePurchase({ expiresAt: new Date(Date.now() + HOUR) });
  const started = barrier(), answer = barrier();
  const first = new NativePurchaseRecovery(db, { android: async claim => {
    started.open();
    await answer.reached;
    return fact(claim);
  } }).sweep();
  await started.reached;
  try {
    await db.exec("update native_purchase_recovery set check_after = now() - interval '1 second'");
    const newer = new NativePurchaseRecovery(db, { android: async claim =>
      fact(claim, { state: "revoked", eventAt: claim.eventAt, eventId: "refund-signed-at-same-time" }) });
    expect(await newer.sweep()).toMatchObject({ claimed: 1, applied: 1 });
  } finally {
    answer.open();
  }
  expect(await first).toMatchObject({ claimed: 1, applied: 0, skipped: 1 });
  expect((await member()).state).toBe("revoked");
  expect((await db.query("select 1 from entitlement_events where event_id like 'native-recovery:%'")).rows).toHaveLength(1);
});

it("exposes counts only under the existing internal auth, with Apple and Play independent", async () => {
  await fixturePurchase();
  await fixturePurchase({ platform: "ios", order: "fixture-original-apple" });
  const { adapter } = playFixture();
  const job = new NativePurchaseRecovery(db, { android: adapter, ios: async claim => fact(claim) });
  const app = billingJobRoutes({ enabled: true, apple: true, google: true,
    service: new EntitlementService(db, { enabled: true }) }, {
    token: JOB_TOKEN, emails: new BillingEmails(db, { sendCode: async () => {} }, false), nativeRecovery: job,
  }, () => new Date());
  const denied = await app.request("/native-recovery", { method: "POST" });
  expect(denied.status).toBe(404);
  const ok = await app.request("/native-recovery", { method: "POST", headers: { authorization: "Bearer " + JOB_TOKEN } });
  expect(ok.status).toBe(200);
  expect(await ok.json()).toEqual({ claimed: 2, applied: 2, skipped: 0, unavailable: 0 });
  expect(ok.headers.get("Cache-Control")).toBe("no-store");
});
