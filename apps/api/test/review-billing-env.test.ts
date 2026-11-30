import { expect, it } from "vitest";
import { readEnv } from "../src/env";
import { readReviewBillingEnv } from "../src/billing/review-env";
import { fixturePolicy } from "./fixture-app";

const now = new Date("2026-11-29T18:00:00Z");
const host = "fixture.instance.us-east-1.rds.amazonaws.com:5432";
const policy = fixturePolicy(now, { dailyUsd: 0.2, totalUsd: 1 });
policy.limits.callUsd = 0.05;
const source = {
  BILLING_REVIEW_ENABLED: "1",
  BILLING_REVIEW_DATABASE_URL: `postgresql://dandelist_sandbox_app:synthetic@${host}/dandelist_sandbox`,
  BILLING_REVIEW_JWT_SECRET: "synthetic-review-session-key-length-32",
  BILLING_REVIEW_CODE_PEPPER: "synthetic-review-pepper",
  BILLING_REVIEW_ANTHROPIC_API_KEY: "synthetic-review-ai",
  BILLING_REVIEW_INFERENCE_FUNDING_POLICY: JSON.stringify(policy),
  BILLING_REVIEW_INFERENCE_KEY_ORG_VERIFIED: "1",
};
const live = readEnv({
  DATABASE_URL: `postgresql://live_app:synthetic@${host}/dandelist`,
  JWT_SECRET: "synthetic-production-session-key-length-32", CODE_PEPPER: "synthetic-production-pepper",
  JUDGE_EMAIL: "reviewer@fixture.invalid", JUDGE_CODE: "123456", ANTHROPIC_API_KEY: "synthetic-live-ai",
  INFERENCE_FUNDING_POLICY: JSON.stringify({ billingAccountId: "synthetic-live-account" }),
});

it("leaves ordinary deployments off and permits the exact isolated runtime binding when explicitly enabled", () => {
  expect(readReviewBillingEnv(live, {}, now.getTime())).toBeUndefined();
  expect(readReviewBillingEnv(live, source, now.getTime())).toMatchObject({
    databaseUrl: source.BILLING_REVIEW_DATABASE_URL, jwtSecret: source.BILLING_REVIEW_JWT_SECRET,
    reviewLogin: { email: "reviewer@fixture.invalid" },
    inference: { keyOrganizationVerified: true },
  });
});

it.each([
  { BILLING_REVIEW_DATABASE_URL: live.DATABASE_URL },
  { BILLING_REVIEW_DATABASE_URL: source.BILLING_REVIEW_DATABASE_URL.replace("fixture.instance", "foreign.instance") },
  { BILLING_REVIEW_DATABASE_URL: source.BILLING_REVIEW_DATABASE_URL + "?search_path=public" },
  { BILLING_REVIEW_JWT_SECRET: live.JWT_SECRET },
  { BILLING_REVIEW_CODE_PEPPER: live.CODE_PEPPER },
  { BILLING_REVIEW_ANTHROPIC_API_KEY: live.ANTHROPIC_API_KEY },
])("rejects overlapping or unapproved storage, signing and provider bindings", patch => {
  expect(() => readReviewBillingEnv(live, { ...source, ...patch }, now.getTime())).toThrow(/isolated/);
});

it("refuses an expired funding attestation or an attribution account shared with production", () => {
  expect(() => readReviewBillingEnv(live, source, now.getTime() + 3_600_001)).toThrow(/separately funded/);
  const shared = { ...live, INFERENCE_FUNDING_POLICY: source.BILLING_REVIEW_INFERENCE_FUNDING_POLICY };
  expect(() => readReviewBillingEnv(shared, source, now.getTime())).toThrow(/separately funded/);
});
