import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { migrate, type Db } from "../src/db";
import { SANTA_USER_ID, santaRoutes, type SantaCandidateEvent } from "../src/santa";
import { santaProductMatches } from "../src/santa-retailer";
import { directSellerUrl, searchProduct, type SellerCandidate } from "../src/seller-candidates";
import { readStoredShoppingPhoto, storeShoppingThumbnail } from "../src/shopping-thumbnails";
import type { StructuredListing } from "../src/structured-shopping";

vi.mock("node:dns/promises", async (original) => ({
  ...(await original<object>()), lookup: async () => [{ address: "93.184.215.14", family: 4 }],
}));

vi.mock("../src/shopping-thumbnails", () => ({ storeShoppingThumbnail: vi.fn(), readStoredShoppingPhoto: vi.fn() }));

const tests = [
  ["firetruck toy", "DRIVEN by Battat Large Toy Fire Engine", "https://www.target.com/p/-/A-51121387", 34.99],
  ["black luxury golf club", "TaylorMade Qi35 Designer Series Driver", "https://www.dickssportinggoods.com/p/qi35-black-driver/fixture", 649.99],
  ["kids' dinosaur picture book", "How Do Dinosaurs Say Good Night?", "https://www.barnesandnoble.com/w/dinosaurs/1111829940?Title=Default+Title&ean=9780590316811", 19.99],
  ["Chanel No. 5", "N°5 Eau de Parfum Spray – 1.7 OZ", "https://www.chanel.com/us/fragrance/p/125430/n5-eau-de-parfum-spray/", 158],
  ["Rolex Sky-Dweller green dial", "Rolex Sky-Dweller watch – m336934-0001", "https://www.rolex.com/watches/sky-dweller/m336934-0001", null],
] as const;

const photo = "https://images.example/product-600.png";
const now = () => new Date("2026-12-03T03:00:00Z");
const secret = "synthetic-santa-fixture-secret-key";
const responseHtml = (source: string) => new Response(source, { headers: { "Content-Type": "text/html" } });
const offer = (url: string, price: number) =>
  ({ "@type": "Offer", price: price.toFixed(2), priceCurrency: "USD", availability: "https://schema.org/InStock", url });
const page = (name: string, selected: unknown, rendered: string, head = "") =>
  "<html><head>" + head + "<title>" + name + "</title><script type=\"application/ld+json\">" + JSON.stringify(selected) +
  "</script></head><body><h1>" + name + "</h1>" + rendered + "</body></html>";

let pg: PGlite, db: Db;
beforeAll(async () => {
  pg = new PGlite();
  db = { query: (sql, params) => pg.query(sql, params) as never, exec: sql => pg.exec(sql) };
  await migrate(db);
});
afterAll(async () => { await pg?.close(); });

