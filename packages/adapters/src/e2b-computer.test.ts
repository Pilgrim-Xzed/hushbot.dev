import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { BootProgress } from "@hush/contracts";
import { BootProgressSchema } from "@hush/contracts";
import type {
  Computer,
  ComputerAction,
  ComputerProvider,
  EgressRoute,
  ScreenRef,
} from "@hush/core";
import { botScreen } from "@hush/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { describeComputerConformance } from "./computer-conformance.test.js";
import type { ComputerEgress } from "./computer-control-client.js";
import { EGRESS_UNROUTED_MESSAGE } from "./computer-control-client.js";
import type { E2bSandboxApi, E2bSandboxHandle } from "./e2b-computer.js";
import { createE2bComputerProvider } from "./e2b-computer.js";
import type { FakeComputerInspection } from "./fake-computer.js";
import { createFakeComputerProvider } from "./fake-computer.js";

const API_KEY = "e2b_test_api_key_0000";
const CONTROL_SECRET = "e2b-control-test-secret";
const TEMPLATE = "hush-computer";
const DOMAIN = "e2b.test";
const START_COMMAND = "/opt/hush/start.sh";
const DEFAULT_TIMEOUT_MS = 30 * 60_000;
const SESSION_EXTEND_EVERY_MS = 5 * 60_000;
const EGRESS: ComputerEgress = {
  host: "203.0.113.10",
  port: 443,
  fingerprint: "0123456789abcdef".repeat(4),
  secret: "test-egress-secret",
};
// The egress proxy's test vector: the password of "machine-1" under EGRESS.secret.
const MACHINE_1_EGRESS_PASSWORD =
  "bbde7fe8acb9b2f98ced9a745db7c32c8eb2c96ffffa173696e02a74fa75068a";

function expectedToken(machineId: string): string {
  return createHmac("sha256", CONTROL_SECRET).update(machineId).digest("hex");
}

function expectedEgressPassword(machineId: string, secret = EGRESS.secret): string {
  return createHmac("sha256", secret).update(`hush-egress-v1:${machineId}`).digest("hex");
}

/** The routes table a machine's control server should get for these screens. */
function egressRoutesBody(routes: EgressRoute[], secret = EGRESS.secret) {
  return {
    routes: routes.map(({ screenId, linkId }) => ({
      screen: screenId,
      username: `link:${linkId}`,
      password: createHmac("sha256", secret)
        .update(`hush-relay-sandbox-v1:${linkId}`)
        .digest("hex"),
    })),
  };
}

/** The login a machine's control server should get from the egress settings. */
function egressLogin(machineId: string, egress: ComputerEgress = EGRESS) {
  return {
    host: egress.host,
    port: egress.port,
    fingerprint: egress.fingerprint,
    username: machineId,
    password: expectedEgressPassword(machineId, egress.secret),
  };
}

/** A bot's screen on a machine; the lifecycle tests do not care which. */
function screenOn(machineId: string, screenId: string | null = "bot-1"): ScreenRef {
  return { machineId, screenId };
}

/** Lets a swallowed rejection land before the next call. */
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

/** A progress payload as the step list the pane renders, validated as the contract. */
function progressOf(progress: BootProgress): { ids: string[]; active: number } {
  const parsed = BootProgressSchema.parse(progress);
  return { ids: parsed.steps.map((step) => step.id), active: parsed.active };
}

/**
 * Stand-in for the "e2b" SDK, used only by the default-seam tests at the end
 * of this file. Offline runs never load the real vendor module.
 */
const sdk = vi.hoisted(() => {
  interface SdkRow {
    sandboxId: string;
    state: string;
    metadata: Record<string, string>;
  }
  const calls = {
    creates: [] as Array<{ template: string; opts: Record<string, unknown> }>,
    connects: [] as Array<{ sandboxId: string; opts: Record<string, unknown> }>,
    lists: [] as Array<Record<string, unknown>>,
    runs: [] as Array<{ cmd: string; opts: Record<string, unknown> }>,
    disconnects: 0,
    pauses: [] as string[],
    kills: [] as Array<{ sandboxId: string; opts: Record<string, unknown> }>,
    timeouts: [] as Array<{ sandboxId: string; ms: number }>,
  };
  const state = {
    rows: [] as SdkRow[],
    /** Fails every call. */
    failure: undefined as Error | undefined,
    /** Fails only create. */
    createFailure: undefined as Error | undefined,
  };
  class SandboxError extends Error {
    statusCode?: number;
    constructor(message?: string, statusCode?: number) {
      super(message);
      this.statusCode = statusCode;
    }
  }
  class AuthenticationError extends Error {}
  class RateLimitError extends SandboxError {}
  class Sandbox {
    readonly sandboxDomain = "e2b.test";
    readonly trafficAccessToken: string;
    readonly commands = {
      run: async (cmd: string, opts: Record<string, unknown>) => {
        calls.runs.push({ cmd, opts });
        return {
          disconnect: async () => {
            calls.disconnects += 1;
          },
        };
      },
    };
    constructor(readonly sandboxId: string) {
      this.trafficAccessToken = `traffic-${sandboxId}`;
    }
    static async create(template: string, opts: Record<string, unknown>): Promise<Sandbox> {
      calls.creates.push({ template, opts });
      const failure = state.createFailure ?? state.failure;
      if (failure) throw failure;
      return new Sandbox("sdk-1");
    }
    static async connect(sandboxId: string, opts: Record<string, unknown>): Promise<Sandbox> {
      calls.connects.push({ sandboxId, opts });
      if (state.failure) throw state.failure;
      return new Sandbox(sandboxId);
    }
    static async kill(sandboxId: string, opts: Record<string, unknown>): Promise<boolean> {
      calls.kills.push({ sandboxId, opts });
      if (state.failure) throw state.failure;
      return true;
    }
    static list(opts: Record<string, unknown>) {
      calls.lists.push(opts);
      return {
        nextItems: async (): Promise<SdkRow[]> => {
          if (state.failure) throw state.failure;
          return state.rows;
        },
      };
    }
    async pause(): Promise<boolean> {
      calls.pauses.push(this.sandboxId);
      return true;
    }
    async kill(): Promise<boolean> {
      return true;
    }
    async setTimeout(ms: number): Promise<void> {
      calls.timeouts.push({ sandboxId: this.sandboxId, ms });
      if (state.failure) throw state.failure;
    }
  }
  return {
    calls,
    state,
    errors: { SandboxError, AuthenticationError, RateLimitError },
    module: { Sandbox, SandboxError, AuthenticationError, RateLimitError },
  };
});

vi.mock("e2b", () => sdk.module);

async function readRequestBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

function respondJson(res: ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(payload));
}

async function listen(server: Server): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as AddressInfo).port;
}

