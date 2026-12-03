import { z } from "zod";
import { directSellerUrl, searchProduct } from "./seller-candidates";
import { sellerUrl } from "./wish-seller-link";

export interface StructuredListing {
  name: string;
  url: string;
  merchant: string;
  image: string;
  price: { amount: number; currency: string };
  listedAt: string;
  brand?: string;
  category?: string;
  description?: string;
  color?: string;
  sku?: string;
}

export interface StructuredShopping {
  find(query: string, signal: AbortSignal, userId: string): Promise<StructuredListing[]>;
}

// Keep the provider build stable across qualification and release.
export const SHOPPING_RUN_CAP = 0.05;
const actorBuild = "0.1.9";
const actorId = "tGBnfJfiebEvrQbSl";
const productLimit = 3;

export async function readShoppingListings(
  fetcher: typeof fetch, origin: string, headers: Record<string, string>, query: string, signal: AbortSignal, now: () => Date,
): Promise<StructuredListing[]> {
  const params = new URLSearchParams({
    build: actorBuild, forcePermissionLevel: "LIMITED_PERMISSIONS", timeout: "25", restartOnError: "false",
    maxTotalChargeUsd: String(SHOPPING_RUN_CAP), limit: String(productLimit), format: "json",
    fields: "type,title,brand,description,thumbnail,images,offers,offersIncluded,scrapedAt",
  });
  const response = await fetcher(origin + "/actors/" + actorId + "/run-sync-get-dataset-items?" + params, {
    method: "POST", headers, signal, redirect: "error",
    body: JSON.stringify({ queries: [query], country: "us", language: "en", maxResultsPerQuery: productLimit,
      includeSellers: true, deepSearch: false, inlineImages: false }),
  });
  if (!response.ok) { await response.body?.cancel(); return []; }
  return shoppingListings(await response.json(), now());
}

const nullableText = z.string().nullish();
const product = z.object({
  type: z.literal("product"),
  title: z.string(),
  brand: nullableText,
  description: nullableText,
  thumbnail: nullableText,
  images: z.array(z.string()).nullish(),
  offers: z.array(z.unknown()),
  offersIncluded: z.literal(true),
  scrapedAt: z.string().datetime({ offset: true }),
});
const offer = z.object({
  merchant: z.string(),
  title: z.string(),
  price: z.number().finite().min(0.01).max(1_000_000_000),
  currency: z.literal("USD"),
  priceText: nullableText,
  availability: nullableText,
  condition: nullableText,
  url: z.string(),
});
const nonRetailPrice = /\b(?:used|pre[ -]?owned|refurbished|renewed|open[ -]?box|for parts|installments?|payments?|deposit|membership|members? only|subscription|starting at|as low as|from \$)\b|\/mo\b/i;
const displayText = (raw: string) => raw.replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, " ").trim();
const imageUrl = (raw: string) => {
  const image = sellerUrl.safeParse(raw);
  if (!image.success) return;
  const url = new URL(image.data);
  if (url.protocol === "https:" && !url.hash) return url.href;
};

function shoppingListings(raw: unknown, readAt: Date): StructuredListing[] {
  if (!Array.isArray(raw)) return [];
  const listings: StructuredListing[] = [];
  const seen = new Set<string>();
  for (const candidate of raw.slice(0, productLimit)) {
    const parsed = product.safeParse(candidate);
    if (!parsed.success) continue;
    const row = parsed.data;
    const capturedAt = new Date(row.scrapedAt);
    if (capturedAt > new Date(readAt.getTime() + 60_000) || capturedAt < new Date(readAt.getTime() - 86_400_000)) continue;
    const image = [row.thumbnail ?? "", ...(row.images ?? [])].map(imageUrl).find(Boolean);
    if (!image) continue;
    for (const item of row.offers.slice(0, 12)) {
      const parsedOffer = offer.safeParse(item);
      if (!parsedOffer.success) continue;
      const entry = parsedOffer.data;
      const url = directSellerUrl(entry.url);
      const merchant = displayText(entry.merchant).slice(0, 120);
      const conditionAndTerms = [entry.condition, entry.priceText, entry.title].filter(Boolean).join(" ");
      if (!url || seen.has(url) || !merchant || nonRetailPrice.test(conditionAndTerms) || /\bpre[ -]?order\b/i.test(entry.availability ?? "")) continue;
      const proof = searchProduct({ name: entry.title || row.title, url, brand: row.brand, description: row.description,
        offer: { amount: entry.price, currency: entry.currency, availability: entry.availability } }, url);
      if (!proof?.price) continue;
      seen.add(url);
      listings.push({ name: proof.name, url, merchant, price: proof.price, image,
        brand: proof.brand, description: proof.description, listedAt: capturedAt.toISOString() });
    }
  }
  return listings;
}
