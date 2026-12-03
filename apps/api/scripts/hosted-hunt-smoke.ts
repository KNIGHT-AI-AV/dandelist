/**
 * Exercises the real Santa and Retake HTTP handlers in-process with synthetic inputs and a local DB.
 * Run with --help for public-page replay and dedicated credit-only QA configuration.
 */
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createApp } from "../src/app";
import { AI_CONSENT_VERSION } from "../src/consent";
import { migrate, openDb } from "../src/db";
import { EntitlementService } from "../src/entitlements";
import { createHostedHunt, type HostedHunt } from "../src/hosted-hunt";
import { admittedInferencePolicy, type InferenceSetup } from "../src/inference";
import { santaRoutes, type SantaPrice } from "../src/santa";
import { shoppingProductUrl, santaCatalogPhoto } from "../src/structured-shopping";

const [route, mode, fixture] = process.argv.slice(2);
if (!route || route === "--help") {
  console.log(`tsx scripts/hosted-hunt-smoke.ts santa --replay <fixture.json>
tsx scripts/hosted-hunt-smoke.ts santa --live
tsx scripts/hosted-hunt-smoke.ts santa --shopping-live
tsx scripts/hosted-hunt-smoke.ts retake --live [previous-image-url]
tsx scripts/hosted-hunt-smoke.ts retake --shopping-live [previous-images.json]

Replay shape: {"firetruck toy":[{"name":"Seller product title","url":"https://seller.example/item"}]}.
Replays read public retailer URLs without calling a search provider.
Live requires the dedicated credit-only QA inputs SMOKE_HUNT_KEY, SMOKE_HUNT_POLICY,
SMOKE_HUNT_WORKSPACE_VERIFIED=1 and a persistent local SMOKE_HUNT_LEDGER path.
Retake also needs a separate credit-only QA vision credential in SMOKE_VISION_KEY
and SMOKE_VISION_POLICY, with SMOKE_VISION_WORKSPACE_VERIFIED=1.
Shopping live uses the existing verified Apify Free credential SMOKE_SHOPPING_KEY,
SMOKE_SHOPPING_FREE_VERIFIED=1 and a new dedicated local SMOKE_HUNT_LEDGER path.
Use separate new local ledgers for the five-wish Santa and three-product Retake matrices.
The optional Retake JSON maps a title to a previously shown public image URL.
The script does not import or use production app environment or user credentials.`);
  process.exit(0);
}
const shoppingLive = mode === "--shopping-live";
if ((route !== "santa" && route !== "retake") ||
    (mode !== "--live" && !shoppingLive && !(route === "santa" && mode === "--replay" && fixture))) throw new Error("See --help");

const wishes = ["firetruck toy", "black luxury golf club", "kids' dinosaur picture book", "Chanel No. 5", "Rolex Sky-Dweller green dial"];
const now = () => new Date();
const env = process.env;
let vision: InferenceSetup | undefined;
if (mode === "--live" && (!env.SMOKE_HUNT_KEY || !env.SMOKE_HUNT_LEDGER || env.SMOKE_HUNT_WORKSPACE_VERIFIED !== "1")) {
  throw new Error("A dedicated credit-only QA search workspace and a local ledger are required");
}
if (shoppingLive && (!env.SMOKE_SHOPPING_KEY || !env.SMOKE_HUNT_LEDGER || env.SMOKE_SHOPPING_FREE_VERIFIED !== "1")) {
  throw new Error("The verified Apify Free credential and a new local smoke ledger are required");
}
if (route === "retake") {
  vision = { apiKey: env.SMOKE_VISION_KEY, policy: JSON.parse(env.SMOKE_VISION_POLICY ?? "null"),
    keyOrganizationVerified: env.SMOKE_VISION_WORKSPACE_VERIFIED === "1" };
  if (vision.apiKey === env.SMOKE_HUNT_KEY ||
      admittedInferencePolicy(vision, Date.now()).funding.paymentMethodOnFile !== false) {
    throw new Error("Retake needs a distinct credit-only QA vision policy");
  }
}

