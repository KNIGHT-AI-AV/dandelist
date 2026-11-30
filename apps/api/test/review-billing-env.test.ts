import { expect, it } from "vitest";
import { readEnv } from "../src/env";
import { readReviewBillingEnv } from "../src/billing/review-env";
import { fixturePolicy } from "./fixture-app";

const now = new Date("2026-11-29T18:00:00Z");
const host = "fixture.instance.us-east-1.rds.amazonaws.com:5432";
const policy = fixturePolicy(now, { dailyUsd: 0.8, totalUsd: 5 });
policy.limits.callUsd = 0.05;
const source = {
  BILLING_REVIEW_ENABLED: "1",
  BILLING_REVIEW_EMAIL: " Retail-Review@fixture.invalid ",
  BILLING_REVIEW_CODE: "234567",
  BILLING_REVIEW_DATABASE_URL: `postgresql://dandelist_sandbox_app:synthetic@${host}/dandelist_sandbox`,
  BILLING_REVIEW_JWT_SECRET: "synthetic-review-session-key-length-32",
  BILLING_REVIEW_CODE_PEPPER: "synthetic-review-pepper",
  BILLING_REVIEW_INFERENCE_LIMITS: JSON.stringify({ dailyUsd: 0.2, totalUsd: 1 }),
};
const live = readEnv({
  DATABASE_URL: `postgresql://live_app:synthetic@${host}/dandelist`,
  JWT_SECRET: "synthetic-production-session-key-length-32", CODE_PEPPER: "synthetic-production-pepper",
  JUDGE_EMAIL: "reviewer@fixture.invalid", JUDGE_CODE: "123456", ANTHROPIC_API_KEY: "synthetic-live-ai",
  INFERENCE_KEY_ORG_VERIFIED: "1", INFERENCE_FUNDING_POLICY: JSON.stringify(policy),
});

it("leaves ordinary deployments off and permits the exact isolated runtime binding when explicitly enabled", () => {
  expect(readReviewBillingEnv(live, {}, now.getTime())).toBeUndefined();
  expect(readReviewBillingEnv(live, source, now.getTime())).toMatchObject({
    databaseUrl: source.BILLING_REVIEW_DATABASE_URL, jwtSecret: source.BILLING_REVIEW_JWT_SECRET,
    reviewLogin: { email: "retail-review@fixture.invalid", code: "234567" },
    inference: { apiKey: live.ANTHROPIC_API_KEY, keyOrganizationVerified: true, policy: {
      billingAccountId: policy.billingAccountId, limits: { dailyUsd: 0.2, totalUsd: 1 },
    } },
    primaryLimits: { dailyUsd: 0.8, totalUsd: 5 },
  });
});

it("accepts the existing sandbox URL scheme used by the protected database secret", () => {
  const databaseUrl = source.BILLING_REVIEW_DATABASE_URL.replace(/^postgresql:/, "postgres:");
  expect(readReviewBillingEnv(live, { ...source, BILLING_REVIEW_DATABASE_URL: databaseUrl }, now.getTime())?.databaseUrl)
    .toBe(databaseUrl);
});

it.each([
  { BILLING_REVIEW_EMAIL: undefined },
  { BILLING_REVIEW_CODE: undefined },
  { BILLING_REVIEW_EMAIL: "invalid-email" },
  { BILLING_REVIEW_CODE: "wrong-format" },
])("requires a complete separate login when review is enabled", patch => {
  expect(() => readReviewBillingEnv(live, { ...source, ...patch }, now.getTime())).toThrow(/own email and code/);
});

it.each([
  { BILLING_REVIEW_EMAIL: " REVIEWER@fixture.invalid " },
  { BILLING_REVIEW_CODE: live.JUDGE_CODE },
])("rejects reuse of either free App Review binding", patch => {
  expect(() => readReviewBillingEnv(live, { ...source, ...patch }, now.getTime())).toThrow(/must differ/);
  expect(readReviewBillingEnv(live, { ...source, ...patch, BILLING_REVIEW_ENABLED: "0" }, now.getTime())).toBeUndefined();
});

