import { z } from "zod";
import { checkPhoto, openversePhotos, photoUrlsFromPages } from "./agent/photos";
import { wishWords } from "./agent/quick";
import { publicFetch, readCapped } from "./agent/tools";
import { directSellerUrl } from "./seller-candidates";
import { inlineShoppingImage } from "./shopping-thumbnails";
import { sellerUrl } from "./wish-seller-link";

export interface StructuredListing {
  name: string;
  url: string;
  merchant: string;
  /** The image every consumer shares, inline thumbnail first: Santa signs it and has no fallback for an unreadable one. */
  image?: string;
  /** A full-size product image, when the listing has one. Only Retake prefers it (retakeImages). */
  fullImage?: string;
  price: { amount: number; currency: string };
  listedAt: string;
  condition?: "pre-owned" | "refurbished";
  brand?: string;
  category?: string;
  description?: string;
  color?: string;
  sku?: string;
}

export interface StructuredShopping {
  find(query: string, signal: AbortSignal, userId: string, retake?: { requireAdmission: boolean }): Promise<StructuredListing[]>;
}

export const SHOPPING_RUN_CAP = 0.05;
const SHOPPING_TIMEOUT_SECONDS = 90;
const actorBuild = "0.1.9";
const actorId = "tGBnfJfiebEvrQbSl";
const productLimit = 8;

function shoppingLookupText(query: string): string {
  // A finish modifier near the actual club helps avoid results with dark bags or accessories.
  const club = /\b(?:golf clubs?|golf drivers?|golf irons?|golf putters?|golf wedges?)\b/i;
  const color = /\b(black|white|red|blue|green|silver|gold|gray|grey)\b/i;
  if (!club.test(query) || /\bfinish\b/i.test(query) || !color.test(query)) return query;
  return query.replace(color, "$1 finish");
}

export async function readShoppingListings(
  fetcher: typeof fetch, origin: string, headers: Record<string, string>, query: string, signal: AbortSignal, now: () => Date,
): Promise<StructuredListing[]> {
  const params = new URLSearchParams({
    build: actorBuild, forcePermissionLevel: "LIMITED_PERMISSIONS", timeout: String(SHOPPING_TIMEOUT_SECONDS), restartOnError: "false",
    maxTotalChargeUsd: String(SHOPPING_RUN_CAP), limit: String(productLimit), format: "json",
    fields: "type,title,brand,description,merchant,merchantUrl,price,currency,priceText,priceNote,condition,thumbnail,images,productUrl,scrapedAt",
  });
  const response = await fetcher(origin + "/actors/" + actorId + "/run-sync-get-dataset-items?" + params, {
    method: "POST", headers, signal, redirect: "error",
    body: JSON.stringify({ queries: [shoppingLookupText(query)], country: "us", language: "en", maxResultsPerQuery: productLimit,
      includeSellers: false, deepSearch: false, inlineImages: true }),
  });
  if (!response.ok) { await response.body?.cancel(); return []; }
  const { bytes, truncated } = await readCapped(response, 1024 * 1024);
  return truncated ? [] : shoppingListings(JSON.parse(bytes.toString("utf8")), now());
}

/** Retake's images for a listing: the full-size one fills the wish card, and the inline thumbnail stays behind it as the fallback. */
export function retakeImages(listing: StructuredListing): string[] {
  return [...new Set([listing.fullImage, listing.image].filter((image): image is string => !!image))];
}

/** A real merchant URL or a Google Shopping detail view that identifies a single catalog product. */
export function shoppingProductUrl(raw: string): string | undefined {
  const direct = directSellerUrl(raw);
  if (direct) return direct;
  if (!URL.canParse(raw) || raw.length > 2048) return;
  const url = new URL(raw);
  const detail = url.searchParams.get("prds");
  if (!["https://google.com", "https://www.google.com"].includes(url.origin) || url.username || url.password ||
      url.pathname !== "/search" || url.searchParams.get("ibp") !== "oshop" || !detail ||
      !/^[\w:.,-]{1,240}$/.test(detail) || !/(?:^|,)catalogid:\d{1,22}(?:,|$)/.test(detail)) return;
  const out = new URL("https://www.google.com/search");
  out.searchParams.set("ibp", "oshop");
  out.searchParams.set("prds", detail);
  const query = url.searchParams.get("q");
  if (query) out.searchParams.set("q", displayText(query).slice(0, 200));
  for (const [key, value] of [["hl", "en"], ["gl", "us"], ["udm", "28"]] as const) {
    if (url.searchParams.get(key) === value) out.searchParams.set(key, value);
  }
  return out.href;
}

