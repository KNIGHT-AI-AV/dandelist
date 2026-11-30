import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { openDb, migrate } from "../src/db";
import { AI_CONSENT_VERSION } from "../src/consent";
import { createApp } from "../src/app";
import { AppleVerifier, Environment } from "../src/billing/apple";
import { APPLE_SANDBOX_NOTIFICATION_PATH, createReviewHandler } from "../src/billing/review";
import type { GoogleSubscription } from "../src/billing/google";
import { EntitlementService, googleAccountId, PRODUCTS } from "../src/entitlements";
import { signAccess } from "../src/tokens";
import { fixturePolicy } from "./fixture-app";
import { testCertificates } from "./store-certificates";

const reviewer = { email: "reviewer@fixture.invalid", code: "123456" };
const freeReviewer = { email: "free-reviewer@fixture.invalid", code: "654321" };
const bundleId = "com.knightaiav.dandelist";
const now = () => new Date();
const certs = testCertificates();
const sandboxApple = new AppleVerifier({ bundleId, environment: Environment.SANDBOX }, [certs.root]);
const productionApple = new AppleVerifier({ bundleId, environment: Environment.PRODUCTION, appAppleId: 6827360772 });
const reviewKey = "synthetic-review-signing-key-length-32";
const mail = vi.fn(async (_to: string, _code: string) => undefined);
let productionDb: Awaited<ReturnType<typeof openDb>>;
let reviewDb: Awaited<ReturnType<typeof openDb>>;
let app: ReturnType<typeof createReviewHandler>;
let productionDeps: Parameters<typeof createReviewHandler>[0];
let reviewDeps: Parameters<typeof createReviewHandler>[1];

beforeAll(async () => {
  productionDb = await openDb("pglite:");
  reviewDb = await openDb("pglite:");
  // The native engine's initial extension/migration remains deterministic across both separate databases.
  await migrate(productionDb);
  await migrate(reviewDb);
  const policy = fixturePolicy(now(), { dailyUsd: 0.2, totalUsd: 1 });
  policy.limits.callUsd = 0.05;
  productionDeps = {
    db: productionDb, now, jwtSecret: "synthetic-production-secret-length-32", codePepper: "synthetic-production-pepper",
    judge: freeReviewer,
    mailer: { sendCode: mail }, webOrigins: [], entitlementsEnabled: true,
    billing: { enabled: true, apple: true, google: false, service: new EntitlementService(productionDb, { enabled: true, apple: productionApple }) },
  };
  reviewDeps = {
    db: reviewDb, jwtSecret: reviewKey,
    codePepper: "synthetic-review-pepper", reviewLogin: reviewer,
    inference: { apiKey: "synthetic-no-provider", keyOrganizationVerified: true, policy },
  };
  app = createReviewHandler(productionDeps, reviewDeps, sandboxApple);
}, 60_000);

afterAll(async () => { await productionDb?.end(); await reviewDb?.end(); });

const request = (path: string, body?: unknown, auth?: string) => app.request(path, {
  method: body === undefined ? "GET" : "POST",
  headers: { ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...(auth ? { Authorization: "Bearer " + auth } : {}),
    "X-Review-Environment": "sandbox" },
  body: body === undefined ? undefined : JSON.stringify(body),
});
type Session = { user: { id: string; analyticsOptOut?: true }; accessToken: string; refreshToken: string };

function transaction(userId: string, patch: Record<string, unknown> = {}) {
  const time = Date.now();
  return certs.jws({
    transactionId: "fixture-apple-new", originalTransactionId: "fixture-apple-original",
    bundleId, productId: PRODUCTS.monthly, purchaseDate: time - 1_000, originalPurchaseDate: time - 1_000,
    expiresDate: time + 86_400_000, signedDate: time, type: "Auto-Renewable Subscription",
    environment: Environment.SANDBOX, appAccountToken: userId, ...patch,
  });
}

function notification(userId: string, type = "REFUND", environment = Environment.SANDBOX, patch: Record<string, unknown> = {}) {
  return certs.jws({
    notificationType: type, notificationUUID: randomUUID(), version: "2.0",
    signedDate: Date.now() + (type === "REFUND" ? 2_000 : 1_000),
    data: { bundleId, environment, signedTransactionInfo: transaction(userId, patch) },
  });
}

