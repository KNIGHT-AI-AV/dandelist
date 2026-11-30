import { z } from "zod";

/**
 * A keyless Google identity: App Runner's own AWS role is exchanged through Google Workload Identity Federation for a
 * short-lived token of one dedicated service account (play-review-workload.ts). No key file exists to leak or rotate.
 * Production purchase checks and the isolated reviewer path each name their own account; they must differ.
 */
export const playWorkload = z.object({
  client_email: z.string().regex(/^[a-z0-9][a-z0-9-]{4,29}@[a-z][a-z0-9-]{4,28}[a-z0-9]\.iam\.gserviceaccount\.com$/),
  audience: z.string().regex(/^\/\/iam\.googleapis\.com\/projects\/[1-9]\d{5,19}\/locations\/global\/workloadIdentityPools\/[a-z0-9-]{4,32}\/providers\/[a-z0-9-]{4,32}$/),
  aws_region: z.string().regex(/^(?:us|eu|ap|ca|sa|me|af|il|mx)-[a-z]+(?:-[a-z]+)*-[1-9]\d*$/),
  aws_role_arn: z.string().regex(/^arn:aws:iam::[0-9]{12}:role\/[A-Za-z0-9+=,.@_-]{1,64}$/),
}).strict();
export type PlayWorkload = z.infer<typeof playWorkload>;

type ProductionPlaySettings = { BILLING_GOOGLE_SERVICE_ACCOUNT_JSON?: string; BILLING_GOOGLE_WORKLOAD_IDENTITY_JSON?: string };

/** The production Play identity: a service-account key document or a keyless workload binding, never both. */
export function productionPlayIdentity(env: ProductionPlaySettings):
  | { kind: "pem"; binding: { client_email: string; private_key: string } }
  | { kind: "workload"; binding: PlayWorkload }
  | undefined {
  const pem = env.BILLING_GOOGLE_SERVICE_ACCOUNT_JSON;
  const workload = env.BILLING_GOOGLE_WORKLOAD_IDENTITY_JSON;
  if (!pem && !workload) return undefined;
  if (pem && workload) throw new Error("Invalid Google billing identity");
  try {
    if (workload) return { kind: "workload", binding: playWorkload.parse(JSON.parse(workload)) };
    const account = JSON.parse(pem!) as { client_email?: unknown; private_key?: unknown };
    if (typeof account?.client_email !== "string" || typeof account.private_key !== "string" || !account.private_key.includes("BEGIN PRIVATE KEY")) throw new Error();
    return { kind: "pem", binding: { client_email: account.client_email, private_key: account.private_key } };
  } catch {
    throw new Error("Invalid Google billing identity");
  }
}
