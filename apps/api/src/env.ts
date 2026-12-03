import { z } from "zod";
import { createPrivateKey } from "node:crypto";
import { productionPlayIdentity } from "./billing/play-workload";

/** An optional setting where an empty value counts as unset. */
const optional = z.string().trim().optional().transform((v) => v || undefined);
/** On only when set to 1, true, on or yes. */
const flag = z
  .string()
  .optional()
  .transform((v) => /^(1|true|on|yes)$/i.test(v ?? ""));

const schema = z.object({
  DATABASE_URL: z.string().min(1),
  JWT_SECRET: z.string().min(32, "JWT_SECRET must be at least 32 characters"),
  CODE_PEPPER: z.string().min(16, "CODE_PEPPER must be at least 16 characters"),
  RESEND_API_KEY: z.string().optional(),
  MAIL_FROM: z.string().default("Dandelist <signin@knightaiav.com>"),
  // Where replies to app emails go (owner, 2026-11-30: branded app emails with the right Reply-To).
  MAIL_REPLY_TO: z.string().email().default("build@knightaiav.com"),
  JUDGE_EMAIL: z.string().email().optional(),
  JUDGE_CODE: z.string().regex(/^\d{6}$/).optional(),
  // Legacy settings are accepted but ignored by the server; they never enable a transport.
  MODEL_API_KEY: z.string().optional(),
  SPEND_DAILY_USD: z.coerce.number().positive().default(10),
  SPEND_TOTAL_USD: z.coerce.number().positive().default(120),
  MODEL_HISTORY_ENABLED: flag,
  ENTITLEMENTS_ENABLED: flag,
  BILLING_NATIVE_ONLY: flag,
  STRIPE_SECRET_KEY: optional,
  STRIPE_WEBHOOK_SECRET: optional,
  STRIPE_MONTHLY_PRICE_ID: optional,
  STRIPE_YEARLY_PRICE_ID: optional,
  STRIPE_PORTAL_CONFIGURATION_ID: optional,
  STRIPE_MANAGED_PAYMENTS: z.string().optional().transform(value => value === "1"),
  BILLING_WEB_ORIGIN: optional,
  BILLING_INTERNAL_TOKEN: optional,
  BILLING_APPLE_BUNDLE_ID: optional,
  BILLING_APPLE_ENVIRONMENT: optional,
  BILLING_APPLE_APP_ID: optional,
  BILLING_APPLE_RECOVERY_ENABLED: flag,
  BILLING_APPLE_IAP_ISSUER_ID: optional,
  BILLING_APPLE_IAP_KEY_ID: optional,
  BILLING_APPLE_IAP_PRIVATE_KEY: optional,
  BILLING_GOOGLE_PACKAGE_NAME: optional,
  BILLING_GOOGLE_PUSH_AUDIENCE: optional,
  BILLING_GOOGLE_PUSH_EMAIL: optional,
  BILLING_GOOGLE_SERVICE_ACCOUNT_JSON: optional,
  // Keyless alternative to the key document: a Workload Identity Federation binding (billing/play-workload.ts).
  BILLING_GOOGLE_WORKLOAD_IDENTITY_JSON: optional,
  BILLING_GOOGLE_RECOVERY_ENABLED: flag,
  // Local development verifier only; production refuses this separate opt-in.
  BILLING_SANDBOX_ENABLED: flag,
  // Direct Haiku is unavailable without both a current funding policy and verified dedicated-key binding.
  ANTHROPIC_API_KEY: optional,
  INFERENCE_FUNDING_POLICY: optional,
  INFERENCE_KEY_ORG_VERIFIED: flag,
  HOSTED_HUNT_ANTHROPIC_API_KEY: optional,
  HOSTED_HUNT_FUNDING_POLICY: optional,
  HOSTED_HUNT_CLAUDE_WORKSPACE_VERIFIED: flag,
  HOSTED_HUNT_APIFY_API_TOKEN: optional,
  HOSTED_HUNT_APIFY_FREE_VERIFIED: flag,
  HOSTED_HUNT_APIFY_SHOPPING_ENABLED: flag,
  CLAUDE_DAILY_USD: z.coerce.number().positive().default(5),
  CLAUDE_SPEED: z.enum(["fast", "standard"]).default("fast"),
  // Legacy compatibility parsing only. No service-error or budget fallback exists in the runtime.
  CLAUDE_ON_META_ERRORS: flag,
  // Google Shopping through Apify's free plan ($5 of credit a month). The daily cap keeps cash spend at $0.
  APIFY_TOKEN: z.string().optional(),
  APIFY_DAILY_USD: z.coerce.number().positive().default(0.15),
  // Agent-made pictures are stored in the media bucket and served at PUBLIC_API_URL/media/<key>.
  MEDIA_BUCKET: z.string().optional(),
  AWS_REGION: z.string().default("us-east-1"),
  MEDIA_CUTOUTS: flag,
  MEDIA_GENERATE: flag,
  MEDIA_UPSCALE: flag,
  MEDIA_CUTOUTS_PER_DAY: z.coerce.number().int().min(0).default(100),
  MEDIA_IMAGES_PER_DAY: z.coerce.number().int().min(0).default(20),
  WEB_ORIGINS: z.string().default("https://dandelist.com,https://www.dandelist.com,http://localhost:8081"),
  PORT: z.coerce.number().int().default(8080),
  NODE_ENV: z.string().default("development"),
  // Where this API is reachable from the internet; social sign-in providers return here.
  PUBLIC_API_URL: z.string().url().optional(),
  // Social sign-in. Each provider stays hidden and off until its settings are present.
  GOOGLE_CLIENT_ID: optional,
  GOOGLE_CLIENT_SECRET: optional,
  GITHUB_CLIENT_ID: optional,
  GITHUB_CLIENT_SECRET: optional,
  // Apple on the web and Android (a Services ID). Native iOS checks Apple's tokens against the app's bundle id;
  // set APPLE_BUNDLE_ID to an empty value to turn that off.
  APPLE_SERVICES_ID: optional,
  APPLE_TEAM_ID: optional,
  APPLE_SIGNIN_KEY_ID: optional,
  APPLE_SIGNIN_PRIVATE_KEY: optional,
  APPLE_BUNDLE_ID: z.string().trim().default("com.knightaiav.dandelist"),
  // Facebook Login, from the Meta app dashboard (App settings > Basic). On only when both are set.
  FACEBOOK_APP_ID: optional,
  FACEBOOK_APP_SECRET: optional,
});

