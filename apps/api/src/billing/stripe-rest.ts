import { createHmac, timingSafeEqual } from "node:crypto";

/** https://docs.stripe.com/api/versioning (2026-11-28). Match the webhook endpoint version. */
export const STRIPE_VERSION = "2026-11-18.endive";
export interface StripeTransport {
  request<T>(method: "GET" | "POST" | "DELETE", path: string, fields?: Record<string, string>, key?: string): Promise<T>;
}
export class StripeError extends Error {
  constructor(readonly status: number) { super(`stripe_http_${status}`); }
}
/** Fixed origin and bounded I/O; no provider response bodies or credentials escape this boundary. */
export function stripeTransport(secret: string, fetchImpl: typeof fetch = fetch): StripeTransport {
  return {
    async request<T>(method: "GET" | "POST" | "DELETE", path: string, fields: Record<string, string> = {}, key?: string): Promise<T> {
      if (!/^\/v1\/[a-z_\/0-9]+$/i.test(path)) throw new Error("stripe_path");
      const form = new URLSearchParams(fields);
      const res = await fetchImpl(`https://api.stripe.com${path}${method === "GET" && form.size ? `?${form}` : ""}`, {
        method, redirect: "error", signal: AbortSignal.timeout(15_000),
        headers: { Authorization: `Bearer ${secret}`, "Stripe-Version": STRIPE_VERSION,
          "Content-Type": "application/x-www-form-urlencoded", ...(key ? { "Idempotency-Key": key } : {}) },
        ...(method !== "GET" ? { body: form.toString() } : {}),
      });
      if (!res.ok) throw new StripeError(res.status);
      return await res.json() as T;
    },
  };
}

/** Authenticate the original bytes, before decoding JSON. Rotation can supply multiple v1 values. */
export function verifyStripeSignature(raw: Uint8Array, header: string, secret: string, nowMs: number): void {
  const parts = header.split(",").map(p => p.trim().split("="));
  const timestamps = parts.filter(([k]) => k === "t");
  const stamp = timestamps[0]?.[1] ?? "";
  if (timestamps.length !== 1 || !/^\d+$/.test(stamp) || Math.abs(nowMs / 1000 - Number(stamp)) > 300) throw new Error("stripe_signature_time");
  const expected = createHmac("sha256", secret).update(stamp + ".").update(raw).digest();
  let valid = false;
  for (const [kind, value] of parts) {
    if (kind !== "v1" || !/^[a-f0-9]{64}$/i.test(value ?? "")) continue;
    const match = timingSafeEqual(expected, Buffer.from(value!, "hex"));
    valid = match || valid;
  }
  if (!valid) throw new Error("stripe_signature");
}
