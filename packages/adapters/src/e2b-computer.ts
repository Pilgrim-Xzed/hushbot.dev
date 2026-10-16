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
import type * as E2bSdk from "e2b";
import type * as z from "zod";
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
  SCREEN_ID_PATTERN,
  ShellResponseSchema,
  screenshotOf,
  shellRequestBody,
} from "./computer-control-client.js";

/**
 * E2B-backed cloud computer: one sandbox per machine, built from the hush
 * desktop template and controlled through E2B's proxy with the same control
 * protocol as the other computers. Every handle on a machine shares its
 * sandbox, boot, pause and control token; each drives its own screen. The
 * sandbox is re-derived from its metadata ({ hushMachineId }) and each
 * machine's control token from the control secret, so the provider survives
 * API restarts and persists nothing.
 *
 * E2B can read the sandbox's files, memory, and screens.
 *
 * This module must never log: the API key, the control secret, the derived
 * control tokens, the egress secret and passwords, and the sandbox traffic
 * tokens are credentials; sandbox ids appear in every control URL; and error
 * bodies may describe user activity.
 */
export interface E2bComputerProviderOptions {
  /** E2B API key; the SDK sends it only to the E2B API. */
  apiKey: string;
  /** Template name or id built by `pnpm computer:e2b-template`, e.g. "hush-computer". */
  template: string;
  /** Per-deployment secret; each machine's control token is derived from it. */
  controlSecret: string;
  /** Session length per boot; the sandbox pauses when it runs out. Default 30 minutes. */
  timeoutMs?: number;
  /** E2B domain override; the SDK default otherwise. */
  domain?: string;
  /** IANA zone of the region sandboxes egress from, set as the desktop's TZ. Default: UTC. */
  timezone?: string;
  /**
   * The static egress proxy every browser leaves through, never directly. Each
   * sandbox gets its own login after every boot; the secret never enters one.
   * Default: browsers use the sandbox's own network.
   */
  egress?: ComputerEgress;
  /**
   * The screens on a machine whose browsers leave through their owner's Mac
   * instead, asked with any screen on it and sent with the egress login.
   * Default: every browser uses the machine's login.
   */
  egressRoutes?: (screen: ScreenRef) => Promise<EgressRoute[]>;
  /** Test seam: the E2B control plane. The default wraps the "e2b" SDK, loaded lazily. */
  sandboxApi?: E2bSandboxApi;
  /** Test seam: fetch for control requests to sandboxes. Default: globalThis.fetch. */
  controlFetch?: typeof fetch;
}

/** One sandbox as the adapter needs it; the vendor SDK stays behind this seam. */
export interface E2bSandboxHandle {
  sandboxId: string;
  sandboxDomain: string;
  /** Required on every request to the sandbox's URLs when public traffic is off. */
  trafficAccessToken?: string;
  /** Starts `cmd` in the background as the template user and returns at once. */
  runBackground(cmd: string, envs: Record<string, string>): Promise<void>;
  /** Freezes memory and disk; a later connect resumes exactly where it was. */
  pause(): Promise<void>;
  /** Destroys the sandbox and its files for good. */
  kill(): Promise<void>;
  /** Moves the session's end to now + timeoutMs. */
  setTimeout(timeoutMs: number): Promise<void>;
}

export interface E2bSandboxApi {
  create(options: {
    template: string;
    metadata: Record<string, string>;
    timeoutMs: number;
  }): Promise<E2bSandboxHandle>;
  /** Connects to a sandbox, resuming it when paused. */
  connect(sandboxId: string, options: { timeoutMs: number }): Promise<E2bSandboxHandle>;
  /** Destroys a sandbox and its files for good, paused or running, without resuming it. */
  kill(sandboxId: string): Promise<void>;
  /** The sandbox whose metadata matches every given pair, if any. */
  findByMetadata(
    metadata: Record<string, string>,
  ): Promise<{ sandboxId: string; state: "running" | "paused" } | undefined>;
}