function closeServer(server: Server): Promise<void> {
  server.closeAllConnections();
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

interface FakeSandbox {
  sandboxId: string;
  sandboxDomain: string;
  metadata: Record<string, string>;
  state: "running" | "paused";
  trafficToken: string;
  /** The desktop and its control server are up; memory survives a pause. */
  booted: boolean;
  /** HUSH_CONTROL_TOKEN the running control server checks. */
  controlToken?: string;
  /** The egress login the running control server holds in memory. */
  egress?: unknown;
  /** The routes table the running control server holds in memory. */
  routes?: unknown;
  /** Forces every control request to fail with this response. */
  failure?: { status: number; body: string };
}

/** In-memory E2B control plane: create/connect/list plus handle commands. */
function createFakeE2b() {
  const sandboxes: FakeSandbox[] = [];
  const creates: Array<{ template: string; metadata: Record<string, string>; timeoutMs: number }> =
    [];
  const connects: Array<{ sandboxId: string; timeoutMs: number }> = [];
  const starts: Array<{ sandboxId: string; cmd: string; envs: Record<string, string> }> = [];
  const pauses: string[] = [];
  const kills: string[] = [];
  const extensions: Array<{ sandboxId: string; timeoutMs: number; failed?: true }> = [];
  const egressPosts: Array<{ sandboxId: string; body: unknown }> = [];
  const routesPosts: Array<{ sandboxId: string; body: unknown }> = [];
  const computers = createFakeComputerProvider();
  const counters = { lists: 0 };
  const control: {
    failure?: Error;
    /** How every control server answers POST /v1/egress, instead of taking the login. */
    egressReply?: { status: number; body: string };
    /** How every control server answers POST /v1/egress/routes, instead of taking them. */
    routesReply?: { status: number; body: string };
    /** Runs as soon as a desktop's new control server is up, before the start returns. */
    onStart?: () => void;
    /** Fails the next session extension only. */
    extendFailure?: Error;
  } = {};
  let nextId = 1;

  function seed(input: Partial<FakeSandbox> & { metadata: Record<string, string> }): FakeSandbox {
    const sandboxId = input.sandboxId ?? `sbx-${nextId++}`;
    const sandbox: FakeSandbox = {
      sandboxId,
      sandboxDomain: DOMAIN,
      state: "running",
      trafficToken: `traffic-${sandboxId}`,
      booted: false,
      ...input,
    };
    sandboxes.push(sandbox);
    return sandbox;
  }

  function find(sandboxId: string): FakeSandbox | undefined {
    return sandboxes.find((candidate) => candidate.sandboxId === sandboxId);
  }

  function handleFor(sandbox: FakeSandbox): E2bSandboxHandle {
    return {
      sandboxId: sandbox.sandboxId,
      sandboxDomain: sandbox.sandboxDomain,
      trafficAccessToken: sandbox.trafficToken,
      async runBackground(cmd, envs) {
        if (control.failure) throw control.failure;
        starts.push({ sandboxId: sandbox.sandboxId, cmd, envs: { ...envs } });
        if (cmd === START_COMMAND) {
          sandbox.booted = true;
          sandbox.controlToken = envs.HUSH_CONTROL_TOKEN;
          delete sandbox.egress;
          delete sandbox.routes;
          control.onStart?.();
        }
      },
      async pause() {
        if (control.failure) throw control.failure;
        pauses.push(sandbox.sandboxId);
        sandbox.state = "paused";
      },
      async kill() {
        sandboxes.splice(sandboxes.indexOf(sandbox), 1);
      },
      async setTimeout(timeoutMs) {
        if (control.extendFailure) {
          const failure = control.extendFailure;
          control.extendFailure = undefined;
          extensions.push({ sandboxId: sandbox.sandboxId, timeoutMs, failed: true });
          throw failure;
        }
        extensions.push({ sandboxId: sandbox.sandboxId, timeoutMs });
      },
    };
  }

  const api: E2bSandboxApi = {
    async create({ template, metadata, timeoutMs }) {
      if (control.failure) throw control.failure;
      creates.push({ template, metadata: { ...metadata }, timeoutMs });
      return handleFor(seed({ metadata: { ...metadata } }));
    },
    async connect(sandboxId, { timeoutMs }) {
      if (control.failure) throw control.failure;
      connects.push({ sandboxId, timeoutMs });
      const sandbox = find(sandboxId);
      if (!sandbox) throw new Error(`Paused sandbox ${sandboxId} not found`);
      sandbox.state = "running";
      return handleFor(sandbox);
    },
    async kill(sandboxId) {
      if (control.failure) throw control.failure;
      kills.push(sandboxId);
      // Paused or running, the sandbox is gone as it is: never resumed first.
      const sandbox = find(sandboxId);
      if (sandbox) sandboxes.splice(sandboxes.indexOf(sandbox), 1);
    },
    async findByMetadata(metadata) {
      counters.lists += 1;
      if (control.failure) throw control.failure;
      const row = sandboxes.find((candidate) =>
        Object.entries(metadata).every(([key, value]) => candidate.metadata[key] === value),
      );
      return row ? { sandboxId: row.sandboxId, state: row.state } : undefined;
    },
  };

  return {
    api,
    sandboxes,
    creates,
    connects,
    starts,
    pauses,
    kills,
    extensions,
    egressPosts,
    routesPosts,
    computers,
    counters,
    control,
    seed,
    find,
  };
}
type FakeE2b = ReturnType<typeof createFakeE2b>;

/** What reached each screen of a machine's sandbox, as its control server saw it. */
function screensOf(fake: FakeE2b, machineId: string): FakeComputerInspection["screens"] {
  const sandbox = fake.sandboxes.find(
    (candidate) => candidate.metadata.hushMachineId === machineId,
  );
  return sandbox ? fake.computers.inspect(sandbox.sandboxId).screens : new Map();
}

interface SeenRequest {
  url: string;
  search: string;
  pathname: string;
  sandboxId: string | undefined;
  authorization: string | null;
  traffic: string | null;
  /** The screen the request named, in its JSON body or its query; undefined when none. */
  screen: string | undefined;
  /** The body's `unattended` flag as sent; undefined when absent. */
  unattended: unknown;
  /** The signal the request was sent with, which bounds it. */
  signal: AbortSignal | null | undefined;
}

/** A JSON object body, as the control server reads one. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The screen a control request names, the way the control server reads it. */
function screenOf(url: URL, body: unknown): string | undefined {
  if (url.pathname === "/v1/stream" || url.pathname === "/v1/frame") {
    return url.searchParams.get("screen") ?? undefined;
  }
  if (body && typeof body === "object" && "screen" in body) return String(body.screen);
  return undefined;
}

/**
 * In-process stand-in for E2B's proxy plus every sandbox's control server:
 * a paused or missing sandbox is unreachable, a sandbox whose desktop is not
 * up answers 502, and requests need the traffic token and the bearer token.
 * Like the control server, each request reaches the screen it names (the
 * default one when it names none) on the sandbox's one machine.
 */
async function startControlStub(fake: FakeE2b) {
  const server = createServer(async (req, res) => {
    const sandbox = fake.find(String(req.headers["x-fake-sandbox"] ?? ""));
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const pathname = url.pathname;
    if (!sandbox?.booted) {
      respondJson(res, 502, { error: "nothing listens on 7070" });
      return;
    }
    if (req.headers["e2b-traffic-access-token"] !== sandbox.trafficToken) {
      respondJson(res, 403, { error: "missing traffic token" });
      return;
    }
    if (req.headers.authorization !== `Bearer ${sandbox.controlToken}`) {
      respondJson(res, 401, { error: "unauthorized" });
      return;
    }
    if (sandbox.failure) {
      res.writeHead(sandbox.failure.status, { "content-type": "text/plain" });
      res.end(sandbox.failure.body);
      return;
    }
    const text = req.method === "POST" ? await readRequestBody(req) : "";
    const body = JSON.parse(text === "" ? "{}" : text) as {
      command?: string;
      timeoutMs?: number;
      maxWidth?: number;
      format?: "png" | "jpeg";
      settleMs?: number;
      actions?: ComputerAction[];
      path?: string;
      content?: string;
    };
    if (req.method === "POST" && pathname === "/v1/egress") {
      fake.egressPosts.push({ sandboxId: sandbox.sandboxId, body });
      const reply = fake.control.egressReply;
      if (reply) {
        res.writeHead(reply.status, { "content-type": "application/json" });
        res.end(reply.body);
        return;
      }
      sandbox.egress = body;
      respondJson(res, 200, { ok: true });
      return;
    }
    if (req.method === "POST" && pathname === "/v1/egress/routes") {
      fake.routesPosts.push({ sandboxId: sandbox.sandboxId, body });
      const reply = fake.control.routesReply;
      if (reply) {
        res.writeHead(reply.status, { "content-type": "application/json" });
        res.end(reply.body);
        return;
      }
      sandbox.routes = body;
      respondJson(res, 200, { ok: true });
      return;
    }
    // A booted sandbox has its desktop up; files live per sandbox, shared by
    // its screens.
    const computer = fake.computers.computer({
      machineId: sandbox.sandboxId,
      screenId: screenOf(url, body) ?? null,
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
        const { contentType, body } = await computer.stream(new AbortController().signal);
        res.writeHead(200, { "content-type": contentType });
        res.on("error", () => {});
        const reader = body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          res.write(Buffer.from(value));
        }
        // Keepalives hold the connection open like the real control server.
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
        case "/v1/observe": {
          const shot = await computer.observe(
            body.maxWidth ? { maxWidth: body.maxWidth } : undefined,
          );
          respondJson(res, 200, {
            [body.format === "jpeg" ? "jpegBase64" : "pngBase64"]: shot.base64,
            mediaType: body.format === "jpeg" ? "image/jpeg" : "image/png",
            width: shot.width,
            height: shot.height,
            screen: shot.screen,
          });
          return;
        }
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
        // Both act on the whole machine, whichever screen asked.
        case "/v1/restart":
          await computer.restartDesktop?.();
          respondJson(res, 200, { ok: true });
          return;
        case "/v1/signout":
          await computer.signOut?.();
          respondJson(res, 200, { ok: true });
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
  });
  const port = await listen(server);
  const seen: SeenRequest[] = [];
  const hooks: { onRequest?: (pathname: string) => void } = {};
  // Rewrites https://7070-<id>.e2b.test to the stub, recording what the
  // adapter sent; a paused or missing sandbox fails like a dead connection.
  const controlFetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = new URL(String(input));
    const sandboxId = /^7070-([A-Za-z0-9-]+)\.e2b\.test$/.exec(url.hostname)?.[1];
    const headers = new Headers(init?.headers);
    const body: unknown = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    seen.push({
      url: url.origin,
      search: url.search,
      pathname: url.pathname,
      sandboxId,
      authorization: headers.get("authorization"),
      traffic: headers.get("e2b-traffic-access-token"),
      screen: screenOf(url, body),
      unattended: isRecord(body) ? body.unattended : undefined,
      signal: init?.signal,
    });
    hooks.onRequest?.(url.pathname);
    const sandbox = sandboxId ? fake.find(sandboxId) : undefined;
    if (url.protocol !== "https:" || sandbox?.state !== "running") {
      throw new TypeError("fetch failed");
    }
    headers.set("x-fake-sandbox", sandbox.sandboxId);
    return fetch(`http://127.0.0.1:${port}${url.pathname}${url.search}`, { ...init, headers });
  }) as typeof fetch;
  return { controlFetch, seen, hooks, close: () => closeServer(server) };
}

interface E2bHarness {
  provider: ComputerProvider;
  fake: FakeE2b;
  seen: SeenRequest[];
  hooks: { onRequest?: (pathname: string) => void };
  /** A fresh provider over the same sandboxes, as after an API restart. */
  restart(options?: { egress?: ComputerEgress }): ComputerProvider;
  cleanup(): Promise<void>;
}

async function startHarness(
  options: {
    timezone?: string;
    egress?: ComputerEgress;
    egressRoutes?: (screen: ScreenRef) => Promise<EgressRoute[]>;
  } = {},
): Promise<E2bHarness> {
  const fake = createFakeE2b();
  const stub = await startControlStub(fake);
  const providerWith = (egress: ComputerEgress | undefined) =>
    createE2bComputerProvider({
      apiKey: API_KEY,
      template: TEMPLATE,
      controlSecret: CONTROL_SECRET,
      sandboxApi: fake.api,
      controlFetch: stub.controlFetch,
      ...(options.timezone ? { timezone: options.timezone } : {}),
      ...(egress ? { egress } : {}),
      ...(options.egressRoutes ? { egressRoutes: options.egressRoutes } : {}),
    });
  return {
    provider: providerWith(options.egress),
    fake,
    seen: stub.seen,
    hooks: stub.hooks,
    restart: (restarted = options) => providerWith(restarted.egress),
    cleanup: stub.close,
  };
}

/** Opens a live view, reads its first chunk, and lets go of it. */
async function readFirstChunk(computer: Computer): Promise<void> {
  const controller = new AbortController();
  const { body } = await computer.stream(controller.signal);
  const reader = body.getReader();
  try {
    await reader.read();
  } finally {
    controller.abort();
    await reader.cancel().catch(() => {});
  }
}

async function rejection(promise: Promise<unknown>): Promise<Error | undefined> {
  return promise.then(
    () => undefined,
    (cause: unknown) => cause as Error,
  );
}

describeComputerConformance("e2b computer (stubbed)", async () => {
  const harness = await startHarness();
  return {
    provider: harness.provider,
    machineId: "m-e2b-conformance",
    screenId: "bot-one",
    otherScreenId: "bot-two",
    otherMachineId: "m-e2b-elsewhere",
    screens: (machineId) => screensOf(harness.fake, machineId),
    cleanup: harness.cleanup,
  };
});

