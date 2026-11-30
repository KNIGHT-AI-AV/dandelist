import { generateKeyPairSync } from "node:crypto";
import { Status, type LastTransactionsItem, type StatusResponse } from "@apple/app-store-server-library";
import { decodeJwt, decodeProtectedHeader } from "jose";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { AppleVerifier, Environment } from "../src/billing/apple";
import { appleStatusRecovery, createAppleRecoveryAdapter } from "../src/billing/apple-recovery";
import { PRODUCTS } from "../src/entitlements";
import { readEnv } from "../src/env";
import { testCertificates } from "./store-certificates";

const bundleId = "com.knightaiav.dandelist";
const original = "10000000000101";
const userId = "10000000-0000-0000-0000-000000000010";
const day = 86_400_000;
const claimAt = (instant: number) => ({
  platform: "ios" as const, userId, externalKey: original, originalTransactionId: original,
  state: "active" as const, expiresAt: new Date(instant - 60_000), eventAt: new Date(instant - day), claimedAt: new Date(instant),
});
let instant: number;
let claimed: ReturnType<typeof claimAt>;
let certs: ReturnType<typeof testCertificates>;
let verifier: AppleVerifier;

beforeAll(() => {
  certs = testCertificates();
  verifier = new AppleVerifier({ bundleId, environment: Environment.SANDBOX }, [certs.root]);
  instant = Date.now();
  claimed = claimAt(instant);
});
afterEach(() => vi.unstubAllGlobals());

function item(status: Status = Status.ACTIVE, tx: Record<string, unknown> = {}, renewal: Record<string, unknown> = {}): LastTransactionsItem {
  return {
    originalTransactionId: original, status,
    signedTransactionInfo: certs.jws({
      type: "Auto-Renewable Subscription", bundleId, environment: Environment.SANDBOX, originalTransactionId: original,
      transactionId: "10000000000102", productId: PRODUCTS.monthly, appAccountToken: userId,
      purchaseDate: instant - 30_000, expiresDate: instant + 30 * day, signedDate: instant, ...tx,
    }),
    signedRenewalInfo: certs.jws({
      originalTransactionId: original, environment: Environment.SANDBOX, productId: PRODUCTS.monthly,
      autoRenewStatus: 1, autoRenewProductId: PRODUCTS.monthly, signedDate: instant, ...renewal,
    }),
  };
}
function reader(items: LastTransactionsItem[], patch: Partial<StatusResponse> = {}) {
  return { getAllSubscriptionStatuses: vi.fn(async () => ({
    bundleId, environment: Environment.SANDBOX, data: [{ subscriptionGroupIdentifier: "dandelist", lastTransactions: items }], ...patch,
  })) };
}
const recover = (entry: LastTransactionsItem, patch?: Partial<StatusResponse>) => appleStatusRecovery(reader([entry], patch), verifier)(claimed);

it("recovers a verified renewal for the known owner and preserves signed cancellation without granting a scheduled SKU", async () => {
  const client = reader([
    { ...item(), originalTransactionId: "10000000000199" },
    item(Status.ACTIVE, {}, { autoRenewStatus: 0, autoRenewProductId: PRODUCTS.annual, appAccountToken: userId }),
  ]);
  const adapter = appleStatusRecovery(client, verifier);
  const fact = await adapter(claimed);
  expect(fact).toEqual({
    product: PRODUCTS.monthly, state: "active", expiresAt: new Date(instant + 30 * day),
    eventAt: new Date(instant), cancelAtPeriodEnd: true, eventId: expect.stringMatching(/^[a-f0-9]{64}$/),
  });
  expect(await adapter(claimed)).toEqual(fact);
  expect(client.getAllSubscriptionStatuses).toHaveBeenCalledWith(original);
});

