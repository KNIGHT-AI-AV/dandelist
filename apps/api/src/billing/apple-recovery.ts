import { createHash } from "node:crypto";
import { AppStoreServerAPIClient, Environment, Status, type JWSRenewalInfoDecodedPayload, type JWSTransactionDecodedPayload, type LastTransactionsItem, type StatusResponse } from "@apple/app-store-server-library";
import type { Env } from "../env";
import { PRODUCTS } from "../entitlements";
import type { AppleVerifier } from "./apple";

const BUNDLE_ID = "com.knightaiav.dandelist";
const REQUEST_TIMEOUT_MS = 5_000;
const MAX_RESPONSE_BYTES = 1_000_000;
const MAX_STATUS_ITEMS = 100;
const CLOCK_SKEW_MS = 5 * 60_000;
const products = new Set<string>(Object.values(PRODUCTS));

type AppleClaim = {
  platform: "ios" | "android"; userId: string; externalKey: string; originalTransactionId: string;
  state: "active" | "grace"; expiresAt: Date; eventAt: Date; claimedAt: Date;
};
type RecoveryState = "active" | "grace" | "expired" | "revoked";
type AppleFact = { product: string; state: RecoveryState; expiresAt: Date; eventAt: Date; cancelAtPeriodEnd: boolean; eventId: string };
type StatusReader = Pick<AppStoreServerAPIClient, "getAllSubscriptionStatuses">;

/** Keep Apple's request signing and response validator with a deadline on the actual request and body. */
class BoundedStatusClient extends AppStoreServerAPIClient {
  protected override async makeFetchRequest(...[path, query, method, body, headers]: Parameters<AppStoreServerAPIClient["makeFetchRequest"]>) {
    if (method !== "GET" || body !== undefined || !/^\/inApps\/v1\/subscriptions\/\d{1,32}$/.test(path)) throw new Error("Invalid Apple status lookup");
    const url = new URL(path, "https://api.storekit.apple.com");
    url.search = query.toString();
    const response = await fetch(url, { method, headers, redirect: "error", signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    let bytes = 0;
    const bounded = response.body?.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        bytes += chunk.byteLength;
        if (bytes > MAX_RESPONSE_BYTES) throw new Error("Apple subscription status response too large");
        controller.enqueue(chunk);
      },
    }));
    // Apple's makeRequest uses the common Fetch status, headers and JSON body interface.
    return new Response(bounded ?? null, response) as unknown as Awaited<ReturnType<AppStoreServerAPIClient["makeFetchRequest"]>>;
  }
}

const isMillis = (value: number | undefined): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0 && Number.isFinite(new Date(value).getTime());
const isOriginalId = (value: string) => /^\d{1,32}$/.test(value);

function recoveryState(tx: JWSTransactionDecodedPayload, renewal: JWSRenewalInfoDecodedPayload, expiry: number, now: number): { state: RecoveryState; expiry: number } {
  if (tx.revocationDate !== undefined) return { state: "revoked", expiry };
  if (expiry > now) return { state: "active", expiry };
  if (renewal.isInBillingRetryPeriod === true && isMillis(renewal.gracePeriodExpiresDate) && renewal.gracePeriodExpiresDate > now) {
    return { state: "grace", expiry: renewal.gracePeriodExpiresDate };
  }
  return { state: "expired", expiry };
}

function statusMatches(state: RecoveryState, status: number | undefined) {
  switch (state) {
    case "active": return status === Status.ACTIVE;
    case "grace": return status === Status.BILLING_GRACE_PERIOD;
    case "expired": return status === Status.EXPIRED || status === Status.BILLING_RETRY;
    case "revoked": return status === Status.REVOKED;
  }
}

function statusItem(response: StatusResponse, original: string) {
  let selected: LastTransactionsItem | undefined;
  let count = 0;
  for (const group of response.data ?? []) {
    if (++count > MAX_STATUS_ITEMS) return;
    for (const item of group.lastTransactions ?? []) {
      if (++count > MAX_STATUS_ITEMS) return;
      if (item.originalTransactionId !== original) continue;
      if (selected) return;
      selected = item;
    }
  }
  return selected;
}

