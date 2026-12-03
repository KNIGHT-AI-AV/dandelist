import { lookup as dnsLookup } from "node:dns";
import { lookup } from "node:dns/promises";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { Agent, fetch as undiciFetch } from "undici";

/**
 * The research agent's own tools. Pages are fetched by our server, never by the model, and their text is
 * returned as data. Only public http(s) hosts are reachable, so a page can't steer the agent into our network.
 */

const MAX_BYTES = 1_500_000;
const MAX_TEXT = 6000;
const TIMEOUT_MS = 8000;
// A browser-like agent string: many stores refuse unknown clients outright. One read per page, never a crawl.
export const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36";

type SellerProduct = { name: string; sku?: string; image?: string };
export type SellerLead = SellerProduct & {
  brand?: string;
  category?: string;
  color?: string;
  dialColor?: string;
  size?: string;
  description?: string;
  advertisedPrice?: { amount: number; currency: string };
};
export interface PageResult {
  ok: boolean;
  url: string;
  status: number;
  title: string;
  text: string;
  /** Prices the page states in structured data (JSON-LD offers or product meta tags), as written. */
  structuredPrices: MarkupPrice[];
  imageUrl?: string;
  /** Candidate product images the page offers, most trusted first (see pageImages). */
  images: string[];
  sellerProduct?: SellerProduct;
  sellerOffer?: SellerProduct & { amount: number; currency: string };
  error?: string;
}

export type Fetcher = typeof fetch;

// Every range that isn't globally routable unicast. BlockList also matches IPv4-mapped IPv6 forms
// (::ffff:127.0.0.1 and ::ffff:7f00:1) against the IPv4 rules.
const blocked = new BlockList();
for (const [net, bits] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24],
  ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
] as const) blocked.addSubnet(net, bits, "ipv4");
for (const [net, bits] of [
  ["::", 128], ["::1", 128], ["64:ff9b::", 96], ["64:ff9b:1::", 48], ["100::", 64], ["2001::", 23], ["2001:db8::", 32],
  ["2002::", 16], ["fc00::", 7], ["fe80::", 10], ["fec0::", 10], ["ff00::", 8],
] as const) blocked.addSubnet(net, bits, "ipv6");

export function privateIp(ip: string): boolean {
  const family = isIP(ip);
  if (!family) return true;
  return blocked.check(ip, family === 4 ? "ipv4" : "ipv6");
}

/** Throws unless the URL is http(s) on a public host. */
export async function assertPublicUrl(raw: string): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("Not a valid link");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("Only web links can be opened");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".internal")) throw new Error("That host is private");
  const addresses = isIP(host) ? [host] : (await lookup(host, { all: true })).map((a) => a.address);
  if (!addresses.length || addresses.some(privateIp)) throw new Error("That host is private");
  return url;
}

/**
 * Checks the addresses again at the moment of connecting, so a host that resolves to a public address for the
 * check and a private one for the request (DNS rebinding) still can't reach our network.
 */
const safeLookup: LookupFunction = (hostname, options, callback) => {
  dnsLookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err, "", 0);
    const list = addresses as unknown as { address: string; family: number }[];
    if (!list.length || list.some((a) => privateIp(a.address))) return callback(new Error("That host is private"), "", 0);
    if ((options as { all?: boolean }).all) return (callback as unknown as (e: null, a: typeof list) => void)(null, list);
    callback(null, list[0]!.address, list[0]!.family);
  });
};
const publicOnly = new Agent({ connect: { lookup: safeLookup } });
export const publicFetch: Fetcher = ((url: string | URL, init?: RequestInit) =>
  undiciFetch(url, { ...(init as object), dispatcher: publicOnly } as never)) as unknown as Fetcher;

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'", "#36": "$", euro: "€", pound: "£" };

