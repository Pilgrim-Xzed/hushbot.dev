import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ComputerAction, ScreenRef } from "@hush/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { describeComputerConformance } from "./computer-conformance.test.js";
import { computerContainerName, createDockerComputerProvider } from "./docker-computer.js";
import { createFakeComputerProvider } from "./fake-computer.js";

const IMAGE = "hush/computer:local";
const IMAGE_ID = `sha256:${"d0c4e7".padEnd(64, "0")}`;
/** A machine id shaped like the ones hush derives for an owner's shared machine. */
const SHARED_MACHINE = `m${"5ca1ab1e".repeat(4)}`;
const GiB = 1024 ** 3;
const TOKEN_ENV_PREFIX = "HUSH_CONTROL_TOKEN=";

interface FakeContainer {
  id: string;
  name: string;
  status: "created" | "running" | "exited";
  env: string[];
  labels: Record<string, string>;
  hostConfig: Record<string, unknown>;
  /** Host port of its control server while it runs; a restart publishes a new one. */
  port?: number;
}

interface SeenRequest {
  container: string;
  pathname: string;
  /** The screen the request named, from its body or the stream's query; absent when none. */
  screen?: unknown;
}

function respondJson(res: ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(payload));
}

function respondEmpty(res: ServerResponse, status: number): void {
  res.writeHead(status);
  res.end();
}

async function readRequestBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

async function listen(server: Server, target: string | number): Promise<void> {
  await new Promise<void>((resolve) => {
    if (typeof target === "string") server.listen(target, resolve);
    else server.listen(target, "127.0.0.1", resolve);
  });
}

/**
 * The Docker Engine API on a unix socket, as much of it as the provider uses,
 * and per running container a loopback control server that serves the fake
 * computer's screens.
 */
