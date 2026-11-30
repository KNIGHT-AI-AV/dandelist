import { useEffect, useRef, useState } from "react";
import { AppState, Platform } from "react-native";
import { currentSignIn } from "../auth";
import type { Plan } from "../membership/checkout";
import type { Membership, MembershipSnapshot } from "../membership/state";
import { canSell } from "../membership/words";
import { manageStoreSubscriptions, nativeStore } from "./native-store";
import { billingService } from "./service";
import { STORE_PRODUCTS, StoreController, type StoreState } from "./store-core";
import copy from "./retail-copy.json";

export type StorePlatform = "ios" | "android";
export const isStorePlatform = (platform: unknown): platform is StorePlatform => platform === "ios" || platform === "android";
export const retailEnabled = () => isStorePlatform(Platform.OS) && process.env.EXPO_PUBLIC_NATIVE_MEMBERSHIP === "1" && process.env.EXPO_PUBLIC_BILLING_SANDBOX !== "1" && copy.status === "CLEANED";
const productIds = { monthly: STORE_PRODUCTS.monthly, yearly: STORE_PRODUCTS.annual } as const;
const RECOVERY_COOLDOWN_MS = 30_000;
const RECOVERY_ATTEMPTS = 2;
const needsRecovery = ({ status, value }: MembershipSnapshot, platform: StorePlatform) =>
  status === "valid" && value?.state === "expired" && value.tier === "free" &&
  value.billing?.recoveryPlatforms?.includes(platform) === true;

export interface RetailPlan { plan: Plan; price: string; appleTrial: boolean; offerToken?: string }
async function catalogue(controller: StoreController, platform: StorePlatform, allowTrial: boolean, refresh: boolean): Promise<RetailPlan[]> {
  const products = await controller.list(refresh);
  return (await Promise.all((["yearly", "monthly"] as const).map(async (plan): Promise<RetailPlan | null> => {
    const product = products.find(p => p.id === productIds[plan]);
    if (!product) return null;
    if (platform === "ios") return product.retailPrice ? {
      plan, price: product.retailPrice, appleTrial: allowTrial && await controller.eligibleForTrial(product.id),
    } : null;
    const offers = product.offers.filter(offer => offer.retailPrice);
    const offer = offers.length === 1 ? offers[0] : undefined;
    return offer?.retailPrice ? { plan, price: offer.retailPrice, appleTrial: false, offerToken: offer.token } : null;
  }))).filter((plan): plan is RetailPlan => !!plan);
}

interface RetailOptions {
  owner: string | null;
  session: number;
  api: Parameters<typeof billingService>[0];
  membership: { read(): MembershipSnapshot; refresh(): Promise<Membership | null> };
  salesOpen: boolean;
  canAct(): boolean;
}
interface RetailSession {
  owner: string;
  session: number;
  platform: StorePlatform;
  controller?: StoreController;
  working: boolean;
  used: boolean;
  status: RetailStatus;
  verified?: { access: boolean };
  recovery: { foreground: boolean; cycle: number; attempts: number; checked: boolean; lastAt: number; timer?: ReturnType<typeof setTimeout> };
}
type RetailStatus = StoreState["status"] | "ready" | "unavailable" | "loading";
interface RetailSnapshot { session: RetailSession; plans: RetailPlan[]; busy: boolean; status: RetailStatus }
export interface NativeMembership {
  platform: StorePlatform;
  plans: RetailPlan[];
  busy: boolean;
  status: RetailStatus;
  load(): Promise<void>;
  purchase(plan: RetailPlan): Promise<void>;
  startTrial(): Promise<void>;
  restore(): Promise<void>;
  manage(biller: StorePlatform, plan?: Plan | null): Promise<void>;
}

