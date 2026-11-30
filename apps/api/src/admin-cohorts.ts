import { AI_CONSENT_VERSION } from "./consent";
import type { Db } from "./db";

const MIN_CELL = 5;
const DAY = 86_400_000;
const PRICE_START = "2026-11-15";

export function cohortExclusions(source: { JUDGE_EMAIL?: string; COHORT_EXCLUDED_EMAILS?: string }) {
  return [source.JUDGE_EMAIL ?? "", ...(source.COHORT_EXCLUDED_EMAILS ?? "").split(",")]
    .map(email => email.trim().toLowerCase()).filter(Boolean);
}

const hidden = { status: "unavailable_or_suppressed" } as const;
const missing = (reason: string) => ({ status: "unavailable", reason } as const);
const safePartition = (total: number, part: number) => part >= MIN_CELL && total - part >= MIN_CELL;
const share = (numerator: number, denominator: number) => ({
  status: "available" as const, numerator, denominator, ratio: numerator / denominator,
});

interface Counts {
  accounts: number;
  accepted: number;
  activated: number;
  with_runs: number;
  runs: number;
  weeks: {
    week: string;
    eligible: number;
    early: number;
    late: number;
    both: number;
  }[];
  verified: number;
  estimates: number;
  verified_accounts: number;
  estimate_accounts: number;
  cost_accounts: number;
  cost_contributors: number;
  cost: number;
}

