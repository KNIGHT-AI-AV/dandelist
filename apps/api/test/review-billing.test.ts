import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { openDb, migrate } from "../src/db";
import { AI_CONSENT_VERSION } from "../src/consent";
import { AppleVerifier, Environment } from "../src/billing/apple";
import { APPLE_SANDBOX_NOTIFICATION_PATH, createReviewHandler } from "../src/billing/review";
import { EntitlementService, PRODUCTS } from "../src/entitlements";
import { signAccess } from "../src/tokens";
import { fixturePolicy } from "./fixture-app";
import { testCertificates } from "./store-certificates";

const reviewer = { email: "reviewer@fixture.invalid", code: "123456" };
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

beforeAll(async () => {
  productionDb = await openDb("pglite:");
  reviewDb = await openDb("pglite:");
  // The native engine's initial extension/migration remains deterministic across both separate databases.
  await migrate(productionDb);
  await migrate(reviewDb);
  const policy = fixturePolicy(now(), { dailyUsd: 0.2, totalUsd: 1 });
  policy.limits.callUsd = 0.05;
  app = createReviewHandler({
    db: productionDb, now, jwtSecret: "synthetic-production-secret-length-32", codePepper: "synthetic-production-pepper",
    mailer: { sendCode: mail }, webOrigins: [], entitlementsEnabled: true,
    billing: { enabled: true, apple: true, google: false, service: new EntitlementService(productionDb, { enabled: true, apple: productionApple }) },
  }, {
    db: reviewDb, jwtSecret: reviewKey,
    codePepper: "synthetic-review-pepper", reviewLogin: reviewer,
    inference: { apiKey: "synthetic-no-provider", keyOrganizationVerified: true, policy },
  }, sandboxApple);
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
  expect((await request("/me/membership", undefined, review.accessToken)).status).toBe(403);
  expect((await request("/me/consent", { version: AI_CONSENT_VERSION }, review.accessToken)).status).toBe(200);
  expect(await (await request("/me/membership", undefined, review.accessToken)).json()).toMatchObject({
    tier: "free", source: null, available: true, surfaces: expect.arrayContaining(["S8"]),
  });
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
