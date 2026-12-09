import { admittedInferencePolicy, inferenceFor, inferenceReady, inferenceAvailable, INFERENCE_UNAVAILABLE, VOICE_UNAVAILABLE, type InferenceSetup } from "../inference";
import { reservedFetch } from "../spend";
import { createHash, randomUUID } from "node:crypto";
import type { Alive } from "../alive";
import { MetaApiError, TRANSCRIBE_MODEL } from "@dandelist/meta";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { requireAuth, type AuthDeps, type AuthVars } from "../auth";
import type { MediaStore } from "../media-store";
import { HOLD_USD, SpendLimitError, TOOL_MODEL_PREFIX, assertBudget, assertUserBudget, callsToday, recordSpend, recordToolSpend, spentToday, userCapUsd, isJudge, withHold, type SpendCaps } from "../spend";
import { answerSchema, clarify, draftSchema, interpret, unpriced, type Draft, type Meta, type Step } from "./agent";
import { HUNT_STOP_MS, huntWish, type HuntResult } from "./find";
import { SAM_MODEL } from "./cutout";
import type { MediaOptions } from "./hunt";
import { SHOPPING_ACTOR, SHOPPING_MAX_RESULTS, SHOPPING_PRICE_PER_RESULT_USD, shoppingSearch } from "./shopping";
import { PHOTO_CHECK, findPhoto, photoTally, photoUrlsFromPages } from "./photos";
import type { HostedHunt } from "../hosted-hunt";
import { directSellerUrl } from "../seller-candidates";
import { readStoredShoppingPhoto, storeShoppingThumbnail } from "../shopping-thumbnails";
import { retakeImages } from "../structured-shopping";
import { publicFetch, type Fetcher } from "./tools";
import { pgArchive, type Archive } from "../archive/archive";
import { MAX_CLIP_BYTES, TRANSCRIBES_PER_USER_PER_DAY, WISH_KEYWORDS, cleanTranscript, clipProblem, readWav } from "./transcribe";
import { personaSchema, voiceLine } from "./persona";
import { moneyPhoto, photoMedia, pricelessPhoto } from "./worth";
import { stoppable } from "../sse";
import { notesFor, withNotes } from "../notes";
import { admitMembership, membershipFingerprint, membershipService, requireResearchLeft, validateCachedMembership } from "../membership";
import { MembershipError } from "../membership-errors";
import { bindMembershipAdmission, retainMembershipWork } from "../membership-lifecycle";

export const RUNS_PER_USER_PER_DAY = 40;
/** Every judge shares one account, so it gets more runs; its share of the daily spend cap still bounds it. */
export const RUNS_PER_JUDGE_PER_DAY = 120;
export const INTERPRETS_PER_USER_PER_DAY = 60;
/** New photos one person may ask for a day; each is a planned search, a web search and checked candidates. */
export const RETAKES_PER_USER_PER_DAY = 30;
/** A retake answers within this, well inside App Runner's 120 s. */
const RETAKE_MS = 35_000;
// The search provider may take 90 seconds. Keep a window for image checks before App Runner's 120-second deadline.
const RETAKE_WITH_SHOPPING_MS = 108_000;
const RETAKE_SHOPPING_MS = 94_000;
/** About 15 researched wishes; the per-day run cap usually bites first. */
export const USER_DAILY_USD = 2;
const CACHE_MS = 24 * 60 * 60 * 1000;

