import { Hono } from "hono";
import { timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type { BillingRoutesOptions } from "./routes";
import type { BillingEmails } from "./emails";
import type { NativePurchaseRecovery } from "./native-recovery";
import { MEMBERSHIP_COPY } from "../membership-copy";

export interface BillingJobs { token: string; emails: BillingEmails; nativeRecovery?: NativePurchaseRecovery }
/** Public provider endpoints have only their provider authentication, never account auth or AI consent. */
export function notificationRoutes(options: BillingRoutesOptions, applePath = "/apple/notifications") {
  const app = new Hono();
  app.use("*", async (c, next) => { c.header("Cache-Control", "no-store"); await next(); });
  if (options.stripe) app.post("/stripe/webhook", async c => {
    const raw = new Uint8Array(await c.req.arrayBuffer());
    try { await options.stripe!.webhook(raw, c.req.header("stripe-signature") ?? "", Date.now()); return c.json({ received: true }); }
    catch { return c.json({ code: "stripe_event_rejected" }, 400); }
  });
  if (options.apple) app.post(applePath, async c => {
    const body = z.object({ signedPayload: z.string().min(1).max(500_000) }).strict().safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ code: "apple_payload_invalid" }, 400);
    try { await options.service.processAppleNotification(body.data.signedPayload); return c.json({ received: true }); }
    catch { return c.json({ code: "apple_event_rejected" }, 400); }
  });
  if (options.google) app.post("/google/rtdn", async c => {
    const authorization = c.req.header("Authorization") ?? "";
    if (!/^Bearer \S+$/.test(authorization)) return c.json({ code: "google_unauthorized" }, 401);
    const envelope = z.object({ message: z.object({ data: z.string().min(1).max(100_000) }) }).passthrough().safeParse(await c.req.json().catch(() => null));
    if (!envelope.success) return c.json({ code: "google_payload_invalid" }, 400);
    try {
      const event = JSON.parse(Buffer.from(envelope.data.message.data, "base64").toString("utf8"));
      await options.service.processGoogleRTDN(authorization, event);
      const playType = event.subscriptionNotification?.notificationType;
      const subscriptionType = Number.isSafeInteger(playType) && playType > 0 && playType < 100 ? playType : "subscription";
      console.info("google_rtdn_accepted", JSON.stringify({ notificationType: "testNotification" in event ? "test" : subscriptionType }));
      return c.json({ received: true });
    } catch { return c.json({ code: "google_event_rejected" }, 401); }
  });
  return app;
}
/** A dedicated bearer credential, distinct from user JWTs. Scheduler infrastructure is an operator task. */
export function billingJobRoutes(options: BillingRoutesOptions, jobs: BillingJobs, now: () => Date) {
  const app = new Hono();
  app.use("*", async (c, next) => {
    const got = Buffer.from(c.req.header("Authorization") ?? ""), expected = Buffer.from(`Bearer ${jobs.token}`);
    if (jobs.token.length < 32 || got.length !== expected.length || !timingSafeEqual(got, expected)) return c.body(null, 404);
    c.header("Cache-Control", "no-store"); await next();
  });
  app.post("/sweep", async c => c.json({ ...await jobs.emails.sweep(now()), ...await options.stripe?.retryCancellations() }));
  const nativeRecovery = jobs.nativeRecovery;
  if (nativeRecovery) app.post("/native-recovery", async c => {
    try { return c.json(await nativeRecovery.sweep()); }
    catch { return c.json({ code: "native_recovery_unavailable" }, 503); }
  });
  app.post("/price-notice", async c => {
    const body = z.object({ noticeId: z.string(), effectiveAt: z.string().datetime(), plan: z.enum(["monthly", "yearly"]), amountCents: z.number().int().positive(), currency: z.literal("usd") }).strict().safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: MEMBERSHIP_COPY.billingInvalid }, 400);
    try { return c.json(await jobs.emails.priceNotice(body.data, now())); }
    catch { return c.json({ error: MEMBERSHIP_COPY.billingInvalid }, 400); }
  });
  return app;
}
