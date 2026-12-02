import { PGlite } from "@electric-sql/pglite";
import type { SellerLink, SellerLinkPreview } from "@dandelist/catalogue";
import { readFileSync } from "node:fs";
import { PNG } from "pngjs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sellerOffer, sellerProduct } from "../src/agent/tools";
import { createApp } from "../src/app";
import { migrate, type Db } from "../src/db";
import { signAccess, verifyAccess } from "../src/tokens";
import { accepted } from "./consent-helper";

vi.mock("node:dns/promises", () => ({ lookup: async () => [{ address: "93.184.216.34" }] }));

const fixture = readFileSync(new URL("./fixtures/seller-link-camera.html", import.meta.url), "utf8");
const scoped = readFileSync(new URL("./fixtures/seller-link-scoped-microdata.html", import.meta.url), "utf8");
const cameraUrl = "https://merchant.example/camera";
const scopedUrl = new URL("https://www.merchant.example/product/4864");
const photoUrl = "https://merchant.example/photos/field-camera-35-black.jpg";
const eur = fixture.replaceAll("USD", "EUR");
const html = (body: string) => new Response(body, { headers: { "content-type": "text/html" } });

describe("seller price evidence", () => {
  it("extracts the exact selected product, amount and currency", () => {
    expect(sellerOffer(fixture)).toEqual({
      name: "Field Camera 35 Black",
      amount: 249.95,
      currency: "USD",
      sku: "FC35-B",
      image: "/photos/field-camera-35-black.jpg",
    });
    expect(sellerOffer(eur)).toMatchObject({ currency: "EUR", amount: 249.95 });
  });

  it("matches a visible price with explicit currency in its own markup for an in-stock exact SKU", () => {
    expect(sellerOffer(scoped, undefined, scopedUrl)).toMatchObject({ name: "Bench Board 2040", sku: "4864", amount: 4, currency: "USD" });
  });

  const appleUrl = new URL("https://www.apple.com/shop/product/mlh74am/a/polishing-cloth");
  const cloth = { "@type": "Product", name: "Polishing Cloth", url: appleUrl.href, mainEntityOfPage: appleUrl.href,
    offers: [{ "@type": "Offer", price: 9, priceCurrency: "USD", sku: "MLH74AM/A" }] };
  const related = { "@type": "Product", name: "Display", url: "https://www.apple.com/displays" };
  const applePage = `<html><head><link rel="canonical" href="${appleUrl.href}">
    <script type="application/ld+json">${JSON.stringify([related, cloth])}</script></head><body>
    <noscript><h1 data-autom="productTitle">Polishing Cloth</h1>
    <div class="rf-pdp-currentprice">$9.00</div>
    <form id="product-details-form" method="post" action="/shop/pdpAddToBag/MLH74AM/A" data-part-number="MLH74AM/A">
      <input type="hidden" name="product" value="MLH74AM/A">
      <button type="submit" name="add-to-cart">Add to Bag</button>
    </form></noscript></body></html>`;

  it("matches the Apple Product in a mixed graph using the canonical page and the SKU-bound buy box", () => {
    expect(sellerOffer(applePage, undefined, appleUrl, true)).toEqual({
      name: "Polishing Cloth", sku: "MLH74AM/A", amount: 9, currency: "USD",
    });
  });

  it.each([
    ["a second record with the same product name", applePage.replace(JSON.stringify([related, cloth]), JSON.stringify([related, cloth, cloth]))],
    ["a different structured product URL", applePage.replace(JSON.stringify(cloth), JSON.stringify({ ...cloth, url: "https://www.apple.com/displays" }))],
    ["a variant group", applePage.replace(JSON.stringify([related, cloth]), JSON.stringify([{ ...related, "@type": "ProductGroup" }, cloth]))],
    ["a different rendered heading", applePage.replace('>Polishing Cloth</h1>', '>Cleaning Kit</h1>')],
    ["a disabled button", applePage.replace('<button type=', '<button disabled type=')],
    ["a mismatched form SKU", applePage.replace('value="MLH74AM/A"', 'value="OTHER-ITEM"')],
    ["a hidden price", applePage.replace('<div class="rf-pdp-currentprice">', '<div hidden class="rf-pdp-currentprice">')],
    ["a mismatched visible amount", applePage.replace("$9.00", "$19.00")],
    ["a second visible price", applePage.replace("$9.00</div>", '$9.00</div><div>$19.00</div>')],
    ["a confusing payment term", applePage.replace("</form>", "<p>Monthly payment</p></form>")],
    ["an explicit unavailable offer", applePage.replace('"sku":"MLH74AM/A"', '"sku":"MLH74AM/A","availability":"https://schema.org/OutOfStock"')],
  ])("refuses the Apple offer with %s", (_case, page) => {
    expect(sellerOffer(page, undefined, appleUrl, true)).toBeUndefined();
  });

  it("refuses an off-site Apple body and an unmatched Apple URL", () => {
    expect(sellerOffer(applePage, undefined, new URL("https://merchant.example/camera"), true)).toBeUndefined();
    expect(sellerProduct(applePage, new URL(appleUrl.href + "?variant=other"))).toBeUndefined();
  });

  it.each([
    ["a different offer URL", scoped.replace('"https://merchant.example/product/4864"', '"https://merchant.example/product/4865"')],
    ["an unavailable exact product", scoped.replace("schema.org/InStock", "schema.org/OutOfStock")],
    ["a contradictory rendered stock status", scoped.replace('itemprop="availability">in stock', 'itemprop="availability">sold out')],
    ["a missing visible SKU", scoped.replace("<span>4864</span>", "<span>4865</span>")],
    ["a mismatching rendered title", scoped.replace('mobile-title">Bench Board 2040', 'mobile-title">Other board')],
    ["a different price currency", scoped.replace('<meta itemprop="priceCurrency" content="USD">', '<meta itemprop="priceCurrency" content="CAD">')],
    ["an explicit competing currency", scoped.replace("<p>$4.00</p>", "<p>CAD 4.00</p>")],
    ["a different rendered amount", scoped.replace("        $4.00", "        $4.50")],
    ["a different machine amount", scoped.replace('<span itemprop="price" content="4">', '<span itemprop="price" content="7">')],
    ["a non-scalar Offer price", scoped.replace('"price": 4,', '"price": [4],')],
    ["hidden microdata", scoped.replace('<span itemprop="price"', '<span aria-hidden="true" itemprop="price"')],
    ["a deposit", scoped.replace("Additional versions", "Refundable deposit")],
    ["a starting price", scoped.replace("Additional versions", "Starting from $4.00")],
    ["a currency-coded range floor", scoped.replace("Additional versions", "Models from 4.00 USD")],
  ])("does not verify the scoped price with %s", (_case, page) => {
    expect(sellerOffer(page, undefined, scopedUrl)).toBeUndefined();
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
  let listing: string;
  let photoRedirect: boolean;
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
    if (url.href === scopedUrl.href) return html(scoped);
    if (url.href === photoUrl) return photoRedirect
      ? new Response(null, { status: 302, headers: { location: "https://images.example/new.png" } })
      : new Response(new Uint8Array(PNG.sync.write(new PNG({ width: 640, height: 640 }))), { headers: { "Content-Type": "image/png" } });
    return html(listing);
  });

  beforeEach(async () => {
    now = start;
    listing = fixture;
    photoRedirect = false;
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
    const response = await check(url, token);
    expect(response.status).toBe(200);
    const preview = await result(response);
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

  it("issues a local confirmation for the exact-price microdata evidence", async () => {
    const token = await signIn("one@example.com");
    const preview = await result(await check(scopedUrl.href, token));
    expect(preview.price).toMatchObject({ sku: "4864", upfrontCents: 400, source: { currency: "USD", price: 4 } });
    expect((await save({ ...wish, sellerUrl: scopedUrl.href, sellerConfirmation: preview.confirmation }, token)).status).toBe(201);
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

  it("checks a saved seller URL and atomically replaces only its confirmed price, without new AI or research", async () => {
    const token = await signIn("owner@example.com");
    const other = await signIn("other@example.com");
    const initial = await result(await check(cameraUrl, token));
    const created = await save({ ...wish, note: "For trips", sellerUrl: cameraUrl, sellerConfirmation: initial.confirmation }, token);
    expect(created.status).toBe(201);
    const [original] = await stored(token);
    const path = "/wishes/" + original!.id + "/seller-link";
    const newer = fixture.replaceAll("249.95", "239.95");
    now = new Date(start.getTime() + 60_000);
    for (const changed of [fixture.replace("FC35-B", "FC35-R"), eur, fixture.replace("<p>Price:", "<p>Deposit only.</p><p>Price:")]) {
      listing = changed;
      expect(await (await call("POST", path, undefined, token)).json()).toEqual({ url: cameraUrl });
      expect(await stored(token)).toEqual([original]);
    }
    listing = newer;
    expect((await call("POST", path, undefined, other)).status).toBe(404);
    expect((await call("POST", path, undefined, await signIn("unconsented@example.com", false))).status).toBe(403);
    const refreshed = await result(await call("POST", path, undefined, token));
    expect(refreshed.price).toMatchObject({ checkedAt: now.toISOString(), upfrontCents: 23995, sku: "FC35-B" });
    expect(await stored(token)).toEqual([original]);
    expect((await save({ ...wish, sellerUrl: cameraUrl, sellerConfirmation: refreshed.confirmation }, token)).status).toBe(400);
    expect((await call("PATCH", path, { confirmation: initial.confirmation }, token)).status).toBe(400);
    expect((await call("PATCH", path, { confirmation: refreshed.confirmation }, other)).status).toBe(400);
    expect((await call("PATCH", path, { confirmation: refreshed.confirmation }, token)).status).toBe(200);
    expect((await stored(token))[0]).toMatchObject({
      name: "Field Camera 35 Black", note: "For trips", upfrontCents: 23995, details: { sellerLink: { url: cameraUrl, price: refreshed.price } },
    });
    expect((await call("PATCH", path, { confirmation: refreshed.confirmation }, token)).status).toBe(409);
    expect((await db.query("select * from spend_ledger")).rows).toEqual([]);
    expect((await db.query("select * from entitlement_hunts")).rows).toEqual([]);
  });

  it("asks before replacing a manual amount and refuses a stale preview after an intervening edit", async () => {
    const token = await signIn("owner@example.com");
    expect((await save({ ...wish, sellerUrl: cameraUrl }, token)).status).toBe(201);
    const [original] = await stored(token);
    const base = "/wishes/" + original!.id;
    const pricePath = base + "/seller-link";
    const early = await result(await call("POST", pricePath, undefined, token));
    expect(early.price?.upfrontCents).toBe(24995);
    expect(await stored(token)).toEqual([original]);
    await call("PATCH", base, { upfrontCents: 33000 }, token);
    expect((await call("PATCH", pricePath, { confirmation: early.confirmation }, token)).status).toBe(409);
    expect((await stored(token))[0]).toMatchObject({ name: wish.name, upfrontCents: 33000, details: { sellerLink: { url: cameraUrl } } });
    const fresh = await result(await call("POST", pricePath, undefined, token));
    expect((await call("PATCH", pricePath, { confirmation: fresh.confirmation }, token)).status).toBe(200);
    expect((await stored(token))[0]).toMatchObject({ name: wish.name, upfrontCents: 24995, details: { sellerLink: { url: cameraUrl, price: fresh.price } } });
  });

  it("probes and stores a seller photo only after explicit selection, with no redirect substitution", async () => {
    const token = await signIn("owner@example.com");
    const preview = await result(await check(cameraUrl, token));
    expect(preview.photoCandidate).toBe(true);
    expect(preview.photoUrl).toBeUndefined();
    const input = { ...wish, sellerUrl: cameraUrl, sellerConfirmation: preview.confirmation };
    expect((await save(input, token)).status).toBe(201);
    expect(webFetch.mock.calls.map(([url]) => String(url))).toEqual([cameraUrl]);
    const selected = { ...input, includeSellerPhoto: true };
    photoRedirect = true;
    expect((await save(selected, token)).status).toBe(422);
    expect(webFetch.mock.calls.map(([url]) => String(url))).toEqual([cameraUrl, photoUrl]);
    photoRedirect = false;
    const saved = await save(selected, token);
    expect(saved.status).toBe(201);
    expect(await stored(token)).toEqual(expect.arrayContaining([
      expect.objectContaining({ details: { sellerLink: { url: cameraUrl, price: preview.price, photoUrl } } }),
      expect.objectContaining({ details: { sellerLink: { url: cameraUrl, price: preview.price } } }),
    ]));
    listing = fixture.replace("/photos/", "https://images.example/");
    expect((await result(await check(cameraUrl, token))).photoCandidate).toBeUndefined();
  });
});
