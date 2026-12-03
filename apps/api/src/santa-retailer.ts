import { bareName, readProduct } from "./agent/quick";
import type { Fetcher, SellerLead } from "./agent/tools";
import { directSellerUrl, type SellerCandidate } from "./seller-candidates";

const MAX_READS = 4;
const WORDS_TO_IGNORE = new Set([
  "a", "an", "the", "and", "with", "for", "my", "me", "of", "in", "please", "want", "buy", "price", "best",
  "new", "gift", "gifts", "luxury", "premium",
]);
const OTHER_PRODUCT = /\b(?:manual|guide|replica|replacement|strap|headcover|case|attachment|lens|charger|refurbished|used|toy)\b/gi;
const COLORS = new Set(["black", "white", "red", "blue", "green", "silver", "gray", "yellow", "orange", "pink", "purple", "brown", "gold", "beige", "navy"]);

const normalize = (s: string) => s.toLowerCase().normalize("NFKD").replace(/\p{M}/gu, "")
  .replace(/\b(?:no\.?|n[°º]?)\s*(\d+)\b/g, "n$1")
  .replace(/\bfire[\s-]*(?:trucks?|engines?)\b/g, "firetruck")
  .replace(/\bdinosaurs\b/g, "dinosaur")
  .replace(/\b(?:kid'?s|kid|kids|child(?:ren)?(?:['’]s)?|toddler(?:s)?|juvenile)\b/g, "kids")
  .replace(/\bgrey\b/g, "gray");

const words = (s: string) => new Set((normalize(s).match(/[a-z0-9]+(?:\.\d+)?/g) ?? []).filter((word) => !WORDS_TO_IGNORE.has(word)));
const compounds = (s: string) => {
  // Brand/model identifiers and decimals keep their exact digit boundaries.
  const normalized = normalize(s);
  return new Set([...words(s), ...(normalized.match(/\b[a-z0-9]+(?:[-/][a-z0-9]+)+\b/g) ?? [])
    .filter((term) => /\d/.test(term)).map((term) => term.replace(/[-/]/g, ""))]);
};

const differentProduct = (name: string, wish: string) => {
  const allowed = words(wish);
  return [...name.matchAll(OTHER_PRODUCT)].some(([term]) => !allowed.has(term.toLowerCase()));
};

