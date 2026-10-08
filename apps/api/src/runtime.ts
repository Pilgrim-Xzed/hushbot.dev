import { accessSync, constants, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  createDaytonaComputerProvider,
  createDockerComputerProvider,
  createE2bComputerProvider,
  createFakeHostComputerProvider,
  createFileChatImageStore,
  createGatewayRuntime,
  createMicrosandboxComputerProvider,
  createNearRuntime,
  createScriptedRuntime,
} from "@hush/adapters";
import type { AgentRuntime, ChatImageStore, ComputerProvider, ComputerProviders } from "@hush/core";
import { COMPUTER_IDLE_MS } from "@hush/core";

const DEFAULT_MODEL = "anthropic/claude-sonnet-4.5";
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

/** Null when no model is configured; the app then reports modelConnected=false. */
export function resolveAgentRuntime(env: NodeJS.ProcessEnv): ResolvedRuntime | null {
  const mode = env.HUSH_AGENT_RUNTIME ?? "";
  if (mode === "scripted") {
    return { runtime: createScriptedRuntime(), model: "scripted", secrets: [] };
  }
  if (mode !== "" && mode !== "gateway" && mode !== "near") {
    throw new Error(
      `Unknown HUSH_AGENT_RUNTIME value "${mode}" (expected "gateway", "near", "scripted" or empty)`,
    );
  }
  const gatewayKey = env.AI_GATEWAY_API_KEY;
  const nearKey = env.NEAR_AI_API_KEY;
  // Explicit choice wins; otherwise whichever key is present, gateway first.
  if (mode === "near" || (mode === "" && !gatewayKey && nearKey)) {
    if (!nearKey) return null;
    const model = env.NEAR_AI_MODEL || DEFAULT_NEAR_MODEL;
    return { runtime: createNearRuntime({ apiKey: nearKey, model }), model, secrets: [nearKey] };
  }
  if (!gatewayKey) return null;
  const model = env.HUSH_MODEL ?? DEFAULT_MODEL;
  return {
    runtime: createGatewayRuntime({ apiKey: gatewayKey, model }),
    model,
    secrets: [gatewayKey],
  };
}

/**
 * The model Confidential bots run on: NEAR AI whenever NEAR_AI_API_KEY is
 * set, whichever runtime serves everyone else, and refusing any run its
 * metadata doesn't confirm private. Scripted mode keeps them offline: nothing
 * leaves this server, and their messages still record standard inference.
 * Null leaves Confidential bots without a model; they never fall back to the
 * standard one.
 */