it("keeps existing and new free-review sessions in the primary realm while retail review is available", async () => {
  const deps = { ...productionDeps, entitlementsEnabled: false, billing: undefined };
  const primary = createApp(deps);
  const beforeEnablingReview = await primary.request("/auth/email/verify", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(freeReviewer),
  });
  expect(beforeEnablingReview.status).toBe(200);
  const existing = await beforeEnablingReview.json() as Session;
  app = createReviewHandler(deps, reviewDeps, sandboxApple);
  try {
    const sendCode = mail.mock.calls.length;
    expect((await request("/auth/email/start", { email: freeReviewer.email })).status).toBe(204);
    expect((await request("/auth/email/start", { email: reviewer.email })).status).toBe(204);
    expect(mail.mock.calls).toHaveLength(sendCode);
    expect((await request("/auth/email/verify", { ...freeReviewer, code: reviewer.code })).status).toBe(400);
    expect((await request("/auth/email/verify", { ...reviewer, code: freeReviewer.code })).status).toBe(400);

    const [freeResult, retailResult] = await Promise.all([
      request("/auth/email/verify", freeReviewer), request("/auth/email/verify", reviewer),
    ]);
    expect(freeResult.status).toBe(200);
    expect(retailResult.status).toBe(200);
    const free = await freeResult.json() as Session;
    const retail = await retailResult.json() as Session;
    expect(free.user).toEqual(existing.user);
    expect(free.user.analyticsOptOut).toBeUndefined();
    expect(retail.user.analyticsOptOut).toBe(true);
    expect(retail.user.id).not.toBe(free.user.id);
    expect((await productionDb.query("select id from users where email=$1", [reviewer.email])).rows).toHaveLength(0);
    expect((await reviewDb.query("select id from users where email=$1", [freeReviewer.email])).rows).toHaveLength(0);
    expect((await request("/me", undefined, existing.accessToken)).status).toBe(200);
    expect((await primary.request("/me", { headers: { Authorization: "Bearer " + retail.accessToken } })).status).toBe(401);

    for (const session of [existing, retail]) {
      const refreshed = await request("/auth/refresh", { refreshToken: session.refreshToken });
      expect(refreshed.status).toBe(200);
      const next = await refreshed.json() as Session;
      expect(await (await request("/me", undefined, next.accessToken)).json()).toMatchObject({ user: session.user });
      expect((await request("/auth/refresh", { refreshToken: session.refreshToken })).status).toBe(401);
      expect((await request("/me", undefined, session.accessToken)).status).toBe(401);
    }
    expect((await request("/me/consent", { version: AI_CONSENT_VERSION }, free.accessToken)).status).toBe(200);
    expect((await request("/me/membership", undefined, free.accessToken)).status).toBe(404);
    expect((await request("/me/billing/", undefined, free.accessToken)).status).toBe(404);
    expect(await (await request("/config/features")).json()).not.toHaveProperty("membership");
    expect(() => createReviewHandler(deps, { ...reviewDeps, reviewLogin: freeReviewer }, sandboxApple)).toThrow(/must differ/);
  } finally {
    app = createReviewHandler(productionDeps, reviewDeps, sandboxApple);
  }
});

