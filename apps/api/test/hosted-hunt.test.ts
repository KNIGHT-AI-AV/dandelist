import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { HAIKU_MODEL } from "@dandelist/meta";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { migrate, type Db } from "../src/db";
import { createHostedHunt } from "../src/hosted-hunt";
import type { NoMetaPolicy } from "../src/inference-policy";
import { ensureSantaUser, SANTA_USER_ID, santaRoutes } from "../src/santa";
import { readStoredShoppingPhoto, storeShoppingThumbnail } from "../src/shopping-thumbnails";
import { readShoppingListings, retakeImages } from "../src/structured-shopping";

vi.mock("node:dns/promises", async (original) => ({
  ...(await original<object>()), lookup: async () => [{ address: "93.184.215.14", family: 4 }],
}));

const clock = new Date("2026-12-05T12:00:00Z");
const dayStart = "2026-12-05T00:00:00Z";
const cycleStart = "2026-12-01T00:00:00Z";
const cycleEnd = "2027-01-01T00:00:00Z";
const wish = "Leica Q3";
const href = "https://shop.example/cameras/leica-q3";
const requestSignal = () => new AbortController().signal;
let pg: PGlite, db: Db;

function policy(): NoMetaPolicy {
  return {
    provider: "anthropic-api", billingAccountId: "fixture-hunts", modelId: HAIKU_MODEL,
    funding: {
      verified: true, provider: "anthropic-api", billingAccountId: "fixture-hunts", receiptId: "fixture-receipt",
      modelIds: [HAIKU_MODEL], capabilities: ["web-search"], eligibleRemainingUsd: 20,
      checkedAtMs: clock.getTime() - 1000, expiresAtMs: clock.getTime() + 60_000, keyExpiresAtMs: clock.getTime() + 120_000,
      paymentMethodOnFile: false, workspaceMonthlyCapUsd: 20,
    },
    limits: { callUsd: 1.5, dailyUsd: 3, monthlyUsd: 20, totalUsd: 20, inputBytes: 4096, outputTokens: 512, toolCalls: 1 },
  };
}

const reserve = async (purpose: "photo" | "santa", id = randomUUID()) => (await db.query<{ ok: boolean }>(
  "select reserve_hosted_hunt($1,'claude',$2,$3,$4,$5,0,1.26,3,20,null,null,null) as ok",
  [id, purpose, clock.toISOString(), dayStart, cycleStart],
)).rows[0]!.ok;

function claudeReply() {
  const searchUse = "srvtoolu_fixture";
  const returned = [1, 2, 3, 4].map(i => ({ type: "web_search_result", url: `https://shop.example/alternative/${i}`, title: "Alternative" }));
  returned.push({ type: "web_search_result", url: href, title: wish });
  return Response.json({
    id: "msg_fixture", type: "message", role: "assistant", model: HAIKU_MODEL, stop_reason: "end_turn",
    content: [
      { type: "server_tool_use", id: searchUse, name: "web_search", input: { query: wish } },
      { type: "web_search_tool_result", tool_use_id: searchUse, content: returned },
      { type: "text", text: JSON.stringify([{ name: wish, url: href }, { name: wish, url: "https://invented.example/fake" }]) },
    ],
    usage: { input_tokens: 1000, output_tokens: 100, server_tool_use: { web_search_requests: 1 } },
  });
}

beforeAll(async () => {
  pg = new PGlite();
  db = { query: (sql, params) => pg.query(sql, params) as never, exec: sql => pg.exec(sql) };
  await migrate(db);
  await ensureSantaUser(db);
});
beforeEach(async () => { await db.query("delete from hosted_hunt_spend"); });
afterAll(async () => { await pg?.close(); });

it("searches live for-sale listings with listing instructions and books the spend as a listing search (DL-7)", async () => {
  let sent = "";
  const fetcher = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => { sent = String(init?.body); return claudeReply(); });
  const hunt = createHostedHunt({ db, now: () => clock, fetcher: fetcher as typeof fetch,
    claude: { apiKey: "fixture-claude-key", policy: policy(), workspaceVerified: true } })!;
  const found = await hunt.find("4+ bedroom loft for sale in Manhattan, New York", "listing", requestSignal(), SANTA_USER_ID);
  expect(found.map((row) => row.url)).toContain(href);
  expect(sent).toMatch(/for-sale listings/);
  expect((await db.query<{ purpose: string }>("select purpose from hosted_hunt_spend")).rows.map((row) => row.purpose)).toEqual(["listing"]);
});