const nullableText = z.string().nullish();
const product = z.object({
  type: z.literal("product"),
  title: z.string(),
  brand: nullableText,
  description: nullableText,
  merchant: z.string(),
  merchantUrl: nullableText,
  productUrl: nullableText,
  price: z.number().finite().min(0.01).max(1_000_000_000),
  currency: z.literal("USD"),
  priceText: nullableText,
  priceNote: nullableText,
  condition: nullableText,
  thumbnail: nullableText,
  images: z.array(z.string()).nullish(),
  scrapedAt: z.string().datetime({ offset: true }),
});

const nonRetailPrice = /\b(?:monthly|per month|installments?|payments?|deposit|membership|members? only|subscription|starting at|as low as|for parts)\b|\bfrom \$|\/mo\b/i;
const displayText = (raw: string) => raw.replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, " ").trim();
function shoppingImage(raw: string): string | undefined {
  if (raw.startsWith("data:")) return inlineShoppingImage(raw) ? raw : undefined;
  const image = sellerUrl.safeParse(raw);
  if (!image.success) return;
  const url = new URL(image.data);
  if (url.protocol === "https:" && !url.hash) return url.href;
}

function shoppingListings(raw: unknown, readAt: Date): StructuredListing[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const listings = raw.slice(0, productLimit).flatMap(candidate => {
    const parsed = product.safeParse(candidate);
    if (!parsed.success) return [];
    const row = parsed.data;
    const capturedAt = new Date(row.scrapedAt);
    if (capturedAt.getTime() > readAt.getTime() + 60_000 || capturedAt.getTime() < readAt.getTime() - 86_400_000) return [];
    const url = (row.merchantUrl && directSellerUrl(row.merchantUrl)) || shoppingProductUrl(row.productUrl ?? "");
    const name = displayText(row.title).slice(0, 200);
    const merchant = displayText(row.merchant).slice(0, 120);
    const terms = [name, row.priceText, row.priceNote].filter(Boolean).join(" ");
    if (!url || !name || !merchant || nonRetailPrice.test(terms)) return [];
    const dedupe = JSON.stringify([url, merchant, row.price]);
    if (seen.has(dedupe)) return [];
    seen.add(dedupe);
    const conditionText = [row.condition, name].filter(Boolean).join(" ");
    const condition: StructuredListing["condition"] = /\b(?:refurbished|renewed)\b/i.test(conditionText) ? "refurbished"
      : /\b(?:used|pre[ -]?owned|open[ -]?box)\b/i.test(conditionText) ? "pre-owned" : undefined;
    const image = [row.thumbnail ?? "", ...(row.images ?? []).slice(0, 3)].map(shoppingImage).find(Boolean);
    const fullImage = (row.images ?? []).slice(0, 3).map(shoppingImage).find((u) => u?.startsWith("https://"));
    return [{ name, url, merchant, price: { amount: row.price, currency: row.currency }, image, ...(fullImage ? { fullImage } : {}), condition,
      brand: row.brand ? displayText(row.brand).slice(0, 120) : undefined,
      description: row.description ? displayText(row.description).slice(0, 500) : undefined,
      listedAt: capturedAt.toISOString() }];
  });
  return listings.sort((a, b) => Number(!!a.condition) - Number(!!b.condition));
}

/** Reuse Retake's public image sources when a named listing does not supply a photo. */
export async function santaCatalogPhoto(name: string, signal: AbortSignal, seller?: string): Promise<string | undefined> {
  const words = wishWords(name);
  if (!words.length || signal.aborted) return;
  const fetcher: typeof fetch = (url, init) => publicFetch(url, {
    ...init, signal: init?.signal ? AbortSignal.any([signal, init.signal]) : signal,
  });
  const direct = seller && directSellerUrl(seller);
  const sources = direct ? await photoUrlsFromPages([direct], { title: name, kind: "buy" }, fetcher, Date.now() + 4_000) : [];
  if (!sources.length && !signal.aborted) {
    const catalog = await openversePhotos(name, fetcher, { limit: 4 });
    sources.push(...catalog.filter(photo => {
      const photoWords = wishWords(photo.title);
      return /^(?:CC0(?: 1\.0)?|Public domain)$/.test(photo.license) && words.every(word => photoWords.includes(word));
    }).map(photo => photo.url));
  }
  if (signal.aborted) return;
  const checked = await Promise.all(sources.slice(0, 3).map(url => checkPhoto(url, fetcher, { minSide: 150 }).catch(() => null)));
  return checked.find(photo => photo?.ok && photo.url.startsWith("https://"))?.url;
}
