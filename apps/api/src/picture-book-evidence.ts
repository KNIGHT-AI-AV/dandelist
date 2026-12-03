import { readCapped, type Fetcher } from "./agent/tools";
import { RateLimiter } from "./ratelimit";

const catalogRate = new RateLimiter(1, 1_200);
const evidenceCache = new Map<string, { until: number; titles: Set<string> }>();
const CACHE_MS = 24 * 60 * 60 * 1000;
const MAX_CACHED_BATCHES = 128;
const titleKey = (text: string) => text.toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N}]/gu, "");
const pictureBookSubject = /^(?:picture books(?: for children)?|children['’]s picture books|illustrated children['’]s books|board books)$/i;

export const pictureBookWish = (text: string) => /\b(?:picture|board) books?\b/i.test(text);

/** For a picture-book wish, look up the public result titles once as a group. */
export async function pictureBookTitles(
  titles: readonly string[], fetcher: Fetcher, now: Date, signal: AbortSignal,
): Promise<Set<string>> {
  const names = [...new Set(titles.map(title => title.replace(/[^\p{L}\p{N}\s'’!?.,-]/gu, "").trim().slice(0, 120)).filter(Boolean))].slice(0, 8).sort();
  const matches = new Set<string>();
  if (!names.length || signal.aborted) return matches;
  const wanted = new Set(names.map(titleKey));
  const key = [...wanted].sort().join("|");
  const cached = evidenceCache.get(key);
  if (cached && cached.until > now.getTime()) return cached.titles;
  if (!catalogRate.take("open-library", now.getTime())) return matches;
  const url = new URL("https://openlibrary.org/search.json");
  url.searchParams.set("q", names.map(title => 'title:"' + title + '"').join(" OR "));
  url.searchParams.set("fields", "title,subject");
  url.searchParams.set("limit", "16");
  try {
    const response = await fetcher(url, {
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(2800)]),
      headers: { Accept: "application/json", "User-Agent": "Dandelist Santa (build@knightaiav.com)" },
    });
    if (!response.ok) { await response.body?.cancel(); return matches; }
    const { bytes, truncated } = await readCapped(response, 160_000);
    if (truncated) return matches;
    const { docs } = JSON.parse(bytes.toString("utf8")) as { docs?: { title?: unknown; subject?: unknown }[] };
    for (const entry of Array.isArray(docs) ? docs : []) {
      if (typeof entry?.title !== "string" || !Array.isArray(entry.subject)) continue;
      const name = titleKey(entry.title);
      if (wanted.has(name) && entry.subject.some(value => typeof value === "string" && pictureBookSubject.test(value))) matches.add(name);
    }
    evidenceCache.delete(key);
    if (evidenceCache.size >= MAX_CACHED_BATCHES) evidenceCache.delete(evidenceCache.keys().next().value!);
    evidenceCache.set(key, { until: now.getTime() + CACHE_MS, titles: matches });
  } catch { /* Keep the existing manual-price fallback when lookup is unavailable. */ }
  return matches;
}

export function isVerifiedPictureBook(name: string, matches: Set<string>): boolean {
  return matches.has(titleKey(name));
}