export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|noscript|svg|template)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(br|\/p|\/div|\/li|\/h\d|\/tr)[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&(#?\w+);/g, (m, e: string) => ENTITIES[e.toLowerCase()] ?? (e.startsWith("#") ? String.fromCharCode(Number(e.slice(1))) || m : m))
    .replace(/[ \t\f\v\r]+/g, " ")
    .replace(/\n\s*/g, "\n")
    .replace(/\n{2,}/g, "\n")
    .trim();
}

function meta(html: string, prop: string): string | undefined {
  const re = new RegExp(`<meta[^>]+(?:property|name|itemprop)=["']${prop}["'][^>]*>`, "i");
  const tag = re.exec(html)?.[0];
  return tag ? /content=["']([^"']*)["']/i.exec(tag)?.[1] : undefined;
}

/** What a price in a page's product data pays for; see priceBasis. */
export type PriceBasis = "price" | "list" | "payment" | "charge" | "member" | "former";

export interface MarkupPrice {
  amount: number;
  currency?: string;
  /** What it pays for when that is not the thing itself, as priceBasis reads it. */
  basis?: Exclude<PriceBasis, "price">;
}

const amountOf = (v: unknown) => {
  const n = typeof v === "number" ? v : Number(String(v ?? "").replace(/[^0-9.]/g, ""));
  return Number.isFinite(n) && n > 0 ? n : 0;
};

/** UN/CEFACT codes for spans of time (month, year, week, day, hour): a price per one of them is a payment. */
const PER_TIME = /^(?:MON|ANN|WEE|DAY|HUR)$/i;
const PER_WORD = /\b(?:months?|monthly|mo|years?|yearly|annual|annum|weeks?|weekly|days?|daily|nights?|nightly|hours?|hourly|person|guest|pp)\b/i;

/**
 * What a price in a page's product data pays for (Codex R14, 09:00 batch). A payment towards the thing: per month,
 * year, night or person, an instalment or a deposit. A charge on top of it: delivery, a payment method's charge, an
 * activation or cleaning fee. A member-only price. A former, struck-through price. A list price or MSRP beside the
 * price paid. Or the price itself. An Offer's own price that its price specification calls a payment is a payment
 * too. A unit that measures the thing ("per 100 ml") leaves it the price.
 */
export function priceBasis(o: Record<string, unknown>): PriceBasis {
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  if (o.validForMemberTier !== undefined) return "member";
  if (/StrikethroughPrice$/i.test(str(o.priceType))) return "former";
  if ([o["@type"]].flat().some((t) => /(?:Delivery|Payment)ChargeSpecification$/i.test(str(t))) || /Fee$/i.test(str(o.priceComponentType))) return "charge";
  if (o.billingDuration !== undefined || o.billingIncrement !== undefined || o.billingStart !== undefined || o.priceComponentType !== undefined) return "payment";
  const ref = o.referenceQuantity && typeof o.referenceQuantity === "object" ? (o.referenceQuantity as Record<string, unknown>) : {};
  if ([o.unitCode, ref.unitCode].some((c) => PER_TIME.test(str(c))) || [o.unitText, ref.unitText].some((t) => PER_WORD.test(str(t)))) return "payment";
  if (/(?:ListPrice|MSRP|SRP)$/i.test(str(o.priceType))) return "list";
  const specs = [o.priceSpecification].flat().filter((s): s is Record<string, unknown> => !!s && typeof s === "object");
  const same = specs.filter((s) => amountOf(s.price) === amountOf(o.price));
  return same.length && same.every((s) => priceBasis(s) === "payment") ? "payment" : "price";
}

/**
 * Prices from JSON-LD and product meta tags, the price itself first, then list prices, then the rest, each with its
 * basis. Pages that state a price in markup are the easiest to verify.
 */
function* structuredObjects(html: string): Generator<Record<string, unknown>> {
  function* walk(node: unknown, depth: number): Generator<Record<string, unknown>> {
    if (!node || typeof node !== "object" || depth > 6) return;
    if (Array.isArray(node)) {
      for (const item of node) yield* walk(item, depth + 1);
      return;
    }
    const o = node as Record<string, unknown>;
    yield o;
    for (const value of Object.values(o)) yield* walk(value, depth + 1);
  }
  for (const m of html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    let data: unknown;
    try {
      data = JSON.parse(m[1]!);
    } catch {
      continue;
    }
    yield* walk(data, 0);
  }
}

export function structuredPrices(html: string): MarkupPrice[] {
  const out: MarkupPrice[] = [];
  const push = (amount: unknown, currency: unknown, basis: PriceBasis = "price") => {
    const n = amountOf(amount);
    if (n > 0) out.push({ amount: n, currency: typeof currency === "string" ? currency : undefined, ...(basis !== "price" ? { basis } : {}) });
  };
  for (const o of structuredObjects(html)) {
    if ("price" in o) push(o.price, o.priceCurrency, priceBasis(o));
    if ("lowPrice" in o) push(o.lowPrice, o.priceCurrency);
  }
  push(meta(html, "product:price:amount") ?? meta(html, "og:price:amount"), meta(html, "product:price:currency") ?? meta(html, "og:price:currency"));
  const rank = (p: MarkupPrice) => (!p.basis ? 0 : p.basis === "list" ? 1 : 2);
  return out.sort((a, b) => rank(a) - rank(b)).slice(0, 20);
}

const currencies = new Set(Intl.supportedValuesOf("currency"));
const PRICE_CONTEXT = /\b(?:deposit|installments?|instalments?|down payment|reservation fee|starting (?:at|from)|(?:prices?|priced) from|from\s+[$€£]\s*\d[\d.,]*|as low as|per\s+(?:person|guest|month|week|night|day|unit|seat)|monthly payment|\d+ (?:interest.free )?payments|members? (?:only|price)|trade.in|bundles?|(?:choose|select) (?:a |your )?(?:size|color|colour|variant))\b|\/\s*(?:mo|month|night|person|seat)\b/i;
const UNAVAILABLE = /\b(?:out of stock|sold out|discontinued|currently unavailable|no longer available|pre[- ]?order|back[- ]?order(?:ed)?|waitlist)\b/i;
const schemaTerm = (value: unknown, name: string) =>
  value === name || value === "https://schema.org/" + name || value === "http://schema.org/" + name;
const schemaType = (o: Record<string, unknown>, name: string) =>
  [o["@type"]].flat().some((t) => schemaTerm(t, name));
const plain = (s: string) => htmlToText(s).replace(/\p{Cf}/gu, "").replace(/\s+/g, " ").trim();
const decimalPrice = /^\d+(?:\.\d{1,3})?$/;
const matchesPrice = (amount: unknown, expected: number) => decimalPrice.test(String(amount ?? "")) && Number(amount) === expected;
const escapePattern = (value: string) => value.replace(/[.*+?^$(){}|[\]\\]/g, "\\$&");

function sameListing(raw: unknown, current: URL): boolean {
  if (typeof raw !== "string" || !URL.canParse(raw, current.href)) return false;
  const expected = new URL(raw, current);
  return !expected.username && !expected.password && !expected.hash &&
    expected.protocol === current.protocol &&
    expected.host.replace(/^www\./, "") === current.host.replace(/^www\./, "") &&
    expected.pathname.replace(/\/+$/, "") === current.pathname.replace(/\/+$/, "") && expected.search === current.search;
}

/** Some pages put the currency in the visible price element's own microdata instead of spelling it out beside the amount. */
function matchingPriceMicrodata(content: string, currency: string, amount: number, forms: ReadonlySet<string>, printed: RegExp): boolean {
  let price = false;
  let inStock = false;
  for (const opened of content.matchAll(/<(span|data)\b[^>]*>/gi)) {
    const tag = opened[0];
    const field = attr(tag, "itemprop");
    if (field !== "price" && field !== "availability") continue;
    const start = opened.index! + tag.length;
    const inner = content.slice(start, start + 512).split(new RegExp("</" + opened[1] + "\\s*>", "i"));
    if (inner.length < 2) return false;
    if (field === "availability") {
      if (!/^in stock$/i.test(plain(inner[0]!))) return false;
      inStock = true;
      continue;
    }
    if (!matchesPrice(attr(tag, "content") ?? attr(tag, "value"), amount)) return false;
    const currencies = Array.from(inner[0]!.matchAll(/<meta\b[^>]*>/gi), (meta) => meta[0])
      .filter((meta) => attr(meta, "itemprop") === "priceCurrency");
    if (currencies.length !== 1 || attr(currencies[0]!, "content") !== currency) return false;
    const shown = printed.exec(plain(inner[0]!));
    if (!shown || !forms.has((shown[1] ?? shown[2])!)) return false;
    price = true;
  }
  return price && inStock;
}

function sellerContent(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(head|nav|footer|script|style|noscript|template)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<([a-z][\w-]*)\b[^>]{0,2048}?(?:\shidden(?=\s|=|>)|\saria-hidden\s*=\s*["']true["']|\sstyle\s*=\s*["'][^"']{0,512}(?:display\s*:\s*none|visibility\s*:\s*hidden))[^>]*>[\s\S]*?<\/\1>/gi, " ");
}

/** Apple puts the complete accessible buy box for these US storefront pages inside a noscript block. */
function appleListingContent(html: string, pageUrl?: URL): string | undefined {
  if (pageUrl?.origin !== "https://www.apple.com" || pageUrl.search || pageUrl.hash ||
      !/^\/shop\/product\/[\w-]+\/[\w-]+\/[\w-]+\/?$/i.test(pageUrl.pathname)) return;
  const canonical = Array.from(html.matchAll(/<link\b[^>]*>/gi), ([tag]) => tag)
    .filter((tag) => attr(tag, "rel")?.toLowerCase() === "canonical");
  if (canonical.length !== 1 || !sameListing(attr(canonical[0]!, "href"), pageUrl)) return;
  const boxes = Array.from(html.matchAll(/<noscript\b[^>]*>([\s\S]*?)<\/noscript>/gi), (match) => sellerContent(match[1]!))
    .filter((box) => Array.from(box.matchAll(/<h1\b[^>]*>/gi), ([tag]) => tag)
      .some((tag) => attr(tag, "data-autom") === "productTitle"));
  return boxes.length === 1 ? boxes[0] : undefined;
}

function sellerRecord(html: string, pageUrl?: URL) {
  const appleContent = appleListingContent(html, pageUrl);
  const content = appleContent ?? sellerContent(html);
  const headings = Array.from(content.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi), (m) => plain(m[1]!).toLowerCase());
  const heading = headings[0];
  if (!heading || headings.some((name) => name !== heading)) return;
  let product: Record<string, unknown> | undefined;
  let productCount = 0;
  for (const node of structuredObjects(html)) {
    if (schemaType(node, "ProductGroup")) return;
    if (!schemaType(node, "Product")) continue;
    productCount += 1;
    if (typeof node.name !== "string" || plain(node.name).toLowerCase() !== heading) continue;
    if (product) return;
    product = node;
  }
  if (!product || ["hasVariant", "isVariantOf", "inProductGroupWithID", "variesBy"].some((key) => key in product)) return;
  const matchesPage = !!pageUrl && sameListing(product.url, pageUrl);
  if ((pageUrl && product.url !== undefined && !matchesPage) || (productCount > 1 && !matchesPage)) return;
  const name = plain(product.name as string);
  if (name.length > 200) return;
  const [offer, ...otherOffers] = [product.offers].flat() as (Record<string, unknown> | null | undefined)[];
  const rawSku = product.sku ?? (appleContent && !otherOffers.length && offer && schemaType(offer, "Offer") ? offer.sku : undefined);
  const sku = typeof rawSku === "string" ? plain(rawSku) : Number.isSafeInteger(rawSku) ? String(rawSku) : "";
  const [image, ...otherImages] = [product.image].flat();
  const identity: SellerProduct = { name, ...(sku && sku.length <= 100 ? { sku } : {}),
    ...(typeof image === "string" && image.length <= 2048 && !otherImages.length ? { image } : {}) };
  return { product, identity, content, appleStore: appleContent !== undefined, offer: otherOffers.length ? undefined : offer };
}

/** A product can show its identity and picture while its price is unavailable or ambiguous. */
export const sellerProduct = (html: string, pageUrl?: URL): SellerProduct | undefined => sellerRecord(html, pageUrl)?.identity;

const productLabel = (value: unknown, max: number) => typeof value === "string" ? plain(value).slice(0, max) || undefined : undefined;
const labelKey = (value: string) => plain(value).toLowerCase().normalize("NFKD").replace(/[^a-z0-9]/g, "");
const objectOf = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

/** The Barnes & Noble edition ID selects the product; their default-title parameter is presentation only. */
function sameSelectedListing(raw: unknown, page: URL): boolean {
  if (sameListing(raw, page)) return true;
  if (page.hostname !== "www.barnesandnoble.com" || typeof raw !== "string" || !URL.canParse(raw, page.href)) return false;
  const a = new URL(raw, page), b = new URL(page.href);
  for (const link of [a, b]) if (link.searchParams.get("Title") === "Default Title") link.searchParams.delete("Title");
  return /^\d{13}$/.test(b.searchParams.get("ean") ?? "") && sameListing(a.href, b);
}

function canonicalForProduct(html: string, page: URL): boolean {
  const canonicals = Array.from(html.matchAll(/<link\b[^>]*>/gi), ([tag]) => tag)
    .filter((tag) => attr(tag, "rel")?.toLowerCase() === "canonical");
  if (canonicals.length !== 1) return false;
  const href = attr(canonicals[0]!, "href");
  if (sameListing(href, page)) return true;
  // Target may spell the same catalog number with or without the descriptive slug.
  if (!href || page.hostname !== "www.target.com" || !URL.canParse(href, page.href)) return false;
  const canonical = new URL(href, page);
  const targetId = /^\/p\/(?:[^/]+\/)?-\/A-(\d+)\/?$/i;
  const id = targetId.exec(page.pathname)?.[1];
  return !!id && canonical.origin === page.origin && !canonical.search && !canonical.hash && !page.search &&
    targetId.exec(canonical.pathname)?.[1] === id;
}

function advertisedOffer(raw: unknown, page: URL): SellerLead["advertisedPrice"] {
  const [offer, ...others] = [raw].flat().map(objectOf);
  if (!offer || others.length || !schemaType(offer, "Offer") || schemaType(offer, "AggregateOffer") ||
      priceBasis(offer) !== "price" || offer.url !== undefined && !sameSelectedListing(offer.url, page) ||
      offer.availability !== undefined && !schemaTerm(offer.availability, "InStock") && !schemaTerm(offer.availability, "LimitedAvailability") ||
      ["includesObject", "eligibleQuantity", "priceValidUntil", "validFrom", "validThrough", "priceSpecification"].some((key) => key in offer) ||
      PRICE_CONTEXT.test(String(offer.description ?? ""))) return;
  const rawPrice = String(offer.price ?? "");
  const amount = Number(rawPrice), currency = String(offer.priceCurrency ?? "");
  if (decimalPrice.test(rawPrice) && amount > 0 && amount <= 10_000_000_000 && currencies.has(currency)) {
    return { amount, currency };
  }
}

/** Identify the seller's selected product for discovery. Markup prices here are estimates, not checked offers. */
export function sellerLead(html: string, page: URL, verifiedProduct?: SellerProduct): SellerLead | undefined {
  const content = sellerContent(html);
  const headings = new Set([...content.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi)]
    .map((match) => labelKey(match[1]!)).filter(Boolean));
  if (headings.size !== 1) return;
  const heading = headings.values().next().value;
  const canonical = canonicalForProduct(html, page);
  const ogTitle = productLabel(meta(html, "og:title"), 200);
  const matches = new Map<string, SellerLead>();
  for (const node of structuredObjects(html)) {
    if (!schemaType(node, "Product")) continue;
    const name = productLabel(node.name, 200);
    if (!name) continue;
    const sku = Number.isSafeInteger(node.sku) ? String(node.sku) : productLabel(node.sku, 100);
    const exactUrl = sameSelectedListing(node.url, page);
    // A canonical variant can omit Product.url. Its product and share names must agree on that exact page.
    const canonicalMatch = node.url === undefined && canonical && !!sku && !!ogTitle && labelKey(name) === labelKey(ogTitle);
    const known = node.url === undefined && name === verifiedProduct?.name && sku === verifiedProduct.sku;
    if (!exactUrl && !canonicalMatch && !known) continue;
    if (labelKey(name) !== heading && (!ogTitle || labelKey(ogTitle) !== labelKey(name))) continue;
    if (["hasVariant", "variesBy"].some((key) => key in node)) continue;
    const picture = [node.image].flat()[0];
    const image = productLabel(objectOf(picture)?.url ?? objectOf(picture)?.contentUrl ?? picture, 1000);
    const brand = productLabel(objectOf(node.brand)?.name ?? node.brand, 100);
    const category = productLabel(node.category, 140);
    const color = productLabel(node.color, 80);
    const size = productLabel(objectOf(node.size)?.name ?? node.size, 80);
    const description = productLabel(node.description, 650);
    const dial = [node.additionalProperty].flat().map(objectOf)
      .find((property) => /^dial(?:[ -]+colou?r)?$/i.test(String(property?.name ?? "")));
    const dialColor = productLabel(dial?.value, 60);
    const advertisedPrice = advertisedOffer(node.offers, page);
    const found = { name, sku, image, brand, category, color, size, description, dialColor, advertisedPrice };
    matches.set(JSON.stringify(found), found);
  }
  if (matches.size) return matches.size === 1 ? matches.values().next().value : undefined;
  // Some sellers omit JSON-LD on direct product pages. Their canonical product share card must agree with the visible title.
  if (canonical && ogTitle && heading === labelKey(ogTitle) && /^product$/i.test(meta(html, "og:type") ?? "")) {
    return { name: ogTitle, image: productLabel(meta(html, "og:image"), 1000) };
  }
}

/** An enabled, SKU-bound order form confirms this specific offer is orderable without submitting it. */
function appleOrderPrice(content: string, pageUrl: URL, sku: string, amount: number): boolean {
  if (!/^[\w-]+\/[\w-]+$/.test(sku) || !pageUrl.pathname.toLowerCase().startsWith("/shop/product/" + sku.toLowerCase() + "/")) return false;
  const prices = Array.from(content.matchAll(/(<div\b[^>]*>)\s*([^<]*)<\/div>/gi))
    .filter(([, tag]) => attr(tag!, "class")?.split(/\s+/).includes("rf-pdp-currentprice"));
  const printed = prices.length === 1 ? plain(prices[0]![2]!) : "";
  if (!printed.startsWith("$") || !matchesPrice(printed.slice(1), amount)) return false;
  const forms = Array.from(content.matchAll(/(<form\b[^>]*>)([\s\S]*?)<\/form>/gi))
    .filter(([, tag]) => attr(tag!, "id") === "product-details-form");
  if (forms.length !== 1) return false;
  const [, tag, body] = forms[0]!;
  if (attr(tag!, "method")?.toLowerCase() !== "post" || attr(tag!, "action") !== "/shop/pdpAddToBag/" + sku ||
      attr(tag!, "data-part-number") !== sku) return false;
  const fields = Array.from(body!.matchAll(/<input\b[^>]*>/gi), ([input]) => input).filter((input) => attr(input, "name") === "product");
  const buttons = Array.from(body!.matchAll(/(<button\b[^>]*>)([\s\S]*?)<\/button>/gi));
  const [button] = buttons;
  return fields.length === 1 && attr(fields[0]!, "type") === "hidden" && attr(fields[0]!, "value") === sku &&
    buttons.length === 1 && attr(button![1]!, "type") === "submit" && attr(button![1]!, "name") === "add-to-cart" &&
    !/\sdisabled(?:\s|=|>)|\saria-disabled\s*=\s*["']true["']/i.test(button![1]!) &&
    !/<fieldset\b[^>]*\sdisabled(?:\s|=|>)/i.test(body!) && plain(button![2]!) === "Add to Bag";
}

/** A single Product/Offer, an explicit currency, and a matching printed price. */
export function sellerOffer(html: string, prices = structuredPrices(html), pageUrl?: URL, requireInStock = false): PageResult["sellerOffer"] {
  const evidence = sellerRecord(html, pageUrl);
  if (!evidence) return;
  const { offer, product, identity, content, appleStore } = evidence;
  const { name, sku } = identity;
  if (!offer || !schemaType(offer, "Offer") || schemaType(offer, "AggregateOffer") || priceBasis(offer) !== "price") return;
  if (pageUrl && offer.url !== undefined && !sameListing(offer.url, pageUrl)) return;
  if (offer.availability !== undefined && !schemaTerm(offer.availability, "InStock") && !schemaTerm(offer.availability, "LimitedAvailability")) return;
  if (["includesObject", "eligibleQuantity", "priceValidUntil", "validFrom", "validThrough", "priceSpecification"].some((key) => key in offer)) return;
  const rawPrice = typeof offer.price === "number" || typeof offer.price === "string" ? String(offer.price) : "";
  const currency = typeof offer.priceCurrency === "string" ? offer.priceCurrency : "";
  const amount = Number(rawPrice);
  if (!decimalPrice.test(rawPrice) || amount <= 0 || amount > 10_000_000_000 || !currencies.has(currency)) return;
  if (!prices.length || prices.some((p) => p.basis !== undefined || p.amount !== amount || p.currency !== currency)) return;
  const text = htmlToText(content);
  const offerText = name + " " + String(offer.description ?? "");
  const fromPrice = new RegExp("\\bfrom\\s+(?:" + currency + "\\s*\\d|\\d[\\d.,]*\\s*" + currency + "\\b)", "i");
  if (PRICE_CONTEXT.test(text) || PRICE_CONTEXT.test(offerText) || fromPrice.test(text) || fromPrice.test(offerText)) return;
  // A bare dollar sign can be USD, CAD, AUD or another dollar. Require a currency identifier in seller text.
  const currencyLabel = currency === "USD" ? "(?:USD|US\\$)" : currency === "EUR" ? "(?:EUR|€)" : currency === "GBP" ? "(?:GBP|£)" : currency;
  const printed = (label: string) => new RegExp("^(?:price\\s*:?\\s*)?(?:" + label + "\\s*([\\d.,]+)|([\\d.,]+)\\s*" + label + ")$", "i");
  const shownPrice = printed(currencyLabel);
  const format = new Intl.NumberFormat("en-US", { maximumFractionDigits: 3 });
  const fixed = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 3 });
  const forms = new Set([rawPrice, String(amount), format.format(amount), fixed.format(amount), fixed.format(amount).replace(/,/g, "")]);
  const lines = text.split("\n").map((line) => line.trim());
  const statements = lines.map((line) => shownPrice.exec(line)).filter((line) => line !== null);
  const otherPrice = /^(?:price\s*:?\s*)?(?:[A-Z]{3}\s*[$€£]?\s*[\d.,]+|[$€£]\s*[\d.,]+|[\d.,]+\s*[A-Z]{3})$/i;
  if (appleStore) {
    if (!pageUrl || currency !== "USD" || !sku || offer.sku !== sku || !sameListing(product.url, pageUrl) ||
        !sameListing(product.mainEntityOfPage, pageUrl) || UNAVAILABLE.test(text)) return;
    const applePrice = printed("(?:USD|US\\$|\\$)");
    const renderedPrices = lines.filter((line) => otherPrice.test(line));
    if (!renderedPrices.every((line) => forms.has(applePrice.exec(line)?.slice(1).find(Boolean) ?? "")) ||
        !appleOrderPrice(content, pageUrl, sku, amount)) return;
    return { ...identity, amount, currency };
  }
  if (requireInStock && offer.availability === undefined) return;
  const standalone = statements.length && statements.every((m) => forms.has((m[1] ?? m[2])!)) &&
    !lines.some((line) => otherPrice.test(line) && !shownPrice.test(line)) && (!requireInStock || !UNAVAILABLE.test(text));
  if (!standalone) {
    // The fallback ties a rendered price to the exact listing and visible SKU, so unrelated page prices carry no weight.
    if (!pageUrl || !sameListing(offer.url, pageUrl) || !schemaTerm(offer.availability, "InStock") ||
        !sku || sku.length > 100 || !new RegExp("\\b(?:sku|product\\s+id)\\s*:?\\s*" + escapePattern(sku) + "(?![\\w.-])", "i").test(plain(content))) return;
    const explicitlyPriced = (line: string) => !/^(?:price\s*:?\s*)?\$\s*[\d.,]+$/i.test(line) && otherPrice.test(line);
    if (lines.some((line) => explicitlyPriced(line) && !forms.has(shownPrice.exec(line)?.slice(1).find(Boolean) ?? ""))) return;
    if (!matchingPriceMicrodata(content, currency, amount, forms, printed(currency === "USD" ? "(?:USD|US\\$|\\$)" : currencyLabel))) return;
  }

  return { ...identity, amount, currency };
}

