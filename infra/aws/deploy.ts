/**
 * Builds the API image in CodeBuild from the public repo, then creates or updates the App Runner service that runs it.
 * Secrets go into Secrets Manager once (values come from the local vault or are generated there) and reach the
 * service as references, so no secret value is printed or stored in the repo. Safe to re-run; each run deploys
 * the current main branch. Needs the roles from admin-setup.sh.
 */
import { execFileSync } from "node:child_process";
import { randomInt } from "node:crypto";
import {
  AppRunnerClient,
  CreateServiceCommand,
  DescribeServiceCommand,
  ListServicesCommand,
  StartDeploymentCommand,
  UpdateServiceCommand,
  type SourceConfiguration,
} from "@aws-sdk/client-apprunner";
import { BatchGetBuildsCommand, BatchGetProjectsCommand, CodeBuildClient, CreateProjectCommand, StartBuildCommand, UpdateProjectCommand, type CreateProjectCommandInput } from "@aws-sdk/client-codebuild";
import { GetLogEventsCommand, CloudWatchLogsClient } from "@aws-sdk/client-cloudwatch-logs";
import { CreateRepositoryCommand, DescribeRepositoriesCommand, ECRClient } from "@aws-sdk/client-ecr";
import { DescribeDBInstancesCommand, RDSClient } from "@aws-sdk/client-rds";
import { CreateSecretCommand, DescribeSecretCommand, GetRandomPasswordCommand, GetSecretValueCommand, SecretsManagerClient } from "@aws-sdk/client-secrets-manager";
import { GetCallerIdentityCommand, STSClient } from "@aws-sdk/client-sts";
import { readNoMetaPolicy } from "../../apps/api/src/inference-policy";

// Fail before any cloud request, resource creation, secret handling or build.
if (process.env.DANDELIST_INFERENCE_KEY_ORG_VERIFIED !== "1") throw new Error("A reviewed key-organization binding is required");
const fundingPolicy = readNoMetaPolicy(JSON.parse(process.env.DANDELIST_INFERENCE_FUNDING_POLICY ?? "null"), Date.now());
if (fundingPolicy.provider !== "anthropic-api" || fundingPolicy.modelId !== "claude-haiku-5-5" || fundingPolicy.limits.callUsd > 0.05 || fundingPolicy.limits.dailyUsd > 1 || fundingPolicy.limits.totalUsd > 10) throw new Error("Only the approved direct-Haiku pilot is admitted");
const { credentials, region } = await import("./creds");

const REPO = "dandelist-api";
const PROJECT = "dandelist-api-image";
const SERVICE = "dandelist-api";
const SOURCE = "https://github.com/KNIGHT-AI-AV/dandelist.git";
const VAULT = "C:/Users/Copper Mile/KNIGHT AI+AV/knight-aiav-backend/tools/vault-get.mjs";
const TAGS = [{ Key: "project", Value: "dandelist" }];

const ACCOUNT = (await new STSClient({ region, credentials }).send(new GetCallerIdentityCommand({}))).Account!;
const role = (name: string) => `arn:aws:iam::${ACCOUNT}:role/${name}`;
const sm = new SecretsManagerClient({ region, credentials });
const ecr = new ECRClient({ region, credentials });
const cb = new CodeBuildClient({ region, credentials });
const ar = new AppRunnerClient({ region, credentials });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const vault = (entry: string) => execFileSync("node", [VAULT, entry], { encoding: "utf8" }).trim();

/** Returns the secret's ARN, creating it from `value()` only when it doesn't exist yet. */
async function secret(name: string, value: () => Promise<string>): Promise<string> {
  try {
    return (await sm.send(new DescribeSecretCommand({ SecretId: name }))).ARN!;
  } catch (e) {
    if ((e as { name?: string }).name !== "ResourceNotFoundException") throw e;
  }
  const arn = (await sm.send(new CreateSecretCommand({ Name: name, SecretString: await value(), Tags: TAGS }))).ARN!;
  console.log(`created secret ${name}`);
  return arn;
}

/** Returns the secret's ARN when it exists and isn't scheduled for deletion. Never creates one. */
async function existingSecret(name: string): Promise<string | undefined> {
  try {
    const s = await sm.send(new DescribeSecretCommand({ SecretId: name }));
    return s.DeletedDate ? undefined : s.ARN;
  } catch (e) {
    if ((e as { name?: string }).name === "ResourceNotFoundException") return undefined;
    throw e;
  }
}

const random = async (length: number) =>
  (await sm.send(new GetRandomPasswordCommand({ PasswordLength: length, ExcludePunctuation: true }))).RandomPassword!;