it("isolates login, consent, purchase and Apple lifecycle for the exact same retail API paths", async () => {
  expect((await request("/auth/email/start", { email: reviewer.email.toUpperCase() })).status).toBe(204);
  expect((await request("/auth/email/verify", { email: reviewer.email, code: "000000" })).status).toBe(400);
  expect(mail).not.toHaveBeenCalled();
  const verified = await request("/auth/email/verify", reviewer);
  expect(verified.status).toBe(200);
  const review = await verified.json() as Session;
  expect(review.user.analyticsOptOut).toBe(true);
  expect(await (await request("/me", undefined, review.accessToken)).json()).toMatchObject({ user: review.user });
  expect((await productionDb.query("select id from users where email=$1", [reviewer.email])).rows).toHaveLength(0);

  const signed = transaction(review.user.id);
  expect((await request("/me/billing/apple", { signedTransaction: signed }, review.accessToken)).status).toBe(403);
  expect((await request("/me/billing/", undefined, review.accessToken)).status).toBe(403);
  expect((await request("/me/membership", undefined, review.accessToken)).status).toBe(403);
  expect((await request("/me/consent", { version: AI_CONSENT_VERSION }, review.accessToken)).status).toBe(200);
  expect(await (await request("/me/membership", undefined, review.accessToken)).json()).toMatchObject({
    tier: "free", source: null, available: true, surfaces: expect.arrayContaining(["S8"]),
  });
  expect(await (await request("/me/billing/", undefined, review.accessToken)).json()).toMatchObject({ stores: { ios: true, android: false } });
  expect((await request("/me/billing/trial", { platform: "web" }, review.accessToken)).status).toBe(404);
  expect((await request("/me/billing/apple", { signedTransaction: transaction(randomUUID()) }, review.accessToken)).status).toBe(422);

  const email = "buyer@fixture.invalid";
  expect((await request("/auth/email/start", { email })).status).toBe(204);
  const buyer = await (await request("/auth/email/verify", { email, code: mail.mock.lastCall?.[1] })).json() as Session;
  expect(buyer.user.analyticsOptOut).toBeUndefined();
  expect((await request("/me/consent", { version: AI_CONSENT_VERSION }, buyer.accessToken)).status).toBe(200);
  expect((await request("/me/billing/apple", { signedTransaction: transaction(buyer.user.id) }, buyer.accessToken)).status).toBe(422);
  expect((await request("/me/billing/apple", { signedTransaction: signed }, review.accessToken)).status).toBe(200);
  expect((await request("/me/billing/apple", { signedTransaction: signed }, review.accessToken)).status).toBe(200);
  expect((await reviewDb.query("select * from entitlement_purchases")).rows).toHaveLength(1);
  expect(await (await request("/me/membership", undefined, review.accessToken)).json()).toMatchObject({ tier: "member", source: null });
  expect((await request("/billing/apple/notifications", { signedPayload: notification(review.user.id) }, review.accessToken)).status).toBe(400);
  expect((await request(APPLE_SANDBOX_NOTIFICATION_PATH, { signedPayload: notification(review.user.id, "REFUND", Environment.PRODUCTION) })).status).toBe(400);
  const other = (await reviewDb.query<{ id: string }>("insert into users(email) values ('legacy@fixture.invalid') returning id")).rows[0]!.id;
  const unlisted = notification(other, "SUBSCRIBED", Environment.SANDBOX, { transactionId: "legacy-tx", originalTransactionId: "legacy-orig" });
  expect((await request(APPLE_SANDBOX_NOTIFICATION_PATH, { signedPayload: unlisted })).status).toBe(400);
  const expires = Date.now() + 2 * 86_400_000;
  const renewal = notification(review.user.id, "DID_RENEW", Environment.SANDBOX, { transactionId: "renewal-tx", expiresDate: expires });
  expect((await request(APPLE_SANDBOX_NOTIFICATION_PATH, { signedPayload: renewal })).status).toBe(200);
  expect(await (await request("/me/membership", undefined, review.accessToken)).json()).toMatchObject({
    tier: "member", billing: { expiresAt: new Date(expires).toISOString() },
  });
  expect((await request(APPLE_SANDBOX_NOTIFICATION_PATH, { signedPayload: notification(review.user.id) })).status).toBe(200);
  expect(await (await request("/me/membership", undefined, review.accessToken)).json()).toMatchObject({ tier: "free", source: null });
  expect((await productionDb.query("select * from entitlement_purchases")).rows).toHaveLength(0);
  expect((await reviewDb.query("select id from users where email=$1", [email])).rows).toHaveLength(0);
  expect((await request("/internal/billing/sweep", {}, review.accessToken)).status).toBe(404);

  expect((await request("/auth/refresh", { refreshToken: "review." + "x".repeat(43) })).status).toBe(401);
  expect((await request("/auth/refresh", { refreshToken: "review." + buyer.refreshToken })).status).toBe(401);
  const sessionId = (await reviewDb.query<{ id: string }>("select id from sessions where user_id=$1", [review.user.id])).rows[0]!.id;
  const previousSandboxIssuer = await signAccess(reviewKey, review.user.id, sessionId, Math.floor(Date.now() / 1000));
  expect((await request("/me", undefined, previousSandboxIssuer)).status).toBe(401);
  const rotated = await request("/auth/refresh", { refreshToken: review.refreshToken });
  expect(rotated.status).toBe(200);
  const renewed = await rotated.json() as Session;
  expect((await request("/me", undefined, review.accessToken)).status).toBe(401);
  expect((await request("/auth/refresh", { refreshToken: review.refreshToken })).status).toBe(401);
  expect(await (await request("/me", undefined, renewed.accessToken)).json()).toMatchObject({ user: review.user });
  expect((await request("/auth/refresh", { refreshToken: buyer.refreshToken })).status).toBe(200);
});

