import { createHmac } from "node:crypto";
import { Hono, type Context } from "hono";
import { z } from "zod";
import { requireAuth, type AuthVars } from "./auth";
import type { Db } from "./db";
import { GUEST_DAILY_USD } from "./guest";
import { CLAUDE_MODEL_PREFIX, META_ONLY, dailyCapUsd } from "./spend";
import { guestShareUsd } from "./under";
import { readNoMetaPolicy } from "./inference-policy";

/**
 * GET /admin/*: the owner's own read-only view of the service (owner, 2026-11-02: "I need a admin page for viewing usage
 * and issues and token per account and account data"). Model spend and tokens by day and kind, every account with its
 * use and what it holds, and the issues people sent or hit. Only the owner's accounts may read it: to anyone else, signed
 * in or not, every path answers the plain 404 of a path that doesn't exist. Nothing here writes.
 *
 * The owner's addresses are kept here only as HMAC-SHA256 digests keyed with the API's secret code pepper: a plain hash
 * of an address can be checked against a guess by anyone reading this public code (review of #207), a keyed one can't.
 * Rotating CODE_PEPPER means making these again (keep-offline/infra/aws/admin-digests.ts prints them).
 */
export const ADMIN_DIGESTS: ReadonlySet<string> = new Set([
  "1da05d6f5b7622cbfe36f54bbe73da08b0c6f4b1a25349384ef9d558b95a3ceb",
  "b961da807fb968f2f0ea158e50feef09800619b899fb695011f165d199bc7cdc",
]);

/**
 * An address's admin digest, as the email routes store it (trimmed, in lower case), behind an "admin:" prefix so it can
 * never equal another HMAC the same pepper keys, such as an agent key's (mcp.ts).
 */
export const adminDigest = (email: string, pepper: string) => createHmac("sha256", pepper).update(`admin:${email.trim().toLowerCase()}`).digest("hex");

/** How many days the usage view covers at most, and the issues it lists of each kind. */
export const ADMIN_MAX_DAYS = 60;
export const ADMIN_ISSUES = 50;

export interface AdminDeps {
  db: Db;
  jwtSecret: string;
  codePepper: string;
  now: () => Date;
  spendCaps?: { dailyUsd: number; totalUsd: number };
  /** Claude under Meta (under.ts), for its own line beside Meta's totals. */
  claude?: { dailyUsd: number };
  inference?: {policy?:unknown};
  /** The digest (adminDigest) of each address that may read /admin; ADMIN_DIGESTS unless a test passes its own. */
  admins?: ReadonlySet<string>;
  entitlementsEnabled?: boolean;
}

type ReportRow = { id: string; created_at: unknown; email: string; has_screen: boolean; app: unknown; transcript: unknown; replay: string | null };
const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v == null ? null : new Date(String(v)).toISOString());
const num = (v: unknown) => (v == null ? 0 : Number(v));

