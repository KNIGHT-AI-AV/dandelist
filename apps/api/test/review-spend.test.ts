import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { HAIKU_MODEL } from "@dandelist/meta";
import { holdReviewBudget, type SharedReviewBudget } from "../src/billing/review-spend";
import { AI_CONSENT_VERSION } from "../src/consent";
import { openDb, migrate } from "../src/db";
import { inferenceFor } from "../src/inference";
import { inferenceCeilings, reserve } from "../src/spend";
import { fixturePolicy } from "./fixture-app";

let primary: Awaited<ReturnType<typeof openDb>>;
let review: Awaited<ReturnType<typeof openDb>>;
const now = () => new Date();
beforeAll(async () => {
  primary = await openDb("pglite:");
  review = await openDb("pglite:");
  await migrate(primary);
  await migrate(review);
}, 60_000);
beforeEach(async () => { await primary.exec("truncate spend_ledger, spend_reservations"); });
afterAll(async () => { await primary?.end(); await review?.end(); });

it("counts concurrent production holds before review can dispatch, without consuming public free allowance", async () => {
  const limits = { dailyUsd: 0.055, totalUsd: 0.1, monthlyUsd: 0.08 };
  const budget = { db: primary, limits, allocation: { dailyUsd: 0.03, totalUsd: 0.07, monthlyUsd: 0.06 } };
  const customer = await reserve(primary, { pool: "claude", usd: 0.04 });
  expect(customer).not.toBe("slots");
  if (customer === "slots") return;
  try {
    await expect(holdReviewBudget(budget, 0.02, now())).rejects.toMatchObject({ scope: "daily" });
  } finally { await customer.release(); }

  const unused = await holdReviewBudget(budget, 0.02, now());
  await unused.release();
  await expect(unused.precharge()).rejects.toMatchObject({ scope: "daily" });
  const yesterday = new Date(now().getTime() - 86_400_000);
  const stale = await holdReviewBudget(budget, 0.02, yesterday);
  await expect(stale.precharge()).rejects.toMatchObject({ scope: "daily" });
  await stale.release();
  expect((await primary.query("select 1 from spend_ledger")).rows).toHaveLength(0);
});

it("exhausts the review allocation before the shared ceiling and leaves ordinary inference headroom", async () => {
  const limits = { dailyUsd: 0.07, totalUsd: 0.2, monthlyUsd: 0.15 };
  const allocation = { dailyUsd: 0.02, totalUsd: 0.11, monthlyUsd: 0.08 };
  const userId = (await review.query<{ id: string }>(
    "insert into users(email, ai_consent_version) values ('reviewer@fixture.invalid',$1) returning id",
    [AI_CONSENT_VERSION],
  )).rows[0]!.id;
  const policy = fixturePolicy(now(), allocation);
  policy.limits.callUsd = 0.02;
  const provider = vi.fn(async () => {
    expect((await primary.query("select user_id, tier, kind, input_tokens from spend_ledger")).rows)
      .toEqual([{ user_id: null, tier: "staff", kind: "apple_review_budget", input_tokens: 0 }]);
    return Response.json({
      id: "msg_fixture", type: "message", role: "assistant", model: HAIKU_MODEL,
      content: [{ type: "text", text: "Fixture response." }], stop_reason: "end_turn", stop_sequence: null,
      usage: { input_tokens: 400, output_tokens: 100, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
    });
  });
  const responses = inferenceFor({
    db: review, now, inference: { apiKey: "synthetic-shared-key", keyOrganizationVerified: true, policy, fetch: provider,
      sharedReviewBudget: { db: primary, limits, allocation } },
  }, userId, "describe").responses;
  const prompt = { input: [{ role: "user", content: [{ type: "input_text", text: "Fixture prompt" }] }] };
  const first = await responses(prompt);
  expect(first.usage.model).toBe(HAIKU_MODEL);
  expect((await review.query("select user_id, kind from spend_ledger")).rows).toEqual([{ user_id: userId, kind: "describe" }]);
  await expect(responses(prompt)).rejects.toMatchObject({ scope: "daily" });
  const policies = inferenceCeilings(limits.dailyUsd, limits.totalUsd, now(), limits.monthlyUsd);
  const buyerId = (await primary.query<{ id: string }>("insert into users(email) values ('buyer@fixture.invalid') returning id")).rows[0]!.id;
  const buyer = await reserve(primary, { pool: "claude", userId: buyerId, usd: 0.05, policies });
  if (buyer === "slots") throw new Error("Expected room for a customer reservation");
  await buyer.release();
  expect(provider).toHaveBeenCalledTimes(1);
});

it("uses one reviewer allocation for concurrent holds, settled debits, and retries", async () => {
  const at = now();
  const limits = { dailyUsd: 0.12, totalUsd: 0.3, monthlyUsd: 0.25 };
  const budget = { db: primary, limits, allocation: { dailyUsd: 0.05, totalUsd: 0.15, monthlyUsd: 0.12 } };
  const raced = await Promise.allSettled(Array.from({ length: 10 }, () => holdReviewBudget(budget, 0.02, at)));
  const holds = raced.flatMap(result => result.status === "fulfilled" ? [result.value] : []);
  expect(holds).toHaveLength(2);
  const denials = raced.flatMap(result => result.status === "rejected" ? [result.reason] : []);
  expect(denials).toHaveLength(8);
  for (const denial of denials) expect(denial).toMatchObject({ scope: "daily" });

  await holds[0]!.precharge();
  await expect(holds[0]!.precharge()).rejects.toMatchObject({ scope: "daily" });
  await expect(holdReviewBudget(budget, 0.02, at)).rejects.toMatchObject({ scope: "daily" });
  const buyer = await reserve(primary, { pool: "claude", usd: 0.07,
    policies: inferenceCeilings(limits.dailyUsd, limits.totalUsd, at, limits.monthlyUsd) });
  if (buyer === "slots") throw new Error("Expected room for a customer reservation");
  await buyer.release();
  await holds[1]!.release();
  const retry = await holdReviewBudget(budget, 0.02, at);
  await retry.release();
});

it.each([
  ["daily", "2026-11-18T01:00:00Z", 0.035],
  ["monthly", "2026-11-09T01:00:00Z", 0.105],
  ["lifetime", "2026-10-19T01:00:00Z", 0.185],
] as const)("counts settled review debits against the %s allocation without denying a buyer", async (_window, priorAt, cost) => {
  const at = new Date("2026-11-18T12:00:00Z");
  const budget: SharedReviewBudget = {
    db: primary, limits: { dailyUsd: 0.25, totalUsd: 0.5, monthlyUsd: 0.4 },
    allocation: { dailyUsd: 0.04, totalUsd: 0.19, monthlyUsd: 0.11 },
  };
  await primary.query("insert into spend_ledger(user_id, model, kind, cost_usd, created_at) values (null,$1,'apple_review_budget',$2,$3)",
    [HAIKU_MODEL, cost, priorAt]);
  await expect(holdReviewBudget(budget, 0.01, at)).rejects.toMatchObject({ scope: "daily" });
  const buyer = await reserve(primary, { pool: "claude", usd: 0.05,
    policies: inferenceCeilings(budget.limits.dailyUsd, budget.limits.totalUsd, at, budget.limits.monthlyUsd) });
  if (buyer === "slots") throw new Error("Expected room for a customer reservation");
  await buyer.release();
});
