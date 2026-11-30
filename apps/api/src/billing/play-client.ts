import { googlePhaseIsTrial, type GooglePlayClient, type GoogleSubscription } from "./google";

export const DANDELIST_PLAY_PACKAGE = "com.knightaiav.dandelist";
export const playRootOrderId = /^GPA\.\d{4}-\d{4}-\d{4}-\d{5}$/;
const endpoint = "https://androidpublisher.googleapis.com/androidpublisher/v3/applications/";
type PlaySubscription = GoogleSubscription & {
  lineItems: (GoogleSubscription["lineItems"][number] & { latestSuccessfulOrderId?: string })[];
};

/** A read-only Play API client. Credential refresh is supplied by the deployment's existing identity provider. */
export class PlaySubscriptionClient implements GooglePlayClient {
  constructor(private accessToken: () => Promise<string>, private request: typeof fetch = fetch) {}
  private async getJson<T>(url: URL): Promise<T> {
    const bearer = await this.accessToken();
    if (!bearer || /[\r\n]/.test(bearer)) throw new Error("Play identity unavailable");
    try {
      const response = await this.request(url.href, {
        method: "GET", headers: { Authorization: `Bearer ${bearer}` }, redirect: "error", signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) throw new Error();
      const text = await response.text();
      if (text.length > 200_000) throw new Error();
      return JSON.parse(text) as T;
    } catch {
      throw new Error("Play verification unavailable");
    }
  }
  async getPurchaseTokenForOrder(packageName: string, orderId: string): Promise<string> {
    if (packageName !== DANDELIST_PLAY_PACKAGE || !playRootOrderId.test(orderId)) throw new Error("Invalid Play order request");
    const url = new URL(`${endpoint}${packageName}/orders/${encodeURIComponent(orderId)}`);
    url.searchParams.set("fields", "orderId,purchaseToken");
    const result = await this.getJson<{ orderId?: string; purchaseToken?: string }>(url);
    const token = result?.purchaseToken;
    if (result?.orderId !== orderId || typeof token !== "string" || !token || token.length > 16_000) {
      throw new Error("Invalid Play order response");
    }
    return token;
  }
  async getSubscription(packageName: string, purchaseToken: string): Promise<PlaySubscription> {
    return this.subscription(packageName, purchaseToken);
  }
  async getRecoverySubscription(packageName: string, purchaseToken: string): Promise<PlaySubscription> {
    return this.subscription(packageName, purchaseToken,
      "subscriptionState,latestOrderId,testPurchase,externalAccountIdentifiers(obfuscatedExternalAccountId),lineItems(productId,expiryTime,latestSuccessfulOrderId,autoRenewingPlan(autoRenewEnabled),offerPhase)");
  }
  private async subscription(packageName: string, purchaseToken: string, fields?: string): Promise<PlaySubscription> {
    if (packageName !== DANDELIST_PLAY_PACKAGE || !purchaseToken || purchaseToken.length > 16_000) throw new Error("Invalid Play purchase request");
    const url = new URL(`${endpoint}${packageName}/purchases/subscriptionsv2/tokens/${encodeURIComponent(purchaseToken)}`);
    if (fields) url.searchParams.set("fields", fields);
    const data = await this.getJson<PlaySubscription>(url);
    const states = new Set(["SUBSCRIPTION_STATE_ACTIVE", "SUBSCRIPTION_STATE_CANCELED", "SUBSCRIPTION_STATE_IN_GRACE_PERIOD", "SUBSCRIPTION_STATE_EXPIRED", "SUBSCRIPTION_STATE_ON_HOLD", "SUBSCRIPTION_STATE_PAUSED"]);
    if (!data || !states.has(data.subscriptionState) || !Array.isArray(data.lineItems) || data.lineItems.length !== 1) throw new Error("Play subscription is not ready");
    const line = data.lineItems[0]!;
    const latestOrderId = data.latestOrderId ?? line?.latestSuccessfulOrderId;
    if (!latestOrderId || !line?.productId || !Number.isFinite(Date.parse(line.expiryTime))) throw new Error("Invalid Play subscription response");
    if (["SUBSCRIPTION_STATE_ACTIVE", "SUBSCRIPTION_STATE_CANCELED"].includes(data.subscriptionState)) googlePhaseIsTrial(line);
    return { ...data, latestOrderId };
  }
}
