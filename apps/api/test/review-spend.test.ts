import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { HAIKU_MODEL } from "@dandelist/meta";
import { holdReviewBudget } from "../src/billing/review-spend";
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
afterAll(async () => { await primary?.end(); await review?.end(); });

it("counts concurrent production holds before review can dispatch, without consuming public free allowance", async () => {
  const limits = { dailyUsd: 0.055, totalUsd: 0.1, monthlyUsd: 0.08 };
  const customer = await reserve(primary, { pool: "claude", usd: 0.04 });
  expect(customer).not.toBe("slots");
  if (customer === "slots") return;
  try {
    await expect(holdReviewBudget({ db: primary, limits }, 0.02, now())).rejects.toMatchObject({ scope: "daily" });
  } finally { await customer.release(); }

  const unused = await holdReviewBudget({ db: primary, limits }, 0.02, now());
  await unused.release();
  await expect(unused.precharge()).rejects.toMatchObject({ scope: "daily" });
  const yesterday = new Date(now().getTime() - 86_400_000);
  const stale = await holdReviewBudget({ db: primary, limits }, 0.02, yesterday);
  await expect(stale.precharge()).rejects.toMatchObject({ scope: "daily" });
  await stale.release();
  expect((await primary.query("select 1 from spend_ledger")).rows).toHaveLength(0);
});

it("charges the shared ceiling before HTTP, records actual usage only for the isolated user, and refuses once the shared cap fills", async () => {
  const limits = { dailyUsd: 0.02, totalUsd: 0.025, monthlyUsd: 0.023 };
  const userId = (await review.query<{ id: string }>(
    "insert into users(email, ai_consent_version) values ('reviewer@fixture.invalid',$1) returning id",
    [AI_CONSENT_VERSION],
  )).rows[0]!.id;
  const policy = fixturePolicy(now(), { dailyUsd: 0.2, totalUsd: 1 });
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
      sharedReviewBudget: { db: primary, limits } },
  }, userId, "describe").responses;
  const prompt = { input: [{ role: "user", content: [{ type: "input_text", text: "Fixture prompt" }] }] };
  const first = await responses(prompt);
  expect(first.usage.model).toBe(HAIKU_MODEL);
  expect((await review.query("select user_id, kind from spend_ledger")).rows).toEqual([{ user_id: userId, kind: "describe" }]);
  await expect(responses(prompt)).rejects.toMatchObject({ scope: "daily" });
  const policies = inferenceCeilings(limits.dailyUsd, limits.totalUsd, now(), limits.monthlyUsd);
  await expect(reserve(primary, { pool: "claude", usd: 0.01, policies })).rejects.toMatchObject({ scope: "daily" });
  expect(provider).toHaveBeenCalledTimes(1);
});
