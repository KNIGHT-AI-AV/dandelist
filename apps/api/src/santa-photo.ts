import { SignJWT, jwtVerify } from "jose";
import { imageInfo } from "./agent/media";
import { publicFetch, readCapped, safeGet, type Fetcher } from "./agent/tools";
import { sellerUrl } from "./wish-seller-link";

const purpose = "dandelist-santa-product-photo";
const PHOTO_TTL = 30 * 86_400;
const MAX_PHOTO_BYTES = 1_500_000;
const PHOTO_FORMATS = new Set(["jpeg", "png", "webp"]);
const GENERIC = /logo|placeholder|sprite|favicon|\.svg(?:$|\?)/i;
const key = (secret: string) => new TextEncoder().encode(secret);

function photoSource(raw: string) {
  const parsed = sellerUrl.safeParse(raw);
  if (!parsed.success || parsed.data.length > 1_000) return;
  const url = new URL(parsed.data);
  if (url.protocol === "https:" && !url.hash && !GENERIC.test(url.pathname)) return url.href;
}

/** A browser gets only a time-limited reference issued for an image declared by the matched product page. */
export async function photoReference(raw: string | undefined, page: string, secret: string, now: Date): Promise<string | undefined> {
  if (!raw || !URL.canParse(raw, page)) return;
  const url = photoSource(new URL(raw, page).href);
  if (!url) return;
  const stamp = Math.floor(now.getTime() / 1000);
  const token = await new SignJWT({ url }).setProtectedHeader({ alg: "HS256" })
    .setAudience(purpose).setIssuedAt(stamp).setExpirationTime(stamp + PHOTO_TTL).sign(key(secret));
  return "/santa/photo/" + token;
}

export async function readSantaPhoto(token: string, secret: string, now: Date, fetcher: Fetcher = publicFetch) {
  if (token.length > 1_650) return;
  try {
    const { payload } = await jwtVerify(token, key(secret), { algorithms: ["HS256"], audience: purpose, currentDate: now });
    const url = typeof payload.url === "string" ? photoSource(payload.url) : undefined;
    if (!url || !payload.exp) return;
    const { res } = await safeGet(url, fetcher, { Accept: "image/jpeg,image/png;q=0.9,image/webp;q=0.8" }, 4_000,
      (target) => !!photoSource(target.href));
    if (!res.ok || !/^image\/(?:jpeg|png|webp)(?:;|$)/i.test(res.headers.get("content-type") ?? "")) {
      await res.body?.cancel().catch(() => undefined);
      return;
    }
    const { bytes, truncated } = await readCapped(res, MAX_PHOTO_BYTES);
    const image = imageInfo(bytes);
    if (truncated || !image || !PHOTO_FORMATS.has(image.type) || Math.min(image.width, image.height) < 96 ||
        image.width * image.height > 16_000_000) return;
    return { bytes, type: "image/" + image.type, ttl: Math.min(86_400, payload.exp - Math.floor(now.getTime() / 1000)) };
  } catch {
    return;
  }
}
