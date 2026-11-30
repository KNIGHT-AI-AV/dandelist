import { PGlite } from "@electric-sql/pglite";
import type { SellerLink, SellerLinkPreview } from "@dandelist/catalogue";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sellerOffer } from "../src/agent/tools";
import { createApp } from "../src/app";
import { migrate, type Db } from "../src/db";
import { signAccess, verifyAccess } from "../src/tokens";
import { accepted } from "./consent-helper";

vi.mock("node:dns/promises", () => ({ lookup: async () => [{ address: "93.184.216.34" }] }));

const fixture = readFileSync(new URL("./fixtures/seller-link-camera.html", import.meta.url), "utf8");
const cameraUrl = "https://merchant.example/camera";
const eur = fixture.replaceAll("USD", "EUR");
const html = (body: string) => new Response(body, { headers: { "content-type": "text/html" } });

describe("seller price evidence", () => {
  it("extracts the exact selected product, amount and currency", () => {
    expect(sellerOffer(fixture)).toEqual({
      name: "Field Camera 35 Black",
      amount: 249.95,
      currency: "USD",
    });
    expect(sellerOffer(eur)).toMatchObject({ currency: "EUR", amount: 249.95 });
  });

  it.each([
    ["aggregate offer", fixture.replace('"Offer"', '"AggregateOffer"')],
    ["multiple variants", fixture.replace('"sku":', '"hasVariant": [], "sku":')],
    ["variant selector", fixture.replace("<p>Price:", "<p>Choose a color.</p><p>Price:")],
    ["deposit", fixture.replace("<p>Price:", "<p>Refundable deposit.</p><p>Price:")],
    ["per person", fixture.replace("<p>Price:", "<p>Price:</p><p>Per person</p><p>Price:")],
    ["financing", fixture.replace("<p>Price:", "<p>4 interest-free payments</p><p>Price:")],
    ["bundle", fixture.replace("<p>Price:", "<p>Starter bundle</p><p>Price:")],
    ["price specification", fixture.replace('"priceCurrency":', '"priceSpecification": {"unitText":"month","price":249.95}, "priceCurrency":')],
    ["validity date", fixture.replace('"priceCurrency":', '"priceValidUntil": "2026-11-01", "priceCurrency":')],
    ["metadata only", fixture.replace("<p>Price: 249.95 USD</p>", "")],
    ["hidden price", fixture.replace("<p>Price:", "<p hidden>Price:")],
    ["ambiguous dollar", fixture.replace("249.95 USD", "$249.95")],
    ["conflicting currency", fixture.replace("249.95 USD</p>", "249.95 USD</p><p>249.95 CAD</p>")],
    ["different visible amount", fixture.replace("249.95 USD", "399.95 USD")],
    ["different visible product", fixture.replace("<h1>Field Camera 35 Black", "<h1>Field Camera 35 Red")],
    ["invalid amount", fixture.replace('"249.95"', '"249.95–399.95"')],
  ])("does not verify %s", (_case, page) => {
    expect(sellerOffer(page)).toBeUndefined();
  });
});

