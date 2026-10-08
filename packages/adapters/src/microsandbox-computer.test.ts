import type { ChildProcess } from "node:child_process";
import { execFile, spawn } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { availableParallelism, homedir, tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { promisify } from "node:util";
import type { ComputerAction, ComputerProvider, ScreenRef } from "@hush/core";
import { isComputerGone } from "@hush/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { describeComputerConformance } from "./computer-conformance.test.js";
import { computerContainerName } from "./docker-computer.js";
import { createFakeComputerProvider } from "./fake-computer.js";
import type {
  MsbRunOptions,
  PortOwner,
  ProcessResult,
  RunDocker,
} from "./microsandbox-computer.js";
import { createMicrosandboxComputerProvider } from "./microsandbox-computer.js";

const IMAGE = "hush/computer:local";
const DIGEST = "sha256:49f9aeed00000000000000000000000000000000000000000000000000000001";
const LOADED_DIGEST = "sha256:49f9aeed00000000000000000000000000000000000000000000000000000002";
const TINI_ENTRYPOINT = ["/usr/bin/tini", "--", "/opt/hush/start.sh"];
const IMAGE_TAR = "fake docker save archive";
const IMAGE_MISSING =
  "The local computer image isn't loaded. Run: docker save hush/computer:local | msb load";
const INIT_ARGV = [
  "--init",
  "/usr/bin/tini",
  "--init-arg",
  "--",
  "--init-arg",
  "/usr/bin/setpriv",
  "--init-arg",
  "--reuid=1000",
  "--init-arg",
  "--regid=1000",
  "--init-arg",
  "--clear-groups",
  "--init-arg",
  "--no-new-privs",
  "--init-arg",
  "--bounding-set=-all",
  "--init-arg",
  "--inh-caps=-all",
  "--init-arg",
  "/opt/hush/start.sh",
];

/** A machine id shaped like the ones hush derives for an owner's shared machine. */
const SHARED_MACHINE = `m${"5ca1ab1e".repeat(4)}`;

/** A machine's default screen: what the machine-wide tests drive. */
const machine = (machineId: string): ScreenRef => ({ machineId, screenId: null });

const ok = (stdout = ""): ProcessResult => ({ exitCode: 0, stdout, stderr: "" });
const fail = (stderr: string): ProcessResult => ({
  exitCode: 1,
  stdout: "",
  stderr: `${stderr}\n`,
});

interface FakeSandbox {
  name: string;
  /** msb's own spelling: Running, Stopped, Crashed, Created, Starting, Draining, Paused. */
  status: string;
  token: string;
  port: number;
  digest: string;
  labels: Record<string, string>;
  /** The control server answers /healthz. */
  healthy: boolean;
  /** The VM holds its published port; msb 0.6 boots without it, silently. */
  bound: boolean;
  /** Owner checks for which the old VM still holds the port after a stop. */
  lingerChecks?: number;
}

interface MsbCall {
  args: string[];
  env?: Record<string, string>;
  stdin?: string;
}

/** `msb inspect NAME --format json` as 0.6.1 prints it, recorded from a live hush sandbox. */
function inspectJson(sandbox: FakeSandbox): string {
  return JSON.stringify(
    {
      name: sandbox.name,
      status: sandbox.status,
      config: {
        name: sandbox.name,
        image: { Oci: { reference: IMAGE, upper_size_mib: 8192 } },
        resources: { cpus: 2, memory_mib: 2048 },
        runtime: {
          workdir: null,
          shell: null,
          scripts: {},
          entrypoint: null,
          cmd: null,
          hostname: null,
          user: "1000:1000",
          log_level: null,
        },
        env: [{ key: "HUSH_CONTROL_TOKEN", value: sandbox.token }],
        labels: sandbox.labels,
        rlimits: [],
        mounts: [
          {
            Bind: {
              host: "/data/homes/m",
              guest: "/home/hush",
              options: { readonly: false, noexec: false, nosuid: false, nodev: false },
              stat_virtualization: "Strict",
              host_permissions: "Private",
              quota_mib: null,
            },
          },
        ],
        patches: [],
        network: {
          enabled: true,
          ports: [
            { host_port: sandbox.port, guest_port: 7070, protocol: "tcp", host_bind: "127.0.0.1" },
          ],
          max_connections: null,
        },
        init: { cmd: "/usr/bin/tini", args: ["--", "/opt/hush/start.sh"], env: [] },
        pull_policy: "Never",
        security_profile: "Default",
        manifest_digest: sandbox.digest,
      },
      created_at: "2026-10-05T15:21:54Z",
      updated_at: "2026-10-05T15:21:55Z",
    },
    null,
    2,
  );
}

/** `msb image inspect REF --format json` as 0.6.1 prints it. */
function imageInspectJson(digest: string, entrypoint: string[]): string {
  return JSON.stringify(
    {
      reference: IMAGE,
      digest,
      size_bytes: 396_000_000,
      architecture: "arm64",
      os: "linux",
      layer_count: 8,
      created_at: "2026-10-05T15:00:00Z",
      config: {
        digest: "sha256:c0nf19",
        env: ["PATH=/usr/local/bin:/usr/bin:/bin", "HOME=/home/hush"],
        cmd: null,
        entrypoint,
        working_dir: "/home/hush",
        user: "1000:1000",
        labels: {},
        stop_signal: null,
      },
      layers: [],
    },
    null,
    2,
  );
}

async function readAll(stream: Readable): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk as Uint8Array));
  return Buffer.concat(chunks).toString("utf8");
}

function flagValues(args: readonly string[], flag: string): string[] {
  return args.flatMap((arg, index) => (arg === flag ? [args[index + 1] ?? ""] : []));
}

