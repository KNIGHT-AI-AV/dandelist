import { createHash } from "node:crypto";
import { PRODUCTS, googleAccountId } from "../entitlements";
import { googlePhaseIsTrial } from "./google";
import { DANDELIST_PLAY_PACKAGE, playRootOrderId, type PlaySubscriptionClient } from "./play-client";
import type { NativeRecoveryAdapter, NativeRecoveryFact } from "./native-recovery";

type PlayReads = Pick<PlaySubscriptionClient, "getPurchaseTokenForOrder" | "getRecoverySubscription">;
const products = new Set<string>(Object.values(PRODUCTS));
const states: Partial<Record<string, NativeRecoveryFact["state"]>> = {
  SUBSCRIPTION_STATE_ACTIVE: "active",
  SUBSCRIPTION_STATE_CANCELED: "active",
  SUBSCRIPTION_STATE_IN_GRACE_PERIOD: "grace",
  SUBSCRIPTION_STATE_EXPIRED: "expired",
  SUBSCRIPTION_STATE_ON_HOLD: "revoked",
  SUBSCRIPTION_STATE_PAUSED: "revoked",
};

/** Use the original order only to recover the already-bound token in memory. */
export function createPlayRecoveryAdapter(client: PlayReads, packageName: string): NativeRecoveryAdapter {
  return async claim => {
    if (claim.platform !== "android" || packageName !== DANDELIST_PLAY_PACKAGE
        || !playRootOrderId.test(claim.originalTransactionId) || !products.has(claim.product)) return null;
    const token = await client.getPurchaseTokenForOrder(packageName, claim.originalTransactionId);
    if (createHash("sha256").update(token).digest("hex") !== claim.externalKey) return null;
    const subscription = await client.getRecoverySubscription(packageName, token);
    // Ordinary paid reconciliation and license-test verification remain inverse realms.
    if (Object.hasOwn(subscription, "testPurchase")
        || subscription.externalAccountIdentifiers?.obfuscatedExternalAccountId !== googleAccountId(claim.userId)
        || subscription.lineItems.length !== 1) return null;
    const line = subscription.lineItems[0]!;
    if (line.productId !== claim.product) return null;
    const status = subscription.subscriptionState;
    const state = states[status];
    if (!state) return null;
    const grants = state === "active" || state === "grace";
    // Success order only for a grant. The deprecated latestOrderId can refer
    // to a pending or declined order and suffices only to scope a negative fact.
    const order = line.latestSuccessfulOrderId ?? (grants ? "" : subscription.latestOrderId);
    if (!order || order.split("..")[0] !== claim.originalTransactionId) return null;
    if (grants && (googlePhaseIsTrial(line) || typeof line.autoRenewingPlan?.autoRenewEnabled !== "boolean")) return null;
    const expiresAt = new Date(line.expiryTime);
    const cancelAtPeriodEnd = status === "SUBSCRIPTION_STATE_CANCELED" || line.autoRenewingPlan?.autoRenewEnabled === false;
    return { product: line.productId, state, expiresAt, eventAt: claim.claimedAt, cancelAtPeriodEnd,
      eventId: [order, state, expiresAt.toISOString(), cancelAtPeriodEnd].join(":") };
  };
}