it("keeps the search's own result pages for a listing search when the model answers in prose (DL-7 real input)", async () => {
  const fetcher = vi.fn(async () => {
    const reply = await claudeReply().json() as { content: { type: string; text?: string }[] };
    for (const block of reply.content) if (block.type === "text") block.text = "Here are live listings that match. I've picked four and kept the wording to my own.";
    return Response.json(reply);
  });
  const hunt = createHostedHunt({ db, now: () => clock, fetcher: fetcher as typeof fetch,
    claude: { apiKey: "fixture-claude-key", policy: policy(), workspaceVerified: true } })!;
  const found = await hunt.find("4+ bedroom loft for sale in Manhattan, New York", "listing", requestSignal(), SANTA_USER_ID);
  expect(found.map((row) => row.url)).toEqual(expect.arrayContaining([href, "https://shop.example/alternative/1"]));
  expect(found.length).toBeLessThanOrEqual(6);
  // A Santa search still trusts only what the model picked.
  const santa = await hunt.find(wish, "santa", requestSignal(), SANTA_USER_ID);
  expect(santa).toEqual([]);
});

it("reads each home Claude names and cites from a result, books it as a listing search, and drops uncited homes (2026-12-09)", async () => {
  const page = "https://www.homes.com/austin-tx/3-bedroom/";
  let sent: { max_tokens?: number; system?: unknown } = {};
  const fetcher = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
    sent = JSON.parse(String(init?.body));
    const use = "srvtoolu_homes";
    const cite = { type: "web_search_result_location", url: page, title: "3-Bedroom Homes for Sale in Austin, TX", encrypted_index: "x", cited_text: "7200 Cordoba Dr" };
    return Response.json({
      id: "msg_homes", type: "message", role: "assistant", model: HAIKU_MODEL, stop_reason: "end_turn",
      content: [
        { type: "server_tool_use", id: use, name: "web_search", input: { query: "3+ bedroom house for sale in Austin" } },
        { type: "web_search_tool_result", tool_use_id: use, content: [{ type: "web_search_result", url: page, title: "3-Bedroom Homes for Sale in Austin, TX" }] },
        { type: "text", text: "Here are the homes:\n- " },
        { type: "text", text: "7200 Cordoba Dr, Austin, TX 78724", citations: [cite] },
        { type: "text", text: " is listed at $699,999 (3 beds).\n- 1 Uncited St, Austin, TX 78701 is listed at $500,000.\n" },
      ],
      usage: { input_tokens: 1000, output_tokens: 100, server_tool_use: { web_search_requests: 1 } },
    });
  });
  const hunt = createHostedHunt({ db, now: () => clock, fetcher: fetcher as typeof fetch,
    claude: { apiKey: "fixture-claude-key", policy: policy(), workspaceVerified: true } })!;
  const found = await hunt.find("3+ bedroom house for sale in Austin, Texas", "homes", requestSignal(), SANTA_USER_ID);
  expect(found).toEqual([
    { name: "7200 Cordoba Dr, Austin, TX 78724", url: page, home: { address: "7200 Cordoba Dr, Austin, TX 78724", price: 699_999, beds: 3 } },
    { name: "3-Bedroom Homes for Sale in Austin, TX", url: page },
  ]);
  expect(JSON.stringify(sent.system)).toMatch(/each individual home for sale/);
  // The funding policy's output cap still binds: 512 here, 1,536 once the policy allows it.
  expect(sent.max_tokens).toBe(512);
  expect((await db.query<{ purpose: string }>("select purpose from hosted_hunt_spend")).rows.map((row) => row.purpose)).toEqual(["listing"]);
});

