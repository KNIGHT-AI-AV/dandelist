export const STORE_PRODUCTS = {
  monthly: "com.knightaiav.dandelist.premium.monthly",
  annual: "com.knightaiav.dandelist.premium.annual",
} as const;
const products = new Set<string>(Object.values(STORE_PRODUCTS));
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface StoreProduct {
  id: string;
  title: string;
  displayPrice: string;
  trialDays: number | null;
  retailPrice?: string;
  offers: { token: string; basePlanId: string; displayPrice: string; retailPrice?: string }[];
}
export interface StorePurchase {
  id: string;
  productId: string;
  platform: "ios" | "android";
  state: "pending" | "purchased" | "unknown";
  token: string | null;
  /** Native SDK purchase object. Never serialize this object or put it in application logs. */
  native: unknown;
}
export interface BillingAccess {
  state: "none" | "trialing" | "active" | "grace" | "expired" | "revoked";
  expiresAt: string | null;
  hasPremiumEntitlement: boolean;
}
export interface VerifiedStorePurchase {
  verified: true;
  userId: string;
  access: BillingAccess;
}
export interface StoreBridge {
  connect(onPurchase: (purchase: StorePurchase) => void, onError: (cancelled: boolean) => void): Promise<void>;
  products(): Promise<StoreProduct[]>;
  eligibleForTrial(productId: string): Promise<boolean>;
  buy(productId: string, userId: string, accountHash: string, offerToken?: string): Promise<void>;
  restore(): Promise<StorePurchase[]>;
  currentPurchases(): Promise<StorePurchase[]>;
  finish(purchase: StorePurchase): Promise<void>;
  close(): Promise<void>;
}
export type StoreState = { status: "idle" | "pending" | "verifying" | "complete" | "cancelled" | "retry"; access?: BillingAccess };
export class StoreRequestCancelled extends Error {}
export interface StoreControllerOptions {
  enabled: boolean;
  userId: string;
  platform: "ios" | "android";
  /** Must remain true only for this signed-in account and its accepted consent version. */
  isCurrent(): boolean;
  accountHash(userId: string): Promise<string>;
  load(): Promise<StoreBridge>;
  verify(purchase: Pick<StorePurchase, "platform" | "productId" | "token">): Promise<VerifiedStorePurchase>;
  onState(state: StoreState): void;
}