async function startHarness() {
  // The provider reads DOCKER_HOST once, as it is built; it would win over the harness's socket.
  vi.stubEnv("DOCKER_HOST", "");
  const computers = createFakeComputerProvider();
  const dataDir = await mkdtemp(path.join(tmpdir(), "hush-docker-test-"));
  const socketDir = await mkdtemp(path.join(tmpdir(), "hush-dockerd-"));
  const socketPath = path.join(socketDir, "docker.sock");
  const containers = new Map<string, FakeContainer>();
  const engineCalls: string[] = [];
  const creates: Array<{ name: string; options: Record<string, unknown> }> = [];
  const seen: SeenRequest[] = [];
  const servers: Server[] = [];
  /** ncpu: the daemon's CPU count, as /info reports it. */
  const engine = { ncpu: 16 };

  const find = (ref: string): FakeContainer | undefined =>
    containers.get(ref) ?? [...containers.values()].find((container) => container.id === ref);

  function inspectInfo(container: FakeContainer) {
    const running = container.status === "running" && container.port !== undefined;
    return {
      Id: container.id,
      Name: `/${container.name}`,
      Image: IMAGE_ID,
      State: { Status: container.status, ExitCode: 0 },
      Config: { Image: IMAGE, Env: container.env, Labels: container.labels },
      HostConfig: container.hostConfig,
      NetworkSettings: {
        Ports: running
          ? { "7070/tcp": [{ HostIp: "127.0.0.1", HostPort: String(container.port) }] }
          : {},
      },
    };
  }

  async function control(
    container: FakeContainer,
    port: number,
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    // A stopped container, or one restarted onto another port, listens here no more.
    if (container.status !== "running" || container.port !== port) {
      req.socket.destroy();
      return;
    }
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const text = req.method === "POST" ? await readRequestBody(req) : "";
    const body = JSON.parse(text === "" ? "{}" : text) as {
      screen?: unknown;
      command?: string;
      maxWidth?: number;
      actions?: ComputerAction[];
      path?: string;
      content?: string;
    };
    const screen =
      url.pathname === "/v1/stream" || url.pathname === "/v1/frame"
        ? (url.searchParams.get("screen") ?? undefined)
        : body.screen;
    const token = container.env
      .find((entry) => entry.startsWith(TOKEN_ENV_PREFIX))
      ?.slice(TOKEN_ENV_PREFIX.length);
    if (req.headers.authorization !== `Bearer ${token}`) {
      respondJson(res, 401, { error: "unauthorized" });
      return;
    }
    if (url.pathname === "/healthz") {
      respondJson(res, 200, { ok: true });
      return;
    }
    seen.push({
      container: container.name,
      pathname: url.pathname,
      ...(screen === undefined ? {} : { screen }),
    });
    const computer = computers.computer({
      machineId: container.name,
      screenId: typeof screen === "string" ? screen : null,
    });
    await computer.ensureRunning();
    try {
      switch (url.pathname) {
        case "/v1/frame":
          res.writeHead(204);
          res.end();
          return;
        case "/v1/stream": {
          const live = await computer.stream(new AbortController().signal);
          res.writeHead(200, { "content-type": live.contentType });
          res.on("error", () => {});
          const reader = live.body.getReader();
          res.on("close", () => void reader.cancel().catch(() => {}));
          const first = await reader.read();
          if (first.value) res.write(Buffer.from(first.value));
          return;
        }
        case "/v1/shell":
          respondJson(res, 200, await computer.exec(body.command ?? ""));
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
      }
    } catch (error) {
      respondJson(res, 400, { error: error instanceof Error ? error.message : "request failed" });
    }
  }

  /** Starts the container, publishing its control port on a fresh loopback port. */
  async function start(container: FakeContainer): Promise<void> {
    let port = 0;
    const server = createServer((req, res) => {
      void control(container, port, req, res);
    });
    servers.push(server);
    await listen(server, 0);
    port = (server.address() as AddressInfo).port;
    container.port = port;
    container.status = "running";
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://docker");
    engineCalls.push(`${req.method} ${url.pathname}`);
    const text = req.method === "POST" ? await readRequestBody(req) : "";
    if (req.method === "GET" && url.pathname === "/info") {
      respondJson(res, 200, { NCPU: engine.ncpu });
      return;
    }
    const image = /^\/images\/(.+)\/json$/.exec(url.pathname);
    if (req.method === "GET" && image) {
      if (image[1] === IMAGE) respondJson(res, 200, { Id: IMAGE_ID });
      else respondJson(res, 404, { message: `No such image: ${image[1]}` });
      return;
    }
    if (req.method === "POST" && url.pathname === "/containers/create") {
      const name = url.searchParams.get("name") ?? "";
      if (containers.has(name)) {
        respondJson(res, 409, { message: `Conflict. The container name "/${name}" is in use.` });
        return;
      }
      const options = JSON.parse(text) as Record<string, unknown>;
      creates.push({ name, options });
      const container: FakeContainer = {
        id: String(containers.size + 1).padStart(64, "c"),
        name,
        status: "created",
        env: (options.Env as string[] | undefined) ?? [],
        labels: (options.Labels as Record<string, string> | undefined) ?? {},
        hostConfig: (options.HostConfig as Record<string, unknown> | undefined) ?? {},
      };
      containers.set(name, container);
      respondJson(res, 201, { Id: container.id, Warnings: [] });
      return;
    }
    const route = /^\/containers\/([^/]+)(?:\/(json|start|stop))?$/.exec(url.pathname);
    const container = route ? find(decodeURIComponent(route[1] ?? "")) : undefined;
    if (!route || !container) {
      respondJson(res, 404, { message: "No such container" });
      return;
    }
    switch (`${req.method} ${route[2] ?? ""}`) {
      case "GET json":
        respondJson(res, 200, inspectInfo(container));
        return;
      case "POST start":
        if (container.status === "running") {
          respondEmpty(res, 304);
          return;
        }
        await start(container);
        respondEmpty(res, 204);
        return;
      case "POST stop":
        if (container.status !== "running") {
          respondEmpty(res, 304);
          return;
        }
        container.status = "exited";
        delete container.port;
        respondEmpty(res, 204);
        return;
      case "DELETE ":
        containers.delete(container.name);
        respondEmpty(res, 204);
        return;
      default:
        respondJson(res, 404, { message: "page not found" });
    }
  }

  const daemon = createServer((req, res) => {
    void handle(req, res);
  });
  servers.push(daemon);
  await listen(daemon, socketPath);

  return {
    computers,
    containers,
    creates,
    engine,
    engineCalls,
    seen,
    dataDir,
    provider: createDockerComputerProvider({ image: IMAGE, dataDir, socketPath }),
    calls: (verb: string) => engineCalls.filter((call) => call.startsWith(`${verb} `)),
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
      await rm(socketDir, { recursive: true, force: true });
    },
  };
}
type Harness = Awaited<ReturnType<typeof startHarness>>;

/** A machine's default screen. */
const machine = (machineId: string): ScreenRef => ({ machineId, screenId: null });

const harnesses: Harness[] = [];
async function harness(): Promise<Harness> {
  const started = await startHarness();
  harnesses.push(started);
  return started;
}

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(harnesses.splice(0).map((started) => started.cleanup()));
});

describeComputerConformance("docker computer (stubbed engine)", async () => {
  const started = await startHarness();
  return {
    provider: started.provider,
    machineId: "m-docker-conformance",
    screenId: "screen-one",
    otherScreenId: "screen-two",
    otherMachineId: "m-docker-elsewhere",
    // The stub's control server serves each container's screens from the fake computer.
    screens: (machineId) => started.computers.inspect(computerContainerName(machineId)).screens,
    cleanup: started.cleanup,
  };
});

