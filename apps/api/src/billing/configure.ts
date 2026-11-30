import type { Env } from "../env";
import type { Db } from "../db";
import type { Mailer } from "../mailer";
import { EntitlementService } from "../entitlements";
import { AppleVerifier, Environment } from "./apple";
import { createAppleRecoveryAdapter } from "./apple-recovery";
import { StripeBilling } from "./stripe";
import { stripeTransport } from "./stripe-rest";
import { GoogleOidcAuthenticator, googlePlayAccessToken } from "./google-auth";
import { PlaySubscriptionClient } from "./play-client";
import { productionPlayIdentity } from "./play-workload";
import { reviewPlayWorkloadAccessToken } from "./play-review-workload";
import { createPlayRecoveryAdapter } from "./play-recovery";
import { NativePurchaseRecovery } from "./native-recovery";
import { BillingEmails } from "./emails";
import type { BillingRoutesOptions } from "./routes";
import type { BillingJobs } from "./notifications";

/** Construction is offline. No signing key fetch, identity exchange or provider request occurs at startup. */
export function configureBilling(env: Env, db: Db, mailer: Mailer): { billing?: BillingRoutesOptions; billingJobs?: BillingJobs } {
  if (!env.ENTITLEMENTS_ENABLED) return {};
  const apple = env.BILLING_APPLE_BUNDLE_ID && env.BILLING_APPLE_ENVIRONMENT ? new AppleVerifier({
    bundleId: env.BILLING_APPLE_BUNDLE_ID, environment: env.BILLING_APPLE_ENVIRONMENT === "Production" ? Environment.PRODUCTION : Environment.SANDBOX,
    appAppleId: env.BILLING_APPLE_APP_ID ? Number(env.BILLING_APPLE_APP_ID) : undefined,
  }) : undefined;
  const play = productionPlayIdentity(env);
  const google = play && env.BILLING_GOOGLE_PACKAGE_NAME && env.BILLING_GOOGLE_PUSH_AUDIENCE && env.BILLING_GOOGLE_PUSH_EMAIL ? {
    client: new PlaySubscriptionClient(play.kind === "workload" ? reviewPlayWorkloadAccessToken(play.binding) : googlePlayAccessToken(play.binding)),
    push: new GoogleOidcAuthenticator(env.BILLING_GOOGLE_PUSH_AUDIENCE, env.BILLING_GOOGLE_PUSH_EMAIL),
  } : undefined;
  const stripe = env.STRIPE_SECRET_KEY && env.STRIPE_WEBHOOK_SECRET && env.STRIPE_MONTHLY_PRICE_ID && env.STRIPE_YEARLY_PRICE_ID && env.STRIPE_PORTAL_CONFIGURATION_ID && env.BILLING_WEB_ORIGIN ?
    new StripeBilling(db, stripeTransport(env.STRIPE_SECRET_KEY), { webhookSecret: env.STRIPE_WEBHOOK_SECRET, monthlyPrice: env.STRIPE_MONTHLY_PRICE_ID,
      yearlyPrice: env.STRIPE_YEARLY_PRICE_ID, portalConfiguration: env.STRIPE_PORTAL_CONFIGURATION_ID, managedPayments: env.STRIPE_MANAGED_PAYMENTS,
      webOrigin: env.BILLING_WEB_ORIGIN }, true) : undefined;
  const billing = { enabled: true, apple: !!apple, google: !!google, stripe, service: new EntitlementService(db, { enabled: true, apple,
    google: google?.client, googlePush: google?.push, packageName: env.BILLING_GOOGLE_PACKAGE_NAME }) };
  const ios = createAppleRecoveryAdapter(env, apple);
  const android = env.BILLING_GOOGLE_RECOVERY_ENABLED && google && env.BILLING_GOOGLE_PACKAGE_NAME
    ? createPlayRecoveryAdapter(google.client, env.BILLING_GOOGLE_PACKAGE_NAME) : undefined;
  const nativeRecovery = ios || android ? new NativePurchaseRecovery(db, { ios, android }) : undefined;
  return { billing, billingJobs: env.BILLING_INTERNAL_TOKEN
    ? { token: env.BILLING_INTERNAL_TOKEN, emails: new BillingEmails(db, mailer, true), nativeRecovery }
    : undefined };
}