/** Purchase results come from store events, never from the dispatch promise or the device clock. */
export class StoreController {
  private bridge?: StoreBridge;
  private preparation?: Promise<void>;
  private shutdown?: Promise<void>;
  private catalogue?: StoreProduct[];
  private catalogueRead?: Promise<StoreProduct[]>;
  private closed = false;
  private buying: string | null = null;
  private pending = new Map<string, Promise<BillingAccess>>();
  private completed = new Set<string>();
  private recovery?: Promise<boolean>;
  constructor(private options: StoreControllerOptions) {}
  private guard() {
    if (!this.options.enabled || this.closed || !uuid.test(this.options.userId) || !this.options.isCurrent()) {
      throw new Error("Store access is unavailable for this session");
    }
  }
  private publish(state: StoreState) { if (!this.closed && this.options.isCurrent()) this.options.onState(state); }
  private async prepare() {
    this.guard();
    if (!this.preparation) this.preparation = this.initialize().catch(async (error) => {
      const bridge = this.bridge; this.bridge = undefined;
      await bridge?.close().catch(() => undefined);
      this.preparation = undefined;
      throw error;
    });
    await this.preparation; this.guard();
  }
  private async initialize() {
    const bridge = await this.options.load();
    try { this.guard(); } catch (error) { await bridge.close(); throw error; }
    this.bridge = bridge;
    await bridge.connect((purchase) => { void this.process(purchase).catch(() => this.publish({ status: "retry" })); }, (cancelled) => {
      this.buying = null;
      this.publish({ status: cancelled ? "cancelled" : "retry" });
    });
    this.guard();
  }
  async list(refresh = false): Promise<StoreProduct[]> {
    await this.prepare();
    if (refresh || !this.catalogue) {
      this.catalogueRead ??= this.bridge!.products().then(found => {
        this.guard();
        return this.catalogue = found.filter(p => products.has(p.id));
      }).finally(() => { this.catalogueRead = undefined; });
      await this.catalogueRead;
    }
    return this.catalogue!.map(p => ({ ...p, offers: p.offers.map(o => ({ ...o })) }));
  }
  async eligibleForTrial(productId: string): Promise<boolean> {
    if (this.options.platform !== "ios" || !(await this.list()).some(p => p.id === productId && p.trialDays === 14)) return false;
    const eligible = await this.bridge!.eligibleForTrial(productId);
    this.guard();
    return eligible;
  }
  async buy(productId: string, mode: "trial" | "subscribe", offerToken?: string, canDispatch = () => true, refreshOffer?: () => Promise<boolean>): Promise<void> {
    this.guard();
    // Set before any await so two rapid taps cannot dispatch two store sheets.
    if (this.buying || this.recovery) throw new Error("A store request is already in progress");
    this.buying = productId;
    try {
      const product = (await this.list()).find(p => p.id === productId);
      if (!product) throw new Error("Product unavailable");
      if (mode === "trial") {
        if (!await this.eligibleForTrial(productId)) {
          throw new Error("Introductory trial unavailable");
        }
      }
      if (this.options.platform === "android" && (!offerToken || !product.offers.some(o => o.token === offerToken))) {
        throw new Error("Choose an available store offer");
      }
      const accountHash = await this.options.accountHash(this.options.userId);
      this.guard();
      if (refreshOffer) {
        if (!await refreshOffer()) throw new Error("Store offer changed");
        this.guard();
      }
      if (!canDispatch()) throw new Error("Store offer changed");
      if (!/^[a-f0-9]{64}$/.test(accountHash)) throw new Error("Invalid store account binding");
      this.publish({ status: "pending" });
      // No automatic retry: a dispatch error may occur after the store accepted the purchase.
      try { await this.bridge!.buy(productId, this.options.userId, accountHash, offerToken); }
      catch (error) {
        this.buying = null;
        this.publish({ status: error instanceof StoreRequestCancelled ? "cancelled" : "retry" });
      }
    } catch (error) { this.buying = null; throw error; }
  }
  private async process(purchase: StorePurchase, mode: "event" | "restore" | "recovery" = "event"): Promise<BillingAccess | undefined> {
    this.guard();
    if (purchase.platform !== this.options.platform || !products.has(purchase.productId)) throw new Error("Unexpected store purchase");
    if (purchase.state === "pending") {
      this.buying ??= purchase.productId;
      this.publish({ status: "pending" });
      return;
    }
    if (purchase.state !== "purchased" || !purchase.id || !purchase.token) throw new Error("Store purchase is incomplete");
    const key = `${purchase.platform}:${purchase.id}`;
    if (this.completed.has(key) && mode === "event") return;
    const running = this.pending.get(key);
    if (running) return running;
    const promise = this.verifyAndFinish(purchase, key, mode === "recovery").finally(() => this.pending.delete(key));
    this.pending.set(key, promise);
    return promise;
  }
  private async verifyAndFinish(purchase: StorePurchase, key: string, silent: boolean) {
    if (!silent) this.publish({ status: "verifying" });
    const result = await this.options.verify({ platform: purchase.platform, productId: purchase.productId, token: purchase.token });
    this.guard();
    if (result.verified !== true || result.userId !== this.options.userId) throw new Error("Purchase was not verified for this account");
    // The service has persisted its decision before the store transaction is acknowledged.
    if (!this.completed.has(key)) {
      try { await this.bridge!.finish(purchase); }
      catch (error) {
        if (!silent) throw error;
        this.guard();
        return result.access;
      }
    }
    this.guard();
    this.completed.add(key);
    if (this.buying === purchase.productId) this.buying = null;
    if (!silent) this.publish({ status: "complete", access: result.access });
    return result.access;
  }
  async restore(): Promise<void> {
    await this.prepare();
    const purchases = await this.bridge!.restore();
    this.guard();
    // Each purchase must independently pass account-bound server verification.
    const results = await Promise.allSettled(purchases.map(purchase => this.process(purchase, "restore")));
    if (results.some(r => r.status === "rejected")) { this.publish({ status: "retry" }); throw new Error("Some store purchases could not be verified"); }
    if (!purchases.length && !this.buying) this.publish({ status: "idle" });
    else if (this.buying) this.publish({ status: "pending" });
  }
  /** A current-entitlements query never opens checkout or forces an Apple account sync. */
  recover(mayContinue: () => boolean): Promise<boolean> {
    this.recovery ??= this.readCurrentPurchases(mayContinue).finally(() => { this.recovery = undefined; });
    return this.recovery;
  }
  private async readCurrentPurchases(mayContinue: () => boolean): Promise<boolean> {
    await this.prepare();
    if (!mayContinue() || this.buying || this.pending.size) throw new Error("Store verification is busy");
    const purchases = await this.bridge!.currentPurchases();
    this.guard();
    const eligible = purchases.filter(p => p.platform === this.options.platform && products.has(p.productId));
    if (eligible.some(p => p.state !== "purchased" || !p.id || !p.token)) throw new Error("Incomplete current store purchase");
    const distinct = new Map(eligible.map(p => [p.id, p]));
    // There are two subscription SKUs. Deduplicate SDK results and bound verifier calls even for a malformed response.
    if (distinct.size > products.size) throw new Error("Unexpected current store purchases");
    let failure = false;
    for (const purchase of distinct.values()) {
      if (!mayContinue()) throw new Error("Store recovery is no longer current");
      try {
        if ((await this.process(purchase, "recovery"))?.hasPremiumEntitlement) return true;
      } catch { failure = true; }
    }
    if (failure || !mayContinue()) throw new Error("Store recovery could not be verified");
    return false;
  }
  close() {
    if (this.shutdown) return this.shutdown;
    this.closed = true;
    this.catalogue = undefined;
    this.completed.clear();
    this.shutdown = (async () => {
      await this.preparation?.catch(() => undefined);
      const bridge = this.bridge; this.bridge = undefined;
      await bridge?.close();
    })();
    return this.shutdown;
  }
}