const PRODUCT_CONNECTORS = new Set(["a", "an", "the", "in", "with", "for", "and"]);
const productTerms = (name: string) => (name.toLowerCase().normalize("NFKD").replace(/\p{M}/gu, "")
  .match(/[\p{L}\p{N}]+\+*/gu) ?? []).filter((word) => !PRODUCT_CONNECTORS.has(word));

/** Match the price and item together. Text elsewhere on the page can refer to another model or currency. */
export function matchesSellerOffer(offer: PageResult["sellerOffer"], amount: number, currency: string, wish: string, ...labels: string[]): boolean {
  if (!offer || offer.amount !== amount || offer.currency !== currency.toUpperCase()) return false;
  const listed = new Set(productTerms(offer.name));
  const requested = new Set(productTerms(wish));
  const sku = offer.sku?.toLowerCase();
  // An unexplained extra term can name the thing sold (a guide, a component or a different package).
  // Permit only an unbroken item identifier that the same Product record supplies explicitly.
  const identifier = sku && /^(?=.*\d)[a-z0-9]{3,32}$/.test(sku) ? sku : undefined;
  return requested.size > 0 && [...listed].every((term) => requested.has(term) || term === identifier) &&
    [...requested].every((term) => listed.has(term)) &&
    labels.map(productTerms).every((terms) => terms.length > 0 && terms.every((term) => listed.has(term)));
}

