import { createHash, hkdfSync } from "node:crypto";
import { isIPv4 } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ComputerEgress, GatewayModelsOptions } from "@hush/adapters";
import {
  createDaytonaComputerProvider,
  createE2bComputerProvider,
  createEnvelopeVault,
  createFakeCmsPublisher,
  createFakeHostComputerProvider,
  createFakeOAuthClient,
  createFakeRepoProvider,
  createFakeSiteAnalytics,
  createFakeSiteAudit,
  createFakeSocialPublisher,
  createFileChatImageStore,
  createGatewayRuntime,
  createGhostCmsPublisher,
  createGitHubAppClient,
  createGitHubRepoProvider,
  createGoogleOAuthClient,
  createGoogleSiteAnalytics,
  createInProcessQueue,
  createLinkedInOAuthClient,
  createLinkedInSocialPublisher,
  createPsiSiteAudit,
  createSafeFetch,
  createScriptedRuntime,
  createWebflowCmsPublisher,
  createWordPressCmsPublisher,
  createWordPressComCmsPublisher,
  createWordPressComOAuthClient,
  createWordPressOAuthClient,
  createXOAuthClient,
  createXSocialPublisher,
  fetchGatewayModels,
} from "@hush/adapters";
import type { ConnectionProvider, ModelOption } from "@hush/contracts";
import { CONNECTIONS_CALLBACK_PATH, MODEL_ID_MAX_LENGTH } from "@hush/contracts";
import type {
  AgentRuntime,
  ChatImageStore,
  ComputerProvider,
  ConnectionDeps,
  EgressRoute,
  JobQueue,
  ProviderRegistry,
  Repos,
  SafeFetch,
  ScreenRef,
} from "@hush/core";
import { COMPUTER_IDLE_MS, createProviderRegistry, JOB_HANDLERS } from "@hush/core";
import type { ConnectionsOptions } from "./app.js";

