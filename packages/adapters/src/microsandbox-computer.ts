import type { ChildProcess } from "node:child_process";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { connect, createServer } from "node:net";
import { availableParallelism, homedir } from "node:os";
import path from "node:path";
import { pipeline, Readable } from "node:stream";
import type { ComputerState } from "@hush/contracts";
import type {
  Computer,
  ComputerAction,
  ComputerProvider,
  ComputerScreenshot,
  ComputerStream,
  EnsureRunningOptions,
  ExecResult,
  FileEntry,
  ScreenRef,
} from "@hush/core";
import * as z from "zod";
import type { ComputerControlClient } from "./computer-control-client.js";
import {
  ACT_REQUEST_TIMEOUT_MS,
  createComputerControlClient,
  DEFAULT_EXEC_TIMEOUT_MS,
  EXEC_REQUEST_SLACK_MS,
  ListFilesResponseSchema,
  LooseResponseSchema,
  MAX_FILE_RESPONSE_BYTES,
  MAX_OBSERVE_RESPONSE_BYTES,
  MAX_RESPONSE_BYTES,
  ObserveResponseSchema,
  REQUEST_TIMEOUT_MS,
  ReadFileResponseSchema,
  ShellResponseSchema,
} from "./computer-control-client.js";
import { assertLocalScreen, computerContainerName } from "./docker-computer.js";

/**
 * microsandbox-backed computer: one hardware-isolated microVM per machine,
 * driven through the user's own `msb` CLI (no daemon, no SDK) and controlled
 * over a loopback HTTP port by the image's control server, exactly like the
 * Docker computer. Every screen on a machine shares its VM, home and boot;
 * each screen handle names its own screen to the control server. The control
 * token and host port are re-derivable from `msb inspect` at any time, so the
 * provider survives API restarts.
 *
 * msb binds published ports silently: a taken host port still boots the VM.
 * Before the bearer token goes to a (sandbox, port) pair, the listener must
 * be shown to belong to that sandbox's VM process.
 *
 * This module must never log: the token lives in sandbox env, msb output can
 * describe the sandbox's config, and control errors may describe user activity.
 */
export interface MicrosandboxComputerProviderOptions {
  /** Image the computer runs, e.g. "hush/computer:local"; also its msb cache reference. */
  image: string;
  /**
   * Host directory that holds each machine's home under `homes/<machineId>`.
   * Homes of the earlier one-VM-per-bot layout (`homes/<botId>`) are left
   * exactly as they are.
   */
  dataDir: string;
  /** msb binary; else ~/.microsandbox/bin/msb when installed, else `msb` on PATH. */
  msbPath?: string;
  /** docker binary used only to copy a missing image into msb's cache. Default: `docker`. */
  dockerPath?: string;
  /**
   * vCPUs per machine. Default 4, or the host's count when lower: a machine
   * is shared by several bots, each driving a browser on its own screen.
   */
  cpus?: number;
  /** Memory ceiling per machine, allocated lazily. Default 8192, room for several screens. */
  memoryMiB?: number;
  /** Writable root size per machine; the home is a host directory outside it. Default 8. */
  upperSizeGiB?: number;
  /** Test seam: runs msb. The default spawns the binary with no shell. */
  runMsb?: RunMsb;
  /** Test seam: starts docker with its stdout streamed. */
  runDocker?: RunDocker;
  /** Test seam: proves who owns a sandbox's published port. */
  checkPortOwner?: CheckPortOwner;
  /** Test seam: a free 127.0.0.1 port. */
  allocatePort?: () => Promise<number>;
}

export interface ProcessResult {
  /** Null when the process could not start, hit its timeout, or died by signal. */
  exitCode: number | null;
  stdout: string;
  stderr: string;
}

export interface MsbRunOptions {
  timeoutMs: number;
  /** Variables added to msb's environment for this call only. */
  env?: Readonly<Record<string, string>>;
  /** Streamed to msb's stdin (msb load); stdin is closed otherwise. */
  stdin?: Readable;
}

export type RunMsb = (args: readonly string[], options: MsbRunOptions) => Promise<ProcessResult>;

export interface StreamingProcess {
  stdout: Readable;
  /** Settles when the process exits; its stdout field is empty. */
  result: Promise<ProcessResult>;
  kill(): void;
}