/**
 * Lets go of a response that won't be read. A body left unread on a socket the site then closes trips an assertion in
 * undici's parser, thrown from a socket event where nothing can catch it, so the whole process exits: a 307 from
 * mercedes-amg.com did it every time (2026-11-03), and with it every hunt in flight.
 */
export const drop = (res: Response) => res.body?.cancel().catch(() => undefined);

/**
 * GETs a public URL. Redirects are followed by hand so each hop is checked against the private-host rule.
 * Throws when the URL or a redirect points somewhere private.
 */
export async function safeGet(raw: string, fetcher: Fetcher, headers: Record<string, string>, timeoutMs = TIMEOUT_MS, checkUrl?: (url: URL) => boolean): Promise<{ res: Response; url: URL }> {
  let url = await assertPublicUrl(raw);
  let res: Response | undefined;
  for (let hop = 0; hop < 4; hop++) {
    if (checkUrl && !checkUrl(url)) throw new Error("Check the link");
    res = await fetcher(url, { redirect: "manual", signal: AbortSignal.timeout(timeoutMs), headers: { "User-Agent": UA, ...headers } });
    const next = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
    if (!next) break;
    await drop(res);
    url = await assertPublicUrl(new URL(next, url).toString());
  }
  if (!res) throw new Error("No response");
  return { res, url };
}

