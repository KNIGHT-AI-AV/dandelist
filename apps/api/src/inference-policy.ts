/**
 * Admission boundary for the selected direct-Haiku route, shared by all application inference.
 * Funding is a private operator attestation, not a live balance lookup or an account-wide cash guarantee.
 * The composition root must supply the verified provider transport and atomic ledger reservation runner.
 */
import { z } from "zod";

const models = { "anthropic-api": ["claude-haiku-5-5"], "aws-bedrock": [] } as const;
const provider = z.enum(["anthropic-api", "aws-bedrock"]);
const capability = z.enum(["text", "vision", "app-tools", "web-search"]);
const money = z.number().finite().positive();
const policySchema = z.object({
  provider,
  billingAccountId: z.string().min(1),
  modelId: z.string().min(1),
  funding: z.object({
    verified: z.literal(true),
    receiptId: z.string().min(1),
    provider,
    billingAccountId: z.string().min(1),
    modelIds: z.array(z.string()).min(1),
    capabilities: z.array(capability).min(1),
    checkedAtMs: z.number().finite(),
    expiresAtMs: z.number().finite(),
    eligibleRemainingUsd: money,
    /** MG-0175 credit-only attestation. All three are required together; any one alone fails closed. */
    paymentMethodOnFile: z.boolean().optional(),
    workspaceMonthlyCapUsd: money.optional(),
    keyExpiresAtMs: z.number().finite().optional(),
  }).strict(),
  limits: z.object({
    callUsd: money,
    dailyUsd: money,
    totalUsd: money,
    /** Global UTC-month ceiling. Required with, and only with, a credit-only attestation. */
    monthlyUsd: money.optional(),
    inputBytes: z.number().int().min(1).max(8_388_608),
    outputTokens: z.number().int().min(1).max(2048),
    toolCalls: z.number().int().min(0).max(8),
  }).strict(),
}).strict();
export type NoMetaPolicy = z.infer<typeof policySchema>;
type Policy = NoMetaPolicy;
export interface NoMetaDispatch {
  provider: Policy["provider"];
  billingAccountId: string;
  modelId: string;
  endpoint: string;
  receiptId: string;
  maximumChargeUsd: number;
  limits: Policy["limits"];
  capability: z.infer<typeof capability>;
  body: Record<string, unknown>;
  signal?: AbortSignal;
}
export type NoMetaReservation = <T>(dispatch: NoMetaDispatch, run: () => Promise<T>) => Promise<T>;
export class InferencePolicyError extends Error {}
const fail = (message: string): never => { throw new InferencePolicyError(message); };
const DAY_MS = 24 * 60 * 60_000;
/** A credit-only attestation (no payment method, provider-side cap) may last up to 30 days, never past the key. */
export const CREDIT_ONLY_MAX_MS = 30 * DAY_MS;
/** The highest provider-side workspace monthly cap a credit-only attestation may record (owner, 2026-11-28). */
export const CREDIT_ONLY_MAX_WORKSPACE_USD = 25;

/** The longest admissible attestation window for this receipt. Inconsistent credit-only fields fail closed. */
function attestationWindow(p: Policy): number {
  const f = p.funding, fields = [f.paymentMethodOnFile, f.workspaceMonthlyCapUsd, f.keyExpiresAtMs];
  const present = fields.filter(v => v !== undefined).length;
  if (present === 0) {
    if (p.limits.monthlyUsd !== undefined) fail("A monthly ceiling needs a credit-only funding attestation");
    return DAY_MS;
  }
  if (present !== fields.length) fail("Credit-only funding attestation is incomplete");
  if (f.workspaceMonthlyCapUsd! > CREDIT_ONLY_MAX_WORKSPACE_USD) fail("Workspace monthly cap exceeds the credit-only bound");
  if (f.expiresAtMs > f.keyExpiresAtMs!) fail("Funding receipt outlives the provider key");
  if (p.limits.monthlyUsd === undefined || p.limits.monthlyUsd > f.workspaceMonthlyCapUsd! || p.limits.dailyUsd > p.limits.monthlyUsd) fail("Monthly ceiling exceeds the attested workspace cap");
  // A payment method on file could be charged cash, so it keeps the original one-day window.
  return f.paymentMethodOnFile === false ? CREDIT_ONLY_MAX_MS : DAY_MS;
}

function admit(p: Policy, now: number) {
  if (!(models[p.provider] as readonly string[]).includes(p.modelId)) fail("Model is not on the non-Meta allowlist");
  const f = p.funding;
  if (f.provider !== p.provider || f.billingAccountId !== p.billingAccountId || !f.modelIds.includes(p.modelId)) fail("Funding receipt does not match the billing route and model");
  const window = attestationWindow(p);
  if (!Number.isFinite(now) || f.checkedAtMs > now || f.expiresAtMs <= now || f.expiresAtMs <= f.checkedAtMs || f.expiresAtMs - f.checkedAtMs > window || now - f.checkedAtMs > window) fail("Funding receipt is not current");
  if (f.keyExpiresAtMs !== undefined && f.keyExpiresAtMs <= now) fail("Funding receipt is not current");
  if (p.limits.callUsd > p.limits.dailyUsd || p.limits.dailyUsd > p.limits.totalUsd || p.limits.totalUsd > f.eligibleRemainingUsd) fail("Approved limits exceed the attested allowance");
}

