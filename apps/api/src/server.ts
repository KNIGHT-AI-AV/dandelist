import { serve } from "@hono/node-server";
import { closeAnalytics } from "./analytics";
import { createApp } from "./app";
import { sweepHelp } from "./help";
import { loadSeed } from "./archive/seed";
import { migrate, openDb } from "./db";
import { purgeExpiredModelHistory } from "./model-adapter";
import { readEnv } from "./env";
import { createHostedHunt } from "./hosted-hunt";
import { santaCatalogPhoto } from "./structured-shopping";
import { consoleMailer, resendMailer } from "./mailer";
import { s3MediaStore } from "./media-store";
import { containerRoleCredentials } from "./nova-search";
import { EntitlementService } from "./entitlements";
import { AppleVerifier, Environment } from "./billing/apple";
import { configureBilling } from "./billing/configure";
import { createReviewHandler } from "./billing/review";
import { readReviewBillingEnv } from "./billing/review-env";
import { googlePlayAccessToken } from "./billing/google-auth";
import { PlaySubscriptionClient } from "./billing/play-client";
import { reviewPlayWorkloadAccessToken } from "./billing/play-review-workload";

const env = readEnv();
const review = readReviewBillingEnv(env, process.env, Date.now());
const db = await openDb(env.DATABASE_URL);
const applied = await migrate(db);
if (applied.length) console.log(`migrations applied: ${applied.join(", ")}`);

for (const [name, id, secret] of [
  ["Google", env.GOOGLE_CLIENT_ID, env.GOOGLE_CLIENT_SECRET],
  ["GitHub", env.GITHUB_CLIENT_ID, env.GITHUB_CLIENT_SECRET],
] as const) {
  if (!!id !== !!secret) console.warn(`${name} sign-in needs both its client id and its client secret; it stays off`);
}