it("uses a signed grace deadline, then distinguishes retry without grace from a signed revocation", async () => {
  const elapsedTx = { purchaseDate: instant - 30 * day, expiresDate: instant - 60_000 };
  const grace = { isInBillingRetryPeriod: true, gracePeriodExpiresDate: instant + day };
  expect(await recover(item(Status.BILLING_GRACE_PERIOD, elapsedTx, grace))).toMatchObject({
    state: "grace", expiresAt: new Date(instant + day),
  });
  expect(await recover(item(Status.BILLING_RETRY, elapsedTx, { isInBillingRetryPeriod: true }))).toMatchObject({
    state: "expired", expiresAt: new Date(instant - 60_000),
  });
  expect(await recover(item(Status.REVOKED, { revocationDate: instant - 1 }))).toMatchObject({
    state: "revoked", expiresAt: new Date(instant + 30 * day),
  });
});

it("cannot grant or revoke from the unsigned status value alone", async () => {
  expect(await recover(item(Status.BILLING_GRACE_PERIOD, { purchaseDate: instant - day, expiresDate: instant - 60_000 }))).toBeNull();
  expect(await recover(item(Status.REVOKED))).toBeNull();
  expect(await recover({ originalTransactionId: original, status: Status.ACTIVE })).toBeNull();
  expect(await recover({ ...item(), signedRenewalInfo: undefined })).toBeNull();
});

it("rejects cross-account, missing owner, unrelated lineage, conflicting products and superseded transactions", async () => {
  const another = "20000000-0000-0000-0000-000000000020";
  for (const entry of [
    item(Status.ACTIVE, { appAccountToken: another }),
    item(Status.ACTIVE, { appAccountToken: undefined }),
    item(Status.ACTIVE, {}, { appAccountToken: another }),
    item(Status.ACTIVE, { originalTransactionId: "10000000000103" }),
    item(Status.ACTIVE, {}, { originalTransactionId: "10000000000103" }),
    item(Status.ACTIVE, { productId: "other.product" }, { productId: "other.product" }),
    item(Status.ACTIVE, {}, { productId: PRODUCTS.annual }),
    item(Status.ACTIVE, { isUpgraded: true }),
  ]) expect(await recover(entry)).toBeNull();
});

it("verifies both signatures for the correct app and environment", async () => {
  const entry = item();
  const tamper = (jws: string) => jws.replace(/\.[^.]+$/, "." + Buffer.alloc(64).toString("base64url"));
  expect(await recover(entry, { bundleId: "com.other.app" })).toBeNull();
  expect(await recover(entry, { environment: Environment.PRODUCTION })).toBeNull();
  for (const wrong of [
    { ...entry, signedTransactionInfo: tamper(entry.signedTransactionInfo!) },
    { ...entry, signedRenewalInfo: tamper(entry.signedRenewalInfo!) },
    item(Status.ACTIVE, { bundleId: "com.other.app" }),
    item(Status.ACTIVE, { environment: Environment.PRODUCTION }),
    item(Status.ACTIVE, {}, { environment: Environment.PRODUCTION }),
  ]) await expect(recover(wrong)).rejects.toThrow("signature verification failed");
});

it("does not downgrade newer evidence, promote a free trial, or use ambiguous status entries", async () => {
  const active = item();
  const adapter = appleStatusRecovery(reader([active]), verifier);
  expect(await adapter({ ...claimed, eventAt: new Date(instant + 10) })).toBeNull();
  expect(await adapter({ ...claimed, expiresAt: new Date(instant + 31 * day) })).toBeNull();
  expect(await recover(item(Status.ACTIVE, { offerType: 1, offerDiscountType: "FREE_TRIAL" }))).toBeNull();
  expect(await appleStatusRecovery(reader([active, active]), verifier)(claimed)).toBeNull();
  expect(await appleStatusRecovery(reader(Array.from({ length: 101 }, () => active)), verifier)(claimed)).toBeNull();
  const client = reader([active]);
  expect(await appleStatusRecovery(client, verifier)({ ...claimed, externalKey: "../../foreign" })).toBeNull();
  expect(client.getAllSubscriptionStatuses).not.toHaveBeenCalled();
});