const DEFAULT_MODEL = "deepseek/deepseek-v4.1-flash";
const SCRIPTED_MODEL = "scripted";
/** A gateway model id: "creator/model", e.g. "deepseek/deepseek-v4.1-flash". */
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._:-]*$/;
const DEFAULT_E2B_TEMPLATE = "hush-computer";
const DEFAULT_DAYTONA_SNAPSHOT = "hush-computer";
/** Daytona's own switches for OpenTelemetry tracing of all host HTTP traffic. */
const DAYTONA_OTEL_VARS = ["DAYTONA_OTEL_ENABLED", "DAYTONA_EXPERIMENTAL_OTEL_ENABLED"] as const;
/** "UTC", "Europe/London", "America/Argentina/Buenos_Aires", "Etc/GMT+5". */
const IANA_ZONE = /^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+){0,2}$/;
const EGRESS_VARS = [
  "HUSH_EGRESS_ADDRESS",
  "HUSH_EGRESS_FINGERPRINT",
  "HUSH_EGRESS_SECRET",
] as const;
/** A DNS name: dot-separated labels of letters, digits and inner hyphens, 253 characters at most. */
const DNS_NAME =
  /^(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/;
const MIN_EGRESS_SECRET_LENGTH = 32;

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

/** Screenshot assets share the existing self-host data root, never a public static directory. */
export function resolveChatImageStore(env: NodeJS.ProcessEnv): ChatImageStore {
  return createFileChatImageStore({ dataDir: path.resolve(repoRoot, env.DATA_DIR ?? "./data") });
}

export interface ResolvedRuntime {
  /** The default model's runtime. */
  runtime: AgentRuntime;
  /** The default model's id. */
  model: string;
  /** Every model an owner may pick, the default first. */
  models: string[];
  /** The runtime for one of `models`, created on first use; undefined for any other id. */
  runtimeFor(model: string): AgentRuntime | undefined;
  /**
   * Names and context windows for `models`, in order. Never fails and sends
   * no secret; a model it can't describe is named by its id.
   */
  describeModels(options?: GatewayModelsOptions): Promise<ModelOption[]>;
  secrets: string[];
}

/**
 * The models bots run on: HUSH_MODEL (the default) and any HUSH_MODELS an
 * owner may pick instead, through the Vercel AI Gateway whenever
 * AI_GATEWAY_API_KEY is set. Their inference is standard: the gateway and
 * the model's provider see what a run sends. Scripted mode keeps everything
 * offline: nothing leaves this server. Null when neither is configured; the
 * app then reports modelConnected=false and runs fail fast.
 */
export function resolveAgentRuntime(env: NodeJS.ProcessEnv): ResolvedRuntime | null {
  const mode = env.HUSH_AGENT_RUNTIME ?? "";
  if (mode === "scripted") {
    const runtime = createScriptedRuntime();
    return {
      runtime,
      model: SCRIPTED_MODEL,
      models: [SCRIPTED_MODEL],
      runtimeFor: (model) => (model === SCRIPTED_MODEL ? runtime : undefined),
      describeModels: async () => [{ id: SCRIPTED_MODEL, name: "Scripted", contextWindow: null }],
      secrets: [],
    };
  }
  if (mode !== "") {
    throw new Error(`Unknown HUSH_AGENT_RUNTIME value "${mode}" (expected "scripted" or empty)`);
  }
  const gatewayKey = env.AI_GATEWAY_API_KEY;
  if (!gatewayKey) return null;
  const model = modelId("HUSH_MODEL", env.HUSH_MODEL?.trim() || DEFAULT_MODEL);
  const models = [
    ...new Set([
      model,
      ...(env.HUSH_MODELS ?? "")
        .split(",")
        .map((id) => id.trim())
        .filter(Boolean)
        .map((id) => modelId("HUSH_MODELS", id)),
    ]),
  ];
  // One runtime per model: the default's now, any other's the first time a run asks for it.
  const runtime = createGatewayRuntime({ apiKey: gatewayKey, model });
  const runtimes = new Map<string, AgentRuntime>([[model, runtime]]);
  const runtimeFor = (id: string): AgentRuntime | undefined => {
    if (!models.includes(id)) return undefined;
    let picked = runtimes.get(id);
    if (!picked) {
      picked = createGatewayRuntime({ apiKey: gatewayKey, model: id });
      runtimes.set(id, picked);
    }
    return picked;
  };
  return {
    runtime,
    model,
    models,
    runtimeFor,
    // The public catalog: no key goes with it.
    describeModels: (options) => fetchGatewayModels(models, options),
    secrets: [gatewayKey],
  };
}

/** A gateway model id read from `name`; the error names the variable, never its value. */
function modelId(name: "HUSH_MODEL" | "HUSH_MODELS", id: string): string {
  if (id.length > MODEL_ID_MAX_LENGTH || !MODEL_ID.test(id)) {
    const shape =
      name === "HUSH_MODEL" ? "a gateway model id" : "comma-separated gateway model ids";
    throw new Error(
      `${name} must be ${shape} such as "deepseek/deepseek-v4.1-flash", at most ${MODEL_ID_MAX_LENGTH} characters each`,
    );
  }
  return id;
}

export interface ResolvedComputers {
  /** Null when no cloud backend is configured. */
  provider: ComputerProvider | null;
  /** The browsers' egress proxy and relay; null when browsers use the sandbox's network. */
  egress: ComputerEgress | null;
  /** Values that must never appear in persisted errors. */
  secrets: string[];
}

export interface ComputerProviderDeps {
  /** The screens on a machine routed through their owner's Mac, as the grants stand. */
  egressRoutes?: (screen: ScreenRef) => Promise<EgressRoute[]>;
}

/** Names the missing variable only; never echoes configured values. */
function requireVar(env: NodeJS.ProcessEnv, setting: string, name: string): string {
  const value = env[name];
  if (!value) {
    throw new Error(`${setting} requires ${name} to be set`);
  }
  return value;
}

/**
 * The Confidential machines: one sandbox per owner, shared by their bots with
 * a screen each, from E2B when HUSH_COMPUTER_CLOUD=e2b or from Daytona when
 * HUSH_COMPUTER_CLOUD=daytona. `secrets` carries the provider's credentials
 * for run-error sanitization.
 */
export function resolveComputerProvider(
  env: NodeJS.ProcessEnv,
  deps: ComputerProviderDeps = {},
): ResolvedComputers {
  const mode = env.HUSH_COMPUTER_CLOUD ?? "";
  if (mode === "" || mode === "none") return { provider: null, egress: null, secrets: [] };
  if (mode === "e2b") return resolveE2bProvider(env, deps);
  if (mode === "daytona") return resolveDaytonaProvider(env, deps);
  throw new Error(
    `Unknown HUSH_COMPUTER_CLOUD value "${mode}" (expected "e2b", "daytona" or "none")`,
  );
}

/**
 * The machines' clock, from HUSH_COMPUTER_TIMEZONE: the IANA zone of the region
 * they reach the internet from (E2B's default us-west1 is America/Los_Angeles),
 * so a page sees a clock that agrees with the address it is served to. Unset
 * keeps the image's UTC.
 */
function resolveComputerTimezone(env: NodeJS.ProcessEnv): string | undefined {
  const value = env.HUSH_COMPUTER_TIMEZONE?.trim();
  if (!value) return undefined;
  if (!isTimeZone(value)) {
    throw new Error("HUSH_COMPUTER_TIMEZONE must be an IANA time zone, e.g. America/Los_Angeles");
  }
  return value;
}

/** A zone name Intl knows; never an offset or a POSIX rule, which glibc would read from TZ. */
function isTimeZone(value: string): boolean {
  if (!IANA_ZONE.test(value)) return false;
  try {
    return Boolean(
      new Intl.DateTimeFormat("en-US", { timeZone: value }).resolvedOptions().timeZone,
    );
  } catch {
    return false;
  }
}

/**
 * The machines' browser egress, from HUSH_EGRESS_ADDRESS ("host:port" of the
 * egress proxy, apps/egress), HUSH_EGRESS_FINGERPRINT (SHA-256 of its
 * certificate) and HUSH_EGRESS_SECRET: every bot browser then reaches the
 * internet from the proxy's static address and never directly. All three or
 * none; errors name a variable, never a value.
 */
export function resolveComputerEgress(
  env: NodeJS.ProcessEnv,
  controlSecret: string,
): ComputerEgress | undefined {
  const setting = EGRESS_VARS.find((name) => env[name]?.trim());
  if (!setting) return undefined;
  const address = requireVar(env, setting, "HUSH_EGRESS_ADDRESS").trim();
  const fingerprint = requireVar(env, setting, "HUSH_EGRESS_FINGERPRINT")
    .trim()
    .replaceAll(":", "")
    .toLowerCase();
  // Trimmed like the proxy does, or the two would derive different passwords.
  const secret = requireVar(env, setting, "HUSH_EGRESS_SECRET").trim();
  const separator = address.lastIndexOf(":");
  const host = address.slice(0, separator);
  const portText = address.slice(separator + 1);
  const port = Number(portText);
  // As the sandbox reads it: no top-level domain is numeric, so a name ending
  // in digits is an IPv4 address or nothing.
  const validHost = isIPv4(host) || (DNS_NAME.test(host) && !/(?:^|\.)\d+$/.test(host));
  if (separator < 0 || !validHost || !/^\d{1,5}$/.test(portText) || port < 1 || port > 65535) {
    throw new Error(
      "HUSH_EGRESS_ADDRESS must be host:port, an IPv4 address or DNS name and a port from 1 to 65535",
    );
  }
  if (!/^[0-9a-f]{64}$/.test(fingerprint)) {
    throw new Error(
      "HUSH_EGRESS_FINGERPRINT must be the SHA-256 of the egress proxy's certificate, 64 hex characters",
    );
  }
  if (secret.length < MIN_EGRESS_SECRET_LENGTH) {
    throw new Error(`HUSH_EGRESS_SECRET must be at least ${MIN_EGRESS_SECRET_LENGTH} characters`);
  }
  // The proxy holds this secret; the control secret would hand it every machine's control token.
  if (secret === controlSecret.trim()) {
    throw new Error("HUSH_EGRESS_SECRET must differ from the computers' control secret");
  }
  return { host, port, fingerprint, secret };
}

/** Owner routes ride on the egress login, so they exist only with it. */
function egressOptions(
  egress: ComputerEgress | undefined,
  deps: ComputerProviderDeps,
): { egress?: ComputerEgress; egressRoutes?: ComputerProviderDeps["egressRoutes"] } {
  if (!egress) return {};
  return deps.egressRoutes ? { egress, egressRoutes: deps.egressRoutes } : { egress };
}

function resolveE2bProvider(env: NodeJS.ProcessEnv, deps: ComputerProviderDeps): ResolvedComputers {
  const setting = "HUSH_COMPUTER_CLOUD=e2b";
  const apiKey = requireVar(env, setting, "E2B_API_KEY");
  const controlSecret = requireVar(env, setting, "E2B_CONTROL_SECRET");
  const template = env.E2B_TEMPLATE?.trim() || DEFAULT_E2B_TEMPLATE;
  const domain = env.E2B_DOMAIN?.trim();
  const timezone = resolveComputerTimezone(env);
  const egress = resolveComputerEgress(env, controlSecret);
  return {
    provider: createE2bComputerProvider({
      apiKey,
      template,
      controlSecret,
      ...(domain ? { domain } : {}),
      ...(timezone ? { timezone } : {}),
      ...egressOptions(egress, deps),
    }),
    egress: egress ?? null,
    secrets: [apiKey, controlSecret, ...(egress ? [egress.secret] : [])],
  };
}

function resolveDaytonaProvider(
  env: NodeJS.ProcessEnv,
  deps: ComputerProviderDeps,
): ResolvedComputers {
  const setting = "HUSH_COMPUTER_CLOUD=daytona";
  // No Daytona SDK is loaded, but refuse its telemetry switches anyway: hush sends none.
  for (const name of DAYTONA_OTEL_VARS) {
    if (env[name]?.trim().toLowerCase() === "true") {
      throw new Error(`${setting} refuses ${name}=true; hush sends no telemetry. Unset ${name}.`);
    }
  }
  const apiKey = requireVar(env, setting, "DAYTONA_API_KEY");
  const controlSecret = requireVar(env, setting, "DAYTONA_CONTROL_SECRET");
  const snapshot = env.DAYTONA_SNAPSHOT?.trim() || DEFAULT_DAYTONA_SNAPSHOT;
  const apiUrl = env.DAYTONA_API_URL?.trim();
  const target = env.DAYTONA_TARGET?.trim();
  const autoStop = env.DAYTONA_AUTO_STOP_MINUTES?.trim();
  const timezone = resolveComputerTimezone(env);
  const egress = resolveComputerEgress(env, controlSecret);
  let autoStopMinutes: number | undefined;
  if (autoStop) {
    autoStopMinutes = Number(autoStop);
    if (!Number.isInteger(autoStopMinutes) || autoStopMinutes < 1) {
      throw new Error("DAYTONA_AUTO_STOP_MINUTES must be a whole number of minutes, at least 1");
    }
  }
  return {
    provider: createDaytonaComputerProvider({
      apiKey,
      controlSecret,
      snapshot,
      ...(apiUrl ? { apiUrl } : {}),
      ...(target ? { target } : {}),
      ...(autoStopMinutes !== undefined ? { autoStopMinutes } : {}),
      ...(timezone ? { timezone } : {}),
      ...egressOptions(egress, deps),
    }),
    egress: egress ?? null,
    secrets: [apiKey, controlSecret, ...(egress ? [egress.secret] : [])],
  };
}

export interface ResolvedHost {
  /** The owner's own machine, or null when the host backend is off. */
  provider: ComputerProvider | null;
  /** Values that must never appear in persisted errors. */
  secrets: string[];
}

/**
 * The owner's own machine ("your computer"), resolved independently of the
 * Confidential machines and off unless HUSH_COMPUTER_HOST names a backend: "fake" for
 * offline development and tests, "macos" for the signed local control daemon
 * (Phase 2). It is additive — a bot keeps its sandboxed computer and gains the
 * local one only after an explicit, revocable grant.
 */
export function resolveHostProvider(env: NodeJS.ProcessEnv): ResolvedHost {
  const mode = env.HUSH_COMPUTER_HOST ?? "";
  if (mode === "" || mode === "none") return { provider: null, secrets: [] };
  if (mode === "fake") return { provider: createFakeHostComputerProvider(), secrets: [] };
  if (mode === "macos") {
    // Phase 2: the signed macOS control daemon over the control-client protocol
    // (baseUrl + bearer token on loopback). Not built yet.
    throw new Error(
      'HUSH_COMPUTER_HOST=macos is not available yet; use "fake" for offline development.',
    );
  }
  throw new Error(
    `Unknown HUSH_COMPUTER_HOST value "${mode}" (expected "fake", "macos" or "none")`,
  );
}

/**
 * How long a machine nobody uses keeps running, from HUSH_COMPUTER_IDLE_MINUTES
 * (default 30); 0 never stops one.
 */
export function resolveComputerIdleMs(env: NodeJS.ProcessEnv): number {
  const value = env.HUSH_COMPUTER_IDLE_MINUTES?.trim();
  if (!value) return COMPUTER_IDLE_MS;
  const minutes = Number(value);
  if (!Number.isInteger(minutes) || minutes < 0) {
    throw new Error("HUSH_COMPUTER_IDLE_MINUTES must be a whole number of minutes, 0 or more");
  }
  return minutes * 60_000;
}

/** Who runs background jobs: this process, or apps/worker on Postgres. */
export type JobsMode = "memory" | "external";

export interface ResolvedJobs {
  /** What the bots' tools and the measure cadence enqueue on. */
  queue: JobQueue;
  mode: JobsMode;
  /** Ends the in-process queue's timers; a no-op for the external one. */
  stop(): void;
}

/** The one statement the external queue runs; Prisma's `$executeRaw` fits it. */
export interface RawSql {
  $executeRaw(query: TemplateStringsArray, ...values: unknown[]): Promise<number>;
}

/**
 * Background jobs from HUSH_WORKER: empty runs them in this process on an
 * in-process queue (site snapshots, liveness checks, metrics), so nothing
 * else need be installed; external enqueues them in Postgres for
 * apps/worker, which registers the same handlers, and needs HUSH_REPOS=prisma
 * and DATABASE_URL.
 * Errors name a variable, never a value.
 */
export async function resolveJobQueue(
  env: NodeJS.ProcessEnv,
  deps: {
    repos: Repos;
    now: () => Date;
    /**
     * The connections hub the API's router uses (vault, providers, shared
     * locks), so a token refresh and a delivery never race; null without one,
     * and then api items fail with "auth" and nothing is measured.
     */
    connections?: ConnectionDeps | null;
    /** The SSRF-guarded fetch the in-process jobs read sites with; the API's own by default. */
    fetch?: SafeFetch;
  },
): Promise<ResolvedJobs> {
  const mode = env.HUSH_WORKER?.trim() ?? "";
  if (mode === "") {
    const queue = createInProcessQueue({
      handlers: JOB_HANDLERS,
      deps: {
        repos: deps.repos,
        now: deps.now,
        fetch: deps.fetch ?? createSafeFetch(),
        connections: deps.connections ?? null,
      },
    });
    return { queue, mode: "memory", stop: () => queue.stop() };
  }
  if (mode !== "external") {
    throw new Error(`Unknown HUSH_WORKER value "${mode}" (expected "external" or empty)`);
  }
  // The worker reads the ledger from Postgres; an in-memory one would leave it nothing to measure.
  if (env.HUSH_REPOS !== "prisma")
    throw new Error("HUSH_WORKER=external requires HUSH_REPOS=prisma");
  const databaseUrl = env.DATABASE_URL;
  if (!databaseUrl) throw new Error("HUSH_WORKER=external requires DATABASE_URL");
  // Deferred so the in-process default never loads Prisma or the generated client.
  const { createDb } = await import("@hush/db");
  return {
    queue: createPostgresJobQueue(createDb(databaseUrl)),
    mode: "external",
    stop: () => {},
  };
}

/**
 * Hands jobs to apps/worker through graphile-worker's own add_job, which the
 * worker installs on its first start. A payload carries opaque ids and the
 * owner's own site URL only; a failed insert surfaces to the caller and is
 * never logged.
 */
export function createPostgresJobQueue(db: RawSql): JobQueue {
  return {
    async enqueue(name, payload, runAt) {
      // The time travels as ISO text and is cast here, so no driver guesses its type.
      const at = (runAt ?? new Date()).toISOString();
      await db.$executeRaw`SELECT graphile_worker.add_job(${name}, ${JSON.stringify(payload)}::json, run_at => ${at}::timestamptz)`;
    },
  };
}

/** AES-256-GCM: the vault key is exactly this long. */
export const VAULT_KEY_BYTES = 32;
const HEX_KEY = /^[0-9a-fA-F]{64}$/;
const BASE64_KEY = /^[A-Za-z0-9+/]{43}=$/;

/**
 * The key that seals the owners' third-party tokens, from HUSH_VAULT_KEY
 * (or the retired HUSH_VAULT_KEY_PREVIOUS during a rotation): 32 bytes as
 * 64 hex characters or base64. Null when unset; the error names the
 * variable and its shape, never its value.
 */
export function resolveVaultKey(
  env: NodeJS.ProcessEnv,
  name: "HUSH_VAULT_KEY" | "HUSH_VAULT_KEY_PREVIOUS" = "HUSH_VAULT_KEY",
): Buffer | null {
  const raw = env[name]?.trim();
  if (!raw) return null;
  const key = HEX_KEY.test(raw)
    ? Buffer.from(raw, "hex")
    : BASE64_KEY.test(raw)
      ? Buffer.from(raw, "base64")
      : null;
  if (!key || key.length !== VAULT_KEY_BYTES) {
    throw new Error(
      `${name} must be ${VAULT_KEY_BYTES} bytes as 64 hex characters or base64 (openssl rand -hex ${VAULT_KEY_BYTES})`,
    );
  }
  return key;
}

/**
 * Names a key without revealing it: the first 16 hex characters of its
 * SHA-256, stored on every Secret row sealed under it so a rotation can
 * tell which rows still wait for the new key.
 */
export function vaultKeyId(key: Uint8Array): string {
  return createHash("sha256").update(key).digest("hex").slice(0, 16);
}

export interface ClientCredentials {
  clientId: string;
  clientSecret: string;
}

export interface GitHubAppCredentials {
  appId: string;
  /** The app's URL slug, which its install page is under. */
  slug: string;
  /** PEM text, decoded from the base64 the variable carries. */
  privateKey: string;
  webhookSecret: string;
}

/** The providers whose self-host client credentials come in an id/secret pair. */
export const OAUTH_CREDENTIAL_VARS = {
  google: ["HUSH_GOOGLE_CLIENT_ID", "HUSH_GOOGLE_CLIENT_SECRET"],
  x: ["HUSH_X_CLIENT_ID", "HUSH_X_CLIENT_SECRET"],
  linkedin: ["HUSH_LINKEDIN_CLIENT_ID", "HUSH_LINKEDIN_CLIENT_SECRET"],
  wordpress_com: ["HUSH_WORDPRESS_COM_CLIENT_ID", "HUSH_WORDPRESS_COM_CLIENT_SECRET"],
} as const satisfies Partial<Record<ConnectionProvider, readonly [string, string]>>;
export type OAuthCredentialProvider = keyof typeof OAUTH_CREDENTIAL_VARS;
const GITHUB_VARS = [
  "HUSH_GITHUB_APP_ID",
  "HUSH_GITHUB_APP_SLUG",
  "HUSH_GITHUB_PRIVATE_KEY",
  "HUSH_GITHUB_WEBHOOK_SECRET",
] as const;

export interface ConnectionCredentials {
  /** Per provider: both halves set, or absent. */
  oauth: Partial<Record<OAuthCredentialProvider, ClientCredentials>>;
  github: GitHubAppCredentials | null;
  /** The development provider (HUSH_CONNECTIONS_FAKE=1); never in production. */
  fake: boolean;
  /**
   * Where providers send the owner back, without a trailing slash: HUSH_PUBLIC_URL,
   * which a real provider requires; the fake one falls back to API_URL, then
   * the loopback API. Null when nothing needs it.
   */
  publicUrl: string | null;
  /** Null when no provider is configured; required otherwise. */
  vaultKey: Buffer | null;
  /** The key being rotated out (HUSH_VAULT_KEY_PREVIOUS): reads only, re-sealing under `vaultKey`. */
  previousVaultKey: Buffer | null;
  /** Every secret value read here, for redaction; never the public ids. */
  secrets: string[];
}

/** HUSH_PUBLIC_URL as the providers must see it; errors name the variable only. */
function publicUrlOf(env: NodeJS.ProcessEnv, name: "HUSH_PUBLIC_URL" | "API_URL"): string | null {
  const raw = env[name]?.trim();
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`${name} must be an http(s) URL`);
  }
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.protocol !== "https:" && !(url.protocol === "http:" && loopback))
  ) {
    throw new Error(`${name} must be an https URL (http only on loopback) with no credentials`);
  }
  return url.href.replace(/\/+$/, "");
}

