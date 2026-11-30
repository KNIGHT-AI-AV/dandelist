import { GetCallerIdentityCommand, STSClient } from "@aws-sdk/client-sts";
import { fromHttp } from "@aws-sdk/credential-provider-http";
import { AwsClient, type AwsClientOptions, type AwsSecurityCredentialsSupplier } from "google-auth-library";
import { StsCredentials } from "google-auth-library/build/src/auth/stscredentials.js";
import type { ReviewPlayWorkload } from "./review-env";

const scope = "https://www.googleapis.com/auth/androidpublisher";
const subjectType = "urn:ietf:params:aws:token-type:aws4_request";
const containerOrigin = "http://169.254.170.2";
const googleSts = "https://sts.googleapis.com/v1/token";

type Credentials = Awaited<ReturnType<ReturnType<typeof fromHttp>>>;
type ReviewTransport = Pick<AwsClientOptions, "transporterOptions">;
type ReviewSources = ReviewTransport & {
  credentials?: () => Promise<Credentials>;
  identity?: (credentials: Credentials) => Promise<{ Account?: string; Arn?: string }>;
};

/** Only the runtime's container endpoint can supply App Runner's role. Never fall back to EC2, profiles or static keys. */
export function reviewContainerUri(region: string, env: NodeJS.ProcessEnv): string {
  if ([env.AWS_REGION, env.AWS_DEFAULT_REGION].some(value => value && value !== region)) throw new Error("Play review AWS region differs");
  const relative = env.AWS_CONTAINER_CREDENTIALS_RELATIVE_URI;
  const raw = relative || env.AWS_CONTAINER_CREDENTIALS_FULL_URI;
  if (!raw || (relative && !relative.startsWith("/"))) throw new Error("Play review container role is unavailable");
  const url = relative ? new URL(raw, containerOrigin) : new URL(raw);
  if (url.origin !== containerOrigin || url.username || url.password || url.search || url.hash || url.pathname === "/") {
    throw new Error("Play review container endpoint differs");
  }
  return url.href;
}

function containerCredentials(region: string) {
  let provider: ReturnType<typeof fromHttp> | undefined;
  return () => {
    provider ??= fromHttp({ awsContainerCredentialsFullUri: reviewContainerUri(region, process.env), timeout: 1500, maxRetries: 1 });
    return provider();
  };
}

async function roleIdentity(region: string, credentials: Credentials) {
  const sts = new STSClient({
    region, credentials, maxAttempts: 1, endpoint: `https://sts.${region}.amazonaws.com`,
  });
  try {
    return await sts.send(new GetCallerIdentityCommand({}), { abortSignal: AbortSignal.timeout(5000) });
  } finally {
    sts.destroy();
  }
}

function roleSupplier(binding: ReviewPlayWorkload, sources: ReviewSources): AwsSecurityCredentialsSupplier {
  const getCredentials = sources.credentials ?? containerCredentials(binding.aws_region);
  const identify = sources.identity ?? ((value) => roleIdentity(binding.aws_region, value));
  const [, account, role] = binding.aws_role_arn.match(/^arn:aws:iam::([0-9]{12}):role\/(.+)$/)!;
  const prefix = `arn:aws:sts::${account}:assumed-role/${role}/`;
  let cached: Credentials | undefined;
  let inFlight: Promise<Credentials> | undefined;

  const refresh = async () => {
    const value = await getCredentials();
    if (!value.sessionToken || !(value.expiration && value.expiration.getTime() > Date.now() + 60_000)) {
      throw new Error("Play review requires valid temporary AWS role credentials");
    }
    const proof = await identify(value);
    const session = proof.Arn?.startsWith(prefix) ? proof.Arn.slice(prefix.length) : "";
    if (proof.Account !== account || !session || session.includes("/")) throw new Error("Play review AWS caller differs");
    cached = value;
    return value;
  };

  return {
    getAwsRegion: async () => binding.aws_region,
    getAwsSecurityCredentials: async () => {
      const value = cached?.expiration && cached.expiration.getTime() > Date.now() + 60_000
        ? cached
        : await (inFlight ??= refresh().finally(() => { inFlight = undefined; }));
      return { accessKeyId: value.accessKeyId, secretAccessKey: value.secretAccessKey, token: value.sessionToken };
    },
  };
}

// The auth library normally gives its STS exchange a separate transport. Apply the same
// time limit and redirect policy to it as to the service-account impersonation request.
class ReviewAwsClient extends AwsClient {
  constructor(options: AwsClientOptions) {
    super(options);
    this.stsCredential = new StsCredentials({ tokenExchangeEndpoint: googleSts, transporter: this.transporter });
  }
}

/** Fed only into the isolated review Play reader. Google issues the final token for Android Publisher scope. */
export function reviewPlayWorkloadAccessToken(binding: ReviewPlayWorkload, sources: ReviewSources = {}) {
  const client = new ReviewAwsClient({
    audience: binding.audience,
    subject_token_type: subjectType,
    token_url: googleSts,
    service_account_impersonation_url: `https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/${binding.client_email}:generateAccessToken`,
    aws_security_credentials_supplier: roleSupplier(binding, sources),
    scopes: [scope],
    transporterOptions: { ...sources.transporterOptions, timeout: 10_000, redirect: "error" },
  });
  return async () => {
    try {
      const { token } = await client.getAccessToken();
      if (!token || /[\r\n]/.test(token)) throw new Error();
      return token;
    } catch {
      throw new Error("Play identity unavailable");
    }
  };
}