export type RunDocker = (
  args: readonly string[],
  options: { timeoutMs: number },
) => StreamingProcess;

/**
 * Who holds the TCP listener on 127.0.0.1:`port`: the pid of sandbox
 * `name`'s VM process when that process does; "elsewhere" when the check ran
 * and it does not (nothing listens, or another process does); undefined when
 * the check cannot run. Never throws.
 */
export type CheckPortOwner = (name: string, port: number) => Promise<PortOwner>;
export type PortOwner = number | "elsewhere" | undefined;

const CONTROL_PORT = 7070;
const TOKEN_ENV = "HUSH_CONTROL_TOKEN";
const TINI = "/usr/bin/tini";
/**
 * The persisted PID 1 handoff, run on every boot (msb never runs the image
 * ENTRYPOINT, and `msb start` never re-runs a startup command): tini reaps
 * zombies, setpriv drops to the image user with no capabilities and no new
 * privileges (Docker's CapDrop ALL + no-new-privileges), then the desktop
 * starts. msb prepends argv0 itself. Never `--init auto`: it boots systemd.
 */
const INIT_ARGS = [
  "--",
  "/usr/bin/setpriv",
  "--reuid=1000",
  "--regid=1000",
  "--clear-groups",
  "--no-new-privs",
  "--bounding-set=-all",
  "--inh-caps=-all",
  "/opt/hush/start.sh",
];
// A machine is shared by all of an owner's container bots, a screen and a
// browser each: the same 4 CPUs and 8 GiB as a cloud machine. Ceilings, not
// reservations; an idle VM uses far less.
const DEFAULT_CPUS = 4;
const DEFAULT_MEMORY_MIB = 8192;
const HEALTH_TIMEOUT_MS = 60_000;
const HEALTH_POLL_INTERVAL_MS = 500;
/** How long a fresh VM gets to bind its published port before it counts as taken. */
const OWNERSHIP_GRACE_MS = 2_000;
const OWNERSHIP_POLL_INTERVAL_MS = 250;
/**
 * How long a verified owner is trusted before the next request re-proves it.
 * A live pid alone proves nothing: a VM's listener can die while it runs,
 * and pids are reused.
 */
const VERIFIED_TTL_MS = 2_000;
/** How long `msb stop` may leave the old VM holding the port before a start. */
const RELEASE_TIMEOUT_MS = 5_000;
/** How long a draining sandbox gets to finish stopping before a boot gives up. */
const DRAIN_TIMEOUT_MS = 10_000;
const PORT_PROBE_TIMEOUT_MS = 1_000;
const INSPECT_TIMEOUT_MS = 15_000;
const BOOT_TIMEOUT_MS = 120_000;
const REMOVE_TIMEOUT_MS = 60_000;
const STOP_TIMEOUT_MS = 10_000;
const FORCE_STOP_TIMEOUT_MS = 30_000;
const IMAGE_LOAD_TIMEOUT_MS = 10 * 60_000;
const PORT_CHECK_TIMEOUT_MS = 5_000;
const MAX_STDOUT_BYTES = 1024 * 1024;
const MAX_STDERR_BYTES = 64 * 1024;
const MAX_DETAIL_CHARS = 300;
/** 0.6.x picks the cloud backend from MSB_API_KEY alone; hush is local only. */
const SCRUBBED_ENV = ["MSB_API_KEY", "MSB_API_URL", "MSB_PROFILE", TOKEN_ENV];

// msb exits 1 for every error; stderr says which.
const NOT_FOUND = /sandbox not found/i;
const IMAGE_NOT_FOUND = /image not found/i;
const LOST_RACE = /already (?:running|exists)/i;

/** States in which the VM process is up. */
const ACTIVE = new Set(["running", "starting"]);
const STOPPED = new Set(["stopped", "crashed"]);

const SandboxInspectSchema = z.object({
  status: z.string(),
  config: z
    .object({
      env: z.array(z.object({ key: z.string(), value: z.string() })).nullish(),
      labels: z.record(z.string(), z.string()).nullish(),
      network: z
        .object({
          ports: z
            .array(
              z.object({
                host_bind: z.string(),
                host_port: z.number().int(),
                guest_port: z.number().int(),
                protocol: z.string().nullish(),
              }),
            )
            .nullish(),
        })
        .nullish(),
      manifest_digest: z.string().nullish(),
    })
    .nullish(),
});

