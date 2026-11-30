import { z } from "zod";
import type { Env } from "../env";
import { admittedInferencePolicy } from "../inference";
import { normalizeEmail } from "../tokens";

const connection = z.object({
  BILLING_REVIEW_EMAIL: z.string().trim().email().max(254),
  BILLING_REVIEW_CODE: z.string().regex(/^\d{6}$/),
  BILLING_REVIEW_DATABASE_URL: z.string().url(),
  BILLING_REVIEW_JWT_SECRET: z.string().min(32),
  BILLING_REVIEW_CODE_PEPPER: z.string().min(16),
  BILLING_REVIEW_INFERENCE_LIMITS: z.string().min(1),
});
const allocationSchema = z.object({
  dailyUsd: z.number().finite().positive(),
  totalUsd: z.number().finite().positive(),
  monthlyUsd: z.number().finite().positive().optional(),
}).strict();
const playIdentity = z.object({ client_email: z.string().email().regex(/\.gserviceaccount\.com$/i) });
const playReviewAccount = playIdentity.extend({ private_key: z.string().startsWith("-----BEGIN PRIVATE KEY-----") });

function readReviewPlayAccount(env: Env, source: Record<string, string | undefined>) {
  if (source.BILLING_REVIEW_GOOGLE_ENABLED !== "1") return undefined;
  try {
    const review = playReviewAccount.parse(JSON.parse(source.BILLING_REVIEW_GOOGLE_SERVICE_ACCOUNT_JSON ?? ""));
    if (env.BILLING_GOOGLE_SERVICE_ACCOUNT_JSON) {
      const live = playIdentity.parse(JSON.parse(env.BILLING_GOOGLE_SERVICE_ACCOUNT_JSON));
      if (live.client_email.toLowerCase() === review.client_email.toLowerCase()) throw new Error();
    }
    return review;
  } catch {
    throw new Error("Play review requires a dedicated service account separate from production billing");
  }
}

/** Share the existing verified provider and parent ceiling while keeping a smaller reviewer ledger. */
export function readReviewBillingEnv(env: Env, source: Record<string, string | undefined>, now: number) {
  if (source.BILLING_REVIEW_ENABLED !== "1") return undefined;
  const parsed = connection.safeParse(source);
  if (!parsed.success || env.BILLING_SANDBOX_ENABLED) {
    throw new Error("Billing review requires its own email and code, isolated database and session keys, and an inference allocation");
  }
  const settings = parsed.data;
  const email = normalizeEmail(settings.BILLING_REVIEW_EMAIL);
  if ((env.JUDGE_EMAIL && email === normalizeEmail(env.JUDGE_EMAIL)) || settings.BILLING_REVIEW_CODE === env.JUDGE_CODE) {
    throw new Error("Billing review email and code must differ from the free App Review login");
  }
  const liveDb = new URL(env.DATABASE_URL);
  const testDb = new URL(settings.BILLING_REVIEW_DATABASE_URL);
  const postgresProtocol = testDb.protocol === "postgres:" || testDb.protocol === "postgresql:";
  if (!postgresProtocol || testDb.host !== liveDb.host || testDb.pathname !== "/dandelist_sandbox" ||
      testDb.username !== "dandelist_sandbox_app" || !testDb.password || testDb.search || testDb.hash ||
      !/\.rds\.amazonaws\.com$/i.test(testDb.hostname) ||
      liveDb.pathname === testDb.pathname || liveDb.username === testDb.username ||
      settings.BILLING_REVIEW_JWT_SECRET === env.JWT_SECRET || settings.BILLING_REVIEW_CODE_PEPPER === env.CODE_PEPPER) {
    throw new Error("Apple review bindings must be isolated from the production app");
  }
  let policy, primaryLimits;
  try {
    const shared = admittedInferencePolicy({
      apiKey: env.ANTHROPIC_API_KEY,
      keyOrganizationVerified: env.INFERENCE_KEY_ORG_VERIFIED,
      policy: JSON.parse(env.INFERENCE_FUNDING_POLICY ?? "null"),
    }, now);
    const allocation = allocationSchema.parse(JSON.parse(settings.BILLING_REVIEW_INFERENCE_LIMITS));
    const max = shared.limits;
    if (allocation.dailyUsd >= max.dailyUsd || allocation.totalUsd >= max.totalUsd ||
        (max.monthlyUsd === undefined ? allocation.monthlyUsd !== undefined :
          allocation.monthlyUsd === undefined || allocation.monthlyUsd >= max.monthlyUsd)) throw new Error();
    primaryLimits = max;
    policy = admittedInferencePolicy({
      apiKey: env.ANTHROPIC_API_KEY,
      keyOrganizationVerified: true,
      policy: { ...shared, limits: { ...max, ...allocation, callUsd: Math.min(max.callUsd, allocation.dailyUsd) } },
    }, now);
  } catch {
    throw new Error("Apple review requires a smaller allocation within the current verified production inference policy");
  }
  return {
    databaseUrl: settings.BILLING_REVIEW_DATABASE_URL,
    jwtSecret: settings.BILLING_REVIEW_JWT_SECRET,
    codePepper: settings.BILLING_REVIEW_CODE_PEPPER,
    reviewLogin: { email, code: settings.BILLING_REVIEW_CODE },
    playAccount: readReviewPlayAccount(env, source),
    inference: { apiKey: env.ANTHROPIC_API_KEY, keyOrganizationVerified: true, policy },
    primaryLimits,
  };
}
