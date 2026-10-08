import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { chown, mkdir, readdir } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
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
import Docker from "dockerode";
import type * as z from "zod";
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
  SCREEN_ID_PATTERN,
  ShellResponseSchema,
} from "./computer-control-client.js";

/**
 * Docker-backed computer: one container per machine, controlled over a
 * loopback HTTP port by the in-container control server. Every screen on a
 * machine shares its container, home and boot; each screen handle names its
 * own screen to the control server. The control token and host port are
 * re-derivable from `docker inspect` at any time, so the provider survives
 * API restarts. This module must never log: the token lives in container env
 * and error bodies may describe user activity.
 */
export interface DockerComputerProviderOptions {
  /** Image the computer runs, e.g. "hush/computer:local". */
  image: string;
  /**
   * Host directory that holds each machine's home under `homes/<machineId>`.
   * Homes of the earlier one-container-per-bot layout (`homes/<botId>`) are
   * left exactly as they are.
   */
  dataDir: string;
  /** Directory with the computer image's Dockerfile; built when the image is missing. */
  buildContext?: string;
  /** Explicit Docker socket path; see resolveDockerSocketPath for the default order. */
  socketPath?: string;
  /** Container runtime handle, e.g. "runsc" for gVisor; Docker's default when unset. */
  runtime?: string;
}

const CONTROL_PORT = 7070;
const CONTROL_PORT_KEY = `${CONTROL_PORT}/tcp`;
const TOKEN_ENV_PREFIX = "HUSH_CONTROL_TOKEN=";
const HEALTH_TIMEOUT_MS = 90_000;
const HEALTH_POLL_INTERVAL_MS = 500;
// Sized for several screens at once, like a cloud machine (4 CPUs, 8 GiB): a
// machine is shared by all of an owner's container bots, and every busy screen
// runs a browser of its own. These are ceilings, not reservations; an idle
// machine uses far less.
const MEMORY_BYTES = 8 * 1024 ** 3;
// Every screen's Chromium renders through /dev/shm, which counts against MEMORY_BYTES.
const SHM_BYTES = 2 * 1024 ** 3;
/** CPUs per machine, lowered to the daemon's own count, which Docker never lets a limit exceed. */
const MAX_CPUS = 4;
// Counts threads, and each Chromium runs hundreds.
const PIDS_LIMIT = 8192;
/**
 * Machine ids hush derives (an opaque hash, or a bot id) name a container,
 * its label and its home directory exactly as they are; an id that would
 * need rewriting, and could then collide with another, is refused instead.
 */
const MACHINE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/;

interface ControlEndpoint {
  port: string;
  token: string;
}

/**
 * Socket resolution order: DOCKER_HOST wins (dockerode reads it itself when no
 * socket is passed), then an explicit option, then the Docker Desktop user
 * socket on macOS, then the system default.
 */
export function resolveDockerSocketPath(
  socketPath?: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  home: string = homedir(),
): string | undefined {
  if (env.DOCKER_HOST) return undefined;
  if (socketPath) return socketPath;
  if (platform === "darwin") {
    const userSocket = path.join(home, ".docker", "run", "docker.sock");
    if (existsSync(userSocket)) return userSocket;
  }
  return "/var/run/docker.sock";
}

/**
 * Refuses a screen ref a local computer backend can't use as is: the machine
 * id must be safe in names, labels and paths, and the screen id one the
 * control server accepts. Shared by every local computer backend.
 */
export function assertLocalScreen(screen: ScreenRef): void {
  if (!MACHINE_ID_PATTERN.test(screen.machineId)) {
    throw new Error("A local computer needs a machine id of letters, digits, '-' or '_'.");
  }
  if (screen.screenId !== null && !SCREEN_ID_PATTERN.test(screen.screenId)) {
    throw new Error("A computer screen needs an id of letters, digits, '-' or '_'.");
  }
}

/** The machine's container (or microVM) name. */
export function computerContainerName(machineId: string): string {
  assertLocalScreen({ machineId, screenId: null });
  return `hush-computer-${machineId}`;
}

function dockerStatusCode(error: unknown): number | undefined {
  if (error && typeof error === "object" && "statusCode" in error) {
    const code = (error as { statusCode?: unknown }).statusCode;
    if (typeof code === "number") return code;
  }
  return undefined;
}