it("stops Dream listing searches early so Santa and Retake keep their share of the day (DL-7 review)", async () => {
  // $1 already spent today of the shared $3: a listing search would leave Santa and Retake too little, a wish search still runs.
  await db.query("insert into hosted_hunt_spend(id, provider, purpose, started_at, cycle_start, usd, settled_at) values ($1, 'claude', 'photo', $2, $3, 1, $2)",
    [randomUUID(), clock.toISOString(), new Date(Date.UTC(clock.getUTCFullYear(), clock.getUTCMonth(), 1)).toISOString()]);
  const fetcher = vi.fn(async () => claudeReply());
  const hunt = createHostedHunt({ db, now: () => clock, fetcher: fetcher as typeof fetch,
    claude: { apiKey: "fixture-claude-key", policy: policy(), workspaceVerified: true } })!;
  expect(await hunt.find("4+ bedroom loft for sale in Manhattan, New York", "listing", requestSignal(), SANTA_USER_ID)).toEqual([]);
  expect(fetcher).not.toHaveBeenCalled();
  expect(await hunt.find(wish, "santa", requestSignal(), SANTA_USER_ID)).toEqual([{ name: wish, url: href }]);
});

it("shares daily reservations between both purposes and releases the difference at settlement", async () => {
  const first = randomUUID();
  expect(await reserve("photo", first)).toBe(true);
  const contenders = await Promise.all([reserve("santa"), reserve("photo")]);
  expect(contenders.filter(Boolean)).toHaveLength(1);
  await db.query("update hosted_hunt_spend set usd = 0.015, settled_at = now() where id = $1", [first]);
  expect(await reserve("santa")).toBe(true);
});

it("uses normalized first-party leads and settles the Claude receipt without touching ordinary inference", async () => {
  const fetcher = vi.fn(async (_input: string | URL | Request, _init?: RequestInit) => claudeReply());
  const hunt = createHostedHunt({ db, now: () => clock, fetcher: fetcher as typeof fetch,
    claude: { apiKey: "fixture-claude-key", policy: policy(), workspaceVerified: true } })!;
  expect(await hunt.find(wish, "photo", requestSignal(), SANTA_USER_ID)).toEqual([{ name: wish, url: href }]);
  expect(fetcher).toHaveBeenCalledTimes(1);
  const [input, init] = fetcher.mock.calls[0]!;
  const url = new URL(input instanceof Request ? input.url : String(input));
  expect(url.origin + url.pathname).toBe("https://api.anthropic.com/v1/messages");
  expect(init?.redirect).toBe("error");
  const request = JSON.parse(String(init?.body));
  expect(request.tools).toHaveLength(1);
  expect(request.tools[0]).toMatchObject({ name: "web_search", max_uses: 1 });
  const { rows } = await db.query<{ usd: string; settled_at: Date | null }>("select usd, settled_at from hosted_hunt_spend");
  expect(Number(rows[0]?.usd)).toBeCloseTo(0.01015, 6);
  expect(rows[0]?.settled_at).toBeTruthy();
  expect((await db.query("select 1 from spend_ledger")).rows).toHaveLength(0);
});

it("settles short searches in two slots so five simultaneous wishes can use Claude within the shared cap", async () => {
  let busy = 0, peak = 0;
  let bothStarted = () => {};
  const occupied = new Promise<void>(resolve => { bothStarted = resolve; });
  const fetcher = vi.fn(async () => {
    peak = Math.max(peak, ++busy);
    if (busy === 2) bothStarted();
    await new Promise(resolve => setTimeout(resolve, 15));
    busy--;
    return claudeReply();
  });
  const hunt = createHostedHunt({ db, now: () => clock, fetcher: fetcher as typeof fetch,
    claude: { apiKey: "fixture-claude-key", policy: policy(), workspaceVerified: true } })!;
  const wishes = [0, 1, 2, 3, 4].map(i => hunt.find(
    wish, i === 0 ? "photo" : "santa", requestSignal(), SANTA_USER_ID,
  ));
  await occupied;
  const canceled = new AbortController();
  const dropped = hunt.find(wish, "santa", canceled.signal, SANTA_USER_ID);
  canceled.abort();
  expect(await dropped).toEqual([]);
  const results = await Promise.all(wishes);
  expect(results).toEqual(Array.from({ length: 5 }, () => [{ name: wish, url: href }]));
  expect(fetcher).toHaveBeenCalledTimes(5);
  expect(peak).toBe(2);
  const { rows } = await db.query<{ total: string }>("select sum(usd) as total from hosted_hunt_spend");
  expect(Number(rows[0]?.total)).toBeCloseTo(5 * 0.01015, 6);
});