describe("Santa retailer discovery", () => {
  it("replays the five synthetic wishes with named seller products and differentiated price proof", async () => {
    const [, fire, fireUrl, firePrice] = tests[0];
    const [, driver, clubUrl, clubPrice] = tests[1];
    const [, book, bookUrl, bookPrice] = tests[2];
    const [, perfume, perfumeUrl, perfumePrice] = tests[3];
    const [, watch, watchUrl] = tests[4];
    const edition = bookUrl.replace("Title=Default+Title&", "");
    const wrongEdition = edition.replace("9780590316811", "9780545153515");
    const primary = (name: string, url: string, price: number, extra = {}) =>
      ({ "@type": "Product", name, url, image: photo, offers: offer(url, price), ...extra });
    const noNamedOfferUrl = "https://fixture.example/driver-guide";
    const badClubUrl = "https://fixture.example/blue-driver";
    const pages = new Map<string, () => Response>([
      [fireUrl, () => responseHtml(page(fire, primary(fire, fireUrl, firePrice), "<p>USD 34.99</p><button>Add to cart</button>"))],
      [clubUrl, () => responseHtml(page(driver, primary(driver, clubUrl, clubPrice, { color: "Black", category: "Golf Clubs" }),
        "<p>USD 649.99</p><button>Add to cart</button>"))],
      [badClubUrl, () => responseHtml(page(driver, primary(driver, badClubUrl, 333, { color: "Blue", category: "Golf Clubs" }), "<p>USD 333.00</p>"))],
      [bookUrl, () => responseHtml(page(book, [{ "@type": "ProductGroup", name: book, hasVariant: [
        primary(book, wrongEdition, 7.99, { sku: "9780545153515", category: "Children's Picture Books" }),
        primary(book, edition, bookPrice, { sku: "9780590316811", category: "Children's Picture Books" }),
      ] }], "<p>USD 19.99</p>"))],
      [perfumeUrl, () => new Response(null, { status: 403 })],
      [watchUrl, () => responseHtml(page("Sky-Dweller Oyster, 42 mm", {
        "@type": "Product", name: watch, sku: "m336934-0001", brand: { name: "Rolex" }, image: photo,
        description: "The Oyster Perpetual Sky-Dweller features a mint green dial.",
      }, "<p>Contact a retailer</p>", '<link rel="canonical" href="' + watchUrl + '"><meta property="og:title" content="' + watch + '">'))],
    ]);
    const headings = new Map<string, SellerCandidate[]>(tests.map(([wish, name, url]) =>
      [wish, [{ name: name + " | Retailer product page", url }]]));
    headings.set(tests[1][0], [
      { name: "Golf driver headcover", url: noNamedOfferUrl },
      { name: driver, url: badClubUrl },
      { name: driver + " | Store page", url: clubUrl + "?utm_source=search" },
    ]);
    headings.set(tests[3][0], [{ name: "CHANEL fragrance page", url: perfumeUrl, searchProduct: searchProduct({
      name: perfume, brand: "CHANEL", url: perfumeUrl, image: photo, price: { amount: perfumePrice, currency: "USD" },
    }, perfumeUrl) }]);
    const reader = vi.fn(async (input: string | Request | URL) =>
      pages.get(String(input))?.() ?? new Response(null, { status: 404 }));
    const events: SantaCandidateEvent[] = [];
    const app = santaRoutes({ db, now, jwtSecret: secret, webFetch: reader as typeof fetch,
      hostedHunt: { find: async (wish) => headings.get(wish) ?? [] }, onCandidate: (event) => events.push(event) });
    const response = await app.request("/price", {
      method: "POST", body: JSON.stringify({ items: tests.map(([text]) => ({ text })) }),
    });
    expect(response.status).toBe(200);
    const { items } = (await response.json()) as { items: Record<string, unknown>[] };
    expect(items).toMatchObject([
      { name: fire, kind: "checked", priceCents: 3499, source: "target.com", product: { url: fireUrl, photo: expect.stringMatching(/^\/santa\/photo\//) } },
      { name: driver, kind: "checked", priceCents: 64999, product: { url: clubUrl, photo: expect.stringMatching(/^\/santa\/photo\//) } },
      { name: book, kind: "estimate", priceCents: 1999, product: { url: bookUrl, sku: "9780590316811", photo: expect.stringMatching(/^\/santa\/photo\//) } },
      { name: perfume, kind: "estimate", priceCents: 15800, product: { url: perfumeUrl, photo: expect.stringMatching(/^\/santa\/photo\//) } },
      { name: watch, kind: "manual", priceCents: null, product: { url: watchUrl, sku: "m336934-0001", photo: expect.stringMatching(/^\/santa\/photo\//) } },
    ]);
    for (const item of items.slice(2)) {
      expect(item).not.toHaveProperty("checkedAt");
      expect(item).not.toHaveProperty("source");
    }
    expect(reader.mock.calls.map(([url]) => String(url))).not.toContain(noNamedOfferUrl);
    expect(events).toEqual(expect.arrayContaining([
      { url: noNamedOfferUrl, reason: "identity_miss" },
      { url: badClubUrl, reason: "identity_miss", status: 200 },
      { url: clubUrl, reason: "verified", status: 200 },
      { url: bookUrl, reason: "no_verified_offer", status: 200 },
      { url: perfumeUrl, reason: "search_result_estimate", status: 403 },
    ]));
  });

  it("retains URL variant selectors and refuses unbound, organic-only or ambiguous product prices", () => {
    const url = "https://shop.example/item?sku=125430";
    expect(directSellerUrl(url + "&utm_source=search")).toBe(url);
    expect(directSellerUrl("https://www.google.co.uk/url?q=" + encodeURIComponent(url))).toBeUndefined();
    expect(searchProduct({ name: "Product", price: 25, currency: "USD" }, url)).toBeUndefined();
    expect(searchProduct({ name: "Product", url: url.replace("125430", "125431"), price: 25, currency: "USD" }, url)).toBeUndefined();
    expect(searchProduct({ name: "Product", url, offer: { amount: 25, currency: "USD", label: "per month" } }, url)?.price).toBeUndefined();
  });

  it("finds the five structured gifts, verifies one seller price and uses hosted discovery only for a thin result or a legacy client", async () => {
    const [, fire, fireUrl] = tests[0];
    const [, driver, clubUrl] = tests[1];
    const [, book, bookUrl] = tests[2];
    const [, perfume, perfumeUrl] = tests[3];
    const [, watch, watchUrl] = tests[4];
    const listedAt = "2026-12-03T02:59:00.000Z";
    const merchants = ["Target", "DICK'S Sporting Goods", "Barnes & Noble", "CHANEL", "Authorized Watch Dealer"];
    const blackDriver = driver.replace(" Driver", " Black Driver");
    const names = [fire, blackDriver, book, perfume, watch];
    const details: Partial<StructuredListing>[] = [
      {}, { brand: "TaylorMade" }, { description: "A richly illustrated picture book for young readers." },
      { brand: "CHANEL" }, { brand: "Rolex", description: "The watch features a mint green dial." },
    ];
    const byWish = new Map(tests.map(([wish, , url, amount], i): [string, StructuredListing] => [wish,
      { name: names[i]!, url, merchant: merchants[i]!, image: "https://encrypted-tbn0.gstatic.com/shopping?q=fixture", listedAt,
        price: { amount: amount ?? 18500, currency: "USD" }, ...details[i] },
    ]));
    const wrongVariantUrl = "https://retailer.example/blue-golf-driver";
    const accessoryUrl = "https://retailer.example/driver-headcover";
    const fallbackWish = "art supplies";
    const fallbackUrl = "https://retailer.example/art-supplies";
    const primary = (name: string, url: string, price: number) => responseHtml(page(name,
      { "@type": "Product", name, url, offers: offer(url, price) }, `<p>USD ${price.toFixed(2)}</p><button>Add to cart</button>`));
    const read = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url === fireUrl) return primary(fire, fireUrl, 32.99);
      if (url === fallbackUrl) return primary("Art supplies kit", fallbackUrl, 28);
      return new Response(null, { status: url === bookUrl ? 429 : 403 });
    });
    const shopping = { find: vi.fn(async (wish: string, _signal: AbortSignal, _userId: string) => {
      const listing = byWish.get(wish);
      if (!listing) return [];
      if (wish === tests[1][0]) return [
        { ...listing, name: driver + " Headcover", url: accessoryUrl },
        { ...listing, name: blackDriver.replace("Black", "Blue"), url: wrongVariantUrl },
        listing,
      ];
      return [listing];
    }) };
    const fallback = vi.fn(async (wish: string) => wish === fallbackWish ? [{ name: "Art supplies kit", url: fallbackUrl }] : []);
    const app = santaRoutes({ db, now, jwtSecret: secret, webFetch: read as typeof fetch, shopping, hostedHunt: { find: fallback } });
    const request = (path: string, descriptions: string[]) => app.request(path, { method: "POST",
      body: JSON.stringify({ items: descriptions.map((text) => ({ text })) }) });
    const res = await request("/price?listed=1", [...tests.map(([wish]) => wish), fallbackWish]);
    const { items } = (await res.json()) as { items: Record<string, unknown>[] };
    expect(res.status).toBe(200);
    expect(items[0]).toMatchObject({ name: fire, kind: "checked", priceCents: 3299, source: "target.com", checkedAt: now().toISOString(),
      product: { url: fireUrl, store: merchants[0], photo: expect.stringMatching(/^\/santa\/photo\//) } });
    expect(items.slice(1, 5)).toMatchObject([clubUrl, bookUrl, perfumeUrl, watchUrl].map((url, i) => ({
      name: names[i + 1], kind: "listed", merchant: merchants[i + 1], listedAt, priceCents: [64999, 1999, 15800, 1850000][i], currency: "USD",
      product: { url, store: merchants[i + 1], photo: expect.stringMatching(/^\/santa\/photo\//) },
    })));
    for (const result of items.slice(1, 5)) {
      expect(result).not.toHaveProperty("checkedAt");
      expect(result).not.toHaveProperty("source");
    }
    expect(items[5]).toMatchObject({ name: "Art supplies kit", kind: "checked", priceCents: 2800 });
    expect(fallback.mock.calls.map(([wish]) => wish)).toEqual([fallbackWish]);
    expect(shopping.find.mock.calls.map(([, , user]) => user)).toEqual(Array(6).fill(SANTA_USER_ID));
    expect(read.mock.calls.map(([url]) => url)).not.toContain(wrongVariantUrl);
    expect(read.mock.calls.map(([url]) => url)).not.toContain(accessoryUrl);
    const old = await request("/price", [tests[0][0]]);
    expect(await old.json()).toMatchObject({ items: [{ kind: "manual", name: tests[0][0] }] });
    expect(shopping.find).toHaveBeenCalledTimes(6);
    expect(fallback.mock.calls.map(([wish]) => wish)).toEqual([fallbackWish, tests[0][0]]);
  });

  it("does not substitute a similar model, brand, color, format or accessory", () => {
    expect(santaProductMatches("Sony WH-1000XM5", { name: "Sony WH-1000XM50" })).toBe(false);
    expect(santaProductMatches("Chanel No. 5", { name: "CHANEL N°19 Eau de Parfum Spray" })).toBe(false);
    expect(santaProductMatches("Rolex Sky-Dweller green dial", { name: "Rolex Sky-Dweller with green strap and blue dial" })).toBe(false);
    expect(santaProductMatches("firetruck toy", { name: "Ford fire truck", category: "Commercial trucks" })).toBe(false);
    expect(santaProductMatches("kids' dinosaur picture book", { name: "Dinosaur Guide", category: "Adult reference books" })).toBe(false);
    expect(santaProductMatches("black luxury golf club", { name: "Black TaylorMade Driver Headcover", category: "Golf Clubs" })).toBe(false);
    expect(santaProductMatches("firetruck toy", { name: "LEGO City Rides Fire Truck" }, "shopping")).toBe(true);
    expect(santaProductMatches("firetruck toy", { name: "LEGO City Fire Truck replacement wheel" }, "shopping")).toBe(false);
    expect(santaProductMatches("green firetruck toy", { name: "Green Toys Fire Truck", brand: "Green Toys" }, "shopping")).toBe(false);
  });

  it("uses real shopping details as links, chooses new over pre-owned, and keeps image lookup optional", async () => {
    const detail = (id: string) => `https://www.google.com/search?ibp=oshop&prds=catalogid%3A${id}`;
    const listedAt = now().toISOString();
    const used: StructuredListing = { name: "Green Toys Fire Truck", brand: "Green Toys", url: detail("12926117072443549972"),
      condition: "pre-owned", merchant: "eBay", price: { amount: 9.07, currency: "USD" }, listedAt };
    const fresh: StructuredListing = { name: "Fire Truck Green Toys", brand: "Green Toys", url: detail("4445082155935387366"),
      merchant: "Walmart", price: { amount: 18.69, currency: "USD" }, listedAt };
    const direct = { ...fresh, url: "https://www.walmart.com/ip/fire-truck-fixture/123456" };
    const inaccurate = { ...fresh, url: "https://www.google.com/search?q=firetruck", merchant: "General search" };
    const retake = vi.fn(async (name: string, _signal: AbortSignal, _sellerUrl?: string) => name === fresh.name ? photo : undefined);
    const directRead = vi.fn(async (_input: string | URL | Request) => new Response(null, { status: 404 }));
    const app = santaRoutes({ db, now, jwtSecret: secret, webFetch: directRead as typeof fetch, shoppingPhoto: retake,
      shopping: { find: async (wish) => wish.startsWith("A new") ? [used, direct] : [inaccurate, used, fresh] } });
    const response = await app.request("/price?listed=1", { method: "POST", body: JSON.stringify({ items: [
      { text: "firetruck toy" }, { text: "pre-owned firetruck toy" }, { text: "A new firetruck toy" },
    ] }) });
    const { items } = (await response.json()) as { items: Record<string, unknown>[] };
    expect(items[0]).toMatchObject({ kind: "listed", merchant: "Walmart", priceCents: 1869,
      product: { url: fresh.url, photo: expect.stringMatching(/^\/santa\/photo\//) } });
    expect(items[1]).toMatchObject({ kind: "listed", merchant: "eBay", priceCents: 907, condition: "pre-owned", product: { url: used.url } });
    expect(items[1]?.product).not.toHaveProperty("photo");
    expect(items[2]).toMatchObject({ kind: "listed", product: { url: direct.url, photo: expect.stringMatching(/^\/santa\/photo\//) } });
    expect(retake.mock.calls.map(([name]) => name)).toEqual(expect.arrayContaining([fresh.name, used.name]));
    expect(retake.mock.calls.map(([, , url]) => url).filter(Boolean)).toEqual([direct.url]);
    expect(directRead.mock.calls.map(([url]) => String(url))).toEqual([direct.url]);
  });

  it("stores a shopping thumbnail behind the signed photo route and keeps the listing if storage fails", async () => {
    const inline = "data:image/webp;base64,UklGRg==";
    const reference = "/santa/photo/test.token.secret";
    const scopedPath = "/photo/test.token.secret";
    const bytes = Buffer.from("fixture WebP response");
    vi.mocked(storeShoppingThumbnail).mockResolvedValueOnce(reference).mockRejectedValueOnce(new Error("storage unavailable"));
    vi.mocked(readStoredShoppingPhoto).mockResolvedValueOnce({ bytes, type: "image/webp", ttl: 60 });
    const thumbnail = { name: "DRIVEN Toy Fire Truck", merchant: "Target", image: inline, listedAt: now().toISOString(),
      url: "https://www.google.com/search?ibp=oshop&prds=catalogid%3A4445082155935387366", price: { amount: 34.99, currency: "USD" } };
    const app = santaRoutes({ db, now, jwtSecret: secret, shopping: { find: async () => [thumbnail] } });
    const add = async () => app.request("/price?listed=1", { method: "POST", body: JSON.stringify({ items: [{ text: "firetruck toy" }] }) });
    const priced = await (await add()).json();
    expect(priced).toMatchObject({ items: [{ kind: "listed", product: { photo: reference } }] });
    expect(JSON.stringify(priced)).not.toContain(inline);
    expect(storeShoppingThumbnail).toHaveBeenCalledWith(inline, db, secret, now());
    const image = await app.request(scopedPath);
    expect(readStoredShoppingPhoto).toHaveBeenCalledWith("test.token.secret", db, secret, now());
    expect(image.headers.get("Content-Type")).toBe("image/webp");
    expect(Buffer.from(await image.arrayBuffer())).toEqual(bytes);
    const failed = (await (await add()).json()) as { items: Record<string, unknown>[] };
    expect(failed.items[0]).toMatchObject({ kind: "listed", priceCents: 3499 });
    expect(failed.items[0]?.product).not.toHaveProperty("photo");
  });

  it("uses exact catalog subjects to qualify a named picture book without taking the catalog's price", async () => {
    const listedAt = now().toISOString();
    const titleUrl = (id: string) => "https://www.google.com/search?ibp=oshop&prds=catalogid%3A" + id;
    const wrong = { name: "Dinosaurs A Visual Encyclopedia 2nd Edition", merchant: "Target", listedAt,
      price: { amount: 12.41, currency: "USD" }, url: titleUrl("8805418828226601888") };
    const picture = { name: "Danny and the Dinosaur", merchant: "Christianbook.com", listedAt,
      price: { amount: 4.34, currency: "USD" }, url: titleUrl("3400838628283364092") };
    const read = vi.fn(async (input: string | URL | Request) => {
      const target = new URL(String(input));
      expect(target.origin + target.pathname).toBe("https://openlibrary.org/search.json");
      expect(target.searchParams.get("q")).toContain('title:"Danny and the Dinosaur"');
      return Response.json({ docs: [
        { title: wrong.name, subject: ["Dinosaurs", "Reference"] },
        { title: "Danny and the Dinosaur Go to Camp", subject: ["Illustrated children's books"] },
        { title: picture.name, subject: ["Dinosaurs", "Illustrated children's books"], price: 1.50 },
      ] });
    });
    const app = santaRoutes({ db, now, jwtSecret: secret, webFetch: read as typeof fetch,
      shopping: { find: async () => [wrong, picture] } });
    const response = await app.request("/price?listed=1", { method: "POST", body: JSON.stringify({ items: [
      { text: "kids' dinosaur picture book" },
    ] }) });
    expect(await response.json()).toMatchObject({
      items: [{ kind: "listed", name: picture.name, merchant: picture.merchant, priceCents: 434, product: { url: picture.url } }],
    });
    expect(read).toHaveBeenCalledTimes(1);
  });
});
