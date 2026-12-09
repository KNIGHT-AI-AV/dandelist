import { createHash, createHmac } from "node:crypto";
import { fromHttp } from "@aws-sdk/credential-provider-http";
import { reviewContainerUri } from "./billing/play-review-workload";
import type { SellerCandidate } from "./seller-candidates";

/**
 * Amazon Nova 2 Lite with Web Grounding on Bedrock: the backup web search when Claude's search finds nothing (owner,
 * 2026-12-09: "Claude + AWS backup", about $0.035 a search from the AWS Activate credit). It runs as the API's own
 * App Runner role (IAM inline policy DandelistNovaWebSearch: InvokeModel on Nova 2 Lite, InvokeTool on
 * system-tool/amazon.nova_grounding). Requests are signed here so the API image needs no Bedrock SDK.
 */
export const NOVA_MODEL = "us.amazon.nova-2-lite-v1:0";
export const NOVA_REGION = "us-east-1";

/** Public Bedrock prices, us-east-1 (read 2026-12-09): Web Grounding per request, Nova 2 Lite tokens per million. */
export const NOVA_GROUNDING_USD = 0.03;
const INPUT_USD_PER_TOKEN = 0.33 / 1e6;
const OUTPUT_USD_PER_TOKEN = 2.75 / 1e6;

export type AwsCredentials = { accessKeyId: string; secretAccessKey: string; sessionToken?: string };
export type NovaUsage = { inputTokens: number; outputTokens: number };
/** A cited page, with the sentence of the answer it backs (for a price search, usually the price the page states). */
export type NovaCitation = { url: string; title: string; context: string };
export type NovaAnswer = { text: string; citations: NovaCitation[]; usage: NovaUsage; grounded: boolean };

const sha256 = (data: string) => createHash("sha256").update(data, "utf8").digest("hex");
const hmac = (key: Buffer | string, data: string) => createHmac("sha256", key).update(data, "utf8").digest();
/** RFC 3986 escaping, as SigV4 wants it: encodeURIComponent leaves !'()* alone. */
const rfc3986 = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/**
 * AWS Signature Version 4 headers for a JSON POST. `path` is the request path as sent (each segment escaped once);
 * the canonical path escapes each segment again, as AWS's SDKs do for every service except S3.
 */
export function signAwsPost(o: { host: string; path: string; body: string; region: string; service: string; credentials: AwsCredentials; now: Date }): Record<string, string> {
  const amzDate = o.now.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const day = amzDate.slice(0, 8);
  const headers: Record<string, string> = {
    "content-type": "application/json",
    host: o.host,
    "x-amz-date": amzDate,
    ...(o.credentials.sessionToken ? { "x-amz-security-token": o.credentials.sessionToken } : {}),
  };
  const names = Object.keys(headers).sort();
  const canonicalPath = o.path.split("/").map(rfc3986).join("/");
  const canonical = ["POST", canonicalPath, "", ...names.map((n) => `${n}:${headers[n]!.trim()}`), "", names.join(";"), sha256(o.body)].join("\n");
  const scope = `${day}/${o.region}/${o.service}/aws4_request`;
  const toSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256(canonical)].join("\n");
  const key = hmac(hmac(hmac(hmac(`AWS4${o.credentials.secretAccessKey}`, day), o.region), o.service), "aws4_request");
  const signature = createHmac("sha256", key).update(toSign, "utf8").digest("hex");
  const { host: _host, ...sent } = headers;
  return { ...sent, authorization: `AWS4-HMAC-SHA256 Credential=${o.credentials.accessKeyId}/${scope}, SignedHeaders=${names.join(";")}, Signature=${signature}` };
}

/** What a grounded call costs: one Web Grounding request plus its tokens. */
export function novaCostUsd(usage: NovaUsage, grounded = true): number {
  return (grounded ? NOVA_GROUNDING_USD : 0) + usage.inputTokens * INPUT_USD_PER_TOKEN + usage.outputTokens * OUTPUT_USD_PER_TOKEN;
}

type Block = { text?: unknown; toolUse?: { name?: unknown }; citationsContent?: { citations?: { title?: unknown; location?: { web?: { url?: unknown; domain?: unknown } } }[] } };

