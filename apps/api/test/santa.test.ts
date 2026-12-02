import { PGlite } from "@electric-sql/pglite";
import { HAIKU_MODEL } from "@dandelist/meta";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Shop hostnames resolve to a public documentation address, so no test touches real DNS.
vi.mock("node:dns/promises", async (importOriginal) => ({ ...(await importOriginal<object>()), lookup: async () => [{ address: "93.184.215.14", family: 4 }] }));
import { createApp } from "../src/app";
import { AI_CONSENT_VERSION } from "../src/consent";
import { migrate, type Db } from "../src/db";
import { SANTA_USER_ID, ensureSantaUser, type SantaDiscovery } from "../src/santa";
import { fixturePolicy } from "./fixture-app";
import matrix from "./fixtures/santa-matrix.json";

const clock = new Date("2026-12-05T12:00:00Z");
const SANTA = "https://santas-hit-list.pages.dev";
const LEICA = "https://www.shop.example/leica-q3";
const BERLIN = "https://berlin.example/gluehwein";
let db: Db;
let calls: Record<string, any>[];
let fetched: string[];
let modelReply: (body: Record<string, any>) => string;
let pages: Map<string, () => Response>;

/** A product page the strict seller reader accepts: one Offer, the name as the h1, and the price printed with its currency. */
const page = (name: string, price: string, currency: string, printed: string, sku?: string, image?: string, availability = "InStock") =>
  `<html><head><title>${name}</title><script type="application/ld+json">${JSON.stringify({
    "@type": "Product", name, sku, image, offers: { "@type": "Offer", price, priceCurrency: currency, availability: "https://schema.org/" + availability },
  })}</script></head><body><h1>${name}</h1><p>${printed}</p></body></html>`;
const html = (body: string) => new Response(body, { status: 200, headers: { "content-type": "text/html" } });
const fakeWeb = (async (url: string | URL) => {
  const u = String(url);
  fetched.push(u);
  if (pages.has(u)) return pages.get(u)!();
  if (u.startsWith("https://api.frankfurter.dev/")) return Response.json({ date: "2026-12-04", rates: { USD: 1.08 } });
  if (u === LEICA) return html(page("Leica Q3", "5995.00", "USD", "USD 5,995.00"));
  if (u === BERLIN) return html(page("Gluehwein Set", "49.90", "EUR", "€49.90"));
  return new Response("Not found", { status: 404 });
}) as unknown as typeof fetch;

function makeApp(withInference = true, santaDiscovery?: SantaDiscovery, creditOnly = true) {
  const policy = fixturePolicy(clock, { dailyUsd: 0.8, totalUsd: 120 });
  Object.assign(policy.funding, { paymentMethodOnFile: !creditOnly, workspaceMonthlyCapUsd: 25, keyExpiresAtMs: clock.getTime() + 86_400_000 });
  Object.assign(policy.limits, { monthlyUsd: 25, callUsd: 0.05 });
  return createApp({
    db,
    mailer: { sendCode: async () => {} },
    jwtSecret: "test-secret-that-is-at-least-32-chars-long",
    codePepper: "test-pepper-16-chars",
    now: () => clock,
    webOrigins: ["https://dandelist.knightaiav.com"],
    webFetch: fakeWeb,
    santaDiscovery,
    inference: withInference ? {
      apiKey: "synthetic-test-key", keyOrganizationVerified: true, policy,
      transport: {
        quote: () => 0.01,
        respond: async (body) => {
          calls.push(body);
          return { id: `msg_${calls.length}`, text: modelReply(body), citations: [], functionCalls: [], searchQueries: [], raw: {}, costUsd: 0.001,
            usage: { model: HAIKU_MODEL, inputTokens: 500, cachedInputTokens: 0, outputTokens: 100, searches: 0 } };
        },
      },
    } : undefined,
  });
}

type App = ReturnType<typeof makeApp>;
const post = (app: App, body: unknown, ip = "203.0.113.7") => app.request("/santa/price", {
  method: "POST", headers: { "Content-Type": "application/json", "X-Forwarded-For": ip, Origin: SANTA }, body: JSON.stringify(body),
});
async function priced(app: App, items: unknown[]) {
  const res = await post(app, { items });
  expect(res.status).toBe(200);
  return ((await res.json()) as { items: Record<string, unknown>[] }).items;
}