export type Env = z.infer<typeof schema> & { PUBLIC_API_URL: string };

export function readEnv(source: Record<string, string | undefined> = process.env): Env {
  const env = schema.parse(source);
  const production = env.NODE_ENV === "production";
  const appleSignIn = [env.APPLE_TEAM_ID, env.APPLE_SIGNIN_KEY_ID, env.APPLE_SIGNIN_PRIVATE_KEY];
  if (appleSignIn.some(Boolean)) {
    if (!appleSignIn.every(Boolean) || !(env.APPLE_SERVICES_ID || env.APPLE_BUNDLE_ID)) throw new Error("Apple sign-in revocation requires all key settings and a client ID");
    try {
      const key = createPrivateKey(env.APPLE_SIGNIN_PRIVATE_KEY!);
      if (!/^[A-Z0-9]{10}$/.test(env.APPLE_TEAM_ID!) || !/^[A-Z0-9]{10}$/.test(env.APPLE_SIGNIN_KEY_ID!) ||
        !env.APPLE_SIGNIN_PRIVATE_KEY!.includes("BEGIN PRIVATE KEY") || key.asymmetricKeyType !== "ec" || key.asymmetricKeyDetails?.namedCurve !== "prime256v1") throw Error();
    } catch { throw new Error("Invalid Apple sign-in key configuration"); }
  }
  if (production && env.BILLING_SANDBOX_ENABLED) {
    throw new Error("Billing sandbox transport is development-only");
  }
  if (env.BILLING_APPLE_RECOVERY_ENABLED) {
    if (!env.ENTITLEMENTS_ENABLED || !env.BILLING_INTERNAL_TOKEN || env.BILLING_APPLE_ENVIRONMENT !== "Production" ||
        env.BILLING_APPLE_BUNDLE_ID !== "com.knightaiav.dandelist" || !/^[1-9]\d*$/.test(env.BILLING_APPLE_APP_ID ?? "")) {
      throw new Error("Apple recovery requires membership, the internal billing scheduler and Dandelist's production verifier");
    }
    try {
      const pem = env.BILLING_APPLE_IAP_PRIVATE_KEY!;
      const key = createPrivateKey(pem);
      if (!/^[a-z0-9]{10}$/i.test(env.BILLING_APPLE_IAP_KEY_ID ?? "") ||
          !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(env.BILLING_APPLE_IAP_ISSUER_ID ?? "") ||
          !pem.includes("BEGIN PRIVATE KEY") || key.asymmetricKeyType !== "ec" || key.asymmetricKeyDetails?.namedCurve !== "prime256v1") throw Error();
    } catch { throw new Error("Invalid Apple In-App Purchase API key configuration"); }
  }
  if (env.BILLING_GOOGLE_RECOVERY_ENABLED && (!env.ENTITLEMENTS_ENABLED || !env.BILLING_INTERNAL_TOKEN ||
    env.BILLING_GOOGLE_PACKAGE_NAME !== "com.knightaiav.dandelist" || !(env.BILLING_GOOGLE_SERVICE_ACCOUNT_JSON || env.BILLING_GOOGLE_WORKLOAD_IDENTITY_JSON))) {
    throw new Error("Google recovery requires membership, the internal billing scheduler and Dandelist's Play verifier");
  }
  if (env.ENTITLEMENTS_ENABLED) {
    const stripe = [env.STRIPE_SECRET_KEY, env.STRIPE_WEBHOOK_SECRET, env.STRIPE_MONTHLY_PRICE_ID, env.STRIPE_PORTAL_CONFIGURATION_ID, env.BILLING_WEB_ORIGIN];
    const stripeConfigured = stripe.some(Boolean) || !!env.STRIPE_YEARLY_PRICE_ID;
    if (env.BILLING_NATIVE_ONLY && (stripeConfigured || env.STRIPE_MANAGED_PAYMENTS)) throw new Error("Native-only billing cannot include Stripe settings");
    if (((production && !env.BILLING_NATIVE_ONLY) || stripeConfigured) && !stripe.every(Boolean)) throw new Error("Stripe settings required with membership enabled");
    if (stripe.every(Boolean)) {
      if (!/^rk_(test|live)_[a-zA-Z0-9]+$/.test(env.STRIPE_SECRET_KEY!) || !/^whsec_[a-zA-Z0-9]+$/.test(env.STRIPE_WEBHOOK_SECRET!) ||
        !/^price_[a-zA-Z0-9]+$/.test(env.STRIPE_MONTHLY_PRICE_ID!) || (env.STRIPE_YEARLY_PRICE_ID && !/^price_[a-zA-Z0-9]+$/.test(env.STRIPE_YEARLY_PRICE_ID)) ||
        !/^bpc_[a-zA-Z0-9]+$/.test(env.STRIPE_PORTAL_CONFIGURATION_ID!) || env.STRIPE_MONTHLY_PRICE_ID === env.STRIPE_YEARLY_PRICE_ID) throw new Error("Invalid Stripe billing configuration");
      const origin = new URL(env.BILLING_WEB_ORIGIN!);
      if (origin.origin !== env.BILLING_WEB_ORIGIN || origin.username || origin.password || (origin.protocol !== "https:" && (production || origin.protocol !== "http:" || origin.hostname !== "localhost"))) throw new Error("Invalid billing web origin");
    }
    if (env.BILLING_INTERNAL_TOKEN && env.BILLING_INTERNAL_TOKEN.length < 32) throw new Error("Billing internal token must have at least 32 characters");
    const apple = [env.BILLING_APPLE_BUNDLE_ID, env.BILLING_APPLE_ENVIRONMENT];
    if (env.BILLING_NATIVE_ONLY && apple.some(Boolean) && env.BILLING_APPLE_BUNDLE_ID !== "com.knightaiav.dandelist") throw new Error("Invalid Apple billing configuration");
    if (apple.some(Boolean) && (!apple.every(Boolean) || !["Sandbox", "Production"].includes(env.BILLING_APPLE_ENVIRONMENT!) ||
      (production && env.BILLING_APPLE_ENVIRONMENT !== "Production") || (env.BILLING_APPLE_ENVIRONMENT === "Production" && !/^[1-9]\d*$/.test(env.BILLING_APPLE_APP_ID ?? "")))) throw new Error("Invalid Apple billing configuration");
    const google = [env.BILLING_GOOGLE_PACKAGE_NAME, env.BILLING_GOOGLE_PUSH_AUDIENCE, env.BILLING_GOOGLE_PUSH_EMAIL, env.BILLING_GOOGLE_SERVICE_ACCOUNT_JSON || env.BILLING_GOOGLE_WORKLOAD_IDENTITY_JSON];
    if (google.some(Boolean)) {
      if (!google.every(Boolean) || env.BILLING_GOOGLE_PACKAGE_NAME !== "com.knightaiav.dandelist" || !/^https:\/\//.test(env.BILLING_GOOGLE_PUSH_AUDIENCE!) || !/^[^@]+@[^@]+\.gserviceaccount\.com$/.test(env.BILLING_GOOGLE_PUSH_EMAIL!)) throw new Error("Invalid Google billing configuration");
      productionPlayIdentity(env);
    }
    if (env.BILLING_NATIVE_ONLY && !apple.every(Boolean) && !google.every(Boolean)) throw new Error("Native-only billing requires a configured Apple or Google store");
  }
  if (production && !env.RESEND_API_KEY) {
    throw new Error("RESEND_API_KEY is required in production; sign-in codes would never arrive");
  }
  const publicUrl = env.PUBLIC_API_URL ?? (production ? "https://api.dandelist.knightaiav.com" : `http://localhost:${env.PORT}`);
  return { ...env, PUBLIC_API_URL: publicUrl.replace(/\/+$/, "") };
}