async function databaseUrl(): Promise<string> {
  const db = (await new RDSClient({ region, credentials }).send(new DescribeDBInstancesCommand({ DBInstanceIdentifier: "dandelist-db" }))).DBInstances![0]!;
  const { username, password } = JSON.parse((await sm.send(new GetSecretValueCommand({ SecretId: "dandelist/db" }))).SecretString!) as { username: string; password: string };
  return `postgres://${encodeURIComponent(username)}:${encodeURIComponent(password)}@${db.Endpoint!.Address}:${db.Endpoint!.Port ?? 5432}/dandelist`;
}

const secrets: Record<string, string> = {
  DATABASE_URL: await secret("dandelist/api/database-url", databaseUrl),
  JWT_SECRET: await secret("dandelist/api/jwt-secret", () => random(64)),
  CODE_PEPPER: await secret("dandelist/api/code-pepper", () => random(32)),
  JUDGE_CODE: await secret("dandelist/api/judge-code", async () => String(randomInt(100000, 1000000))),
  RESEND_API_KEY: await secret("dandelist/api/resend-key", async () => vault("accounting/resend-api-key")),

};

// Social sign-in. The owner creates each provider's OAuth client and stores its secret under these names; until a
// secret exists the provider stays off. This script only reads them. Facebook Login was retired on 2026-12-09 (no Meta
// for anything, owner 2026-12-08), so its settings are never bound again even if the old secret still exists.
for (const [key, name] of [
  ["GOOGLE_CLIENT_SECRET", "dandelist/api/google-client-secret"],
  ["GITHUB_CLIENT_SECRET", "dandelist/api/github-client-secret"],
] as const) {
  const arn = await existingSecret(name);
  if (arn) secrets[key] = arn;
}

// Dedicated Dandelist key: release operator verifies its workspace/org and secure binding before use.
const claudeKey = await existingSecret("dandelist/api/anthropic-key");
if (claudeKey) secrets.ANTHROPIC_API_KEY = claudeKey;
if (!claudeKey) throw new Error("Provision the approved Anthropic key before release");

const existing = (await ar.send(new ListServicesCommand({}))).ServiceSummaryList?.find((s) => s.ServiceName === SERVICE);

// Client IDs aren't secret, so they travel as plain variables. Pass them to a deploy
// (GOOGLE_CLIENT_ID=... pnpm --filter @dandelist/infra-aws run deploy); later deploys keep what the service already has.
const running = existing
  ? ((await ar.send(new DescribeServiceCommand({ ServiceArn: existing.ServiceArn! }))).Service?.SourceConfiguration?.ImageRepository?.ImageConfiguration?.RuntimeEnvironmentVariables ?? {})
  : {};
const signInIds: Record<string, string> = {};
for (const key of ["GOOGLE_CLIENT_ID", "GITHUB_CLIENT_ID", "APPLE_SERVICES_ID", "APPLE_BUNDLE_ID"]) {
  const value = process.env[key]?.trim() || running[key];
  if (value) signInIds[key] = value;
}
const onOff = (on: unknown) => (on ? "on" : "off");
console.log(
  `sign-in providers: google ${onOff(signInIds.GOOGLE_CLIENT_ID && secrets.GOOGLE_CLIENT_SECRET)}, github ${onOff(signInIds.GITHUB_CLIENT_ID && secrets.GITHUB_CLIENT_SECRET)}, apple web ${onOff(signInIds.APPLE_SERVICES_ID)}, apple iOS on`,
);

// Image repository
let repoUri: string;
try {
  repoUri = (await ecr.send(new DescribeRepositoriesCommand({ repositoryNames: [REPO] }))).repositories![0]!.repositoryUri!;
} catch (e) {
  if ((e as { name?: string }).name !== "RepositoryNotFoundException") throw e;
  repoUri = (await ecr.send(new CreateRepositoryCommand({ repositoryName: REPO, imageScanningConfiguration: { scanOnPush: true }, tags: TAGS }))).repository!.repositoryUri!;
  console.log(`created image repository ${REPO}`);
}
// Build project: public source, so CodeBuild needs no GitHub credentials.
const project: CreateProjectCommandInput = {
  name: PROJECT,
  source: { type: "GITHUB", location: SOURCE, buildspec: "infra/aws/buildspec.yml", gitCloneDepth: 1 },
  artifacts: { type: "NO_ARTIFACTS" },
  environment: {
    type: "LINUX_CONTAINER",
    image: "aws/codebuild/amazonlinux-x86_64-standard:5.0",
    computeType: "BUILD_GENERAL1_SMALL",
    privilegedMode: true,
    environmentVariables: [{ name: "REPO_URI", value: repoUri }],
  },
  serviceRole: role("dandelist-codebuild"),
  timeoutInMinutes: 20,
  tags: TAGS.map((t) => ({ key: t.Key, value: t.Value })),
};
const exists = (await cb.send(new BatchGetProjectsCommand({ names: [PROJECT] }))).projects?.length;
if (exists) await cb.send(new UpdateProjectCommand(project));
else await cb.send(new CreateProjectCommand(project));
if (!exists) console.log(`created build project ${PROJECT}`);