const db = await openDb(mode === "--live" || shoppingLive ? `pglite:${env.SMOKE_HUNT_LEDGER}` : "pglite:");
try {
  await migrate(db);
  if (shoppingLive && (await db.query("select 1 from hosted_hunt_spend limit 1")).rows.length) {
    throw new Error("This local ledger already contains a provider attempt");
  }
  const configured = createHostedHunt({
    db, now,
    claude: env.SMOKE_HUNT_KEY && env.SMOKE_HUNT_WORKSPACE_VERIFIED === "1" && mode !== "--replay" &&
      (mode === "--live" || route === "retake")
      ? { apiKey: env.SMOKE_HUNT_KEY, policy: JSON.parse(env.SMOKE_HUNT_POLICY ?? "null"), workspaceVerified: true } : undefined,
    apify: shoppingLive ? { token: env.SMOKE_SHOPPING_KEY!, creditOnlyVerified: true, shoppingEnabled: true } : undefined,
  });
  const shopping = configured?.shopping;
  type Matches = Awaited<ReturnType<HostedHunt["find"]>>;
  const records: Record<string, Matches> = mode === "--replay" ? JSON.parse(await readFile(fixture!, "utf8")) : {};
  const hostedHunt: HostedHunt = { shopping, async find(query, purpose, signal, userId, requireAdmission) {
    const matches = configured
      ? await configured.find(query, purpose, signal, userId, requireAdmission)
      : records[query] ?? [];
    console.log("synthetic search", JSON.stringify({ query, purpose, candidates: matches.map(({ name, url }) => ({ name, url })) }));
    return matches;
  } };
  if (route === "santa") {
    const santa = santaRoutes({ db, now, hostedHunt: shoppingLive ? undefined : hostedHunt, shopping, shoppingPhoto: santaCatalogPhoto,
      jwtSecret: randomUUID(),
      onCandidate: event => console.log("synthetic Santa candidate", JSON.stringify(event)),
    });
    const response = await santa.request(shoppingLive ? "/price?listed=1" : "/price", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ items: wishes.map(text => ({ text })) }),
    });
    const result = await response.json() as { items?: (SantaPrice & { merchant?: string; listedAt?: string })[] };
    const items = await Promise.all((result.items ?? []).map(async item => {
      const merchant = item.merchant ?? item.product?.store;
      let photo = !!item.product?.photo;
      if (shoppingLive && item.product?.photo) {
        const link = new URL(item.product.photo, "https://santa-smoke.invalid");
        if (link.origin === "https://santa-smoke.invalid" && link.pathname.startsWith("/santa/photo/")) {
          const image = await santa.request(link.pathname.slice("/santa".length) + link.search).catch(() => undefined);
          photo = !!image?.ok && !!image.headers.get("content-type")?.startsWith("image/");
          await image?.body?.cancel();
        } else {
          photo = false;
        }
      }
      return { name: item.name, kind: item.kind, priceCents: item.priceCents, currency: item.currency,
        merchant, listedAt: item.listedAt, url: item.product?.url, photo };
    }));
    console.log("synthetic Santa result", JSON.stringify({ status: response.status, items }));
    const namedOffers = items.filter(item =>
      item.name && item.priceCents !== null && Number.isSafeInteger(item.priceCents) && item.priceCents > 0 && item.url &&
      (!shoppingLive && item.photo || shoppingLive && item.merchant && shoppingProductUrl(item.url) &&
        (String(item.kind) === "listed" && !!item.listedAt || item.kind === "checked")));
    console.log("synthetic Santa named offers with price", JSON.stringify({
      named: namedOffers.length, photos: namedOffers.filter(item => item.photo).length,
      checked: namedOffers.filter(item => item.kind === "checked").length,
    }));
    if (!response.ok || namedOffers.length < (shoppingLive ? 4 : wishes.length)) {
      process.exitCode = 1;
    }
  } else {
    let code = "";
    const app = createApp({ db, now, inference: vision, hostedHunt, webOrigins: [], entitlementsEnabled: true,
      oauth: shoppingLive ? { apiUrl: "https://example.com", production: false } : undefined,
      jwtSecret: randomUUID(), codePepper: randomUUID(), mailer: { sendCode: async (_to, next) => { code = next; } },
    });
    const post = (path: string, body: unknown, token?: string) => app.request(path, {
      method: "POST", headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
    });
    const email = "retake-smoke@example.invalid";
    if (!(await post("/auth/email/start", { email })).ok || !code) throw new Error("Unable to create the local synthetic account");
    const signed = await post("/auth/email/verify", { email, code });
    const { accessToken, user } = await signed.json();
    if (!signed.ok || !accessToken || !user?.id ||
        !(await post("/me/consent", { version: AI_CONSENT_VERSION }, accessToken)).ok) throw new Error("Unable to authorize the local synthetic account");
    await new EntitlementService(db, { enabled: true }).startTrial(user.id, "web");
    const products = shoppingLive ? ["Apple Polishing Cloth", "Logitech MX Master 3S", "LEGO Bonsai Tree 10281"] : ["Apple Polishing Cloth"];
    const previous: Record<string, string> = fixture
      ? shoppingLive ? JSON.parse(await readFile(fixture, "utf8")) : { "Apple Polishing Cloth": fixture }
      : {};
    for (const title of products) {
      const old = previous[title];
      const response = await post("/agent/photo", { title, kind: "buy", exclude: old ? [old] : [] }, accessToken);
      const result = await response.json() as { photo?: { imageUrl?: string; how?: string } };
      const imageUrl = result.photo?.imageUrl;
      const different = !!imageUrl && (old ? imageUrl !== old : true);
      console.log("synthetic Retake result", JSON.stringify({ title, status: response.status, different, comparisonProvided: !!old,
        imageUrl, source: result.photo?.how }));
      if (!response.ok || !different) process.exitCode = 1;
    }
  }
  if (shoppingLive) {
    const { rows } = await db.query<{ provider: string; total: string }>(
      "select provider, sum(usd) as total from hosted_hunt_spend group by provider",
    );
    console.log("synthetic hosted provider holds (USD)", JSON.stringify(rows.map(({ provider, total }) => ({ provider, usd: Number(total) }))));
  }
} finally {
  await db.end();
}
