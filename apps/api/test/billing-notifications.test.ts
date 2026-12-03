import { PGlite } from "@electric-sql/pglite";
import { beforeAll, beforeEach, afterAll, expect, it, vi } from "vitest";
import { generateKeyPair, exportJWK, exportPKCS8, jwtVerify, createLocalJWKSet, SignJWT } from "jose";
import { createApp } from "../src/app";
import { migrate, type Db } from "../src/db";
import { EntitlementService, PRODUCTS, googleAccountId } from "../src/entitlements";
import { AppleVerifier, Environment } from "../src/billing/apple";
import { GoogleOidcAuthenticator, googlePlayAccessToken } from "../src/billing/google-auth";
import type { GoogleSubscription } from "../src/billing/google";
import { testCertificates } from "./store-certificates";

let lite: PGlite, db: Db, user: string, service: EntitlementService, app: ReturnType<typeof createApp>;
let certs: ReturnType<typeof testCertificates>, apple: AppleVerifier, instant: number, keyPair: Awaited<ReturnType<typeof generateKeyPair>>;
let google: GoogleSubscription;
const audience = "https://api.fixture.invalid/billing/google/rtdn", email = "push@fixture.iam.gserviceaccount.com";
const getSubscription = vi.fn(async () => google);
const makeToken = async (patch: Record<string, unknown> = {}) => new SignJWT({ email, email_verified: true, ...patch }).setProtectedHeader({ alg: "RS256", kid: "fixture-key" })
  .setIssuer("https://accounts.google.com").setAudience(audience).setSubject("synthetic-push-identity").setIssuedAt().setExpirationTime("1h").sign(keyPair.privateKey);