/**
 * The self-host client credentials that let this server connect owners'
 * accounts, from HUSH_<PROVIDER>_CLIENT_ID/SECRET pairs, the GitHub App's
 * four values and HUSH_CONNECTIONS_FAKE=1 for the development provider
 * (ignored in production). Any provider at all requires HUSH_VAULT_KEY; a
 * real one requires HUSH_PUBLIC_URL for its callback. Errors name a
 * variable, never a value; secret values join `secrets` for redaction.
 */
export function resolveConnectionCredentials(env: NodeJS.ProcessEnv): ConnectionCredentials {
  const oauth: Partial<Record<OAuthCredentialProvider, ClientCredentials>> = {};
  const secrets: string[] = [];
  let configured: string | null = null;
  for (const [provider, [idName, secretName]] of Object.entries(OAUTH_CREDENTIAL_VARS) as [
    OAuthCredentialProvider,
    readonly [string, string],
  ][]) {
    const clientId = env[idName]?.trim();
    const clientSecret = env[secretName]?.trim();
    if (!clientId && !clientSecret) continue;
    if (!clientId || !clientSecret) {
      throw new Error(
        `${clientId ? idName : secretName} requires ${clientId ? secretName : idName} to be set`,
      );
    }
    oauth[provider] = { clientId, clientSecret };
    secrets.push(clientSecret);
    configured ??= idName;
  }
  let github: GitHubAppCredentials | null = null;
  const githubSet = GITHUB_VARS.filter((name) => env[name]?.trim());
  if (githubSet.length > 0) {
    const missing = GITHUB_VARS.find((name) => !env[name]?.trim());
    if (missing) throw new Error(`${githubSet[0]} requires ${missing} to be set`);
    const privateKey = Buffer.from(env.HUSH_GITHUB_PRIVATE_KEY?.trim() ?? "", "base64").toString(
      "utf8",
    );
    if (!/^-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(privateKey)) {
      throw new Error("HUSH_GITHUB_PRIVATE_KEY must be the app's PEM private key, base64-encoded");
    }
    const webhookSecret = env.HUSH_GITHUB_WEBHOOK_SECRET?.trim() ?? "";
    github = {
      appId: env.HUSH_GITHUB_APP_ID?.trim() ?? "",
      slug: env.HUSH_GITHUB_APP_SLUG?.trim() ?? "",
      privateKey,
      webhookSecret,
    };
    secrets.push(privateKey, webhookSecret);
    configured ??= "HUSH_GITHUB_APP_ID";
  }
  const fakeWanted = env.HUSH_CONNECTIONS_FAKE?.trim() === "1";
  const fake = fakeWanted && env.NODE_ENV !== "production";
  if (fake) configured ??= "HUSH_CONNECTIONS_FAKE=1";
  // A real provider's callback must be a registered public URL; the fake one calls this API.
  let publicUrl = publicUrlOf(env, "HUSH_PUBLIC_URL");
  if (configured && configured !== "HUSH_CONNECTIONS_FAKE=1" && !publicUrl) {
    throw new Error(`${configured} requires HUSH_PUBLIC_URL to be set`);
  }
  if (fake && !publicUrl) {
    const port = Number.parseInt(env.API_PORT ?? "", 10) || 3102;
    publicUrl = publicUrlOf(env, "API_URL") ?? `http://127.0.0.1:${port}`;
  }
  const vaultKey = resolveVaultKey(env);
  if (configured && !vaultKey) throw new Error(`${configured} requires HUSH_VAULT_KEY to be set`);
  const previousVaultKey = resolveVaultKey(env, "HUSH_VAULT_KEY_PREVIOUS");
  if (previousVaultKey && !vaultKey) {
    throw new Error("HUSH_VAULT_KEY_PREVIOUS requires HUSH_VAULT_KEY to be set");
  }
  if (previousVaultKey && vaultKey?.equals(previousVaultKey)) {
    throw new Error("HUSH_VAULT_KEY_PREVIOUS must differ from HUSH_VAULT_KEY");
  }
  for (const key of [vaultKey, previousVaultKey]) {
    if (key) secrets.push(key.toString("hex"), key.toString("base64"));
  }
  return {
    oauth,
    github,
    fake,
    publicUrl: configured ? publicUrl : null,
    vaultKey,
    previousVaultKey,
    secrets,
  };
}