export async function readCohorts(
  db: Db,
  now: Date,
  excludedEmails: readonly string[],
) {
  const elapsedDays = (now.getUTCDay() + 6) % 7;
  const through = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - elapsedDays * DAY);
  const weekStarts = Array.from({ length: 12 }, (_, i) => new Date(through.getTime() - (6 + i) * 7 * DAY).toISOString().slice(0, 10));
  const costStart = new Date(through.getTime() - 30 * DAY);
  const { rows: [counts] } = await db.query<Counts>(`
    with bounds as (
      select $1::timestamptz as through, $2::timestamptz as cost_start,
        ($3::date::timestamp at time zone 'UTC') as price_start
    ), eligible_users as (
      select u.id, u.created_at, (u.created_at at time zone 'UTC')::date as signup_day,
        to_char(date_trunc('week', u.created_at at time zone 'UTC'), 'YYYY-MM-DD') as signup_week,
        coalesce(u.ai_consent_version = $4 and u.ai_consent_at >= u.created_at and u.ai_consent_at < b.through, false) as accepted
      from users u cross join bounds b
      where u.created_at < b.through and not u.team
        and lower(btrim(u.email)) <> all($5::text[])
        and not exists (select 1 from entitlement_staff_sources s where s.user_id = u.id)
        and not exists (select 1 from spend_ledger l where l.user_id = u.id and l.tier = 'staff' and l.created_at < b.through)
    ), wish_rows as (
      select w.user_id, w.created_at, w.updated_at, w.note_updated_at,
        w.details #>> '{agent,status}' as price_status, w.details #>> '{agent,checkedAt}' as checked_at
      from wishes w join eligible_users u on u.id = w.user_id cross join bounds b
      where w.created_at >= u.created_at and w.created_at < b.through
    ), first_wishes as (
      select user_id, min(created_at) as first_wish from wish_rows group by user_id
    ), funnel as (
      select count(*)::int as accounts, count(*) filter (where u.accepted)::int as accepted,
        count(f.first_wish) filter (where u.accepted)::int as activated
      from eligible_users u left join first_wishes f on f.user_id = u.id
    ), run_totals as (
      select count(distinct r.user_id)::int as with_runs, count(*)::int as runs
      from agent_runs r join eligible_users u on u.id = r.user_id
      join first_wishes f on f.user_id = r.user_id cross join bounds b
      where u.accepted and r.created_at >= u.created_at and r.created_at < b.through
    ), cohort_accounts as (
      select u.id, u.signup_week, u.signup_day
      from eligible_users u join first_wishes f on f.user_id = u.id
      where u.signup_week = any($6::text[])
        and (f.first_wish at time zone 'UTC')::date < u.signup_day + 7
    ), activity as (
      select a.id, a.signup_week,
        coalesce(bool_or(edits.day - a.signup_day between 7 and 14), false) as early,
        coalesce(bool_or(edits.day - a.signup_day between 22 and 35), false) as late
      from cohort_accounts a
      left join lateral (
        select (e.at at time zone 'UTC')::date as day
        from wish_rows w cross join lateral (values (w.updated_at), (w.note_updated_at)) e(at)
        where w.user_id = a.id and e.at > w.created_at
      ) edits on true
      group by a.id, a.signup_week
    ), week_counts as (
      select signup_week as week, count(*)::int as eligible,
        count(*) filter (where early)::int as early, count(*) filter (where late)::int as late,
        count(*) filter (where early and late)::int as both
      from activity group by signup_week
    ), dated_prices as (
      select user_id, price_status, case
        when checked_at ~ '^\\d{4}-\\d{2}-\\d{2}($|T\\d{2}:\\d{2}:\\d{2}(\\.\\d{1,9})?Z$)'
          and pg_input_is_valid(checked_at, 'timestamp with time zone')
        then (left(checked_at, 10)::date::timestamp at time zone 'UTC')
      end as checked, created_at
      from wish_rows where price_status in ('verified', 'estimate')
    ), price_counts as (
      select count(*) filter (where price_status = 'verified')::int as verified,
        count(*) filter (where price_status = 'estimate')::int as estimates,
        count(distinct user_id) filter (where price_status = 'verified')::int as verified_accounts,
        count(distinct user_id) filter (where price_status = 'estimate')::int as estimate_accounts
      from dated_prices cross join bounds b
      where created_at >= b.price_start and checked >= b.price_start and checked < b.through
    ), free_cost_by_account as (
      select l.user_id, sum(l.cost_usd) as cost
      from spend_ledger l join eligible_users u on u.id = l.user_id cross join bounds b
      where l.tier = 'free' and l.created_at >= greatest(b.cost_start, u.created_at)
        and l.created_at < b.through and l.model not like 'apify:%'
      group by l.user_id
    ), costs as (
      select count(*)::int as cost_accounts, count(*) filter (where cost > 0)::int as cost_contributors,
        coalesce(sum(cost), 0)::float8 as cost from free_cost_by_account
    )
    select f.*, r.*, p.*, c.*,
      coalesce((select json_agg(w) from week_counts w), '[]'::json) as weeks
    from funnel f cross join run_totals r cross join price_counts p cross join costs c
  `, [through.toISOString(), costStart.toISOString(), PRICE_START, AI_CONSENT_VERSION, excludedEmails, weekStarts]);
  if (!counts) throw new Error("Cohort query returned no result");

  const consent = safePartition(counts.accounts, counts.accepted);
  const activation = consent && safePartition(counts.accepted, counts.activated);
  const weeks = new Map(counts.weeks.map(row => [row.week, row]));
  return {
    throughExclusiveUtc: through.toISOString(),
    minimumCell: MIN_CELL,
    accounts: counts.accounts >= MIN_CELL ? { status: "available", count: counts.accounts } : hidden,
    currentAiNotice: {
      version: AI_CONSENT_VERSION,
      acceptance: consent ? share(counts.accepted, counts.accounts) : hidden,
      historicalAcceptance: missing("Only the latest acceptance/version is retained."),
    },
    survivingWishAmongAccepted: activation ? share(counts.activated, counts.accepted) : hidden,
    runsPerActivatedAccount: activation && counts.with_runs >= MIN_CELL
      ? { status: "available", activatedAccounts: counts.activated, recordedRuns: counts.runs, average: counts.runs / counts.activated }
      : hidden,
    returnToSavedWish: missing("Wish opens and a complete history of wish actions are not recorded."),
    recordedEditsBySignupWeek: weekStarts.map(week => {
      const row = weeks.get(week);
      // The two marginals share a denominator. Suppress both if their overlap would involve a small group.
      const safe = row && safePartition(row.eligible, row.early) && safePartition(row.eligible, row.late) &&
        [row.both, row.early - row.both, row.late - row.both, row.eligible - row.early - row.late + row.both]
          .every(cell => cell === 0 || cell >= MIN_CELL);
      return {
        signupWeekStartUtc: week,
        days7to14: safe ? share(row.early, row.eligible) : hidden,
        days22to35: safe ? share(row.late, row.eligible) : hidden,
      };
    }),
    savedAgentPrices: {
      fromInclusiveUtc: PRICE_START,
      verified: counts.verified_accounts >= MIN_CELL && counts.estimate_accounts >= MIN_CELL && through > new Date(PRICE_START)
        ? share(counts.verified, counts.verified + counts.estimates) : hidden,
    },
    aiCostPerActiveFreeAccount: missing("Historical free status and complete activity are unavailable for accounts without tier-tagged AI use."),
    recordedAiCostPerFreeAiAccount: {
      fromInclusiveUtc: costStart.toISOString(),
      currency: "USD",
      recorded: counts.cost_contributors >= MIN_CELL
        ? { status: "available", activeAccounts: counts.cost_accounts, averageUsd: Math.round(counts.cost / counts.cost_accounts * 100) / 100 }
        : hidden,
    },
    coverage: {
      accounts: "Surviving accounts before the cutoff, excluding owner, team, recorded staff, configured reviewer and known configured test accounts.",
      activation: "At least one surviving wish among accounts with a recorded current-notice acceptance before the cutoff.",
      edits: "Lower bound from each surviving wish's latest recorded edit or note edit. Signup day is UTC day 0. Each reported week has mature day-35 coverage; only accounts with a surviving wish saved before day 7 qualify.",
      prices: "Surviving saved wishes with a dated agent price and a recorded verified or estimate label. Labels are stored claims, not independent seller checks.",
      cost: "Only explicit free-tier AI ledger use in the 30 closed days. Includes conservatively booked unconfirmed charges and excludes unattributed use, unclassified tiers and scraper costs.",
    },
  };
}