// The Free-plan Google search fallback was dropped on 2026-12-09: Apify refuses runs capped under $0.50, and with that
// cap every live run still hung for 60 s without a page. Claude web search carries Santa, Retake and listings alone.
it("finds nothing and calls no Google search actor once the Claude monthly cap is reached", async () => {
  await db.query(`insert into hosted_hunt_spend(id,provider,purpose,started_at,cycle_start,usd)
    values ($1,'claude','photo',$2,$3,19)`, [randomUUID(), cycleStart, cycleStart]);
  const fetcher = vi.fn(async (input: string | URL | Request) => {
    const url = new URL(String(input));
    if (url.pathname === "/v2/users/me/limits") {
      return Response.json({ data: { monthlyUsageCycle: { startAt: cycleStart, endAt: cycleEnd },
        limits: { maxMonthlyUsageUsd: 5 }, current: { monthlyUsageUsd: 0.3 } } });
    }
    return Response.json([{ organicResults: [{ title: wish, url: href }] }]);
  });
  const hunt = createHostedHunt({ db, now: () => clock, fetcher: fetcher as typeof fetch,
    claude: { apiKey: "fixture-claude-key", policy: policy(), workspaceVerified: true },
    apify: { token: "fixture-apify-key", creditOnlyVerified: true } })!;
  expect(await hunt.find(wish, "santa", requestSignal(), SANTA_USER_ID)).toEqual([]);
  expect(await hunt.find(wish, "listing", requestSignal(), SANTA_USER_ID)).toEqual([]);
  expect(fetcher.mock.calls.map(([u]) => String(u)).filter((u) => u.includes("google-search-scraper"))).toEqual([]);
  expect((await db.query("select 1 from hosted_hunt_spend where provider = 'apify'")).rows).toHaveLength(0);
});

it("holds an uncertain charge and sends nothing for an expired funding receipt or missing Retake admission", async () => {
  const fetcher = vi.fn(async () => { throw new Error("Transport lost after dispatch"); });
  const current = policy();
  const hunt = createHostedHunt({ db, now: () => clock, fetcher: fetcher as typeof fetch,
    claude: { apiKey: "fixture-claude-key", policy: current, workspaceVerified: true } })!;
  expect(await hunt.find(wish, "photo", requestSignal(), SANTA_USER_ID, true)).toEqual([]);
  expect(await hunt.find(wish, "photo", requestSignal(), SANTA_USER_ID)).toEqual([]);
  current.funding.expiresAtMs = clock.getTime() - 1;
  expect(await hunt.find(wish, "santa", requestSignal(), SANTA_USER_ID)).toEqual([]);
  expect(fetcher).toHaveBeenCalledTimes(1);
  const { rows } = await db.query<{ usd: string }>("select usd from hosted_hunt_spend");
  expect(rows).toHaveLength(1);
  expect(Number(rows[0]?.usd)).toBeGreaterThan(1.25);
  expect(Number(rows[0]?.usd)).toBeLessThanOrEqual(1.5);
});