// SKIP_BUILD=1 redeploys the image already in ECR, for retries after a failure past this point.
if (!process.env.SKIP_BUILD) {
  const buildId = (await cb.send(new StartBuildCommand({ projectName: PROJECT, sourceVersion: "main" }))).build!.id!;
  console.log(`building image (${buildId.split(":")[1]})`);
  let build;
  for (;;) {
    await sleep(15_000);
    build = (await cb.send(new BatchGetBuildsCommand({ ids: [buildId] }))).builds![0]!;
    if (build.buildStatus !== "IN_PROGRESS") break;
    console.log(`  ${build.currentPhase?.toLowerCase()}`);
  }
  if (build.buildStatus !== "SUCCEEDED") {
    const { groupName, streamName } = build.logs ?? {};
    if (groupName && streamName) {
      const events = (await new CloudWatchLogsClient({ region, credentials }).send(new GetLogEventsCommand({ logGroupName: groupName, logStreamName: streamName, startFromHead: false, limit: 40 }))).events ?? [];
      console.log(events.map((e) => e.message?.trimEnd()).join("\n"));
    }
    throw new Error(`image build ${build.buildStatus}`);
  }
  console.log(`image pushed: ${repoUri}:latest`);
}

// Service
const source: SourceConfiguration = {
  ImageRepository: {
    ImageIdentifier: `${repoUri}:latest`,
    ImageRepositoryType: "ECR",
    ImageConfiguration: {
      Port: "8080",
      RuntimeEnvironmentVariables: {
        NODE_ENV: "production",
        JUDGE_EMAIL: "judge@dandelist.com",
        WEB_ORIGINS: "https://dandelist.knightaiav.com,https://dandelist.pages.dev,https://dandelist.com,https://www.dandelist.com,http://localhost:8081",
        SPEND_DAILY_USD: "10",
        SPEND_TOTAL_USD: "120",
        // Actual inference caps come only from the reviewed funding policy below.
        PUBLIC_API_URL: "https://api.dandelist.knightaiav.com",
        // Product and place photos found by the agent are stored here and served at /media/<sha256>.
        MEDIA_BUCKET: `dandelist-media-${ACCOUNT}`,
        MEDIA_CUTOUTS: "0",
        MEDIA_GENERATE: "0",
        MEDIA_UPSCALE: "0",
        INFERENCE_FUNDING_POLICY: JSON.stringify(fundingPolicy),
        INFERENCE_KEY_ORG_VERIFIED: process.env.DANDELIST_INFERENCE_KEY_ORG_VERIFIED ?? "0",
        ...signInIds,
      },
      RuntimeEnvironmentSecrets: secrets,
    },
  },
  AuthenticationConfiguration: { AccessRoleArn: role("dandelist-apprunner-ecr") },
  AutoDeploymentsEnabled: false,
};
// 1 GB: a cutout decodes a source photo of up to 16 megapixels (64 MB of pixels) next to its mask.
const instance = { Cpu: "0.25 vCPU", Memory: "1 GB", InstanceRoleArn: role("dandelist-apprunner-instance") };
const health = { Protocol: "HTTP" as const, Path: "/healthz", Interval: 10, Timeout: 5, HealthyThreshold: 1, UnhealthyThreshold: 5 };

let arn: string;
if (!existing) {
  arn = (await ar.send(new CreateServiceCommand({ ServiceName: SERVICE, SourceConfiguration: source, InstanceConfiguration: instance, HealthCheckConfiguration: health, Tags: TAGS }))).Service!.ServiceArn!;
  console.log(`creating service ${SERVICE}`);
} else {
  arn = existing.ServiceArn!;
  await ar.send(new UpdateServiceCommand({ ServiceArn: arn, SourceConfiguration: source, InstanceConfiguration: instance, HealthCheckConfiguration: health }));
  console.log(`updating service ${SERVICE}`);
}

let redeployed = !existing;
for (;;) {
  await sleep(15_000);
  const s = (await ar.send(new DescribeServiceCommand({ ServiceArn: arn }))).Service!;
  if (s.Status === "OPERATION_IN_PROGRESS") continue;
  if (s.Status !== "RUNNING") throw new Error(`service is ${s.Status}; check its logs in the App Runner console`);
  if (!redeployed) {
    // UpdateService only restarts when the configuration changed; this makes sure the new :latest image is live.
    await ar.send(new StartDeploymentCommand({ ServiceArn: arn }));
    redeployed = true;
    console.log("deploying the new image");
    continue;
  }
  console.log(`live: https://${s.ServiceUrl}`);
  break;
}