export function adminRoutes(deps: AdminDeps) {
  const app = new Hono<{ Variables: AuthVars }>();
  const admins = deps.admins ?? ADMIN_DIGESTS;
  const auth = requireAuth(deps);
  const nothing = (c: Context) => c.text("404 Not Found", 404);

  // Signed out, a bad token or any account but the owner's: the same 404 as an unknown path.
  app.use("*", async (c, next) => {
    let signedIn = false;
    await auth(c, async () => {
      signedIn = true;
    });
    if (!signedIn) return nothing(c);
    const email = (await deps.db.query<{ email: string }>("select email from users where id = $1", [c.get("userId")])).rows[0]?.email;
    if (!email || !admins.has(adminDigest(email, deps.codePepper))) return nothing(c);
    await next();
    c.res.headers.set("Cache-Control", "no-store");
    c.res.headers.set("X-Robots-Tag", "noindex");
  });

  if (deps.entitlementsEnabled) app.get("/billing-pending", async c => c.json({
    cancellations: (await deps.db.query("select subscription_id from billing_pending_cancellations order by subscription_id")).rows,
    emails: (await deps.db.query("select kind,outcome,count(*)::int as count from billing_email_events where outcome<>'sent' group by kind,outcome order by kind,outcome")).rows,
  }));

  // A single read snapshot for the pilot's preflight. The pool includes every Claude model,
  // including legacy usage and unconfirmed maximum charges; these are not fresh/reset budgets.
  app.get("/inference-readiness", async (c) => {
    let monthlyUsd:number|undefined;
    try{monthlyUsd=readNoMetaPolicy(deps.inference?.policy,deps.now().getTime()).limits.monthlyUsd;}catch{/* Missing or expired attestation is unknown. */}
    const r = (await deps.db.query<Record<string, unknown>>(
      `with bounds as (
         select statement_timestamp() as at,
           date_trunc('day', statement_timestamp() at time zone 'UTC') at time zone 'UTC' as day_start,
           date_trunc('month', statement_timestamp() at time zone 'UTC') at time zone 'UTC' as month_start,
           (date_trunc('month', statement_timestamp() at time zone 'UTC')+interval '1 month') at time zone 'UTC' as month_end
       ), ledger as (
         select count(*)::int as total_calls, coalesce(sum(cost_usd), 0) as total_usd,
           coalesce(sum(cost_usd) filter (where created_at >= b.month_start and created_at < b.month_end),0) as month_usd,
           coalesce(sum(input_tokens), 0) as total_input_tokens,
           coalesce(sum(output_tokens), 0) as total_output_tokens,
           coalesce(sum(searches), 0) as total_searches,
           count(*) filter (where created_at >= b.day_start)::int as today_calls,
           coalesce(sum(cost_usd) filter (where created_at >= b.day_start), 0) as today_usd,
           count(*) filter (where kind like '%:unconfirmed')::int as unknown_calls,
           coalesce(sum(cost_usd) filter (where kind like '%:unconfirmed'), 0) as unknown_usd,
           count(*) filter (where kind like '%:unconfirmed' and created_at >= b.day_start)::int as unknown_today_calls,
           coalesce(sum(cost_usd) filter (where kind like '%:unconfirmed' and created_at >= b.day_start), 0) as unknown_today_usd,
           count(*) filter (where user_id = $1 and created_at >= b.day_start)::int as owner_today_calls,
           coalesce(sum(cost_usd) filter (where user_id = $1 and created_at >= b.day_start), 0) as owner_today_usd,
           coalesce(sum(input_tokens) filter (where user_id = $1 and created_at >= b.day_start), 0) as owner_today_input_tokens,
           coalesce(sum(output_tokens) filter (where user_id = $1 and created_at >= b.day_start), 0) as owner_today_output_tokens,
           coalesce(sum(searches) filter (where user_id = $1 and created_at >= b.day_start), 0) as owner_today_searches,
           count(*) filter (where user_id = $1 and kind like '%:unconfirmed' and created_at >= b.day_start)::int as owner_unknown_today_calls,
           coalesce(sum(cost_usd) filter (where user_id = $1 and kind like '%:unconfirmed' and created_at >= b.day_start), 0) as owner_unknown_today_usd
         from spend_ledger cross join bounds b where model like 'claude-%'
       ), audit as (
         select count(*) filter (where reservation_id is null)::int as unlinked_total_calls,
           count(*) filter (where model <> 'claude-haiku-5-5')::int as non_pilot_total_calls,
           count(*) filter (where user_id = $1 and created_at >= b.day_start and reservation_id is null)::int as owner_unlinked_today_calls,
           count(*) filter (where user_id = $1 and created_at >= b.day_start and model <> 'claude-haiku-5-5')::int as owner_non_pilot_today_calls
         from spend_ledger cross join bounds b
       ), holds as (
         select count(*) filter (where state = 'held' and expires_at > b.at)::int as held_count,
           coalesce(sum(usd) filter (where state = 'held' and expires_at > b.at), 0) as held_usd,
           count(*) filter (where state = 'held' and expires_at > b.at and user_id = $1::text)::int as owner_held_count,
           coalesce(sum(mine_usd) filter (where state = 'held' and expires_at > b.at and user_id = $1::text), 0) as owner_held_usd,
           count(*) filter (where state = 'expired' or (state = 'held' and expires_at <= b.at))::int as expired_count,
           coalesce(sum(usd) filter (where state = 'expired' or (state = 'held' and expires_at <= b.at)), 0) as expired_usd,
           count(*) filter (where (state = 'expired' or (state = 'held' and expires_at <= b.at)) and user_id = $1::text)::int as owner_expired_count,
           coalesce(sum(mine_usd) filter (where (state = 'expired' or (state = 'held' and expires_at <= b.at)) and user_id = $1::text), 0) as owner_expired_usd
         from spend_reservations cross join bounds b where pool = 'claude'
       )
       select b.at, b.day_start, b.month_start, p.usd as pool_usd, l.*, a.*, h.*,
         (select count(*)::int from wishes where user_id = $1 and note is not null and note <> '') as saved_notes
       from bounds b cross join ledger l cross join audit a cross join holds h left join spend_pool_totals p on p.pool = 'claude'`,
      [c.get("userId")],
    )).rows[0]!;
    return c.json({
      asOf: iso(r.at),
      utcDayStart: iso(r.day_start),
      currency: "USD",
      // Audit ALL models, so a newly routed Meta/tool row cannot disappear behind the Claude filter.
      ledgerAudit: {
        reservationUnlinkedTotalCalls: num(r.unlinked_total_calls), nonPilotModelTotalCalls: num(r.non_pilot_total_calls),
        ownerReservationUnlinkedTodayCalls: num(r.owner_unlinked_today_calls), ownerNonPilotModelTodayCalls: num(r.owner_non_pilot_today_calls),
      },
      claude: {
        month:{monthStart:iso(r.month_start),spendUsd:num(r.month_usd),ceilingUsd:monthlyUsd??null,percent:monthlyUsd===undefined?null:num(r.month_usd)/monthlyUsd*100},
        // Missing accounting state is unknown, never a fabricated zero baseline.
        poolTotalUsd: r.pool_usd == null ? null : num(r.pool_usd),
        ledgerTotalUsd: num(r.total_usd), ledgerTotalCalls: num(r.total_calls),
        ledgerTotalInputTokens: num(r.total_input_tokens), ledgerTotalOutputTokens: num(r.total_output_tokens), ledgerTotalSearches: num(r.total_searches),
        ledgerTodayUsd: num(r.today_usd), ledgerTodayCalls: num(r.today_calls),
        unconfirmedTotalUsd: num(r.unknown_usd), unconfirmedTotalCalls: num(r.unknown_calls),
        unconfirmedTodayUsd: num(r.unknown_today_usd), unconfirmedTodayCalls: num(r.unknown_today_calls),
        activeHolds: { count: num(r.held_count), usd: num(r.held_usd) },
        expiredHolds: { count: num(r.expired_count), usd: num(r.expired_usd) },
      },
      owner: {
        ledgerTodayUsd: num(r.owner_today_usd), ledgerTodayCalls: num(r.owner_today_calls),
        ledgerTodayInputTokens: num(r.owner_today_input_tokens), ledgerTodayOutputTokens: num(r.owner_today_output_tokens), ledgerTodaySearches: num(r.owner_today_searches),
        unconfirmedTodayUsd: num(r.owner_unknown_today_usd), unconfirmedTodayCalls: num(r.owner_unknown_today_calls),
        activeHolds: { count: num(r.owner_held_count), usd: num(r.owner_held_usd) },
        expiredHolds: { count: num(r.owner_expired_count), usd: num(r.owner_expired_usd) },
        // Same saved-note predicate as readNotes; no note/name/id/content leaves this route.
        savedNoteCount: num(r.saved_notes),
      },
    });
  });

  // Cohort dates refer to admission. Settlements can land later, so don't filter them by cohort end.
  app.get("/research-economics", async (c) => {
    const bounds = z.object({ from: z.string().date(), to: z.string().date() }).safeParse({
      from: c.req.query("from"), to: c.req.query("to"),
    });
    if (!bounds.success) return c.json({ error: "Use from and to UTC dates (YYYY-MM-DD)." }, 400);
    const { from, to } = bounds.data;
    const span = Date.parse(to) - Date.parse(from);
    if (span <= 0 || span > ADMIN_MAX_DAYS * 86_400_000 || to > deps.now().toISOString().slice(0, 10)) {
      return c.json({ error: `Use a closed UTC interval of 1 to ${ADMIN_MAX_DAYS} days.` }, 400);
    }

    const { rows } = await deps.db.query(
      `with cohort as (
         select id, user_id, admission_tier, status,
           coalesce(result @> '{"options":[{"status":"verified"}]}'::jsonb, false)
             and not coalesce(result @> '{"provisional":true}'::jsonb, false) as checked
         from agent_runs where created_at >= $1 and created_at < $2
       ), per_run as (
         select c.admission_tier, c.status, c.checked, s.confirmed, s.unconfirmed, s.unresolved
         from cohort c cross join lateral (
           select coalesce(sum(l.cost_usd) filter (where l.kind = 'research'), 0) as confirmed,
             coalesce(sum(l.cost_usd) filter (where l.kind = 'research:unconfirmed'), 0) as unconfirmed,
             count(*) filter (where l.reservation_id is null) as unresolved
           from spend_reservations r left join spend_ledger l on l.reservation_id = r.id
             and l.kind in ('research', 'research:unconfirmed')
           where r.pool = 'claude' and r.scope like 'research:%' and r.user_id = c.user_id::text
             and r.scope in ('research:' || c.id || ':hunt', 'research:' || c.id || ':photo')
         ) s
       ), tiers as (
         select admission_tier, count(*)::int as admitted,
           count(*) filter (where status = 'done')::int as completed,
           count(*) filter (where status = 'done' and checked)::int as checked,
           count(*) filter (where status = 'running')::int as running,
           count(*) filter (where status = 'error')::int as failed,
           sum(confirmed) as confirmed, sum(unconfirmed) as unconfirmed, sum(unresolved)::int as unresolved
         from per_run group by admission_tier
       )
       select coalesce(admission_tier, 'unknown') as "admissionTier", admitted, completed, running, failed,
         checked as "checkedCompletions",
         case when admission_tier is not null then confirmed::float8 end as "confirmedUsd",
         case when admission_tier is not null then unconfirmed::float8 end as "unconfirmedUsd",
         case when admission_tier is not null then unresolved end as "reservationsWithoutSettlement",
         case when admission_tier is not null and running = 0 and unresolved = 0
           then ((confirmed + unconfirmed) / nullif(completed, 0))::float8 end as "recordedUsdPerCompletion",
         case when admission_tier is not null and running = 0 and unresolved = 0
           then ((confirmed + unconfirmed) / nullif(checked, 0))::float8 end as "recordedUsdPerCheckedCompletion"
       from tiers order by 1`,
      [`${from}T00:00:00.000Z`, `${to}T00:00:00.000Z`],
    );
    return c.json({ from, to, currency: "USD", tiers: rows });
  });

  // Model use by day and kind (spend_ledger), with today's and all-time totals against the caps.
  app.get("/usage", async (c) => {
    const days = Math.min(ADMIN_MAX_DAYS, Math.max(1, Math.floor(Number(c.req.query("days") ?? 14)) || 14));
    const now = deps.now();
    const from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - (days - 1) * 86_400_000);
    const rows = (
      await deps.db.query<Record<string, unknown>>(
        `select to_char(created_at at time zone 'UTC', 'YYYY-MM-DD') as day, kind, count(*)::int as calls,
           coalesce(sum(input_tokens), 0)::float8 as input_tokens, coalesce(sum(output_tokens), 0)::float8 as output_tokens,
           coalesce(sum(searches), 0)::int as searches, coalesce(sum(cost_usd), 0)::float8 as usd
         from spend_ledger where created_at >= $1 group by 1, 2 order by 1 desc, 7 desc`,
        [from.toISOString()],
      )
    ).rows;
    // The totals stand beside the caps, so they count what each cap counts: Meta's rows for Meta's (spend.ts
    // META_ONLY), and Claude's on a line of their own.
    const totalsOf = async (rowsOf: string) =>
      (
        await deps.db.query<Record<string, unknown>>(
          `select coalesce(sum(cost_usd) filter (where created_at >= $1), 0)::float8 as today_usd,
             coalesce(sum(cost_usd) filter (where created_at >= $1 and user_id is null), 0)::float8 as guests_today_usd,
             coalesce(sum(cost_usd), 0)::float8 as total_usd, count(*)::int as total_calls
           from spend_ledger where ${rowsOf}`,
          [new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())).toISOString()],
        )
      ).rows[0]!;
    const shown = (t: Record<string, unknown>) => ({ todayUsd: num(t.today_usd), guestsTodayUsd: num(t.guests_today_usd), totalUsd: num(t.total_usd), totalCalls: num(t.total_calls) });
    const metaDaily = deps.spendCaps?.dailyUsd ?? 10;
    return c.json({
      from: from.toISOString().slice(0, 10),
      days: rows.map((r) => ({ day: r.day, kind: r.kind, calls: num(r.calls), inputTokens: num(r.input_tokens), outputTokens: num(r.output_tokens), searches: num(r.searches), usd: num(r.usd) })),
      totals: shown(await totalsOf(META_ONLY)),
      caps: { dailyUsd: deps.spendCaps ? dailyCapUsd(deps.spendCaps, now) : null, totalUsd: deps.spendCaps?.totalUsd ?? null, guestDailyUsd: GUEST_DAILY_USD },
      claude: {
        ...shown(await totalsOf(`model like '${CLAUDE_MODEL_PREFIX}%'`)),
        dailyUsd: deps.claude?.dailyUsd ?? null,
        guestDailyUsd: deps.claude ? guestShareUsd(deps.claude.dailyUsd, GUEST_DAILY_USD, metaDaily) : null,
      },
    });
  });

  // Every account: who it is, how it signs in, what it holds, and its model use; signed-out visitors as one line.
  app.get("/accounts", async (c) => {
    const week = new Date(deps.now().getTime() - 7 * 86_400_000).toISOString();
    const accounts = (
      await deps.db.query<Record<string, unknown>>(
        `select u.id, u.email, u.created_at,
           coalesce((select string_agg(distinct provider, ',') from user_identities i where i.user_id = u.id), '') as providers,
           (select count(*)::int from wishes w where w.user_id = u.id) as wishes,
           (select count(*)::int from agent_runs r where r.user_id = u.id) as runs,
           (select count(*)::int from dream_memories m where m.user_id = u.id) as memories,
           (select count(*)::int from help_reports h where h.user_id = u.id) as reports,
           (select max(s.created_at) from sessions s where s.user_id = u.id) as last_sign_in,
           coalesce(l.calls, 0)::int as calls, coalesce(l.input_tokens, 0)::float8 as input_tokens,
           coalesce(l.output_tokens, 0)::float8 as output_tokens, coalesce(l.usd, 0)::float8 as usd,
           coalesce(l.usd_week, 0)::float8 as usd_week, l.last_used
         from users u left join (
           select user_id, count(*) as calls, sum(input_tokens) as input_tokens, sum(output_tokens) as output_tokens,
             sum(cost_usd) as usd, sum(cost_usd) filter (where created_at >= $1) as usd_week, max(created_at) as last_used
           from spend_ledger where user_id is not null group by user_id
         ) l on l.user_id = u.id
         order by coalesce(l.last_used, u.created_at) desc`,
        [week],
      )
    ).rows;
    const guests = (
      await deps.db.query<Record<string, unknown>>(
        `select count(*)::int as calls, coalesce(sum(input_tokens), 0)::float8 as input_tokens, coalesce(sum(output_tokens), 0)::float8 as output_tokens,
           coalesce(sum(cost_usd), 0)::float8 as usd, coalesce(sum(cost_usd) filter (where created_at >= $1), 0)::float8 as usd_week, max(created_at) as last_used
         from spend_ledger where user_id is null`,
        [week],
      )
    ).rows[0]!;
    return c.json({
      accounts: accounts.map((a) => ({
        id: a.id,
        email: a.email,
        createdAt: iso(a.created_at),
        providers: String(a.providers || "").split(",").filter(Boolean),
        wishes: num(a.wishes),
        runs: num(a.runs),
        memories: num(a.memories),
        reports: num(a.reports),
        lastSignIn: iso(a.last_sign_in),
        lastUsed: iso(a.last_used),
        calls: num(a.calls),
        inputTokens: num(a.input_tokens),
        outputTokens: num(a.output_tokens),
        usd: num(a.usd),
        usdWeek: num(a.usd_week),
      })),
      guests: { calls: num(guests.calls), inputTokens: num(guests.input_tokens), outputTokens: num(guests.output_tokens), usd: num(guests.usd), usdWeek: num(guests.usd_week), lastUsed: iso(guests.last_used) },
    });
  });

  // What people reported with the help button, and the hunts that ended in an error.
  app.get("/issues", async (c) => {
    const reports = (
      await deps.db.query<ReportRow>(
        `select h.id, h.created_at, u.email, h.has_screen, h.report->'app' as app, h.report->'chat'->'transcript' as transcript, h.report->>'replay' as replay
         from help_reports h join users u on u.id = h.user_id order by h.created_at desc limit $1`,
        [ADMIN_ISSUES],
      )
    ).rows;
    const failed = (
      await deps.db.query<Record<string, unknown>>(
        `select r.id, r.created_at, u.email, r.draft->>'title' as title, r.error from agent_runs r join users u on u.id = r.user_id
         where r.status = 'error' order by r.created_at desc limit $1`,
        [ADMIN_ISSUES],
      )
    ).rows;
    return c.json({
      reports: reports.map(issueOf),
      failedRuns: failed.map((f) => ({ id: f.id, at: iso(f.created_at), email: f.email, title: f.title ?? null, error: f.error ? String(f.error).slice(0, 300) : null })),
    });
  });

  return app;
}