it("reserves the shared Apify budget for pinned shopping, accepts catalog detail and rejects payment-only rows", async () => {
  let used = 3.8;
  const fetcher = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.pathname === "/v2/users/me/limits") {
      return Response.json({ data: { monthlyUsageCycle: { startAt: cycleStart, endAt: cycleEnd },
        limits: { maxMonthlyUsageUsd: 5 }, current: { monthlyUsageUsd: used } } });
    }
    expect(url.pathname).toBe("/v2/actors/tGBnfJfiebEvrQbSl/run-sync-get-dataset-items");
    expect(url.searchParams.get("build")).toBe("0.1.9");
    expect(url.searchParams.get("forcePermissionLevel")).toBe("LIMITED_PERMISSIONS");
    expect(url.searchParams.get("maxTotalChargeUsd")).toBe("0.05");
    expect(url.searchParams.get("timeout")).toBe("90");
    expect(init?.redirect).toBe("error");
    expect(JSON.parse(String(init?.body))).toMatchObject({ queries: [wish], maxResultsPerQuery: 8, includeSellers: false, inlineImages: true });
    const productUrl = "https://www.google.com/search?ibp=oshop&prds=catalogid:123456&hl=en&gl=us&udm=28&utm_source=fixture";
    const row = { type: "product", title: wish, brand: "Leica", merchant: "Camera Shop", currency: "USD",
      price: 5995, productUrl, scrapedAt: clock.toISOString() };
    return Response.json([
      { ...row, merchant: "Used Camera Shop", price: 3995, condition: "Pre-owned", thumbnail: "data:image/svg+xml;base64,PHN2Zz4=" },
      { ...row, price: 99, priceText: "$99 monthly", merchantUrl: href + "?variant=monthly" },
      { ...row, merchantUrl: "https://www.google.com/url?q=fixture",
        thumbnail: "https://encrypted-tbn0.gstatic.com/shopping?q=tbn:fixture" },
    ]);
  });
  const apify = { token: "fixture-apify-key", creditOnlyVerified: true };
  const options = { db, now: () => clock, fetcher: fetcher as typeof fetch };
  expect(createHostedHunt({ ...options, apify })?.shopping).toBeUndefined();
  const shopping = createHostedHunt({ ...options, apify: { ...apify, shoppingEnabled: true } })?.shopping!;
  const results = await shopping.find(wish, requestSignal(), SANTA_USER_ID);
  expect(results).toHaveLength(2);
  expect(results).toMatchObject([{
    name: wish, merchant: "Camera Shop", price: { amount: 5995, currency: "USD" },
    url: "https://www.google.com/search?ibp=oshop&prds=catalogid%3A123456&hl=en&gl=us&udm=28",
    image: "https://encrypted-tbn0.gstatic.com/shopping?q=tbn:fixture", brand: "Leica", listedAt: clock.toISOString(),
  }, { merchant: "Used Camera Shop", price: { amount: 3995, currency: "USD" }, condition: "pre-owned", image: undefined }]);
  used = 3.98;
  expect(await shopping.find(wish, requestSignal(), SANTA_USER_ID)).toEqual([]);
  expect(fetcher).toHaveBeenCalledTimes(3);
  const { rows } = await db.query<{ usd: string; settled_at: Date | null }>(
    "select usd, settled_at from hosted_hunt_spend where provider = 'apify' and purpose = 'santa'",
  );
  expect(rows).toHaveLength(1);
  expect(Number(rows[0]?.usd)).toBe(0.05);
  expect(rows[0]?.settled_at).toBeTruthy();
});

it("asks the shopping provider for the club's finish on a color-specific golf wish", async () => {
  const fetcher = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    expect(JSON.parse(String(init?.body)).queries).toEqual(["black finish luxury golf club"]);
    return Response.json([]);
  });
  await readShoppingListings(fetcher as typeof fetch, "https://api.apify.com/v2", {}, "black luxury golf club", requestSignal(), () => clock);
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it("keeps a listing's inline thumbnail as its shared image and gives Retake the full-size image first", async () => {
  // Santa signs the shared image and has no fallback when an external one can't be read (Codex's 2026-12-03 review).
  const thumb = await sharp({ create: { width: 300, height: 300, channels: 3, background: "#2f5d2f" } }).webp().toBuffer();
  const inline = `data:image/webp;base64,${thumb.toString("base64")}`;
  const full = "https://cdn.shop.example/lego-bonsai-10281-front.jpg";
  const fetcher = vi.fn(async () => Response.json([{
    type: "product", title: "LEGO Bonsai Tree 10281", merchant: "Brick Shop", price: 49.99, currency: "USD",
    productUrl: "https://www.google.com/search?ibp=oshop&prds=catalogid%3A445566&hl=en&gl=us&udm=28",
    thumbnail: inline, images: [full], scrapedAt: clock.toISOString(),
  }]));
  const [listing] = await readShoppingListings(fetcher as typeof fetch, "https://api.apify.com/v2", {}, "LEGO Bonsai Tree 10281", requestSignal(), () => clock);
  expect(listing?.image).toBe(inline);
  expect(retakeImages(listing!)).toEqual([full, inline]);
  expect(retakeImages({ ...listing!, fullImage: undefined })).toEqual([inline]);
});