beforeEach(async () => {
  const pg = new PGlite();
  db = { query: (t, p) => pg.query(t, p) as never, exec: (s) => pg.exec(s) } as Db;
  await migrate(db);
  calls = [];
  fetched = [];
  pages = new Map();
  modelReply = () => JSON.stringify({ items: [{ name: "Leica Q3", estimateCents: 599500 }] });
});

describe("POST /santa/price", () => {
  it("(a) prices a seller link from the page itself, keeping the seller's currency and calling no model", async () => {
    const items = await priced(makeApp(), [{ url: LEICA }, { url: BERLIN }]);
    expect(items[0]).toEqual({ name: "Leica Q3", kind: "checked", priceCents: 599500, currency: "USD", source: "shop.example", checkedAt: clock.toISOString(),
      product: { url: LEICA, store: "shop.example" } });
    expect(items[1]).toEqual({ name: "Gluehwein Set", kind: "checked", priceCents: 4990, currency: "EUR", source: "berlin.example", checkedAt: clock.toISOString(),
      product: { url: BERLIN, store: "berlin.example" } });
    expect(fetched.some((url) => url.includes("frankfurter"))).toBe(false);
    expect(calls).toHaveLength(0);
  });

  it("(b) estimates a described gift with Claude and labels it an estimate", async () => {
    const items = await priced(makeApp(), [{ text: "the new leica compact camera" }]);
    expect(items).toEqual([{ name: "Leica Q3", kind: "estimate", priceCents: 599500, currency: "USD" }]);
    expect(calls).toHaveLength(1);
    expect(JSON.stringify(calls[0])).toContain("the new leica compact camera");
  });

  it("asks the model once for every described gift in a request, and keeps each answer in its place", async () => {
    modelReply = () => JSON.stringify({ items: [{ name: "Lego Titanic", estimateCents: 67999 }, { name: "", estimateCents: 0 }, { name: "Cashmere scarf", estimateCents: 12000 }] });
    const items = await priced(makeApp(), [{ text: "lego titanic" }, { url: LEICA }, { text: "world peace" }, { text: "a cashmere scarf" }]);
    expect(calls).toHaveLength(1);
    expect(items.map((i) => [i.name, i.kind, i.priceCents])).toEqual([
      ["Lego Titanic", "estimate", 67999], ["Leica Q3", "checked", 599500], ["world peace", "manual", null], ["Cashmere scarf", "estimate", 12000],
    ]);
  });

  it("(c) adds the gift for manual pricing when Santa's budget is spent", async () => {
    await ensureSantaUser(db);
    await db.query("insert into spend_ledger (user_id, model, kind, cost_usd, created_at) values ($1, $2, 'santa', 5, $3)", [SANTA_USER_ID, HAIKU_MODEL, clock.toISOString()]);
    const items = await priced(makeApp(), [{ text: "a red bicycle" }]);
    expect(items).toEqual([{ name: "a red bicycle", kind: "manual", priceCents: null, currency: "USD" }]);
    expect(calls).toHaveLength(0);
  });

  it("adds the gift for manual pricing when the model is unavailable or answers badly", async () => {
    expect(await priced(makeApp(false), [{ text: "a red bicycle" }])).toEqual([{ name: "a red bicycle", kind: "manual", priceCents: null, currency: "USD" }]);
    modelReply = () => { throw new Error("provider down"); };
    expect((await priced(makeApp(), [{ text: "a red bicycle" }]))[0]).toMatchObject({ kind: "manual", priceCents: null });
    modelReply = () => "not json";
    expect((await priced(makeApp(), [{ text: "a red bicycle" }]))[0]).toMatchObject({ kind: "manual", priceCents: null });
    modelReply = () => JSON.stringify({ items: [{ name: "Bike", estimateCents: -5 }] });
    expect((await priced(makeApp(), [{ text: "a red bicycle" }]))[0]).toMatchObject({ name: "a red bicycle", kind: "manual", priceCents: null });
  });

  it("(d) refuses more than ten gifts, and an empty list", async () => {
    const app = makeApp();
    expect((await post(app, { items: Array.from({ length: 11 }, (_, i) => ({ text: `gift ${i}` })) })).status).toBe(400);
    expect((await post(app, { items: [] })).status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it("(e) allows twenty pricing calls an hour from one address", async () => {
    const app = makeApp();
    for (let i = 0; i < 20; i++) expect((await post(app, { items: [{ url: LEICA }] })).status).toBe(200);
    expect((await post(app, { items: [{ url: LEICA }] })).status).toBe(429);
    expect((await post(app, { items: [{ url: LEICA }] }, "198.51.100.9")).status).toBe(200);
  });

  it("(f) refuses a description over 200 characters, a gift with neither or both parts, and an overlong link", async () => {
    const app = makeApp();
    expect((await post(app, { items: [{ text: "x".repeat(201) }] })).status).toBe(400);
    expect((await post(app, { items: [{}] })).status).toBe(400);
    expect((await post(app, { items: [{ text: "a", url: LEICA }] })).status).toBe(400);
    expect((await post(app, { items: [{ url: `https://shop.example/${"a".repeat(2050)}` }] })).status).toBe(400);
    expect((await priced(app, [{ text: "x".repeat(200) }]))[0]).toMatchObject({ kind: "estimate" });
  });

  it("(g) keeps an unreadable or blocked link as the shop's name with no price, never a made-up one", async () => {
    const items = await priced(makeApp(), [{ url: "https://www.nothing.example/thing" }, { url: "http://127.0.0.1/admin" }, { url: "not a link" }]);
    expect(items).toEqual([
      { name: "Pasted product link", kind: "manual", priceCents: null, currency: "USD", product: { url: "https://www.nothing.example/thing", store: "nothing.example" } },
      { name: "http://127.0.0.1/admin", kind: "manual", priceCents: null, currency: "USD" },
      { name: "not a link", kind: "manual", priceCents: null, currency: "USD" },
    ]);
    expect(fetched.some((u) => u.includes("127.0.0.1"))).toBe(false);
    expect(calls).toHaveLength(0);
  });

  it("does not fetch a shopping wrapper as a typed gift's retailer", async () => {
    const wrapper = "https://www.google.com/search?ibp=oshop&q=Polishing+Cloth";
    pages.set(wrapper, () => html(page("Polishing Cloth", "9", "USD", "USD 9.00")));
    const app = makeApp(true, { funding: "credit-only", find: async () => [{ name: "Polishing Cloth", urls: [wrapper] }] });
    modelReply = () => JSON.stringify({ items: [{ name: "Polishing Cloth", estimateCents: 0 }] });
    expect((await priced(app, [{ text: "Polishing Cloth" }]))[0]).toMatchObject({ kind: "manual", priceCents: null });
    expect(fetched).not.toContain(wrapper);
  });

  it("(h) spends only through Claude, on the Santa service account", async () => {
    await priced(makeApp(), [{ text: "a red bicycle" }]);
    const { rows } = await db.query<{ user_id: string; model: string; kind: string }>("select user_id, model, kind from spend_ledger");
    expect(rows).toEqual([{ user_id: SANTA_USER_ID, model: HAIKU_MODEL, kind: "santa" }]);
    expect(rows.every((r) => r.model.startsWith("claude-"))).toBe(true);
    expect(JSON.stringify(calls[0])).not.toMatch(/muse|llama|meta/i);
  });

  it("creates the Santa service account on first use, at the current AI consent version, and keeps it current", async () => {
    const account = async () => (await db.query<{ email: string; ai_consent_version: number }>("select email, ai_consent_version from users where id = $1", [SANTA_USER_ID])).rows;
    await priced(makeApp(), [{ url: LEICA }]);
    expect((await post(makeApp(), { items: [] })).status).toBe(400);
    expect(await account()).toEqual([]);
    await priced(makeApp(), [{ text: "a red bicycle" }]);
    expect(await account()).toEqual([{ email: "santa@hit-list.invalid", ai_consent_version: AI_CONSENT_VERSION }]);
    await db.query("update users set ai_consent_version = 1 where id = $1", [SANTA_USER_ID]);
    await priced(makeApp(), [{ text: "a red bicycle" }]);
    expect(await account()).toEqual([{ email: "santa@hit-list.invalid", ai_consent_version: AI_CONSENT_VERSION }]);
    expect(calls).toHaveLength(2);
  });

  it("replays all 15 typed cases through the shared retailer reader and delivers a signed product photo", async () => {
    const image = "https://cdn.shop.example/fixture.png";
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAIAAAACACAIAAABMXPacAAAAyElEQVR42u3RQQ0AAAjEsFODCfThGxnwaDIFa6Zah8UCAAAEAIAAABAAAAIAQAAACAAAAQAgAAAEAIAAABAAAAIAQAAACAAAAQAgAAAEAIAAABAAAAIAQAAACAAAAQAgAAAEAIAAABAAAAIAQAAACAAAAQAAwAUAAAQAgAAAEAAAAgBAAAAIAAABACAAAAQAgAAAEAAAAgBAAAAIAAABACAAAAQAgAAAEAAAAgBAAAAIAAABACAAAAQAgAAAEAAAAgBAAAAIwIcWnDmDWI32YI0AAAAASUVORK5CYII=", "base64");
    pages.set(image, () => new Response(new Uint8Array(png), { headers: { "Content-Type": "image/png" } }));
    const fixtures = new Map(matrix.typed.map(({ id, input }) => {
      const name = input + " Seller Edition";
      const url = "https://www.shop.example/products/" + id;
      pages.set(url, () => html(page(name, "29.95", "USD", "USD 29.95", id, image)));
      return [input, { name, urls: [url] }] as const;
    }));
    const find = vi.fn<SantaDiscovery["find"]>(async (texts) => texts.map((text) => fixtures.get(text) ?? null));
    const app = makeApp(true, { funding: "credit-only", find });
    const all = (await priced(app, matrix.typed.slice(0, 10).map(({ input }) => ({ text: input })))).concat(
      await priced(app, matrix.typed.slice(10).map(({ input }) => ({ text: input }))),
    );
    expect(find).toHaveBeenCalledTimes(2);
    expect(calls).toHaveLength(0);
    expect(all).toHaveLength(15);
    for (const [i, row] of all.entries()) {
      const { id, input } = matrix.typed[i]!;
      expect(row).toMatchObject({ name: input + " Seller Edition", kind: "checked", priceCents: 2995, source: "shop.example",
        checkedAt: clock.toISOString(), product: { url: fixtures.get(input)!.urls[0], store: "shop.example", sku: id, photo: expect.stringMatching(/^\/santa\/photo\//) } });
    }
    const reference = (all[0]!.product as { photo: string }).photo;
    const served = await app.request(reference, { headers: { Origin: SANTA } });
    expect(served.status).toBe(200);
    expect(served.headers.get("content-type")).toBe("image/png");
    expect(served.headers.get("access-control-allow-origin")).toBe(SANTA);
    expect(Buffer.from(await served.arrayBuffer())).toEqual(png);
    const readCount = fetched.length;
    expect((await app.request(reference + "invalid")).status).toBe(404);
    expect(fetched).toHaveLength(readCount);
  });

  it("replays 20 selected retailer URLs without trusting a blocked, unavailable or variant-ambiguous page", async () => {
    for (const { id, url } of matrix.links) {
      const name = "Synthetic exact offer " + id;
      pages.set(new URL(url).href, () => id === "L01" || id === "L02" ? new Response("Blocked", { status: 403 })
        : html(page(name, "42.00", "USD", +id.slice(1) % 2 === 0 ? "Price varies by selected size" : "USD 42.00", id, undefined,
          id === "L12" ? "OutOfStock" : "InStock")));
    }
    const app = makeApp(false);
    const all = (await priced(app, matrix.links.slice(0, 10).map(({ url }) => ({ url })))).concat(
      await priced(app, matrix.links.slice(10).map(({ url }) => ({ url }))),
    );
    expect(all).toHaveLength(20);
    for (const [i, row] of all.entries()) {
      const { id, url } = matrix.links[i]!;
      const checked = id !== "L01" && +id.slice(1) % 2 === 1;
      expect(row).toMatchObject({ kind: checked ? "checked" : "manual", priceCents: checked ? 4200 : null,
        product: { url: new URL(url).href } });
      if (!checked) expect(row).not.toHaveProperty("checkedAt");
    }
    expect(calls).toHaveLength(0);
    expect(fetched).toHaveLength(20);
  });

  it("preserves an exact product without a verified offer and rejects accessories, the wrong model and a tracking photo", async () => {
    const good = "https://www.shop.example/no-price";
    const wrong = "https://www.shop.example/wrong-model";
    const accessory = "https://www.shop.example/accessory";
    pages.set(good, () => html(page("Leica Q3 Camera", "5995.00", "USD", "Ask for pricing", "Q3", "https://img.shop.example/leica-q3.png")));
    pages.set(wrong, () => html(page("Sony WH-1000XM50", "25.00", "USD", "USD 25.00")));
    pages.set(accessory, () => html(page("Rolex Sky-Dweller Manual", "9.00", "USD", "USD 9.00")));
    modelReply = () => JSON.stringify({ items: [{ name: "Leica Q3", estimateCents: 599500 }, { name: "", estimateCents: 0 }, { name: "", estimateCents: 0 }] });
    const app = makeApp(true, { funding: "credit-only", find: async () => [
      { name: "Leica Q3 Camera", urls: [good] }, { name: "Sony WH-1000XM50", urls: [wrong] },
      { name: "Rolex Sky-Dweller Manual", urls: [accessory] },
    ] });
    const found = await priced(app, [{ text: "Leica Q3 Camera" }, { text: "Sony WH-1000XM5" }, { text: "Rolex Sky-Dweller" }]);
    expect(found[0]).toEqual({ kind: "estimate", name: "Leica Q3 Camera", priceCents: 599500, currency: "USD",
      product: { url: good, store: "shop.example", sku: "Q3", photo: expect.stringMatching(/^\/santa\/photo\//) } });
    expect(found.slice(1).map((row) => [row.kind, row.product])).toEqual([["manual", undefined], ["manual", undefined]]);
    expect(calls).toHaveLength(1);
    expect(fetched).not.toContain(accessory);
    expect((await app.request("/santa/photo/https%3A%2F%2Ftracker.example%2Fx.png")).status).toBe(404);
  });

  it("never uses an estimate model's URL, or calls discovery without credit-only admission", async () => {
    modelReply = () => JSON.stringify({ items: [{ name: "Leica Q3", estimateCents: 599500, urls: [LEICA] }] });
    const pricedWithoutDiscovery = await priced(makeApp(), [{ text: "Leica Q3" }]);
    expect(pricedWithoutDiscovery[0]).toMatchObject({ kind: "estimate", priceCents: 599500 });
    const find = vi.fn<SantaDiscovery["find"]>(async () => [{ name: "Leica Q3", urls: [LEICA] }]);
    expect((await priced(makeApp(true, { funding: "credit-only", find }, false), [{ text: "Leica Q3" }]))[0]).toMatchObject({ kind: "manual" });
    expect(find).not.toHaveBeenCalled();
    expect(calls).toHaveLength(1);
    expect(fetched).toEqual([]);
  });
});

describe("CORS for Santa's Hit List", () => {
  const preflight = (app: App, path: string, origin: string) => app.request(path, {
    method: "OPTIONS", headers: { Origin: origin, "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "content-type" },
  });

  it("lets the Santa site, its preview branches and local dev call /santa/price", async () => {
    const app = makeApp();
    for (const origin of [SANTA, "https://3f2a91c0.santas-hit-list.pages.dev", "http://localhost:5173"]) {
      expect((await preflight(app, "/santa/price", origin)).headers.get("access-control-allow-origin")).toBe(origin);
    }
    expect((await post(app, { items: [{ url: LEICA }] })).headers.get("access-control-allow-origin")).toBe(SANTA);
  });

  it("does not open the rest of the API, or /santa to other sites", async () => {
    const app = makeApp();
    expect((await preflight(app, "/me", SANTA)).headers.get("access-control-allow-origin")).toBeNull();
    for (const origin of ["https://evil.example", "https://santas-hit-list.pages.dev.evil.example", "https://evilsantas-hit-list.pages.dev"]) {
      expect((await preflight(app, "/santa/price", origin)).headers.get("access-control-allow-origin")).toBeNull();
    }
    expect((await preflight(app, "/me", "https://dandelist.knightaiav.com")).headers.get("access-control-allow-origin")).toBe("https://dandelist.knightaiav.com");
  });
});
