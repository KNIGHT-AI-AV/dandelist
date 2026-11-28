// MG-0175 checker-v2 proposal. Run from apps/api: node --import tsx ../../docs/ops/check-credit-only-policy.mjs baseline.json candidate.json
// Same structure as check-pilot-policy.mjs (unchanged original), with the credit-only caps and fields asserted.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [baselinePath, candidatePath, ...extra] = process.argv.slice(2);
if (!baselinePath || !candidatePath || extra.length) {
  console.error("Usage: node --import tsx check-credit-only-policy.mjs baseline.json candidate.json");
  process.exit(2);
}

try {
  const { readNoMetaPolicy, CREDIT_ONLY_MAX_MS, CREDIT_ONLY_MAX_WORKSPACE_USD } = await import(pathToFileURL(resolve("src/inference-policy.ts")).href);
  const { PILOT_USER_UTC_DAY_USD } = await import(pathToFileURL(resolve("src/inference.ts")).href);
  const baseline = JSON.parse(readFileSync(baselinePath, "utf8"));
  assert.deepEqual(baseline.limits, { callUsd: 0.05, dailyUsd: 0.5, totalUsd: 0.5, inputBytes: 8_388_608, outputTokens: 2048, toolCalls: 8 });
  assert.equal(baseline.provider, "anthropic-api");
  assert.equal(baseline.modelId, "claude-haiku-5-5");
  assert.equal(PILOT_USER_UTC_DAY_USD, 0.25);
  assert.equal(CREDIT_ONLY_MAX_MS, 30 * 86_400_000);
  assert.equal(CREDIT_ONLY_MAX_WORKSPACE_USD, 25);

  const candidate = readNoMetaPolicy(JSON.parse(readFileSync(candidatePath, "utf8")), Date.now());
  assert.deepEqual(candidate.limits, { callUsd: 0.05, dailyUsd: 0.8, totalUsd: 125, monthlyUsd: 25, inputBytes: 8_388_608, outputTokens: 2048, toolCalls: 8 });
  assert.equal(candidate.provider, baseline.provider);
  assert.equal(candidate.modelId, baseline.modelId);
  assert.equal(candidate.billingAccountId, baseline.billingAccountId);
  assert.deepEqual([...candidate.funding.capabilities].sort(), ["app-tools", "text", "vision"]);
  assert.ok(candidate.funding.checkedAtMs > baseline.funding.checkedAtMs);
  assert.notEqual(candidate.funding.receiptId, baseline.funding.receiptId);
  assert.equal(candidate.funding.paymentMethodOnFile, false);
  assert.ok(candidate.funding.workspaceMonthlyCapUsd <= 25 && candidate.limits.monthlyUsd <= candidate.funding.workspaceMonthlyCapUsd);
  assert.ok(candidate.funding.expiresAtMs <= candidate.funding.keyExpiresAtMs);
  assert.ok(candidate.limits.totalUsd <= candidate.funding.eligibleRemainingUsd);

  console.log(JSON.stringify({
    policyStructureAndCaps: "pass", model: candidate.modelId,
    checkedAtUtc: new Date(candidate.funding.checkedAtMs).toISOString(),
    expiresAtUtc: new Date(candidate.funding.expiresAtMs).toISOString(),
    keyExpiresAtUtc: new Date(candidate.funding.keyExpiresAtMs).toISOString(),
    callUsd: 0.05, personUtcDayUsd: PILOT_USER_UTC_DAY_USD, globalUtcDayUsd: 0.8, globalUtcMonthUsd: 25, globalLifetimeUsd: 125,
  }));
} catch {
  console.error("Rejected. Check the source, funding dates and key expiry, new receipt, original billing route, capabilities, credit-only fields and approved caps.");
  process.exitCode = 1;
}
