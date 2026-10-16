import { isIPv4 } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ComputerEgress, GatewayModelsOptions } from "@hush/adapters";
import {
  createDaytonaComputerProvider,
  createE2bComputerProvider,
  createFakeComputerProvider,
  createFakeHostComputerProvider,
  createFileChatImageStore,
  createGatewayRuntime,
  createInProcessQueue,
  createSafeFetch,
  createScriptedRuntime,
  fetchGatewayModels,
} from "@hush/adapters";
import type { ModelOption } from "@hush/contracts";
import { MODEL_ID_MAX_LENGTH } from "@hush/contracts";
import type {
  AgentRuntime,
  ChatImageStore,
  CodingDeps,
  ComputerProvider,
  ConnectionDeps,
  EgressRoute,
  JobQueue,
  Repos,
  SafeFetch,
  ScreenRef,
} from "@hush/core";
import { COMPUTER_IDLE_MS, JOB_HANDLERS } from "@hush/core";

const DEFAULT_MODEL = "xiaomi/mimo-v2.6-pro-ultraspeed";
const SCRIPTED_MODEL = "scripted";
/** A gateway model id: "creator/model", e.g. "xiaomi/mimo-v2.6-pro-ultraspeed". */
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
      `${name} must be ${shape} such as "xiaomi/mimo-v2.6-pro-ultraspeed", at most ${MODEL_ID_MAX_LENGTH} characters each`,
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
 * a screen each, from E2B when HUSH_COMPUTER_CLOUD=e2b, from Daytona when
 * HUSH_COMPUTER_CLOUD=daytona, or in memory when HUSH_COMPUTER_CLOUD=fake (offline
 * development only: nothing boots, screenshots are blank). `secrets` carries the provider's credentials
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
  // Offline development: in-memory machines, so scheduled runs that need a
  // computer (the CMO's Growth and Follow-up) can be tried with nothing installed.
  if (mode === "fake") return { provider: createFakeComputerProvider(), egress: null, secrets: [] };
  throw new Error(
    `Unknown HUSH_COMPUTER_CLOUD value "${mode}" (expected "e2b", "daytona", "fake" or "none")`,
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
    coding?: CodingDeps;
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
        ...(deps.coding ? { coding: deps.coding } : {}),
      },
    });
    if (deps.coding) deps.coding.queue = queue;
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
  const queue = createPostgresJobQueue(createDb(databaseUrl));
  if (deps.coding) deps.coding.queue = queue;
  return { queue, mode: "external", stop: () => {} };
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

// One provider/vault composition for this API and the external worker.
export type {
  ClientCredentials,
  ConnectionCredentials,
  ConnectionsDeps,
  GitHubAppCredentials,
  OAuthCredentialProvider,
  ResolvedConnections,
} from "@hush/adapters";
export {
  connectionStateKey,
  OAUTH_CREDENTIAL_VARS,
  resolveConnectionCredentials,
  resolveConnections,
  resolveVaultKey,
  VAULT_KEY_BYTES,
  vaultKeyId,
} from "@hush/adapters";