function endpointFromInspect(info: Docker.ContainerInspectInfo): ControlEndpoint | undefined {
  const token = info.Config?.Env?.find((entry) => entry.startsWith(TOKEN_ENV_PREFIX))?.slice(
    TOKEN_ENV_PREFIX.length,
  );
  const bindings = info.NetworkSettings?.Ports?.[CONTROL_PORT_KEY];
  const port = bindings?.find(
    (binding) => binding.HostPort && /^\d{1,5}$/.test(binding.HostPort),
  )?.HostPort;
  if (!token || !port) return undefined;
  return { port, token };
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

function createContainerOptions(input: {
  name: string;
  image: string;
  machineId: string;
  homePath: string;
  token: string;
  cpus: number;
  runtime?: string;
}): Docker.ContainerCreateOptions {
  return {
    Image: input.image,
    name: input.name,
    Labels: { "hush.managed": "true", "hush.machineId": input.machineId },
    Env: [`${TOKEN_ENV_PREFIX}${input.token}`],
    ExposedPorts: { [CONTROL_PORT_KEY]: {} },
    HostConfig: {
      Binds: [`${input.homePath}:/home/hush`],
      PortBindings: { [CONTROL_PORT_KEY]: [{ HostIp: "127.0.0.1", HostPort: "0" }] },
      CapDrop: ["ALL"],
      SecurityOpt: ["no-new-privileges"],
      // Docker's init (tini) is PID 1 and reaps zombies; the control server
      // alone would let orphans accumulate against PidsLimit.
      Init: true,
      // Memory and MemorySwap are set together so the ceiling holds without swap headroom.
      Memory: MEMORY_BYTES,
      MemorySwap: MEMORY_BYTES,
      // Docker's 64MB /dev/shm default crashes Chromium tabs at 1920x1200.
      ShmSize: SHM_BYTES,
      NanoCpus: input.cpus * 1_000_000_000,
      PidsLimit: PIDS_LIMIT,
      RestartPolicy: { Name: "no" },
      ...(input.runtime ? { Runtime: input.runtime } : {}),
    },
  };
}

export function createDockerComputerProvider(
  options: DockerComputerProviderOptions,
): ComputerProvider {
  const socketPath = resolveDockerSocketPath(options.socketPath);
  const docker = socketPath ? new Docker({ socketPath }) : new Docker();
  const endpoints = new Map<string, ControlEndpoint>();
  const boots = new Map<string, Promise<void>>();
  let imageReady: Promise<void> | undefined;

  async function buildImageIfMissing(): Promise<void> {
    try {
      await docker.getImage(options.image).inspect();
      return;
    } catch (error) {
      if (dockerStatusCode(error) !== 404) {
        throw new Error("The Docker daemon is unreachable.");
      }
    }
    const context = options.buildContext;
    if (!context || !existsSync(path.join(context, "Dockerfile"))) {
      throw new Error(
        `Missing Docker image ${options.image}. Build it with: docker build -t ${options.image} infra/computer`,
      );
    }
    const stream = await docker.buildImage(
      { context, src: await readdir(context) },
      { t: options.image },
    );
    await new Promise<void>((resolve, reject) => {
      docker.modem.followProgress(stream, (err) => (err ? reject(err) : resolve()));
    });
    await docker.getImage(options.image).inspect();
  }

  function ensureImage(): Promise<void> {
    imageReady ??= buildImageIfMissing().catch((error) => {
      imageReady = undefined;
      throw error;
    });
    return imageReady;
  }

  /** Id the configured tag currently points at, building the image when missing. */
  async function currentImageId(): Promise<string> {
    await ensureImage();
    return (await docker.getImage(options.image).inspect()).Id;
  }

  /** MAX_CPUS, or the daemon's own count when lower: Docker refuses a limit above it. */
  async function machineCpus(): Promise<number> {
    let available: unknown;
    try {
      available = ((await docker.info()) as { NCPU?: unknown }).NCPU;
    } catch {
      throw new Error("The Docker daemon is unreachable.");
    }
    return typeof available === "number" && Number.isInteger(available) && available >= 1
      ? Math.min(MAX_CPUS, available)
      : 1;
  }

  // Endpoints and boots are keyed by machine: every screen handle on one
  // machine shares its container, so they share its endpoint and its boot.
  function computer(screen: ScreenRef): Computer {
    assertLocalScreen(screen);
    const { machineId, screenId } = screen;
    const name = computerContainerName(machineId);
    const container = () => docker.getContainer(name);

    async function resolveEndpoint(): Promise<ControlEndpoint> {
      const cached = endpoints.get(machineId);
      if (cached) return cached;
      let info: Docker.ContainerInspectInfo;
      try {
        info = await container().inspect();
      } catch (error) {
        throw dockerStatusCode(error) === 404
          ? new Error("The computer is off. Boot it before sending commands.")
          : new Error("The Docker daemon is unreachable.");
      }
      const endpoint = endpointFromInspect(info);
      if (!endpoint) {
        throw new Error("The computer's control endpoint is not available yet.");
      }
      endpoints.set(machineId, endpoint);
      return endpoint;
    }

    function clientFor(endpoint: ControlEndpoint): ComputerControlClient {
      return createComputerControlClient({
        baseUrl: `http://127.0.0.1:${endpoint.port}`,
        token: endpoint.token,
        screenId,
        // The host port changes across container restarts; drop the cached
        // endpoint so the next request re-derives it from docker inspect.
        onConnectionFailure: () => endpoints.delete(machineId),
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

    async function probeHealth(endpoint: ControlEndpoint): Promise<boolean> {
      return clientFor(endpoint).probeHealth();
    }

    async function waitForHealthy(): Promise<void> {
      const deadline = Date.now() + HEALTH_TIMEOUT_MS;
      for (;;) {
        // A boot that dies (unwritable home, Xvfb failure) must fail now with
        // a pointer to the logs, not spin until the health deadline.
        let info: Docker.ContainerInspectInfo | undefined;
        try {
          info = await container().inspect();
        } catch {
          // Inspect hiccups fall through; resolveEndpoint reports daemon errors.
        }
        if (info && (info.State.Status === "exited" || info.State.Status === "dead")) {
          throw new Error(
            `The computer stopped during boot (exit ${info.State.ExitCode}). See: docker logs ${name}`,
          );
        }
        const endpoint = await resolveEndpoint();
        if (await probeHealth(endpoint)) return;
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
      let info: Docker.ContainerInspectInfo | undefined;
      try {
        info = await container().inspect();
      } catch (error) {
        if (dockerStatusCode(error) !== 404) {
          throw new Error("The Docker daemon is unreachable.");
        }
      }
      // A stopped computer built from an older image is replaced so image
      // upgrades roll out; the home survives through the bind mount.
      if (info && info.State.Status !== "running" && info.Image !== (await currentImageId())) {
        try {
          await container().remove({ force: true });
        } catch (error) {
          if (dockerStatusCode(error) !== 404) throw error;
        }
        info = undefined;
      }
      if (!info) {
        await ensureImage();
        const homePath = path.join(options.dataDir, "homes", machineId);
        await mkdir(homePath, { recursive: true, mode: 0o700 });
        // The container runs as uid 1000. On Linux a bind mount keeps host
        // ownership, so hand the directory over when we can (root); on
        // macOS Docker Desktop ownership is mapped and this is unneeded.
        await chown(homePath, 1000, 1000).catch(() => {});
        try {
          const created = await docker.createContainer(
            createContainerOptions({
              name,
              image: options.image,
              machineId,
              homePath,
              token: randomBytes(16).toString("hex"),
              cpus: await machineCpus(),
              ...(options.runtime ? { runtime: options.runtime } : {}),
            }),
          );
          // A concurrent boot may have started it first (Docker 304).
          await startIgnoringAlreadyStarted(created);
        } catch (error) {
          // Lost a create race: another caller owns the container; just start it.
          if (dockerStatusCode(error) !== 409) throw error;
          await startIgnoringAlreadyStarted(container());
        }
      } else if (info.State.Status !== "running") {
        await startIgnoringAlreadyStarted(container());
      }
      await waitForHealthy();
    }

    return {
      async status(): Promise<ComputerState> {
        let info: Docker.ContainerInspectInfo;
        try {
          info = await container().inspect();
        } catch (error) {
          return dockerStatusCode(error) === 404 ? "off" : "error";
        }
        const state = info.State.Status;
        if (state === "restarting") return "starting";
        if (state === "dead") return "error";
        if (state !== "running") return "off";
        const endpoint = endpointFromInspect(info);
        if (!endpoint) return "starting";
        endpoints.set(machineId, endpoint);
        return (await probeHealth(endpoint)) ? "running" : "starting";
      },

      /** Reports no boot progress; onProgress is never called. */
      async ensureRunning(_options?: EnsureRunningOptions): Promise<void> {
        // The router's Start and a run's first tool call, for any bot on the
        // machine, can boot it concurrently; sharing one in-flight boot keeps
        // bootOnce's image-upgrade replace from racing itself (a second
        // remove-by-name would delete the freshly created container).
        const inFlight = boots.get(machineId);
        if (inFlight) return inFlight;
        const boot = bootOnce().finally(() => boots.delete(machineId));
        boots.set(machineId, boot);
        return boot;
      },

      async stop(): Promise<void> {
        endpoints.delete(machineId);
        try {
          await container().stop({ t: 5 });
        } catch (error) {
          const code = dockerStatusCode(error);
          if (code !== 404 && code !== 304) throw error;
        }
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
        const endpoint = await resolveEndpoint();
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

  return { kind: "docker", computer };
}

async function startIgnoringAlreadyStarted(container: Docker.Container): Promise<void> {
  try {
    await container.start();
  } catch (error) {
    if (dockerStatusCode(error) !== 304) throw error;
  }
}