export interface AgentDeps extends AuthDeps {
  entitlementsEnabled?: boolean;
  /** App-owned model history, off by default. */
  modelHistory?: boolean;
  inference?: InferenceSetup;
  hostedHunt?: HostedHunt;
  spendCaps?: SpendCaps;
  /** Used for pages, images, exchange rates, Commons and Sketchfab; tests replace it. */
  webFetch?: Fetcher;
  /** Google Shopping through Apify. Missing turns the shopping tool off. `dailyUsd` is a hard cap on the free credit. */
  apify?: { token: string; dailyUsd: number; actor?: string; fetch?: Fetcher };
  /** Pictures Meta's models make. Each is off unless switched on, and each has a daily count cap. */
  media?: { store?: MediaStore; cutouts?: boolean; generate?: boolean; upscale?: boolean; cutoutsPerDay: number; imagesPerDay: number };
  /** The shared photo archive (defaults to the database's). Tests pass their own or none. */
  archive?: Archive | null;
  /** Keeps the instance awake while work outlives its request (alive.ts). */
  alive?: Alive;
  /** Updates what the Dandy remembers after each message (memory.ts): on in the server, off in tests that don't ask. */
  remember?: boolean;
}

const IMAGE_MODEL = "muse-image-1.0";

const interpretBody = z.object({ text: z.string().trim().min(2).max(1000) });
/**
 * A run hunts one wish. Send the person's words (`text`) to start at once, or a `draft` read before; to hunt again with
 * changed answers, send the run's draft and `answers` by question id (or the question's words), free text included.
 */
const runBody = z
  .object({
    draft: draftSchema.optional(),
    text: z.string().trim().min(2).max(1000).optional(),
    answers: z.array(answerSchema).max(6).default([]),
    persona: personaSchema,
    /** "Price it" on a money or priceless card: hunt it as an ordinary priced wish, whatever it reads as. */
    price: z.boolean().optional(),
  })
  .refine((b) => !!b.draft || !!b.text, { message: "Describe the wish." });

/** A retake: the wish the photo is for, and the photos already shown, which are never offered again. */
const photoBody = z.object({
  title: z.string().trim().min(1).max(200),
  kind: z.enum(["buy", "own", "do", "visit"]),
  summary: z.string().trim().max(400).optional(),
  place: z.string().trim().max(120).optional(),
  exclude: z.array(z.string().max(2000)).max(20).default([]),
  /** The page the wish was priced on: its own product photo is usually the very thing. */
  page: z.string().url().max(2000).optional(),
});
/** A retake's model calls at most: two looks at the photo turned down, the plan, a web search, and two looks at each of up to 12 candidates. */
const CALLS_PER_RETAKE = 28;

/** A run started from words alone holds this until the draft is read, a few seconds in. */
const pendingDraft = (text: string): Draft => ({ title: text.slice(0, 120), kind: "buy", summary: text.slice(0, 400), specifics: [], region: "US", currency: "USD", unknowns: [] });

/**
 * What a run's result holds: the options, and while it runs the fast card marked provisional. Money or a priceless
 * wish has no options and carries its `worth` card instead; a money one may add its checked `photo` a little later.
 */
const resultOf = (r: HuntResult) => ({ options: r.options, explanation: r.explanation, note: r.note, horizonYears: r.horizonYears, questions: r.questions, provisional: r.provisional, ...(r.worth ? { worth: r.worth } : {}) });
/** How long a money run looks for its photo before it ends without one. */
const MONEY_PHOTO_MS = 20_000;
const PRICELESS_PHOTO_MS = 40_000;
// A hunt and optional photo get at most 100 s of provider work, plus time for the final DB write.
const RUN_STALE_MS = HUNT_STOP_MS + PRICELESS_PHOTO_MS + 20_000;
const RUN_TIMEOUT = "That took too long. Try again.";

type RunRow = {
  id: string;
  status: string;
  draft: unknown;
  answers: unknown;
  steps: unknown;
  result: unknown;
  error: string | null;
  cost_usd: string | number;
  created_at: string | Date;
};
const parse = (v: unknown) => (typeof v === "string" ? JSON.parse(v) : v);
const toRun = (r: RunRow) => ({
  id: r.id,
  status: r.status,
  draft: parse(r.draft),
  answers: parse(r.answers),
  steps: parse(r.steps),
  result: parse(r.result),
  error: r.error,
  costUsd: Number(r.cost_usd),
  createdAt: new Date(r.created_at).toISOString(),
});
const RUN_COLUMNS = "id, status, draft, answers, steps, result, error, cost_usd, created_at";