// A Confidential bot's computer: a machine of its own, named by the bot id.
describeComputerConformance(
  "e2b computer (stubbed, own machine)",
  async () => {
    const harness = await startHarness();
    return {
      provider: harness.provider,
      machineId: "0b6f6a52-5d0e-4c43-9f0e-7f3a2c1d9e01",
      screenId: null,
      otherMachineId: "6d2e8c1a-93b4-4f7e-a1c5-2b8d0e4f6a12",
      cleanup: harness.cleanup,
    };
  },
  { machines: "own" },
);

describeComputerConformance("e2b computer (stubbed, egress)", async () => {
  const harness = await startHarness({ egress: EGRESS });
  return {
    provider: harness.provider,
    machineId: "m-e2b-egress",
    screenId: "bot-one",
    otherScreenId: "bot-two",
    otherMachineId: "m-e2b-egress-elsewhere",
    screens: (machineId) => screensOf(harness.fake, machineId),
    cleanup: harness.cleanup,
  };
});

describe("e2b computer provider", () => {
  it("forwards incremental frame requests through the authenticated control channel", async () => {
    const harness = await startHarness();
    try {
      const computer = harness.provider.computer({
        machineId: "frame-machine",
        screenId: "frame-screen",
      });
      await computer.ensureRunning();
      expect(
        await computer.frame?.({ after: "r1", maxWidth: 960 }, new AbortController().signal),
      ).toEqual({ frame: null, waited: false });
      expect(harness.seen.at(-1)).toMatchObject({ pathname: "/v1/frame", screen: "frame-screen" });
      expect(harness.seen.at(-1)?.search).toBe("?screen=frame-screen&after=r1&maxWidth=960");
    } finally {
      await harness.cleanup();
    }
  });

  it("has kind e2b", async () => {
    const harness = await startHarness();
    try {
      expect(harness.provider.kind).toBe("e2b");
    } finally {
      await harness.cleanup();
    }
  });

  it("refuses machine and screen ids the control server would not take", async () => {
    const harness = await startHarness();
    try {
      for (const machineId of ["", "m/../other", "m id", "x".repeat(65)]) {
        expect(() => harness.provider.computer(screenOn(machineId)), machineId).toThrow(
          "An E2B computer needs a machine id",
        );
      }
      for (const screenId of ["", "-bot", "_bot", "bot/../other", "bot id", "x".repeat(65)]) {
        expect(() => harness.provider.computer(screenOn("m-ids", screenId)), screenId).toThrow(
          "An E2B computer needs a screen id",
        );
      }
      expect(() =>
        harness.provider.computer(screenOn("x".repeat(64), "y".repeat(64))),
      ).not.toThrow();
      expect(() => harness.provider.computer(screenOn("m-ids", null))).not.toThrow();
      expect(harness.fake.counters.lists).toBe(0);
    } finally {
      await harness.cleanup();
    }
  });

  it("maps sandbox states to computer states", async () => {
    const harness = await startHarness();
    try {
      const machineId = "m-status";
      const computer = harness.provider.computer(screenOn(machineId));
      expect(await computer.status()).toBe("off");
      const sandbox = harness.fake.seed({
        metadata: { hushMachineId: machineId },
        state: "paused",
        booted: true,
        controlToken: expectedToken(machineId),
      });
      expect(await computer.status()).toBe("off");
      // A status check never resumes a paused sandbox.
      expect(sandbox.state).toBe("paused");
      expect(harness.fake.connects).toEqual([]);
      sandbox.state = "running";
      expect(await computer.status()).toBe("running");
      sandbox.booted = false;
      expect(await computer.status()).toBe("starting");
      harness.fake.control.failure = new Error("E2B list failed: 500");
      expect(await computer.status()).toBe("error");
    } finally {
      await harness.cleanup();
    }
  });

  it("checks a cached live desktop without waiting for the provider API", async () => {
    const harness = await startHarness();
    try {
      const machineId = "m-live-status";
      const computer = harness.provider.computer(screenOn(machineId));
      await computer.ensureRunning();
      const lists = harness.fake.counters.lists;
      harness.fake.control.failure = new Error("provider unavailable");
      expect(await computer.status()).toBe("running");
      expect(harness.fake.counters.lists).toBe(lists);
      expect(harness.fake.connects).toEqual([]);
      expect(harness.seen.at(-1)).toMatchObject({
        pathname: "/healthz",
        traffic: "traffic-sbx-1",
        authorization: `Bearer ${expectedToken(machineId)}`,
      });
      // Another machine cannot inherit the healthy cached handle.
      expect(await harness.provider.computer(screenOn("m-other-owner")).status()).toBe("error");
      expect(harness.fake.creates).toHaveLength(1);
      expect(harness.fake.starts).toHaveLength(1);
    } finally {
      await harness.cleanup();
    }
  });

  it("refreshes an expired cached traffic token without restarting the desktop", async () => {
    const harness = await startHarness();
    try {
      const computer = harness.provider.computer(screenOn("m-expired-handle"));
      await computer.ensureRunning();
      const sandbox = harness.fake.find("sbx-1");
      if (!sandbox) throw new Error("missing sandbox");
      sandbox.trafficToken = "renewed-test-traffic-token";
      const before = harness.seen.length;
      expect(await computer.status()).toBe("running");
      expect(harness.seen.slice(before).map((request) => request.traffic)).toEqual([
        "traffic-sbx-1",
        "renewed-test-traffic-token",
      ]);
      expect(harness.fake.connects).toEqual([
        { sandboxId: "sbx-1", timeoutMs: DEFAULT_TIMEOUT_MS },
      ]);
      expect(harness.fake.starts).toHaveLength(1);
      expect(harness.fake.creates).toHaveLength(1);
    } finally {
      await harness.cleanup();
    }
  });

  it.each(["paused", "missing"] as const)(
    "does not resume or recreate a cached desktop that became %s",
    async (state) => {
      const harness = await startHarness();
      try {
        const computer = harness.provider.computer(screenOn("m-stale-status"));
        await computer.ensureRunning();
        const sandbox = harness.fake.find("sbx-1");
        if (!sandbox) throw new Error("missing sandbox");
        if (state === "paused") sandbox.state = "paused";
        else harness.fake.sandboxes.splice(harness.fake.sandboxes.indexOf(sandbox), 1);
        expect(await computer.status()).toBe("off");
        await expect(computer.exec("ls")).rejects.toThrow("The computer is off.");
        expect(harness.fake.connects).toEqual([]);
        expect(harness.fake.creates).toHaveLength(1);
        expect(harness.fake.starts).toHaveLength(1);
      } finally {
        await harness.cleanup();
      }
    },
  );

  it("does not report a failed cached desktop healthy when the provider is also unavailable", async () => {
    const harness = await startHarness();
    try {
      const computer = harness.provider.computer(screenOn("m-failed-status"));
      await computer.ensureRunning();
      const sandbox = harness.fake.find("sbx-1");
      if (!sandbox) throw new Error("missing sandbox");
      sandbox.booted = false;
      harness.fake.control.failure = new Error("provider unavailable");
      expect(await computer.status()).toBe("error");
      expect(harness.fake.connects).toEqual([]);
      expect(harness.fake.starts).toHaveLength(1);
    } finally {
      await harness.cleanup();
    }
  });

  it("does not let a late successful health probe undo a stop", async () => {
    const fake = createFakeE2b();
    let answer: (response: Response) => void = () => {};
    const held = new Promise<Response>((resolve) => {
      answer = resolve;
    });
    let started: () => void = () => {};
    const probing = new Promise<void>((resolve) => {
      started = resolve;
    });
    let delay = false;
    const provider = createE2bComputerProvider({
      apiKey: API_KEY,
      template: TEMPLATE,
      controlSecret: CONTROL_SECRET,
      sandboxApi: fake.api,
      controlFetch: async () => {
        if (!delay) return new Response("{}", { status: 200 });
        started();
        return held;
      },
    });
    const computer = provider.computer(screenOn("m-stop-during-probe"));
    await computer.ensureRunning();
    delay = true;
    const status = computer.status();
    await probing;
    await computer.stop();
    answer(new Response("{}", { status: 200 }));
    expect(await status).toBe("off");
    expect(fake.connects).toEqual([]);
    expect(fake.pauses).toEqual(["sbx-1"]);
    expect(fake.starts).toHaveLength(1);
  });

  it("starts the desktop on its region's clock", async () => {
    const harness = await startHarness({ timezone: "America/Los_Angeles" });
    try {
      const machineId = "m-clock";
      await harness.provider.computer(screenOn(machineId)).ensureRunning();
      expect(harness.fake.starts).toEqual([
        {
          sandboxId: "sbx-1",
          cmd: START_COMMAND,
          envs: { TZ: "America/Los_Angeles", HUSH_CONTROL_TOKEN: expectedToken(machineId) },
        },
      ]);
    } finally {
      await harness.cleanup();
    }
  });

  it("boots a new sandbox with the machine's own derived control token", async () => {
    const harness = await startHarness();
    try {
      const machineId = "m-token";
      await harness.provider.computer(screenOn(machineId)).ensureRunning();
      expect(harness.fake.creates).toEqual([
        {
          template: TEMPLATE,
          metadata: { hushMachineId: machineId },
          timeoutMs: DEFAULT_TIMEOUT_MS,
        },
      ]);
      const token = expectedToken(machineId);
      expect(token).toMatch(/^[0-9a-f]{64}$/);
      expect(token).not.toBe(CONTROL_SECRET);
      expect(token).not.toContain(CONTROL_SECRET);
      expect(harness.fake.starts).toEqual([
        { sandboxId: "sbx-1", cmd: START_COMMAND, envs: { HUSH_CONTROL_TOKEN: token } },
      ]);

      await harness.provider.computer(screenOn("m-other")).ensureRunning();
      const otherToken = harness.fake.starts[1]?.envs.HUSH_CONTROL_TOKEN;
      expect(otherToken).toBe(expectedToken("m-other"));
      expect(otherToken).not.toBe(token);

      expect(harness.seen.length).toBeGreaterThan(0);
      for (const request of harness.seen) {
        expect(request.url).toMatch(/^https:\/\/7070-sbx-\d+\.e2b\.test$/);
        expect(request.traffic).toBe(`traffic-${request.sandboxId}`);
        const machine = request.sandboxId === "sbx-1" ? machineId : "m-other";
        expect(request.authorization).toBe(`Bearer ${expectedToken(machine)}`);
      }
    } finally {
      await harness.cleanup();
    }
  });

  it("stops by pausing and resumes without restarting the desktop", async () => {
    const harness = await startHarness();
    try {
      const computer = harness.provider.computer(screenOn("m-pause"));
      await computer.ensureRunning();
      await computer.writeFile("notes.txt", "kept across pause");
      await computer.stop();
      expect(harness.fake.pauses).toEqual(["sbx-1"]);
      expect(await computer.status()).toBe("off");
      // Control requests never wake a stopped computer.
      await expect(computer.exec("ls")).rejects.toThrow("The computer is off.");
      expect(harness.fake.find("sbx-1")?.state).toBe("paused");

      await computer.ensureRunning();
      expect(harness.fake.creates).toHaveLength(1);
      expect(harness.fake.connects).toEqual([
        { sandboxId: "sbx-1", timeoutMs: DEFAULT_TIMEOUT_MS },
      ]);
      expect(harness.fake.starts).toHaveLength(1);
      expect(await computer.status()).toBe("running");
      expect(await computer.readFile("notes.txt")).toBe("kept across pause");
    } finally {
      await harness.cleanup();
    }
  });

  it("restarts a found sandbox's dead desktop exactly once", { timeout: 20_000 }, async () => {
    const harness = await startHarness();
    try {
      const machineId = "m-dead-desktop";
      harness.fake.seed({
        metadata: { hushMachineId: machineId },
        state: "running",
        booted: false,
      });
      const computer = harness.provider.computer(screenOn(machineId));
      await computer.ensureRunning();
      expect(harness.fake.creates).toEqual([]);
      expect(harness.fake.starts).toEqual([
        {
          sandboxId: "sbx-1",
          cmd: START_COMMAND,
          envs: { HUSH_CONTROL_TOKEN: expectedToken(machineId) },
        },
      ]);
      expect(await computer.status()).toBe("running");
    } finally {
      await harness.cleanup();
    }
  });

  it("shares one in-flight boot and boots again after it settles", async () => {
    const harness = await startHarness();
    try {
      const computer = harness.provider.computer(screenOn("m-shared"));
      await Promise.all([computer.ensureRunning(), computer.ensureRunning()]);
      expect(harness.fake.creates).toHaveLength(1);
      expect(harness.fake.starts).toHaveLength(1);
      await computer.stop();
      await computer.ensureRunning();
      expect(harness.fake.connects).toHaveLength(1);
      expect(await computer.status()).toBe("running");
    } finally {
      await harness.cleanup();
    }
  });

  it("reports reserve, start and verify on a fresh boot, with nothing but step ids and times", async () => {
    const harness = await startHarness();
    try {
      const payloads: BootProgress[] = [];
      await harness.provider.computer(screenOn("m-progress")).ensureRunning({
        onProgress: (progress) => payloads.push(progress),
      });
      expect(payloads.map(progressOf)).toEqual([
        { ids: ["reserve", "start", "verify"], active: 0 },
        { ids: ["reserve", "start", "verify"], active: 1 },
        { ids: ["reserve", "start", "verify"], active: 2 },
      ]);
      const text = JSON.stringify(payloads);
      expect(text).not.toContain("sbx-");
      expect(text).not.toContain("traffic-");
    } finally {
      await harness.cleanup();
    }
  });

  it("reports boot then verify on a resume, and start through a dead desktop's restart", {
    timeout: 20_000,
  }, async () => {
    const harness = await startHarness();
    const machineId = "m-progress-restart";
    harness.fake.seed({
      metadata: { hushMachineId: machineId },
      state: "running",
      booted: false,
    });
    const payloads: BootProgress[] = [];
    // Each health probe takes three seconds of fake time, so the third one is
    // past the restart grace period.
    vi.useFakeTimers({ toFake: ["Date"] });
    harness.hooks.onRequest = (pathname) => {
      if (pathname === "/healthz") vi.setSystemTime(Date.now() + 3_000);
    };
    try {
      await harness.provider.computer(screenOn(machineId)).ensureRunning({
        onProgress: (progress) => payloads.push(progress),
      });
    } finally {
      vi.useRealTimers();
      harness.hooks.onRequest = undefined;
    }
    try {
      expect(harness.fake.starts).toHaveLength(1);
      expect(payloads.map(progressOf)).toEqual([
        { ids: ["boot", "verify"], active: 0 },
        { ids: ["boot", "verify"], active: 1 },
        { ids: ["boot", "verify", "start"], active: 2 },
      ]);
    } finally {
      await harness.cleanup();
    }
  });

  it("extends the session on work, at most once per interval, never on frames, streams or status", async () => {
    const harness = await startHarness();
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const computer = harness.provider.computer(screenOn("m-extend"));
      await computer.ensureRunning();
      // The create armed a full session.
      expect(harness.fake.extensions).toEqual([]);
      await computer.exec("true");
      expect(harness.fake.extensions).toEqual([]);

      vi.setSystemTime(Date.now() + SESSION_EXTEND_EVERY_MS);
      await computer.observe();
      expect(harness.fake.extensions).toEqual([
        { sandboxId: "sbx-1", timeoutMs: DEFAULT_TIMEOUT_MS },
      ]);
      await computer.act([{ type: "move", x: 1, y: 2 }]);
      await computer.writeFile("notes.txt", "kept");
      await computer.readFile("notes.txt");
      await computer.listFiles(".");
      expect(harness.fake.extensions).toHaveLength(1);

      vi.setSystemTime(Date.now() + SESSION_EXTEND_EVERY_MS);
      await computer.frame?.({}, new AbortController().signal);
      await readFirstChunk(computer);
      expect(await computer.status()).toBe("running");
      expect(harness.fake.extensions).toHaveLength(1);
      await computer.writeFile("notes.txt", "again");
      expect(harness.fake.extensions).toHaveLength(2);
    } finally {
      vi.useRealTimers();
      await harness.cleanup();
    }
  });

  it("a reconnect arms the session once, and a screen or status read never extends it", async () => {
    const harness = await startHarness();
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const machineId = "m-extend-restart";
      await harness.provider.computer(screenOn(machineId)).ensureRunning();
      const restarted = harness.restart().computer(screenOn(machineId));
      expect(await restarted.status()).toBe("running");
      expect(harness.fake.connects).toHaveLength(1);
      expect(harness.fake.extensions).toEqual([]);
      // The reconnect armed the session: work right after it extends nothing.
      await restarted.exec("true");
      expect(harness.fake.extensions).toEqual([]);

      vi.setSystemTime(Date.now() + SESSION_EXTEND_EVERY_MS);
      await restarted.frame?.({}, new AbortController().signal);
      expect(await restarted.status()).toBe("running");
      expect(harness.fake.connects).toHaveLength(1);
      expect(harness.fake.extensions).toEqual([]);
      await restarted.exec("true");
      expect(harness.fake.extensions).toHaveLength(1);

      // A resume's connect arms it too.
      await restarted.stop();
      await restarted.ensureRunning();
      expect(harness.fake.connects).toHaveLength(2);
      await restarted.exec("true");
      expect(harness.fake.extensions).toHaveLength(1);
    } finally {
      vi.useRealTimers();
      await harness.cleanup();
    }
  });

  it("over ten minutes of work a minute apart, extends at the fifth and the tenth", async () => {
    const harness = await startHarness();
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const computer = harness.provider.computer(screenOn("m-extend-minutes"));
      await computer.ensureRunning();
      const extensionsAt: number[] = [];
      for (let minute = 1; minute <= 10; minute += 1) {
        vi.setSystemTime(Date.now() + 60_000);
        await computer.exec("true");
        if (harness.fake.extensions.length > extensionsAt.length) extensionsAt.push(minute);
      }
      expect(extensionsAt).toEqual([5, 10]);
      expect(harness.fake.extensions).toEqual([
        { sandboxId: "sbx-1", timeoutMs: DEFAULT_TIMEOUT_MS },
        { sandboxId: "sbx-1", timeoutMs: DEFAULT_TIMEOUT_MS },
      ]);
    } finally {
      vi.useRealTimers();
      await harness.cleanup();
    }
  });

  it("retries an extension that failed on the next call", async () => {
    const harness = await startHarness();
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const computer = harness.provider.computer(screenOn("m-extend-retry"));
      await computer.ensureRunning();
      harness.fake.control.extendFailure = new Error("E2B timeout failed");
      vi.setSystemTime(Date.now() + SESSION_EXTEND_EVERY_MS);
      await computer.exec("true");
      expect(harness.fake.extensions).toEqual([
        { sandboxId: "sbx-1", timeoutMs: DEFAULT_TIMEOUT_MS, failed: true },
      ]);
      await flush();
      await computer.exec("true");
      expect(harness.fake.extensions).toHaveLength(2);
      await computer.exec("true");
      expect(harness.fake.extensions).toHaveLength(2);
    } finally {
      vi.useRealTimers();
      await harness.cleanup();
    }
  });

  it("puts every cloud bot of one owner on one sandbox, booted once", async () => {
    const harness = await startHarness();
    try {
      const owner = { userId: "user-1" } as const;
      const screenA = botScreen({ id: "bot-a", ...owner });
      const screenB = botScreen({ id: "bot-b", ...owner });
      const { machineId } = screenA;
      expect(screenB.machineId).toBe(machineId);
      const a = harness.provider.computer(screenA);
      const b = harness.provider.computer(screenB);

      // Both bots boot at once: one sandbox, one desktop, the machine's token.
      await Promise.all([a.ensureRunning(), b.ensureRunning()]);
      expect(harness.fake.creates).toEqual([
        {
          template: TEMPLATE,
          metadata: { hushMachineId: machineId },
          timeoutMs: DEFAULT_TIMEOUT_MS,
        },
      ]);
      expect(harness.fake.starts).toEqual([
        {
          sandboxId: "sbx-1",
          cmd: START_COMMAND,
          envs: { HUSH_CONTROL_TOKEN: expectedToken(machineId) },
        },
      ]);
      expect(await b.status()).toBe("running");
      await a.writeFile("notes.txt", "one home");
      expect(await b.readFile("notes.txt")).toBe("one home");

      // Pausing from either screen pauses the machine; either one resumes it.
      await b.stop();
      expect(harness.fake.pauses).toEqual(["sbx-1"]);
      expect(await a.status()).toBe("off");
      await expect(a.exec("ls")).rejects.toThrow("The computer is off.");
      await a.ensureRunning();
      expect(harness.fake.connects).toEqual([
        { sandboxId: "sbx-1", timeoutMs: DEFAULT_TIMEOUT_MS },
      ]);
      expect(await b.status()).toBe("running");

      // Another owner's bot gets a machine of its own.
      await harness.provider.computer(botScreen({ id: "bot-c", userId: "user-2" })).ensureRunning();
      expect(harness.fake.creates).toHaveLength(2);
      expect(harness.fake.creates[1]?.metadata.hushMachineId).not.toBe(machineId);
    } finally {
      await harness.cleanup();
    }
  });

  it("names each handle's screen on screen routes and none on file routes", async () => {
    const harness = await startHarness();
    try {
      const machineId = "m-screens";
      const a = harness.provider.computer(screenOn(machineId, "bot-a"));
      const b = harness.provider.computer(screenOn(machineId, "bot-b"));
      const fallback = harness.provider.computer(screenOn(machineId, null));
      await a.ensureRunning();
      const booted = harness.seen.length;
      await a.exec("echo a");
      await b.act([{ type: "move", x: 1, y: 2 }]);
      await b.observe({ maxWidth: 400 });
      await fallback.exec("echo default");
      await a.writeFile("shared.txt", "one home");
      expect(await b.readFile("shared.txt")).toBe("one home");
      await b.listFiles(".");
      await readFirstChunk(b);
      expect(
        harness.seen.slice(booted).map((request) => [request.pathname, request.screen]),
      ).toEqual([
        ["/v1/shell", "bot-a"],
        ["/v1/act", "bot-b"],
        ["/v1/observe", "bot-b"],
        ["/v1/shell", undefined],
        ["/v1/fs/write", undefined],
        ["/v1/fs/read", undefined],
        ["/v1/fs/list", undefined],
        ["/v1/stream", "bot-b"],
      ]);
      // One machine, one token; each input landed on its own screen.
      for (const request of harness.seen) {
        expect(request.authorization).toBe(`Bearer ${expectedToken(machineId)}`);
      }
      const machine = harness.fake.computers.inspect("sbx-1");
      expect(machine.screens.get("bot-a")?.execs).toEqual(["echo a"]);
      expect(machine.screens.get("bot-b")?.actions).toEqual([[{ type: "move", x: 1, y: 2 }]]);
      expect(machine.screens.get("bot-b")?.streams).toBe(1);
      expect(machine.screens.get(null)?.execs).toEqual(["echo default"]);
    } finally {
      await harness.cleanup();
    }
  });

  it("says so on act and shell for a run nobody watches, and only then", async () => {
    const harness = await startHarness();
    try {
      const computer = harness.provider.computer(screenOn("m-unattended", "bot-a"));
      await computer.ensureRunning();
      const booted = harness.seen.length;
      const move = { type: "move", x: 1, y: 2 } as const;
      await computer.act([move], { unattended: true });
      await computer.exec("echo away", { unattended: true });
      await computer.act([move]);
      await computer.exec("echo here");
      await computer.act([move], { holder: "owner" });
      expect(
        harness.seen.slice(booted).map((request) => [request.pathname, request.unattended]),
      ).toEqual([
        ["/v1/act", true],
        ["/v1/shell", true],
        ["/v1/act", undefined],
        ["/v1/shell", undefined],
        ["/v1/act", undefined],
      ]);
    } finally {
      await harness.cleanup();
    }
  });

  it("re-derives the sandbox after a connection failure", async () => {
    const harness = await startHarness();
    try {
      const machineId = "m-replaced";
      const computer = harness.provider.computer(screenOn(machineId));
      await computer.ensureRunning();
      await computer.exec("echo first");
      // The sandbox is replaced behind the adapter's back.
      harness.fake.sandboxes.splice(0, 1);
      harness.fake.seed({
        metadata: { hushMachineId: machineId },
        booted: true,
        controlToken: expectedToken(machineId),
      });
      await expect(computer.exec("echo stale")).rejects.toThrow("is unreachable");
      const listsBefore = harness.fake.counters.lists;
      const result = await computer.exec("echo fresh");
      expect(result.stdout).toContain("echo fresh");
      expect(harness.fake.counters.lists).toBe(listsBefore + 1);
      expect(harness.seen.at(-1)?.sandboxId).toBe("sbx-2");
    } finally {
      await harness.cleanup();
    }
  });

  it("refuses a sandbox endpoint that is not a plain host", async () => {
    const harness = await startHarness();
    try {
      const machineId = "m-endpoint";
      harness.fake.seed({
        metadata: { hushMachineId: machineId },
        sandboxDomain: "evil.example/steal?x=",
        booted: true,
        controlToken: expectedToken(machineId),
      });
      await expect(harness.provider.computer(screenOn(machineId)).ensureRunning()).rejects.toThrow(
        "The cloud computer's control endpoint is invalid.",
      );
      expect(harness.seen).toEqual([]);
    } finally {
      await harness.cleanup();
    }
  });

  it("treats stop of a missing or paused sandbox as a noop", async () => {
    const harness = await startHarness();
    try {
      await expect(
        harness.provider.computer(screenOn("m-missing")).stop(),
      ).resolves.toBeUndefined();
      harness.fake.seed({ metadata: { hushMachineId: "m-paused" }, state: "paused" });
      await expect(harness.provider.computer(screenOn("m-paused")).stop()).resolves.toBeUndefined();
      expect(harness.fake.pauses).toEqual([]);
      expect(harness.fake.connects).toEqual([]);
    } finally {
      await harness.cleanup();
    }
  });

  it("destroys a paused or running sandbox without resuming it", async () => {
    const harness = await startHarness();
    try {
      // Nothing to destroy is not a failure.
      await expect(
        harness.provider.computer(screenOn("m-missing")).destroy?.(),
      ).resolves.toBeUndefined();
      expect(harness.fake.kills).toEqual([]);

      harness.fake.seed({ sandboxId: "sbx-asleep", metadata: { hushMachineId: "m-asleep" } });
      harness.fake.find("sbx-asleep")!.state = "paused";
      await harness.provider.computer(screenOn("m-asleep")).destroy?.();
      expect(harness.fake.kills).toEqual(["sbx-asleep"]);
      expect(harness.fake.connects).toEqual([]);
      expect(harness.fake.find("sbx-asleep")).toBeUndefined();

      const computer = harness.provider.computer(screenOn("m-reset"));
      await computer.ensureRunning();
      await computer.writeFile("notes.txt", "lost with the machine");
      await computer.destroy?.();
      expect(harness.fake.kills).toEqual(["sbx-asleep", "sbx-1"]);
      expect(harness.fake.pauses).toEqual([]);
      expect(await computer.status()).toBe("off");
      await expect(computer.exec("ls")).rejects.toThrow("The computer is off.");

      // The next boot is a fresh machine with an empty home.
      await computer.ensureRunning();
      expect(harness.fake.creates).toHaveLength(2);
      expect(harness.fake.connects).toEqual([]);
      expect(await computer.status()).toBe("running");
      await expect(computer.readFile("notes.txt")).rejects.toThrow("No such file");
    } finally {
      await harness.cleanup();
    }
  });

  it("restarts the desktop and signs out through the authenticated control channel with the maintenance timeout", async () => {
    const harness = await startHarness();
    const timeouts = vi.spyOn(AbortSignal, "timeout");
    try {
      const computer = harness.provider.computer(screenOn("m-maintain"));
      await computer.ensureRunning();
      await computer.writeFile("notes.txt", "kept through maintenance");
      const inspect = () => harness.fake.computers.inspect("sbx-1");

      await computer.restartDesktop?.();
      expect(inspect().restarts).toBe(1);
      await computer.signOut?.();
      expect(inspect().signOuts).toBe(1);
      expect(await computer.readFile("notes.txt")).toBe("kept through maintenance");

      const maintenance = harness.seen.filter(
        (request) => request.pathname === "/v1/restart" || request.pathname === "/v1/signout",
      );
      expect(maintenance.map((request) => request.pathname)).toEqual([
        "/v1/restart",
        "/v1/signout",
      ]);
      for (const request of maintenance) {
        expect(request.authorization).toBe(`Bearer ${expectedToken("m-maintain")}`);
        expect(request.traffic).toBe("traffic-sbx-1");
        // Bounded by the maintenance timeout, not the ordinary request one.
        const bound = timeouts.mock.results.findIndex((result) => result.value === request.signal);
        expect(timeouts.mock.calls[bound]?.[0]).toBe(90_000);
      }
    } finally {
      timeouts.mockRestore();
      await harness.cleanup();
    }
  });

  it("redacts every credential from control errors", async () => {
    const harness = await startHarness();
    try {
      const machineId = "m-redact-control";
      const computer = harness.provider.computer(screenOn(machineId));
      await computer.ensureRunning();
      const sandbox = harness.fake.find("sbx-1");
      const token = expectedToken(machineId);
      const secrets = [API_KEY, CONTROL_SECRET, token, "traffic-sbx-1", "sbx-1"];
      if (sandbox) sandbox.failure = { status: 500, body: `boom ${secrets.join(" ")}` };
      const error = await rejection(computer.exec("ls"));
      expect(error?.message).toContain("Computer control /v1/shell failed (500)");
      expect(error?.message).toContain("[redacted]");
      for (const secret of secrets) expect(error?.message).not.toContain(secret);
    } finally {
      await harness.cleanup();
    }
  });

  it("redacts every credential from E2B API errors", async () => {
    const harness = await startHarness();
    try {
      const machineId = "m-redact-api";
      const computer = harness.provider.computer(screenOn(machineId));
      await computer.ensureRunning();
      const secrets = [API_KEY, CONTROL_SECRET, expectedToken(machineId), "traffic-sbx-1", "sbx-1"];
      harness.fake.control.failure = new Error(`denied ${secrets.join(" and ")}`);
      for (const pending of [computer.ensureRunning(), computer.stop()]) {
        const error = await rejection(pending);
        expect(error?.message).toContain("denied [redacted]");
        for (const secret of secrets) expect(error?.message).not.toContain(secret);
      }
    } finally {
      await harness.cleanup();
    }
  });
});