const DEFAULT_TIMEOUT_MS = 30 * 60_000;
/** Real work re-arms the session at most this often. */
const SESSION_EXTEND_EVERY_MS = 5 * 60_000;
const CONTROL_PORT = 7070;
const START_COMMAND = "/opt/hush/start.sh";
const TRAFFIC_TOKEN_HEADER = "e2b-traffic-access-token";
const HEALTH_TIMEOUT_MS = 90_000;
const HEALTH_POLL_INTERVAL_MS = 500;
// A desktop restart or sign-out quits every browser and retires every screen
// in the machine: well above the control server's worst case.
const MAINTENANCE_REQUEST_TIMEOUT_MS = 90_000;
// A sandbox found running may still be booting its desktop (another API
// process created it a moment ago); give it this long before starting the
// desktop again, so two desktops never race for the display and the port.
const DESKTOP_RESTART_GRACE_MS = 5_000;
const SANDBOX_ID_PATTERN = /^[A-Za-z0-9-]{1,128}$/;
const SANDBOX_DOMAIN_PATTERN = /^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;
const MACHINE_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Machine ids stay as strict as the bot ids they replaced; screen ids follow
 * the control server's rule, so a bad one fails here rather than mid-run.
 */
function checkScreenRef({ machineId, screenId }: ScreenRef): void {
  if (!MACHINE_ID_PATTERN.test(machineId)) {
    throw new Error("An E2B computer needs a machine id of letters, digits, '-' or '_'.");
  }
  if (screenId !== null && !SCREEN_ID_PATTERN.test(screenId)) {
    throw new Error(
      "An E2B computer needs a screen id of letters, digits, '-' or '_' that starts with a letter or digit.",
    );
  }
}

/** Maps SDK failures to messages an operator can act on; callers still redact. */
function sdkFailure(sdk: typeof E2bSdk, error: unknown, action: string, template?: string): Error {
  if (error instanceof sdk.AuthenticationError) {
    return new Error("E2B rejected the API key. Check E2B_API_KEY.");
  }
  if (error instanceof sdk.RateLimitError) {
    return new Error("E2B is rate limiting requests or the plan's sandbox limit is reached.");
  }
  if (template !== undefined && error instanceof sdk.SandboxError && error.statusCode === 404) {
    return new Error(
      `The cloud computer's template "${template}" is not installed. Run: pnpm computer:e2b-template`,
    );
  }
  const detail = error instanceof Error ? error.message : "unknown error";
  return new Error(`E2B ${action} failed: ${detail}`);
}

/**
 * The default control-plane seam over the "e2b" SDK. Sandboxes are created
 * with public traffic off (every request needs the traffic token) and pause,
 * never die, when their session runs out. Auto-resume stays off: only
 * ensureRunning brings a stopped computer back.
 */
