import { Hono } from "hono";
import { z } from "zod";
import type { SellerLink } from "@dandelist/catalogue";
import { mediaSchema } from "./agent/media";
import { requireAuth, type AuthVars } from "./auth";
import type { Db } from "./db";
import { describeRoutes, type DescribeDeps } from "./describe";
import { NOTE_MAX, cleanNote } from "./notes";
import type { Fetcher } from "./agent/tools";
import { RateLimiter } from "./ratelimit";
import { checkSellerPhoto, previewSellerLink, readSellerConfirmation, sellerUrl } from "./wish-seller-link";

/** A wish's source and image links are opened and shown by the app, so only http(s) addresses are stored. */
export function webLinksOnly(details: Record<string, unknown>): boolean {
  const agent = details.agent as { url?: unknown; imageUrl?: unknown } | undefined;
  if (!agent) return true;
  return [agent.url, agent.imageUrl].every((u) => u === undefined || u === "" || (typeof u === "string" && /^https?:\/\//i.test(u) && URL.canParse(u)));
}

export const MAX_WISHES_PER_USER = 500;
const MAX_CENTS = 1_000_000_000_000; // ten billion dollars; anything bigger is a typo

/**
 * A wish no shop prices (owner, 2026-10-30), kept in its details: `worth` "money" (an amount the person picked, the
 * wish's upfront cost) or "priceless" (shown as infinity and left out of every sum, upfront 0), and a priceless
 * wish's `line`. Shown as plain text, so only a short string.
 */
const worthDetails = z.object({ worth: z.enum(["money", "priceless"]).optional(), line: z.string().max(120).optional() });

const recurring = z
  .array(
    z.object({
      amountCents: z.number().int().min(0).max(MAX_CENTS),
      period: z.enum(["week", "month", "year"]),
      label: z.string().trim().max(60).optional(),
    }),
  )
  .max(10);

const createBody = z.object({
  name: z.string().trim().min(1).max(200),
  kind: z.enum(["buy", "own", "do", "visit"]),
  tier: z.enum(["must", "nice", "dream"]).default("nice"),
  upfrontCents: z.number().int().min(0).max(MAX_CENTS).default(0),
  recurring: recurring.default([]),
  resaleCents: z.number().int().min(0).max(MAX_CENTS).nullable().optional(),
  // What the agent found: chosen price option, sources, explanation. Kept small so a row stays cheap to read.
  details: z
    .record(z.unknown())
    .refine((d) => JSON.stringify(d).length <= 20_000, "Too much detail.")
    .refine(webLinksOnly, "Links must be web addresses.")
    // Saved media is shown in image views and a 3D player, so only web images and Sketchfab embeds get in.
    .refine((d) => {
      const media = (d.agent as { media?: unknown } | undefined)?.media;
      return media === undefined || mediaSchema.safeParse(media).success;
    }, "Check the pictures.")
    .refine((d) => worthDetails.safeParse(d).success, "Check what the wish is worth.")
    .optional(),
  // Why it matters to the person, in their words (notes.ts). Tidied here; empty or null clears it.
  note: z
    .string()
    .max(NOTE_MAX * 2)
    .nullable()
    .transform((n) => (n === null ? null : cleanNote(n)))
    .refine((n) => n === null || n.length <= NOTE_MAX, `Keep the note under ${NOTE_MAX} characters.`)
    .optional(),
});

const manualEditGuard = z.object({
  name: z.string().min(1).max(200),
  upfrontCents: z.number().int().min(0).max(MAX_CENTS),
  noPriceYet: z.literal(true).optional(),
});
const patchBody = createBody.partial().extend({ manualEdit: manualEditGuard.optional() })
  .refine((b) => b.manualEdit
    ? (b.upfrontCents !== undefined || (!b.manualEdit.noPriceYet && b.name !== undefined))
      && Object.keys(b).every((k) => ["manualEdit", "name", "upfrontCents"].includes(k))
    : Object.keys(b).length > 0, "Nothing to change.");
const linkPreviewBody = z.object({ url: sellerUrl });
const confirmationToken = z.string().min(1).max(16_384);
const linkConfirmBody = z.object({ confirmation: confirmationToken });
const saveBody = createBody.extend({
  sellerUrl: sellerUrl.optional(),
  sellerConfirmation: confirmationToken.optional(),
  includeSellerPhoto: z.literal(true).optional(),
  noPriceYet: z.literal(true).optional(),
});
const idParam = z.string().uuid();

type Row = {
  id: string;
  name: string;
  kind: string;
  tier: string;
  upfront_cents: string | number;
  recurring: unknown;
  resale_cents: string | number | null;
  details: unknown;
  image_key: string | null;
  note: string | null;
  created_at: string | Date;
  updated_at: string | Date;
};

const COLUMNS = "id, name, kind, tier, upfront_cents, recurring, resale_cents, details, image_key, note, created_at, updated_at";

/** The list's one order everywhere: the person's own arrangement, with wishes they never arranged (new ones) on top. */
const ORDER = "list_position asc nulls first, created_at desc";
const orderBody = z.object({ ids: z.array(idParam).min(1).max(MAX_WISHES_PER_USER).refine((ids) => new Set(ids).size === ids.length) });

/** A person's wishes in their list's order. */
export async function listWishes(db: Db, userId: string) {
  const { rows } = await db.query<Row>(`select ${COLUMNS} from wishes where user_id = $1 order by ${ORDER}`, [userId]);
  return rows.map(toWish);
}

export function toWish(r: Row) {
  return {
    id: r.id,
    name: r.name,
    kind: r.kind,
    tier: r.tier,
    upfrontCents: Number(r.upfront_cents),
    recurring: (typeof r.recurring === "string" ? JSON.parse(r.recurring) : r.recurring) as z.infer<typeof recurring>,
    resaleCents: r.resale_cents === null ? null : Number(r.resale_cents),
    details: typeof r.details === "string" ? JSON.parse(r.details) : r.details,
    imageKey: r.image_key,
    note: r.note ?? null,
    createdAt: new Date(r.created_at).toISOString(),
    updatedAt: new Date(r.updated_at).toISOString(),
  };
}

/**
 * Every query is scoped to the signed-in user, so one person can never read or change another's wishes. Search by
 * meaning (POST /describe and POST /search) lives in describe.ts and is mounted here, behind the same sign-in.
 */
export function wishRoutes(deps: DescribeDeps & { webFetch?: Fetcher }) {
  const app = new Hono<{ Variables: AuthVars }>();
  const { db } = deps;
  const linkReads = new RateLimiter(10, 10 * 60_000);
  const linkLimit = "Too many link checks. Try again in a few minutes.";
  const checkAgain = "Check the link again to use its price.";
  app.use("*", requireAuth(deps));
  app.route("/", describeRoutes(deps));

  app.get("/", async (c) => c.json({ wishes: await listWishes(db, c.get("userId")) }));

  app.get("/:id", async (c) => {
    c.header("Cache-Control", "private, no-store");
    const id = idParam.safeParse(c.req.param("id"));
    const missing = "That wish wasn't found on this account.";
    if (!id.success) return c.json({ error: missing }, 404);
    const { rows } = await db.query<Row>(
      `select ${COLUMNS} from wishes where id = $1 and user_id = $2`,
      [id.data, c.get("userId")],
    );
    return rows[0] ? c.json({ wish: toWish(rows[0]) }) : c.json({ error: missing }, 404);
  });

  app.post("/seller-link", async (c) => {
    const parsed = linkPreviewBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "Enter a public seller link." }, 400);
    if (!linkReads.take(c.get("userId"), deps.now().getTime())) return c.json({ error: linkLimit }, 429);
    return c.json(await previewSellerLink(parsed.data.url, c.var, deps));
  });

  app.post("/:id/seller-link", async (c) => {
    const id = idParam.safeParse(c.req.param("id"));
    if (!id.success) return c.json({ error: "That wish wasn't found." }, 404);
    const { rows } = await db.query<Pick<Row, "name" | "upfront_cents" | "updated_at"> & { seller_link: SellerLink | null }>(
      "select name, upfront_cents, updated_at, details->'sellerLink' as seller_link from wishes where id = $1 and user_id = $2",
      [id.data, c.get("userId")],
    );
    const wish = rows[0];
    if (!wish?.seller_link || !sellerUrl.safeParse(wish.seller_link.url).success) return c.json({ error: "That seller link wasn't found." }, 404);
    if (!linkReads.take(c.get("userId"), deps.now().getTime())) return c.json({ error: linkLimit }, 429);
    const link = wish.seller_link;
    return c.json(await previewSellerLink(link.url, c.var, deps, {
      link,
      basis: {
        id: id.data, name: wish.name, upfrontCents: Number(wish.upfront_cents),
        updatedAt: new Date(wish.updated_at).toISOString(), checkedAt: link.price?.checkedAt ?? "",
      },
    }));
  });

  app.patch("/:id/seller-link", async (c) => {
    const id = idParam.safeParse(c.req.param("id"));
    if (!id.success) return c.json({ error: "That wish wasn't found." }, 404);
    const parsed = linkConfirmBody.safeParse(await c.req.json().catch(() => null));
    const evidence = parsed.success ? await readSellerConfirmation(parsed.data.confirmation, c.var, deps) : null;
    const prior = evidence?.recheck;
    if (!evidence || !prior || prior.id !== id.data || !evidence.seller.price) return c.json({ error: checkAgain }, 400);
    const { rows } = await db.query<Row>(
      `update wishes set upfront_cents = $1, details = (details - 'noPriceYet') || jsonb_build_object('sellerLink', $2::jsonb),
         updated_at = $3
       where id = $4 and user_id = $5 and name = $6 and upfront_cents = $7 and updated_at = $8
         and details->'sellerLink'->>'url' = $9 and coalesce(details->'sellerLink'->'price'->>'checkedAt', '') = $10
       returning ${COLUMNS}`,
      [
        evidence.seller.price.upfrontCents, JSON.stringify(evidence.seller), deps.now().toISOString(),
        id.data, c.get("userId"), prior.name, prior.upfrontCents, prior.updatedAt, evidence.input, prior.checkedAt,
      ],
    );
    if (!rows[0]) return c.json({ error: "This wish changed. Check the link again." }, 409);
    return c.json({ wish: toWish(rows[0]) });
  });

  // Puts these wishes first, in this order; every other wish keeps its place after them, and an id that isn't theirs
  // is ignored. One statement, so the last arrangement wins cleanly. Leaves updated_at alone (the notes digest
  // sorts on it).
  app.put("/order", async (c) => {
    const parsed = orderBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "Send the wishes in the order you want, each once." }, 400);
    const userId = c.get("userId");
    await db.query(
      `with cur as (select id, row_number() over (order by ${ORDER}) as r from wishes where user_id = $1),
            want as (select id, ord from unnest($2::uuid[]) with ordinality as t(id, ord))
       update wishes w set list_position = f.pos
       from (select cur.id, row_number() over (order by want.ord nulls last, cur.r) as pos from cur left join want using (id)) f
       where w.id = f.id and w.user_id = $1`,
      [userId, parsed.data.ids],
    );
    return c.json({ wishes: await listWishes(db, userId) });
  });

  app.post("/", async (c) => {
    const parsed = saveBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      const error = parsed.error.issues.some((issue) => issue.path[0] === "sellerUrl")
        ? "Enter a public seller link."
        : "Check the wish: it needs a name, a type and amounts in whole cents.";
      return c.json({ error }, 400);
    }
    const userId = c.get("userId");
    const count = await db.query<{ n: string | number }>("select count(*) as n from wishes where user_id = $1", [userId]);
    if (Number(count.rows[0]?.n ?? 0) >= MAX_WISHES_PER_USER) return c.json({ error: `You can keep up to ${MAX_WISHES_PER_USER} wishes.` }, 409);
    const w = parsed.data;
    const evidence = w.sellerConfirmation ? await readSellerConfirmation(w.sellerConfirmation, c.var, deps) : null;
    const checked = evidence && !evidence.recheck && evidence.input === w.sellerUrl ? evidence.seller : null;
    if (w.sellerConfirmation && !checked?.price) return c.json({ error: checkAgain }, 400);
    if (w.includeSellerPhoto) {
      if (!checked || !evidence?.candidate) return c.json({ error: checkAgain }, 400);
      if (!linkReads.take(userId, deps.now().getTime())) return c.json({ error: linkLimit }, 429);
      if (!(await checkSellerPhoto(evidence.candidate, deps))) return c.json({ error: "The seller photo could not be checked. Save without it." }, 422);
      checked.photoUrl = evidence.candidate;
    }
    const { sellerLink: _link, noPriceYet: _noPrice, ...details } = w.details ?? {};
    const seller = checked ?? (w.sellerUrl ? { url: w.sellerUrl } : null);
    const upfront = checked?.price?.upfrontCents ?? w.upfrontCents;
    if (seller) details.sellerLink = seller;
    // The free client sends the unknown-price marker inside details; the newer client sends it beside seller evidence.
    if ((w.noPriceYet || w.details?.noPriceYet === true) && upfront === 0) details.noPriceYet = true;
    const now = deps.now().toISOString();
    const note = w.note ?? null;
    const { rows } = await db.query<Row>(
      `insert into wishes (user_id, name, kind, tier, upfront_cents, recurring, resale_cents, details, note, note_updated_at, created_at, updated_at)
       values ($1, $2, $3, $4, $5, $6::jsonb, $7, $8::jsonb, $10, $11, $9, $9) returning ${COLUMNS}`,
      [userId, checked?.price?.name ?? w.name, w.kind, w.tier, upfront, JSON.stringify(w.recurring), w.resaleCents ?? null, JSON.stringify(details), now, note, note ? now : null],
    );
    return c.json({ wish: toWish(rows[0]!) }, 201);
  });

  app.patch("/:id", async (c) => {
    const id = idParam.safeParse(c.req.param("id"));
    const parsed = patchBody.safeParse(await c.req.json().catch(() => null));
    if (!id.success || !parsed.success) return c.json({ error: "Check the changes and try again." }, 400);
    const p = parsed.data;
    const sets: string[] = [];
    const vals: unknown[] = [];
    const set = (col: string, v: unknown, cast = "") => {
      vals.push(v);
      sets.push(`${col} = $${vals.length}${cast}`);
    };
    if (p.name !== undefined) set("name", p.name);
    if (p.kind !== undefined) set("kind", p.kind);
    if (p.tier !== undefined) set("tier", p.tier);
    if (p.upfrontCents !== undefined) set("upfront_cents", p.upfrontCents);
    if (p.recurring !== undefined) set("recurring", JSON.stringify(p.recurring), "::jsonb");
    if (p.resaleCents !== undefined) set("resale_cents", p.resaleCents);
    const changedPrice = p.upfrontCents !== undefined;
    const changedProduct = p.name !== undefined;
    if (p.details !== undefined || changedPrice || changedProduct) {
      const seller = "details->'sellerLink'";
      const retained = changedProduct ? `(${seller}) - 'price' - 'photoUrl'` : changedPrice ? `(${seller}) - 'price'` : seller;
      let base = "details";
      if (p.details !== undefined) {
        vals.push(JSON.stringify(p.details));
        base = `$${vals.length}::jsonb`;
      }
      const clearUnknown = changedPrice ? " - 'noPriceYet'" : "";
      // Generic edits cannot introduce or replace seller evidence. A different product or price invalidates its check.
      sets.push(`details = (coalesce(${base}, '{}'::jsonb) - 'sellerLink'${clearUnknown})
        || jsonb_strip_nulls(jsonb_build_object('sellerLink', ${retained}))`);
    }
    if (p.note !== undefined) {
      set("note", p.note);
      set("note_updated_at", p.note === null ? null : deps.now().toISOString());
    }
    set("updated_at", deps.now().toISOString());
    vals.push(id.data, c.get("userId"));
    const owner = `id = $${vals.length - 1} and user_id = $${vals.length}`;
    let manual = "";
    if (p.manualEdit) {
      vals.push(p.manualEdit.name, p.manualEdit.upfrontCents);
      // The omitted marker on older clients still means this is an already priced wish.
      const priceState = p.manualEdit.noPriceYet ? "is not distinct from" : "is distinct from";
      manual = ` and name = $${vals.length - 1} and upfront_cents = $${vals.length}
        and details->>'manualEntry' = 'true' and details->'sellerLink' is null
        and coalesce(details->'agent'->>'runId', '') = '' and details->>'worth' is null
        and details->>'noPriceYet' ${priceState} 'true'`;
    }
    const { rows } = await db.query<Row>(
      `update wishes set ${sets.join(", ")} where ${owner}${manual} returning ${COLUMNS}`,
      vals,
    );
    if (!rows[0] && p.manualEdit) return c.json({ error: "Check the changes and try again." }, 409);
    if (!rows[0]) return c.json({ error: "That wish wasn't found." }, 404);
    return c.json({ wish: toWish(rows[0]) });
  });

  app.delete("/:id", async (c) => {
    const id = idParam.safeParse(c.req.param("id"));
    if (!id.success) return c.json({ error: "That wish wasn't found." }, 404);
    const { rows } = await db.query("delete from wishes where id = $1 and user_id = $2 returning id", [id.data, c.get("userId")]);
    if (!rows[0]) return c.json({ error: "That wish wasn't found." }, 404);
    return c.body(null, 204);
  });

  return app;
}