it("discovers, verifies and restores Play test purchases only for the authenticated review realm", async () => {
  const getSubscription = vi.fn(async (_packageName: string, _token: string): Promise<GoogleSubscription> => {
    throw new Error("Unexpected Play fixture read");
  });
  app = createReviewHandler({ ...productionDeps, entitlementsEnabled: false, billing: undefined }, reviewDeps, sandboxApple, { getSubscription });
  const purchaseToken = "synthetic-play-purchase";
  expect((await request("/me/billing/google", { purchaseToken })).status).toBe(404);

  const ordinary = "play-ordinary@fixture.invalid";
  await request("/auth/email/start", { email: ordinary });
  const buyer = await (await request("/auth/email/verify", { email: ordinary, code: mail.mock.lastCall?.[1] })).json() as Session;
  expect((await request("/me/consent", { version: AI_CONSENT_VERSION }, buyer.accessToken)).status).toBe(200);
  expect((await request("/me/membership", undefined, buyer.accessToken)).status).toBe(404);
  expect((await request("/me/billing/", undefined, buyer.accessToken)).status).toBe(404);
  expect((await request("/me/billing/google", { purchaseToken }, buyer.accessToken)).status).toBe(404);

  const review = await (await request("/auth/email/verify", reviewer)).json() as Session;
  const publicFeatures = await (await request("/config/features")).json();
  expect(publicFeatures).not.toHaveProperty("membership");
  expect(await (await request("/config/features", undefined, review.accessToken)).json()).toEqual(publicFeatures);
  // With the exact same API calls as the existing retail client, consent and membership are still prerequisites.
  expect((await request("/me/consent", { version: AI_CONSENT_VERSION }, review.accessToken)).status).toBe(200);
  expect(await (await request("/me/membership", undefined, review.accessToken)).json()).toMatchObject({ tier: "free", available: true });
  const storeStatus = await request("/me/billing/", undefined, review.accessToken);
  expect(storeStatus.status).toBe(200);
  expect(storeStatus.headers.get("Cache-Control")).toBe("no-store");
  expect(await storeStatus.json()).toMatchObject({ stores: { ios: true, android: true } });
  expect((await request("/me/billing/trial", { platform: "android" }, review.accessToken)).status).toBe(404);
  expect((await request("/me/billing/google", { purchaseToken, testPurchase: {} }, review.accessToken)).status).toBe(400);
  expect(getSubscription).not.toHaveBeenCalled();

  const expiryTime = new Date(Date.now() + 3_600_000).toISOString();
  const subscription: GoogleSubscription = {
    subscriptionState: "SUBSCRIPTION_STATE_ACTIVE", latestOrderId: "GPA.synthetic-play-order",
    externalAccountIdentifiers: { obfuscatedExternalAccountId: googleAccountId(review.user.id) },
    lineItems: [{ productId: PRODUCTS.monthly, expiryTime, offerPhase: { basePrice: {} } }],
  };
  const verify = (token = review.accessToken) => request("/me/billing/google", { purchaseToken }, token);
  getSubscription.mockResolvedValueOnce(subscription).mockResolvedValueOnce({ ...subscription, testPurchase: null });
  expect((await verify()).status).toBe(422);
  expect((await verify()).status).toBe(422);
  getSubscription.mockResolvedValueOnce({ ...subscription, testPurchase: {}, externalAccountIdentifiers: { obfuscatedExternalAccountId: googleAccountId(buyer.user.id) } });
  expect((await verify()).status).toBe(422);
  getSubscription.mockResolvedValueOnce({ ...subscription, testPurchase: {}, lineItems: [{ ...subscription.lineItems[0]!, productId: "other.product" }] });
  expect((await verify()).status).toBe(422);
  expect((await reviewDb.query("select * from entitlement_purchases where platform='android'")).rows).toHaveLength(0);

  getSubscription.mockResolvedValue({ ...subscription, testPurchase: {} });
  const verified = await verify();
  expect(verified.status).toBe(200);
  expect(await verified.json()).toMatchObject({ verified: true, userId: review.user.id, access: { state: "active", expiresAt: expiryTime, hasPremiumEntitlement: true } });
  expect(getSubscription).toHaveBeenLastCalledWith(bundleId, purchaseToken);
  const refreshed = await (await request("/auth/refresh", { refreshToken: review.refreshToken })).json() as Session;
  expect((await verify(refreshed.accessToken)).status).toBe(200);
  expect(await (await request("/me/membership", undefined, refreshed.accessToken)).json()).toMatchObject({ tier: "member", billing: { platform: "android", plan: "monthly", expiresAt: expiryTime } });
  expect((await reviewDb.query("select * from entitlement_purchases where platform='android'")).rows).toHaveLength(1);
  expect((await productionDb.query("select * from entitlement_purchases")).rows).toHaveLength(0);
});