/** All literal model/brand/variant words still have to be present. Only broad product classes have aliases. */
export function santaProductMatches(wish: string, identity: SellerLead, evidence?: "shopping"): boolean {
  const requested = words(wish);
  if (!requested.size || differentProduct(identity.name, wish)) return false;
  const named = compounds([identity.name, identity.brand, identity.sku, identity.color, identity.dialColor, identity.size].filter(Boolean).join(" "));
  const classification = normalize([identity.name, identity.category, identity.description].filter(Boolean).join(" "));
  const shoppingTitle = evidence === "shopping" ? normalize([identity.brand, identity.name].filter(Boolean).join(" ")) : "";
  const shoppingColor = evidence === "shopping" && identity.brand
    ? words(normalize(identity.name).replace(normalize(identity.brand), " ")) : undefined;
  const isbn = /^97[89]\d{10}$/.test(identity.sku ?? "");
  const pictureBook = /\b(?:picture books?|board books?|illustrated(?:\s+children['’]s)? books?|illustrated story|read[ -]aloud)\b/.test(classification) ||
    (isbn && /\billustrat(?:ed|ions?|or)\b/.test(classification));
  const childBook = pictureBook && (/\b(?:kids|board books?|read[ -]aloud|bedtime)\b/.test(classification) ||
    (!!shoppingTitle && /\byoung readers\b/.test(classification)));
  const namedGolfClub = /\b(?:callaway|taylormade|titleist|pxg)\b/.test(shoppingTitle) && /\b(?:drivers?|putters?|irons?|wedges?)\b/.test(shoppingTitle);
  const golfClub = namedGolfClub || (/\bgolf\b/.test(classification) && /\b(?:clubs?|drivers?|putters?|irons?|wedges?)\b/.test(classification));
  const legoVehicle = /\blego\b/.test(shoppingTitle) && /\b(?:building set|lego (?:city|duplo|technic)|lego rides)\b/.test(shoppingTitle);
  const toy = legoVehicle || /\b(?:toys?|playsets?|play vehicles?|pretend play|die[ -]cast|remote[ -]control)\b/.test(classification);
  const dial = requested.has("dial");
  const dialColors = (label: string) => [...COLORS].filter((color) =>
    new RegExp("\\b" + color + "\\s+dial\\b|\\bdial\\s*:\\s*(?:mint\\s+)?" + color + "\\b").test(normalize(label)));
  const titleDialColors = dial ? dialColors(identity.name) : [];
  const hasDialColor = (color: string) => {
    if (identity.dialColor) return words(identity.dialColor).has(color);
    if (titleDialColors.length) return titleDialColors.includes(color);
    // These descriptions belong to the selected Product. Ignore alternatives, straps, and other variants.
    return !/\b(?:also|other dial|choices|options|selection|varies)\b/.test(identity.description?.toLowerCase() ?? "") &&
      new RegExp("\\b(?:with|features?|has|sports?)\\s+(?:an?\\s+)?(?:mint\\s+)?" + color + "\\s+dial\\b").test(normalize(identity.description ?? ""));
  };
  return [...requested].every((term) => {
    if (dial && COLORS.has(term)) return hasDialColor(term);
    if (term === "dial" && [...requested].some((value) => COLORS.has(value) && hasDialColor(value))) return true;
    if (COLORS.has(term) && identity.color) return words(identity.color).has(term);
    if (COLORS.has(term) && shoppingColor) return shoppingColor.has(term);
    return named.has(term) ||
      (term === "toy" && toy) ||
      ((term === "picture" || term === "book") && pictureBook) ||
      (term === "kids" && childBook) ||
      ((term === "golf" || term === "club") && golfClub);
  });
}

export type SantaCandidateEvent = {
  url: string;
  reason: "unsafe_url" | "seller_read_failed" | "seller_product_missing" | "identity_miss" | "no_verified_offer" | "search_result_estimate" | "verified";
  status?: number;
};
type MatchedRetailer = SellerLead & {
  url: string;
  store: string;
  offer?: { amount: number; currency: string; kind: "checked" | "estimate" };
};

export async function findSantaRetailer(wish: string, candidates: readonly SellerCandidate[], fetcher: Fetcher,
    onCandidate?: (event: SantaCandidateEvent) => void): Promise<MatchedRetailer | undefined> {
  const seen = new Set<string>();
  const eligible = candidates.flatMap((candidate) => {
    const url = directSellerUrl(candidate.url);
    if (!url) { onCandidate?.({ url: candidate.url, reason: "unsafe_url" }); return []; }
    if (differentProduct(bareName(candidate.name), wish)) { onCandidate?.({ url, reason: "identity_miss" }); return []; }
    if (seen.has(url)) return [];
    seen.add(url);
    return [{ ...candidate, url }];
  }).slice(0, MAX_READS);
  const matches = await Promise.all(eligible.map(async (candidate): Promise<MatchedRetailer | undefined> => {
    const page = await readProduct(candidate.url, fetcher, 5_000, true, true);
    const url = directSellerUrl(page.url);
    const emit = (reason: SantaCandidateEvent["reason"]) => onCandidate?.({ url: candidate.url, reason, status: page.status });
    if (!url) { emit("unsafe_url"); return; }
    if (!page.ok) {
      const proof = candidate.searchProduct;
      // Only an exact structured product can stand in when the same page refused a read.
      if (![403, 429].includes(page.status) || url !== candidate.url || !proof) { emit("seller_read_failed"); return; }
      if (!santaProductMatches(wish, proof)) { emit("identity_miss"); return; }
      emit(proof.price ? "search_result_estimate" : "no_verified_offer");
      return { ...proof, url, store: "", ...(proof.price ? { offer: { ...proof.price, kind: "estimate" } } : {}) };
    }
    const identity = page.sellerLead ?? page.sellerProduct;
    if (!identity) { emit("seller_product_missing"); return; }
    if (!santaProductMatches(wish, identity)) { emit("identity_miss"); return; }
    if (page.sellerOffer?.name === identity.name && page.sellerOffer.sku === identity.sku) {
      emit("verified");
      return { ...identity, url, store: page.siteName,
        offer: { amount: page.sellerOffer.amount, currency: page.sellerOffer.currency, kind: "checked" } };
    }
    emit("no_verified_offer");
    const advertised = page.sellerLead?.advertisedPrice;
    return { ...identity, url, store: page.siteName, ...(advertised ? { offer: { ...advertised, kind: "estimate" } } : {}) };
  }));
  return matches.find((match) => match?.offer?.kind === "checked") ??
    matches.find((match) => match?.offer) ?? matches.find((match) => match);
}