describe("e2b computer egress", () => {
  /** The control routes the sandbox saw, in order. */
  function routes(harness: E2bHarness): string[] {
    return harness.seen.map((request) => request.pathname);
  }

  it("boots with egress on and hands the healthy control server the machine's login", async () => {
    const harness = await startHarness({ egress: EGRESS });
    try {
      const machineId = "machine-1";
      const computer = harness.provider.computer(screenOn(machineId));
      await computer.ensureRunning();
      expect(harness.fake.starts).toEqual([
        {
          sandboxId: "sbx-1",
          cmd: START_COMMAND,
          envs: { HUSH_EGRESS: "1", HUSH_CONTROL_TOKEN: expectedToken(machineId) },
        },
      ]);
      expect(harness.fake.egressPosts).toEqual([
        {
          sandboxId: "sbx-1",
          body: {
            host: EGRESS.host,
            port: EGRESS.port,
            fingerprint: EGRESS.fingerprint,
            username: machineId,
            password: MACHINE_1_EGRESS_PASSWORD,
          },
        },
      ]);
      expect(routes(harness)).toEqual(["/healthz", "/v1/egress"]);
      const post = harness.seen.at(-1);
      expect(post?.authorization).toBe(`Bearer ${expectedToken(machineId)}`);
      expect(post?.traffic).toBe("traffic-sbx-1");
      expect(post?.screen).toBeUndefined();
      // The secret itself never enters the sandbox.
      const sent = JSON.stringify([harness.fake.starts, harness.fake.egressPosts]);
      expect(sent).not.toContain(EGRESS.secret);

      // The boot already sent it; requests do not send it again.
      await computer.exec("echo hi");
      await computer.observe();
      expect(harness.fake.egressPosts).toHaveLength(1);
      expect(routes(harness).slice(2)).toEqual(["/v1/shell", "/v1/observe"]);
    } finally {
      await harness.cleanup();
    }
  });

  it("sends it again when a paused sandbox resumes, without a second desktop", async () => {
    const harness = await startHarness({ egress: EGRESS });
    try {
      const machineId = "m-egress-resume";
      const computer = harness.provider.computer(screenOn(machineId));
      await computer.ensureRunning();
      await computer.stop();
      await computer.ensureRunning();
      expect(harness.fake.starts).toHaveLength(1);
      expect(harness.fake.connects).toEqual([
        { sandboxId: "sbx-1", timeoutMs: DEFAULT_TIMEOUT_MS },
      ]);
      expect(harness.fake.egressPosts).toEqual([
        { sandboxId: "sbx-1", body: egressLogin(machineId) },
        { sandboxId: "sbx-1", body: egressLogin(machineId) },
      ]);
    } finally {
      await harness.cleanup();
    }
  });

  it("sends it to a found sandbox's restarted desktop", async () => {
    const harness = await startHarness({ egress: EGRESS });
    const machineId = "m-egress-dead-desktop";
    const sandbox = harness.fake.seed({
      metadata: { hushMachineId: machineId },
      state: "running",
      booted: false,
    });
    // Each health probe takes three seconds of fake time, so the third one is
    // past the restart grace period.
    vi.useFakeTimers({ toFake: ["Date"] });
    harness.hooks.onRequest = (pathname) => {
      if (pathname === "/healthz") vi.setSystemTime(Date.now() + 3_000);
    };
    try {
      await harness.provider.computer(screenOn(machineId)).ensureRunning();
    } finally {
      vi.useRealTimers();
      harness.hooks.onRequest = undefined;
    }
    try {
      expect(harness.fake.starts).toEqual([
        {
          sandboxId: sandbox.sandboxId,
          cmd: START_COMMAND,
          envs: { HUSH_EGRESS: "1", HUSH_CONTROL_TOKEN: expectedToken(machineId) },
        },
      ]);
      expect(routes(harness).at(-1)).toBe("/v1/egress");
      expect(sandbox.egress).toEqual(egressLogin(machineId));
    } finally {
      await harness.cleanup();
    }
  });

  it("never lets a request racing a desktop restart reach it before its login", async () => {
    const harness = await startHarness({ egress: EGRESS });
    try {
      const machineId = "m-egress-race";
      const booter = harness.provider.computer(screenOn(machineId, "bot-a"));
      const racer = harness.provider.computer(screenOn(machineId, "bot-b"));
      await booter.ensureRunning();
      // The desktop dies with its login; the sandbox and its id stay.
      const sandbox = harness.fake.find("sbx-1");
      if (!sandbox) throw new Error("missing sandbox");
      sandbox.booted = false;
      delete sandbox.egress;
      // Whether the control server held the login when each act reached it.
      const landed: boolean[] = [];
      let racing: Promise<void> | undefined;
      // Another screen acts the moment the new control server is up, before
      // the boot's own login reaches it.
      harness.fake.control.onStart = () => {
        racing = racer.act([{ type: "move", x: 1, y: 2 }]);
      };
      // Each health probe takes three seconds of fake time, so the second one
      // is past the restart grace period.
      vi.useFakeTimers({ toFake: ["Date"] });
      harness.hooks.onRequest = (pathname) => {
        if (pathname === "/healthz") vi.setSystemTime(Date.now() + 3_000);
        if (pathname === "/v1/act") landed.push(sandbox.egress !== undefined);
      };
      try {
        await booter.ensureRunning();
        await racing;
      } finally {
        vi.useRealTimers();
        harness.hooks.onRequest = undefined;
      }
      expect(harness.fake.starts).toHaveLength(2);
      expect(landed).toEqual([true]);
      expect(sandbox.egress).toEqual(egressLogin(machineId));
    } finally {
      await harness.cleanup();
    }
  });

  it("keeps booting a sandbox from before egress (404)", async () => {
    const harness = await startHarness({ egress: EGRESS });
    try {
      harness.fake.control.egressReply = { status: 404, body: '{"error": "not found"}' };
      const computer = harness.provider.computer(screenOn("m-egress-legacy"));
      await computer.ensureRunning();
      expect((await computer.exec("echo legacy")).stdout).toContain("echo legacy");
      await computer.exec("echo again");
      // Asked once per boot, not on every request.
      expect(harness.fake.egressPosts).toHaveLength(1);
    } finally {
      await harness.cleanup();
    }
  });

  it("fails the boot closed on any other failure, and every request until it is sent", async () => {
    const harness = await startHarness({ egress: EGRESS });
    try {
      const machineId = "m-egress-fails";
      const computer = harness.provider.computer(screenOn(machineId));
      const secrets = [EGRESS.secret, expectedEgressPassword(machineId), expectedToken(machineId)];
      harness.fake.control.egressReply = {
        status: 500,
        body: JSON.stringify({ error: `boom ${secrets.join(" ")}` }),
      };
      const error = await rejection(computer.ensureRunning());
      expect(error?.message).toContain("Computer control /v1/egress failed (500)");
      for (const secret of secrets) expect(error?.message).not.toContain(secret);

      // Nothing reaches a screen while the login is missing.
      await expect(computer.exec("echo leaked")).rejects.toThrow(
        "Computer control /v1/egress failed (500)",
      );
      expect(screensOf(harness.fake, machineId).get("bot-1")?.execs ?? []).toEqual([]);

      delete harness.fake.control.egressReply;
      expect((await computer.exec("echo sent")).stdout).toContain("echo sent");
      expect(routes(harness).slice(-2)).toEqual(["/v1/egress", "/v1/shell"]);
      expect(harness.fake.find("sbx-1")?.egress).toEqual(egressLogin(machineId));
    } finally {
      await harness.cleanup();
    }
  });

  it("sends it once to a running sandbox after an API restart, with a rotated secret", async () => {
    const harness = await startHarness({ egress: EGRESS });
    try {
      const machineId = "m-egress-restart";
      await harness.provider.computer(screenOn(machineId)).ensureRunning();
      const rotated = { ...EGRESS, secret: "rotated-egress-secret-for-tests-0001" };
      const restarted = harness.restart({ egress: rotated }).computer(screenOn(machineId));
      const before = harness.seen.length;
      await restarted.exec("echo after restart");
      await restarted.exec("echo again");
      await readFirstChunk(restarted);
      expect(harness.seen.slice(before).map((request) => request.pathname)).toEqual([
        "/v1/egress",
        "/v1/shell",
        "/v1/shell",
        "/v1/stream",
      ]);
      expect(harness.fake.egressPosts.map((post) => post.body)).toEqual([
        egressLogin(machineId),
        egressLogin(machineId, rotated),
      ]);
      expect(harness.fake.starts).toHaveLength(1);
      expect(harness.fake.creates).toHaveLength(1);
    } finally {
      await harness.cleanup();
    }
  });

  it("sends nothing and sets no flag without egress", async () => {
    const harness = await startHarness();
    try {
      const computer = harness.provider.computer(screenOn("m-no-egress"));
      await computer.ensureRunning();
      await computer.exec("echo direct");
      await computer.stop();
      await computer.ensureRunning();
      expect(routes(harness)).not.toContain("/v1/egress");
      expect(harness.fake.egressPosts).toEqual([]);
      for (const start of harness.fake.starts) expect(start.envs).not.toHaveProperty("HUSH_EGRESS");
    } finally {
      await harness.cleanup();
    }
  });

  it("redacts the egress secret and the machine's password from every error", async () => {
    const harness = await startHarness({ egress: EGRESS });
    try {
      const machineId = "m-egress-redact";
      const computer = harness.provider.computer(screenOn(machineId));
      await computer.ensureRunning();
      const secrets = [EGRESS.secret, expectedEgressPassword(machineId)];
      const sandbox = harness.fake.find("sbx-1");
      if (sandbox) sandbox.failure = { status: 500, body: `boom ${secrets.join(" ")}` };
      const controlError = await rejection(computer.exec("ls"));
      expect(controlError?.message).toContain("Computer control /v1/shell failed (500)");
      if (sandbox) delete sandbox.failure;

      harness.fake.control.failure = new Error(`denied ${secrets.join(" and ")}`);
      const apiErrors = [
        await rejection(computer.ensureRunning()),
        await rejection(computer.stop()),
      ];
      for (const error of [controlError, ...apiErrors]) {
        expect(error?.message).toContain("[redacted]");
        for (const secret of secrets) expect(error?.message).not.toContain(secret);
      }
    } finally {
      await harness.cleanup();
    }
  });
});

