import type { Purchase, ProductSubscription } from "expo-iap";
import { Linking } from "react-native";
import { STORE_PRODUCTS, StoreRequestCancelled, type StoreBridge, type StoreProduct, type StorePurchase } from "./store-core";

const playPackage = "com.knightaiav.dandelist";
const appleSubscriptions = "https://apps.apple.com/account/subscriptions";
const playSubscriptions = "https://play.google.com/store/account/subscriptions";

export async function manageStoreSubscriptions(store: "ios" | "android", device: string, productId?: string) {
  if (store === "ios" && device === "ios") {
    const { showManageSubscriptionsIOS } = await import("expo-iap");
    await showManageSubscriptionsIOS();
    return;
  }
  const destination = store === "ios" ? appleSubscriptions : productId && Object.values<string>(STORE_PRODUCTS).includes(productId)
    ? `${playSubscriptions}?sku=${encodeURIComponent(productId)}&package=${playPackage}` : playSubscriptions;
  await Linking.openURL(destination);
}

/** Import the native SDK only after the account/consent/feature gate authorizes store work. */
export async function nativeStore(platform: "ios" | "android"): Promise<StoreBridge> {
  const sdk = await import("expo-iap");
  const listeners: { remove(): void }[] = [];
  const appleGroups = new Map<string, string>();
  const isCancelled = (error: unknown) => typeof error === "object" && error !== null && "code" in error && error.code === sdk.ErrorCode.UserCancelled;
  const normalize = (purchase: Purchase): StorePurchase => {
    if (purchase.storeId !== (platform === "ios" ? "apple" : "play")) throw new Error("Unsupported purchase store");
    return { id: purchase.id, productId: purchase.productId, platform, state: purchase.purchaseState, token: purchase.purchaseToken ?? null, native: purchase };
  };
  const currentPurchases = async () =>
    (await sdk.getAvailablePurchases({ onlyIncludeActiveItemsIOS: true, alsoPublishToEventListenerIOS: false, includeSuspendedAndroid: false })).map(normalize);
  const product = (p: ProductSubscription): StoreProduct => {
    const trial = p.subscriptionOffers?.find(o => o.paymentMode === "free-trial" && o.type === "introductory");
    const period = trial?.period;
    const trialDays = period?.unit === "week" ? period.value * 7 * (trial?.periodCount ?? 1)
      : period?.unit === "day" ? period.value * (trial?.periodCount ?? 1) : null;
    const monthly = p.id === STORE_PRODUCTS.monthly;
    const retailPrice = p.platform === "ios" && p.typeIOS === "auto-renewable-subscription" && p.subscriptionPeriodNumberIOS === "1" &&
      p.subscriptionPeriodUnitIOS === (monthly ? "month" : "year") && p.displayPrice?.trim();
    return { id: p.id, title: p.title, displayPrice: p.displayPrice, trialDays, ...(retailPrice ? { retailPrice } : {}),
      offers: (p.subscriptionOffers ?? []).flatMap(offer => {
        if (!offer.offerTokenAndroid || !offer.basePlanIdAndroid) return [];
        const phases = offer.pricingPhasesAndroid?.pricingPhaseList ?? [];
        const phase = phases[0];
        // Retail Play uses the paid auto-renewing base plan; its optional app trial is administered separately.
        const retailPrice = phases.length === 1 && phase?.recurrenceMode === 1 && phase.billingPeriod === (monthly ? "P1M" : "P1Y") &&
          Number(phase.priceAmountMicros) > 0 && phase.formattedPrice?.trim();
        return [{ token: offer.offerTokenAndroid, basePlanId: offer.basePlanIdAndroid, displayPrice: offer.displayPrice, ...(retailPrice ? { retailPrice } : {}) }];
      }) };
  };
  return {
    async connect(onPurchase, onError) {
      listeners.push(sdk.purchaseUpdatedListener(purchase => {
        try { onPurchase(normalize(purchase)); } catch { onError(false); }
      }));
      listeners.push(sdk.purchaseErrorListener(error => onError(isCancelled(error))));
      if (!await sdk.initConnection()) throw new Error("Store connection unavailable");
    },
    async products() {
      // A failed/partial refresh must not leave an old eligibility mapping usable.
      appleGroups.clear();
      const list = await sdk.fetchProducts({ skus: Object.values(STORE_PRODUCTS), type: "subs" });
      const subscriptions = (list ?? []).filter((p): p is ProductSubscription => p.type === "subs" && p.platform === platform);
      if (platform === "ios") for (const p of subscriptions) {
        const groupId = p.platform === "ios" ? p.subscriptionGroupIdIOS?.trim() : undefined;
        if (groupId && Object.values<string>(STORE_PRODUCTS).includes(p.id)) appleGroups.set(p.id, groupId);
      }
      return subscriptions.map(product);
    },
    async eligibleForTrial(productId) {
      const groupId = appleGroups.get(productId);
      // Expo IAP6.3/StoreKit expects a subscription GROUP, never a product SKU.
      return platform === "ios" && !!groupId && await sdk.isEligibleForIntroOfferIOS(groupId);
    },
    async buy(productId, userId, accountHash, offerToken) {
      try {
        await sdk.requestPurchase({ type: "subs", request: platform === "ios"
          ? { apple: { sku: productId, appAccountToken: userId, andDangerouslyFinishTransactionAutomatically: false } }
          : { google: { skus: [productId], obfuscatedAccountId: accountHash, subscriptionOffers: [{ sku: productId, offerToken: offerToken! }] } } });
      } catch (error) {
        if (isCancelled(error)) throw new StoreRequestCancelled();
        throw error;
      }
    },
    async restore() {
      if (platform === "ios") await sdk.syncIOS();
      return currentPurchases();
    },
    currentPurchases,
    async finish(purchase) { await sdk.finishTransaction({ purchase: purchase.native as Purchase, isConsumable: false }); },
    async close() { appleGroups.clear(); for (const listener of listeners.splice(0)) listener.remove(); await sdk.endConnection(); },
  };
}
