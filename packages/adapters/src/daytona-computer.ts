import type { ComputerState } from "@hush/contracts";
import type {
  Computer,
  ComputerAction,
  ComputerActOptions,
  ComputerProvider,
  ComputerScreenshot,
  ComputerStream,
  EgressRoute,
  EnsureRunningOptions,
  ExecResult,
  FileEntry,
  ScreenRef,
} from "@hush/core";
import * as z from "zod";
import type { BootReporter } from "./boot-progress.js";
import { createBootReporter } from "./boot-progress.js";
import type { ComputerControlClient, ComputerEgress } from "./computer-control-client.js";
import {
  ACT_REQUEST_TIMEOUT_MS,
  actRequestBody,
  controlTokenFor,
  createComputerControlClient,
  createEgressSender,
  DEFAULT_EXEC_TIMEOUT_MS,
  EXEC_REQUEST_SLACK_MS,
  egressPasswordFor,
  ListFilesResponseSchema,
  LooseResponseSchema,
  MAX_FILE_RESPONSE_BYTES,
  MAX_OBSERVE_RESPONSE_BYTES,
  MAX_RESPONSE_BYTES,
  ObserveResponseSchema,
  observeRequestBody,
  REQUEST_TIMEOUT_MS,
  ReadFileResponseSchema,
  readBounded,
  SCREEN_ID_PATTERN,
  ShellResponseSchema,
  screenshotOf,
  shellRequestBody,
} from "./computer-control-client.js";

/**
 * Daytona-backed cloud computer: one sandbox per machine, created from the
 * hush snapshot (`pnpm computer:daytona-snapshot`) and controlled through
 * Daytona's preview proxy with the same control protocol as the other
 * computers. Every handle on a machine shares its sandbox, boot, stop and
 * control token; each drives its own screen. Each sandbox has a deterministic
 * name (hush-computer-<machineId>) and each machine's control token derives
 * from the control secret, so the provider survives API restarts and persists
 * nothing. Daytona runs the snapshot's entrypoint (start.sh) with the sandbox
 * env on every start, so there is no launch step.
 *
 * There is deliberately no Daytona SDK: it opens a WebSocket when constructed
 * and can trace all of the host's HTTP traffic from environment variables. The
 * control plane is a small fetch client for Daytona's REST API instead.
 *
 * Daytona stores the sandbox env (including the machine's control token) and
 * can read the sandbox's files, memory, and screens.
 *
 * This module must never log: the API key, the control secret, the derived
 * control tokens, the egress secret and passwords, and the preview tokens are
 * credentials (a preview token is sandbox-wide and also opens Daytona's
 * toolbox, which can exec); sandbox ids appear in every preview URL; and error
 * bodies may describe user activity.
 */
export interface DaytonaComputerProviderOptions {
  /** Daytona API key with write:sandboxes; sent only to apiUrl. */
  apiKey: string;
  /** Per-deployment secret; each machine's control token is derived from it. */
  controlSecret: string;
  /** Snapshot name or id built by `pnpm computer:daytona-snapshot`, e.g. "hush-computer". */
  snapshot: string;
  /** Daytona API base URL. Default "https://app.daytona.io/api". */
  apiUrl?: string;
  /** Region ("us" or "eu"); the snapshot must live there too. Default: the organization's. */
  target?: string;
  /**
   * IANA zone of the region sandboxes egress from, set as the desktop's TZ. Daytona keeps a
   * sandbox's env from its creation, so only sandboxes created after a change see it. Default: UTC.
   */
  timezone?: string;
  /**
   * The static egress proxy every browser leaves through, never directly. Each
   * sandbox gets its own login after every start; the secret never enters one.
   * Sandboxes created with it keep their browsers offline without it, so
   * turning it off means creating them again. Default: the sandbox's network.
   */
  egress?: ComputerEgress;
  /**
   * The screens on a machine whose browsers leave through their owner's Mac
   * instead, asked with any screen on it and sent with the egress login.
   * Default: every browser uses the machine's login.
   */
  egressRoutes?: (screen: ScreenRef) => Promise<EgressRoute[]>;
  /** Idle minutes before Daytona stops a sandbox; preview traffic counts as activity. Default 30. */
  autoStopMinutes?: number;
  /** Minutes a stopped sandbox waits before it is archived (unbilled, slower to start). Default 7 days. */
  autoArchiveMinutes?: number;
  /** Test seam: the Daytona control plane. Default: the REST client below. */
  sandboxApi?: DaytonaSandboxApi;
  /** Test seam: fetch for control requests to sandboxes. Default: globalThis.fetch. */
  controlFetch?: typeof fetch;
}

