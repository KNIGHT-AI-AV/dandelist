import { Socket } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { reviewContainerUri, reviewPlayWorkloadAccessToken } from "../src/billing/play-review-workload";
import { PlaySubscriptionClient } from "../src/billing/play-client";

const binding = {
  client_email: "dandelist-review@fixture-project.iam.gserviceaccount.com",
  audience: "//iam.googleapis.com/projects/1234567890/locations/global/workloadIdentityPools/review-pool/providers/aws-review",
  aws_region: "us-east-1",
  aws_role_arn: "arn:aws:iam::000000000001:role/dandelist-review-fixture",
};
const caller = { Account: "000000000001", Arn: "arn:aws:sts::000000000001:assumed-role/dandelist-review-fixture/session" };
const role = () => ({
  accessKeyId: "ASIAFIXTUREONLY",
  secretAccessKey: "synthetic-aws-secret-never-used",
  sessionToken: "synthetic-aws-session",
  expiration: new Date(Date.now() + 600_000),
});
const exchangeUrl = "https://sts.googleapis.com/v1/token";
const impersonateUrl = "https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/" + binding.client_email + ":generateAccessToken";

function endpoints() {
  return vi.fn<typeof fetch>(async (input, init) => {
    const request = new Request(input, init);
    expect(request.method).toBe("POST");
    if (request.url === exchangeUrl) {
      const body = new URLSearchParams(await request.text());
      expect(body.get("audience")).toBe(binding.audience);
      const assertion = JSON.parse(decodeURIComponent(body.get("subject_token")!));
      const signedEndpoint = new URL(assertion.url);
      expect(signedEndpoint.origin).toBe("https://sts.us-east-1.amazonaws.com");
      expect(signedEndpoint.searchParams.get("Action")).toBe("GetCallerIdentity");
      expect(assertion.method).toBe("POST");
      expect(assertion.headers).toContainEqual({ key: "x-goog-cloud-target-resource", value: binding.audience });
      return Response.json({ access_token: "synthetic-federated-only", token_type: "Bearer", expires_in: 3600 });
    }
    expect(request.url).toBe(impersonateUrl);
    expect(request.headers.get("authorization")).toBe("Bearer synthetic-federated-only");
    const requestBody = (await request.json()) as { scope?: unknown };
    expect(requestBody.scope).toEqual(["https://www.googleapis.com/auth/androidpublisher"]);
    return Response.json({ accessToken: "synthetic-play-access", expireTime: new Date(Date.now() + 3_600_000).toISOString() });
  });
}

let denied: MockInstance<Socket["connect"]>;
beforeEach(() => {
  denied = vi.spyOn(Socket.prototype, "connect").mockImplementation(() => { throw new Error("Test denied outbound network"); });
});
afterEach(() => {
  try {
    expect(denied).not.toHaveBeenCalled();
  } finally {
    denied.mockRestore();
    vi.useRealTimers();
  }
});