/** Produce a fact from an already linked Apple purchase. The shared coordinator fences the write. */
export function appleStatusRecovery(client: StatusReader, verifier: AppleVerifier) {
  return async (claim: AppleClaim): Promise<AppleFact | null> => {
    const original = claim.originalTransactionId;
    const now = claim.claimedAt.getTime();
    if (claim.platform !== "ios" || claim.externalKey !== original || !isOriginalId(original) ||
        !Number.isFinite(now) || !Number.isFinite(claim.expiresAt.getTime()) || !Number.isFinite(claim.eventAt.getTime())) return null;

    const response = await client.getAllSubscriptionStatuses(original).catch(() => { throw new Error("Apple subscription status lookup failed"); });
    const { bundleId, environment, appAppleId } = verifier.config;
    if (response.bundleId !== bundleId || response.environment !== environment ||
        (environment === Environment.PRODUCTION && response.appAppleId !== appAppleId)) return null;
    const item = statusItem(response, original);
    if (!item?.signedTransactionInfo || !item.signedRenewalInfo) return null;

    const [tx, renewal] = await Promise.all([
      verifier.transaction(item.signedTransactionInfo),
      verifier.renewal(item.signedRenewalInfo),
    ]).catch(() => { throw new Error("Apple subscription status signature verification failed"); });
    const userId = claim.userId.toLowerCase();
    const product = tx.productId;
    if (tx.originalTransactionId !== original || renewal.originalTransactionId !== original ||
        tx.appAccountToken?.toLowerCase() !== userId ||
        (renewal.appAccountToken !== undefined && renewal.appAccountToken.toLowerCase() !== userId) ||
        tx.type !== "Auto-Renewable Subscription" || !tx.transactionId || !product || !products.has(product) ||
        renewal.productId !== product || tx.isUpgraded ||
        (renewal.autoRenewStatus !== 0 && renewal.autoRenewStatus !== 1)) return null;

    const { expiresDate, purchaseDate, signedDate, revocationDate } = tx;
    if (!isMillis(expiresDate) || !isMillis(purchaseDate) || !isMillis(signedDate) || !isMillis(renewal.signedDate) ||
        expiresDate <= purchaseDate || purchaseDate > signedDate + CLOCK_SKEW_MS ||
        Math.max(signedDate, renewal.signedDate) > now + CLOCK_SKEW_MS ||
        (revocationDate !== undefined && (!isMillis(revocationDate) || revocationDate < purchaseDate || revocationDate > signedDate + CLOCK_SKEW_MS))) return null;

    const { state, expiry } = recoveryState(tx, renewal, expiresDate, now);
    if (!statusMatches(state, item.status)) return null;
    // A fresh renewal JWS cannot make a superseded period authoritative over a later verified paid period.
    if (claim.state === "active" && expiresDate < claim.expiresAt.getTime()) return null;
    if (state === "expired" && claim.expiresAt.getTime() > now) return null;
    if (state === "revoked" && claim.state === "grace" && revocationDate! < claim.eventAt.getTime()) return null;
    if (state === "active" || state === "grace") {
      if (expiry <= claim.expiresAt.getTime() || tx.offerType === 1 && tx.offerDiscountType === "FREE_TRIAL") return null;
    }
    const eventAt = state === "revoked" ? signedDate : Math.max(signedDate, renewal.signedDate);
    if (eventAt < claim.eventAt.getTime()) return null;
    const cancelAtPeriodEnd = renewal.autoRenewStatus === 0;
    const evidence = [original, tx.transactionId, product, state, expiry, eventAt, cancelAtPeriodEnd, revocationDate];
    const eventId = createHash("sha256").update(JSON.stringify(evidence)).digest("hex");
    return { product, state, expiresAt: new Date(expiry), eventAt: new Date(eventAt), cancelAtPeriodEnd, eventId };
  };
}

type AppleRecoveryEnv = Pick<Env, "BILLING_APPLE_RECOVERY_ENABLED" | "BILLING_APPLE_IAP_ISSUER_ID" | "BILLING_APPLE_IAP_KEY_ID" | "BILLING_APPLE_IAP_PRIVATE_KEY">;

export function createAppleRecoveryAdapter(env: AppleRecoveryEnv, verifier?: AppleVerifier) {
  if (!env.BILLING_APPLE_RECOVERY_ENABLED) return;
  const { BILLING_APPLE_IAP_ISSUER_ID: issuer, BILLING_APPLE_IAP_KEY_ID: keyId, BILLING_APPLE_IAP_PRIVATE_KEY: privateKey } = env;
  if (!issuer || !keyId || !privateKey || verifier?.config.bundleId !== BUNDLE_ID || verifier.config.environment !== Environment.PRODUCTION || !verifier.config.appAppleId) {
    throw new Error("Apple recovery requires the production verifier and an In-App Purchase API key");
  }
  const client = new BoundedStatusClient(privateKey, keyId, issuer, BUNDLE_ID, Environment.PRODUCTION);
  return appleStatusRecovery(client, verifier);
}