/** One Converse call to Nova 2 Lite with the nova_grounding system tool. Throws on any non-200 answer. */
export async function novaGroundedAnswer(o: {
  fetcher: typeof fetch; credentials: () => Promise<AwsCredentials>; now: () => Date; signal: AbortSignal;
  instructions: string; query: string; maxTokens: number;
}): Promise<NovaAnswer> {
  const host = `bedrock-runtime.${NOVA_REGION}.amazonaws.com`;
  const path = `/model/${encodeURIComponent(NOVA_MODEL)}/converse`;
  const body = JSON.stringify({
    system: [{ text: o.instructions }],
    messages: [{ role: "user", content: [{ text: o.query }] }],
    // No forced temperature: at 0 Nova repeated one price until the token cap (2026-12-09 probe).
    inferenceConfig: { maxTokens: o.maxTokens },
    toolConfig: { tools: [{ systemTool: { name: "nova_grounding" } }] },
  });
  const headers = signAwsPost({ host, path, body, region: NOVA_REGION, service: "bedrock", credentials: await o.credentials(), now: o.now() });
  o.signal.throwIfAborted();
  const res = await o.fetcher(`https://${host}${path}`, { method: "POST", headers: { ...headers, accept: "application/json" }, body, signal: o.signal, redirect: "error" });
  const json = (await res.json().catch(() => null)) as { output?: { message?: { content?: Block[] } }; usage?: { inputTokens?: unknown; outputTokens?: unknown } } | null;
  if (!res.ok || !json) throw new Error(`Nova answered ${res.status}`);
  const blocks = json.output?.message?.content ?? [];
  let text = "", context = "", toolRan = false;
  const citations: NovaCitation[] = [];
  for (const block of blocks) {
    if (block.toolUse?.name === "nova_grounding") toolRan = true;
    // Nova answers as text blocks, each followed by the citations that back it.
    if (typeof block.text === "string") { text += block.text; context = block.text; }
    for (const c of block.citationsContent?.citations ?? []) {
      const url = c.location?.web?.url;
      if (typeof url !== "string") continue;
      const title = typeof c.title === "string" ? c.title : typeof c.location?.web?.domain === "string" ? c.location.web.domain : "";
      citations.push({ url, title, context });
    }
  }
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0);
  // The grounding fee is charged when the tool runs, cited or not: book it whenever it ran.
  return { text, citations, usage: { inputTokens: n(json.usage?.inputTokens), outputTokens: n(json.usage?.outputTokens) }, grounded: toolRan || citations.length > 0 };
}

const clean = (s: string) => s.replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, " ").replace(/\*\*|__|`/g, "").replace(/^[\s.,;:*•-]+/, "").replace(/\s+/g, " ").trim();

/** One candidate per cited page, named by its site and the sentence it backs. Links and prices are still checked by the readers. */
export function novaCandidates(answer: NovaAnswer): SellerCandidate[] {
  const seen = new Set<string>();
  return answer.citations.flatMap(({ url, title, context }) => {
    if (seen.has(url)) return [];
    seen.add(url);
    const said = clean(context).slice(0, 160);
    const site = clean(title).slice(0, 60);
    return [{ name: [site, said].filter(Boolean).join(": ") || url, url }];
  });
}

/**
 * The App Runner role's credentials, from the runtime's container endpoint only (the same guard as Play review), kept
 * until five minutes before they expire.
 */
export function containerRoleCredentials(region = NOVA_REGION): () => Promise<AwsCredentials> {
  let provider: ReturnType<typeof fromHttp> | undefined;
  let held: { credentials: AwsCredentials; until: number } | undefined;
  return async () => {
    if (held && Date.now() < held.until) return held.credentials;
    provider ??= fromHttp({ awsContainerCredentialsFullUri: reviewContainerUri(region, process.env), timeout: 1500, maxRetries: 1 });
    const c = await provider();
    const credentials = { accessKeyId: c.accessKeyId, secretAccessKey: c.secretAccessKey, ...(c.sessionToken ? { sessionToken: c.sessionToken } : {}) };
    held = { credentials, until: (c.expiration?.getTime() ?? Date.now() + 600_000) - 300_000 };
    return credentials;
  };
}