describe("App Runner Play review workload", () => {
  it("uses only the App Runner container link-local address with the configured region", () => {
    expect(reviewContainerUri("us-east-1", { AWS_CONTAINER_CREDENTIALS_RELATIVE_URI: "/v2/credentials/fixture", AWS_REGION: "us-east-1" }))
      .toBe("http://169.254.170.2/v2/credentials/fixture");
    expect(reviewContainerUri("us-east-1", { AWS_CONTAINER_CREDENTIALS_FULL_URI: "http://169.254.170.2/v2/credentials/fixture" }))
      .toBe("http://169.254.170.2/v2/credentials/fixture");
  });

  it.each([
    { AWS_ACCESS_KEY_ID: "fixture-static" },
    { AWS_PROFILE: "fixture-other" },
    { AWS_CONTAINER_CREDENTIALS_RELATIVE_URI: "//169.254.169.254/latest/meta-data/iam" },
    { AWS_CONTAINER_CREDENTIALS_FULL_URI: "http://169.254.169.254/latest/meta-data/iam" },
    { AWS_CONTAINER_CREDENTIALS_FULL_URI: "https://example.invalid/credentials" },
    { AWS_CONTAINER_CREDENTIALS_RELATIVE_URI: "/v2/credentials/fixture", AWS_REGION: "us-west-2" },
  ])("denies a missing, foreign or wrong-region AWS provider", env => {
    expect(() => reviewContainerUri("us-east-1", env)).toThrow();
  });

  it("uses the expected assumed role, Google token endpoints, final scope and rotation", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const credentials = vi.fn(async () => role());
    const identity = vi.fn(async () => caller);
    const fetchImplementation = endpoints();
    const get = reviewPlayWorkloadAccessToken(binding, { credentials, identity, transporterOptions: { fetchImplementation } });
    expect(await Promise.all([get(), get()])).toEqual(["synthetic-play-access", "synthetic-play-access"]);
    expect(credentials).toHaveBeenCalledTimes(1);
    expect(identity).toHaveBeenCalledTimes(1);
    expect(fetchImplementation).toHaveBeenCalledTimes(2);
    vi.setSystemTime(Date.now() + 3_601_000);
    expect(await get()).toBe("synthetic-play-access");
    expect(credentials).toHaveBeenCalledTimes(2);
    expect(identity).toHaveBeenCalledTimes(2);
    expect(fetchImplementation).toHaveBeenCalledTimes(4);
    const readPlay = vi.fn<typeof fetch>(async (input, init) => {
      const request = new Request(input, init);
      expect(request.url).toBe("https://androidpublisher.googleapis.com/androidpublisher/v3/applications/com.knightaiav.dandelist/purchases/subscriptionsv2/tokens/synthetic-purchase");
      expect(request.headers.get("authorization")).toBe("Bearer synthetic-play-access");
      return Response.json({ subscriptionState: "SUBSCRIPTION_STATE_EXPIRED", latestOrderId: "GPA.1234-1234-1234-12345", lineItems: [{ productId: "fixture", expiryTime: "2026-11-01T00:00:00Z" }], testPurchase: {} });
    });
    const play = new PlaySubscriptionClient(get, readPlay);
    expect((await play.getSubscription("com.knightaiav.dandelist", "synthetic-purchase")).testPurchase).toEqual({});
    await expect(play.getSubscription("com.another.app", "synthetic-purchase")).rejects.toThrow(/Invalid Play/);
    expect(readPlay).toHaveBeenCalledTimes(1);
  });

  it.each([
    { ...caller, Account: "000000000002" },
    { ...caller, Arn: caller.Arn.replace("fixture/session", "fixture-other/session") },
    { ...caller, Arn: "arn:aws:iam::000000000001:user/not-a-role" },
  ])("never sends a Google request for a wrong AWS identity", async proof => {
    const fetchImplementation = endpoints();
    const get = reviewPlayWorkloadAccessToken(binding, {
      credentials: async () => role(), identity: async () => proof, transporterOptions: { fetchImplementation },
    });
    await expect(get()).rejects.toThrow(/^Play identity unavailable$/);
    expect(fetchImplementation).not.toHaveBeenCalled();
  });

  it("does not use Google or try a fallback when AWS credentials cannot be refreshed", async () => {
    const fetchImplementation = endpoints();
    const identity = vi.fn(async () => caller);
    const get = reviewPlayWorkloadAccessToken(binding, {
      credentials: async () => ({ ...role(), expiration: new Date(Date.now() - 1) }), identity, transporterOptions: { fetchImplementation },
    });
    await expect(get()).rejects.toThrow(/^Play identity unavailable$/);
    expect(identity).not.toHaveBeenCalled();
    expect(fetchImplementation).not.toHaveBeenCalled();
  });

  it("sanitizes a failing token exchange before the publisher can see an error or token", async () => {
    const fetchImplementation = vi.fn<typeof fetch>(async () => Response.json({ error: "synthetic-sensitive-error" }, { status: 403 }));
    const token = reviewPlayWorkloadAccessToken(binding, { credentials: async () => role(), identity: async () => caller, transporterOptions: { fetchImplementation } });
    await expect(token()).rejects.toThrow(/^Play identity unavailable$/);
    expect(fetchImplementation).toHaveBeenCalledTimes(1);
  });
});