function createSdkSandboxApi(options: E2bComputerProviderOptions): E2bSandboxApi {
  // An explicit empty logger keeps the SDK silent; it logs API errors to the
  // console in CI otherwise.
  const connection = {
    apiKey: options.apiKey,
    logger: {},
    ...(options.domain ? { domain: options.domain } : {}),
  };

  function handleFor(sandbox: E2bSdk.Sandbox): E2bSandboxHandle {
    return {
      sandboxId: sandbox.sandboxId,
      sandboxDomain: sandbox.sandboxDomain,
      trafficAccessToken: sandbox.trafficAccessToken,
      async runBackground(cmd, envs) {
        const sdk = await import("e2b");
        try {
          // timeoutMs 0: the SDK's default 60s command deadline would end the desktop.
          const command = await sandbox.commands.run(cmd, { background: true, envs, timeoutMs: 0 });
          // The process keeps running; dropping the stream keeps its output
          // (which may describe user activity) out of this process.
          await command.disconnect();
        } catch (error) {
          throw sdkFailure(sdk, error, "command");
        }
      },
      async pause() {
        const sdk = await import("e2b");
        try {
          await sandbox.pause();
        } catch (error) {
          throw sdkFailure(sdk, error, "pause");
        }
      },
      async kill() {
        const sdk = await import("e2b");
        try {
          await sandbox.kill();
        } catch (error) {
          throw sdkFailure(sdk, error, "kill");
        }
      },
      async setTimeout(timeoutMs) {
        const sdk = await import("e2b");
        try {
          await sandbox.setTimeout(timeoutMs);
        } catch (error) {
          throw sdkFailure(sdk, error, "timeout");
        }
      },
    };
  }

  return {
    async create({ template, metadata, timeoutMs }) {
      const sdk = await import("e2b");
      try {
        const sandbox = await sdk.Sandbox.create(template, {
          ...connection,
          metadata,
          timeoutMs,
          lifecycle: { onTimeout: "pause", autoResume: false },
          network: { allowPublicTraffic: false },
        });
        return handleFor(sandbox);
      } catch (error) {
        throw sdkFailure(sdk, error, "create", template);
      }
    },

    async connect(sandboxId, { timeoutMs }) {
      const sdk = await import("e2b");
      try {
        return handleFor(await sdk.Sandbox.connect(sandboxId, { ...connection, timeoutMs }));
      } catch (error) {
        throw sdkFailure(sdk, error, "connect");
      }
    },

    async kill(sandboxId) {
      const sdk = await import("e2b");
      try {
        // The static call: a paused sandbox dies as it is, never resumed first.
        await sdk.Sandbox.kill(sandboxId, connection);
      } catch (error) {
        throw sdkFailure(sdk, error, "kill");
      }
    },

    async findByMetadata(metadata) {
      const sdk = await import("e2b");
      try {
        // Oldest first: should a cross-process race ever create a second
        // sandbox for one machine, every caller keeps resolving the original.
        const rows = await sdk.Sandbox.list({
          ...connection,
          query: { metadata, state: ["running", "paused"] },
          order: "asc",
        }).nextItems();
        const row = rows.find((candidate) =>
          Object.entries(metadata).every(([key, value]) => candidate.metadata[key] === value),
        );
        if (!row) return undefined;
        return { sandboxId: row.sandboxId, state: row.state === "running" ? "running" : "paused" };
      } catch (error) {
        throw sdkFailure(sdk, error, "list");
      }
    },
  };
}

