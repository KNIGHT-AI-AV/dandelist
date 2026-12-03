import { expect, it } from "vitest";
import { readEnv } from "../src/env";
import { configureBilling } from "../src/billing/configure";
const fixture = { DATABASE_URL: "postgres://fixture.invalid/local-only", JWT_SECRET: "fixture-secret-at-least-32-characters", CODE_PEPPER: "fixture-pepper-at-least-16-characters", RESEND_API_KEY: "fixture-never-sent" };
it("billing transport remains absent by default, including production", () => {
  expect(readEnv(fixture).BILLING_SANDBOX_ENABLED).toBe(false);
  expect(readEnv({ ...fixture, NODE_ENV: "production" }).BILLING_SANDBOX_ENABLED).toBe(false);
});
it.each(["1", "true", "on", "yes"])("production refuses sandbox opt-in before opening the database (%s)", flag => {
  expect(() => readEnv({ ...fixture, NODE_ENV: "production", BILLING_SANDBOX_ENABLED: flag })).toThrow("development-only");
});
it("only explicit development opt-in mounts the sandbox transport", () => {
  expect(readEnv({ ...fixture, BILLING_SANDBOX_ENABLED: "1" }).BILLING_SANDBOX_ENABLED).toBe(true);
  expect(readEnv({ ...fixture, BILLING_SANDBOX_ENABLED: "0" }).BILLING_SANDBOX_ENABLED).toBe(false);
});
const stripe = { STRIPE_SECRET_KEY: "rk_test_synthetic", STRIPE_WEBHOOK_SECRET: "whsec_synthetic", STRIPE_MONTHLY_PRICE_ID: "price_month", STRIPE_YEARLY_PRICE_ID: "price_year", STRIPE_PORTAL_CONFIGURATION_ID: "bpc_dandelist", BILLING_WEB_ORIGIN: "https://web.fixture.invalid" };
const nativeOnly = { ...fixture, NODE_ENV: "production", ENTITLEMENTS_ENABLED: "1", BILLING_NATIVE_ONLY: "1" };
const apple = { BILLING_APPLE_BUNDLE_ID: "com.knightaiav.dandelist", BILLING_APPLE_ENVIRONMENT: "Production", BILLING_APPLE_APP_ID: "6827360772" };
const google = {
  BILLING_GOOGLE_PACKAGE_NAME: "com.knightaiav.dandelist", BILLING_GOOGLE_PUSH_AUDIENCE: "https://push.fixture.invalid",
  BILLING_GOOGLE_PUSH_EMAIL: "push@fixture.iam.gserviceaccount.com",
  BILLING_GOOGLE_SERVICE_ACCOUNT_JSON: JSON.stringify({client_email:"reader@fixture.iam.gserviceaccount.com",private_key:"-----BEGIN PRIVATE KEY-----synthetic-unused"}),
};
it.each([[apple,true,false],[google,false,true],[{...apple,...google},true,true]] as const)("native-only production constructs exactly its configured verifiers", (settings,ios,android) => {
  const {billing} = configureBilling(readEnv({...nativeOnly,...settings}), {} as never, {} as never);
  expect(billing).toMatchObject({apple:ios,google:android});
  expect(billing?.stripe).toBeUndefined();
});
it.each([{}, {...apple,BILLING_APPLE_ENVIRONMENT:"Sandbox"}, {...apple,BILLING_APPLE_BUNDLE_ID:"com.example.other"},
  {...apple,BILLING_GOOGLE_PACKAGE_NAME:"com.knightaiav.dandelist"}, {...google,STRIPE_WEBHOOK_SECRET:"whsec_test"},
  {...apple,...stripe}, {...apple,STRIPE_MANAGED_PAYMENTS:"1"}])("native-only mode rejects unusable or conflicting configuration", settings => {
  expect(()=>readEnv({...nativeOnly,...settings})).toThrow();
});
it("production requires explicit native-only opt-in to omit web billing",()=>{
  expect(()=>readEnv({...nativeOnly,...apple,BILLING_NATIVE_ONLY:"0"})).toThrow("Stripe settings required");
  expect(configureBilling(readEnv({...nativeOnly,ENTITLEMENTS_ENABLED:"0"}),{} as never,{} as never)).toEqual({});
});
it.each(Object.keys(stripe).filter(key => key !== "STRIPE_YEARLY_PRICE_ID"))("membership production fails closed without %s", key => {
  const source: Record<string, string | undefined> = { ...fixture, ...stripe, NODE_ENV: "production", ENTITLEMENTS_ENABLED: "1" }; delete source[key];
  expect(() => readEnv(source)).toThrow("Stripe settings required");
});
it("membership production starts without a legacy yearly price", () => {
  const env = readEnv({ ...fixture, ...stripe, STRIPE_YEARLY_PRICE_ID: undefined, NODE_ENV: "production", ENTITLEMENTS_ENABLED: "1" });
  expect(configureBilling(env, {} as never, {} as never).billing?.stripe?.settings).toMatchObject({ monthlyPrice: stripe.STRIPE_MONTHLY_PRICE_ID });
});
it("membership production starts with complete Stripe settings and no store settings", () => {
  const env = readEnv({ ...fixture, ...stripe, NODE_ENV: "production", ENTITLEMENTS_ENABLED: "1" });
  expect(env.ENTITLEMENTS_ENABLED).toBe(true);
  const configured = configureBilling(env, { query: async () => { throw Error("startup DB forbidden"); }, exec: async () => {} }, { sendCode: async () => {} });
  expect(configured.billing?.stripe?.settings.portalConfiguration).toBe(stripe.STRIPE_PORTAL_CONFIGURATION_ID);
  expect(configured.billing?.apple).toBe(false); expect(configured.billing?.google).toBe(false);
});
it("flag off requires no billing settings and constructs no providers even with stale invalid settings", () => {
  const env = readEnv({ ...fixture, NODE_ENV: "production", ENTITLEMENTS_ENABLED: "0", BILLING_WEB_ORIGIN: "not-a-url", STRIPE_SECRET_KEY: "not-a-key", STRIPE_PORTAL_CONFIGURATION_ID: "not-a-portal", BILLING_GOOGLE_SERVICE_ACCOUNT_JSON: "not-json" });
  expect(configureBilling(env, {} as never, {} as never)).toEqual({});
});
it.each([undefined, "", "bpc_", "pcfg_other", "bpc_bad-id", "bpc_bad_id"])("enabled development billing refuses missing or malformed portal configuration: %s", portal => {
  expect(() => readEnv({ ...fixture, ...stripe, ENTITLEMENTS_ENABLED: "1", STRIPE_PORTAL_CONFIGURATION_ID: portal })).toThrow();
});
it.each([
  { STRIPE_SECRET_KEY: "sk_test_synthetic" }, { BILLING_WEB_ORIGIN: "http://web.fixture.invalid" },
  { BILLING_WEB_ORIGIN: "https://web.fixture.invalid/path" }, { BILLING_WEB_ORIGIN: "https://name:password@web.fixture.invalid" },
  { STRIPE_YEARLY_PRICE_ID: "price_month" }, { STRIPE_WEBHOOK_SECRET: "invalid" }, { BILLING_INTERNAL_TOKEN: "short" },
  { STRIPE_PORTAL_CONFIGURATION_ID: "bpc_" }, { STRIPE_PORTAL_CONFIGURATION_ID: "price_wrong" },
])("production refuses invalid billing configuration: %j", patch => {
  expect(() => readEnv({ ...fixture, ...stripe, ...patch, NODE_ENV: "production", ENTITLEMENTS_ENABLED: "1" })).toThrow();
});
it.each([
  { BILLING_APPLE_BUNDLE_ID: "com.knightaiav.dandelist" },
  { BILLING_APPLE_BUNDLE_ID: "com.knightaiav.dandelist", BILLING_APPLE_ENVIRONMENT: "Sandbox" },
  { BILLING_APPLE_BUNDLE_ID: "com.knightaiav.dandelist", BILLING_APPLE_ENVIRONMENT: "Production" },
  { BILLING_GOOGLE_PACKAGE_NAME: "com.knightaiav.dandelist" },
])("production refuses partial or sandbox store configuration: %j", patch => {
  expect(() => readEnv({ ...fixture, ...stripe, ...patch, NODE_ENV: "production", ENTITLEMENTS_ENABLED: "1" })).toThrow();
});
it("Apple production configuration builds the offline verifier without store credentials", () => {
  const env = readEnv({ ...fixture, ...stripe, NODE_ENV: "production", ENTITLEMENTS_ENABLED: "1", BILLING_APPLE_BUNDLE_ID: "com.knightaiav.dandelist", BILLING_APPLE_ENVIRONMENT: "Production", BILLING_APPLE_APP_ID: "123456789" });
  const configured = configureBilling(env, {} as never, {} as never); expect(configured.billing?.apple).toBe(true);
});
it("keeps Google recovery off with ordinary Play billing and the scheduler token configured", () => {
  const source = {
    ...fixture, ...stripe, NODE_ENV: "production", ENTITLEMENTS_ENABLED: "1",
    BILLING_INTERNAL_TOKEN: "synthetic-32-character-sweep-token",
    BILLING_GOOGLE_PACKAGE_NAME: "com.knightaiav.dandelist",
    BILLING_GOOGLE_PUSH_AUDIENCE: "https://api.fixture.invalid/billing/google/notifications",
    BILLING_GOOGLE_PUSH_EMAIL: "push@fixture.iam.gserviceaccount.com",
    BILLING_GOOGLE_SERVICE_ACCOUNT_JSON: JSON.stringify({
      client_email: "billing@fixture.iam.gserviceaccount.com", private_key: "-----BEGIN PRIVATE KEY-----",
    }),
  };
  const defaultBilling = configureBilling(readEnv(source), {} as never, {} as never);
  expect(defaultBilling.billing?.google).toBe(true);
  expect(defaultBilling.billingJobs?.nativeRecovery).toBeUndefined();
  const enabled = readEnv({ ...source, BILLING_GOOGLE_RECOVERY_ENABLED: "1" });
  expect(configureBilling(enabled, {} as never, {} as never).billingJobs?.nativeRecovery).toBeDefined();
  expect(() => readEnv({ ...source, BILLING_GOOGLE_RECOVERY_ENABLED: "1", BILLING_INTERNAL_TOKEN: undefined }))
    .toThrow(/Google recovery requires/);
});
it.each([undefined, "", "0", "true", "on", "yes", "TRUE", " 1", "1 ", "01", "1"])("Managed Payments requires exactly 1: %s", value => {
  const env = readEnv({ ...fixture, ...stripe, NODE_ENV: "production", ENTITLEMENTS_ENABLED: "1", STRIPE_MANAGED_PAYMENTS: value });
  expect(env.STRIPE_MANAGED_PAYMENTS).toBe(value === "1");
  expect(configureBilling(env, {} as never, {} as never).billing?.stripe?.settings.managedPayments).toBe(value === "1");
});
it("Managed Payments opt-in alone never enables membership or constructs a provider", () => {
  const env = readEnv({ ...fixture, NODE_ENV: "production", STRIPE_MANAGED_PAYMENTS: "1" });
  expect(env.ENTITLEMENTS_ENABLED).toBe(false);
  expect(configureBilling(env, {} as never, {} as never)).toEqual({});
});

