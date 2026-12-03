/**
 * Exercises the real Santa and Retake HTTP handlers in-process with synthetic inputs and a local DB.
 * Run with --help for offline replay and dedicated credit-only QA configuration.
 */
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createApp } from "../src/app";
import { AI_CONSENT_VERSION } from "../src/consent";
import { migrate, openDb } from "../src/db";
import { EntitlementService } from "../src/entitlements";
import { createHostedHunt, type HostedHunt } from "../src/hosted-hunt";
import { admittedInferencePolicy, type InferenceSetup } from "../src/inference";

const [route, mode, fixture] = process.argv.slice(2);
if (!route || route === "--help") {
  console.log(`tsx scripts/hosted-hunt-smoke.ts santa --replay <fixture.json>
tsx scripts/hosted-hunt-smoke.ts santa --live
tsx scripts/hosted-hunt-smoke.ts retake --live [previous-image-url]

Replay shape: {"firetruck toy":[{"name":"Seller product title","url":"https://seller.example/item"}]}.
Replays read public retailer URLs without calling a search provider.
Live requires the dedicated credit-only QA inputs SMOKE_HUNT_KEY, SMOKE_HUNT_POLICY,
SMOKE_HUNT_WORKSPACE_VERIFIED=1 and a persistent local SMOKE_HUNT_LEDGER path.
Retake also needs a separate credit-only QA vision credential in SMOKE_VISION_KEY
and SMOKE_VISION_POLICY, with SMOKE_VISION_WORKSPACE_VERIFIED=1.
The script does not import or use production app environment or user credentials.`);
  process.exit(0);
}
if ((route !== "santa" && route !== "retake") ||
    (mode !== "--live" && !(route === "santa" && mode === "--replay" && fixture))) throw new Error("See --help");

const wishes = ["firetruck toy", "black luxury golf club", "kids' dinosaur picture book", "Chanel No. 5", "Rolex Sky-Dweller green dial"];
const now = () => new Date();
const env = process.env;
let vision: InferenceSetup | undefined;
if (mode === "--live" && (!env.SMOKE_HUNT_KEY || !env.SMOKE_HUNT_LEDGER || env.SMOKE_HUNT_WORKSPACE_VERIFIED !== "1")) {
  throw new Error("A dedicated credit-only QA search workspace and a local ledger are required");
}
if (route === "retake") {
  vision = { apiKey: env.SMOKE_VISION_KEY, policy: JSON.parse(env.SMOKE_VISION_POLICY ?? "null"),
    keyOrganizationVerified: env.SMOKE_VISION_WORKSPACE_VERIFIED === "1" };
  if (vision.apiKey === env.SMOKE_HUNT_KEY ||
      admittedInferencePolicy(vision, Date.now()).funding.paymentMethodOnFile !== false) {
    throw new Error("Retake needs a distinct credit-only QA vision policy");
  }
}

const db = await openDb(mode === "--live" ? `pglite:${env.SMOKE_HUNT_LEDGER}` : "pglite:");
try {
  await migrate(db);
  const configured = mode === "--live" ? createHostedHunt({
    db, now, claude: { apiKey: env.SMOKE_HUNT_KEY!, policy: JSON.parse(env.SMOKE_HUNT_POLICY ?? "null"), workspaceVerified: true },
  }) : undefined;
  type Matches = Awaited<ReturnType<HostedHunt["find"]>>;
  const records: Record<string, Matches> = mode === "--replay" ? JSON.parse(await readFile(fixture!, "utf8")) : {};
  const hostedHunt: HostedHunt = { async find(query, purpose, signal, userId, requireAdmission) {
    const matches = configured
      ? await configured.find(query, purpose, signal, userId, requireAdmission)
      : records[query] ?? [];
    console.log("synthetic search", JSON.stringify({ query, purpose, candidates: matches.map(({ name, url }) => ({ name, url })) }));
    return matches;
  } };
  let code = "";
  const app = createApp({ db, now, inference: vision, hostedHunt, webOrigins: [], entitlementsEnabled: route === "retake",
    jwtSecret: randomUUID(), codePepper: randomUUID(), mailer: { sendCode: async (_to, next) => { code = next; } },
  });
  const post = (path: string, body: unknown, token?: string) => app.request(path, {
    method: "POST", headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });

  if (route === "santa") {
    const response = await post("/santa/price", { items: wishes.map(text => ({ text })) });
    const result = await response.json();
    console.log("synthetic Santa result", JSON.stringify({ status: response.status, result }));
    const namedOffers = result.items?.filter((item: { name?: string; priceCents?: number; product?: { url?: string; photo?: string } }) =>
      item.name && Number.isSafeInteger(item.priceCents) && item.priceCents! > 0 && item.product?.url && item.product.photo);
    console.log("synthetic Santa named offers with price and photo", namedOffers?.length ?? 0);
    if (!response.ok || namedOffers?.length !== wishes.length) {
      process.exitCode = 1;
    }
  } else {
    const email = "retake-smoke@example.invalid";
    if (!(await post("/auth/email/start", { email })).ok || !code) throw new Error("Unable to create the local synthetic account");
    const signed = await post("/auth/email/verify", { email, code });
    const { accessToken, user } = await signed.json();
    if (!signed.ok || !accessToken || !user?.id ||
        !(await post("/me/consent", { version: AI_CONSENT_VERSION }, accessToken)).ok) throw new Error("Unable to authorize the local synthetic account");
    await new EntitlementService(db, { enabled: true }).startTrial(user.id, "web");
    const response = await post("/agent/photo", { title: "Apple Polishing Cloth", kind: "buy",
      exclude: fixture ? [fixture] : [] }, accessToken);
    console.log("synthetic Retake result", JSON.stringify({ status: response.status, result: await response.json() }));
    if (!response.ok) process.exitCode = 1;
  }
} finally {
  await db.end();
}
