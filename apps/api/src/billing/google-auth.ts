import { createRemoteJWKSet, importPKCS8, jwtVerify, SignJWT, type JWTVerifyGetKey as JwtResolver } from "jose";
import type { GooglePushAuthenticator } from "./google";

/** Verify signed OIDC claims as well as the specifically authorized Pub/Sub service-account identity. */
export class GoogleOidcAuthenticator implements GooglePushAuthenticator {
  constructor(private audience: string, private email: string,
    private resolveJwks: JwtResolver = createRemoteJWKSet(new URL("https://www.googleapis.com/oauth2/v3/certs"))) {}
  async verify(authorization: string): Promise<void> {
    if (!/^Bearer \S+$/.test(authorization)) throw new Error("google_push_token_missing");
    const { payload } = await jwtVerify(authorization.slice(7), this.resolveJwks, {
      algorithms: ["RS256"], audience: this.audience, issuer: ["https://accounts.google.com", "accounts.google.com"],
      requiredClaims: ["exp", "iat", "sub"], maxTokenAge: "1h",
    });
    if (payload.email !== this.email || payload.email_verified !== true) throw new Error("google_push_identity");
  }
}

/** Read-only Play scope. Credentials stay server-side; no purchase acknowledgement or store mutation. */
export function googlePlayAccessToken(account: { client_email: string; private_key: string }, request: typeof fetch = fetch) {
  let cached: { token: string; until: number } | undefined;
  return async () => {
    if (cached && cached.until > Date.now() + 60_000) return cached.token;
    const key = await importPKCS8(account.private_key, "RS256");
    const assertion = await new SignJWT({ scope: "https://www.googleapis.com/auth/androidpublisher" })
      .setProtectedHeader({ alg: "RS256" }).setIssuer(account.client_email).setAudience("https://oauth2.googleapis.com/token")
      .setIssuedAt().setExpirationTime("1h").sign(key);
    const response = await request("https://oauth2.googleapis.com/token", {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(15_000),
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }).toString(),
    });
    if (!response.ok) throw new Error("google_identity_unavailable");
    const value = await response.json() as { access_token?: string; expires_in?: number };
    if (!value.access_token || !Number.isFinite(value.expires_in) || value.expires_in! <= 60) throw new Error("google_identity_invalid");
    cached = { token: value.access_token, until: Date.now() + Math.min(value.expires_in!, 3600) * 1000 };
    return cached.token;
  };
}