const LINK_A = "00000000-0000-4000-8000-00000000000a";
const LINK_B = "00000000-0000-4000-8000-00000000000b";

/** A route resolver over a table the test changes, recording which screen asked. */
function routeTable(initial: EgressRoute[] = []) {
  const table: { routes: EgressRoute[]; asked: ScreenRef[]; failure?: Error } = {
    routes: initial,
    asked: [],
  };
  const resolve = async (screen: ScreenRef): Promise<EgressRoute[]> => {
    table.asked.push(screen);
    if (table.failure) throw table.failure;
    return table.routes.map((route) => ({ ...route }));
  };
  return { table, resolve };
}

describe("e2b computer owner routes", () => {
  function routes(harness: E2bHarness): string[] {
    return harness.seen.map((request) => request.pathname);
  }

  it("hands a booted machine its screens' routes before enabling its login", async () => {
    const { table, resolve } = routeTable([{ screenId: "bot-1", linkId: LINK_A }]);
    const harness = await startHarness({ egress: EGRESS, egressRoutes: resolve });
    try {
      const machineId = "m-routes-boot";
      const computer = harness.provider.computer(screenOn(machineId));
      await computer.ensureRunning();
      expect(routes(harness)).toEqual(["/healthz", "/v1/egress/routes", "/v1/egress"]);
      expect(table.asked).toEqual([screenOn(machineId)]);
      const sandbox = harness.fake.find("sbx-1");
      expect(sandbox?.egress).toEqual(egressLogin(machineId));
      expect(sandbox?.routes).toEqual(egressRoutesBody([{ screenId: "bot-1", linkId: LINK_A }]));
      // The route table is the machine's: it names its screens itself.
      expect(harness.seen.at(-2)?.screen).toBeUndefined();
      expect(JSON.stringify(harness.fake.routesPosts)).not.toContain(EGRESS.secret);

      // Sent with the login, once per boot, not on every request.
      await computer.exec("echo hi");
      expect(harness.fake.routesPosts).toHaveLength(1);
      expect(routes(harness).slice(3)).toEqual(["/v1/shell"]);
    } finally {
      await harness.cleanup();
    }
  });

  it("sends the routes before any request after an API restart", async () => {
    const { table, resolve } = routeTable([{ screenId: "bot-1", linkId: LINK_A }]);
    const harness = await startHarness({ egress: EGRESS, egressRoutes: resolve });
    try {
      const machineId = "m-routes-restart";
      await harness.provider.computer(screenOn(machineId)).ensureRunning();
      table.routes = [{ screenId: "bot-2", linkId: LINK_B }];
      const restarted = harness.restart().computer(screenOn(machineId, "bot-2"));
      const before = harness.seen.length;
      await restarted.exec("echo after restart");
      expect(routes(harness).slice(before)).toEqual([
        "/v1/egress/routes",
        "/v1/egress",
        "/v1/shell",
      ]);
      expect(table.asked.at(-1)).toEqual(screenOn(machineId, "bot-2"));
      expect(harness.fake.find("sbx-1")?.routes).toEqual(
        egressRoutesBody([{ screenId: "bot-2", linkId: LINK_B }]),
      );
    } finally {
      await harness.cleanup();
    }
  });

  it("refreshes a running machine's routes as grants change, and never boots or resumes one", async () => {
    const { table, resolve } = routeTable();
    const harness = await startHarness({ egress: EGRESS, egressRoutes: resolve });
    try {
      const machineId = "m-routes-refresh";
      const computer = harness.provider.computer(screenOn(machineId));
      // Off: nothing to hand over, and nothing is created.
      await computer.refreshEgress?.();
      expect(harness.fake.creates).toEqual([]);
      expect(harness.seen).toEqual([]);

      await computer.ensureRunning();
      expect(harness.fake.find("sbx-1")?.routes).toEqual({ routes: [] });
      table.routes = [{ screenId: "bot-1", linkId: LINK_A }];
      await computer.refreshEgress?.();
      expect(routes(harness).slice(-2)).toEqual(["/v1/egress/routes", "/v1/egress"]);
      expect(harness.fake.find("sbx-1")?.routes).toEqual(
        egressRoutesBody([{ screenId: "bot-1", linkId: LINK_A }]),
      );
      // A revoke clears the route at once.
      table.routes = [];
      await computer.refreshEgress?.();
      expect(harness.fake.find("sbx-1")?.routes).toEqual({ routes: [] });

      // Paused: it gets them at its next boot, and is never resumed for them.
      await computer.stop();
      const connects = harness.fake.connects.length;
      const seen = harness.seen.length;
      await computer.refreshEgress?.();
      expect(harness.fake.connects).toHaveLength(connects);
      expect(harness.seen).toHaveLength(seen);
      expect(await computer.status()).toBe("off");
    } finally {
      await harness.cleanup();
    }
  });

  it("lands the newest routes last when a grant changes during a send", async () => {
    const { table, resolve } = routeTable([{ screenId: "bot-1", linkId: LINK_A }]);
    let read: () => void = () => {};
    const firstRead = new Promise<void>((resolveRead) => {
      read = resolveRead;
    });
    let release: () => void = () => {};
    const held = new Promise<void>((resolveHeld) => {
      release = resolveHeld;
    });
    let calls = 0;
    // The boot's send reads the old grants and lands only once released.
    const slow = async (screen: ScreenRef) => {
      const answer = await resolve(screen);
      calls += 1;
      if (calls === 1) {
        read();
        await held;
      }
      return answer;
    };
    const harness = await startHarness({ egress: EGRESS, egressRoutes: slow });
    try {
      const computer = harness.provider.computer(screenOn("m-routes-order"));
      const booting = computer.ensureRunning();
      await firstRead;
      table.routes = [];
      const refreshing = computer.refreshEgress?.();
      // Unserialized, the refresh would read and land its routes meanwhile.
      await Promise.race([refreshing, new Promise((wait) => setTimeout(wait, 200))]);
      release();
      await Promise.all([booting, refreshing]);
      expect(harness.fake.routesPosts.map((post) => post.body)).toEqual([
        egressRoutesBody([{ screenId: "bot-1", linkId: LINK_A }]),
        { routes: [] },
      ]);
      expect(harness.fake.find("sbx-1")?.routes).toEqual({ routes: [] });
    } finally {
      await harness.cleanup();
    }
  });

  it("keeps booting an image from before routes while nothing is routed", async () => {
    const { resolve } = routeTable();
    const harness = await startHarness({ egress: EGRESS, egressRoutes: resolve });
    try {
      harness.fake.control.routesReply = { status: 404, body: '{"error": "not found"}' };
      const computer = harness.provider.computer(screenOn("m-routes-legacy"));
      await computer.ensureRunning();
      expect((await computer.exec("echo legacy")).stdout).toContain("echo legacy");
      expect(harness.fake.routesPosts).toHaveLength(1);
    } finally {
      await harness.cleanup();
    }
  });

  it("fails a route refresh and boot closed on an image from before owner routes", async () => {
    const { resolve } = routeTable([{ screenId: "bot-1", linkId: LINK_A }]);
    const harness = await startHarness({ egress: EGRESS, egressRoutes: resolve });
    try {
      const machineId = "m-routes-legacy-routed";
      harness.fake.control.routesReply = { status: 404, body: '{"error": "not found"}' };
      const routed = harness.provider.computer(screenOn(machineId));
      await expect(routed.ensureRunning()).rejects.toThrow(EGRESS_UNROUTED_MESSAGE);
      await expect(routed.refreshEgress?.()).rejects.toThrow(EGRESS_UNROUTED_MESSAGE);
      expect(harness.fake.find("sbx-1")?.egress).toBeUndefined();
      // Nothing reaches the routed screen, which would browse through hush instead of the Mac.
      await expect(routed.exec("echo leaked")).rejects.toThrow(EGRESS_UNROUTED_MESSAGE);
      await expect(routed.observe()).rejects.toThrow(EGRESS_UNROUTED_MESSAGE);
      await expect(rejection(readFirstChunk(routed))).resolves.toMatchObject({
        message: EGRESS_UNROUTED_MESSAGE,
      });
      expect(screensOf(harness.fake, machineId).get("bot-1")?.execs ?? []).toEqual([]);
    } finally {
      await harness.cleanup();
    }
  });

  it("routes a task session created since the last send before its first request", async () => {
    const { table, resolve } = routeTable([{ screenId: "bot-1", linkId: LINK_A }]);
    const harness = await startHarness({ egress: EGRESS, egressRoutes: resolve });
    try {
      const machineId = "m-routes-new-session";
      const parent = harness.provider.computer(screenOn(machineId));
      await parent.ensureRunning();
      await parent.exec("echo parent");
      // The parent delegates: its new task session follows its grant.
      table.routes = [...table.routes, { screenId: "session-1", linkId: LINK_A }];
      const session = harness.provider.computer(screenOn(machineId, "session-1"));
      const before = harness.seen.length;
      await session.exec("echo session");
      expect(routes(harness).slice(before)).toEqual([
        "/v1/egress/routes",
        "/v1/egress",
        "/v1/shell",
      ]);
      expect(harness.fake.find("sbx-1")?.routes).toEqual(egressRoutesBody(table.routes));
      // Once per screen: neither it nor the parent sends them again.
      await session.exec("echo again");
      await parent.exec("echo parent again");
      expect(routes(harness).slice(before + 3)).toEqual(["/v1/shell", "/v1/shell"]);
    } finally {
      await harness.cleanup();
    }
  });

  it("sends the routes before the next request when a refresh fails before the send", async () => {
    const { table, resolve } = routeTable();
    const harness = await startHarness({ egress: EGRESS, egressRoutes: resolve });
    try {
      const computer = harness.provider.computer(screenOn("m-routes-refresh-fails"));
      await computer.ensureRunning();
      table.routes = [{ screenId: "bot-1", linkId: LINK_A }];
      harness.fake.control.failure = new Error("E2B list failed");
      await expect(computer.refreshEgress?.()).rejects.toThrow("E2B list failed");
      delete harness.fake.control.failure;
      const before = harness.seen.length;
      await computer.exec("echo routed");
      expect(routes(harness).slice(before)).toEqual([
        "/v1/egress/routes",
        "/v1/egress",
        "/v1/shell",
      ]);
      expect(harness.fake.find("sbx-1")?.routes).toEqual(egressRoutesBody(table.routes));
    } finally {
      await harness.cleanup();
    }
  });

  it("fails closed when the routes cannot be read, and redacts their passwords", async () => {
    const { table, resolve } = routeTable([{ screenId: "bot-1", linkId: LINK_A }]);
    const harness = await startHarness({ egress: EGRESS, egressRoutes: resolve });
    try {
      const machineId = "m-routes-fail";
      const computer = harness.provider.computer(screenOn(machineId));
      table.failure = new Error("The computer's owner is unknown.");
      await expect(computer.ensureRunning()).rejects.toThrow("The computer's owner is unknown.");
      await expect(computer.exec("echo leaked")).rejects.toThrow(
        "The computer's owner is unknown.",
      );
      expect(screensOf(harness.fake, machineId).get("bot-1")?.execs ?? []).toEqual([]);
      expect(harness.fake.routesPosts).toEqual([]);

      delete table.failure;
      const password = egressRoutesBody(table.routes).routes[0]?.password ?? "";
      harness.fake.control.routesReply = {
        status: 500,
        body: JSON.stringify({ error: `boom ${password} ${EGRESS.secret}` }),
      };
      const error = await rejection(computer.exec("echo again"));
      expect(error?.message).toContain("Computer control /v1/egress/routes failed (500)");
      expect(error?.message).not.toContain(password);
      expect(error?.message).not.toContain(EGRESS.secret);

      delete harness.fake.control.routesReply;
      expect((await computer.exec("echo routed")).stdout).toContain("echo routed");
    } finally {
      await harness.cleanup();
    }
  });
});