it("keeps ordinary Play purchases and restores separate from license-test receipts when public billing is enabled", async () => {
  const getSubscription = vi.fn(async (_packageName: string, _token: string): Promise<GoogleSubscription> => {
    throw new Error("Unexpected Play fixture read");
  });
  const billing = {
    ...productionDeps.billing!, google: true,
    service: new EntitlementService(productionDb, { enabled: true, google: { getSubscription }, packageName: bundleId }),
  };
  app = createReviewHandler({ ...productionDeps, billing }, reviewDeps, sandboxApple);
  const email = "paid-play-customer@fixture.invalid";
  await request("/auth/email/start", { email });
  const buyer = await (await request("/auth/email/verify", { email, code: mail.mock.lastCall?.[1] })).json() as Session;
  expect((await request("/me/consent", { version: AI_CONSENT_VERSION }, buyer.accessToken)).status).toBe(200);
  expect(await (await request("/me/billing/", undefined, buyer.accessToken)).json()).toMatchObject({ stores: { android: true } });

  const expiresAt = new Date(Date.now() + 3_600_000).toISOString();
  const subscription: GoogleSubscription = {
    subscriptionState: "SUBSCRIPTION_STATE_ACTIVE", latestOrderId: "GPA.synthetic-production-order",
    externalAccountIdentifiers: { obfuscatedExternalAccountId: googleAccountId(buyer.user.id) },
    lineItems: [{ productId: PRODUCTS.monthly, expiryTime: expiresAt, offerPhase: { basePrice: {} } }],
  };
  const purchaseToken = "synthetic-production-play-purchase";
  const verify = (accessToken: string) => request("/me/billing/google", { purchaseToken }, accessToken);
  getSubscription.mockResolvedValueOnce({ ...subscription, testPurchase: {} }).mockResolvedValueOnce({ ...subscription, testPurchase: null });
  expect((await verify(buyer.accessToken)).status).toBe(422);
  expect((await verify(buyer.accessToken)).status).toBe(422);
  expect(await (await request("/me/membership", undefined, buyer.accessToken)).json()).toMatchObject({ tier: "free" });
  expect((await productionDb.query("select * from entitlement_purchases where user_id=$1", [buyer.user.id])).rows).toHaveLength(0);

  getSubscription.mockResolvedValue(subscription);
  const purchased = await verify(buyer.accessToken);
  expect(purchased.status).toBe(200);
  expect(await purchased.json()).toMatchObject({ verified: true, userId: buyer.user.id, access: { state: "active", expiresAt, hasPremiumEntitlement: true } });
  const restored = await (await request("/auth/refresh", { refreshToken: buyer.refreshToken })).json() as Session;
  expect((await verify(restored.accessToken)).status).toBe(200);
  expect(await (await request("/me/membership", undefined, restored.accessToken)).json()).toMatchObject({ tier: "member", billing: { platform: "android", plan: "monthly", expiresAt } });
  expect((await productionDb.query("select * from entitlement_purchases where user_id=$1", [buyer.user.id])).rows).toHaveLength(1);
  expect((await reviewDb.query("select * from entitlement_purchases where user_id=$1", [buyer.user.id])).rows).toHaveLength(0);
});
