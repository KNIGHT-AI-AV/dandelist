import { createHash } from "node:crypto";
import { SignJWT, jwtVerify } from "jose";
import sharp from "sharp";
import { imageInfo } from "./agent/media";
import type { Db } from "./db";

const AUDIENCE = "dandelist-shopping-thumbnail";
const MAX_INPUT_LENGTH = 96_000;
const MAX_IMAGE_BYTES = 48 * 1024;
const MAX_IMAGE_PIXELS = 2_000_000;
const RETENTION_MS = 30 * 86_400_000;
const DIGEST = /^[a-f0-9]{64}$/;
const key = (secret: string) => new TextEncoder().encode(secret);

export function inlineShoppingImage(raw: string): Buffer | undefined {
  if (raw.length > MAX_INPUT_LENGTH) return;
  const parts = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(raw);
  if (!parts) return;
  const bytes = Buffer.from(parts[2]!, "base64");
  const info = imageInfo(bytes);
  if (info && info.type === parts[1] && Math.min(info.width, info.height) >= 96 &&
      info.width * info.height <= MAX_IMAGE_PIXELS) return bytes;
}

/** Normalize externally supplied bytes to capped WebP and keep only that public thumbnail. */
export async function storeShoppingThumbnail(raw: string, db: Db, secret: string, now: Date): Promise<string | undefined> {
  const input = inlineShoppingImage(raw);
  if (!input) return;
  try {
    const bytes = await sharp(input, { limitInputPixels: MAX_IMAGE_PIXELS })
      .resize({ width: 448, height: 448, fit: "inside", withoutEnlargement: true })
      .webp({ quality: 74, effort: 3 }).toBuffer();
    if (!bytes.length || bytes.length > MAX_IMAGE_BYTES) return;
    const digest = createHash("sha256").update(bytes).digest("hex");
    await db.query(
      `insert into shopping_thumbnails (digest,image,expires_at) values ($1,$2,$3)
       on conflict (digest) do update set expires_at=greatest(shopping_thumbnails.expires_at,excluded.expires_at)`,
      [digest, new Uint8Array(bytes), new Date(now.getTime() + RETENTION_MS).toISOString()],
    );
    // A stable signed reference also lets Retake exclude the same photo on repeat requests.
    const token = await new SignJWT({ digest }).setProtectedHeader({ alg: "HS256" }).setAudience(AUDIENCE).sign(key(secret));
    return "/santa/photo/" + token;
  } catch {
    return;
  }
}

export async function readStoredShoppingPhoto(token: string, db: Db, secret: string, now: Date) {
  if (token.length > 512) return;
  try {
    const { payload } = await jwtVerify(token, key(secret), { algorithms: ["HS256"], audience: AUDIENCE });
    if (typeof payload.digest !== "string" || !DIGEST.test(payload.digest)) return;
    const { rows } = await db.query<{ image: Uint8Array; expires_at: Date }>(
      "select image,expires_at from shopping_thumbnails where digest=$1 and expires_at>$2", [payload.digest, now.toISOString()],
    );
    const row = rows[0];
    if (!row) return;
    const ttl = Math.min(86_400, Math.floor((new Date(row.expires_at).getTime() - now.getTime()) / 1000));
    return { bytes: Buffer.from(row.image), type: "image/webp", ttl: Math.max(0, ttl) };
  } catch {
    return;
  }
}