export function readNoMetaPolicy(configuration: unknown, now: number): NoMetaPolicy {
  const parsed = policySchema.safeParse(configuration);
  if (!parsed.success) fail("An explicit verified funding policy is required");
  const policy = structuredClone(parsed.data!);
  admit(policy, now);
  return policy;
}

/** No implicit provider, endpoint, fallback or retry. Recheck funding before every reserved dispatch. */
export function createNoMetaDispatcher<T>(configuration: unknown, send: (dispatch: NoMetaDispatch) => Promise<T>, reserveAndRun: NoMetaReservation, now = Date.now) {
  const policy = readNoMetaPolicy(configuration, now());
  if (typeof send !== "function" || typeof reserveAndRun !== "function") fail("Transport and reservation runner are required");
  return async (request: { capability: string; body: Record<string, unknown>; maximumChargeUsd: number; signal?: AbortSignal }): Promise<T> => {
    admit(policy, now());
    if (request.signal?.aborted) throw request.signal.reason ?? new Error("Inference cancelled");
    const kind = capability.safeParse(request.capability);
    if (!kind.success || !policy.funding.capabilities.includes(kind.data!)) fail("Capability is not funded");
    if (!Number.isFinite(request.maximumChargeUsd) || request.maximumChargeUsd <= 0 || request.maximumChargeUsd > policy.limits.callUsd) fail("Call has no admissible worst-case cost bound");
    const body = structuredClone(request.body);
    if (Object.keys(body).some(k => ["base_url", "baseURL", "endpoint", "headers", "api_key", "fallbacks", "service_tier"].includes(k))) fail("Request cannot override its billing route");
    if (body.model !== undefined && body.model !== policy.modelId) fail("Request cannot change its approved model");
    // Only app-owned tools and the explicitly funded, separately bounded hosted search are admitted.
    if (body.tools !== undefined && (!Array.isArray(body.tools) || body.tools.some(t => !t || typeof t !== "object" || (t.type !== "function" && !(t.type === "web_search" && policy.funding.capabilities.includes("web-search")))))) fail("Hosted or unknown tools are not admitted");
    if (Array.isArray(body.tools) && body.tools.some(t => t.type === "function") && !policy.funding.capabilities.includes("app-tools")) fail("App-owned tools are not funded");
    if (Array.isArray(body.tools) && (body.tools.length > 64 || (body.tools.length > 0 && policy.limits.toolCalls === 0))) fail("Tool declarations exceed their bound");
    const output = body.max_output_tokens ?? policy.limits.outputTokens;
    if (typeof output !== "number" || !Number.isInteger(output) || output <= 0 || output > policy.limits.outputTokens) fail("Output exceeds its bound");
    body.model = policy.modelId;
    body.max_output_tokens = output;
    const toolLimit = body.max_tool_calls ?? policy.limits.toolCalls;
    if (typeof toolLimit !== "number" || !Number.isInteger(toolLimit) || toolLimit < 0) fail("Tool calls exceed their bound");
    body.max_tool_calls = Math.min(Number(toolLimit), policy.limits.toolCalls);
    if (Buffer.byteLength(JSON.stringify(body)) > policy.limits.inputBytes) fail("Request exceeds its input bound");
    const dispatch: NoMetaDispatch = {
      provider: policy.provider, billingAccountId: policy.billingAccountId, modelId: policy.modelId,
      endpoint: policy.provider === "anthropic-api" ? "https://api.anthropic.com" : "https://bedrock-runtime.us-east-1.amazonaws.com",
      receiptId: policy.funding.receiptId, maximumChargeUsd: request.maximumChargeUsd,
      limits: { ...policy.limits }, capability: kind.data!, body, signal: request.signal,
    };
    let sent = false;
    return reserveAndRun({ ...dispatch, limits: { ...policy.limits }, body: structuredClone(body) }, async () => {
      // A reservation must not become permission for a delayed/repeated call or a mutated route.
      admit(policy, now());
      if (sent) fail("A reservation permits only one dispatch");
      if (request.signal?.aborted) throw request.signal.reason ?? new Error("Inference cancelled");
      sent = true;
      return send({ ...dispatch, limits: { ...policy.limits }, body: structuredClone(body),
        provider: policy.provider, billingAccountId: policy.billingAccountId, modelId: policy.modelId,
        endpoint: policy.provider === "anthropic-api" ? "https://api.anthropic.com" : "https://bedrock-runtime.us-east-1.amazonaws.com" });
    });
  };
}