/** In-memory msb: the sandbox catalog, the image cache, and the CLI's exit codes and errors. */
function createFakeMsb() {
  const sandboxes = new Map<string, FakeSandbox>();
  const images = new Map([[IMAGE, { digest: DIGEST, entrypoint: TINI_ENTRYPOINT }]]);
  const calls: MsbCall[] = [];
  /** Per-verb override; returning undefined falls through to the fake. */
  const hooks: Partial<Record<string, (call: MsbCall) => ProcessResult | undefined>> = {};
  /** unboundStarts: how many next starts lose the port bind. */
  const state = { crashOnBoot: false, unboundStarts: 0 };

  async function runMsb(args: readonly string[], options: MsbRunOptions): Promise<ProcessResult> {
    const call: MsbCall = { args: [...args] };
    if (options.env) call.env = { ...options.env };
    if (options.stdin) call.stdin = await readAll(options.stdin);
    calls.push(call);
    const verb = args[0] === "image" ? `image ${args[1]}` : (args[0] ?? "");
    const hooked = hooks[verb]?.(call);
    if (hooked) return hooked;
    const name = args.at(-1) ?? "";
    const sandbox = sandboxes.get(verb === "inspect" ? (args[1] ?? "") : name);
    const notFound = fail(`error: sandbox not found: ${name}`);
    switch (verb) {
      case "inspect":
        return sandbox ? ok(inspectJson(sandbox)) : fail(`error: sandbox not found: ${args[1]}`);
      case "image inspect": {
        const image = images.get(args[2] ?? "");
        return image
          ? ok(imageInspectJson(image.digest, image.entrypoint))
          : fail(`Error: image not found: ${args[2]}`);
      }
      case "load": {
        if (!call.stdin) return fail("error: failed to read image archive: unexpected end of file");
        images.set(flagValues(args, "-t")[0] ?? "", {
          digest: LOADED_DIGEST,
          entrypoint: TINI_ENTRYPOINT,
        });
        return ok();
      }
      case "create": {
        const created = flagValues(args, "-n")[0] ?? "";
        if (sandboxes.has(created)) {
          return fail(
            `error: sandbox already exists: sandbox '${created}' already exists; remove it, start the stopped sandbox, or recreate with .replace()`,
          );
        }
        const image = images.get(name);
        if (!image) return fail(`error: image error: image not cached: docker.io/${name}`);
        // `-e KEY` takes the value from msb's own environment.
        const env = Object.fromEntries(
          flagValues(args, "-e").map((entry) => {
            const [key = "", ...value] = entry.split("=");
            return [key, value.length > 0 ? value.join("=") : (options.env?.[key] ?? "")];
          }),
        );
        const labels = Object.fromEntries(
          flagValues(args, "--label").map((entry) => entry.split("=") as [string, string]),
        );
        sandboxes.set(created, {
          name: created,
          status: state.crashOnBoot ? "Crashed" : "Running",
          token: env.HUSH_CONTROL_TOKEN ?? "",
          port: Number(flagValues(args, "-p")[0]?.split(":")[1]),
          digest: image.digest,
          labels,
          healthy: true,
          bound: true,
        });
        return ok();
      }
      case "start":
        if (!sandbox) return notFound;
        if (sandbox.status === "Running" || sandbox.status === "Draining") {
          return fail(
            `error: sandbox still running: cannot start sandbox '${name}': already running`,
          );
        }
        if (sandbox.status === "Paused") {
          return fail(
            `error: cannot start sandbox '${name}': status is Paused (expected Created, Stopped, or Crashed)`,
          );
        }
        sandbox.status = state.crashOnBoot ? "Crashed" : "Running";
        sandbox.bound = state.unboundStarts === 0;
        state.unboundStarts = Math.max(0, state.unboundStarts - 1);
        return ok();
      case "stop":
        if (!sandbox) return notFound;
        sandbox.status = "Stopped";
        return ok();
      case "rm":
        if (!sandbox) return notFound;
        sandboxes.delete(name);
        return ok();
      default:
        return fail(`error: unrecognized subcommand '${verb}'`);
    }
  }

  return { sandboxes, images, calls, hooks, state, runMsb };
}

function respondJson(res: ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(payload));
}

async function readRequestBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

interface SeenRequest {
  port: number;
  pathname: string;
  authorization: string | undefined;
  /** The screen the request named, from its body or the stream's query; undefined when none. */
  screen?: unknown;
}

interface HarnessOptions {
  cpus?: number;
  memoryMiB?: number;
  upperSizeGiB?: number;
}

/**
 * The fake msb plus a real loopback control server per allocated port that
 * answers for whichever running sandbox publishes it, port squatters that
 * record whatever reaches them, and a port-owner check that only vouches for
 * a running sandbox's own, unsquatted port.
 */
