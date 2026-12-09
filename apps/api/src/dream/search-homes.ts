/**
 * Homes for sale read from Claude's cited answer to one web search (owner's pick, 2026-12-09: no paid search service,
 * only sources whose terms allow it). Zillow, Redfin, realtor.com and Homes.com forbid automated reads, so a home here
 * never comes from a page we fetched: it comes from a line of Claude's answer whose citation points at a page the
 * search itself returned, and the card links back to that page.
 */
export interface SearchHome {
  address: string;
  price: number;
  beds?: number;
  baths?: number;
  sqft?: number;
}

export interface HomeRow {
  name: string;
  url: string;
  home: SearchHome;
}

const ADDRESS = /\b(\d{1,6}(?:-\d{1,6})?\s+[A-Za-z0-9][A-Za-z0-9 .'#-]{1,60}?),\s*([A-Za-z][A-Za-z .'-]{1,40}),\s*([A-Z]{2})\s+(\d{5})\b/;
const FULL_PRICE = /\$\s?(\d{1,3}(?:,\d{3})+|\d{5,9})(?:\.\d{2})?/;
const SHORT_PRICE = /\$\s?(\d+(?:\.\d+)?)\s?([KkMm])\b/;
const BEDS = /(\d+(?:\.\d)?)\s*-?\s*(?:beds?|bedrooms?|bd)\b/i;
const BATHS = /(\d+(?:\.\d)?)\s*-?\s*(?:baths?|bathrooms?|ba)\b/i;
const SQFT = /(\d{1,2},\d{3}|\d{3,5})\s*(?:sq\.?\s*ft|sqft|square\s+feet)\b/i;
// A line about a rental, a sale that already closed or a home off the market is not a home for sale today.
const NOT_FOR_SALE = /\b(?:for rent|rental|per month|sold|off[- ]market|pending|contingent)\b|\/mo\b/i;
/** Below this a US "price" is a rent, a fee or a price drop, never a home's asking price. */
const PRICE_FLOOR = 10_000;
const MAX_HOMES = 12;

type Line = { text: string; urls: string[] };

const record = (v: unknown): Record<string, unknown> | undefined => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined);

/** The answer's text, line by line, with the URLs each line cites. `raw.output` is the Responses shape ClaudeClient builds. */
function lines(raw: unknown): Line[] {
  const out: Line[] = [];
  let line: Line = { text: "", urls: [] };
  const items = record(raw)?.output;
  for (const item of Array.isArray(items) ? items : []) {
    const message = record(item);
    if (message?.type !== "message" || !Array.isArray(message.content)) continue;
    for (const part of message.content) {
      const p = record(part);
      const text = typeof p?.text === "string" ? p.text : "";
      const urls = (Array.isArray(p?.annotations) ? p.annotations : []).flatMap((a) => {
        const r = record(a);
        return r?.type === "url_citation" && typeof r.url === "string" ? [r.url] : [];
      });
      const pieces = text.split("\n");
      pieces.forEach((piece, i) => {
        if (i > 0) {
          out.push(line);
          line = { text: "", urls: [] };
        }
        line.text += piece;
        // A citation belongs to the text it is attached to, which ends on this part's last line.
        if (i === pieces.length - 1) line.urls.push(...urls);
      });
    }
    out.push(line);
    line = { text: "", urls: [] };
  }
  return out.filter((l) => l.text.trim());
}

function priceIn(text: string): number | undefined {
  const full = FULL_PRICE.exec(text);
  if (full) return Number(full[1]!.replace(/,/g, ""));
  const short = SHORT_PRICE.exec(text);
  if (!short) return;
  return Math.round(Number(short[1]) * (/m/i.test(short[2]!) ? 1_000_000 : 1_000));
}

const num = (m: RegExpExecArray | null) => (m ? Number(m[1]!.replace(/,/g, "")) : undefined);

/**
 * The homes Claude's answer names, each with the search result it cited. `sourceOf` turns a cited URL into the
 * search's own result URL, or undefined when the search never returned it: a link the model wrote on its own is not
 * evidence, so its line is dropped.
 */
export function homesFromAnswer(raw: unknown, sourceOf: (url: string) => string | undefined): HomeRow[] {
  const rows: HomeRow[] = [];
  const seen = new Set<string>();
  for (const { text, urls } of lines(raw)) {
    const url = urls.map(sourceOf).find((u): u is string => !!u);
    const at = ADDRESS.exec(text);
    if (!url || !at || NOT_FOR_SALE.test(text)) continue;
    const after = text.slice(at.index + at[0].length);
    const price = priceIn(after) ?? priceIn(text);
    if (!price || price < PRICE_FLOOR) continue;
    const address = `${at[1]!.trim()}, ${at[2]!.trim()}, ${at[3]} ${at[4]}`.replace(/\s+/g, " ");
    const key = address.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const beds = num(BEDS.exec(after)), baths = num(BATHS.exec(after)), sqft = num(SQFT.exec(after));
    rows.push({ name: address, url, home: { address, price, ...(beds ? { beds } : {}), ...(baths ? { baths } : {}), ...(sqft ? { sqft } : {}) } });
    if (rows.length >= MAX_HOMES) break;
  }
  return rows;
}

/**
 * Hosts whose terms forbid automated reads or reuse of their listings (Redfin 2.3.5 and 2.9.4; Zillow, Trulia and
 * HotPads; realtor.com; CoStar's Homes.com, Apartments.com and LoopNet; Compass). We link to them and never fetch them.
 */
export const NO_READ_HOSTS = /(^|\.)(zillow|trulia|hotpads|realtor|redfin|homes|apartments|loopnet|compass)\.com$/i;