const text = (v: unknown) => (typeof v === "string" ? v : null);
const object = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const parsed = (v: unknown): unknown => {
  if (typeof v !== "string") return v;
  try {
    return JSON.parse(v);
  } catch {
    return null;
  }
};

/**
 * One help report as the admin view lists it. Read defensively: a row in any other shape shows what it has rather than
 * failing the whole list. "Last said" is the person's own last words, never the app's notes ("[picked l_3]").
 */
export function issueOf(r: ReportRow) {
  const app = object(parsed(r.app));
  const transcript = parsed(r.transcript);
  const said = (Array.isArray(transcript) ? transcript : [])
    .map(object)
    .filter((e) => e.role === "user" && typeof e.text === "string" && e.text.trim() && !e.text.trimStart().startsWith("["))
    .at(-1)?.text;
  const logs = Array.isArray(app.logs) ? app.logs.filter((l) => l && typeof l === "object").slice(-5).map(object) : [];
  return {
    id: r.id,
    code: String(r.id).slice(0, 6).toUpperCase(),
    at: iso(r.created_at),
    email: r.email,
    route: text(app.route),
    platform: text(app.platform),
    os: text(app.os),
    version: text(app.version),
    build: text(app.build),
    lastSaid: typeof said === "string" ? said.slice(0, 300) : null,
    logs: logs.map((l) => ({ at: text(l.at), level: text(l.level), text: String(l.text ?? "").slice(0, 300) })),
    replay: text(r.replay),
    screen: !!r.has_screen,
  };
}