/** One connection per accepted sign-in. A submitted purchase can settle after the sheet closes. */
export function useNativeMembership(options: RetailOptions): NativeMembership | undefined {
  const { owner, session, salesOpen } = options;
  const platform = Platform.OS;
  const enabled = retailEnabled() && !!owner && isStorePlatform(platform) && options.membership.read().status !== "off";
  const shouldRecover = isStorePlatform(platform) && needsRecovery(options.membership.read(), platform);
  const latest = useRef(options); latest.current = options;
  const connection = useRef<RetailSession | null>(null);
  const closing = useRef<Promise<void>>(Promise.resolve());
  const [snapshot, setSnapshot] = useState<RetailSnapshot>();
  const current = (s: RetailSession) => connection.current === s && latest.current.owner === s.owner &&
    currentSignIn() === s.session && retailEnabled() && latest.current.membership.read().status !== "off";
  const publish = (s: RetailSession, change: Partial<Omit<RetailSnapshot, "session">>) => {
    if (change.status) s.status = change.status;
    if (current(s)) setSnapshot(previous => ({ session: s, plans: [], busy: false, status: "ready", ...(previous?.session === s ? previous : {}), ...change }));
  };
  useEffect(() => {
    if (!enabled || !owner || !isStorePlatform(platform)) return;
    const s: RetailSession = { owner, session, platform, working: false, used: false, status: "ready",
      recovery: { foreground: AppState.currentState !== "background", cycle: 0, attempts: 0, checked: false, lastAt: -Infinity } };
    connection.current = s;
    setSnapshot({ session: s, plans: [], busy: false, status: "ready" });
    const foreground = AppState.addEventListener("change", state => {
      if (state === "background" && s.recovery.foreground) {
        s.recovery.foreground = false;
        s.recovery.cycle++;
        clearRecoveryTimer(s);
      } else if (state === "active" && !s.recovery.foreground) {
        s.recovery.foreground = true;
        s.recovery.attempts = 0;
        s.recovery.checked = false;
        recover(s);
      }
    });
    return () => {
      foreground.remove();
      clearRecoveryTimer(s);
      connection.current = null;
      closing.current = closing.current.then(() => s.controller?.close()).catch(() => undefined);
    };
  }, [enabled, owner, platform, session]);

  const refresh = (s: RetailSession) => current(s) ? latest.current.membership.refresh() : Promise.resolve(null);
  const refreshVerified = async (s: RetailSession) => {
    const verified = s.verified;
    s.verified = undefined;
    const fresh = await refresh(s);
    if (s.status === "complete" && fresh && (fresh.tier !== "free" || verified && !verified.access)) publish(s, { status: "ready" });
  };
  const backend = (s: RetailSession) => billingService(latest.current.api, s.owner);
  const getController = async (s: RetailSession) => {
    await closing.current;
    const service = backend(s);
    if (!current(s) || !await service.available(s.platform) || !current(s)) throw new Error("Store verifier unavailable");
    if (!s.controller) s.controller = new StoreController({ enabled: true, userId: s.owner, platform: s.platform,
      isCurrent: () => current(s), accountHash: async id => {
        const crypto = await import("expo-crypto");
        return crypto.digestStringAsync(crypto.CryptoDigestAlgorithm.SHA256, id);
      },
      load: () => nativeStore(s.platform), verify: service.verify,
      onState: state => {
        publish(s, { status: state.status });
        if (state.status === "complete") {
          s.verified = { access: state.access?.hasPremiumEntitlement === true };
          if (!s.working) void refreshVerified(s);
        }
      },
    });
    return s.controller;
  };
  const clearRecoveryTimer = (s: RetailSession) => {
    clearTimeout(s.recovery.timer);
    s.recovery.timer = undefined;
  };
  const recover = (s: RetailSession) => {
    const state = s.recovery;
    if (!current(s) || !state.foreground || s.working || state.checked ||
      ["pending", "verifying"].includes(s.status) || state.attempts >= RECOVERY_ATTEMPTS ||
      !needsRecovery(latest.current.membership.read(), s.platform)) return;
    const wait = state.lastAt + RECOVERY_COOLDOWN_MS - Date.now();
    if (wait > 0) {
      state.timer ??= setTimeout(() => { state.timer = undefined; recover(s); }, wait);
      return;
    }
    const cycle = state.cycle;
    const mayContinue = () => current(s) && state.foreground && state.cycle === cycle;
    state.attempts++;
    state.lastAt = Date.now();
    s.working = true;
    publish(s, { busy: true });
    void (async () => {
      try {
        const controller = await getController(s);
        if (!mayContinue()) return;
        const verified = await controller.recover(mayContinue);
        if (!mayContinue()) return;
        // Authoritative membership still comes from the account API. An active receipt followed by
        // a failed refresh must never unblock checkout for a potentially paying member.
        const fresh = verified ? await refresh(s) : null;
        if (mayContinue()) state.checked = !verified || (!!fresh && fresh.tier !== "free");
      } catch { /* The member keeps the ordinary account view, and gets at most one delayed retry. */ }
      finally {
        if (current(s) && s.verified) await refreshVerified(s);
        s.working = false;
        publish(s, { busy: false });
        recover(s);
      }
    })();
  };
  const run = async (operation: (s: RetailSession) => Promise<void>, error: RetailStatus = "unavailable") => {
    const s = connection.current;
    if (!s || !current(s) || s.working || !latest.current.canAct()) return;
    s.working = true;
    publish(s, { busy: true });
    try { await operation(s); }
    catch { publish(s, { status: error }); }
    finally {
      if (s.verified) await refreshVerified(s);
      s.working = false; publish(s, { busy: false });
    }
  };
  const readPlans = async (s: RetailSession, m: Membership) => {
    const controller = await getController(s);
    const plans = await catalogue(controller, s.platform, m.trialEligible, s.used);
    s.used = true;
    publish(s, { plans });
    return { plans, controller };
  };
  const load = () => run(async s => {
    const m = latest.current.membership.read().value;
    if (!latest.current.salesOpen || !m || !canSell(m)) return;
    const previous = s.status;
    if (!["pending", "verifying", "retry", "complete"].includes(previous)) publish(s, { status: "loading", plans: [] });
    const { plans } = await readPlans(s, m);
    if (s.status === "loading") publish(s, { status: plans.length ? "ready" : "unavailable" });
  });
  useEffect(() => {
    if (enabled && salesOpen) void load();
  }, [enabled, salesOpen, owner, session, platform]);
  useEffect(() => {
    const s = connection.current;
    if (enabled && shouldRecover && s) recover(s);
  }, [enabled, shouldRecover, owner, session, platform, snapshot?.busy, snapshot?.status]);

  if (!enabled || !isStorePlatform(platform)) return undefined;
  const s = connection.current;
  const view = s && current(s) && snapshot?.session === s ? snapshot : undefined;
  const canDispatch = (s: RetailSession, trial: boolean) => {
    const read = latest.current.membership.read();
    return current(s) && latest.current.salesOpen && latest.current.canAct() && read.status === "valid" &&
      !!read.value && canSell(read.value) && (!needsRecovery(read, s.platform) || s.recovery.checked) && (!trial || read.value.trialEligible);
  };
  return {
    platform, plans: view?.plans ?? [], busy: view?.busy ?? false, status: view?.status ?? "ready", load,
    purchase: plan => run(async s => {
      if (["pending", "verifying", "retry", "complete"].includes(s.status)) return;
      const fresh = await refresh(s);
      if (!fresh || !canDispatch(s, plan.appleTrial)) return;
      const { plans, controller } = await readPlans(s, fresh);
      const updated = plans.find(candidate => candidate.plan === plan.plan);
      if (!updated || updated.price !== plan.price || updated.appleTrial !== plan.appleTrial || updated.offerToken !== plan.offerToken) {
        publish(s, { status: plans.length ? "ready" : "unavailable" });
        return;
      }
      await controller.buy(productIds[plan.plan], plan.appleTrial ? "trial" : "subscribe", plan.offerToken,
        () => canDispatch(s, plan.appleTrial), async () => !!await refresh(s));
    }),
    startTrial: () => run(async s => {
      if (s.platform !== "android" || ["pending", "verifying", "retry", "complete"].includes(s.status)) return;
      if (!await refresh(s) || !canDispatch(s, true)) return;
      const service = backend(s);
      if (!await service.available(s.platform) || !canDispatch(s, true)) return;
      await service.startTrial("android");
      await refresh(s);
    }),
    restore: () => run(async s => {
      const controller = await getController(s);
      publish(s, { status: s.status === "pending" ? "pending" : "verifying" });
      try { await controller.restore(); }
      finally { if (!s.verified) await refresh(s); }
    }, "retry"),
    manage: (biller, plan) => run(async s => {
      if (latest.current.membership.read().value?.billing?.platform !== biller) return;
      await manageStoreSubscriptions(biller, platform, plan ? productIds[plan] : undefined);
      await refresh(s);
    }),
  };
}
