import { PGlite } from "@electric-sql/pglite";
import { HAIKU_MODEL } from "@dandelist/meta";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Shop hostnames resolve to a public documentation address, so no test touches real DNS.
vi.mock("node:dns/promises", async (importOriginal) => ({ ...(await importOriginal<object>()), lookup: async () => [{ address: "93.184.215.14", family: 4 }] }));
import { createApp } from "../src/app";
import { AI_CONSENT_VERSION } from "../src/consent";
import { migrate, type Db } from "../src/db";
import { SANTA_USER_ID, ensureSantaUser } from "../src/santa";
import { fixturePolicy } from "./fixture-app";

const clock = new Date("2026-12-05T12:00:00Z");
const SANTA = "https://santas-hit-list.pages.dev";
const LEICA = "https://www.shop.example/leica-q3";
const BERLIN = "https://berlin.example/gluehwein";
let db: Db;
let calls: Record<string, any>[];
let fetched: string[];
let modelReply: (body: Record<string, any>) => string;

/** A product page the strict seller reader accepts: one Offer, the name as the h1, and the price printed with its currency. */
const page = (name: string, price: string, currency: string, printed: string) =>
  `<html><head><title>${name}</title><script type="application/ld+json">{"@type":"Product","name":"${name}","offers":{"@type":"Offer","price":"${price}","priceCurrency":"${currency}","availability":"https://schema.org/InStock"}}</script></head><body><h1>${name}</h1><p>${printed}</p></body></html>`;
const html = (body: string) => new Response(body, { status: 200, headers: { "content-type": "text/html" } });
const fakeWeb = (async (url: string | URL) => {
  const u = String(url);
  fetched.push(u);
  if (u.startsWith("https://api.frankfurter.dev/")) return Response.json({ date: "2026-12-04", rates: { USD: 1.08 } });
  if (u === LEICA) return html(page("Leica Q3", "5995.00", "USD", "USD 5,995.00"));
  if (u === BERLIN) return html(page("Gluehwein Set", "49.90", "EUR", "€49.90"));
  return new Response("Not found", { status: 404 });
}) as unknown as typeof fetch;

function makeApp(withInference = true) {
  return createApp({
    db,
    mailer: { sendCode: async () => {} },
    jwtSecret: "test-secret-that-is-at-least-32-chars-long",
    codePepper: "test-pepper-16-chars",
    now: () => clock,
    webOrigins: ["https://dandelist.knightaiav.com"],
    webFetch: fakeWeb,
    inference: withInference ? {
      apiKey: "synthetic-test-key", keyOrganizationVerified: true, policy: fixturePolicy(clock),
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
  modelReply = () => JSON.stringify({ items: [{ name: "Leica Q3", estimateCents: 599500 }] });
});

describe("POST /santa/price", () => {
  it("(a) prices a seller link from the page itself, keeping the seller's currency and calling no model", async () => {
    const items = await priced(makeApp(), [{ url: LEICA }, { url: BERLIN }]);
    expect(items[0]).toEqual({ name: "Leica Q3", kind: "checked", priceCents: 599500, currency: "USD", source: "shop.example", checkedAt: clock.toISOString() });
    expect(items[1]).toEqual({ name: "Gluehwein Set", kind: "checked", priceCents: 4990, currency: "EUR", source: "berlin.example", checkedAt: clock.toISOString() });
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
      { name: "nothing.example", kind: "manual", priceCents: null, currency: "USD" },
      { name: "127.0.0.1", kind: "manual", priceCents: null, currency: "USD" },
      { name: "not a link", kind: "manual", priceCents: null, currency: "USD" },
    ]);
    expect(fetched.some((u) => u.includes("127.0.0.1"))).toBe(false);
    expect(calls).toHaveLength(0);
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
