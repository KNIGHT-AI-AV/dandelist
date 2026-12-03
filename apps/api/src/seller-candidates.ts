import { sellerUrl } from "./wish-seller-link";

export interface SearchProduct {
  name: string;
  brand?: string;
  color?: string;
  category?: string;
  description?: string;
  image?: string;
  price?: { amount: number; currency: string };
}

export interface SellerCandidate {
  name: string;
  url: string;
  /** Parsed from the search provider's structured product field, never from model text. */
  searchProduct?: SearchProduct;
}

const TRACKING = /^(?:utm_(?:source|medium|campaign|term|content|id)|gclid|dclid|fbclid|msclkid)$/i;
const SEARCH_HOST = /(?:^|\.)(?:google\.[a-z.]+|googleadservices\.com|gstatic\.com)$/i;

/** Preserve product and variant parameters while discarding known attribution tags. */
export function directSellerUrl(raw: string): string | undefined {
  const parsed = sellerUrl.safeParse(raw);
  if (!parsed.success) return;
  const url = new URL(parsed.data);
  if (url.protocol !== "https:" || url.hash || SEARCH_HOST.test(url.hostname.replace(/\.$/, ""))) return;
  for (const key of [...url.searchParams.keys()]) if (TRACKING.test(key)) url.searchParams.delete(key);
  return url.href;
}

const text = (value: unknown, max: number) => typeof value === "string"
  ? value.replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, " ").trim().slice(0, max) || undefined
  : undefined;

const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

const currencies = new Set(Intl.supportedValuesOf("currency"));
const NOT_WHOLE_PRICE = /\b(?:monthly|per\s+month|installments?|deposit|member(?:ship| only)?|used|refurbished|from|starting at|range)\b|\/mo\b/i;

/** Accept only an exact, structured product whose link binds it to this direct search result. */
export function searchProduct(value: unknown, url: string): SearchProduct | undefined {
  const row = record(value);
  const name = text(row?.name ?? row?.title, 200);
  const urlInResult = text(row?.url, 2048);
  if (!row || !name || !urlInResult || directSellerUrl(urlInResult) !== url) return;
  const offer = record(row.offer ?? row.price) ?? row;
  const rawAmount = offer.amount ?? offer.price;
  const numeric = typeof rawAmount === "number" || typeof rawAmount === "string" && /^\d+(?:\.\d+)?$/.test(rawAmount)
    ? Number(rawAmount) : NaN;
  const currency = typeof (offer.currency ?? offer.priceCurrency) === "string" ? String(offer.currency ?? offer.priceCurrency) : "";
  const priceTerms = [offer.label, offer.description, offer.priceType, offer.unit, offer.availability, row.availability]
    .filter((field): field is string => typeof field === "string").join(" ").replace(/([a-z])([A-Z])/g, "$1 $2");
  const unavailable = /\b(?:out.of.stock|sold.out|unavailable|inquire|pre.order|back.order)\b/i.test(priceTerms);
  const ambiguous = ["lowPrice", "highPrice", "priceRange", "billingDuration", "priceSpecification", "validForMemberTier"]
    .some((key) => key in offer || key in row);
  const price = Number.isFinite(numeric) && numeric > 0 && numeric <= 1_000_000_000 &&
      currencies.has(currency) && !ambiguous && !unavailable && !NOT_WHOLE_PRICE.test(priceTerms)
    ? { amount: numeric, currency } : undefined;
  // A provider icon/thumbnail is not a product photo. Use only an image bound to this structured product.
  const image = text(row.image ?? row.imageUrl, 1000);
  return { name, brand: text(row.brand, 120), color: text(row.color, 70), category: text(row.category, 160),
    description: text(row.description, 500), image, price };
}
