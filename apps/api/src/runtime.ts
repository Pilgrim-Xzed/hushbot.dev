import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  createDaytonaComputerProvider,
  createE2bComputerProvider,
  createFakeHostComputerProvider,
  createFileChatImageStore,
  createNearRuntime,
  createScriptedRuntime,
} from "@hush/adapters";
import type { AgentRuntime, ChatImageStore, ComputerProvider } from "@hush/core";
import { COMPUTER_IDLE_MS } from "@hush/core";

const DEFAULT_NEAR_MODEL = "z-ai/glm-5.3-flash";
const DEFAULT_E2B_TEMPLATE = "hush-computer";
const DEFAULT_DAYTONA_SNAPSHOT = "hush-computer";
/** Daytona's own switches for OpenTelemetry tracing of all host HTTP traffic. */
const DAYTONA_OTEL_VARS = ["DAYTONA_OTEL_ENABLED", "DAYTONA_EXPERIMENTAL_OTEL_ENABLED"] as const;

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
  /** Values that must never appear in persisted errors. */
  secrets: string[];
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
export function resolveComputerProvider(env: NodeJS.ProcessEnv): ResolvedComputers {
  const mode = env.HUSH_COMPUTER_CLOUD ?? "";
  if (mode === "" || mode === "none") return { provider: null, secrets: [] };
  if (mode === "e2b") return resolveE2bProvider(env);
  if (mode === "daytona") return resolveDaytonaProvider(env);
  throw new Error(
    `Unknown HUSH_COMPUTER_CLOUD value "${mode}" (expected "e2b", "daytona" or "none")`,
  );
}

function resolveE2bProvider(env: NodeJS.ProcessEnv): ResolvedComputers {
  const setting = "HUSH_COMPUTER_CLOUD=e2b";
  const apiKey = requireVar(env, setting, "E2B_API_KEY");
  const controlSecret = requireVar(env, setting, "E2B_CONTROL_SECRET");
  const template = env.E2B_TEMPLATE?.trim() || DEFAULT_E2B_TEMPLATE;
  const domain = env.E2B_DOMAIN?.trim();
  return {
    provider: createE2bComputerProvider({
      apiKey,
      template,
      controlSecret,
      ...(domain ? { domain } : {}),
    }),
    secrets: [apiKey, controlSecret],
  };
}

function resolveDaytonaProvider(env: NodeJS.ProcessEnv): ResolvedComputers {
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
    }),
    secrets: [apiKey, controlSecret],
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