it.each([
  { BILLING_REVIEW_DATABASE_URL: live.DATABASE_URL },
  { BILLING_REVIEW_DATABASE_URL: source.BILLING_REVIEW_DATABASE_URL.replace(/^postgresql:/, "https:") },
  { BILLING_REVIEW_DATABASE_URL: source.BILLING_REVIEW_DATABASE_URL.replace("fixture.instance", "foreign.instance") },
  { BILLING_REVIEW_DATABASE_URL: source.BILLING_REVIEW_DATABASE_URL + "?search_path=public" },
  { BILLING_REVIEW_JWT_SECRET: live.JWT_SECRET },
  { BILLING_REVIEW_CODE_PEPPER: live.CODE_PEPPER },
])("rejects overlapping or unapproved storage and signing bindings", patch => {
  expect(() => readReviewBillingEnv(live, { ...source, ...patch }, now.getTime())).toThrow(/isolated/);
});

it("refuses expired or unverified funding and an allocation outside the approved ceiling", () => {
  expect(() => readReviewBillingEnv(live, source, now.getTime() + 3_600_001)).toThrow(/current verified/);
  expect(() => readReviewBillingEnv({ ...live, INFERENCE_KEY_ORG_VERIFIED: false }, source, now.getTime())).toThrow(/current verified/);
  const tooLarge = { ...source, BILLING_REVIEW_INFERENCE_LIMITS: JSON.stringify({ dailyUsd: 0.8, totalUsd: 5 }) };
  expect(() => readReviewBillingEnv(live, tooLarge, now.getTime())).toThrow(/smaller allocation/);
});

it("requires a smaller monthly allocation when the verified production policy uses one", () => {
  const creditOnly = structuredClone(policy);
  Object.assign(creditOnly.limits, { monthlyUsd: 4 });
  Object.assign(creditOnly.funding, { paymentMethodOnFile: false, workspaceMonthlyCapUsd: 4, keyExpiresAtMs: now.getTime() + 7_200_000 });
  const funded = { ...live, INFERENCE_FUNDING_POLICY: JSON.stringify(creditOnly) };
  expect(() => readReviewBillingEnv(funded, source, now.getTime())).toThrow(/smaller allocation/);
  const withMonth = { ...source, BILLING_REVIEW_INFERENCE_LIMITS: JSON.stringify({ dailyUsd: 0.2, totalUsd: 1, monthlyUsd: 0.8 }) };
  expect(readReviewBillingEnv(funded, withMonth, now.getTime())?.inference.policy.limits.monthlyUsd).toBe(0.8);
});

it("requires an explicit Play review opt-in and a separate service account", () => {
  const account = {
    client_email: "review@synthetic-project.iam.gserviceaccount.com",
    private_key: "-----BEGIN PRIVATE KEY-----\nsynthetic-fixture\n-----END PRIVATE KEY-----",
  };
  const secret = JSON.stringify(account);
  const binding = { BILLING_REVIEW_GOOGLE_SERVICE_ACCOUNT_JSON: secret };
  const enabled = { ...source, ...binding, BILLING_REVIEW_GOOGLE_ENABLED: "1" };
  expect(readReviewBillingEnv(live, { ...source, ...binding }, now.getTime())?.playIdentity).toBeUndefined();
  expect(readReviewBillingEnv(live, { ...enabled, BILLING_REVIEW_ENABLED: "0" }, now.getTime())).toBeUndefined();
  expect(readReviewBillingEnv(live, enabled, now.getTime())?.playIdentity).toEqual({ kind: "pem", binding: account });
  expect(() => readReviewBillingEnv(live, { ...enabled, BILLING_REVIEW_GOOGLE_SERVICE_ACCOUNT_JSON: "malformed" }, now.getTime())).toThrow(/dedicated service account/);
  expect(() => readReviewBillingEnv({ ...live, BILLING_GOOGLE_SERVICE_ACCOUNT_JSON: secret }, enabled, now.getTime())).toThrow(/separate from production/);
});

