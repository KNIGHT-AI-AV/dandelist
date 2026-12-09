import { createHash, createHmac } from "node:crypto";
import { SignatureV4 } from "@smithy/signature-v4";
import { describe, expect, it, vi } from "vitest";
import { NOVA_GROUNDING_USD, NOVA_MODEL, novaCandidates, novaCostUsd, novaGroundedAnswer, signAwsPost } from "../src/nova-search";

const credentials = { accessKeyId: "AKIDFIXTURE", secretAccessKey: "fixture/secret+key", sessionToken: "fixture-session-token" };
const now = new Date("2026-12-09T22:10:05.123Z");

/** Node's own hashes in the shape the AWS SDK's reference signer takes. */
class NodeSha256 {
  private hash;
  constructor(secret?: string | Uint8Array) { this.hash = secret ? createHmac("sha256", secret) : createHash("sha256"); }
  update(data: string | Uint8Array) { this.hash.update(data); }
  async digest() { return new Uint8Array(this.hash.digest()); }
  reset() { /* single use */ }
}

describe("Nova request signing", () => {
  it("signs a Converse call exactly as the AWS SDK's own Signature V4 signer does, session token included", async () => {
    const host = "bedrock-runtime.us-east-1.amazonaws.com";
    const path = `/model/${encodeURIComponent(NOVA_MODEL)}/converse`;
    const body = JSON.stringify({ messages: [{ role: "user", content: [{ text: "Rolex Daytona 116505 (Everose) — price?" }] }] });
    const mine = signAwsPost({ host, path, body, region: "us-east-1", service: "bedrock", credentials, now });
    const reference = await new SignatureV4({ service: "bedrock", region: "us-east-1", credentials, sha256: NodeSha256 as never, uriEscapePath: true, applyChecksum: false })
      .sign({ method: "POST", protocol: "https:", hostname: host, path, headers: { "content-type": "application/json", host }, body, query: {} } as never, { signingDate: now });
    expect(mine.authorization).toBe((reference as unknown as { headers: Record<string, string> }).headers.authorization);
    expect(mine["x-amz-security-token"]).toBe(credentials.sessionToken);
    expect(mine).not.toHaveProperty("host");
  });
});

const grounded = {
  output: { message: { content: [
    { toolUse: { name: "nova_grounding", toolUseId: "t1", type: "server_tool_use", input: { query: "q" } } },
    { toolResult: { toolUseId: "t1", status: "success", content: [{ text: "[HIDDEN]" }] } },
    { text: "- One retailer lists it at **$54,212**." },
    { citationsContent: { citations: [{ location: { web: { domain: "watches.example", url: "https://watches.example/daytona-116505" } } }] } },
    { text: ". - Another offers it for $59,995." },
    { citationsContent: { citations: [{ location: { web: { domain: "dealer.example", url: "https://dealer.example/rolex/116505" } } }] } },
    { citationsContent: { citations: [{ location: { web: { domain: "dealer.example", url: "https://dealer.example/rolex/116505" } } }] } },
  ] } },
  usage: { inputTokens: 180, outputTokens: 120 },
};

describe("Nova grounded answers", () => {
  it("posts one signed Converse call with the grounding tool and reads its cited pages with the sentence each one backs", async () => {
    let seen: { url: string; init: RequestInit } | undefined;
    const fetcher = vi.fn(async (url: string, init: RequestInit) => { seen = { url, init }; return Response.json(grounded); });
    const answer = await novaGroundedAnswer({ fetcher: fetcher as never, credentials: async () => credentials, now: () => now,
      signal: new AbortController().signal, instructions: "Find prices.", query: "Rolex Daytona 116505", maxTokens: 512 });
    expect(seen!.url).toBe("https://bedrock-runtime.us-east-1.amazonaws.com/model/us.amazon.nova-2-lite-v1%3A0/converse");
    const sent = JSON.parse(String(seen!.init.body));
    expect(sent.toolConfig).toEqual({ tools: [{ systemTool: { name: "nova_grounding" } }] });
    expect(sent.inferenceConfig).toEqual({ maxTokens: 512 });
    expect((seen!.init.headers as Record<string, string>).authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIDFIXTURE\//);
    expect(answer.grounded).toBe(true);
    expect(answer.citations.map(c => c.url)).toEqual(["https://watches.example/daytona-116505", "https://dealer.example/rolex/116505", "https://dealer.example/rolex/116505"]);
    expect(novaCandidates(answer)).toEqual([
      { name: "watches.example: One retailer lists it at $54,212.", url: "https://watches.example/daytona-116505" },
      { name: "dealer.example: Another offers it for $59,995.", url: "https://dealer.example/rolex/116505" },
    ]);
    expect(novaCostUsd(answer.usage, answer.grounded)).toBeCloseTo(NOVA_GROUNDING_USD + 180 * 0.33e-6 + 120 * 2.75e-6, 9);
  });

  it("throws on a refused call instead of returning an empty answer", async () => {
    const fetcher = vi.fn(async () => Response.json({ message: "not authorized" }, { status: 403 }));
    await expect(novaGroundedAnswer({ fetcher: fetcher as never, credentials: async () => credentials, now: () => now,
      signal: new AbortController().signal, instructions: "x", query: "y", maxTokens: 64 })).rejects.toThrow(/403/);
  });

  it("counts the grounding fee whenever the tool ran, even when the answer cites nothing", async () => {
    const reply = { output: { message: { content: [grounded.output.message.content[0], { text: "Nothing found." }] } }, usage: grounded.usage };
    const answer = await novaGroundedAnswer({ fetcher: (async () => Response.json(reply)) as never, credentials: async () => credentials,
      now: () => now, signal: new AbortController().signal, instructions: "x", query: "y", maxTokens: 64 });
    expect(answer.grounded).toBe(true);
    expect(novaCandidates(answer)).toEqual([]);
  });
});