const ImageInspectSchema = z.object({
  digest: z.string().min(1),
  config: z
    .object({
      entrypoint: z.array(z.string()).nullish(),
      cmd: z.array(z.string()).nullish(),
    })
    .nullish(),
});

interface SandboxInfo {
  /** Lowercased msb status: running, stopped, crashed, starting, ... */
  status: string;
  manifestDigest?: string;
  token?: string;
  port?: number;
}

interface ControlEndpoint {
  port: number;
  token: string;
  /** The VM process verified to own the port. */
  pid: number;
  /** When `pid` was last shown to hold the port. */
  verifiedAt: number;
}

/** A verified endpoint, or why there is none: another owner, or a check that couldn't run. */
type PortClaim = ControlEndpoint | "elsewhere" | undefined;

function isEndpoint(value: PortClaim): value is ControlEndpoint {
  return typeof value === "object";
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** Live, and still ours to signal; a pid reused by another user's process is not. */
function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function collect(stream: Readable | null, maxBytes: number): () => string {
  const chunks: Buffer[] = [];
  let total = 0;
  stream?.on("data", (chunk: Buffer) => {
    if (total >= maxBytes) return;
    const part = chunk.subarray(0, maxBytes - total);
    chunks.push(part);
    total += part.byteLength;
  });
  return () => Buffer.concat(chunks).toString("utf8");
}

/** Spawns with no shell, a hard timeout, and bounded output. */
function startProcess(
  file: string,
  args: readonly string[],
  options: { timeoutMs: number; env?: NodeJS.ProcessEnv; stdin?: Readable; streamStdout?: boolean },
): StreamingProcess {
  let child: ChildProcess;
  try {
    child = spawn(file, args, {
      env: options.env ?? process.env,
      stdio: [options.stdin ? "pipe" : "ignore", "pipe", "pipe"],
    });
  } catch {
    const result = { exitCode: null, stdout: "", stderr: "could not run" };
    return { stdout: Readable.from([]), result: Promise.resolve(result), kill: () => {} };
  }
  const stdout = options.streamStdout ? () => "" : collect(child.stdout, MAX_STDOUT_BYTES);
  const stderr = collect(child.stderr, MAX_STDERR_BYTES);
  if (options.stdin && child.stdin) {
    // Either side ending early ends the other: a failed reader stops the writer.
    pipeline(options.stdin, child.stdin, () => {});
  }
  const timer = setTimeout(() => child.kill("SIGKILL"), options.timeoutMs);
  const result = new Promise<ProcessResult>((resolve) => {
    child.once("error", (error: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      resolve({ exitCode: null, stdout: "", stderr: `could not run (${error.code ?? "error"})` });
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      resolve({ exitCode: code, stdout: stdout(), stderr: stderr() });
    });
  });
  return {
    stdout: child.stdout ?? Readable.from([]),
    result,
    kill: () => child.kill("SIGKILL"),
  };
}

/** msb's environment: the local backend only, never a stray control token. */
function msbEnv(extra: Readonly<Record<string, string>> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of SCRUBBED_ENV) delete env[key];
  return { ...env, ...extra, MSB_BACKEND: "local" };
}

/** A port the OS just handed out on 127.0.0.1; msb records only concrete ports. */
async function allocateLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => (port ? resolve(port) : reject(new Error("No free loopback port."))));
    });
  });
}

/**
 * Finds the sandbox's VM process (`msb sandbox --name X` in 0.6, `msb machine
 * --name X` in 0.7) and asks lsof whether it holds the loopback listener.
 * Only this user's processes count: anyone can fake an argv, but a process
 * of this user could read msb's database, token included, anyway.
 */