describe("manual wishlist seller link", () => {
  const secret = "local-fixture-test-signing-key-with-no-runtime-access";
  const wish = { name: "A spare camera", kind: "buy", upfrontCents: 30000 };
  const start = new Date("2026-11-29T19:00:00Z");
  let now: Date;
  let db: Db;
  let pg: PGlite;
  let app: ReturnType<typeof createApp>;
  let lastCode: string;
  const webFetch = vi.fn<typeof fetch>(async (input) => {
    const url = new URL(String(input));
    if (url.hostname === "api.frankfurter.dev") {
      const date = url.searchParams.get("base") === "EUR" ? "2026-11-27" : "2026-10-30";
      return Response.json({ date, rates: { USD: 1.2 } });
    }
    if (url.pathname === "/redirect") return new Response(null, { status: 302, headers: { location: cameraUrl } });
    if (url.pathname === "/private-redirect") return new Response(null, { status: 302, headers: { location: "http://localhost/" } });
    if (url.pathname === "/extended-port") return new Response(null, { status: 302, headers: { location: "https://merchant.example:1234/camera" } });
    if (url.pathname === "/unreadable") return new Response(null, { status: 429 });
    if (url.pathname === "/eur") return html(eur);
    if (url.pathname === "/gbp") return html(fixture.replaceAll("USD", "GBP"));
    return html(fixture);
  });

  beforeEach(async () => {
    now = start;
    webFetch.mockClear();
    pg = new PGlite();
    db = { query: (sql, params) => pg.query(sql, params) as never, exec: (sql) => pg.exec(sql) };
    await migrate(db);
    app = createApp({
      db, jwtSecret: secret, codePepper: "local-fixture-test-pepper",
      webOrigins: [], now: () => now, webFetch,
      mailer: { sendCode: async (_to, code) => { lastCode = code; } },
    });
  });

  afterEach(async () => { await pg.close(); });

  const call = (method: string, path: string, body?: unknown, token?: string) =>
    app.request(path, {
      method,
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: "Bearer " + token } : {}) },
      body: JSON.stringify(body),
    });
  const check = (url: string, token?: string) => call("POST", "/wishes/seller-link", { url }, token);
  const save = (body: unknown, token: string) => call("POST", "/wishes", body, token);
  type StoredWish = { id: string; details: { sellerLink: SellerLink } };
  const stored = async (token: string) => ((await (await call("GET", "/wishes", undefined, token)).json()) as { wishes: StoredWish[] }).wishes;
  const result = async (response: Response) => (await response.json()) as SellerLinkPreview;

  async function signIn(email: string, consent = true): Promise<string> {
    await call("POST", "/auth/email/start", { email });
    const response = await call("POST", "/auth/email/verify", { email, code: lastCode });
    const { accessToken: token } = (await response.json()) as { accessToken: string };
    return consent ? accepted(app, token) : token;
  }

  it("keeps preview read-only until confirmation, then saves exact source and the user's note without model spend", async () => {
    const token = await signIn("one@example.com");
    const url = "https://merchant.example/redirect";
    const preview = await result(await check(url, token));
    expect(preview).toMatchObject({
      url: cameraUrl,
      price: { checkedAt: start.toISOString(), source: { currency: "USD", price: 249.95, rate: 1, rateDate: "2026-11-29" }, upfrontCents: 24995 },
    });
    expect(await stored(token)).toEqual([]);
    const saved = await save({ ...wish, note: "  For road trips  ", sellerUrl: url, sellerConfirmation: preview.confirmation }, token);
    expect(saved.status).toBe(201);
    const list = await stored(token);
    expect(list).toEqual([expect.objectContaining({
      name: "Field Camera 35 Black", note: "For road trips", upfrontCents: 24995,
      details: { sellerLink: { url: cameraUrl, price: preview.price } },
    })]);
    expect(webFetch).toHaveBeenCalledTimes(2);
    expect((await db.query("select * from spend_ledger")).rows).toEqual([]);
    expect((await db.query("select * from entitlement_hunts")).rows).toEqual([]);

    // Notes and other detail writes retain the readback, while a new user amount returns the link to unverified.
    await call("PATCH", "/wishes/" + list[0]!.id, { details: { about: "Camera for trips" } }, token);
    expect((await stored(token))[0]!.details.sellerLink.price).toEqual(preview.price);
    await call("PATCH", "/wishes/" + list[0]!.id, { upfrontCents: 100, details: { sellerLink: { url, price: preview.price } } }, token);
    expect((await stored(token))[0]).toMatchObject({ upfrontCents: 100, details: { sellerLink: { url: cameraUrl } } });
    expect((await stored(token))[0]!.details.sellerLink.price).toBeUndefined();
  });

  it("preserves manual amount or no price, and never trusts client-authored source evidence", async () => {
    const token = await signIn("one@example.com");
    const url = "https://merchant.example/unreadable";
    expect(await (await check(url, token)).json()).toEqual({ url });
    expect((await save({ ...wish, sellerUrl: url, details: { sellerLink: { url, price: { status: "verified" } } } }, token)).status).toBe(201);
    expect((await save({ name: "No amount", kind: "buy", sellerUrl: url, noPriceYet: true }, token)).status).toBe(201);
    expect((await save({ name: "No link", kind: "buy", noPriceYet: true }, token)).status).toBe(201);
    expect(await stored(token)).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: wish.name, upfrontCents: 30000, details: { sellerLink: { url } } }),
      expect.objectContaining({ name: "No amount", upfrontCents: 0, details: { sellerLink: { url }, noPriceYet: true } }),
      expect.objectContaining({ name: "No link", upfrontCents: 0, details: { noPriceYet: true } }),
    ]));
    expect(webFetch).toHaveBeenCalledTimes(1);
  });

  it("retains the original currency with a dated conversion and refuses a stale rate", async () => {
    const token = await signIn("one@example.com");
    const preview = await (await check("https://merchant.example/eur", token)).json();
    expect(preview).toMatchObject({ price: { source: { currency: "EUR", price: 249.95, rate: 1.2, rateDate: "2026-11-27" }, upfrontCents: 29994 } });
    const stale = "https://merchant.example/gbp";
    expect(await (await check(stale, token)).json()).toEqual({ url: stale });
  });

  it("requires consent and uses the existing public-page protections and per-account limit", async () => {
    const notAccepted = await signIn("first@example.com", false);
    const owner = await signIn("second@example.com");
    expect((await check(cameraUrl)).status).toBe(401);
    expect((await check(cameraUrl, notAccepted)).status).toBe(403);
    expect((await check("file:///camera.html", owner)).status).toBe(400);
    const privateUrl = "http://localhost/camera";
    const redirect = "https://merchant.example/private-redirect";
    const extended = "https://merchant.example/extended-port";
    expect((await check(privateUrl, owner)).status).toBe(400);
    expect(await (await check(redirect, owner)).json()).toEqual({ url: redirect });
    expect(await (await check(extended, owner)).json()).toEqual({ url: extended });
    expect(webFetch.mock.calls.map(([url]) => String(url))).toEqual([redirect, extended]);
    for (let i = 0; i < 8; i++) expect((await check(cameraUrl, owner)).status).toBe(200);
    expect((await check(cameraUrl, owner)).status).toBe(429);
    expect((await check(cameraUrl, await signIn("third@example.com"))).status).toBe(200);
  });

  it("keeps confirmation bound to the original link, account, session and fresh check", async () => {
    const token = await signIn("one@example.com");
    const { confirmation } = await result(await check(cameraUrl, token));
    const confirmed = { ...wish, sellerUrl: cameraUrl, sellerConfirmation: confirmation };
    expect((await save({ ...confirmed, sellerUrl: "https://merchant.example/other" }, token)).status).toBe(400);
    expect((await save(confirmed, await signIn("two@example.com"))).status).toBe(400);
    expect((await save(confirmed, await signIn("one@example.com"))).status).toBe(400);
    const session = await verifyAccess(secret, token, Math.floor(start.getTime() / 1000));
    now = new Date(start.getTime() + 16 * 60_000);
    const refreshed = await signAccess(secret, session.userId, session.sessionId, Math.floor(now.getTime() / 1000));
    expect((await save(confirmed, refreshed)).status).toBe(400);
    expect(await stored(refreshed)).toEqual([]);
  });
});