async function startHarness(harnessOptions: HarnessOptions = {}) {
  const msb = createFakeMsb();
  const computers = createFakeComputerProvider();
  const dataDir = await mkdtemp(path.join(tmpdir(), "hush-msb-test-"));
  const servers: Server[] = [];
  const seen: SeenRequest[] = [];
  const squatterSeen: SeenRequest[] = [];
  const squatted = new Set<number>();
  const ownerChecks: Array<{ name: string; port: number }> = [];
  const docker = { available: true, calls: [] as string[][] };
  const ports = { queued: [] as number[], squatEvery: false };
  const vm = { pid: process.pid };
  /** checkable: false makes the owner check fail to run, as without lsof. */
  const owner = { checkable: true };

  async function listen(
    handler: (port: number, req: IncomingMessage, res: ServerResponse) => Promise<void>,
  ): Promise<number> {
    let port = 0;
    const server = createServer((req, res) => {
      void handler(port, req, res);
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    port = (server.address() as AddressInfo).port;
    return port;
  }

  async function control(port: number, req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const pathname = url.pathname;
    const text = req.method === "POST" ? await readRequestBody(req) : "";
    const body = JSON.parse(text === "" ? "{}" : text) as {
      screen?: unknown;
      command?: string;
      timeoutMs?: number;
      maxWidth?: number;
      actions?: ComputerAction[];
      path?: string;
      content?: string;
    };
    const screen =
      pathname === "/v1/stream" || pathname === "/v1/frame"
        ? (url.searchParams.get("screen") ?? undefined)
        : body.screen;
    seen.push({
      port,
      pathname,
      authorization: req.headers.authorization,
      ...(screen === undefined ? {} : { screen }),
    });
    const sandbox = [...msb.sandboxes.values()].find(
      (candidate) => candidate.port === port && candidate.status === "Running" && candidate.bound,
    );
    // No running VM publishes this port: nothing listens.
    if (!sandbox) {
      req.socket.destroy();
      return;
    }
    if (req.headers.authorization !== `Bearer ${sandbox.token}`) {
      respondJson(res, 401, { error: "unauthorized" });
      return;
    }
    if (!sandbox.healthy) {
      respondJson(res, 503, { error: "starting" });
      return;
    }
    // The VM's own screens: the named one, or its default.
    const computer = computers.computer({
      machineId: sandbox.name,
      screenId: typeof screen === "string" ? screen : null,
    });
    await computer.ensureRunning();
    try {
      if (req.method === "GET" && pathname === "/healthz") {
        respondJson(res, 200, { ok: true });
        return;
      }
      if (req.method === "GET" && pathname === "/v1/frame") {
        res.writeHead(204);
        res.end();
        return;
      }
      if (req.method === "GET" && pathname === "/v1/stream") {
        const live = await computer.stream(new AbortController().signal);
        res.writeHead(200, { "content-type": live.contentType });
        res.on("error", () => {});
        const reader = live.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          res.write(Buffer.from(value));
        }
        const keepalive = setInterval(() => {
          res.write("--hushframe\r\nContent-Type: text/plain\r\nContent-Length: 2\r\n\r\nka\r\n");
        }, 25);
        res.on("close", () => clearInterval(keepalive));
        return;
      }
      switch (pathname) {
        case "/v1/shell":
          respondJson(
            res,
            200,
            await computer.exec(body.command ?? "", { timeoutMs: body.timeoutMs }),
          );
          return;
        case "/v1/observe":
          respondJson(
            res,
            200,
            await computer.observe(body.maxWidth ? { maxWidth: body.maxWidth } : undefined),
          );
          return;
        case "/v1/act":
          await computer.act(body.actions ?? []);
          respondJson(res, 200, {});
          return;
        case "/v1/fs/read":
          respondJson(res, 200, { content: await computer.readFile(body.path ?? "") });
          return;
        case "/v1/fs/write":
          await computer.writeFile(body.path ?? "", body.content ?? "");
          respondJson(res, 200, {});
          return;
        case "/v1/fs/list":
          respondJson(res, 200, { entries: await computer.listFiles(body.path ?? "") });
          return;
        default:
          respondJson(res, 404, { error: "unknown path" });
          return;
      }
    } catch (error) {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      respondJson(res, 400, { error: error instanceof Error ? error.message : "request failed" });
    }
  }

  /** Another program on the port: it answers anything, gladly. */
  async function squatter(): Promise<number> {
    const port = await listen(async (squattedPort, req, res) => {
      squatterSeen.push({
        port: squattedPort,
        pathname: new URL(req.url ?? "/", "http://127.0.0.1").pathname,
        authorization: req.headers.authorization,
      });
      respondJson(res, 200, { ok: true });
    });
    squatted.add(port);
    return port;
  }

  async function allocatePort(): Promise<number> {
    const queued = ports.queued.shift();
    if (queued !== undefined) return queued;
    return ports.squatEvery ? squatter() : listen(control);
  }

  async function checkPortOwner(name: string, port: number): Promise<PortOwner> {
    ownerChecks.push({ name, port });
    if (!owner.checkable) return undefined;
    const sandbox = msb.sandboxes.get(name);
    if (sandbox?.port === port && sandbox.lingerChecks) {
      sandbox.lingerChecks -= 1;
      return vm.pid;
    }
    if (
      sandbox?.status !== "Running" ||
      sandbox.port !== port ||
      !sandbox.bound ||
      squatted.has(port)
    ) {
      return "elsewhere";
    }
    return vm.pid;
  }

  /** A loopback port nothing listens on. */
  async function closedPort(): Promise<number> {
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    return port;
  }

  const runDocker: RunDocker = (args) => {
    docker.calls.push([...args]);
    if (!docker.available) {
      return {
        stdout: Readable.from([]),
        result: Promise.resolve({ exitCode: null, stdout: "", stderr: "could not run (ENOENT)" }),
        kill: () => {},
      };
    }
    return {
      stdout: Readable.from([Buffer.from(IMAGE_TAR)]),
      result: Promise.resolve(ok()),
      kill: () => {},
    };
  };

  function newProvider(): ComputerProvider {
    return createMicrosandboxComputerProvider({
      image: IMAGE,
      dataDir,
      runMsb: msb.runMsb,
      runDocker,
      checkPortOwner,
      allocatePort,
      ...harnessOptions,
    });
  }

  /** Puts a hush sandbox into msb's catalog, published on a fresh control port. */
  async function seed(machineId: string, sandbox: Partial<FakeSandbox> = {}): Promise<FakeSandbox> {
    const name = computerContainerName(machineId);
    const seeded: FakeSandbox = {
      name,
      status: "Running",
      token: `seeded${"0".repeat(26)}`,
      port: sandbox.port ?? (await listen(control)),
      digest: DIGEST,
      labels: { "hush.managed": "true", "hush.machineId": machineId },
      healthy: true,
      bound: true,
      ...sandbox,
    };
    msb.sandboxes.set(name, seeded);
    return seeded;
  }

  function verbs(verb: string): MsbCall[] {
    return msb.calls.filter((call) => call.args[0] === verb);
  }

  return {
    msb,
    computers,
    docker,
    ports,
    vm,
    owner,
    closedPort,
    seen,
    squatterSeen,
    squatted,
    ownerChecks,
    dataDir,
    provider: newProvider(),
    newProvider,
    seed,
    squatter,
    verbs,
    async cleanup() {
      await Promise.all(
        servers.map(
          (server) =>
            new Promise<void>((resolve) => {
              server.closeAllConnections();
              server.close(() => resolve());
            }),
        ),
      );
      await rm(dataDir, { recursive: true, force: true });
    },
  };
}
type Harness = Awaited<ReturnType<typeof startHarness>>;

async function rejection(promise: Promise<unknown>): Promise<Error | undefined> {
  return promise.then(
    () => undefined,
    (cause: unknown) => cause as Error,
  );
}

const harnesses: Harness[] = [];
async function harness(options?: HarnessOptions): Promise<Harness> {
  const started = await startHarness(options);
  harnesses.push(started);
  return started;
}

afterEach(async () => {
  await Promise.all(harnesses.splice(0).map((started) => started.cleanup()));
});

describeComputerConformance("microsandbox computer (stubbed msb)", async () => {
  const started = await startHarness();
  return {
    provider: started.provider,
    machineId: "m-msb-conformance",
    screenId: "screen-one",
    otherScreenId: "screen-two",
    otherMachineId: "m-msb-elsewhere",
    // The stub's control server serves each VM's screens from the fake computer.
    screens: (machineId) => started.computers.inspect(computerContainerName(machineId)).screens,
    cleanup: started.cleanup,
  };
});

describe("microsandbox computer provider", () => {
  it("creates the VM with the init handoff and a loopback port, the token only in env", async () => {
    const h = await harness();
    expect(h.provider.kind).toBe("microsandbox");
    const machineId = SHARED_MACHINE;
    const name = computerContainerName(machineId);
    expect(name).toBe(`hush-computer-${machineId}`);
    // A home from the one-VM-per-bot layout is the owner's data: never touched.
    const oldHome = path.join(h.dataDir, "homes", "3f2a6c1e-8b4d-4e2f-9a7c-1d5e8f0b2c4a");
    await mkdir(oldHome, { recursive: true });
    await writeFile(path.join(oldHome, "notes.txt"), "kept");
    await h.provider.computer({ machineId, screenId: "bot-create" }).ensureRunning();

    const [create, ...others] = h.verbs("create");
    expect(others).toEqual([]);
    const sandbox = h.msb.sandboxes.get(name);
    if (!create || !sandbox) throw new Error("no sandbox was created");
    const homePath = path.join(h.dataDir, "homes", machineId);
    expect(create.args).toEqual([
      "create",
      "-n",
      name,
      "-q",
      "-c",
      // Room for several screens, each with a browser of its own.
      String(Math.min(4, availableParallelism())),
      "-m",
      "8192M",
      "--pull",
      "never",
      "--oci-upper-size",
      "8G",
      "-e",
      "HUSH_CONTROL_TOKEN",
      "-p",
      `127.0.0.1:${sandbox.port}:7070`,
      "-v",
      `${homePath}:/home/hush`,
      "--label",
      "hush.managed=true",
      "--label",
      `hush.machineId=${machineId}`,
      ...INIT_ARGV,
      IMAGE,
    ]);
    expect(sandbox.token).toMatch(/^[0-9a-f]{32}$/);
    expect(create.env).toEqual({ HUSH_CONTROL_TOKEN: sandbox.token });
    for (const call of h.msb.calls) {
      expect(call.args.join(" ")).not.toContain(sandbox.token);
      if (call !== create) expect(call.env).toBeUndefined();
    }
    expect((await stat(homePath)).mode & 0o777).toBe(0o700);
    expect(await readFile(path.join(oldHome, "notes.txt"), "utf8")).toBe("kept");

    // The port was proven to be the VM's before the token went anywhere.
    expect(h.ownerChecks).toEqual([{ name, port: sandbox.port }]);
    expect(h.seen.length).toBeGreaterThan(0);
    for (const request of h.seen) {
      expect(request).toMatchObject({
        port: sandbox.port,
        authorization: `Bearer ${sandbox.token}`,
      });
    }
    expect(await h.provider.computer(machine(machineId)).status()).toBe("running");
  });

  it("reads frames on the correct screen without booting again", async () => {
    const h = await harness();
    const computer = h.provider.computer({ machineId: SHARED_MACHINE, screenId: "frame-screen" });
    await computer.ensureRunning();
    const before = h.seen.length;
    const checksBefore = h.ownerChecks.length;
    const callsBefore = h.msb.calls.length;
    for (let index = 0; index < 2; index += 1) {
      expect(
        await computer.frame?.({ after: "r1", maxWidth: 960 }, new AbortController().signal),
      ).toBeNull();
    }
    expect(h.seen.slice(before).map(({ pathname, screen }) => [pathname, screen])).toEqual([
      ["/v1/frame", "frame-screen"],
      ["/v1/frame", "frame-screen"],
    ]);
    expect(h.ownerChecks).toHaveLength(checksBefore);
    expect(h.msb.calls).toHaveLength(callsBefore);
  });

  it("shares one VM and one boot across the screens of a machine", async () => {
    const h = await harness();
    const name = computerContainerName(SHARED_MACHINE);
    const first = h.provider.computer({ machineId: SHARED_MACHINE, screenId: "bot-first" });
    const second = h.provider.computer({ machineId: SHARED_MACHINE, screenId: "bot-second" });
    await Promise.all([first.ensureRunning(), second.ensureRunning()]);
    expect(h.verbs("create")).toHaveLength(1);
    expect(h.verbs("image").filter((call) => call.args[1] === "inspect")).toHaveLength(1);
    expect(h.ownerChecks).toEqual([{ name, port: h.msb.sandboxes.get(name)?.port }]);
    expect(await second.status()).toBe("running");
    // Already running: a later boot from either screen creates nothing.
    await second.ensureRunning();
    expect(h.verbs("create")).toHaveLength(1);
    expect(h.verbs("start")).toEqual([]);

    const seenBefore = h.seen.length;
    await first.observe();
    await first.act([{ type: "move", x: 1, y: 2 }]);
    await second.act([{ type: "move", x: 3, y: 4 }]);
    await second.exec("echo second");
    const controller = new AbortController();
    const stream = await second.stream(controller.signal);
    controller.abort();
    await stream.body.cancel().catch(() => {});
    await first.writeFile("shared/note.txt", "from first");
    expect(await second.readFile("shared/note.txt")).toBe("from first");
    expect(await second.listFiles("shared")).toEqual([
      { name: "note.txt", kind: "file", size: 10 },
    ]);

    // Screen routes name their own screen; the shared home's routes name none.
    expect(h.seen.slice(seenBefore).map((request) => [request.pathname, request.screen])).toEqual([
      ["/v1/observe", "bot-first"],
      ["/v1/act", "bot-first"],
      ["/v1/act", "bot-second"],
      ["/v1/shell", "bot-second"],
      ["/v1/stream", "bot-second"],
      ["/v1/fs/write", undefined],
      ["/v1/fs/read", undefined],
      ["/v1/fs/list", undefined],
    ]);
    const screens = h.computers.inspect(name).screens;
    expect(screens.get("bot-first")).toMatchObject({
      actions: [[{ type: "move", x: 1, y: 2 }]],
      execs: [],
      streams: 0,
    });
    expect(screens.get("bot-second")).toMatchObject({
      actions: [[{ type: "move", x: 3, y: 4 }]],
      execs: ["echo second"],
      streams: 1,
    });

    // The machine's default screen names none at all.
    await h.provider.computer(machine(SHARED_MACHINE)).act([{ type: "move", x: 5, y: 6 }]);
    expect(h.seen.at(-1)?.pathname).toBe("/v1/act");
    expect(h.seen.at(-1)).not.toHaveProperty("screen");

    // Stopping from one screen stops the machine under every screen.
    await first.stop();
    expect(await second.status()).toBe("off");
    await expect(second.exec("ls")).rejects.toThrow("The computer is off.");

    // Another machine is a VM of its own.
    await h.provider.computer({ machineId: "m-other", screenId: "bot-first" }).ensureRunning();
    expect(h.verbs("create").map((call) => flagValues(call.args, "-n")[0])).toEqual([
      name,
      computerContainerName("m-other"),
    ]);
  });

  it("refuses machine and screen ids it can't use as they are", async () => {
    const h = await harness();
    for (const machineId of ["", "bot/create 1", "../m", "-m", "m.1", "m".repeat(41)]) {
      expect(() => h.provider.computer(machine(machineId))).toThrow(
        "A local computer needs a machine id of letters, digits, '-' or '_'.",
      );
    }
    for (const screenId of ["", "../bot", "bot one", "-bot", "b".repeat(65)]) {
      expect(() => h.provider.computer({ machineId: SHARED_MACHINE, screenId })).toThrow(
        "A computer screen needs an id of letters, digits, '-' or '_'.",
      );
    }
    expect(() =>
      h.provider.computer({ machineId: "m".repeat(40), screenId: "b".repeat(64) }),
    ).not.toThrow();
    expect(h.msb.calls).toEqual([]);
  });

  it("sizes the VM from its options", async () => {
    const h = await harness({ cpus: 4, memoryMiB: 4096, upperSizeGiB: 16 });
    await h.provider.computer(machine("m-sized")).ensureRunning();
    const args = h.verbs("create")[0]?.args ?? [];
    expect(flagValues(args, "-c")).toEqual(["4"]);
    expect(flagValues(args, "-m")).toEqual(["4096M"]);
    expect(flagValues(args, "--oci-upper-size")).toEqual(["16G"]);
  });

  it("re-derives the token and port from msb inspect after an API restart", async () => {
    const h = await harness();
    const machineId = "m-restart";
    await h.provider.computer(machine(machineId)).ensureRunning();
    const sandbox = h.msb.sandboxes.get(computerContainerName(machineId));

    const restarted = h.newProvider().computer(machine(machineId));
    const callsBefore = h.msb.calls.length;
    const result = await restarted.exec("echo again");
    expect(result.stdout).toContain("echo again");
    expect(h.msb.calls.slice(callsBefore).map((call) => call.args[0])).toEqual(["inspect"]);
    expect(h.seen.at(-1)).toMatchObject({
      port: sandbox?.port,
      authorization: `Bearer ${sandbox?.token}`,
    });
    expect(await restarted.status()).toBe("running");
  });

  it("maps sandbox states to computer states", async () => {
    const h = await harness();
    const machineId = "m-status";
    const computer = h.provider.computer(machine(machineId));
    expect(await computer.status()).toBe("off");

    const sandbox = await h.seed(machineId, { status: "Stopped" });
    for (const [status, expected] of [
      ["Stopped", "off"],
      ["Crashed", "off"],
      ["Paused", "error"],
      ["Created", "starting"],
      ["Starting", "starting"],
      ["Draining", "starting"],
      ["Exploded", "error"],
    ] as const) {
      sandbox.status = status;
      expect(await computer.status()).toBe(expected);
    }
    expect(h.seen).toEqual([]);

    // Running on a port it doesn't own: not up, and no bearer goes out.
    sandbox.status = "Running";
    h.squatted.add(sandbox.port);
    expect(await computer.status()).toBe("starting");
    expect(h.seen).toEqual([]);
    h.squatted.delete(sandbox.port);
    expect(await computer.status()).toBe("running");
    sandbox.healthy = false;
    expect(await computer.status()).toBe("starting");

    h.msb.hooks.inspect = () => fail("error: database is locked");
    expect(await computer.status()).toBe("error");
  });

  it("never sends the bearer to a port squatter and recreates once on a fresh port", {
    timeout: 15_000,
  }, async () => {
    const h = await harness();
    const taken = await h.squatter();
    h.ports.queued.push(taken);
    const machineId = "m-squat";
    const computer = h.provider.computer(machine(machineId));
    await computer.ensureRunning();

    expect(h.squatterSeen).toEqual([]);
    const creates = h.verbs("create");
    expect(creates).toHaveLength(2);
    expect(flagValues(creates[0]?.args ?? [], "-p")).toEqual([`127.0.0.1:${taken}:7070`]);
    expect(h.verbs("rm").map((call) => call.args)).toEqual([
      ["rm", "-f", "-q", computerContainerName(machineId)],
    ]);
    const sandbox = h.msb.sandboxes.get(computerContainerName(machineId));
    expect(sandbox?.port).not.toBe(taken);
    expect(await computer.status()).toBe("running");
    expect(h.squatterSeen).toEqual([]);
  });

  it("fails clearly when the fresh port is taken too", { timeout: 15_000 }, async () => {
    const h = await harness();
    h.ports.squatEvery = true;
    const error = await rejection(h.provider.computer(machine("m-squat-twice")).ensureRunning());
    expect(error?.message).toBe("The computer's port is taken by another program.");
    expect(h.verbs("create")).toHaveLength(2);
    expect(h.verbs("rm")).toHaveLength(1);
    expect(h.squatterSeen).toEqual([]);
  });

  it("verifies a found VM's port before its first request", { timeout: 15_000 }, async () => {
    const h = await harness();
    const machineId = "m-found";
    const taken = await h.squatter();
    await h.seed(machineId, { port: taken });
    const computer = h.provider.computer(machine(machineId));

    const error = await rejection(computer.exec("ls"));
    expect(error?.message).toBe("The computer's control endpoint is not available yet.");
    // Callers treat it as a gone computer and rejoin a boot, which repairs it.
    expect(isComputerGone(error)).toBe(true);
    expect(h.squatterSeen).toEqual([]);

    await computer.ensureRunning();
    expect(h.verbs("rm")).toHaveLength(1);
    expect((await computer.exec("echo fixed")).stdout).toContain("echo fixed");
    expect(h.squatterSeen).toEqual([]);
  });

  it("re-verifies the port once the VM process that owned it is gone", async () => {
    const h = await harness();
    const vmProcess: ChildProcess = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
      stdio: "ignore",
    });
    try {
      h.vm.pid = vmProcess.pid ?? process.pid;
      const computer = h.provider.computer(machine("m-vm-restart"));
      await computer.ensureRunning();
      await computer.exec("echo one");
      await computer.exec("echo two");
      expect(h.ownerChecks).toHaveLength(1);
    } finally {
      await new Promise((resolve) => {
        vmProcess.once("exit", resolve);
        vmProcess.kill("SIGKILL");
      });
    }
    h.vm.pid = process.pid;
    await h.provider.computer(machine("m-vm-restart")).exec("echo three");
    expect(h.ownerChecks).toHaveLength(2);
  });

  it("re-proves a live VM's port before trusting it again", async () => {
    const h = await harness();
    const machineId = "m-reprove";
    const computer = h.provider.computer(machine(machineId));
    await computer.ensureRunning();
    await computer.exec("echo one");
    expect(h.ownerChecks).toHaveLength(1);
    const sandbox = h.msb.sandboxes.get(computerContainerName(machineId));
    if (!sandbox) throw new Error("no sandbox was created");

    const realNow = Date.now.bind(Date);
    let later = 0;
    vi.spyOn(Date, "now").mockImplementation(() => realNow() + later);
    try {
      later = 10_000;
      await computer.exec("echo two");
      expect(h.ownerChecks).toHaveLength(2);

      // The VM lives on, but its listener died and another program has the port.
      later = 20_000;
      h.squatted.add(sandbox.port);
      const seenBefore = h.seen.length;
      const error = await rejection(computer.exec("echo three"));
      expect(error?.message).toBe("The computer's control endpoint is not available yet.");
      expect(h.seen).toHaveLength(seenBefore);
      expect(await computer.status()).toBe("starting");
      expect(h.seen).toHaveLength(seenBefore);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("proves the port again before every stream", async () => {
    const h = await harness();
    const computer = h.provider.computer(machine("m-streams"));
    await computer.ensureRunning();
    expect(h.ownerChecks).toHaveLength(1);
    for (const checks of [2, 3]) {
      const controller = new AbortController();
      const stream = await computer.stream(controller.signal);
      controller.abort();
      await stream.body.cancel().catch(() => {});
      expect(h.ownerChecks).toHaveLength(checks);
    }
  });

  it("restarts a computer that lost its port instead of replacing it", {
    timeout: 15_000,
  }, async () => {
    const h = await harness();
    const sandbox = await h.seed("m-unbound", { status: "Stopped" });
    h.msb.state.unboundStarts = 1;
    const computer = h.provider.computer(machine("m-unbound"));
    await computer.ensureRunning();
    expect(h.verbs("start")).toHaveLength(2);
    expect(h.verbs("stop")).toHaveLength(1);
    expect(h.verbs("rm")).toEqual([]);
    expect(h.verbs("create")).toEqual([]);
    expect(h.seen.at(-1)?.authorization).toBe(`Bearer ${sandbox.token}`);
    expect(await computer.status()).toBe("running");
  });

  it("keeps a computer whose port nothing else holds", { timeout: 15_000 }, async () => {
    const h = await harness();
    const name = computerContainerName("m-no-listener");
    await h.seed("m-no-listener", { status: "Stopped", port: await h.closedPort() });
    h.msb.state.unboundStarts = 2;
    const error = await rejection(h.provider.computer(machine("m-no-listener")).ensureRunning());
    expect(error?.message).toBe("The computer couldn't open its control port. Start it again.");
    expect(h.verbs("rm")).toEqual([]);
    expect(h.verbs("create")).toEqual([]);
    expect(h.msb.sandboxes.has(name)).toBe(true);
  });

  it("keeps a computer whose port can't be checked", { timeout: 15_000 }, async () => {
    const h = await harness();
    await h.seed("m-no-lsof");
    h.owner.checkable = false;
    const error = await rejection(h.provider.computer(machine("m-no-lsof")).ensureRunning());
    expect(error?.message).toBe(
      "The computer's port couldn't be checked. hush needs pgrep and lsof.",
    );
    expect(h.verbs("rm")).toEqual([]);
    expect(h.verbs("stop")).toEqual([]);
    expect(h.verbs("create")).toEqual([]);
    expect(h.seen).toEqual([]);
  });

  it("waits for the old VM to release the port before starting", async () => {
    const h = await harness();
    const sandbox = await h.seed("m-linger", { status: "Stopped", lingerChecks: 2 });
    let lingerAtStart: number | undefined;
    h.msb.hooks.start = () => {
      lingerAtStart = sandbox.lingerChecks;
      return undefined;
    };
    await h.provider.computer(machine("m-linger")).ensureRunning();
    expect(lingerAtStart).toBe(0);
    expect(h.verbs("start")).toHaveLength(1);
    expect(h.verbs("rm")).toEqual([]);
  });

  it("lets a draining computer stop before starting it", async () => {
    const h = await harness();
    const sandbox = await h.seed("m-draining", { status: "Draining", digest: "sha256:old" });
    let inspects = 0;
    h.msb.hooks.inspect = () => {
      inspects += 1;
      if (inspects >= 2) sandbox.status = "Stopped";
      return undefined;
    };
    const computer = h.provider.computer(machine("m-draining"));
    await computer.ensureRunning();
    // Stopped now, and built from an older image: replaced like any stopped one.
    expect(h.verbs("rm")).toHaveLength(1);
    expect(h.verbs("create")).toHaveLength(1);
    expect(await computer.status()).toBe("running");
  });

  it("reports a paused computer as an error and never starts it", async () => {
    const h = await harness();
    const name = computerContainerName("m-paused");
    await h.seed("m-paused", { status: "Paused" });
    const computer = h.provider.computer(machine("m-paused"));
    expect(await computer.status()).toBe("error");
    const error = await rejection(computer.ensureRunning());
    expect(error?.message).toBe(`The computer is paused. Resume it: msb resume ${name}`);
    expect(h.verbs("start")).toEqual([]);
    expect(h.verbs("rm")).toEqual([]);
  });

  it("reports an msb image failure instead of reloading the image", async () => {
    const h = await harness();
    h.msb.hooks["image inspect"] = () => fail("error: database is locked");
    const error = await rejection(h.provider.computer(machine("m-image-error")).ensureRunning());
    expect(error?.message).toBe("microsandbox is unreachable (error: database is locked)");
    expect(h.docker.calls).toEqual([]);
    expect(h.verbs("load")).toEqual([]);
    expect(h.verbs("create")).toEqual([]);
  });

  it("streams docker save into msb load when the image is missing", async () => {
    const h = await harness();
    h.msb.images.clear();
    await h.provider.computer(machine("m-load")).ensureRunning();
    expect(h.docker.calls).toEqual([["save", IMAGE]]);
    const loads = h.verbs("load");
    expect(loads).toEqual([{ args: ["load", "-q", "-t", IMAGE], stdin: IMAGE_TAR }]);
    expect(h.msb.sandboxes.get(computerContainerName("m-load"))?.digest).toBe(LOADED_DIGEST);
  });

  it("asks the operator to load the image when docker is unavailable", async () => {
    const h = await harness();
    h.msb.images.clear();
    h.docker.available = false;
    const error = await rejection(h.provider.computer(machine("m-no-docker")).ensureRunning());
    expect(error?.message).toBe(IMAGE_MISSING);
    expect(h.verbs("create")).toEqual([]);
  });

  it("refuses an image that cannot run the init handoff", async () => {
    const h = await harness();
    h.msb.images.set(IMAGE, { digest: DIGEST, entrypoint: ["/opt/hush/start.sh"] });
    const error = await rejection(h.provider.computer(machine("m-old-image")).ensureRunning());
    expect(error?.message).toBe(
      "The computer image hush/computer:local has no /usr/bin/tini. Rebuild and reload it: " +
        "docker build -t hush/computer:local infra/computer && docker save hush/computer:local | msb load",
    );
    expect(h.verbs("create")).toEqual([]);
  });

  it("replaces a stopped computer built from an older image, never a running one", async () => {
    const h = await harness();
    await h.seed("m-stale", { status: "Stopped", digest: "sha256:old" });
    await h.provider.computer(machine("m-stale")).ensureRunning();
    expect(h.verbs("rm").map((call) => call.args.at(-1))).toEqual([
      computerContainerName("m-stale"),
    ]);
    expect(h.verbs("create")).toHaveLength(1);
    expect(h.msb.sandboxes.get(computerContainerName("m-stale"))?.digest).toBe(DIGEST);

    await h.seed("m-busy", { digest: "sha256:old" });
    await h.provider.computer(machine("m-busy")).ensureRunning();
    expect(h.verbs("rm")).toHaveLength(1);
    expect(h.verbs("create")).toHaveLength(1);
    expect(h.verbs("start")).toEqual([]);
  });

  it("starts a stopped or crashed computer with its persisted token", async () => {
    const h = await harness();
    const sandbox = await h.seed("m-crashed", { status: "Crashed" });
    const computer = h.provider.computer(machine("m-crashed"));
    await computer.ensureRunning();
    expect(h.verbs("start").map((call) => call.args)).toEqual([
      ["start", "-q", computerContainerName("m-crashed")],
    ]);
    expect(h.verbs("create")).toEqual([]);
    expect(h.seen.at(-1)?.authorization).toBe(`Bearer ${sandbox.token}`);
    expect(await computer.status()).toBe("running");
  });

  it("fails fast when the VM stops during boot", async () => {
    const h = await harness();
    h.msb.state.crashOnBoot = true;
    const startedAt = Date.now();
    const error = await rejection(h.provider.computer(machine("m-crash")).ensureRunning());
    expect(error?.message).toBe(
      `The computer stopped during boot. See: msb logs ${computerContainerName("m-crash")}`,
    );
    expect(Date.now() - startedAt).toBeLessThan(3_000);
    expect(h.seen).toEqual([]);
  });

  it("stops gracefully, forces a stop that hangs, and ignores a missing computer", async () => {
    const h = await harness();
    const name = computerContainerName("m-stop");
    const computer = h.provider.computer(machine("m-stop"));
    await computer.stop();
    expect(h.verbs("stop").map((call) => call.args)).toEqual([["stop", "-q", name]]);

    const sandbox = await h.seed("m-stop");
    await computer.stop();
    expect(sandbox.status).toBe("Stopped");
    await computer.stop();
    expect(h.verbs("stop")).toHaveLength(3);

    sandbox.status = "Running";
    h.msb.hooks.stop = (call) =>
      call.args.includes("--force") ? undefined : { exitCode: null, stdout: "", stderr: "" };
    await computer.stop();
    expect(
      h
        .verbs("stop")
        .slice(3)
        .map((call) => call.args),
    ).toEqual([
      ["stop", "-q", name],
      ["stop", "-q", "--force", name],
    ]);
    expect(sandbox.status).toBe("Stopped");
    expect(await computer.status()).toBe("off");
  });

  it("shares one in-flight boot and boots again after it settles", async () => {
    const h = await harness();
    const computer = h.provider.computer(machine("m-shared"));
    await Promise.all([computer.ensureRunning(), computer.ensureRunning()]);
    expect(h.verbs("create")).toHaveLength(1);
    await computer.stop();
    expect(await computer.status()).toBe("off");
    await expect(computer.exec("ls")).rejects.toThrow("The computer is off.");
    await computer.ensureRunning();
    expect(h.verbs("create")).toHaveLength(1);
    expect(h.verbs("start")).toHaveLength(1);
    expect(await computer.status()).toBe("running");
  });

  it("never touches a sandbox hush didn't create", async () => {
    const h = await harness();
    await h.seed("m-foreign", { status: "Stopped", digest: "sha256:old", labels: {} });
    const error = await rejection(h.provider.computer(machine("m-foreign")).ensureRunning());
    expect(error?.message).toBe(
      `A sandbox named ${computerContainerName("m-foreign")} exists that hush didn't create. Remove or rename it.`,
    );
    expect(h.verbs("rm")).toEqual([]);
    expect(h.verbs("start")).toEqual([]);
  });

  it("redacts tokens from msb errors and bounds their detail", async () => {
    const h = await harness();
    const computer = h.provider.computer(machine("m-redact"));
    await computer.ensureRunning();
    const token = h.msb.sandboxes.get(computerContainerName("m-redact"))?.token ?? "";
    h.msb.hooks.inspect = () =>
      fail(`error: database is locked near ${token} ${"x".repeat(1_000)}`);
    const error = await rejection(computer.ensureRunning());
    expect(error?.message).toMatch(
      /^microsandbox is unreachable \(error: database is locked near \[redacted\] x+\)$/,
    );
    expect(error?.message).not.toContain(token);
    expect(error?.message.length).toBeLessThan(360);
  });
});

describe("microsandbox computer default msb runner", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("runs msb without a shell on the local backend, scrubbing cloud keys and stray tokens", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "hush-msb-bin-"));
    try {
      const log = path.join(dir, "calls.log");
      const msbPath = path.join(dir, "msb");
      await writeFile(
        msbPath,
        [
          "#!/bin/sh",
          `printf 'argv=%s\\n' "$*" >> '${log}'`,
          `printf 'backend=%s key=%s token=%s\\n' "$MSB_BACKEND" "$MSB_API_KEY" "$HUSH_CONTROL_TOKEN" >> '${log}'`,
          'echo "error: sandbox not found: $2" >&2',
          "exit 1",
          "",
        ].join("\n"),
      );
      await chmod(msbPath, 0o700);
      vi.stubEnv("MSB_API_KEY", "msb-cloud-key-test");
      vi.stubEnv("HUSH_CONTROL_TOKEN", "stray-token-test");
      const provider = createMicrosandboxComputerProvider({
        image: IMAGE,
        dataDir: dir,
        msbPath,
      });
      const name = computerContainerName("m-default");
      expect(await provider.computer(machine("m-default")).status()).toBe("off");
      expect(await readFile(log, "utf8")).toBe(
        `argv=inspect ${name} --format json\nbackend=local key= token=\n`,
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("reports an msb that cannot run as an error state", async () => {
    const provider = createMicrosandboxComputerProvider({
      image: IMAGE,
      dataDir: tmpdir(),
      msbPath: path.join(tmpdir(), "hush-no-such-msb", "msb"),
    });
    expect(await provider.computer(machine("m-missing-msb")).status()).toBe("error");
  });
});

// Opt-in run against the real msb on this machine (Apple silicon or Linux
// KVM, image loaded); the offline default never spawns msb.
const MSB_SUITE_TIMEOUT_MS = 600_000;

describe.skipIf(process.env.HUSH_MSB_TESTS !== "1")(
  "microsandbox computer (HUSH_MSB_TESTS=1)",
  () => {
    const machineId = `conformance-${Date.now().toString(36)}`;
    const image = process.env.HUSH_COMPUTER_IMAGE ?? IMAGE;
    const msbPath =
      process.env.HUSH_MSB_PATH ?? path.join(homedir(), ".microsandbox", "bin", "msb");

    describeComputerConformance(
      "microsandbox provider",
      async () => {
        const dataDir = await mkdtemp(path.join(tmpdir(), "hush-msb-live-"));
        const provider = createMicrosandboxComputerProvider({ image, dataDir, msbPath });
        const otherMachineId = `${machineId}-elsewhere`;
        /** Stops a machine and removes its VM; a missing one is fine. */
        const removeMachine = async (id: string): Promise<void> => {
          await provider
            .computer(machine(id))
            .stop()
            .catch(() => {});
          await promisify(execFile)(msbPath, ["rm", "-f", "-q", computerContainerName(id)], {
            env: { ...process.env, MSB_BACKEND: "local" },
          }).catch(() => {});
        };
        return {
          provider,
          machineId,
          screenId: "screen-one",
          otherScreenId: "screen-two",
          otherMachineId,
          cleanup: async () => {
            await removeMachine(machineId);
            await removeMachine(otherMachineId);
            await rm(dataDir, { recursive: true, force: true });
          },
        };
      },
      { timeoutMs: MSB_SUITE_TIMEOUT_MS },
    );
  },
);