it("returns a checked retailer price through Santa even with the ordinary inference route off", async () => {
  const hostedHunt = createHostedHunt({ db, now: () => clock,
    fetcher: (async () => claudeReply()) as typeof fetch,
    claude: { apiKey: "fixture-claude-key", policy: policy(), workspaceVerified: true } })!;
  const seller = '<html><head><title>Leica Q3</title><script type="application/ld+json">' +
    '{"@type":"Product","name":"Leica Q3","offers":{"@type":"Offer","price":"5995.00","priceCurrency":"USD","availability":"https://schema.org/InStock"}}' +
    '</script></head><body><h1>Leica Q3</h1><p>USD 5,995.00</p><button>Add to cart</button></body></html>';
  const webFetch = (async (input: string | URL) => String(input) === href
    ? new Response(seller, { headers: { "content-type": "text/html" } })
    : new Response(null, { status: 404 })) as typeof fetch;
  const app = santaRoutes({ db, now: () => clock, hostedHunt, webFetch, jwtSecret: "synthetic-32-character-fixture-secret" });
  const response = await app.request("/price", { method: "POST", body: JSON.stringify({ items: [{ text: wish }] }) });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ items: [{ kind: "checked", priceCents: 599500, product: { url: href } }] });
});

it("serves the normalized public shopping thumbnail by a stable signed reference and expires its data", async () => {
  const jpeg = await sharp({ create: { width: 510, height: 400, channels: 3, background: "#171111" } }).jpeg().toBuffer();
  const inline = "data:image/jpeg;base64," + jpeg.toString("base64");
  const secret = "synthetic-santa-thumbnail-credential";
  const path = await storeShoppingThumbnail(inline, db, secret, clock);
  expect(path).toMatch(/^\/santa\/photo\//);
  const again = await storeShoppingThumbnail(inline, db, secret, new Date(clock.getTime() + 1000));
  expect(again).toBe(path);
  const token = path!.split("/").at(-1)!;
  const route = santaRoutes({ db, now: () => clock, jwtSecret: secret });
  const image = await route.request("/photo/" + token);
  expect(image.status).toBe(200);
  expect(image.headers.get("content-type")).toBe("image/webp");
  const bytes = Buffer.from(await image.arrayBuffer());
  expect(bytes.length).toBeLessThan(48 * 1024);
  expect(await sharp(bytes).metadata()).toMatchObject({ format: "webp", width: 448, height: 351 });
  expect(await readStoredShoppingPhoto(token, db, "different-secret", clock)).toBeUndefined();
  expect(await readStoredShoppingPhoto(token, db, secret, new Date("2027-02-01T00:00:00Z"))).toBeUndefined();
});

it("gives research the search's own result pages when the model answers in prose, books it as a wish search, and keeps it to its share (2026-12-09)", async () => {
  // Production 2026-12-09: research's exact-wish searches for a Rolex Daytona came back with 0 rows twice, since Haiku
  // answered in prose and only model-picked links were kept, so research opened nothing and found no price.
  let sent = "";
  const fetcher = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
    sent = String(init?.body);
    const reply = await claudeReply().json() as { content: { type: string; text?: string }[] };
    for (const block of reply.content) if (block.type === "text") block.text = "Authorized dealers list it near list price; the grey market asks more.";
    return Response.json(reply);
  });
  const hunt = createHostedHunt({ db, now: () => clock, fetcher: fetcher as typeof fetch,
    claude: { apiKey: "fixture-claude-key", policy: policy(), workspaceVerified: true } })!;
  const found = await hunt.find(wish, "research", requestSignal(), SANTA_USER_ID);
  expect(found.map((row) => row.url)).toEqual(expect.arrayContaining([href, "https://shop.example/alternative/1"]));
  expect(sent).toMatch(/this exact wish/);
  expect((await db.query<{ purpose: string }>("select purpose from hosted_hunt_spend")).rows.map((row) => row.purpose)).toEqual(["santa"]);
  // Its share of the day matches a listing search's, so Santa and Retake keep theirs.
  await db.query("delete from hosted_hunt_spend");
  await db.query("insert into hosted_hunt_spend(id, provider, purpose, started_at, cycle_start, usd, settled_at) values ($1, 'claude', 'photo', $2, $3, 1, $2)",
    [randomUUID(), clock.toISOString(), new Date(Date.UTC(clock.getUTCFullYear(), clock.getUTCMonth(), 1)).toISOString()]);
  fetcher.mockClear();
  expect(await hunt.find(wish, "research", requestSignal(), SANTA_USER_ID)).toEqual([]);
  expect(fetcher).not.toHaveBeenCalled();
});