describe("e2b computer default SDK seam", () => {
  const okFetch = vi.fn(async () => new Response("{}", { status: 200 }));

  beforeEach(() => {
    sdk.calls.creates.length = 0;
    sdk.calls.connects.length = 0;
    sdk.calls.lists.length = 0;
    sdk.calls.runs.length = 0;
    sdk.calls.disconnects = 0;
    sdk.calls.pauses.length = 0;
    sdk.calls.kills.length = 0;
    sdk.calls.timeouts.length = 0;
    sdk.state.rows = [];
    sdk.state.failure = undefined;
    sdk.state.createFailure = undefined;
    okFetch.mockClear();
  });

  function sdkProvider(): ComputerProvider {
    return createE2bComputerProvider({
      apiKey: API_KEY,
      template: TEMPLATE,
      controlSecret: CONTROL_SECRET,
      domain: DOMAIN,
      controlFetch: okFetch as unknown as typeof fetch,
    });
  }

  it("creates sandboxes that pause on timeout and refuse public traffic", async () => {
    const machineId = "m-sdk";
    const computer = sdkProvider().computer(screenOn(machineId));
    expect(await computer.status()).toBe("off");
    expect(sdk.calls.lists[0]).toEqual({
      apiKey: API_KEY,
      domain: DOMAIN,
      logger: {},
      query: { metadata: { hushMachineId: machineId }, state: ["running", "paused"] },
      order: "asc",
    });

    await computer.ensureRunning();
    expect(sdk.calls.creates).toEqual([
      {
        template: TEMPLATE,
        opts: {
          apiKey: API_KEY,
          domain: DOMAIN,
          logger: {},
          metadata: { hushMachineId: machineId },
          timeoutMs: DEFAULT_TIMEOUT_MS,
          lifecycle: { onTimeout: "pause", autoResume: false },
          network: { allowPublicTraffic: false },
        },
      },
    ]);
    expect(sdk.calls.runs).toEqual([
      {
        cmd: START_COMMAND,
        opts: {
          background: true,
          envs: { HUSH_CONTROL_TOKEN: expectedToken(machineId) },
          timeoutMs: 0,
        },
      },
    ]);
    expect(sdk.calls.disconnects).toBe(1);
    const [url, init] = okFetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://7070-sdk-1.e2b.test/healthz");
    const headers = new Headers(init.headers);
    expect(headers.get("e2b-traffic-access-token")).toBe("traffic-sdk-1");
    expect(headers.get("authorization")).toBe(`Bearer ${expectedToken(machineId)}`);
  });

  it("pauses the matching running sandbox on stop", async () => {
    const machineId = "m-sdk-stop";
    sdk.state.rows = [
      // A server-side filter slip must never hand over another machine's sandbox.
      { sandboxId: "sdk-other", state: "running", metadata: { hushMachineId: "m-else" } },
      { sandboxId: "sdk-7", state: "running", metadata: { hushMachineId: machineId } },
    ];
    await sdkProvider().computer(screenOn(machineId)).stop();
    expect(sdk.calls.connects.map((call) => call.sandboxId)).toEqual(["sdk-7"]);
    expect(sdk.calls.pauses).toEqual(["sdk-7"]);
  });

  it("kills the matching sandbox through the SDK without connecting", async () => {
    const machineId = "m-sdk-kill";
    sdk.state.rows = [
      { sandboxId: "sdk-other", state: "paused", metadata: { hushMachineId: "m-else" } },
      { sandboxId: "sdk-9", state: "paused", metadata: { hushMachineId: machineId } },
    ];
    await sdkProvider().computer(screenOn(machineId)).destroy?.();
    expect(sdk.calls.kills).toEqual([
      { sandboxId: "sdk-9", opts: { apiKey: API_KEY, domain: DOMAIN, logger: {} } },
    ]);
    expect(sdk.calls.connects).toEqual([]);
    expect(sdk.calls.pauses).toEqual([]);
  });

  it("arms and extends sessions through the SDK", async () => {
    const computer = sdkProvider().computer(screenOn("m-sdk-extend"));
    await computer.ensureRunning();
    expect(sdk.calls.timeouts).toEqual([]);
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(Date.now() + SESSION_EXTEND_EVERY_MS);
      await computer.act([{ type: "move", x: 1, y: 2 }]);
    } finally {
      vi.useRealTimers();
    }
    await vi.waitFor(() =>
      expect(sdk.calls.timeouts).toEqual([{ sandboxId: "sdk-1", ms: DEFAULT_TIMEOUT_MS }]),
    );
  });

  it("maps SDK failures to actionable, redacted errors", async () => {
    const computer = sdkProvider().computer(screenOn("m-sdk-errors"));
    // An extension's failure never surfaces: the next call retries it.
    await computer.ensureRunning();
    sdk.state.failure = new Error("E2B is down");
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(Date.now() + SESSION_EXTEND_EVERY_MS);
      await expect(computer.act([{ type: "move", x: 1, y: 2 }])).resolves.toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
    await vi.waitFor(() => expect(sdk.calls.timeouts).toHaveLength(1));
    sdk.state.failure = undefined;

    sdk.state.createFailure = new sdk.errors.SandboxError("404: template not found", 404);
    await expect(computer.ensureRunning()).rejects.toThrow(
      `The cloud computer's template "${TEMPLATE}" is not installed. Run: pnpm computer:e2b-template`,
    );
    sdk.state.createFailure = undefined;

    sdk.state.failure = new sdk.errors.AuthenticationError("Unauthorized");
    expect(await computer.status()).toBe("error");
    await expect(computer.ensureRunning()).rejects.toThrow(
      "E2B rejected the API key. Check E2B_API_KEY.",
    );

    sdk.state.failure = new sdk.errors.RateLimitError("Rate limit exceeded");
    await expect(computer.ensureRunning()).rejects.toThrow("E2B is rate limiting requests");

    sdk.state.failure = new Error(`upstream echoed ${API_KEY} and ${CONTROL_SECRET}`);
    const error = await rejection(computer.ensureRunning());
    expect(error?.message).toContain("E2B list failed: upstream echoed [redacted]");
    expect(error?.message).not.toContain(API_KEY);
    expect(error?.message).not.toContain(CONTROL_SECRET);
  });
});