/** One sandbox as the adapter needs it; Daytona's wire format stays behind the seam. */
export interface DaytonaSandboxRow {
  sandboxId: string;
  /** Daytona's sandbox state, e.g. "started", "stopped", "archived", "error". */
  state: string;
  /** For an error state: whether recover() can bring it back. */
  recoverable: boolean;
  /** Daytona's reason for an error state; may name the sandbox, so callers redact it. */
  errorReason?: string;
}

export interface DaytonaSandboxApi {
  /** The sandbox with this exact name, or undefined when there is none. */
  find(name: string): Promise<DaytonaSandboxRow | undefined>;
  /** Creates a sandbox from the snapshot and waits until it has started; undefined when the name is taken. */
  create(options: {
    name: string;
    snapshot: string;
    labels: Record<string, string>;
    envVars: Record<string, string>;
    autoStopMinutes: number;
    autoArchiveMinutes: number;
  }): Promise<DaytonaSandboxRow | undefined>;
  /** Starts a stopped, archived, or paused sandbox and waits until it has started. */
  start(sandboxId: string): Promise<void>;
  /** Stops a started sandbox and waits until it has stopped. */
  stop(sandboxId: string): Promise<void>;
  /** Recovers a sandbox from a recoverable error and waits until it has left the error state. */
  recover(sandboxId: string): Promise<void>;
  /** The preview URL of a sandbox port and the token it requires; the token rotates on every start. */
  previewLink(sandboxId: string, port: number): Promise<{ url: string; token: string }>;
  /** Resets the sandbox's auto-stop timer. */
  touch(sandboxId: string): Promise<void>;
}

export interface DaytonaSandboxApiOptions {
  /** Daytona API key; sent only to apiUrl, and never across a redirect. */
  apiKey: string;
  /** Daytona API base URL. Default "https://app.daytona.io/api". */
  apiUrl?: string;
  /** Region new sandboxes are created in. Default: the organization's. */
  target?: string;
  /** Test seam: fetch for Daytona API requests. Default: globalThis.fetch. */
  fetchImpl?: typeof fetch;
  /** Test seam: how often state transitions are polled. Default 1s. */
  pollIntervalMs?: number;
  /** Test seam: caps every wait for a state transition. */
  maxWaitMs?: number;
}

const DEFAULT_API_URL = "https://app.daytona.io/api";
const DEFAULT_AUTO_STOP_MINUTES = 30;
const DEFAULT_AUTO_ARCHIVE_MINUTES = 7 * 24 * 60;
// Sandboxes are never deleted automatically: deleting one destroys the home.
const AUTO_DELETE_DISABLED = -1;
const SANDBOX_USER = "hush";
// Sandbox env beyond the control token, from the /dev/shm smoke test: none.
// Debian's Chromium wrapper discards CHROMIUM_FLAGS from the environment and
// adds --disable-dev-shm-usage by itself whenever /dev/shm is under ~3.8 GB,
// and this Chromium backs shared memory with memfd anyway, so Daytona's 64 MB
// /dev/shm default needs no flag.
const EXTRA_SANDBOX_ENV: Readonly<Record<string, string>> = {};

const API_REQUEST_TIMEOUT_MS = 60_000;
const MAX_API_RESPONSE_BYTES = 1024 * 1024;
const STATE_POLL_INTERVAL_MS = 1_000;
const CREATE_WAIT_MS = 180_000;
const START_WAIT_MS = 300_000;
const STOP_WAIT_MS = 60_000;
const RECOVER_WAIT_MS = 120_000;

const CONTROL_PORT = 7070;
const HEALTH_TIMEOUT_MS = 90_000;
const HEALTH_POLL_INTERVAL_MS = 500;
// A sandbox found started may still be booting its desktop (another API
// process started it a moment ago); give it this long before restarting it.
const DESKTOP_RESTART_GRACE_MS = 15_000;
// How long to wait out a transition someone else began (creating, stopping…).
const SETTLE_TIMEOUT_MS = 120_000;
const SETTLE_POLL_INTERVAL_MS = 1_000;

const PREVIEW_TOKEN_HEADER = "x-daytona-preview-token";
const SKIP_WARNING_HEADER = "x-daytona-skip-preview-warning";
const SKIP_ACTIVITY_HEADER = "x-daytona-skip-last-activity-update";
const PROXY_ERROR_HEADER = "x-daytona-error-code";

const MACHINE_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const SANDBOX_ID_PATTERN = /^[A-Za-z0-9-]{1,128}$/;
const PREVIEW_HOST_PATTERN = /^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;

/** States in which the computer is not running and will not start by itself. */
const OFF_STATES = new Set([
  "destroyed",
  "destroying",
  "stopped",
  "stopping",
  "archived",
  "archiving",
  "paused",
  "pausing",
]);
const FAILED_STATES = new Set(["error", "build_failed"]);
/** States a start brings back; files survive, the desktop session does not. */
const STARTABLE_STATES = new Set(["stopped", "archived", "paused"]);
/** States that satisfy a wait for stopped. */
const STOPPED_STATES = new Set(["stopped", "archived", "destroyed"]);