const workload = {
  client_email: "dandelist-review@fixture-project.iam.gserviceaccount.com",
  audience: "//iam.googleapis.com/projects/1234567890/locations/global/workloadIdentityPools/review-pool/providers/aws-review",
  aws_region: "us-east-1",
  aws_role_arn: "arn:aws:iam::000000000001:role/dandelist-review-fixture",
};
const enabledWorkload = {
  ...source,
  BILLING_REVIEW_GOOGLE_ENABLED: "1",
  BILLING_REVIEW_GOOGLE_WORKLOAD_IDENTITY_JSON: JSON.stringify(workload),
};

it("selects the dedicated keyless service account only in enabled Play review", () => {
  expect(readReviewBillingEnv(live, enabledWorkload, now.getTime())?.playIdentity).toEqual({ kind: "workload", binding: workload });
  expect(readReviewBillingEnv(live, { ...enabledWorkload, BILLING_REVIEW_GOOGLE_ENABLED: "0" }, now.getTime())?.playIdentity).toBeUndefined();
  expect(readReviewBillingEnv(live, { ...enabledWorkload, BILLING_REVIEW_ENABLED: "0" }, now.getTime())).toBeUndefined();
  expect(() => readReviewBillingEnv({
    ...live,
    BILLING_GOOGLE_SERVICE_ACCOUNT_JSON: JSON.stringify({ client_email: workload.client_email.toUpperCase() }),
  }, enabledWorkload, now.getTime())).toThrow(/separate from production billing/);
});

it.each([
  { BILLING_REVIEW_GOOGLE_SERVICE_ACCOUNT_JSON: "{}" },
  { BILLING_REVIEW_GOOGLE_WORKLOAD_IDENTITY_JSON: undefined },
  { BILLING_REVIEW_GOOGLE_WORKLOAD_IDENTITY_JSON: "invalid" },
  { BILLING_REVIEW_GOOGLE_WORKLOAD_IDENTITY_JSON: JSON.stringify({ ...workload, private_key: "forbidden" }) },
  { BILLING_REVIEW_GOOGLE_WORKLOAD_IDENTITY_JSON: JSON.stringify({ ...workload, token_url: "https://example.invalid" }) },
  { BILLING_REVIEW_GOOGLE_WORKLOAD_IDENTITY_JSON: JSON.stringify({ ...workload, audience: "https://example.invalid" }) },
  { BILLING_REVIEW_GOOGLE_WORKLOAD_IDENTITY_JSON: JSON.stringify({ ...workload, aws_role_arn: "arn:aws:iam::000000000001:user/wrong" }) },
  { BILLING_REVIEW_GOOGLE_WORKLOAD_IDENTITY_JSON: JSON.stringify({ ...workload, aws_region: "https://example.invalid" }) },
  { BILLING_REVIEW_GOOGLE_WORKLOAD_IDENTITY_JSON: JSON.stringify({ ...workload, client_email: "anyone@example.invalid" }) },
])("rejects ambiguous, missing or out-of-scope Play workload bindings", patch => {
  expect(() => readReviewBillingEnv(live, { ...enabledWorkload, ...patch }, now.getTime())).toThrow(/dedicated service account/);
});

it("refuses a reviewer workload that reuses the keyless production Play identity", () => {
  expect(() => readReviewBillingEnv({
    ...live,
    BILLING_GOOGLE_WORKLOAD_IDENTITY_JSON: JSON.stringify(workload),
  }, enabledWorkload, now.getTime())).toThrow(/separate from production billing/);
  expect(readReviewBillingEnv({
    ...live,
    BILLING_GOOGLE_WORKLOAD_IDENTITY_JSON: JSON.stringify({ ...workload, client_email: "dandelist-play-buyer@fixture-project.iam.gserviceaccount.com" }),
  }, enabledWorkload, now.getTime())?.playIdentity).toEqual({ kind: "workload", binding: workload });
});