describe("e2b template overlay", () => {
  // The template cannot run the Dockerfile, so it overlays the checkout's
  // files and reruns the image's own install step. These cases read the two
  // sources and hold them to each other: the build itself is the operator's.
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
  const e2bScript = read("../scripts/build-e2b-template.ts");
  const daytonaScript = read("../scripts/build-daytona-snapshot.ts");
  const dockerfile = read("../../../infra/computer/Dockerfile");
  const INSTALL_STEP = "sed -i 's/\\r$//' /opt/hush/install.sh && bash /opt/hush/install.sh";

  it("overlays the checkout's control files and desktop and re-runs the image's install step", () => {
    // The Dockerfile's COPY sources, less the builder stage (--from) and the
    // desktop tree, which the template copies whole in its own step.
    const dockerfileSources = new Set(
      dockerfile
        .split("\n")
        .filter((line) => line.startsWith("COPY ") && !line.includes("--from"))
        .flatMap((line) => line.trim().split(/\s+/).slice(1, -1))
        .filter((source) => !source.startsWith("desktop/")),
    );
    const copyList = /\.copy\(\s*\[([^\]]*)\]/.exec(e2bScript)?.[1] ?? "";
    const scriptSources = new Set([...copyList.matchAll(/"([^"]+)"/g)].map((match) => match[1]));
    expect(scriptSources).toEqual(dockerfileSources);
    expect(scriptSources.has("install.sh")).toBe(true);

    const copyAt = e2bScript.indexOf(".copy(");
    const desktopAt = e2bScript.indexOf('.copy("desktop/", "/opt/hush/desktop/"');
    const installAt = e2bScript.indexOf(
      `.runCmd(${JSON.stringify(INSTALL_STEP)}, { user: "root" })`,
    );
    const userAt = e2bScript.indexOf('.setUser("hush")');
    expect(copyAt).toBeGreaterThan(-1);
    expect(desktopAt).toBeGreaterThan(copyAt);
    expect(installAt).toBeGreaterThan(desktopAt);
    expect(userAt).toBeGreaterThan(installAt);
    expect(dockerfile).toContain(INSTALL_STEP);
  });

  it("pins one image for both templates", () => {
    for (const script of [e2bScript, daytonaScript]) {
      expect(script).toContain('from "./computer-image.ts"');
      expect(script).not.toContain("docker.io/");
    }
    const pin = read("../scripts/computer-image.ts");
    const digests = pin.match(/"(docker\.io\/[a-z0-9/-]+:v\d+\.\d+\.\d+@sha256:[0-9a-f]{64})"/g);
    expect(digests).toHaveLength(1);
    // The READMEs point at the pin rather than quoting it, so moving the
    // image is one edit.
    for (const readme of [
      "../../../infra/computer/README.md",
      "../../../infra/e2b/README.md",
      "../../../infra/daytona/README.md",
    ]) {
      expect(read(readme)).not.toMatch(/@sha256:[0-9a-f]{64}/);
    }
  });
});
