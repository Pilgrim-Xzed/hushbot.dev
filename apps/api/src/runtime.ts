import { isIPv4 } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ComputerEgress } from "@hush/adapters";
import {
  createDaytonaComputerProvider,
  createE2bComputerProvider,
  createFakeHostComputerProvider,
  createFileChatImageStore,
  createNearRuntime,
  createScriptedRuntime,
} from "@hush/adapters";
import type {
  AgentRuntime,
  ChatImageStore,
  ComputerProvider,
  EgressRoute,
  ScreenRef,
} from "@hush/core";
import { COMPUTER_IDLE_MS } from "@hush/core";

const DEFAULT_NEAR_MODEL = "z-ai/glm-5.3-flash";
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
  runtime: AgentRuntime;
  model: string;
  secrets: string[];
}

/**
 * The private model every bot runs on: NEAR AI whenever NEAR_AI_API_KEY is
 * set, refusing any run its metadata doesn't confirm private. Scripted mode
 * keeps everything offline: nothing leaves this server, and its messages
 * record standard inference. Null when neither is configured; the app then
 * reports modelConnected=false and runs fail fast.
 */
export function resolveAgentRuntime(env: NodeJS.ProcessEnv): ResolvedRuntime | null {
  const mode = env.HUSH_AGENT_RUNTIME ?? "";
  if (mode === "scripted") {
    return { runtime: createScriptedRuntime(), model: "scripted", secrets: [] };
  }
  if (mode !== "") {
    throw new Error(`Unknown HUSH_AGENT_RUNTIME value "${mode}" (expected "scripted" or empty)`);
  }
  const nearKey = env.NEAR_AI_API_KEY;
  if (!nearKey) return null;
  const model = env.NEAR_AI_MODEL || DEFAULT_NEAR_MODEL;
  return {
    runtime: createNearRuntime({ apiKey: nearKey, model, privateOnly: true }),
    model,
    secrets: [nearKey],
  };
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