export interface ResolvedConnections {
  /** Null without HUSH_VAULT_KEY: nothing can be connected, delivered or measured. */
  hub: ConnectionsOptions | null;
}

export interface ConnectionsDeps {
  /** Where the sealed records live; the adapter-owned table core never reads. */
  repos: Pick<Repos, "secrets">;
  now: () => Date;
  /** The SSRF-guarded fetch CMS adapters verify a published page with. */
  safeFetch?: SafeFetch;
  /** Optional PageSpeed Insights key (HUSH_PSI_API_KEY), which only raises the quota. */
  psiApiKey?: string | null;
}

/** The state-signing key, derived from the vault key so a restart keeps pending flows valid. */
export function connectionStateKey(vaultKey: Uint8Array): Buffer {
  return Buffer.from(hkdfSync("sha256", vaultKey, "", "hush/connections/state", 32));
}

/**
 * The connections hub from the resolved credentials: the envelope vault
 * over the Secret table, one OAuth client per configured provider with its
 * callback under HUSH_PUBLIC_URL, the publishers and readers each provider's
 * tokens drive, and the whole fake provider in development. Token providers
 * (WordPress, Webflow, Ghost) need only the vault; WordPress also gets its
 * browser flow, which calls nothing. PageSpeed Insights needs nothing, so
 * web vitals read whenever a vault exists; the fake audit stands in when the
 * fake provider is on, keeping development offline.
 */