export function resolvePrivateRuntime(env: NodeJS.ProcessEnv): ResolvedRuntime | null {
  if (env.HUSH_AGENT_RUNTIME === "scripted") {
    return { runtime: createScriptedRuntime(), model: "scripted", secrets: [] };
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
  /** Null when every computer slot is off. */
  providers: ComputerProviders | null;
  /** Values that must never appear in persisted errors. */
  secrets: string[];
}

interface ResolvedSlot {
  provider: ComputerProvider | null;
  secrets: readonly string[];
}

const EMPTY_SLOT: ResolvedSlot = { provider: null, secrets: [] };

/** Names the missing variable only; never echoes configured values. */
function requireVar(env: NodeJS.ProcessEnv, setting: string, name: string): string {
  const value = env[name];
  if (!value) {
    throw new Error(`${setting} requires ${name} to be set`);
  }
  return value;
}

/** True for a regular file this process may execute. */
function isExecutable(file: string): boolean {
  try {
    accessSync(file, constants.X_OK);
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

/**
 * The msb binary for HUSH_COMPUTER=microsandbox, checked at startup so a
 * missing install fails here rather than on a bot's first boot: HUSH_MSB_PATH,
 * then the installer's ~/.microsandbox/bin/msb, then PATH. Errors never echo
 * the configured path.
 */
function resolveMsbPath(env: NodeJS.ProcessEnv): string {
  const explicit = env.HUSH_MSB_PATH?.trim();
  if (explicit) {
    const file = path.resolve(repoRoot, explicit);
    if (!isExecutable(file)) {
      throw new Error("HUSH_MSB_PATH must point to the msb binary");
    }
    return file;
  }
  const home = env.HOME?.trim() || homedir();
  const searchPath = (env.PATH ?? "").split(path.delimiter).filter(Boolean);
  const found = [
    path.join(home, ".microsandbox", "bin", "msb"),
    ...searchPath.map((dir) => path.resolve(dir, "msb")),
  ].find(isExecutable);
  if (!found) {
    throw new Error(
      "HUSH_COMPUTER=microsandbox requires msb, which is not in ~/.microsandbox/bin or on PATH. " +
        "Install microsandbox or set HUSH_MSB_PATH (see infra/microsandbox/README.md).",
    );
  }
  return found;
}

/**
 * Container slot: one local machine per owner, shared by their container bots
 * with a screen each. Off unless HUSH_COMPUTER names a backend explicitly.
 */
function resolveContainerProvider(env: NodeJS.ProcessEnv): ComputerProvider | null {
  const mode = env.HUSH_COMPUTER ?? "";
  if (mode === "" || mode === "none") return null;
  const image = env.HUSH_COMPUTER_IMAGE ?? "hush/computer:local";
  const dataDir = path.resolve(repoRoot, env.DATA_DIR ?? "./data");
  if (mode === "docker") {
    const runtime = env.HUSH_COMPUTER_RUNTIME?.trim();
    return createDockerComputerProvider({
      image,
      dataDir,
      buildContext: path.join(repoRoot, "infra/computer"),
      ...(runtime ? { runtime } : {}),
    });
  }
  if (mode === "microsandbox") {
    return createMicrosandboxComputerProvider({ image, dataDir, msbPath: resolveMsbPath(env) });
  }
  throw new Error(
    `Unknown HUSH_COMPUTER value "${mode}" (expected "docker", "microsandbox" or "none")`,
  );
}

/**
 * Cloud slot: one sandbox per owner, shared by their cloud bots with a screen
 * each, from E2B when HUSH_COMPUTER_CLOUD=e2b or from Daytona when
 * HUSH_COMPUTER_CLOUD=daytona.
 */
function resolveCloudProvider(env: NodeJS.ProcessEnv): ResolvedSlot {
  const mode = env.HUSH_COMPUTER_CLOUD ?? "";
  if (mode === "" || mode === "none") return EMPTY_SLOT;
  if (mode === "e2b") return resolveE2bProvider(env);
  if (mode === "daytona") return resolveDaytonaProvider(env);
  throw new Error(
    `Unknown HUSH_COMPUTER_CLOUD value "${mode}" (expected "e2b", "daytona" or "none")`,
  );
}

function resolveE2bProvider(env: NodeJS.ProcessEnv): ResolvedSlot {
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

function resolveDaytonaProvider(env: NodeJS.ProcessEnv): ResolvedSlot {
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

/**
 * One provider per computer-type slot: HUSH_COMPUTER drives the container
 * slot and HUSH_COMPUTER_CLOUD the cloud one. The confidential slot is the
 * cloud provider itself (each Confidential bot gets a machine of its own on
 * it), and is on only when a private model is connected, since Confidential
 * bots run on nothing else. `secrets` carries the E2B and Daytona credentials
 * for run-error sanitization.
 */
export function resolveComputerProviders(
  env: NodeJS.ProcessEnv,
  options: { privateModel: boolean },
): ResolvedComputers {
  const container = resolveContainerProvider(env);
  const cloud = resolveCloudProvider(env);
  const providers: ComputerProviders = {
    confidential: options.privateModel ? cloud.provider : null,
    cloud: cloud.provider,
    container,
  };
  const anyOn = Object.values(providers).some((provider) => provider !== null);
  return {
    providers: anyOn ? providers : null,
    secrets: [...cloud.secrets],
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
 * sandbox slots and off unless HUSH_COMPUTER_HOST names a backend: "fake" for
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
