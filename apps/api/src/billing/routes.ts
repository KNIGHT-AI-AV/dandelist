import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { requireAuth, type AuthDeps, type AuthVars } from "../auth";
import type { Entitlement, EntitlementService } from "../entitlements";
import { MEMBERSHIP_COPY } from "../membership-copy";
import { BillingRefusal, type StripeBilling } from "./stripe";
import { isBrowserRequest } from "./browser-request";

export interface BillingRoutesOptions {
  enabled: boolean;
  membership?: boolean;
  service: EntitlementService;
  apple: boolean;
  google: boolean;
  allowTrial?: boolean;
  nativeOnlyBilling?: boolean;
  stripe?: StripeBilling;
  available?: () => boolean | Promise<boolean>;
}
const appleBody = z.object({ signedTransaction: z.string().min(1).max(500_000) }).strict();
const googleBody = z.object({ purchaseToken: z.string().min(1).max(16_000) }).strict();
const trialBody = z.object({ platform: z.enum(["web", "android"]) }).strict();
function view(entitlement: Entitlement) {
  const expiresAt = entitlement.expires_at ? new Date(entitlement.expires_at).toISOString() : null;
  return { state: entitlement.state, expiresAt, hasPremiumEntitlement: ["trialing", "active", "grace"].includes(entitlement.state) };
}

/** This transport never accepts consent, calls AI, or changes entitlement checks on existing product routes. */
export function billingRoutes(auth: Pick<AuthDeps, "db" | "jwtSecret" | "now">, options: BillingRoutesOptions) {
  const app = new Hono<{ Variables: AuthVars }>();
  app.use("*", async (c, next) => {
    if (!options.enabled) return c.json({ error: "Not found." }, 404);
    c.header("Cache-Control", "no-store");
    await next();
  });
  app.use("*", requireAuth(auth));
  if (options.stripe) {
    app.post("/checkout", async c => {
      const parsed = z.object({ plan: z.enum(["monthly", "yearly"]) }).strict().safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) return c.json({ error: MEMBERSHIP_COPY.billingInvalid, code: "billing_invalid" }, 400);
      if (!await options.available?.()) return c.json({ error: MEMBERSHIP_COPY.billingUnavailable, code: "ai_unavailable" }, 503);
      try { return c.json(await options.stripe!.checkout(c.get("userId"), parsed.data.plan, options.available)); }
      catch (error) {
        if (error instanceof BillingRefusal && error.code === "ai_unavailable") return c.json({ error: MEMBERSHIP_COPY.billingUnavailable, code: error.code }, 503);
        if (error instanceof BillingRefusal && error.code === "already_member") return c.json({ error: MEMBERSHIP_COPY.billingMember, code: error.code, platform: error.platform }, 409);
        if (error instanceof BillingRefusal && error.code === "billing_busy") return c.json({ error: MEMBERSHIP_COPY.billingBusy, code: error.code }, 409);
        return c.json({ error: MEMBERSHIP_COPY.billingUnavailable, code: "billing_unavailable" }, 503);
      }
    });
    app.post("/portal", async c => {
      // A caller cannot nominate another customer, a return URL, or any portal configuration.
      const raw = await c.req.text();
      if (raw && !z.object({}).strict().safeParse((() => { try { return JSON.parse(raw); } catch { return null; } })()).success) return c.json({ error: MEMBERSHIP_COPY.billingInvalid }, 400);
      try { return c.json(await options.stripe!.portal(c.get("userId"))); }
      catch (error) {
        if (error instanceof BillingRefusal && error.code === "no_customer") return c.json({ error: MEMBERSHIP_COPY.billingCustomer, code: error.code }, 409);
        return c.json({ error: MEMBERSHIP_COPY.billingUnavailable, code: "billing_unavailable" }, 503);
      }
    });
  }
  app.use("*", bodyLimit({ maxSize: 510_000, onError: c => c.json({ error: "Purchase payload too large." }, 413) }));
  app.get("/", async c => {
    try { return c.json({ access: view(await options.service.read(c.get("userId"))), stores: { ios: options.apple, android: options.google } }); }
    catch { return c.json({ error: "Entitlement service unavailable." }, 503); }
  });
  if (options.allowTrial !== false) app.post("/trial", async c => {
    const parsed = trialBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "Invalid trial request." }, 400);
    if (options.nativeOnlyBilling && (parsed.data.platform === "web" || !options.google || isBrowserRequest(c.req.raw.headers))) return c.json({ code: "billing_unavailable" }, 404);
    if (options.membership && !await options.available?.()) return c.json({error:MEMBERSHIP_COPY.billingUnavailable,code:"ai_unavailable"},503);
    try { return c.json({ access: view(await options.service.startTrial(c.get("userId"), parsed.data.platform)) }); }
    catch { return c.json({ error: "Trial activation unavailable." }, 503); }
  });
  app.post("/apple", async c => {
    if (!options.apple) return c.json({ error: "Store verification unavailable." }, 503);
    const parsed = appleBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "Invalid purchase request." }, 400);
    try {
      const userId = c.get("userId");
      await options.service.linkAppleTransaction(userId, parsed.data.signedTransaction);
      return c.json({ verified: true, userId, access: view(await options.service.read(userId)) });
    } catch { return c.json({ error: "Purchase could not be verified." }, 422); }
  });
  app.post("/google", async c => {
    if (!options.google) return c.json({ error: "Store verification unavailable." }, 503);
    const parsed = googleBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "Invalid purchase request." }, 400);
    try {
      const userId = c.get("userId");
      await options.service.linkGooglePurchase(userId, parsed.data.purchaseToken);
      return c.json({ verified: true, userId, access: view(await options.service.read(userId)) });
    } catch { return c.json({ error: "Purchase could not be verified." }, 422); }
  });
  return app;
}
