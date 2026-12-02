import type { SellerLink, SellerLinkPreview } from "@dandelist/catalogue";
import { SignJWT, jwtVerify } from "jose";
import { isIP } from "node:net";
import { z } from "zod";
import { checkPhoto } from "./agent/photos";
import { fxRate, getPage, privateIp, publicFetch, type Fetcher } from "./agent/tools";

const PREVIEW_ISSUER = "dandelist-seller-link";
const PREVIEW_TTL_SECONDS = 15 * 60;
const MAX_FX_AGE_DAYS = 7;
const MAX_WISH_CENTS = 1_000_000_000_000;
function sellerUrlAllowed(url: URL): boolean {
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.port || url.href.length > 2048) return false;
  const host = url.hostname.replace(/^\[|\]$|\.$/g, "");
  return isIP(host) ? !privateIp(host) : host.includes(".") && !host.endsWith(".localhost") && !host.endsWith(".internal");
}

export const sellerUrl = z.string().trim().max(2048).transform((raw, ctx) => {
  const url = URL.canParse(raw) ? new URL(raw) : null;
  if (!url || !sellerUrlAllowed(url)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Enter a public seller link." });
    return z.NEVER;
  }
  return url.href;
});

type PreviewOwner = { userId: string; sessionId: string };
type PreviewDeps = { jwtSecret: string; now(): Date; webFetch?: Fetcher };
export type SellerRecheckBasis = {
  id: string;
  name: string;
  upfrontCents: number;
  updatedAt: string;
  checkedAt: string;
};
type SellerConfirmation = {
  input: string;
  seller: SellerLink;
  candidate?: string;
  recheck?: SellerRecheckBasis;
};
const signingKey = (secret: string) => new TextEncoder().encode(secret);

export function readSellerLinkPage(url: string, fetcher?: Fetcher, requireInStock = false) {
  return getPage(url, fetcher, (target) => !target.hash && sellerUrlAllowed(target), requireInStock);
}

/** Only direct, same-origin raster assets declared by this single Product. */
function photoCandidate(raw: string | undefined, source: string): string | undefined {
  if (!raw || !URL.canParse(raw, source)) return;
  const url = new URL(raw, source);
  if (url.protocol === "https:" && url.origin === new URL(source).origin && sellerUrlAllowed(url) &&
    !url.search && !url.hash && /\.(?:avif|jpe?g|png|webp)$/i.test(url.pathname)) return url.href;
}

export async function previewSellerLink(url: string, owner: PreviewOwner, deps: PreviewDeps, saved?: { link: SellerLink; basis: SellerRecheckBasis }): Promise<SellerLinkPreview> {
  const unchecked = { url };
  // A bounding URL schema and the existing reader guard the request. The fetched page is data only.
  if (new URL(url).hash) return unchecked;
  const page = await readSellerLinkPage(url, deps.webFetch);
  const offer = page.sellerOffer;
  const final = sellerUrl.safeParse(page.url);
  if (!offer || !final.success) return unchecked;
  const previous = saved?.link.price;
  if (saved && previous && (final.data !== saved.link.url || offer.currency !== previous.source.currency ||
      offer.name.toLowerCase() !== previous.name.toLowerCase() || (previous.sku && previous.sku !== offer.sku))) return unchecked;
  const checkedAt = deps.now().toISOString();
  const fx = offer.currency === "USD"
    ? { rate: 1, date: checkedAt.slice(0, 10) }
    : await fxRate(offer.currency, "USD", deps.webFetch).catch(() => null);
  if (!fx || !Number.isFinite(fx.rate) || fx.rate <= 0 || !/^\d{4}-\d{2}-\d{2}$/.test(fx.date)) return unchecked;
  const age = Date.parse(checkedAt.slice(0, 10)) - Date.parse(fx.date);
  if (!Number.isFinite(age) || age < 0 || age > MAX_FX_AGE_DAYS * 86_400_000 || new Date(fx.date).toISOString().slice(0, 10) !== fx.date) return unchecked;
  const upfrontCents = Math.round(offer.amount * fx.rate * 100);
  if (upfrontCents < 1 || upfrontCents > MAX_WISH_CENTS) return unchecked;
  const seller: SellerLink = {
    url: final.data,
    price: {
      name: offer.name,
      ...(offer.sku ? { sku: offer.sku } : {}),
      checkedAt,
      source: { currency: offer.currency, price: offer.amount, rate: fx.rate, rateDate: fx.date },
      upfrontCents,
    },
  };
  const candidate = photoCandidate(offer.image, seller.url);
  if (saved?.link.photoUrl && (previous || saved.link.photoUrl === candidate)) seller.photoUrl = saved.link.photoUrl;
  const evidence: SellerConfirmation = { input: url, seller, ...(candidate && !saved ? { candidate } : {}), ...(saved ? { recheck: saved.basis } : {}) };
  const now = Math.floor(Date.parse(checkedAt) / 1000);
  const confirmation = await new SignJWT({ ...evidence, session: owner.sessionId })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer(PREVIEW_ISSUER)
    .setSubject(owner.userId)
    .setIssuedAt(now)
    .setExpirationTime(now + PREVIEW_TTL_SECONDS)
    .sign(signingKey(deps.jwtSecret));
  return { ...seller, confirmation, ...(evidence.candidate ? { photoCandidate: true } : {}) };
}

export async function readSellerConfirmation(token: string, owner: PreviewOwner, deps: PreviewDeps): Promise<SellerConfirmation | null> {
  try {
    const { payload } = await jwtVerify(token, signingKey(deps.jwtSecret), {
      algorithms: ["HS256"],
      issuer: PREVIEW_ISSUER,
      subject: owner.userId,
      currentDate: deps.now(),
    });
    if (payload.session !== owner.sessionId) return null;
    return payload as unknown as SellerConfirmation;
  } catch {
    return null;
  }
}

/** Probe only after the user chose the seller photo link. Never substitute a redirect or another host's asset. */
export async function checkSellerPhoto(candidate: string, deps: PreviewDeps): Promise<boolean> {
  const fetcher: Fetcher = (raw, init) => {
    if (String(raw) !== candidate) return Promise.reject(new Error("Photo redirect"));
    return (deps.webFetch ?? publicFetch)(raw, init);
  };
  const result = await checkPhoto(candidate, fetcher);
  return result.ok && result.url === candidate;
}