/** Reads a response body, stopping once it passes `max` bytes. */
export async function readCapped(res: Response, max: number): Promise<{ bytes: Buffer; truncated: boolean }> {
  const reader = res.body?.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      return { bytes: Buffer.concat(chunks), truncated: true };
    }
  }
  return { bytes: Buffer.concat(chunks), truncated: false };
}

const attr = (tag: string, name: string) => new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i").exec(tag)?.slice(1).find((v) => v !== undefined);
const decodeAttr = (v: string) => v.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").trim();

/** The largest candidate in a srcset, by its width or density descriptor. */
export function largestFromSrcset(srcset: string): string | undefined {
  let best: { url: string; size: number } | undefined;
  for (const part of srcset.split(/,\s+(?=\S)/)) {
    const [url, desc] = part.trim().split(/\s+/);
    if (!url) continue;
    const size = desc ? parseFloat(desc) * (desc.endsWith("x") ? 1000 : 1) : 1;
    if (!best || size > best.size) best = { url, size };
  }
  return best?.url;
}

/**
 * Product images a page offers, most trusted first: JSON-LD image arrays (often the full-size originals), the
 * share images (og:image, twitter:image), zoom and large variants in data attributes, and the largest srcset entry
 * of images whose alt text names the product. Returns absolute URLs.
 */