export function resolveConnections(
  credentials: ConnectionCredentials,
  deps: ConnectionsDeps,
): ResolvedConnections {
  const { vaultKey, publicUrl } = credentials;
  if (!vaultKey) return { hub: null };
  const vault = createEnvelopeVault({
    key: vaultKey,
    keyId: vaultKeyId(vaultKey),
    repo: deps.repos.secrets,
    ...(credentials.previousVaultKey
      ? {
          retiredKeys: [
            { keyId: vaultKeyId(credentials.previousVaultKey), key: credentials.previousVaultKey },
          ],
        }
      : {}),
    clock: deps.now,
  });
  const safeFetch = deps.safeFetch ?? createSafeFetch();
  const callback = (provider: ConnectionProvider) =>
    `${publicUrl}${CONNECTIONS_CALLBACK_PATH}/${provider}`;
  const registry: ProviderRegistry = createProviderRegistry({
    cms: {
      wordpress: createWordPressCmsPublisher({ vault, safeFetch }),
      webflow: createWebflowCmsPublisher({ vault, safeFetch }),
      ghost: createGhostCmsPublisher({ vault, safeFetch, now: deps.now }),
    },
    // The desktop's hush:// flow: the site's own page, no client credentials.
    oauth: { wordpress: createWordPressOAuthClient() },
    audit: createPsiSiteAudit({
      ...(deps.psiApiKey ? { apiKey: deps.psiApiKey } : {}),
      now: deps.now,
    }),
  });
  const { google, x, linkedin, wordpress_com: wordpressCom } = credentials.oauth;
  if (google && publicUrl) {
    registry.oauth.google = createGoogleOAuthClient({ ...google, redirectUri: callback("google") });
    registry.analytics.google = createGoogleSiteAnalytics({ vault });
  }
  if (x && publicUrl) {
    registry.oauth.x = createXOAuthClient({ ...x, redirectUri: callback("x") });
    registry.social.x = createXSocialPublisher({ vault, now: deps.now });
  }
  if (linkedin && publicUrl) {
    registry.oauth.linkedin = createLinkedInOAuthClient({
      ...linkedin,
      redirectUri: callback("linkedin"),
    });
    registry.social.linkedin = createLinkedInSocialPublisher({ vault, now: deps.now });
  }
  if (wordpressCom && publicUrl) {
    registry.oauth.wordpress_com = createWordPressComOAuthClient({
      ...wordpressCom,
      redirectUri: callback("wordpress_com"),
    });
    registry.cms.wordpress_com = createWordPressComCmsPublisher({ vault, safeFetch });
  }
  if (credentials.github) {
    const { appId, slug, privateKey } = credentials.github;
    registry.oauth.github = createGitHubAppClient({
      appId,
      slug,
      privateKey,
      clock: () => deps.now().getTime(),
    });
    registry.repo.github = createGitHubRepoProvider({ vault, appSlug: slug, now: deps.now });
  }
  if (credentials.fake && publicUrl) {
    registry.oauth.fake = createFakeOAuthClient({
      callbackUrl: callback("fake"),
      clock: () => deps.now().getTime(),
    });
    registry.social.fake = createFakeSocialPublisher({ vault, now: deps.now });
    registry.cms.fake = createFakeCmsPublisher({ vault, now: deps.now });
    registry.repo.fake = createFakeRepoProvider({ vault, now: deps.now });
    registry.analytics.fake = createFakeSiteAnalytics({ vault });
    registry.audit = createFakeSiteAudit({ now: deps.now });
  }
  return { hub: { vault, providers: registry, stateKey: connectionStateKey(vaultKey) } };
}