// Keyless production Play identity (Workload Identity Federation from App Runner's role); no key document exists.
const workload = { client_email: "dandelist-play-buyer@knight-play-publishing.iam.gserviceaccount.com",
  audience: "//iam.googleapis.com/projects/123456789012/locations/global/workloadIdentityPools/dandelist-aws/providers/dandelist-apprunner",
  aws_region: "us-east-1", aws_role_arn: "arn:aws:iam::481609031197:role/dandelist-apprunner-instance" };
const keyless = { BILLING_GOOGLE_PACKAGE_NAME: google.BILLING_GOOGLE_PACKAGE_NAME, BILLING_GOOGLE_PUSH_AUDIENCE: google.BILLING_GOOGLE_PUSH_AUDIENCE,
  BILLING_GOOGLE_PUSH_EMAIL: google.BILLING_GOOGLE_PUSH_EMAIL, BILLING_GOOGLE_WORKLOAD_IDENTITY_JSON: JSON.stringify(workload) };
it("native-only production constructs the Google verifier from a keyless workload binding", () => {
  const {billing} = configureBilling(readEnv({...nativeOnly,...apple,...keyless}), {} as never, {} as never);
  expect(billing).toMatchObject({apple:true,google:true});
});
it.each([
  ["both a key document and a workload binding", {...keyless, BILLING_GOOGLE_SERVICE_ACCOUNT_JSON: google.BILLING_GOOGLE_SERVICE_ACCOUNT_JSON}],
  ["a workload binding with an unknown field", {...keyless, BILLING_GOOGLE_WORKLOAD_IDENTITY_JSON: JSON.stringify({...workload, private_key: "x"})}],
  ["a workload binding with a malformed audience", {...keyless, BILLING_GOOGLE_WORKLOAD_IDENTITY_JSON: JSON.stringify({...workload, audience: "https://example.invalid"})}],
  ["unparseable workload JSON", {...keyless, BILLING_GOOGLE_WORKLOAD_IDENTITY_JSON: "{"}],
])("refuses %s", (_name, settings) => {
  expect(() => readEnv({...nativeOnly,...settings})).toThrow("Invalid Google billing identity");
});
it("Google recovery accepts the keyless production identity", () => {
  const source = {...nativeOnly,...keyless, BILLING_INTERNAL_TOKEN: "fixture-internal-token-at-least-32-chars", BILLING_GOOGLE_RECOVERY_ENABLED: "1"};
  expect(readEnv(source).BILLING_GOOGLE_RECOVERY_ENABLED).toBe(true);
});