export function pageImages(html: string, base: URL | string, max = 12): string[] {
  const out: string[] = [];
  const add = (raw: unknown) => {
    if (typeof raw !== "string" || !raw.trim() || raw.trim().startsWith("data:")) return;
    try {
      const u = new URL(decodeAttr(raw), base);
      if ((u.protocol === "https:" || u.protocol === "http:") && !out.includes(u.toString())) out.push(u.toString());
    } catch {
      /* not a URL */
    }
  };
  for (const m of html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    let data: unknown;
    try {
      data = JSON.parse(m[1]!);
    } catch {
      continue;
    }
    const walk = (node: unknown, depth: number) => {
      if (!node || typeof node !== "object" || depth > 6) return;
      if (Array.isArray(node)) return node.forEach((n) => walk(n, depth + 1));
      const o = node as Record<string, unknown>;
      for (const key of ["image", "contentUrl", "thumbnailUrl"]) {
        const v = o[key];
        const list = Array.isArray(v) ? v : [v];
        for (const item of list) {
          if (typeof item === "string") add(item);
          else if (item && typeof item === "object") add((item as Record<string, unknown>).contentUrl ?? (item as Record<string, unknown>).url);
        }
      }
      for (const [k, v] of Object.entries(o)) if (k !== "image" && typeof v === "object") walk(v, depth + 1);
    };
    walk(data, 0);
  }
  for (const p of ["og:image:secure_url", "og:image", "og:image:url", "twitter:image", "twitter:image:src"]) add(meta(html, p));
  add(/<link[^>]+rel=["']image_src["'][^>]*>/i.exec(html)?.[0]?.match(/href=["']([^"']+)["']/i)?.[1]);
  // A gallery image counts only when its alt text names the product: two of the first words of the page's title.
  const title = htmlToText(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? "").toLowerCase().split(/\s[|–—-]\s/)[0] ?? "";
  const words = [...new Set(title.split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 2))].slice(0, 4);
  const names = (alt: string) => words.filter((w) => alt.includes(w)).length >= Math.min(2, words.length);
  for (const m of html.matchAll(/<(?:img|source)\b[^>]*>/gi)) {
    const tag = m[0];
    for (const name of ["data-zoom-image", "data-zoom", "data-zoom-src", "data-large", "data-large-image", "data-full", "data-old-hires", "data-hires"]) add(attr(tag, name));
    const dynamic = attr(tag, "data-a-dynamic-image");
    if (dynamic) {
      try {
        const sizes = JSON.parse(decodeAttr(dynamic)) as Record<string, [number, number]>;
        add(Object.entries(sizes).sort((a, b) => b[1][0] * b[1][1] - a[1][0] * a[1][1])[0]?.[0]);
      } catch {
        /* not JSON */
      }
    }
    const alt = (attr(tag, "alt") ?? "").toLowerCase();
    const srcset = attr(tag, "srcset") ?? attr(tag, "data-srcset");
    if (srcset && words.length && names(alt)) add(largestFromSrcset(decodeAttr(srcset)));
    if (out.length >= max) break;
  }
  return out.slice(0, max);
}

export async function getPage(raw: string, fetcher: Fetcher = publicFetch, sellerUrlAllowed?: (url: URL) => boolean, requireInStock = false): Promise<PageResult> {
  const empty = { ok: false, url: raw, status: 0, title: "", text: "", structuredPrices: [], images: [] };
  let url: URL;
  try {
    url = await assertPublicUrl(raw);
  } catch (e) {
    return { ...empty, error: (e as Error).message };
  }
  try {
    const got = await safeGet(url.toString(), fetcher, { Accept: "text/html,application/xhtml+xml,*/*;q=0.8", "Accept-Language": "en-US,en;q=0.9" }, TIMEOUT_MS, sellerUrlAllowed);
    const res = got.res;
    url = got.url;
    const type = res.headers.get("content-type") ?? "";
    if (!/html|text|json/i.test(type)) {
      await drop(res);
      return { ...empty, url: url.toString(), status: res.status, error: `Not a web page (${type || "unknown type"})` };
    }
    const { bytes, truncated } = await readCapped(res, MAX_BYTES);
    const html = new TextDecoder().decode(bytes);
    const title = htmlToText(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? "").slice(0, 200);
    const image = meta(html, "og:image");
    const prices = structuredPrices(html);
    const seller = (requireInStock || sellerUrlAllowed?.(url)) && res.ok && !truncated && /(?:text\/html|application\/xhtml\+xml)/i.test(type)
      ? sellerOffer(html, prices, url, requireInStock) : undefined;
    const product = requireInStock && res.ok && !truncated && /(?:text\/html|application\/xhtml\+xml)/i.test(type)
      ? seller ?? sellerProduct(html, url) : undefined;
    return {
      ok: res.ok,
      url: url.toString(),
      status: res.status,
      title,
      text: htmlToText(html).slice(0, MAX_TEXT),
      structuredPrices: prices,
      ...(seller ? { sellerOffer: seller } : {}),
      ...(product ? { sellerProduct: product } : {}),
      imageUrl: image ? new URL(image, url).toString() : undefined,
      images: res.ok ? pageImages(html, url) : [],
      error: res.ok ? undefined : `The page answered ${res.status}`,
    };
  } catch (e) {
    const msg = (e as Error).message;
    return { ...empty, url: url.toString(), error: (e as Error).name === "TimeoutError" ? "The page took too long" : msg === "That host is private" ? msg : "The page couldn't be opened" };
  }
}

/** Daily reference rates from the European Central Bank, via Frankfurter. */
export async function fxRate(from: string, to: string, fetcher: Fetcher = fetch): Promise<{ rate: number; date: string }> {
  const a = from.toUpperCase();
  const b = to.toUpperCase();
  if (a === b) return { rate: 1, date: new Date().toISOString().slice(0, 10) };
  if (!/^[A-Z]{3}$/.test(a) || !/^[A-Z]{3}$/.test(b)) throw new Error("Use three-letter currency codes");
  const res = await fetcher(`https://api.frankfurter.dev/v1/latest?base=${a}&symbols=${b}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) {
    await drop(res);
    throw new Error(`No rate for ${a} to ${b}`);
  }
  const body = (await res.json()) as { date: string; rates: Record<string, number> };
  const rate = body.rates[b];
  if (!rate) throw new Error(`No rate for ${a} to ${b}`);
  return { rate, date: body.date };
}

/** Words in shop names that say nothing about who the shop is. */
const GENERIC_WORDS = new Set([
  "the", "and", "of", "official", "store", "shop", "shops", "online", "inc", "llc", "ltd", "co", "company", "corp", "group", "usa", "us", "uk", "eu",
  "camera", "cameras", "photo", "video", "audio", "airline", "airlines", "air", "airways", "hotel", "hotels", "resort", "travel", "direct", "international", "com",
]);
/** Second-level labels under a country code, as in example.co.uk. */
const SECOND_LEVEL = new Set(["co", "com", "org", "net", "gov", "ac"]);
/** Bits a shop's own domain may add around its name: flytap, onepeloton, leicacamerausa, store.hermanmiller. */
const AFFIXES = ["official", "online", "global", "direct", "store", "shop", "buy", "get", "fly", "one", "the", "app", "usa", "my", "go", "us", "uk", "hq"];

/** True when the fragment is made only of filler words: affixes and the generic words above. */
function filler(fragment: string): boolean {
  let rest = fragment;
  for (let changed = true; rest && changed; ) {
    changed = false;
    for (const w of [...AFFIXES, ...GENERIC_WORDS]) {
      if (rest.startsWith(w)) (rest = rest.slice(w.length)), (changed = true);
      else if (rest.endsWith(w)) (rest = rest.slice(0, -w.length)), (changed = true);
    }
  }
  return rest === "";
}

/**
 * True when a page's host belongs to the seller: leica-camera.com for "Leica Camera", bhphotovideo.com for "B&H",
 * flytap.com for "TAP Air Portugal", dwr.com for "Design Within Reach". The seller's name (or its initials) has to
 * account for the whole site name, apart from filler like "fly", "store" or "usa". So a price on anyone else's
 * page, such as a blog whose name merely shares a word with the seller, can't count as checked with that seller.
 */
export function sellerOwnsHost(seller: string, url: string): boolean {
  let labels: string[];
  try {
    labels = new URL(url).hostname.toLowerCase().replace(/^www\d*\./, "").split(".");
  } catch {
    return false;
  }
  if (isIP(labels.join(".")) || labels.length < 2) return false;
  const tld = labels.length > 2 && labels.at(-1)!.length === 2 && SECOND_LEVEL.has(labels.at(-2)!) ? 2 : 1;
  const site = labels.slice(0, -tld).join("").replace(/[^a-z0-9]/g, "");
  const tokens = seller.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").split(/[^a-z0-9]+/).filter(Boolean);
  if (!site || !tokens.length) return false;
  const compact = tokens.join("");
  const initials = tokens.length >= 2 ? tokens.map((t) => t[0]).join("") : "";
  const pieces = [...new Set([compact, initials, ...tokens.filter((t) => t.length >= 2)])].filter(Boolean).sort((a, b) => b.length - a.length);
  let rest = site;
  let named = false;
  for (const p of pieces) {
    if (!rest.includes(p)) continue;
    rest = rest.split(p).join("|");
    if (!GENERIC_WORDS.has(p)) named = true;
  }
  return named && rest.split("|").every(filler);
}

/** Words in an option's label that don't say which thing it is. */
const DESCRIPTIVE_WORDS = new Set([
  "new", "used", "with", "from", "for", "body", "only", "kit", "bundle", "package", "edition", "black", "white", "silver", "digital", "base", "msrp", "model",
  "room", "rooms", "double", "single", "twin", "suite", "night", "nights", "week", "return", "flight", "flights", "ticket", "tickets", "fare", "trip", "via", "price",
]);

/**
 * True when the page names the thing being priced: at least one telling word of its label is on the page. A bare
 * number on a generic page (a search landing page, a home page) proves nothing about this item.
 */
export function pageNamesItem(page: Pick<PageResult, "title" | "text">, label: string): boolean {
  const haystack = `${page.title} ${page.text}`.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "");
  const words = label.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !GENERIC_WORDS.has(w) && !DESCRIPTIVE_WORDS.has(w));
  return words.length === 0 || words.some((w) => haystack.includes(w));
}

/** Every place a text states this amount, however it is written there, with the words just before and after it. */
export function priceMentions(text: string, amount: number, around = 24): { before: string; after: string }[] {
  const whole = Math.floor(amount);
  const cents = Math.round((amount - whole) * 100);
  const grouped = whole.toLocaleString("en-US");
  const forms = new Set<string>();
  if (cents === 0) {
    forms.add(grouped).add(String(whole)).add(grouped.replace(/,/g, ".")).add(grouped.replace(/,/g, " "));
  }
  const c = String(cents).padStart(2, "0");
  forms.add(`${grouped}.${c}`).add(`${whole}.${c}`).add(`${grouped.replace(/,/g, ".")},${c}`).add(`${whole},${c}`);
  const flat = text.replace(/\u00a0/g, " ");
  const out: { before: string; after: string }[] = [];
  for (const f of forms) {
    for (const m of flat.matchAll(new RegExp(`(^|[^0-9.,])${f.replace(/[.]/g, "\\.")}(?![0-9]|[.,][0-9])`, "g"))) {
      const at = (m.index ?? 0) + m[1]!.length;
      out.push({ before: flat.slice(Math.max(0, at - around), at), after: flat.slice(at + f.length, at + f.length + around) });
    }
  }
  return out;
}

/** True when the page shows this amount, written any common way: 2495, 2,495, 2,495.00, 2.495,00. */
export function pageShowsPrice(page: Pick<PageResult, "text" | "structuredPrices">, amount: number): boolean {
  return page.structuredPrices.some((p) => Math.abs(p.amount - amount) < 0.005) || priceMentions(page.text, amount).length > 0;
}