describe("docker computer provider", () => {
  it("names the container, label and home after the machine and sizes it for several screens", async () => {
    const h = await harness();
    expect(h.provider.kind).toBe("docker");
    // A home from the one-container-per-bot layout is the owner's data: never touched.
    const oldHome = path.join(h.dataDir, "homes", "3f2a6c1e-8b4d-4e2f-9a7c-1d5e8f0b2c4a");
    await mkdir(oldHome, { recursive: true });
    await writeFile(path.join(oldHome, "notes.txt"), "kept");

    const computer = h.provider.computer({ machineId: SHARED_MACHINE, screenId: "bot-create" });
    await computer.ensureRunning();
    expect(await computer.status()).toBe("running");

    const name = computerContainerName(SHARED_MACHINE);
    expect(name).toBe(`hush-computer-${SHARED_MACHINE}`);
    expect(h.creates.map((create) => create.name)).toEqual([name]);
    const options = h.creates[0]?.options ?? {};
    const homePath = path.join(h.dataDir, "homes", SHARED_MACHINE);
    expect(options).toMatchObject({
      Image: IMAGE,
      Labels: { "hush.managed": "true", "hush.machineId": SHARED_MACHINE },
      ExposedPorts: { "7070/tcp": {} },
      HostConfig: {
        Binds: [`${homePath}:/home/hush`],
        PortBindings: { "7070/tcp": [{ HostIp: "127.0.0.1", HostPort: "0" }] },
        CapDrop: ["ALL"],
        SecurityOpt: ["no-new-privileges"],
        Init: true,
        // Room for several screens, each with a browser of its own.
        Memory: 8 * GiB,
        MemorySwap: 8 * GiB,
        ShmSize: 2 * GiB,
        NanoCpus: 4_000_000_000,
        PidsLimit: 8192,
        RestartPolicy: { Name: "no" },
      },
    });
    expect(options.Env).toEqual([expect.stringMatching(/^HUSH_CONTROL_TOKEN=[0-9a-f]{32}$/)]);
    expect((await stat(homePath)).mode & 0o777).toBe(0o700);
    expect(await readFile(path.join(oldHome, "notes.txt"), "utf8")).toBe("kept");
  });

  it("never asks Docker for more CPUs than the daemon has", async () => {
    const h = await harness();
    h.engine.ncpu = 2;
    await h.provider.computer(machine("m-small-host")).ensureRunning();
    expect(h.creates[0]?.options.HostConfig).toMatchObject({ NanoCpus: 2_000_000_000 });
  });

  it("reads frames on the correct screen without booting again", async () => {
    const h = await harness();
    const computer = h.provider.computer({ machineId: SHARED_MACHINE, screenId: "frame-screen" });
    await computer.ensureRunning();
    const before = h.seen.length;
    for (let index = 0; index < 2; index += 1) {
      expect(
        await computer.frame?.({ after: "r1", maxWidth: 960 }, new AbortController().signal),
      ).toBeNull();
    }
    expect(h.seen.slice(before).map(({ pathname, screen }) => [pathname, screen])).toEqual([
      ["/v1/frame", "frame-screen"],
      ["/v1/frame", "frame-screen"],
    ]);
    expect(h.calls("POST").filter((call) => call.endsWith("/start"))).toHaveLength(1);
  });

  it("shares one container and one boot across the screens of a machine", async () => {
    const h = await harness();
    const name = computerContainerName(SHARED_MACHINE);
    const first = h.provider.computer({ machineId: SHARED_MACHINE, screenId: "bot-first" });
    const second = h.provider.computer({ machineId: SHARED_MACHINE, screenId: "bot-second" });
    await Promise.all([first.ensureRunning(), second.ensureRunning()]);
    expect(h.calls("POST").filter((call) => call.endsWith("/create"))).toHaveLength(1);
    expect(h.calls("POST").filter((call) => call.endsWith("/start"))).toHaveLength(1);
    expect(await second.status()).toBe("running");
    // Already running: a later boot from either screen starts nothing.
    await second.ensureRunning();
    expect(h.calls("POST").filter((call) => call.endsWith("/start"))).toHaveLength(1);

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
    expect(h.seen.map((request) => [request.container, request.pathname, request.screen])).toEqual([
      [name, "/v1/observe", "bot-first"],
      [name, "/v1/act", "bot-first"],
      [name, "/v1/act", "bot-second"],
      [name, "/v1/shell", "bot-second"],
      [name, "/v1/stream", "bot-second"],
      [name, "/v1/fs/write", undefined],
      [name, "/v1/fs/read", undefined],
      [name, "/v1/fs/list", undefined],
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

    // Stopping from one screen stops the machine under every screen; a boot
    // from another brings the same container back.
    await first.stop();
    expect(await second.status()).toBe("off");
    await expect(second.exec("ls")).rejects.toThrow("not available yet");
    await second.ensureRunning();
    expect(await first.status()).toBe("running");
    expect(await first.readFile("shared/note.txt")).toBe("from first");
    expect(h.creates).toHaveLength(1);

    // Another machine is a container of its own.
    await h.provider.computer({ machineId: "m-other", screenId: "bot-first" }).ensureRunning();
    expect(h.creates.map((create) => create.name)).toEqual([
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
    expect(h.engineCalls).toEqual([]);
  });
});