it("fails an unverifiable provider lookup without reflecting private payload details", async () => {
  const getAllSubscriptionStatuses = vi.fn(async () => { throw new Error("provider-private-detail"); });
  await expect(appleStatusRecovery({ getAllSubscriptionStatuses }, verifier)(claimed)).rejects.toThrow("Apple subscription status lookup failed");
});

const fixtureEnv = { DATABASE_URL: "pglite:", JWT_SECRET: "synthetic-32-character-signing-value", CODE_PEPPER: "synthetic-pepper-16" };
const recoveryEnv = {
  BILLING_APPLE_RECOVERY_ENABLED: "1", ENTITLEMENTS_ENABLED: "1", BILLING_INTERNAL_TOKEN: "synthetic-32-character-sweep-token",
  BILLING_APPLE_BUNDLE_ID: bundleId, BILLING_APPLE_ENVIRONMENT: "Production", BILLING_APPLE_APP_ID: "6827360772",
  BILLING_APPLE_IAP_KEY_ID: "TESTKEY012", BILLING_APPLE_IAP_ISSUER_ID: "30000000-0000-0000-0000-000000000030",
};
const signingKey = () => generateKeyPairSync("ec", { namedCurve: "prime256v1", privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } }).privateKey;

it("keeps recovery off by default and requires a distinct IAP key and matching Production binding for opt-in", () => {
  const pem = signingKey();
  expect(createAppleRecoveryAdapter(readEnv({ ...fixtureEnv, BILLING_APPLE_IAP_PRIVATE_KEY: "staged-invalid-fixture" }))).toBeUndefined();
  expect(() => readEnv({ ...fixtureEnv, ...recoveryEnv })).toThrow("Invalid Apple In-App Purchase API key");
  expect(() => readEnv({ ...fixtureEnv, ...recoveryEnv, BILLING_APPLE_ENVIRONMENT: "Sandbox", BILLING_APPLE_IAP_PRIVATE_KEY: pem })).toThrow("production verifier");
  const env = readEnv({ ...fixtureEnv, ...recoveryEnv, BILLING_APPLE_IAP_PRIVATE_KEY: pem });
  expect(() => createAppleRecoveryAdapter(env, verifier)).toThrow("production verifier");
});

it("uses the pinned official API client for a bounded, signed, GET-only production status lookup", async () => {
  const env = readEnv({ ...fixtureEnv, ...recoveryEnv, BILLING_APPLE_IAP_PRIVATE_KEY: signingKey() });
  const appAppleId = Number(recoveryEnv.BILLING_APPLE_APP_ID);
  const response = { bundleId, appAppleId, environment: Environment.PRODUCTION, data: [] };
  const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => Response.json(response));
  vi.stubGlobal("fetch", fetch);
  const production = new AppleVerifier({ bundleId, appAppleId, environment: Environment.PRODUCTION });
  const adapter = createAppleRecoveryAdapter(env, production)!;
  expect(fetch).not.toHaveBeenCalled();
  expect(await adapter(claimed)).toBeNull();
  const [url, init] = fetch.mock.calls[0]!;
  expect(String(url)).toBe("https://api.storekit.apple.com/inApps/v1/subscriptions/" + original);
  expect(init).toMatchObject({ method: "GET", redirect: "error", signal: expect.any(AbortSignal) });
  expect(init).not.toHaveProperty("body");
  const jwt = new Headers(init?.headers).get("authorization")!.slice("Bearer ".length);
  expect(decodeProtectedHeader(jwt)).toMatchObject({ alg: "ES256", kid: recoveryEnv.BILLING_APPLE_IAP_KEY_ID });
  expect(decodeJwt(jwt)).toMatchObject({ aud: "appstoreconnect-v1", iss: recoveryEnv.BILLING_APPLE_IAP_ISSUER_ID, bid: bundleId });
  fetch.mockImplementationOnce(async () => Response.json({ ...response, ignored: "x".repeat(1_000_000) }));
  await expect(adapter(claimed)).rejects.toThrow("Apple subscription status lookup failed");
});
