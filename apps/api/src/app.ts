import { revokeAppleTokens } from "./oauth";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { HTTPException } from "hono/http-exception";
import { getPath } from "hono/utils/url";
import { agentRoutes, type AgentDeps } from "./agent/routes";
import { MAX_CLIP_BYTES } from "./agent/transcribe";
import { Alive } from "./alive";
import { serverError } from "./analytics";
import { authRoutes, requireAuth, type AuthVars } from "./auth";
import { consentRoutes } from "./consent";
import { dreamRoutes, type DreamDeps } from "./dream/routes";
import { fxRoutes } from "./fx";
import { guestRoutes } from "./guest";
import { santaOrigin, santaRoutes, type SantaDiscovery } from "./santa";
import type { StructuredShopping } from "./structured-shopping";
import { dropHelpCopies, HELP_MAX_BYTES, helpRoutes } from "./help";
import { pairRoutes } from "./pairs";
import { poolSource, typicalSource } from "./pool";
import { previewRoutes } from "./preview";
import { isStoredKey } from "./media-store";
import { agentKeyRoutes, mcpRoutes } from "./mcp";
import { adminRoutes } from "./admin";
import { MAX_AVATAR_BYTES, meRoutes } from "./me";
import { pickRoutes } from "./picks";
import { wishRoutes } from "./wishes";
import { billingRoutes, type BillingRoutesOptions } from "./billing/routes";
import { membershipRoutes } from "./membership";
import { membershipLifecycle } from "./membership-lifecycle";
import { notificationRoutes, billingJobRoutes, type BillingJobs } from "./billing/notifications";
import { membershipSalesAvailable } from "./inference";

/**
 * The most any request may send: the biggest upload a route takes (a help report's screen, a voice clip, a photo).
 * Every other body is far smaller (a wish's details stay under 20,000 characters, a chat message under 16,000).
 */
export const MAX_BODY_BYTES = Math.max(HELP_MAX_BYTES, MAX_CLIP_BYTES, MAX_AVATAR_BYTES);
export const TOO_BIG = "That's too much to send at once.";

export interface AppDeps extends AgentDeps {
  santaDiscovery?: SantaDiscovery;
  /** Dream's listing portals on the Free-plan Apify account (dream/routes.ts DreamDeps). */
  dreamPortals?: DreamDeps["dreamPortals"];
  shopping?: StructuredShopping;
  shoppingPhoto?: (productName: string, signal: AbortSignal, sellerUrl?: string) => Promise<string | undefined>;
  webOrigins: string[];
  nativeOnlyBilling?: boolean;
  /** The digest of each address that may read /admin (admin.ts adminDigest); its ADMIN_DIGESTS when missing. */
  admins?: ReadonlySet<string>;
  billing?: BillingRoutesOptions;
  billingJobs?: BillingJobs;
}