async function checkPortOwnerWithLsof(name: string, port: number): Promise<PortOwner> {
  const uid = process.getuid?.();
  if (uid === undefined) return undefined;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const found = await startProcess(
    "pgrep",
    ["-U", String(uid), "-f", `msb (sandbox|machine) --name ${escaped}( |$)`],
    { timeoutMs: PORT_CHECK_TIMEOUT_MS },
  ).result;
  // pgrep and lsof exit 1 when nothing matches.
  if (found.exitCode === 1) return "elsewhere";
  if (found.exitCode !== 0) return undefined;
  let checked = true;
  for (const pid of found.stdout.split(/\s+/).filter((entry) => /^\d+$/.test(entry))) {
    const listening = await startProcess(
      "lsof",
      ["-nP", "-a", "-p", pid, `-iTCP@127.0.0.1:${port}`, "-sTCP:LISTEN", "-t"],
      { timeoutMs: PORT_CHECK_TIMEOUT_MS },
    ).result;
    if (listening.exitCode === 0 && listening.stdout.split(/\s+/).includes(pid)) return Number(pid);
    if (listening.exitCode !== 0 && listening.exitCode !== 1) checked = false;
  }
  return checked ? "elsewhere" : undefined;
}

/**
 * Whether anything accepts connections on 127.0.0.1:`port`. It connects and
 * hangs up, sending nothing, and never binds: a bind could take the port
 * from a VM that is about to claim it. Unlike lsof, it also sees other
 * users' listeners.
 */
async function isListening(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host: "127.0.0.1", port });
    const settle = (listening: boolean) => {
      socket.destroy();
      resolve(listening);
    };
    socket.setTimeout(PORT_PROBE_TIMEOUT_MS, () => settle(false));
    socket.once("connect", () => settle(true));
    socket.once("error", () => settle(false));
  });
}