const readPolicy = (value?: string): unknown => {
  try { return JSON.parse(value ?? "null"); } catch { return undefined; }
};
const now = () => new Date();
// About eight capped portal runs a day, well inside the Free plan's monthly credit that Santa and Retake share.
const DREAM_PORTAL_DAILY_USD = 0.25;
// Portal runs stop while this much of the month's included Apify credit is left, for Santa and Retake (DL-7 review).
const DREAM_PORTAL_KEEPS_USD = 2;
const hostedKey = env.HOSTED_HUNT_ANTHROPIC_API_KEY;
const hostedHunt = createHostedHunt({
  db, now,
  claude: hostedKey && hostedKey !== env.ANTHROPIC_API_KEY ? {
    apiKey: hostedKey,
    policy: readPolicy(env.HOSTED_HUNT_FUNDING_POLICY),
    workspaceVerified: env.HOSTED_HUNT_CLAUDE_WORKSPACE_VERIFIED,
  } : undefined,
  apify: env.HOSTED_HUNT_APIFY_API_TOKEN ? {
    token: env.HOSTED_HUNT_APIFY_API_TOKEN,
    creditOnlyVerified: env.HOSTED_HUNT_APIFY_FREE_VERIFIED,
    shoppingEnabled: env.HOSTED_HUNT_APIFY_SHOPPING_ENABLED,
  } : undefined,
  // The API's own App Runner role may call Nova 2 Lite with Web Grounding (IAM policy DandelistNovaWebSearch, 2026-12-09).
  nova: !env.NOVA_SEARCH_OFF && (process.env.AWS_CONTAINER_CREDENTIALS_RELATIVE_URI || process.env.AWS_CONTAINER_CREDENTIALS_FULL_URI)
    ? { credentials: containerRoleCredentials() } : undefined,
});
const deps: Parameters<typeof createApp>[0] = {
  db,
  mailer: env.RESEND_API_KEY ? resendMailer(env.RESEND_API_KEY, env.MAIL_FROM, fetch, env.MAIL_REPLY_TO) : consoleMailer(),
  jwtSecret: env.JWT_SECRET,
  codePepper: env.CODE_PEPPER,
  judge: env.JUDGE_EMAIL && env.JUDGE_CODE ? { email: env.JUDGE_EMAIL, code: env.JUDGE_CODE } : undefined,
  now,
  remember: true,
  modelHistory: env.MODEL_HISTORY_ENABLED,
  entitlementsEnabled: env.ENTITLEMENTS_ENABLED,
  nativeOnlyBilling: env.BILLING_NATIVE_ONLY,
  inference: {
    apiKey: env.ANTHROPIC_API_KEY,
    keyOrganizationVerified: env.INFERENCE_KEY_ORG_VERIFIED,
    policy: readPolicy(env.INFERENCE_FUNDING_POLICY),
  },
  hostedHunt,
  shopping: hostedHunt?.shopping,
  shoppingPhoto: hostedHunt?.shopping ? santaCatalogPhoto : undefined,
  spendCaps: { dailyUsd: env.SPEND_DAILY_USD, totalUsd: env.SPEND_TOTAL_USD },
  // This cutover admits only the verified direct-Claude funding route; no unverified paid scraper route.
  apify: undefined,
  // Dream's listing portals (realtor.com, idealista, mobile.de) run only on the verified Free-plan Apify account: it has
  // no card, so a run spends included credit and never cash. Without them every home search found nothing (DL-7).
  dreamPortals: env.HOSTED_HUNT_APIFY_API_TOKEN && env.HOSTED_HUNT_APIFY_FREE_VERIFIED
    ? { token: env.HOSTED_HUNT_APIFY_API_TOKEN, dailyUsd: DREAM_PORTAL_DAILY_USD, keepMonthlyUsd: DREAM_PORTAL_KEEPS_USD }
    : undefined,
  media: {
    store: env.MEDIA_BUCKET && env.PUBLIC_API_URL ? await s3MediaStore(env.MEDIA_BUCKET, env.AWS_REGION, env.PUBLIC_API_URL) : undefined,
    cutouts: false,
    generate: false,
    upscale: false,
    cutoutsPerDay: env.MEDIA_CUTOUTS_PER_DAY,
    imagesPerDay: env.MEDIA_IMAGES_PER_DAY,
  },
  webOrigins: env.WEB_ORIGINS.split(",").map((s) => s.trim()).filter(Boolean),
  oauth: {
    apiUrl: env.PUBLIC_API_URL,
    production: env.NODE_ENV === "production",
    google: env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET ? { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET } : undefined,
    github: env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET ? { clientId: env.GITHUB_CLIENT_ID, clientSecret: env.GITHUB_CLIENT_SECRET } : undefined,
    apple: { servicesId: env.APPLE_SERVICES_ID, bundleId: env.APPLE_BUNDLE_ID || undefined,
      ...(env.APPLE_TEAM_ID ? { revocation: { teamId: env.APPLE_TEAM_ID, keyId: env.APPLE_SIGNIN_KEY_ID!, privateKey: env.APPLE_SIGNIN_PRIVATE_KEY! } } : {}) },
  },
};
Object.assign(deps, configureBilling(env, db, deps.mailer));
if (env.BILLING_SANDBOX_ENABLED && !env.ENTITLEMENTS_ENABLED) {
  const apple = new AppleVerifier({ bundleId: "com.knightaiav.dandelist", environment: Environment.SANDBOX });
  deps.billing = { enabled: true, apple: true, google: false, service: new EntitlementService(db, { enabled: true, apple }) };
}
const reviewDb = review && await openDb(review.databaseUrl);
if (reviewDb) await migrate(reviewDb);
const reviewIdentity = review?.playIdentity;
const reviewPlay = reviewIdentity && new PlaySubscriptionClient(
  reviewIdentity.kind === "workload"
    ? reviewPlayWorkloadAccessToken(reviewIdentity.binding)
    : googlePlayAccessToken(reviewIdentity.binding),
);
const app = review && reviewDb
  ? createReviewHandler(deps, { db: reviewDb, jwtSecret: review.jwtSecret, codePepper: review.codePepper, reviewLogin: review.reviewLogin, inference: {
      ...review.inference,
      sharedReviewBudget: { db, limits: review.primaryLimits, allocation: review.inference.policy.limits },
    } }, new AppleVerifier({
      bundleId: "com.knightaiav.dandelist", environment: Environment.SANDBOX,
    }), reviewPlay)
  : createApp(deps);

serve({ fetch: app.fetch, port: env.PORT }, (info) => console.log(`dandelist api listening on ${info.port}`));
// What PostHog has queued goes before the process does (a deploy stops the old instance with SIGTERM).
process.once("SIGTERM", () => void closeAnalytics().finally(() => process.exit(0)));

// Help reports' private copies: deletions and uploads that failed are retried, at start and every five minutes.
const sweep = () => {
  void sweepHelp(deps).catch((e) => console.warn("help sweep failed", e instanceof Error ? e.message : e));
  // Turning generation off must not strand copies from an earlier enabled period.
  void purgeExpiredModelHistory(db).catch(()=>console.warn("model history cleanup failed"));
  void db.query("delete from shopping_thumbnails where expires_at <= $1", [now().toISOString()])
    .catch(() => console.warn("shopping thumbnail cleanup failed"));
  if (reviewDb) void purgeExpiredModelHistory(reviewDb).catch(() => console.warn("review model history cleanup failed"));
};
sweep();
setInterval(sweep, 5 * 60_000).unref();

// The master list loads after the server is up, so a large seed never delays a deploy's health check.
void loadSeed(db)
  .then((r) => r && console.log(`archive seed ${r.version}: ${r.entities} entities, ${r.photos} photos`))
  .catch((e) => console.error("archive seed failed", e));
if (reviewDb) void loadSeed(reviewDb).catch(() => console.warn("review archive seed failed"));