export function createApp(deps: AppDeps) {
  const app = new Hono<{ Variables: AuthVars }>({ getPath: request => {
    const path = getPath(request);
    // The signed native client reads the billing status with a trailing slash.
    return deps.billing?.enabled && request.method === "GET" && path === "/me/billing/" ? "/me/billing" : path;
  } });
  // Work that outlives its request keeps the instance awake through one request to itself (alive.ts).
  const alive = deps.alive ?? new Alive({ origin: deps.oauth?.apiUrl });
  deps = { ...deps, alive };
  const { db } = deps;
  app.use("*", membershipLifecycle(deps));

  // Santa's Hit List calls /santa/* from its own site; every other path keeps the Dandelist origins only.
  app.use("*", cors({ origin: (origin, c) => ((c.req.path.startsWith("/santa/") ? santaOrigin(origin) : deps.webOrigins.includes(origin)) ? origin : null), allowHeaders: ["Authorization", "Content-Type", ...(deps.entitlementsEnabled?["Idempotency-Key"]:[])], allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE"] }));
  // Before sign-in and before any route reads it: a body bigger than every upload is refused unread, so no one can fill
  // the instance's memory with one request (2026-11-06 audit: most JSON routes had no limit). Routes keep their own.
  app.use("*", bodyLimit({ maxSize: MAX_BODY_BYTES, onError: (c) => c.json({ error: TOO_BIG }, 413) }));

  // An error no route handled: logged as before, and sent to PostHog error tracking with where it happened.
  app.onError((err, c) => {
    if (err instanceof HTTPException) return err.getResponse();
    console.error(err);
    serverError(err, (c.get("userId") as string | undefined) ?? null, { path: c.req.path, method: c.req.method });
    return c.json({ error: "Something went wrong." }, 500);
  });
  app.use("*", async (c, next) => {
    alive.noteOrigin(new URL(c.req.url).origin);
    await next();
  });
  app.get("/internal/hold", async (c) => c.body(null, await alive.wait(c.req.header("x-hold"))));

  app.get("/healthz", async (c) => {
    await db.query("select 1");
    return c.json({ ok: true });
  });

  // Public deployment capability only: no account read, consent requirement or AI work. `membership` is true exactly
  // when ENTITLEMENTS_ENABLED is on, and the legal pages show the membership terms only then. With it off the field is
  // left out, so the flag-off response stays byte-for-byte the archived contract; a missing field reads as off.
  app.get("/config/features", (c) => {
    c.header("Cache-Control", "public, max-age=60");
    return c.json({ chatContinuity: deps.modelHistory === true, voiceWishes: false, generatedImages: false, webSearch: false, ...(deps.entitlementsEnabled === true ? { membership: true } : {}) });
  });

  // Pictures the agent made (SAM cutouts, Muse Image). Public like any image link: names are the sha256 of the bytes.
  app.get("/media/:key", async (c) => {
    const key = c.req.param("key");
    const store = deps.media?.store;
    if (!store || !isStoredKey(key)) return c.json({ error: "Not found." }, 404);
    const obj = await store.get(key);
    if (!obj) return c.json({ error: "Not found." }, 404);
    return c.body(obj.bytes as never, 200, {
      "Content-Type": obj.type,
      "Cache-Control": "public, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "Cross-Origin-Resource-Policy": "cross-origin",
    });
  });

  app.route("/fx", fxRoutes(deps));
  app.route("/auth", authRoutes(deps));
  app.route("/wishes", wishRoutes(deps));
  // Today's pick: one suggestion a day, made when the list opens (picks.ts).
  app.route("/picks", pickRoutes(deps));
  app.route("/agent", agentRoutes(deps));
  // The pre-login pool (catalogue plus archive subjects with photos), shared by the preview and the guest routes.
  const pool = poolSource(db, deps.now);
  // Archive subjects with a typical price, photographed or not: this or that prices the things it names from them.
  const typicals = typicalSource(db, deps.now);
  app.route("/preview", previewRoutes({ ...deps, pool }));
  app.route("/guest", guestRoutes({ ...deps, pool, typicals }));
  app.route("/santa", santaRoutes(deps));
  // This or that from a signed-in person's list and notes (pairs.ts), for the app's own this or that.
  app.route("/pairs", pairRoutes({ ...deps, pool, typicals }));
  app.route("/", dreamRoutes(deps));
  // Agents: keys a person makes in Settings, and the MCP server those keys open, one account per key.
  app.route("/me/agent-keys", agentKeyRoutes(deps));
  app.route("/mcp", mcpRoutes({ ...deps, call: (path, init) => app.request(path, init) }));
  // The account's acceptance of how Dandelist uses AI: open before it is given, unlike everything else (consent.ts).
  app.use("/me/consent", requireAuth(deps));
  app.route("/me/consent", consentRoutes(deps));
  // Separate, explicitly configured transport; absent from ordinary deployments by default.
  if (deps.billing) {
    // Keep MG-0177's separate development sandbox behavior; production web sales require the launch switch.
    const billing = { ...deps.billing, nativeOnlyBilling:deps.nativeOnlyBilling, membership:deps.entitlementsEnabled===true, stripe: deps.entitlementsEnabled && !deps.nativeOnlyBilling ? deps.billing.stripe : undefined, available: () => membershipSalesAvailable(deps) };
    app.route("/me/billing", billingRoutes(deps, billing));
    if (deps.entitlementsEnabled && billing.enabled) {
      app.route("/billing", notificationRoutes(billing));
      if (deps.billingJobs) app.route("/internal/billing", billingJobRoutes(billing, deps.billingJobs, deps.now));
    }
  }
  if (deps.entitlementsEnabled) app.route("/me/membership",membershipRoutes({...deps,available:()=>membershipSalesAvailable(deps)}));
  app.route("/me", meRoutes(deps));
  // What someone saw when they asked for help, kept private for the team (help.ts).
  app.route("/help", helpRoutes(deps));
  // The owner's read-only view of use, accounts and issues; a 404 to anyone else (admin.ts).
  app.route("/admin", adminRoutes(deps));

  app.use("/me", requireAuth(deps));
  app.get("/me", async (c) => {
    const user = (await db.query<{ id: string; email: string; created_at: string }>("select id, email, created_at from users where id = $1", [c.get("userId")])).rows[0];
    if (!user) return c.json({ error: "Sign in again to continue." }, 401);
    return c.json({ user: { ...user, ...(deps.reviewLogin ? { analyticsOptOut: true } : {}) } });
  });

  // Account deletion is required by the App Store; everything the user owns goes with the row.
  app.delete("/me", async (c) => {
    await revokeAppleTokens(deps, c.get("userId"));
    if (deps.entitlementsEnabled && deps.billing?.stripe) await deps.billing.stripe.prepareDeletion(c.get("userId"));
    const avatar = (await db.query<{ avatar_key: string | null }>("select avatar_key from users where id = $1", [c.get("userId")])).rows[0]?.avatar_key;
    // The account goes, and in the same statement its help reports' private copies are queued for deletion: none can be
    // missed, and any that can't be deleted now are retried by sweepHelp (review of #140).
    // Email sign-in uses the canonical account address. Linked provider addresses may belong to other accounts.
    const queued = await db.query<{ id: string }>(
      `with gone as (delete from users where id = $1 returning id, email),
         codes as (delete from email_codes where email in (select email from gone))
       insert into help_deletions (id)
       select r.id from help_reports r join gone on r.user_id = gone.id
       on conflict (id) do nothing returning id`,
      [c.get("userId")],
    );
    // Their profile photo goes too. Avatar keys belong to one person, and the store deletes nothing else.
    if (avatar && deps.media?.store) await deps.media.store.delete(avatar).catch((e: unknown) => console.warn("could not delete a profile photo", e instanceof Error ? e.message : e));
    await dropHelpCopies(deps, queued.rows.map((r) => r.id));
    return c.body(null, 204);
  });

  return app;
}