function isDeleted(state: string): boolean {
  return state === "destroyed" || state === "destroying";
}

const SandboxResponseSchema = z.object({
  id: z.string().min(1),
  state: z.string().optional(),
  recoverable: z.boolean().optional(),
  errorReason: z.string().nullish(),
});
const PreviewUrlResponseSchema = z.object({ url: z.string(), token: z.string() });
const ApiErrorSchema = z.object({ message: z.union([z.string(), z.array(z.string())]) });

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

/** Deterministic per machine, so any API process finds the same sandbox without a lookup table. */
function sandboxNameFor(machineId: string): string {
  if (!MACHINE_ID_PATTERN.test(machineId)) {
    throw new Error("A Daytona computer needs a machine id of letters, digits, '-' or '_'.");
  }
  return `hush-computer-${machineId}`;
}

/** Screen ids follow the control server's rule, so a bad one fails here rather than mid-run. */
function checkScreenId(screenId: string | null): void {
  if (screenId !== null && !SCREEN_ID_PATTERN.test(screenId)) {
    throw new Error(
      "A Daytona computer needs a screen id of letters, digits, '-' or '_' that starts with a letter or digit.",
    );
  }
}

function apiBaseUrl(apiUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(apiUrl);
  } catch {
    throw new Error("The Daytona API URL is not a valid URL.");
  }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.search) {
    throw new Error("The Daytona API URL must be https, without credentials or a query.");
  }
  return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`;
}

/** The origin of a preview URL, when it is a plain https origin; anything else is refused. */
function previewOrigin(url: string): string | undefined {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  const plain =
    parsed.protocol === "https:" &&
    !parsed.username &&
    !parsed.password &&
    parsed.pathname === "/" &&
    !parsed.search &&
    !parsed.hash &&
    PREVIEW_HOST_PATTERN.test(parsed.hostname);
  return plain ? parsed.origin : undefined;
}

interface ApiResponse {
  ok: boolean;
  status: number;
  payload: unknown;
}

/**
 * The default control-plane seam: Daytona's REST API over fetch. Sandboxes are
 * private (every preview request needs the preview token), run as the
 * snapshot's `hush` user, stop after autoStopMinutes idle, archive after
 * autoArchiveMinutes stopped, and are never deleted automatically.
 */
export function createDaytonaSandboxApi(options: DaytonaSandboxApiOptions): DaytonaSandboxApi {
  const baseUrl = apiBaseUrl(options.apiUrl ?? DEFAULT_API_URL);
  const fetchImpl = options.fetchImpl ?? fetch;
  const pollIntervalMs = options.pollIntervalMs ?? STATE_POLL_INTERVAL_MS;

  function redactKey(text: string): string {
    return options.apiKey ? text.split(options.apiKey).join("[redacted]") : text;
  }

  /** Daytona's own error message, never the raw body. */
  function errorDetail(payload: unknown): string {
    const parsed = ApiErrorSchema.safeParse(payload);
    if (!parsed.success) return "";
    const { message } = parsed.data;
    return redactKey(Array.isArray(message) ? message.join("; ") : message).slice(0, 500);
  }

  function failure(action: string, response: ApiResponse): Error {
    if (response.status === 401) {
      return new Error("Daytona rejected the API key. Check DAYTONA_API_KEY.");
    }
    if (response.status === 403) return new Error("The Daytona API key lacks write:sandboxes.");
    if (response.status === 429) {
      return new Error(
        "Daytona is rate limiting requests or the organization's resource pool is full.",
      );
    }
    const detail = errorDetail(response.payload);
    return new Error(
      `Daytona ${action} failed (${response.status})${detail ? `: ${detail}` : "."}`,
    );
  }

  async function call(
    action: string,
    method: "GET" | "POST",
    path: string,
    body?: unknown,
  ): Promise<ApiResponse> {
    let response: Response;
    try {
      response = await fetchImpl(`${baseUrl}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${options.apiKey}`,
          accept: "application/json",
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        // Never follow a redirect: the API key must not leave the API origin.
        redirect: "error",
        signal: AbortSignal.timeout(API_REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      throw error instanceof DOMException && error.name === "TimeoutError"
        ? new Error(`Daytona ${action} timed out.`)
        : new Error(`Daytona ${action} failed: the API is unreachable.`);
    }
    let text: string;
    try {
      text = await readBounded(response, MAX_API_RESPONSE_BYTES);
    } catch {
      throw new Error(`Daytona ${action} returned an unreadable response.`);
    }
    let payload: unknown;
    try {
      payload = text.trim() === "" ? {} : JSON.parse(text);
    } catch {
      payload = undefined;
    }
    return { ok: response.ok, status: response.status, payload };
  }

  function parseSandbox(action: string, payload: unknown): DaytonaSandboxRow {
    // Parsing drops everything else, including the sandbox env (and with it
    // the machine's control token) that Daytona returns on single reads.
    const parsed = SandboxResponseSchema.safeParse(payload);
    if (!parsed.success) throw new Error(`Daytona ${action} returned an unexpected response.`);
    const { id, state, recoverable, errorReason } = parsed.data;
    return {
      sandboxId: id,
      state: state ?? "unknown",
      recoverable: recoverable === true,
      ...(errorReason ? { errorReason } : {}),
    };
  }

  function sandboxPath(idOrName: string, suffix = ""): string {
    return `/sandbox/${encodeURIComponent(idOrName)}${suffix}`;
  }

  async function get(action: string, idOrName: string): Promise<DaytonaSandboxRow | undefined> {
    const response = await call(action, "GET", sandboxPath(idOrName));
    if (response.status === 404) return undefined;
    if (!response.ok) throw failure(action, response);
    return parseSandbox(action, response.payload);
  }

  /**
   * Polls until the sandbox reaches `target`, failing on an error state or the
   * deadline. "recovered" means out of the error state, in whatever state the
   * recovery left it; until then an unchanged recoverable error is waited out.
   * Failures never name the sandbox: callers may not know its id yet.
   */
  async function waitFor(
    action: string,
    sandboxId: string,
    target: "started" | "stopped" | "recovered",
    waitMs: number,
    first?: DaytonaSandboxRow,
  ): Promise<DaytonaSandboxRow> {
    try {
      return await poll(action, sandboxId, target, waitMs, first);
    } catch (error) {
      const message = error instanceof Error ? error.message : `Daytona ${action} failed.`;
      throw new Error(message.split(sandboxId).join("[redacted]").slice(0, 500));
    }
  }

  async function poll(
    action: string,
    sandboxId: string,
    target: "started" | "stopped" | "recovered",
    waitMs: number,
    first?: DaytonaSandboxRow,
  ): Promise<DaytonaSandboxRow> {
    const deadline = Date.now() + Math.min(waitMs, options.maxWaitMs ?? waitMs);
    let row = first ?? (await get(action, sandboxId));
    // The error a recovery starts from; reads repeat it until the recovery job completes.
    const failedWith = target === "recovered" ? row?.errorReason : undefined;
    for (;;) {
      if (!row) {
        // Gone counts as stopped; nothing can start a deleted sandbox.
        if (target === "stopped") return { sandboxId, state: "destroyed", recoverable: false };
        throw new Error(`Daytona ${action} failed: the sandbox was deleted.`);
      }
      const reached =
        target === "started"
          ? row.state === "started"
          : target === "stopped"
            ? STOPPED_STATES.has(row.state)
            : !FAILED_STATES.has(row.state);
      if (reached && !(target === "recovered" && isDeleted(row.state))) return row;
      if (FAILED_STATES.has(row.state)) {
        const pending =
          target === "recovered" &&
          row.state === "error" &&
          row.recoverable &&
          row.errorReason === failedWith;
        if (!pending) {
          throw new Error(
            `Daytona ${action} failed: ${redactKey(row.errorReason ?? `the sandbox is ${row.state}`)}`,
          );
        }
      }
      if (target !== "stopped" && isDeleted(row.state)) {
        throw new Error(`Daytona ${action} failed: the sandbox was deleted.`);
      }
      if (Date.now() >= deadline) {
        throw new Error(
          target === "started"
            ? "Daytona did not start the computer in time."
            : target === "stopped"
              ? "Daytona did not stop the computer in time."
              : "Daytona did not recover the computer in time.",
        );
      }
      await sleep(pollIntervalMs);
      row = await get(action, sandboxId);
    }
  }

  async function transition(
    action: "start" | "stop" | "recover",
    sandboxId: string,
    target: "started" | "stopped" | "recovered",
    waitMs: number,
  ): Promise<void> {
    const response = await call(action, "POST", sandboxPath(sandboxId, `/${action}`));
    if (!response.ok) throw failure(action, response);
    await waitFor(action, sandboxId, target, waitMs);
  }

  return {
    async find(name) {
      return get("lookup", name);
    },

    async create({ name, snapshot, labels, envVars, autoStopMinutes, autoArchiveMinutes }) {
      const response = await call("create", "POST", "/sandbox", {
        name,
        snapshot,
        user: SANDBOX_USER,
        env: envVars,
        labels,
        public: false,
        autoStopInterval: autoStopMinutes,
        autoArchiveInterval: autoArchiveMinutes,
        autoDeleteInterval: AUTO_DELETE_DISABLED,
        ...(options.target ? { target: options.target } : {}),
      });
      // The name is unique per organization: another process created it first.
      if (response.status === 409) return undefined;
      if (
        (response.status === 400 || response.status === 404) &&
        /snapshot/i.test(errorDetail(response.payload))
      ) {
        throw new Error(
          `The cloud computer's snapshot "${snapshot}" is not installed or is inactive. Run: pnpm computer:daytona-snapshot`,
        );
      }
      if (!response.ok) throw failure("create", response);
      const created = parseSandbox("create", response.payload);
      return waitFor("create", created.sandboxId, "started", CREATE_WAIT_MS, created);
    },

    async start(sandboxId) {
      await transition("start", sandboxId, "started", START_WAIT_MS);
    },

    async stop(sandboxId) {
      await transition("stop", sandboxId, "stopped", STOP_WAIT_MS);
    },

    async recover(sandboxId) {
      // Daytona answers before the recovery job runs: the sandbox still reads
      // as error, then lands started or stopped depending on the runner.
      await transition("recover", sandboxId, "recovered", RECOVER_WAIT_MS);
    },

    async previewLink(sandboxId, port) {
      const action = "preview link";
      const response = await call(
        action,
        "GET",
        sandboxPath(sandboxId, `/ports/${port}/preview-url`),
      );
      if (!response.ok) throw failure(action, response);
      const parsed = PreviewUrlResponseSchema.safeParse(response.payload);
      if (!parsed.success) throw new Error(`Daytona ${action} returned an unexpected response.`);
      return { url: parsed.data.url, token: parsed.data.token };
    },

    async touch(sandboxId) {
      const response = await call("activity", "POST", sandboxPath(sandboxId, "/last-activity"));
      if (!response.ok) throw failure("activity", response);
    },
  };
}

