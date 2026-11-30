import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { withoutAnalytics } from "../analytics";
import { Alive } from "../alive";
import { createApp, type AppDeps } from "../app";
import { EntitlementService } from "../entitlements";
import { normalizeEmail, REVIEW_REFRESH_PREFIX, verifyAccess } from "../tokens";
import { AppleVerifier, Environment } from "./apple";
import type { GooglePlayClient } from "./google";
import { notificationRoutes } from "./notifications";
import { DANDELIST_PLAY_PACKAGE } from "./play-client";
import type { BillingRoutesOptions } from "./routes";

export const APPLE_SANDBOX_NOTIFICATION_PATH = "/billing/apple/sandbox/notifications";
const emailRequest = z.object({ email: z.string().trim().email().max(254) });
const refreshRequest = z.object({ refreshToken: z.string().min(20).max(200) });

/** Both realms run the same app. This router accepts no caller-supplied realm or entitlement. */
export function createReviewHandler(
  production: AppDeps,
  review: Pick<AppDeps, "db" | "jwtSecret" | "codePepper" | "inference" | "reviewLogin">,
  apple: AppleVerifier,
  play?: GooglePlayClient,
) {
  const login = review.reviewLogin;
  if (!login || production.db === review.db || production.jwtSecret === review.jwtSecret ||
      production.codePepper === review.codePepper || apple.config.environment !== Environment.SANDBOX) {
    throw new Error("Apple review requires an isolated account, database and signing keys");
  }
  const email = normalizeEmail(login.email);
  if (production.judge && (email === normalizeEmail(production.judge.email) || login.code === production.judge.code)) {
    throw new Error("Billing review email and code must differ from the free App Review login");
  }
  const alive = production.alive ?? new Alive({ origin: production.oauth?.apiUrl });
  const primary = createApp({ ...production, alive });
  const google: GooglePlayClient | undefined = play && {
    async getSubscription(packageName, purchaseToken) {
      const subscription = await play.getSubscription(packageName, purchaseToken);
      const marker = subscription.testPurchase;
      if (!marker || typeof marker !== "object" || Array.isArray(marker)) throw new Error("Play purchase is not a test purchase");
      return subscription;
    },
  };
  const options: BillingRoutesOptions = {
    enabled: true, apple: true, google: !!google, allowTrial: false,
    service: new EntitlementService(review.db, { enabled: true, apple, appleReviewEmail: email, google, packageName: DANDELIST_PLAY_PACKAGE }),
  };
  const secondary = createApp({
    ...review,
    alive,
    now: production.now,
    webOrigins: production.webOrigins,
    remember: production.remember,
    entitlementsEnabled: true,
    billing: options,
    mailer: { async sendCode() { throw new Error("Isolated review does not send email"); } },
  });
  const app = new Hono();
  const smallBody = bodyLimit({ maxSize: 4_096 });
  const serveReview = (request: Request) => withoutAnalytics(() => secondary.fetch(request));

  // This is the cacheable public deployment contract. Native QA discovers stores on authenticated endpoints.
  app.get("/config/features", c => primary.fetch(c.req.raw));

  // Give Apple its dedicated URL without exposing ordinary billing or notice jobs in this realm.
  app.use(APPLE_SANDBOX_NOTIFICATION_PATH, bodyLimit({ maxSize: 510_000 }));
  app.use(APPLE_SANDBOX_NOTIFICATION_PATH, async (_c, next) => withoutAnalytics(next));
  app.route("/billing/apple/sandbox", notificationRoutes(options, "/notifications"));
  app.all("/billing/*", c => primary.fetch(c.req.raw));
  for (const path of ["/auth/email/start", "/auth/email/verify"]) {
    app.post(path, smallBody, async (c, next) => {
      const parsed = emailRequest.safeParse(await c.req.raw.clone().json().catch(() => null));
      if (parsed.success && normalizeEmail(parsed.data.email) === email) return serveReview(c.req.raw);
      await next();
    });
  }
  app.post("/auth/refresh", smallBody, async (c, next) => {
    const parsed = refreshRequest.safeParse(await c.req.raw.clone().json().catch(() => null));
    // The prefix directs lookup. The isolated app must atomically consume the actual server-issued token.
    if (parsed.success && parsed.data.refreshToken.startsWith(REVIEW_REFRESH_PREFIX)) return serveReview(c.req.raw);
    await next();
  });
  app.all("*", async c => {
    const header = c.req.header("Authorization") ?? "";
    if (header.startsWith("Bearer ") && header.length <= 4_096) {
      const claims = await verifyAccess(review.jwtSecret, header.slice(7), Math.floor(production.now().getTime() / 1000), true).catch(() => null);
      if (claims) return serveReview(c.req.raw);
    }
    return primary.fetch(c.req.raw);
  });
  return app;
}