export function createE2bComputerProvider(options: E2bComputerProviderOptions): ComputerProvider {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const egress = options.egress;
  // Read once by the control server, which hands it to every screen it starts.
  // HUSH_EGRESS keeps its browsers offline until the egress login arrives.
  const desktopEnv: Record<string, string> = {
    ...(options.timezone ? { TZ: options.timezone } : {}),
    ...(egress ? { HUSH_EGRESS: "1" } : {}),
  };
  const sandboxApi = options.sandboxApi ?? createSdkSandboxApi(options);
  const controlFetch = options.controlFetch ?? fetch;
  // Keyed by machine id: every screen handle on a machine shares its sandbox and boot.
  const sandboxes = new Map<string, E2bSandboxHandle>();
  const boots = new Map<string, Promise<void>>();
  // When each machine's session was last armed: a create, a connect, or an extension.
  const extended = new Map<string, number>();
  // What each machine's control server, named by its sandbox id, got (or is
  // getting) of this process's egress login and routes. A boot always sends
  // them; after an API restart, the first request to a running sandbox does.
  const egressed = createEgressSender(egress, options.egressRoutes);
  // Every sandbox id and traffic token seen, so failures are redacted even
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
    checkScreenRef(screen);
    const { machineId, screenId } = screen;
    const metadata = { hushMachineId: machineId };
    const token = controlTokenFor(options.controlSecret, machineId);
    // Credentials like the token: the egress secret and this machine's password.
    const egressSecrets = egress
      ? [egress.secret, egressPasswordFor(egress.secret, machineId)]
      : [];

    /** Runs a control-plane call, redacting every credential from its failure. */
    async function vendor<T>(call: () => Promise<T>): Promise<T> {
      try {
        return await call();
      } catch (error) {
        const message = error instanceof Error ? error.message : "E2B request failed.";
        throw new Error(redact(message, [token, ...egressSecrets]));
      }
    }

    async function findSandbox(): Promise<
      { sandboxId: string; state: "running" | "paused" } | undefined
    > {
      const row = await vendor(() => sandboxApi.findByMetadata(metadata));
      if (row) learned.add(row.sandboxId);
      return row;
    }

    function remember(handle: E2bSandboxHandle): E2bSandboxHandle {
      learned.add(handle.sandboxId);
      if (handle.trafficAccessToken) learned.add(handle.trafficAccessToken);
      if (
        !SANDBOX_ID_PATTERN.test(handle.sandboxId) ||
        !SANDBOX_DOMAIN_PATTERN.test(handle.sandboxDomain)
      ) {
        throw new Error("The cloud computer's control endpoint is invalid.");
      }
      // A create and every connect arm a full session.
      extended.set(machineId, Date.now());
      sandboxes.set(machineId, handle);
      return handle;
    }

    /** The handle of the machine's running sandbox, reusing the cached one when it matches. */
    async function connectRunning(sandboxId: string): Promise<E2bSandboxHandle> {
      const cached = sandboxes.get(machineId);
      if (cached?.sandboxId === sandboxId) return cached;
      return remember(await vendor(() => sandboxApi.connect(sandboxId, { timeoutMs })));
    }

    /** Resolves the control endpoint; a paused or missing sandbox is off, never resumed here. */
    async function resolveSandbox(): Promise<E2bSandboxHandle> {
      const handle = sandboxes.get(machineId) ?? (await findRunning());
      // Nothing reaches a browser before its egress is set.
      await egressed.ready(screen, handle.sandboxId, () => clientFor(handle));
      return handle;
    }

    async function findRunning(): Promise<E2bSandboxHandle> {
      const row = await findSandbox();
      if (row?.state !== "running") {
        throw new Error("The computer is off. Boot it before sending commands.");
      }
      return connectRunning(row.sandboxId);
    }

    function clientFor(handle: E2bSandboxHandle): ComputerControlClient {
      const trafficToken = handle.trafficAccessToken;
      const trafficFetch = ((input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        const headers = new Headers(init?.headers);
        if (trafficToken) headers.set(TRAFFIC_TOKEN_HEADER, trafficToken);
        // Never follow a redirect: the traffic token must not leave the sandbox origin.
        return controlFetch(input, { ...init, headers, redirect: "error" });
      }) as typeof fetch;
      return createComputerControlClient({
        baseUrl: `https://${CONTROL_PORT}-${handle.sandboxId}.${handle.sandboxDomain}`,
        token,
        fetchImpl: trafficFetch,
        screenId,
        alsoRedact: [
          options.apiKey,
          options.controlSecret,
          ...egressSecrets,
          handle.sandboxId,
          ...(trafficToken ? [trafficToken] : []),
        ],
        // A dead connection may mean the sandbox paused or was replaced:
        // re-derive it from the E2B API on the next request.
        onConnectionFailure: () => {
          if (sandboxes.get(machineId) === handle) sandboxes.delete(machineId);
        },
      });
    }

    /**
     * Real work keeps the session alive: at most once per
     * SESSION_EXTEND_EVERY_MS the sandbox's end moves to now + timeoutMs.
     * Called after resolveSandbox() only, so a reconnect's remember counts
     * first; frames, streams and status never call it. Best effort: a failed
     * extension is forgotten so the next call retries; a session that lapses
     * anyway pauses on E2B's clock and the next call resumes it as before. A
     * stop racing an extension may set a timeout on a sandbox being paused;
     * harmless.
     */
    function extendSession(handle: E2bSandboxHandle): void {
      const at = Date.now();
      const last = extended.get(machineId);
      if (last !== undefined && at - last < SESSION_EXTEND_EVERY_MS) return;
      extended.set(machineId, at);
      void vendor(() => handle.setTimeout(timeoutMs)).catch(() => {
        if (extended.get(machineId) === at) extended.delete(machineId);
      });
    }

    async function controlRequest<T extends z.ZodType>(
      schema: T,
      pathname: string,
      body: unknown,
      limits: { timeoutMs: number; maxBytes: number },
    ): Promise<z.infer<T>> {
      const handle = await resolveSandbox();
      extendSession(handle);
      return clientFor(handle).request(schema, pathname, body, limits);
    }

    async function startDesktop(handle: E2bSandboxHandle): Promise<void> {
      // The template has no start command, so no token is baked into a
      // snapshot; each sandbox boots its desktop with its own machine's token.
      await vendor(() =>
        handle.runBackground(START_COMMAND, { ...desktopEnv, HUSH_CONTROL_TOKEN: token }),
      );
    }

    async function waitForHealthy(
      handle: E2bSandboxHandle,
      restartable: boolean,
      report: BootReporter,
    ): Promise<void> {
      report.step("verify");
      const startedAt = Date.now();
      const deadline = startedAt + HEALTH_TIMEOUT_MS;
      let mayRestart = restartable;
      for (;;) {
        if (await clientFor(handle).probeHealth()) return;
        // A found sandbox whose desktop died (or that cold-booted on resume)
        // gets exactly one fresh desktop. Its health wait reads as starting:
        // the reporter never goes back to verify.
        if (mayRestart && Date.now() - startedAt >= DESKTOP_RESTART_GRACE_MS) {
          mayRestart = false;
          report.step("start");
          await startDesktop(handle);
          // A request racing the grace may have logged in the old server.
          egressed.forget(machineId);
        }
        if (Date.now() >= deadline) {
          throw new Error(
            `The computer's control server did not become healthy within ${HEALTH_TIMEOUT_MS / 1000}s.`,
          );
        }
        await sleep(HEALTH_POLL_INTERVAL_MS);
      }
    }

    async function bootOnce(bootOptions?: EnsureRunningOptions): Promise<void> {
      const report = createBootReporter(bootOptions);
      sandboxes.delete(machineId);
      // A desktop restart keeps the sandbox id: until this boot's login lands,
      // a racing request must send its own rather than trust the old server's.
      egressed.forget(machineId);
      const handle = await bootSandbox(report);
      // Sent on every boot: a new or restarted desktop's control server holds
      // the login in memory only.
      await egressed.send(screen, handle.sandboxId, () => clientFor(handle));
    }

    async function bootSandbox(report: BootReporter): Promise<E2bSandboxHandle> {
      const row = await findSandbox();
      if (row) {
        // Resumes a paused sandbox (~1s) with its desktop still running, and
        // extends a running one's session.
        report.plan(["boot", "verify"]);
        report.step("boot");
        const handle = remember(
          await vendor(() => sandboxApi.connect(row.sandboxId, { timeoutMs })),
        );
        await waitForHealthy(handle, true, report);
        return handle;
      }
      report.plan(["reserve", "start", "verify"]);
      report.step("reserve");
      const handle = remember(
        await vendor(() => sandboxApi.create({ template: options.template, metadata, timeoutMs })),
      );
      report.step("start");
      await startDesktop(handle);
      await waitForHealthy(handle, false, report);
      return handle;
    }

    return {
      async status(): Promise<ComputerState> {
        // A reachable cached desktop is stronger evidence than a control-plane
        // listing. Keep handoff/status checks off E2B's slower API while live.
        const cached = sandboxes.get(machineId);
        if (cached) {
          const healthy = await clientFor(cached).probeHealth();
          // stop() or a failed request can invalidate the handle mid-probe.
          if (healthy && sandboxes.get(machineId) === cached) return "running";
          // Reconnect a still-running sandbox after an expired traffic token,
          // instead of probing that same stale handle a second time.
          if (sandboxes.get(machineId) === cached) sandboxes.delete(machineId);
        }
        let handle: E2bSandboxHandle;
        try {
          const row = await findSandbox();
          if (!row || row.state === "paused") {
            sandboxes.delete(machineId);
            return "off";
          }
          // Connecting is only needed on a cache miss, for the traffic token;
          // connect only ever extends a running sandbox's TTL (an omitted
          // timeout would still extend it, to 300 s).
          handle = await connectRunning(row.sandboxId);
        } catch {
          return "error";
        }
        return (await clientFor(handle).probeHealth()) ? "running" : "starting";
      },

      /**
       * Reports the boot's steps to the first caller's onProgress; a joiner
       * shares its boot and its reporter (core dedups per machine per process).
       */
      async ensureRunning(bootOptions?: EnsureRunningOptions): Promise<void> {
        // A status poll, a run's first tool call, and another bot's screen
        // can boot the same machine concurrently; sharing one in-flight boot
        // keeps create from racing itself into duplicate sandboxes.
        const inFlight = boots.get(machineId);
        if (inFlight) return inFlight;
        const boot = bootOnce(bootOptions).finally(() => boots.delete(machineId));
        boots.set(machineId, boot);
        return boot;
      },

      async refreshEgress(): Promise<void> {
        if (!egress) return;
        // Whatever fails below, the machine's next request sends them first.
        egressed.forget(machineId);
        // A paused or missing sandbox gets them at its next boot; never resumed here.
        const row = await findSandbox();
        if (row?.state !== "running") return;
        const handle = await connectRunning(row.sandboxId);
        await egressed.send(screen, handle.sandboxId, () => clientFor(handle));
      },

      /**
       * Pauses the sandbox, and with it every screen on the machine. Unlike
       * a Daytona stop (processes end, the home survives), a paused
       * cloud computer keeps its memory and disk frozen, unbilled for
       * compute, and the next ensureRunning resumes it in about a second with
       * every window and process as it was.
       */
      async stop(): Promise<void> {
        extended.delete(machineId);
        const cached = sandboxes.get(machineId);
        sandboxes.delete(machineId);
        const row = await findSandbox();
        if (!row || row.state === "paused") return;
        const handle =
          cached?.sandboxId === row.sandboxId
            ? cached
            : await vendor(() => sandboxApi.connect(row.sandboxId, { timeoutMs }));
        if (handle.trafficAccessToken) learned.add(handle.trafficAccessToken);
        await vendor(() => handle.pause());
      },

      async restartDesktop(): Promise<void> {
        await controlRequest(
          LooseResponseSchema,
          "/v1/restart",
          {},
          {
            timeoutMs: MAINTENANCE_REQUEST_TIMEOUT_MS,
            maxBytes: MAX_RESPONSE_BYTES,
          },
        );
      },

      async signOut(): Promise<void> {
        await controlRequest(
          LooseResponseSchema,
          "/v1/signout",
          {},
          {
            timeoutMs: MAINTENANCE_REQUEST_TIMEOUT_MS,
            maxBytes: MAX_RESPONSE_BYTES,
          },
        );
      },

      /**
       * Kills the sandbox, paused or running, without resuming it; the next
       * ensureRunning creates a fresh one. The cached handle and the egress
       * login go first, so a racing request re-derives the sandbox instead of
       * reaching the dead one.
       */
      async destroy(): Promise<void> {
        sandboxes.delete(machineId);
        egressed.forget(machineId);
        const row = await findSandbox();
        if (!row) return;
        await vendor(() => sandboxApi.kill(row.sandboxId));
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

  return { kind: "e2b", computer };
}
