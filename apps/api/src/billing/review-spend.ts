import { HAIKU_MODEL } from "@dandelist/meta";
import type { Db } from "../db";
import { inferenceCeilings, reserve, SpendLimitError, type BudgetPolicy } from "../spend";
import type { NoMetaPolicy } from "../inference-policy";

type InferenceLimits = Pick<NoMetaPolicy["limits"], "dailyUsd" | "totalUsd" | "monthlyUsd">;
const reviewScope = "apple_review";
const reviewDebitKind = `${reviewScope}_budget`;

export interface SharedReviewBudget {
  db: Db;
  limits: InferenceLimits;
  allocation: InferenceLimits;
}

/** Hold within the existing atomic ceiling, then charge only if the sandbox is about to dispatch. */
export async function holdReviewBudget(budget: SharedReviewBudget, usd: number, at: Date) {
  const { db, limits, allocation } = budget;
  const policies = inferenceCeilings(limits.dailyUsd, limits.totalUsd, at, limits.monthlyUsd);
  const dayStart = policies[0]!.since;
  // The shared draw includes outstanding holds and worst-case debits. The sandbox's actual-cost ledger remains separate.
  const reviewWindows = [
    ...inferenceCeilings(allocation.dailyUsd, allocation.totalUsd, at, allocation.monthlyUsd),
    { since: "-infinity", cap: allocation.totalUsd },
  ];
  const scopePolicies = reviewWindows.map(({ since, cap }): BudgetPolicy => ({
    pool: "claude", type: "scope", scope: reviewScope, since, cap, tier: "staff",
  }));
  const hold = await reserve(db, {
    pool: "claude", usd, scope: reviewScope, policies: [...policies, ...scopePolicies],
  });
  if (hold === "slots") throw new SpendLimitError("daily");
  let charged = false;
  return {
    async release() { if (!charged) await hold.release(); },
    async precharge() {
      // spend_settle also records late provider charges. Fence this pre-dispatch debit under its
      // same mutex so a released/expired reservation can never authorize a new request.
      const { rows } = await db.query<{ ok: boolean }>(`
        with guard as materialized (
          select id from spend_mutex where id=1 for update
        ), valid as materialized (
          select r.id from guard cross join spend_reservations r
          where r.id=$1 and r.pool='claude' and r.scope=$5 and r.user_id is null
            and r.state='held' and r.expires_at>clock_timestamp()
            and clock_timestamp() >= $4::timestamptz
            and clock_timestamp() < $4::timestamptz + interval '24 hours'
          for update of r
        )
        select spend_settle(id,null,$6,$2,0,0,0,$3,clock_timestamp()) as ok from valid
      `, [hold.id, HAIKU_MODEL, usd.toFixed(6), dayStart, reviewScope, reviewDebitKind]);
      if (!rows[0]?.ok) throw new SpendLimitError("daily");
      charged = true;
    },
  };
}