describe("Amazon Nova web search backs up the Claude search (owner, 2026-12-09)", () => {
  const novaCredentials = async () => ({ accessKeyId: "AKIDFIXTURE", secretAccessKey: "fixture-secret" });
  const novaPage = "https://watches.example/daytona-116505";
  const novaReply = () => Response.json({
    output: { message: { content: [
      { toolUse: { name: "nova_grounding", toolUseId: "t1", type: "server_tool_use", input: { query: wish } } },
      { text: "- One retailer lists it at $5,995." },
      { citationsContent: { citations: [{ location: { web: { domain: "watches.example", url: novaPage } } }] } },
    ] } },
    usage: { inputTokens: 200, outputTokens: 100 },
  });
  const emptyClaude = async () => {
    const reply = await claudeReply().json() as { content: { type: string; text?: string; content?: unknown[] }[] };
    for (const block of reply.content) {
      if (block.type === "web_search_tool_result") block.content = [];
      if (block.type === "text") block.text = "I could not find a seller for that.";
    }
    return Response.json(reply);
  };
  const routed = (claude: () => Promise<Response> | Response) => vi.fn(async (input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    return url.hostname === "bedrock-runtime.us-east-1.amazonaws.com" ? novaReply() : claude();
  });
  const bedrockCalls = (fetcher: ReturnType<typeof routed>) =>
    fetcher.mock.calls.filter(([input]) => String(input instanceof Request ? input.url : input).includes("bedrock-runtime")).length;

  it("asks Nova when Claude's search finds nothing, returns Nova's cited pages and books Nova's real cost", async () => {
    const fetcher = routed(emptyClaude);
    const hunt = createHostedHunt({ db, now: () => clock, fetcher: fetcher as typeof fetch,
      claude: { apiKey: "fixture-claude-key", policy: policy(), workspaceVerified: true }, nova: { credentials: novaCredentials } })!;
    const found = await hunt.find(wish, "research", requestSignal(), SANTA_USER_ID);
    expect(found).toEqual([{ name: "watches.example: One retailer lists it at $5,995.", url: novaPage }]);
    const { rows } = await db.query<{ provider: string; purpose: string; usd: string }>("select provider, purpose, usd::text from hosted_hunt_spend order by provider");
    expect(rows.map(r => [r.provider, r.purpose])).toEqual([["claude", "santa"], ["nova", "santa"]]);
    expect(Number(rows[1]!.usd)).toBeCloseTo(0.03 + 200 * 0.33e-6 + 100 * 2.75e-6, 9);
  });

  it("leaves Nova alone when Claude found pages, and for photo and home searches", async () => {
    const fetcher = routed(claudeReply);
    const hunt = createHostedHunt({ db, now: () => clock, fetcher: fetcher as typeof fetch,
      claude: { apiKey: "fixture-claude-key", policy: policy(), workspaceVerified: true }, nova: { credentials: novaCredentials } })!;
    expect((await hunt.find(wish, "research", requestSignal(), SANTA_USER_ID)).map(r => r.url)).toContain(href);
    const empty = routed(emptyClaude);
    const quiet = createHostedHunt({ db, now: () => clock, fetcher: empty as typeof fetch,
      claude: { apiKey: "fixture-claude-key", policy: policy(), workspaceVerified: true }, nova: { credentials: novaCredentials } })!;
    await quiet.find(wish, "photo", requestSignal(), SANTA_USER_ID);
    await quiet.find("3 bedroom house for sale in Austin, Texas", "homes", requestSignal(), SANTA_USER_ID);
    expect(bedrockCalls(fetcher) + bedrockCalls(empty)).toBe(0);
  });

  it("searches with Nova alone when there is no Claude search, and stops at Nova's own daily cap", async () => {
    const fetcher = routed(() => { throw new Error("Claude is not configured"); });
    const hunt = createHostedHunt({ db, now: () => clock, fetcher: fetcher as typeof fetch, nova: { credentials: novaCredentials } })!;
    expect((await hunt.find(wish, "santa", requestSignal(), SANTA_USER_ID)).map(r => r.url)).toEqual([novaPage]);
    await db.query("insert into hosted_hunt_spend(id, provider, purpose, started_at, cycle_start, usd, settled_at) values ($1, 'nova', 'santa', $2, $3, 1.5, $2)",
      [randomUUID(), clock.toISOString(), cycleStart]);
    fetcher.mockClear();
    expect(await hunt.find(wish, "santa", requestSignal(), SANTA_USER_ID)).toEqual([]);
    expect(bedrockCalls(fetcher)).toBe(0);
  });
});
