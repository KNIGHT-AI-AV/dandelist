import { z } from "zod";
import type { Env } from "../env";
import { admittedInferencePolicy } from "../inference";

const connection = z.object({
  BILLING_REVIEW_DATABASE_URL: z.string().url(),
  BILLING_REVIEW_JWT_SECRET: z.string().min(32),
  BILLING_REVIEW_CODE_PEPPER: z.string().min(16),
  BILLING_REVIEW_ANTHROPIC_API_KEY: z.string().min(1),
  BILLING_REVIEW_INFERENCE_FUNDING_POLICY: z.string().min(1),
});

/** Bind the already-isolated store database and an independently attested inference funding lane. */
export function readReviewBillingEnv(env: Env, source: Record<string, string | undefined>, now: number) {
  if (source.BILLING_REVIEW_ENABLED !== "1") return undefined;
  const parsed = connection.safeParse(source);
  if (!parsed.success || !env.JUDGE_EMAIL || !env.JUDGE_CODE || env.BILLING_SANDBOX_ENABLED ||
      source.BILLING_REVIEW_INFERENCE_KEY_ORG_VERIFIED !== "1") {
    throw new Error("Apple review requires the enrolled login and isolated database, session and verified inference configuration");
  }
  const settings = parsed.data;
  const liveDb = new URL(env.DATABASE_URL);
  const testDb = new URL(settings.BILLING_REVIEW_DATABASE_URL);
  if (testDb.protocol !== "postgresql:" || testDb.host !== liveDb.host || testDb.pathname !== "/dandelist_sandbox" ||
      testDb.username !== "dandelist_sandbox_app" || !testDb.password || testDb.search || testDb.hash ||
      !/\.rds\.amazonaws\.com$/i.test(testDb.hostname) ||
      liveDb.pathname === testDb.pathname || liveDb.username === testDb.username ||
      settings.BILLING_REVIEW_JWT_SECRET === env.JWT_SECRET || settings.BILLING_REVIEW_CODE_PEPPER === env.CODE_PEPPER ||
      settings.BILLING_REVIEW_ANTHROPIC_API_KEY === env.ANTHROPIC_API_KEY) {
    throw new Error("Apple review bindings must be isolated from the production app");
  }
  let policy;
  try {
    policy = admittedInferencePolicy({
      apiKey: settings.BILLING_REVIEW_ANTHROPIC_API_KEY,
      keyOrganizationVerified: true,
      policy: JSON.parse(settings.BILLING_REVIEW_INFERENCE_FUNDING_POLICY),
    }, now);
    const productionBinding = JSON.parse(env.INFERENCE_FUNDING_POLICY ?? "null");
    const productionAccount = z.object({ billingAccountId: z.string().min(1) }).safeParse(productionBinding);
    if (env.ANTHROPIC_API_KEY && (!productionAccount.success || productionAccount.data.billingAccountId === policy.billingAccountId)) throw new Error();
  } catch {
    throw new Error("Apple review requires a current, separately funded inference policy");
  }
  return {
    databaseUrl: settings.BILLING_REVIEW_DATABASE_URL,
    jwtSecret: settings.BILLING_REVIEW_JWT_SECRET,
    codePepper: settings.BILLING_REVIEW_CODE_PEPPER,
    reviewLogin: { email: env.JUDGE_EMAIL, code: env.JUDGE_CODE },
    inference: { apiKey: settings.BILLING_REVIEW_ANTHROPIC_API_KEY, keyOrganizationVerified: true, policy },
  };
}