function rebuild(enabled = true, stores = true) {
  app = createApp({ db, now: () => new Date(), jwtSecret: "fixture-secret-over-32-characters-long", codePepper: "fixture-pepper-over-16", mailer: { sendCode: async () => {} }, webOrigins: [], entitlementsEnabled: enabled,
    billing: { enabled: true, service, apple: stores, google: stores } });
}
beforeAll(async () => {
  lite = new PGlite(); db = { query: (q, p) => lite.query(q, p) as never, exec: s => lite.exec(s) }; await migrate(db);
  certs = testCertificates(); apple = new AppleVerifier({ bundleId: "com.knightaiav.dandelist", environment: Environment.SANDBOX }, [certs.root]);
  keyPair = await generateKeyPair("RS256", { extractable: true });
});
afterAll(async () => { await lite.close(); });
beforeEach(async () => {
  await db.exec("truncate users cascade"); instant = Date.now(); getSubscription.mockClear();
  user = (await db.query<{ id: string }>("insert into users(email)values('notifications@fixture.invalid')returning id")).rows[0]!.id;
  const publicKey = { ...await exportJWK(keyPair.publicKey), kid: "fixture-key", alg: "RS256", use: "sig" };
  service = new EntitlementService(db, { enabled: true, apple, google: { getSubscription }, googlePush: new GoogleOidcAuthenticator(audience, email, createLocalJWKSet({ keys: [publicKey] })), packageName: "com.knightaiav.dandelist" });
  google = { subscriptionState: "SUBSCRIPTION_STATE_ACTIVE", latestOrderId: "GPA.FIXTURE", externalAccountIdentifiers: { obfuscatedExternalAccountId: googleAccountId(user) }, lineItems: [{ productId: PRODUCTS.monthly, expiryTime: new Date(instant + 30 * 86400000).toISOString(), offerPhase: { basePrice: {} } }] };
  rebuild();
});
const post = (path: string, body: unknown, authorization?: string) => app.request(path, { method: "POST", headers: { "Content-Type": "application/json", ...(authorization ? { Authorization: authorization } : {}) }, body: JSON.stringify(body) });
function notification(patch: Record<string, unknown> = {}) {
  const transaction = certs.jws({ transactionId: "fixture_tx", originalTransactionId: "fixture_original", bundleId: "com.knightaiav.dandelist", productId: PRODUCTS.monthly,
    purchaseDate: instant - 1000, originalPurchaseDate: instant - 1000, expiresDate: instant + 30 * 86400000, quantity: 1, type: "Auto-Renewable Subscription", inAppOwnershipType: "PURCHASED", signedDate: instant, environment: "Sandbox", appAccountToken: user });
  return certs.jws({ notificationType: "SUBSCRIBED", notificationUUID: "fixture_notification", version: "2.0", signedDate: instant,
    data: { bundleId: "com.knightaiav.dandelist", environment: "Sandbox", signedTransactionInfo: transaction }, ...patch });
}
const envelope = (eventTime = instant) => ({ message: { messageId: "fixture-message", data: Buffer.from(JSON.stringify({ packageName: "com.knightaiav.dandelist", eventTimeMillis: String(eventTime), subscriptionNotification: { purchaseToken: "fixture_purchase", notificationType: 2 } })).toString("base64") } });
const appleTestData = { bundleId: "com.knightaiav.dandelist", appAppleId: 123456789, environment: "Sandbox" };
const appleTest = (data = appleTestData) => notification({ notificationType: "TEST", data });
const googleTest = (patch: Record<string, unknown> = {}) => ({ message: {
  messageId: "fixture-test-message", data: Buffer.from(JSON.stringify({
    version: "1.0", packageName: "com.knightaiav.dandelist", eventTimeMillis: String(instant),
    testNotification: { version: "1.0" }, ...patch,
  })).toString("base64"),
}, subscription: "projects/fixture/subscriptions/dandelist-rtdn" });
async function expectNoEntitlementEvent() {
  expect((await db.query("select * from entitlement_events")).rows).toHaveLength(0);
  expect((await db.query("select * from entitlement_purchases")).rows).toHaveLength(0);
}
it("acknowledges Apple's signed app-bound test notification without an entitlement write", async () => {
  const response = await post("/billing/apple/notifications", { signedPayload: appleTest() });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ received: true });
  await expectNoEntitlementEvent();
});
it("rejects Apple test notifications with the wrong app, environment or signature and keeps real events transaction-bound", async () => {
  const signed = appleTest().split(".");
  signed[2] = Buffer.alloc(64).toString("base64url");
  for (const signedPayload of [
    appleTest({ ...appleTestData, bundleId: "com.other.app" }),
    appleTest({ ...appleTestData, environment: "Production" }),
    signed.join("."),
    notification({ notificationType: "TEST" }),
    notification({ data: appleTestData }),
  ]) {
    expect((await post("/billing/apple/notifications", { signedPayload })).status).toBe(400);
  }
  await expectNoEntitlementEvent();
});
it("acknowledges the authorized Google Play test push without a Play API call or entitlement write", async () => {
  const response = await post("/billing/google/rtdn", googleTest(), "Bearer " + await makeToken());
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ received: true });
  expect(getSubscription).not.toHaveBeenCalled();
  await expectNoEntitlementEvent();
});
it("logs only the notification type after Google accepts a push", async () => {
  const log = vi.spyOn(console, "info").mockImplementation(() => {});
  try {
    const auth = "Bearer " + await makeToken();
    expect((await post("/billing/google/rtdn", googleTest(), "Bearer rejected")).status).toBe(401);
    expect((await post("/billing/google/rtdn", googleTest(), auth)).status).toBe(200);
    await service.linkGooglePurchase(user, "fixture_purchase");
    expect((await post("/billing/google/rtdn", envelope(), auth)).status).toBe(200);
    expect(log.mock.calls.filter(([label]) => label === "google_rtdn_accepted")).toEqual([
      ["google_rtdn_accepted", '{"notificationType":"test"}'],
      ["google_rtdn_accepted", '{"notificationType":2}'],
    ]);
  } finally {
    log.mockRestore();
  }
});
it("rejects Google test pushes with a different package, bad test data, or mixed notification types", async () => {
  const authorization = "Bearer " + await makeToken();
  for (const patch of [
    { packageName: "com.other.app" },
    { testNotification: null },
    { testNotification: { version: "0.0" } },
    { subscriptionNotification: { purchaseToken: "fixture_token", notificationType: 2 } },
    { voidedPurchaseNotification: {} },
  ]) {
    expect((await post("/billing/google/rtdn", googleTest(patch), authorization)).status).toBe(401);
  }
  expect((await post("/billing/google/rtdn", googleTest())).status).toBe(401);
  expect(getSubscription).not.toHaveBeenCalled();
  await expectNoEntitlementEvent();
});
it("mounted Apple V2 endpoint verifies both JWS layers offline without user auth", async () => {
  const body = { signedPayload: notification() };
  expect((await post("/billing/apple/notifications", body)).status).toBe(200);
  expect((await service.read(user)).state).toBe("active");
  expect((await post("/billing/apple/notifications", body)).status).toBe(200);
  expect((await db.query("select * from entitlement_purchases")).rows).toHaveLength(1);
});
it("mounted Apple endpoint rejects an invalid signed payload", async () => {
  expect((await post("/billing/apple/notifications", { signedPayload: "invalid" })).status).toBe(400);
  expect((await db.query("select * from entitlement_purchases")).rows).toHaveLength(0);
});
it("mounted Apple endpoint rejects a tampered outer JWS even when its inner transaction is valid", async () => {
  const signed = notification(); const parts = signed.split("."); parts[2] = "AAAA" + parts[2]!.slice(4);
  expect((await post("/billing/apple/notifications", { signedPayload: parts.join(".") })).status).toBe(400);
  expect((await db.query("select * from entitlement_purchases")).rows).toHaveLength(0);
});
it("mounted Google endpoint accepts verified OIDC and decodes the Pub/Sub envelope", async () => {
  await service.linkGooglePurchase(user, "fixture_purchase"); getSubscription.mockClear();
  expect((await post("/billing/google/rtdn", envelope(), "Bearer " + await makeToken())).status).toBe(200);
  expect(getSubscription).toHaveBeenCalledTimes(1); expect((await service.read(user)).state).toBe("active");
});
it("rejects a test-marked lookup on public RTDN and accepts the real renewal without losing its event", async () => {
  const originalExpiry = google.lineItems[0]!.expiryTime;
  await service.linkGooglePurchase(user, "fixture_purchase");
  const futureExpiry = new Date(instant + 60 * 86400000).toISOString();
  google.lineItems[0]!.expiryTime = futureExpiry;
  google.testPurchase = {};
  const auth = "Bearer " + await makeToken();
  const event = envelope(Date.now() + 1000);
  expect((await post("/billing/google/rtdn", event, auth)).status).toBe(401);
  expect(new Date((await service.read(user)).expires_at!).toISOString()).toBe(originalExpiry);
  delete google.testPurchase;
  expect((await post("/billing/google/rtdn", event, auth)).status).toBe(200);
  expect(new Date((await service.read(user)).expires_at!).toISOString()).toBe(futureExpiry);
});
it("Google endpoint rejects a missing token before any Play call", async () => {
  expect((await post("/billing/google/rtdn", envelope())).status).toBe(401); expect(getSubscription).not.toHaveBeenCalled();
});
it.each(["audience", "identity", "email-unverified", "issuer", "expired", "signature"])("Google OIDC rejects wrong %s before any Play call", async kind => {
  await service.linkGooglePurchase(user, "fixture_purchase"); getSubscription.mockClear();
  const signer = kind === "signature" ? (await generateKeyPair("RS256")).privateKey : keyPair.privateKey;
  const token = await new SignJWT({ email: kind === "identity" ? "other@fixture.invalid" : email, email_verified: kind !== "email-unverified" })
    .setProtectedHeader({ alg: "RS256", kid: "fixture-key" }).setIssuer(kind === "issuer" ? "https://evil.fixture.invalid" : "https://accounts.google.com")
    .setAudience(kind === "audience" ? "https://other.fixture.invalid" : audience).setSubject("synthetic").setIssuedAt().setExpirationTime(kind === "expired" ? "0s" : "1h").sign(signer);
  expect((await post("/billing/google/rtdn", envelope(), "Bearer " + token)).status).toBe(401);
  expect((await post("/billing/google/rtdn", googleTest(), "Bearer " + token)).status).toBe(401);
  expect(getSubscription).not.toHaveBeenCalled();
});
it.each([false, true])("store endpoints absent when unconfigured or membership off: %s", async enabled => {
  rebuild(enabled, false);
  expect((await post("/billing/apple/notifications", { signedPayload: notification() })).status).toBe(404);
  expect((await post("/billing/google/rtdn", envelope(), "Bearer " + await makeToken())).status).toBe(404);
});
it("store endpoints absent when membership off despite injected configuration", async () => {
  rebuild(false, true); expect((await post("/billing/apple/notifications", { signedPayload: notification() })).status).toBe(404);
  expect((await post("/billing/google/rtdn", envelope(), "Bearer " + await makeToken())).status).toBe(404);
});
it("Play identity exchange is lazy, scoped, cached and uses an injected transport", async () => {
  const request = vi.fn(async (_url: Parameters<typeof fetch>[0], _init?: RequestInit) => Response.json({ access_token: "synthetic-access-token", expires_in: 3600 }));
  const access = googlePlayAccessToken({ client_email: "reader@fixture.iam.gserviceaccount.com", private_key: await exportPKCS8(keyPair.privateKey) }, request);
  expect(request).not.toHaveBeenCalled(); expect(await access()).toBe("synthetic-access-token"); expect(await access()).toBe("synthetic-access-token"); expect(request).toHaveBeenCalledTimes(1);
  const [url, init] = request.mock.calls[0]!; expect(url).toBe("https://oauth2.googleapis.com/token");
  expect(init).toMatchObject({ method: "POST", redirect: "error", signal: expect.any(AbortSignal) });
  const form = new URLSearchParams(String(init?.body)); expect(form.get("grant_type")).toBe("urn:ietf:params:oauth:grant-type:jwt-bearer");
  const { payload } = await jwtVerify(form.get("assertion")!, keyPair.publicKey, { issuer: "reader@fixture.iam.gserviceaccount.com", audience: "https://oauth2.googleapis.com/token" });
  expect(payload.scope).toBe("https://www.googleapis.com/auth/androidpublisher");
});