function friendly(e: unknown): string {
  if (e instanceof SpendLimitError) return e.message;
  if (e instanceof MetaApiError) return e.status === 429 ? "The AI is busy right now. Try again in a minute." : "The AI couldn't answer just now. Try again.";
  return "Something went wrong while researching. Try again.";
}

export function agentRoutes(deps: AgentDeps) {
  const app = new Hono<{ Variables: AuthVars }>();
  const { db } = deps;
  const caps = deps.spendCaps ?? { dailyUsd: 10, totalUsd: 120 };
  const archive = deps.archive === undefined ? pgArchive(db) : deps.archive ?? undefined;
  app.use("*", requireAuth(deps));

  /**
   * The most one call can cost, held while it runs. A look at one photo is small and fixed (an image, a short line-up,
   * low effort: about half a cent), so it holds a fifth of a full call's worst case and a hunt's looks fit beside it.
   */
  const holdFor = (body: Record<string, unknown>) => ((body.text as { format?: { name?: string } } | undefined)?.format?.name === PHOTO_CHECK ? HOLD_USD / 5 : HOLD_USD);

  /** One funded Haiku route, shared by research, interpretation and photo checks. */
  const metaFor = (userId: string, kind: string, onCost?: (usd: number) => Promise<void>, stop?: AbortSignal): Meta =>
    inferenceFor(deps, userId, kind, { personUsd: USER_DAILY_USD, signal: stop, onCost });

  /** One shopping search, refused before it starts when it could push today's Apify spend past the cap. */
  const shoppingFor = (userId: string, region: string, currency: string, onCost: (usd: number) => Promise<void>) => {
    const apify = deps.apify;
    if (!apify) return undefined;
    const actor = apify.actor ?? SHOPPING_ACTOR;
    return async (query: string) => {
      const worst = SHOPPING_MAX_RESULTS * SHOPPING_PRICE_PER_RESULT_USD;
      if ((await spentToday(db, TOOL_MODEL_PREFIX, deps.now())) + worst > apify.dailyUsd) throw new Error("Today's shopping searches are used up; search the web instead.");
      const r = await shoppingSearch(query, region, currency, { token: apify.token, actor, fetcher: apify.fetch });
      await recordToolSpend(db, userId, "shopping", `${TOOL_MODEL_PREFIX}${actor}`, r.costUsd, deps.now());
      await onCost(r.costUsd);
      return r.offers;
    };
  };

  const mediaOptions = (): MediaOptions | undefined => {
    const m = deps.media;
    if (!m) return undefined;
    return {
      store: m.store,
      cutouts: false,
      generate: false,
      upscale: false,
      allow: async () => false,
    };
  };

  app.use("*", async (c, next) => {
    // Saved research remains readable while inference is off; voice has its own unconditional refusal below.
    if (c.req.method === "POST" && !c.req.path.endsWith("/transcribe") && !inferenceAvailable(deps)) return c.json({ error: INFERENCE_UNAVAILABLE }, 503);
    await next();
  });

  app.post("/interpret", async (c) => {
    const body = interpretBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "Describe the wish in a few words." }, 400);
    await requireResearchLeft(deps,c.get("userId"));
    const read = await db.query<{ n: string | number }>("select count(*) as n from spend_ledger where user_id = $1 and kind = 'interpret' and created_at > $2", [
      c.get("userId"),
      new Date(deps.now().getTime() - CACHE_MS).toISOString(),
    ]);
    // Each wish read is two model calls: interpret, then clarify.
    if (Number(read.rows[0]?.n ?? 0) >= INTERPRETS_PER_USER_PER_DAY * 2) return c.json({ error: `You can add up to ${INTERPRETS_PER_USER_PER_DAY} wishes this way a day.` }, 429);
    try {
      // The person's own notes on their wishes join the reading and the questions (notes.ts).
      const meta = withNotes(metaFor(c.get("userId"), "interpret"), await notesFor(db, c.get("userId")));
      const draft = await interpret(meta, body.data.text);
      // Money or something priceless has no price to narrow down, so there is nothing to ask.
      const questions = unpriced(draft) ? [] : await clarify(meta, draft);
      return c.json({ draft, questions });
    } catch (e) {
      if(e instanceof MembershipError)return e.getResponse();
      return c.json({ error: friendly(e) }, e instanceof SpendLimitError ? 429 : 502);
    }
  });

  // A retake (owner, 2026-10-29: "a retake for image gen that has ai find a better picture"): the photo search, deep,
  // for one wish, never offering a photo already shown. Same caps as every Meta call, plus a per-person daily count.
  app.post("/photo", async (c) => {
    const body = photoBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "Say which wish needs a photo." }, 400);
    const userId = c.get("userId");
    const used = await db.query<{ n: string | number }>("select count(*) as n from spend_ledger where user_id = $1 and kind = 'photo' and created_at > $2", [userId, new Date(deps.now().getTime() - CACHE_MS).toISOString()]);
    if (Number(used.rows[0]?.n ?? 0) >= RETAKES_PER_USER_PER_DAY * CALLS_PER_RETAKE) return c.json({ error: `That's today's ${RETAKES_PER_USER_PER_DAY} new photos.` }, 429);
    try {
      await admitMembership(deps,c,"retake",body.data);
      await inferenceReady(deps, userId, USER_DAILY_USD);
      // A retake means the person turned the last photo down (owner, 2026-10-29: "human clicked retake so that means I
      // stupidly picked this photo for 1 of 1000 reasons like not the right watch"): every new photo is held up against
      // the one turned down, and the hunt looks wider.
      const { exclude, page, ...subject } = body.data;
      const hosted = deps.hostedHunt;
      const shopping = subject.kind === "buy" || subject.kind === "own" ? hosted?.shopping : undefined;
      const timeLimit = shopping ? RETAKE_WITH_SHOPPING_MS : RETAKE_MS;
      // Stop pending provider work when Retake answers or runs out of time.
      const stop = new AbortController();
      const timer = setTimeout(() => stop.abort(), timeLimit);
      try {
        const started = Date.now();
        const by = started + timeLimit;
        const tally = photoTally();
        const upstream = deps.webFetch ?? publicFetch;
        const apiUrl = deps.oauth?.apiUrl;
        const thumbnailOrigin = apiUrl && URL.canParse(apiUrl) ? new URL(apiUrl).origin : undefined;
        const fetcher: Fetcher = !shopping || !thumbnailOrigin ? upstream : async (input, init) => {
          const raw = input instanceof Request ? input.url : String(input);
          const target = URL.canParse(raw) ? new URL(raw) : undefined;
          const token = target?.origin === thumbnailOrigin && /^\/santa\/photo\/([A-Za-z0-9_.-]+)$/.exec(target.pathname)?.[1];
          if (!token) return upstream(input, init);
          init?.signal?.throwIfAborted();
          const image = await readStoredShoppingPhoto(token, db, deps.jwtSecret, deps.now());
          return image ? new Response(new Uint8Array(image.bytes), { headers: { "Content-Type": image.type } })
            : new Response(null, { status: 404 });
        };
        const shoppingPhotos = shopping?.find(subject.title, AbortSignal.any([stop.signal, AbortSignal.timeout(RETAKE_SHOPPING_MS)]),
          userId, { requireAdmission: !!deps.entitlementsEnabled }).then(async rows => {
          if (stop.signal.aborted) return [];
          // Each listing's full-size image first, its inline thumbnail kept behind it in case that can't be read.
          const images = await Promise.all(rows.slice(0, 4).flatMap(retakeImages).map(async image => {
            if (image.startsWith("https://")) return image;
            if (!thumbnailOrigin || !image.startsWith("data:")) return;
            const path = await storeShoppingThumbnail(image, db, deps.jwtSecret, deps.now());
            if (path) return new URL(path, thumbnailOrigin).href;
          }));
          const merchantPages = rows.flatMap(row => directSellerUrl(row.url) ?? []);
          return [...new Set([...images.flatMap(image => image ? [image] : []),
            ...await photoUrlsFromPages(merchantPages, subject, fetcher, by - 5_000)])];
        }).catch(() => []);
        const found = await findPhoto(metaFor(userId, "photo", undefined, stop.signal), subject, {
          fetcher, exclude, deep: true, pages: page ? [page] : [], by, trace: tally.trace, shoppingPhotos,
          webPhotos: hosted && (async (query) => {
            const remaining = Math.min(22_000, by - Date.now() - 6_000);
            if (remaining <= 0) return [];
            const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(remaining)]);
            const product = subject.kind === "buy" || subject.kind === "own";
            const exactQuery = product ? subject.title : query;
            const candidates = await hosted.find(exactQuery, "photo", signal, userId, deps.entitlementsEnabled);
            const files = candidates.flatMap(row => {
              const image = row.searchProduct?.image ?? (/\.(?:avif|jpe?g|png|webp)(?:[?#]|$)/i.test(row.url) ? row.url : undefined);
              return image?.startsWith("https://") ? [image] : [];
            });
            return [...new Set([...files, ...await photoUrlsFromPages(candidates.map(row => row.url), subject, fetcher, by - 3_000)])];
          }),
        });
        // As a hunt's: counts and hosts only.
        console.info("retake photo", JSON.stringify({ kind: subject.kind, found: !!found, ...(found ? { source: found.image.source, how: found.how } : {}), ms: Date.now() - started, ...tally.seen }));
        if (!found) return c.json({ error: "No better photo turned up this time. Try again in a moment." }, 404);
        return c.json({ photo: { imageUrl: found.image.url, media: { kind: found.kind, images: [found.image] }, how: found.how } });
      } finally {
        clearTimeout(timer);
        stop.abort();
      }
    } catch (e) {
      if(e instanceof MembershipError)return e.getResponse();
      return c.json({ error: friendly(e) }, e instanceof SpendLimitError ? 429 : 502);
    }
  });

  // Say your wish: a short WAV in, the words out. Same caps as every Meta call, plus a per-person daily count.
  // The size cap is enforced while the body streams in, so an oversized upload never sits in memory.
  app.post("/transcribe", bodyLimit({ maxSize: MAX_CLIP_BYTES, onError: (c) => c.json({ error: "Keep it under a minute." }, 413) }), (c) => c.json({ error: VOICE_UNAVAILABLE }, 503));

  /**
   * POST /agent/runs {text} or {draft, answers?}, then poll GET /agent/runs/:id (the chat and the add-a-wish screen).
   * While `status` is "running": `steps[]` grows, each with a short `line` for one working row; `draft` is the read
   * wish (with `questions`, each with the answer it `picked`) a few seconds in; `result` appears with the fast card as
   * `options[0]` and `provisional: true`, usually in 10 to 15 s. At "done" (by 60 s) `result` is final: the best option
   * first, `questions` with what each hunt used. To change an answer, post the run's `draft` with
   * `answers: [{question: <question id>, answer: <a choice or their own words>}]`.
   */
  app.post("/runs", async (c) => {
    const body = runBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "Check the wish and try again." }, 400);
    const userId = c.get("userId");
    const now = deps.now();
    const { draft, text, answers, price } = body.data;
    // "Price it" and a draft read as money or priceless are other hunts than the same words or draft read as priced, so
    // neither is ever served the other's run from the cache.
    const worth = price ? ["price"] : draft && unpriced(draft) ? [draft.worth] : [];
    const fingerprint = draft
      ? [draft.title.toLowerCase(), draft.kind, draft.region, draft.currency, [...draft.specifics].sort((a, b) => a.name.localeCompare(b.name)), answers, ...worth]
      : ["text", text!.toLowerCase().replace(/\s+/g, " ").trim(), answers, ...worth];
    const hash = (fields: unknown[]) => createHash("sha256").update(JSON.stringify(fields)).digest("hex");
    const oldKey = hash(fingerprint);
    const mayPriceProduct = !draft || (draft.kind === "buy" && (price || !unpriced(draft)));
    const key = mayPriceProduct ? hash([...fingerprint, "current-product-offer-v2"]) : oldKey;

    const fingerprintForMembership = membershipFingerprint("hunt", body.data);
    // Active work has a narrower identity than a finished price cache: the model sees the whole request.
    const reuseArgs = [userId, key, draft ? null : oldKey, price === true, new Date(now.getTime() - CACHE_MS).toISOString(),
      fingerprintForMembership, new Date(now.getTime() - RUN_STALE_MS).toISOString()];
    const findReuse = async () => (await db.query<RunRow>(`select ${RUN_COLUMNS} from agent_reusable_run($1,$2,$3,$4,$5,$6,$7)`, reuseArgs)).rows[0];
    const reuse = async (row: RunRow) => {
      const running = row.status === "running";
      await validateCachedMembership(deps, c, "hunt", body.data, running);
      return running ? c.json({ run: toRun(row) }, 202) : c.json({ run: { ...toRun(row), cached: true } });
    };
    const existing = await findReuse();
    if (existing) return reuse(existing);

    const explicitKey = deps.entitlementsEnabled ? c.req.header("Idempotency-Key") : undefined;
    if (explicitKey !== undefined && !/^[a-zA-Z0-9_-]{8,100}$/.test(explicitKey)) return new MembershipError("invalid").getResponse();
    const allowance = deps.entitlementsEnabled ? await membershipService(deps).allowance(userId) : undefined;
    const overQuota = allowance?.allowances.hunt.left === 0;
    let refusal: { error: unknown } | undefined;
    if (overQuota) {
      refusal = { error: new MembershipError(allowance.tier === "free" ? "allowance_free" : "allowance_member", allowance.allowances.hunt.resetAt) };
    } else {
      try { await inferenceReady(deps, userId, USER_DAILY_USD); }
      catch (e) { refusal = { error: e }; }
    }
    // The person's own notes join the calls that plan for them: the reading, the questions and the research (notes.ts).
    const notes = refusal ? "" : await notesFor(db, userId);
    // The claim still checks for a winner if a parallel run used the last headroom. A refused request never
    // inserts a run, and any admission needed to validate its explicit key is released in the same transaction.
    const runCap = refusal ? null : (await isJudge(db, userId, deps.judge)) ? RUNS_PER_JUDGE_PER_DAY : RUNS_PER_USER_PER_DAY;
    const request = explicitKey ?? (deps.entitlementsEnabled && (!refusal || overQuota) ? randomUUID() : null);
    const token = request === null ? null : randomUUID();
    const { rows: [claim] } = await db.query<{ outcome: string; run: RunRow | null }>(
      "select outcome, run from agent_claim_run($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)",
      [...reuseArgs, deps.now().toISOString(), JSON.stringify(draft ?? pendingDraft(text!)), JSON.stringify(answers), runCap,
        request, request === null ? null : fingerprintForMembership, token,
        deps.entitlementsEnabled ? null : runCap === RUNS_PER_JUDGE_PER_DAY ? "staff" : "pilot"],
    );
    if (claim?.outcome === "reuse" && claim.run) return reuse(claim.run);
    if (claim?.outcome === "not_ready" && refusal) {
      if (refusal.error instanceof MembershipError) return refusal.error.getResponse();
      return c.json({ error: friendly(refusal.error) }, 429);
    }
    if (claim?.outcome === "daily_limit") return c.json({ error: `You can research up to ${runCap} wishes a day.` }, 429);
    if (claim?.outcome === "conflict" || claim?.outcome === "duplicate") return new MembershipError(claim.outcome).getResponse();
    if (claim?.outcome === "allowance_free" || claim?.outcome === "allowance_member") {
      const { allowances } = await membershipService(deps).allowance(userId);
      return new MembershipError(claim.outcome, allowances.hunt.resetAt).getResponse();
    }
    if (claim?.outcome !== "claimed" || !claim.run) throw new Error("Research claim unavailable");
    const run = claim.run;
    if (request !== null && token !== null) bindMembershipAdmission(db, { userId, request, token, owned: true });

    const touch = () => deps.now().toISOString();
    const addCost = async (usd: number) => void (await db.query("update agent_runs set cost_usd = cost_usd + $1 where id = $2", [usd.toFixed(6), run.id]));
    const researchFor = (phase: "hunt" | "photo", signal: AbortSignal): Meta =>
      inferenceFor(deps, userId, "research", { personUsd: USER_DAILY_USD, signal, onCost: addCost, research: { runId: run.id, phase } });
    const onStep = async (step: Step) =>
      void (await db.query("update agent_runs set steps = steps || $1::jsonb, updated_at = $2 where id = $3 and status = 'running'", [JSON.stringify([step]), touch(), run.id]));
    // The agent keeps working after this response; the app polls GET /agent/runs/:id for its trail. The fast card
    // lands in the run's result while it still runs (provisional: true), and the run ends with its best by 60 s.
    const startedAt = Date.now();
    const stop = new AbortController();
    const elapsed = deps.now().getTime() - new Date(run.created_at).getTime();
    const remaining = HUNT_STOP_MS + PRICELESS_PHOTO_MS - Math.max(0, elapsed);
    const deadline = remaining > 0 ? AbortSignal.timeout(remaining) : AbortSignal.abort();
    const shopping = shoppingFor(userId, draft?.region ?? "US", draft?.currency ?? "USD", addCost);
    // Without web search on the main model route, research finds real pages through the hosted, credit-only search,
    // as Dandy's listing hunt does (help report 032f4455: a Rolex research guessed refused addresses and found no price).
    const hosted = deps.hostedHunt;
    const modelSearches = (() => {
      try { return admittedInferencePolicy(deps.inference, deps.now().getTime()).funding.capabilities.includes("web-search"); } catch { return false; }
    })();
    const webSearch = hosted && !modelSearches
      // Tied to this research's own admission, as Retake's searches are: a search outside an admitted request is refused.
      ? async (query: string) => (await hosted.find(query, "research", AbortSignal.any([stop.signal, deadline]), userId, !!deps.entitlementsEnabled)).map(({ name, url }) => ({ name, url }))
      : undefined;
    const fast: { result: ReturnType<typeof resultOf> | null } = { result: null };
    const hunt = huntWish(withNotes(researchFor("hunt", AbortSignal.any([stop.signal, deadline])), notes), {
      text,
      draft,
      answers,
      price,
      startedAt,
      onStep,
      fetcher: deps.webFetch,
      now: deps.now,
      shopping,
      webSearch,
      media: mediaOptions(),
      archive,
      contributor: userId,
      voice: voiceLine(body.data.persona),
      onDraft: async (d) => void (await db.query("update agent_runs set draft = $1::jsonb, updated_at = $2 where id = $3 and status = 'running'", [JSON.stringify(d), touch(), run.id])),
      onProvisional: async (r) => {
        fast.result = resultOf(r);
        await db.query("update agent_runs set result = $1::jsonb, updated_at = $2 where id = $3 and status = 'running'", [JSON.stringify(fast.result), touch(), run.id]);
      },
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<"late">((resolve) => (timer = setTimeout(() => resolve("late"), HUNT_STOP_MS)));
    const settled = retainMembershipWork(Promise.race([hunt.then((r) => ({ r }), (e: unknown) => ({ e })), late])
      .then(async (outcome) => {
        clearTimeout(timer);
        stop.abort(); // anything still running stops spending
        const done = (result: unknown) => db.query("update agent_runs set status = 'done', result = $1::jsonb, updated_at = $2 where id = $3 and status = 'running'", [JSON.stringify(result), touch(), run.id]);
        const hunted = outcome !== "late" && "r" in outcome ? outcome.r : null;
        if (hunted?.worth) {
          // The amount is the person's to pick, so the card shows at once while the run looks for a checked photo:
          // money's gold bars, or a priceless wish's own (owner, 2026-10-30: "own the moon" needs "a great image").
          const result = resultOf(hunted);
          if (deadline.aborted) return done(result);
          await db.query("update agent_runs set result = $1::jsonb, updated_at = $2 where id = $3 and status = 'running'", [JSON.stringify({ ...result, provisional: true }), touch(), run.id]);
          const shot = new AbortController();
          const looking = researchFor("photo", AbortSignal.any([shot.signal, deadline]));
          const fetcher = deps.webFetch ?? publicFetch;
          const photo = await (hunted.worth.worth === "money" ? moneyPhoto(looking, { fetcher, archive, by: Date.now() + MONEY_PHOTO_MS }) : pricelessPhoto(looking, hunted.draft, { fetcher, by: Date.now() + PRICELESS_PHOTO_MS }))
            .catch(() => null)
            .finally(() => shot.abort());
          return done(photo ? { ...result, photo: photoMedia(photo) } : result);
        }
        if (hunted) return done(resultOf(hunted));
        // Out of time, or the research failed: the fast card, if there was one, is the answer.
        if (fast.result) return done({ ...fast.result, provisional: false });
        const e: unknown = outcome === "late" ? null : "e" in outcome ? outcome.e : null;
        if (e) console.error("research failed", run.id, e instanceof MetaApiError ? `${e.status} ${e.body.slice(0, 200)}` : e);
        return db.query("update agent_runs set status = 'error', error = $1, updated_at = $2 where id = $3 and status = 'running'", [e ? friendly(e) : RUN_TIMEOUT, touch(), run.id]);
      })
      .catch((e) => console.error("could not record research outcome", run.id, e)));
    // The hunt goes on with the phone gone: the instance stays awake until it's recorded (alive.ts).
    void deps.alive?.keep(settled);

    return c.json({ run: toRun(run) }, 202);
  });

  app.get("/runs/:id", async (c) => {
    const id = z.string().uuid().safeParse(c.req.param("id"));
    if (!id.success) return c.json({ error: "That research wasn't found." }, 404);
    const args = [id.data, c.get("userId")];
    const read = async () => (await db.query<RunRow>(`select ${RUN_COLUMNS} from agent_runs where id = $1 and user_id = $2`, args)).rows[0];
    let row = await read();
    const now = deps.now();
    const cutoff = new Date(now.getTime() - RUN_STALE_MS);
    if (row?.status === "running" && new Date(row.created_at) <= cutoff) {
      const { rows: [expired] } = await db.query<RunRow>(
        `update agent_runs set status = 'error', error = $4, result = null, updated_at = $5
         where id = $1 and user_id = $2 and status = 'running' and created_at <= $3 returning ${RUN_COLUMNS}`,
        [...args, cutoff.toISOString(), RUN_TIMEOUT, now.toISOString()],
      );
      // A final result may beat this poll to the row. Read the winner, or 404 if it was removed.
      row = expired ?? await read();
    }
    if (!row) return c.json({ error: "That research wasn't found." }, 404);
    return c.json({ run: toRun(row) });
  });

  return app;
}