/** A started sandbox's control endpoint: the preview origin and its current token. */
interface PreviewHandle {
  sandboxId: string;
  origin: string;
  previewToken: string;
}

function nonNegativeInteger(value: number, name: string): number {
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`${name} must be a whole number of minutes, 0 or more.`);
  }
  return value;
}

export function createDaytonaComputerProvider(
  options: DaytonaComputerProviderOptions,
): ComputerProvider {
  const autoStopMinutes = nonNegativeInteger(
    options.autoStopMinutes ?? DEFAULT_AUTO_STOP_MINUTES,
    "autoStopMinutes",
  );
  const autoArchiveMinutes = nonNegativeInteger(
    options.autoArchiveMinutes ?? DEFAULT_AUTO_ARCHIVE_MINUTES,
    "autoArchiveMinutes",
  );
  const sandboxApi =
    options.sandboxApi ??
    createDaytonaSandboxApi({
      apiKey: options.apiKey,
      ...(options.apiUrl ? { apiUrl: options.apiUrl } : {}),
      ...(options.target ? { target: options.target } : {}),
    });
  const controlFetch = options.controlFetch ?? fetch;
  const egress = options.egress;
  // Read once by the control server, which hands it to every screen it starts.
  // HUSH_EGRESS keeps its browsers offline until the egress login arrives.
  const desktopEnv: Record<string, string> = {
    ...(options.timezone ? { TZ: options.timezone } : {}),
    ...(egress ? { HUSH_EGRESS: "1" } : {}),
  };
  // Keyed by machine id: every screen handle on a machine shares its sandbox and boot.
  const sandboxes = new Map<string, PreviewHandle>();
  const boots = new Map<string, Promise<void>>();
  // What each machine's control server, named by its preview token (new on
  // every start, so new for every control server), got (or is getting) of
  // this process's egress login and routes. A boot always sends them; after
  // an API restart or a start behind this process's back, the first request does.
  const egressed = createEgressSender(egress, options.egressRoutes);
  // Every sandbox id and preview token seen, so failures are redacted even
  // after the cache entry that held them was dropped.
  const learned = new Set<string>();

  function redact(text: string, machineSecrets: readonly string[]): string {
    let safe = text;
    for (const secret of [options.apiKey, options.controlSecret, ...machineSecrets, ...learned]) {
      if (secret) safe = safe.split(secret).join("[redacted]");
    }
    return safe.slice(0, 500);
  }

  function computer(screen: ScreenRef): Computer {
    const { machineId, screenId } = screen;
    const name = sandboxNameFor(machineId);
    checkScreenId(screenId);
    const token = controlTokenFor(options.controlSecret, machineId);
    // Credentials like the token: the egress secret and this machine's password.
    const egressSecrets = egress
      ? [egress.secret, egressPasswordFor(egress.secret, machineId)]
      : [];
    const machineSecrets = [token, ...egressSecrets];

    /** Runs a control-plane call, redacting every credential from its failure. */
    async function vendor<T>(call: () => Promise<T>): Promise<T> {
      try {
        return await call();
      } catch (error) {
        const message = error instanceof Error ? error.message : "Daytona request failed.";
        throw new Error(redact(message, machineSecrets));
      }
    }

    async function findSandbox(): Promise<DaytonaSandboxRow | undefined> {
      const row = await vendor(() => sandboxApi.find(name));
      if (row) learned.add(row.sandboxId);
      return row;
    }

    /** Fetches the sandbox's preview link (a fresh token after every start) and caches it. */
    async function rememberPreview(sandboxId: string): Promise<PreviewHandle> {
      learned.add(sandboxId);
      if (!SANDBOX_ID_PATTERN.test(sandboxId)) {
        throw new Error("The cloud computer's control endpoint is invalid.");
      }
      const link = await vendor(() => sandboxApi.previewLink(sandboxId, CONTROL_PORT));
      if (link.token) learned.add(link.token);
      const origin = previewOrigin(link.url);
      if (!origin || !link.token) {
        throw new Error("The cloud computer's control endpoint is invalid.");
      }
      const handle = { sandboxId, origin, previewToken: link.token };
      sandboxes.set(machineId, handle);
      return handle;
    }

    async function previewFor(sandboxId: string): Promise<PreviewHandle> {
      const cached = sandboxes.get(machineId);
      if (cached?.sandboxId === sandboxId) return cached;
      return rememberPreview(sandboxId);
    }

    /** Resolves the control endpoint; a computer that is not started is off, never started here. */
    async function resolveSandbox(): Promise<PreviewHandle> {
      const handle = sandboxes.get(machineId) ?? (await findStarted());
      // Nothing reaches a browser before its egress is set.
      await egressed.ready(screen, handle.previewToken, () => clientFor(handle));
      return handle;
    }

    async function findStarted(): Promise<PreviewHandle> {
      const row = await findSandbox();
      if (row?.state !== "started") {
        throw new Error("The computer is off. Boot it before sending commands.");
      }
      return previewFor(row.sandboxId);
    }

    function clientFor(handle: PreviewHandle): ComputerControlClient {
      const forget = () => {
        if (sandboxes.get(machineId) === handle) sandboxes.delete(machineId);
      };
      const previewFetch = ((input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        const headers = new Headers(init?.headers);
        headers.set(PREVIEW_TOKEN_HEADER, handle.previewToken);
        // Answer with JSON errors, never the browser warning page.
        headers.set(SKIP_WARNING_HEADER, "true");
        // Status polling must not keep an idle computer (and its bill) alive.
        if (new URL(String(input)).pathname === "/healthz") {
          headers.set(SKIP_ACTIVITY_HEADER, "true");
        }
        // Never follow a redirect: the tokens must not leave the preview origin.
        return controlFetch(input, { ...init, headers, redirect: "manual" }).then((response) => {
          // The proxy answered instead of the computer: the token rotated or
          // the sandbox stopped. Re-derive both on the next request.
          if (
            response.headers.has(PROXY_ERROR_HEADER) ||
            response.status === 401 ||
            response.status === 403 ||
            (response.status >= 300 && response.status < 400)
          ) {
            forget();
          }
          return response;
        });
      }) as typeof fetch;
      return createComputerControlClient({
        baseUrl: handle.origin,
        token,
        fetchImpl: previewFetch,
        screenId,
        alsoRedact: [
          options.apiKey,
          options.controlSecret,
          ...egressSecrets,
          handle.sandboxId,
          handle.previewToken,
        ],
        // A dead connection may mean the sandbox stopped or moved: re-derive
        // it from the Daytona API on the next request.
        onConnectionFailure: forget,
      });
    }

    async function controlRequest<T extends z.ZodType>(
      schema: T,
      pathname: string,
      body: unknown,
      limits: { timeoutMs: number; maxBytes: number },
    ): Promise<z.infer<T>> {
      return clientFor(await resolveSandbox()).request(schema, pathname, body, limits);
    }

    /**
     * Brings the sandbox to started: creates it, starts it, recovers it (and
     * starts it if recovery left it off), or waits out a transition someone
     * else began. Only a sandbox that was already started may get a desktop
     * restart; every other path just ran the entrypoint. Reports the step each
     * path is on; a conflict reports nothing (the winner's sandbox decides).
     */
    async function settleStarted(
      report: BootReporter,
    ): Promise<{ sandboxId: string; restartable: boolean }> {
      let deadline = Date.now() + SETTLE_TIMEOUT_MS;
      let conflicted = false;
      let recovered = false;
      for (;;) {
        const row = await findSandbox();
        if (!row || row.state === "destroyed") {
          report.plan(["pull", "verify"]);
          report.step("pull");
          const created = await vendor(() =>
            sandboxApi.create({
              name,
              snapshot: options.snapshot,
              labels: { hushMachineId: machineId },
              // The control token goes last so nothing can replace it.
              envVars: { ...EXTRA_SANDBOX_ENV, ...desktopEnv, HUSH_CONTROL_TOKEN: token },
              autoStopMinutes,
              autoArchiveMinutes,
            }),
          );
          if (created) {
            learned.add(created.sandboxId);
            return { sandboxId: created.sandboxId, restartable: false };
          }
          // Another process created it first: use theirs. A second conflict
          // means the name is held by something this lookup cannot see.
          if (conflicted) throw new Error("Daytona create failed: the sandbox name is taken.");
          conflicted = true;
          continue;
        }
        if (row.state === "started") {
          report.plan(["verify"]);
          return { sandboxId: row.sandboxId, restartable: !recovered };
        }
        if (STARTABLE_STATES.has(row.state)) {
          report.plan(["boot", "verify"]);
          report.step("boot");
          await vendor(() => sandboxApi.start(row.sandboxId));
          return { sandboxId: row.sandboxId, restartable: false };
        }
        if (FAILED_STATES.has(row.state)) {
          // One recovery per boot: failing again after it is not recoverable.
          if (!row.recoverable || recovered) {
            throw new Error(
              redact(`The cloud computer failed: ${row.errorReason ?? row.state}`, machineSecrets),
            );
          }
          report.plan(["boot", "verify"]);
          report.step("boot");
          await vendor(() => sandboxApi.recover(row.sandboxId));
          recovered = true;
          // Recovery may leave it started, stopped, or still restoring: look again.
          deadline = Date.now() + SETTLE_TIMEOUT_MS;
          continue;
        }
        if (Date.now() >= deadline) {
          throw new Error("The cloud computer did not finish its last transition in time.");
        }
        // A no-op once boot is active; after a lost create race it slots boot
        // after pull, since the winner's sandbox is still starting.
        report.plan(["boot", "verify"]);
        report.step("boot");
        await sleep(SETTLE_POLL_INTERVAL_MS);
      }
    }

    /**
     * Resolves with the handle that answered, which a desktop restart
     * replaces. The health wait reads as verify; a restart reads as start
     * from then on (the reporter never goes back to verify).
     */
    async function waitForHealthy(
      first: PreviewHandle,
      restartable: boolean,
      report: BootReporter,
    ): Promise<PreviewHandle> {
      const startedAt = Date.now();
      let deadline = startedAt + HEALTH_TIMEOUT_MS;
      let handle = first;
      let mayRestart = restartable;
      report.step("verify");
      for (;;) {
        if (await clientFor(handle).probeHealth()) {
          sandboxes.set(machineId, handle);
          return handle;
        }
        // A started sandbox whose desktop died gets exactly one fresh one:
        // stop and start re-run the entrypoint, and the start rotates the
        // preview token.
        if (mayRestart && Date.now() - startedAt >= DESKTOP_RESTART_GRACE_MS) {
          mayRestart = false;
          sandboxes.delete(machineId);
          report.step("start");
          await vendor(() => sandboxApi.stop(handle.sandboxId));
          await vendor(() => sandboxApi.start(handle.sandboxId));
          handle = await rememberPreview(handle.sandboxId);
          // A request racing the grace may have logged in the old server.
          egressed.forget(machineId);
          deadline = Date.now() + HEALTH_TIMEOUT_MS;
          continue;
        }
        if (Date.now() >= deadline) {
          throw new Error(
            `The computer's control server did not become healthy within ${HEALTH_TIMEOUT_MS / 1000}s.`,
          );
        }
        await sleep(HEALTH_POLL_INTERVAL_MS);
      }
    }

    async function bootOnce(options?: EnsureRunningOptions): Promise<void> {
      const report = createBootReporter(options);
      sandboxes.delete(machineId);
      // A start need not rotate the preview token: until this boot's login
      // lands, a racing request must send its own rather than trust the old server's.
      egressed.forget(machineId);
      const { sandboxId, restartable } = await settleStarted(report);
      const handle = await rememberPreview(sandboxId);
      // Best effort: in case preview traffic does not count as activity, a
      // boot still resets the auto-stop timer.
      await vendor(() => sandboxApi.touch(sandboxId)).catch(() => {});
      // Sent on every boot: a start or a desktop restart replaces the control
      // server, which holds the login in memory only.
      const healthy = await waitForHealthy(handle, restartable, report);
      await egressed.send(screen, healthy.previewToken, () => clientFor(healthy));
    }

    return {
      async status(): Promise<ComputerState> {
        let handle: PreviewHandle;
        try {
          const row = await findSandbox();
          if (!row || OFF_STATES.has(row.state)) {
            sandboxes.delete(machineId);
            return "off";
          }
          if (FAILED_STATES.has(row.state)) return "error";
          if (row.state !== "started") return "starting";
          // Fetching the preview link neither starts the sandbox nor counts
          // as activity; it is only needed on a cache miss.
          handle = await previewFor(row.sandboxId);
        } catch {
          return "error";
        }
        return (await clientFor(handle).probeHealth()) ? "running" : "starting";
      },

      /**
       * Reports the boot's steps to the first caller's onProgress; a joiner
       * shares its boot and its reporter (core dedups per machine per process).
       */
      async ensureRunning(options?: EnsureRunningOptions): Promise<void> {
        // A status poll, a run's first tool call, and another bot's screen
        // can boot the same machine concurrently; sharing one in-flight boot
        // keeps create from racing itself.
        const inFlight = boots.get(machineId);
        if (inFlight) return inFlight;
        const boot = bootOnce(options).finally(() => boots.delete(machineId));
        boots.set(machineId, boot);
        return boot;
      },

      async refreshEgress(): Promise<void> {
        if (!egress) return;
        // Whatever fails below, the machine's next request sends them first.
        egressed.forget(machineId);
        // A sandbox that is not started gets them at its next start; never started here.
        const row = await findSandbox();
        if (row?.state !== "started") return;
        const handle = await previewFor(row.sandboxId);
        await egressed.send(screen, handle.previewToken, () => clientFor(handle));
      },

      /**
       * Stops the sandbox, and with it every screen on the machine. Unlike
       * the E2B computer, this ends every process and
       * clears memory: the desktops and browser sessions are lost, while the
       * files in the shared home survive and the next ensureRunning boots a
       * fresh desktop. A stopped sandbox's disk is billed until it is
       * archived (after autoArchiveMinutes); an archived one is free but
       * slower to start. Deleting the sandbox (for example from the Daytona
       * dashboard) loses the home for good.
       */
      async stop(): Promise<void> {
        sandboxes.delete(machineId);
        const deadline = Date.now() + SETTLE_TIMEOUT_MS;
        for (;;) {
          const row = await findSandbox();
          if (!row || OFF_STATES.has(row.state) || FAILED_STATES.has(row.state)) return;
          if (row.state === "started") {
            await vendor(() => sandboxApi.stop(row.sandboxId));
            return;
          }
          if (Date.now() >= deadline) {
            throw new Error("The cloud computer did not finish its last transition in time.");
          }
          await sleep(SETTLE_POLL_INTERVAL_MS);
        }
      },

      async exec(command, execOptions): Promise<ExecResult> {
        const execTimeoutMs = execOptions?.timeoutMs ?? DEFAULT_EXEC_TIMEOUT_MS;
        return controlRequest(
          ShellResponseSchema,
          "/v1/shell",
          shellRequestBody(command, execTimeoutMs, execOptions),
          { timeoutMs: execTimeoutMs + EXEC_REQUEST_SLACK_MS, maxBytes: MAX_RESPONSE_BYTES },
        );
      },

      async observe(observeOptions): Promise<ComputerScreenshot> {
        return screenshotOf(
          await controlRequest(
            ObserveResponseSchema,
            "/v1/observe",
            observeRequestBody(observeOptions),
            { timeoutMs: REQUEST_TIMEOUT_MS, maxBytes: MAX_OBSERVE_RESPONSE_BYTES },
          ),
        );
      },

      async frame(options, signal) {
        return clientFor(await resolveSandbox()).frame(options, signal);
      },

      async readPage(pageOptions) {
        return clientFor(await resolveSandbox()).page(pageOptions);
      },

      async stream(signal): Promise<ComputerStream> {
        return clientFor(await resolveSandbox()).stream(signal);
      },

      async act(actions: ComputerAction[], actOptions?: ComputerActOptions): Promise<void> {
        await controlRequest(LooseResponseSchema, "/v1/act", actRequestBody(actions, actOptions), {
          timeoutMs: ACT_REQUEST_TIMEOUT_MS,
          maxBytes: MAX_RESPONSE_BYTES,
        });
      },

      async readFile(filePath: string): Promise<string> {
        const { content } = await controlRequest(
          ReadFileResponseSchema,
          "/v1/fs/read",
          { path: filePath },
          { timeoutMs: REQUEST_TIMEOUT_MS, maxBytes: MAX_FILE_RESPONSE_BYTES },
        );
        return content;
      },

      async writeFile(filePath: string, content: string): Promise<void> {
        await controlRequest(
          LooseResponseSchema,
          "/v1/fs/write",
          { path: filePath, content },
          { timeoutMs: REQUEST_TIMEOUT_MS, maxBytes: MAX_RESPONSE_BYTES },
        );
      },

      async listFiles(filePath: string): Promise<FileEntry[]> {
        const { entries } = await controlRequest(
          ListFilesResponseSchema,
          "/v1/fs/list",
          { path: filePath },
          { timeoutMs: REQUEST_TIMEOUT_MS, maxBytes: MAX_RESPONSE_BYTES },
        );
        return entries;
      },
    };
  }

  return { kind: "daytona", computer };
}
