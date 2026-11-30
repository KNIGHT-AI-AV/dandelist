import type { SellerLink, SellerLinkPreview } from "@dandelist/catalogue";
import { SignJWT, jwtVerify } from "jose";
import { isIP } from "node:net";
import { z } from "zod";
import { fxRate, getPage, privateIp, type Fetcher } from "./agent/tools";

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
const signingKey = (secret: string) => new TextEncoder().encode(secret);

export async function previewSellerLink(url: string, owner: PreviewOwner, deps: PreviewDeps): Promise<SellerLinkPreview> {
  const unchecked = { url };
  // A bounding URL schema and the existing reader guard the request. The fetched page is data only.
  if (new URL(url).hash) return unchecked;
  const page = await getPage(url, deps.webFetch, (target) => !target.hash && sellerUrlAllowed(target));
  const offer = page.sellerOffer;
  const final = sellerUrl.safeParse(page.url);
  if (!offer || !final.success) return unchecked;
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
      checkedAt,
      source: { currency: offer.currency, price: offer.amount, rate: fx.rate, rateDate: fx.date },
      upfrontCents,
    },
  };
  const now = Math.floor(Date.parse(checkedAt) / 1000);
  const confirmation = await new SignJWT({ input: url, session: owner.sessionId, seller })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer(PREVIEW_ISSUER)
    .setSubject(owner.userId)
    .setIssuedAt(now)
    .setExpirationTime(now + PREVIEW_TTL_SECONDS)
    .sign(signingKey(deps.jwtSecret));
  return { ...seller, confirmation };
}

export async function readSellerConfirmation(url: string, token: string, owner: PreviewOwner, deps: PreviewDeps): Promise<SellerLink | null> {
  try {
    const { payload } = await jwtVerify(token, signingKey(deps.jwtSecret), {
      algorithms: ["HS256"],
      issuer: PREVIEW_ISSUER,
      subject: owner.userId,
      currentDate: deps.now(),
    });
    if (payload.input !== url || payload.session !== owner.sessionId) return null;
    return payload.seller as SellerLink;
  } catch {
    return null;
  }
}