export function createMicrosandboxComputerProvider(
  options: MicrosandboxComputerProviderOptions,
): ComputerProvider {
  const cpus = options.cpus ?? Math.min(DEFAULT_CPUS, availableParallelism());
  const memoryMiB = options.memoryMiB ?? DEFAULT_MEMORY_MIB;
  const upperSizeGiB = options.upperSizeGiB ?? 8;
  const allocatePort = options.allocatePort ?? allocateLoopbackPort;
  const portOwner = options.checkPortOwner ?? checkPortOwnerWithLsof;
  const endpoints = new Map<string, ControlEndpoint>();
  const boots = new Map<string, Promise<void>>();
  // Every token generated or read back, so failures are redacted even after
  // the endpoint that held one was dropped.
  const tokens = new Set<string>();
  let imageLoad: Promise<void> | undefined;
  let msbBinary: string | undefined;

  const runMsb: RunMsb =
    options.runMsb ??
    ((args, run) => {
      if (!msbBinary) {
        const installed = path.join(homedir(), ".microsandbox", "bin", "msb");
        msbBinary = options.msbPath ?? (existsSync(installed) ? installed : "msb");
      }
      return startProcess(msbBinary, args, {
        timeoutMs: run.timeoutMs,
        env: msbEnv(run.env),
        ...(run.stdin ? { stdin: run.stdin } : {}),
      }).result;
    });
  const runDocker: RunDocker =
    options.runDocker ??
    ((args, run) =>
      startProcess(options.dockerPath ?? "docker", args, { ...run, streamStdout: true }));

  /** The listener's owner; undefined when the check fails. */
  async function verifiedOwner(name: string, port: number): Promise<PortOwner> {
    try {
      return await portOwner(name, port);
    } catch {
      return undefined;
    }
  }

  /** A short sentence plus msb's own words, redacted and bounded. */
  function failure(summary: string, result: ProcessResult): Error {
    let detail = result.stderr;
    for (const token of tokens) detail = detail.split(token).join("[redacted]");
    detail =
      detail.replace(/\s+/g, " ").trim() ||
      (result.exitCode === null ? "msb did not finish" : `exit ${result.exitCode}`);
    return new Error(`${summary} (${detail.slice(0, MAX_DETAIL_CHARS)})`);
  }

  function imageMissing(): Error {
    return new Error(
      `The local computer image isn't loaded. Run: docker save ${options.image} | msb load`,
    );
  }

  async function inspectImage(): Promise<{ digest: string; launchesTini: boolean } | undefined> {
    const result = await runMsb(["image", "inspect", options.image, "--format", "json"], {
      timeoutMs: INSPECT_TIMEOUT_MS,
    });
    // Only a missing image is worth a load; anything else is msb failing.
    if (result.exitCode !== 0) {
      if (IMAGE_NOT_FOUND.test(result.stderr)) return undefined;
      throw failure("microsandbox is unreachable", result);
    }
    const parsed = ImageInspectSchema.safeParse(parseJson(result.stdout));
    if (!parsed.success) throw new Error("microsandbox returned an unexpected response.");
    const config = parsed.data.config;
    // The image config is the only offline evidence msb offers without a boot;
    // the hush image declares tini as its ENTRYPOINT (infra/computer/Dockerfile).
    const launch = [...(config?.entrypoint ?? []), ...(config?.cmd ?? [])];
    return { digest: parsed.data.digest, launchesTini: launch.includes(TINI) };
  }

  /** msb cannot read Docker's image store: stream `docker save` into `msb load`. */
  async function loadImage(): Promise<void> {
    const save = runDocker(["save", options.image], { timeoutMs: IMAGE_LOAD_TIMEOUT_MS });
    const loaded = await runMsb(["load", "-q", "-t", options.image], {
      timeoutMs: IMAGE_LOAD_TIMEOUT_MS,
      stdin: save.stdout,
    });
    if (loaded.exitCode !== 0) save.kill();
    const saved = await save.result;
    if (saved.exitCode !== 0) throw imageMissing();
    if (loaded.exitCode !== 0) {
      throw failure("Loading the computer image into microsandbox failed", loaded);
    }
  }

  /** The cached image's digest, loading the image first when msb lacks it. */
  async function currentImageDigest(): Promise<string> {
    let image = await inspectImage();
    if (!image) {
      imageLoad ??= loadImage().finally(() => {
        imageLoad = undefined;
      });
      await imageLoad;
      image = await inspectImage();
      if (!image) throw imageMissing();
    }
    if (!image.launchesTini) {
      throw new Error(
        `The computer image ${options.image} has no ${TINI}. Rebuild and reload it: ` +
          `docker build -t ${options.image} infra/computer && docker save ${options.image} | msb load`,
      );
    }
    return image.digest;
  }

  // Endpoints and boots are keyed by machine: every screen handle on one
  // machine shares its VM, so they share its verified endpoint and its boot.
  function computer(screen: ScreenRef): Computer {
    assertLocalScreen(screen);
    const { machineId, screenId } = screen;
    const name = computerContainerName(machineId);

    /** The sandbox as msb records it; undefined when there is none. */
    async function inspectSandbox(): Promise<SandboxInfo | undefined> {
      const result = await runMsb(["inspect", name, "--format", "json"], {
        timeoutMs: INSPECT_TIMEOUT_MS,
      });
      if (result.exitCode !== 0) {
        if (NOT_FOUND.test(result.stderr)) return undefined;
        throw failure("microsandbox is unreachable", result);
      }
      const parsed = SandboxInspectSchema.safeParse(parseJson(result.stdout));
      if (!parsed.success) throw new Error("microsandbox returned an unexpected response.");
      const config = parsed.data.config;
      // Never touch a sandbox hush did not create, whatever its name.
      if (config?.labels?.["hush.managed"] !== "true") {
        throw new Error(
          `A sandbox named ${name} exists that hush didn't create. Remove or rename it.`,
        );
      }
      const token = config.env?.find((entry) => entry.key === TOKEN_ENV)?.value || undefined;
      if (token) tokens.add(token);
      // Only a loopback TCP publish of the control port is usable; port 0
      // means msb never learned the real one.
      const port = config.network?.ports?.find(
        (entry) =>
          entry.guest_port === CONTROL_PORT &&
          entry.host_bind === "127.0.0.1" &&
          (entry.protocol ?? "tcp").toLowerCase() === "tcp" &&
          entry.host_port > 0 &&
          entry.host_port <= 65_535,
      )?.host_port;
      return {
        status: parsed.data.status.toLowerCase(),
        ...(config.manifest_digest ? { manifestDigest: config.manifest_digest } : {}),
        ...(token ? { token } : {}),
        ...(port ? { port } : {}),
      };
    }

    /**
     * Caches an endpoint only once the port is proven to be the sandbox's
     * own; otherwise says who the check found holding it.
     */
    async function verify(info: SandboxInfo): Promise<PortClaim> {
      if (!info.token || !info.port) return undefined;
      const pid = await verifiedOwner(name, info.port);
      if (typeof pid !== "number") return pid;
      const endpoint = { port: info.port, token: info.token, pid, verifiedAt: Date.now() };
      endpoints.set(machineId, endpoint);
      return endpoint;
    }

    /**
     * The cached endpoint while its VM provably still holds the port: proven
     * within `maxAgeMs`, or proven again now. Dropped otherwise.
     */
    async function cachedEndpoint(maxAgeMs: number): Promise<ControlEndpoint | undefined> {
      const cached = endpoints.get(machineId);
      if (!cached) return undefined;
      // Once the VM process exits, anyone may have the port.
      if (isAlive(cached.pid)) {
        if (Date.now() - cached.verifiedAt < maxAgeMs) return cached;
        if ((await verifiedOwner(name, cached.port)) === cached.pid) {
          cached.verifiedAt = Date.now();
          return cached;
        }
      }
      if (endpoints.get(machineId) === cached) endpoints.delete(machineId);
      return undefined;
    }

    /** A verified endpoint for a request; never boots and never trusts an unverified port. */
    async function resolveEndpoint(maxAgeMs = VERIFIED_TTL_MS): Promise<ControlEndpoint> {
      const cached = await cachedEndpoint(maxAgeMs);
      if (cached) return cached;
      const info = await inspectSandbox();
      if (!info || !ACTIVE.has(info.status)) {
        throw new Error("The computer is off. Boot it before sending commands.");
      }
      const endpoint = await verify(info);
      if (!isEndpoint(endpoint)) {
        throw new Error("The computer's control endpoint is not available yet.");
      }
      return endpoint;
    }

    function clientFor(endpoint: ControlEndpoint): ComputerControlClient {
      return createComputerControlClient({
        baseUrl: `http://127.0.0.1:${endpoint.port}`,
        token: endpoint.token,
        screenId,
        // The VM may have stopped or moved; re-derive and re-verify next time.
        onConnectionFailure: () => {
          if (endpoints.get(machineId) === endpoint) endpoints.delete(machineId);
        },
      });
    }

    async function controlRequest<T extends z.ZodType>(
      schema: T,
      pathname: string,
      body: unknown,
      limits: { timeoutMs: number; maxBytes: number },
    ): Promise<z.infer<T>> {
      const endpoint = await resolveEndpoint();
      return clientFor(endpoint).request(schema, pathname, body, limits);
    }

    async function removeSandbox(): Promise<void> {
      endpoints.delete(machineId);
      const result = await runMsb(["rm", "-f", "-q", name], { timeoutMs: REMOVE_TIMEOUT_MS });
      if (result.exitCode !== 0 && !NOT_FOUND.test(result.stderr)) {
        throw failure("The old computer couldn't be removed", result);
      }
    }

    async function createSandbox(): Promise<void> {
      const homePath = path.join(options.dataDir, "homes", machineId);
      if (homePath.includes(":")) {
        throw new Error("The data directory's path can't contain ':' for microsandbox computers.");
      }
      // No chown, unlike Docker on Linux: msb shows files owned by its own
      // uid as the guest user, so handing the directory to uid 1000 would
      // make it unwritable inside the VM.
      await mkdir(homePath, { recursive: true, mode: 0o700 });
      const port = await allocatePort();
      const token = randomBytes(16).toString("hex");
      tokens.add(token);
      const args = [
        "create",
        "-n",
        name,
        "-q",
        "-c",
        String(cpus),
        "-m",
        `${memoryMiB}M`,
        "--pull",
        "never",
        "--oci-upper-size",
        `${upperSizeGiB}G`,
        // A bare key: msb reads the value from its own environment, so the
        // token never appears in argv, which every local user can read.
        "-e",
        TOKEN_ENV,
        "-p",
        `127.0.0.1:${port}:${CONTROL_PORT}`,
        "-v",
        `${homePath}:/home/hush`,
        "--label",
        "hush.managed=true",
        "--label",
        `hush.machineId=${machineId}`,
        "--init",
        TINI,
        ...INIT_ARGS.flatMap((arg) => ["--init-arg", arg]),
        options.image,
      ];
      const result = await runMsb(args, {
        timeoutMs: BOOT_TIMEOUT_MS,
        env: { [TOKEN_ENV]: token },
      });
      // Lost a create race: another caller owns the sandbox, and inspect
      // yields its token.
      if (result.exitCode !== 0 && !LOST_RACE.test(result.stderr)) {
        throw failure("The computer couldn't be created", result);
      }
    }

    /**
     * `msb stop` can return while the old VM still holds the port, and msb
     * 0.6 then starts the new VM without it, silently: wait, bounded, for
     * the old VM to let go first.
     */
    async function startSandbox(port: number | undefined): Promise<void> {
      const deadline = Date.now() + RELEASE_TIMEOUT_MS;
      while (
        port &&
        Date.now() < deadline &&
        typeof (await verifiedOwner(name, port)) === "number"
      ) {
        await sleep(OWNERSHIP_POLL_INTERVAL_MS);
      }
      const result = await runMsb(["start", "-q", name], { timeoutMs: BOOT_TIMEOUT_MS });
      if (result.exitCode !== 0 && !LOST_RACE.test(result.stderr)) {
        throw failure("The computer couldn't start", result);
      }
    }

    async function stopSandbox(): Promise<void> {
      endpoints.delete(machineId);
      // A graceful stop is bounded here (0.7 msb waits forever by default);
      // past that, kill it.
      const graceful = await runMsb(["stop", "-q", name], { timeoutMs: STOP_TIMEOUT_MS });
      if (graceful.exitCode === 0 || NOT_FOUND.test(graceful.stderr)) return;
      const forced = await runMsb(["stop", "-q", "--force", name], {
        timeoutMs: FORCE_STOP_TIMEOUT_MS,
      });
      if (forced.exitCode === 0 || NOT_FOUND.test(forced.stderr)) return;
      throw failure("The computer didn't stop", forced);
    }

    /** The sandbox once it is no longer draining; msb can't start a draining sandbox. */
    async function settled(info: SandboxInfo | undefined): Promise<SandboxInfo | undefined> {
      const deadline = Date.now() + DRAIN_TIMEOUT_MS;
      while (info?.status === "draining") {
        if (Date.now() >= deadline) {
          throw new Error("The computer is still shutting down. Try again in a moment.");
        }
        await sleep(HEALTH_POLL_INTERVAL_MS);
        info = await inspectSandbox();
      }
      return info;
    }

    function stoppedDuringBoot(): Error {
      return new Error(`The computer stopped during boot. See: msb logs ${name}`);
    }

    /**
     * The just-booted sandbox's endpoint once its VM holds the port; else
     * the last check's finding when the grace period runs out.
     */
    async function claimEndpoint(): Promise<PortClaim> {
      const info = await inspectSandbox();
      if (!info || !ACTIVE.has(info.status)) throw stoppedDuringBoot();
      if (!info.token || !info.port) {
        throw new Error("The computer's control endpoint is not available yet.");
      }
      const deadline = Date.now() + OWNERSHIP_GRACE_MS;
      for (;;) {
        const claim = await verify(info);
        if (isEndpoint(claim) || Date.now() >= deadline) return claim;
        await sleep(OWNERSHIP_POLL_INTERVAL_MS);
      }
    }

    async function waitForHealthy(endpoint: ControlEndpoint): Promise<void> {
      const deadline = Date.now() + HEALTH_TIMEOUT_MS;
      for (;;) {
        // A boot that dies (no init, unwritable home) fails now, not at the deadline.
        const info = await inspectSandbox();
        if (!info || STOPPED.has(info.status) || !isAlive(endpoint.pid)) {
          endpoints.delete(machineId);
          throw stoppedDuringBoot();
        }
        if (await clientFor(endpoint).probeHealth()) return;
        if (Date.now() >= deadline) {
          throw new Error(
            `The computer's control server did not become healthy within ${HEALTH_TIMEOUT_MS / 1000}s.`,
          );
        }
        await sleep(HEALTH_POLL_INTERVAL_MS);
      }
    }

    async function bootOnce(): Promise<void> {
      endpoints.delete(machineId);
      let info = await settled(await inspectSandbox());
      if (info?.status === "paused") {
        throw new Error(`The computer is paused. Resume it: msb resume ${name}`);
      }
      if (!info || !ACTIVE.has(info.status)) {
        const digest = await currentImageDigest();
        // A stopped computer built from an older image is replaced so image
        // upgrades roll out; the home survives as a host directory.
        if (info && info.manifestDigest !== digest) {
          await removeSandbox();
          info = undefined;
        }
      }
      let claim: PortClaim;
      if (info) {
        if (!ACTIVE.has(info.status)) await startSandbox(info.port);
        claim = await claimEndpoint();
        if (claim === "elsewhere") {
          // Recreating discards the VM's root disk, so first restart it: a
          // start can lose the port to the old VM's release race, and a
          // listener can die while its VM runs.
          await stopSandbox();
          await startSandbox(info.port);
          claim = await claimEndpoint();
          // Nothing listens at all: no one else has the port, so keep the disk.
          if (claim === "elsewhere" && !(info.port && (await isListening(info.port)))) {
            throw new Error("The computer couldn't open its control port. Start it again.");
          }
        }
      } else {
        await createSandbox();
        claim = await claimEndpoint();
      }
      if (claim === undefined) {
        throw new Error("The computer's port couldn't be checked. hush needs pgrep and lsof.");
      }
      if (claim === "elsewhere") {
        // Another program holds the port: never send it the token. A
        // sandbox's ports are fixed at create, so make a new one on a fresh
        // port, once.
        await removeSandbox();
        await currentImageDigest();
        await createSandbox();
        claim = await claimEndpoint();
        if (!isEndpoint(claim)) throw new Error("The computer's port is taken by another program.");
      }
      await waitForHealthy(claim);
    }

    return {
      async status(): Promise<ComputerState> {
        let info: SandboxInfo | undefined;
        try {
          info = await inspectSandbox();
        } catch {
          return "error";
        }
        if (!info) {
          endpoints.delete(machineId);
          return "off";
        }
        switch (info.status) {
          case "running":
            break;
          case "created":
          case "starting":
          case "draining":
            return "starting";
          case "stopped":
          case "crashed":
            endpoints.delete(machineId);
            return "off";
          default:
            // Including paused, which Start can't leave.
            endpoints.delete(machineId);
            return "error";
        }
        const cached = await cachedEndpoint(VERIFIED_TTL_MS);
        const endpoint =
          cached && cached.port === info.port && cached.token === info.token
            ? cached
            : await verify(info);
        if (!isEndpoint(endpoint)) {
          endpoints.delete(machineId);
          return "starting";
        }
        return (await clientFor(endpoint).probeHealth()) ? "running" : "starting";
      },

      /** Reports no boot progress; onProgress is never called. */
      async ensureRunning(_options?: EnsureRunningOptions): Promise<void> {
        // The router's Start and a run's first tool call, for any bot on the
        // machine, can boot it concurrently; one shared boot keeps the replace
        // and port recovery paths from racing themselves.
        const inFlight = boots.get(machineId);
        if (inFlight) return inFlight;
        const boot = bootOnce().finally(() => boots.delete(machineId));
        boots.set(machineId, boot);
        return boot;
      },

      async stop(): Promise<void> {
        await stopSandbox();
      },

      async exec(command, execOptions): Promise<ExecResult> {
        const timeoutMs = execOptions?.timeoutMs ?? DEFAULT_EXEC_TIMEOUT_MS;
        return controlRequest(
          ShellResponseSchema,
          "/v1/shell",
          { command, timeoutMs },
          { timeoutMs: timeoutMs + EXEC_REQUEST_SLACK_MS, maxBytes: MAX_RESPONSE_BYTES },
        );
      },

      async observe(observeOptions): Promise<ComputerScreenshot> {
        return controlRequest(
          ObserveResponseSchema,
          "/v1/observe",
          observeOptions?.maxWidth ? { maxWidth: observeOptions.maxWidth } : {},
          { timeoutMs: REQUEST_TIMEOUT_MS, maxBytes: MAX_OBSERVE_RESPONSE_BYTES },
        );
      },

      async frame(options, signal) {
        const endpoint = await resolveEndpoint();
        return clientFor(endpoint).frame(options, signal);
      },

      async stream(signal): Promise<ComputerStream> {
        // A stream stays open long after the check: prove the owner now.
        const endpoint = await resolveEndpoint(0);
        return clientFor(endpoint).stream(signal);
      },

      async act(actions: ComputerAction[]): Promise<void> {
        await controlRequest(
          LooseResponseSchema,
          "/v1/act",
          { actions },
          { timeoutMs: ACT_REQUEST_TIMEOUT_MS, maxBytes: MAX_RESPONSE_BYTES },
        );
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

  return { kind: "microsandbox", computer };
}
