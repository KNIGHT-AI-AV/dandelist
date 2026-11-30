import { createHash, randomUUID } from "node:crypto";
import type { Db } from "../db";

type Platform = "ios" | "android";
export interface NativeRecoveryClaim {
  platform: Platform;
  userId: string;
  externalKey: string;
  originalTransactionId: string;
  product: string;
  state: "active" | "grace";
  expiresAt: Date;
  eventAt: Date;
  claimedAt: Date;
}
export interface NativeRecoveryFact {
  product: string;
  state: "active" | "grace" | "expired" | "revoked";
  expiresAt: Date;
  eventAt: Date;
  cancelAtPeriodEnd: boolean;
  eventId: string;
}
/** Store adapters verify the exact account, product and purchase. They do not write the ledger. */
export type NativeRecoveryAdapter = (claim: NativeRecoveryClaim) => Promise<NativeRecoveryFact | null>;
type Adapters = Partial<Record<Platform, NativeRecoveryAdapter>>;
type Reserved = Omit<NativeRecoveryClaim, "expiresAt" | "eventAt" | "claimedAt"> & {
  expiresAt: string; eventAt: string; claimedAt: string;
};
type Result = "applied" | "skipped" | "unavailable";

const claimSql = `
  with instant as materialized (select clock_timestamp() as at),
  candidates as materialized (
    select p.platform, p.external_key, p.user_id, p.original_transaction_id,
      p.product, p.state, p.expires_at, p.event_at
    from entitlement_purchases p
    left join native_purchase_recovery r using (platform, external_key)
    cross join instant i
    where p.platform = $1 and p.upsell_paid and p.state in ('active','grace')
      and not p.cancel_at_period_end
      and p.expires_at between i.at - interval '7 days' and i.at + interval '6 hours'
      and (r.check_after is null or r.check_after <= i.at)
    order by r.check_after nulls first, p.expires_at, p.external_key
    limit 4 for update of p skip locked
  ), claimed as (
    insert into native_purchase_recovery(platform, external_key, claim_id, check_after)
      select p.platform, p.external_key, $2::uuid, i.at + interval '1 hour'
      from candidates p cross join instant i
    on conflict (platform, external_key) do update
      set claim_id = excluded.claim_id, check_after = excluded.check_after
      where native_purchase_recovery.check_after <= (select at from instant)
    returning platform, external_key
  )
  select p.platform, p.external_key as "externalKey", p.user_id as "userId",
    p.original_transaction_id as "originalTransactionId", p.product, p.state,
    p.expires_at::text as "expiresAt", p.event_at::text as "eventAt", i.at::text as "claimedAt"
  from candidates p join claimed using (platform, external_key) cross join instant i
`;

export class NativePurchaseRecovery {
  constructor(private db: Db, private adapters: Adapters) {}

  private async recover(row: Reserved, claimId: string, lookup: NativeRecoveryAdapter): Promise<Result> {
    try {
      const fact = await lookup({
        ...row, expiresAt: new Date(row.expiresAt), eventAt: new Date(row.eventAt), claimedAt: new Date(row.claimedAt),
      });
      if (!fact || fact.product !== row.product || !fact.eventId || fact.eventId.length > 512
          || !Number.isFinite(fact.expiresAt.getTime()) || !Number.isFinite(fact.eventAt.getTime())) {
        return "skipped";
      }
      const event = "native-recovery:" + createHash("sha256")
        .update(JSON.stringify([row.externalKey, fact.eventId])).digest("hex");
      const applied = (await this.db.query<{ applied: boolean }>(
        "select native_purchase_recovery_apply($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) as applied",
        [row.userId, row.platform, row.externalKey, claimId, row.state, row.expiresAt, row.eventAt,
          row.originalTransactionId, fact.product, fact.state, fact.expiresAt.toISOString(),
          fact.eventAt.toISOString(), fact.cancelAtPeriodEnd, event],
      )).rows[0]?.applied;
      return applied ? "applied" : "skipped";
    } catch {
      // Provider error messages may contain transaction credentials. Only
      // aggregate outcomes can leave this job, including on retries.
      return "unavailable";
    }
  }

  async sweep() {
    const totals = { claimed: 0, applied: 0, skipped: 0, unavailable: 0 };
    for (const platform of ["ios", "android"] as const) {
      const lookup = this.adapters[platform];
      if (!lookup) continue;
      const id = randomUUID();
      const { rows } = await this.db.query<Reserved>(claimSql, [platform, id]);
      totals.claimed += rows.length;
      for (const result of await Promise.all(rows.map(row => this.recover(row, id, lookup)))) totals[result]++;
    }
    return totals;
  }
}
