import { createHmac } from "node:crypto";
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
import { describe, expect, it, vi } from "vitest";
import { describeComputerConformance } from "./computer-conformance.test.js";
import type { ComputerEgress } from "./computer-control-client.js";
import { EGRESS_UNROUTED_MESSAGE } from "./computer-control-client.js";
import type { DaytonaSandboxApi, DaytonaSandboxRow } from "./daytona-computer.js";
import { createDaytonaComputerProvider, createDaytonaSandboxApi } from "./daytona-computer.js";
import type { FakeComputerInspection } from "./fake-computer.js";
import { createFakeComputerProvider } from "./fake-computer.js";

const API_KEY = "dtn_test_api_key_0000";
const CONTROL_SECRET = "daytona-control-test-secret";
const SNAPSHOT = "hush-computer";
const API_HOST = "api.daytona.test";
const API_URL = `https://${API_HOST}/api`;
const PROXY_DOMAIN = "proxy.test";
const TARGET = "eu";
// Captured before any test stubs the global, so the stubs can still reach 127.0.0.1.
const realFetch = globalThis.fetch;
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

function sandboxName(machineId: string): string {
  return `hush-computer-${machineId}`;
}

/** A bot's screen on a machine; the lifecycle tests do not care which. */
function screenOn(machineId: string, screenId: string | null = "bot-1"): ScreenRef {
  return { machineId, screenId };
}

async function readRequestBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

function respondJson(
  res: ServerResponse,
  status: number,
  payload: unknown,
  headers: Record<string, string> = {},
): void {
  res.writeHead(status, { "content-type": "application/json", ...headers });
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

/** Collects a boot's progress reports, each checked against the contract. */
function bootProgress() {
  const payloads: BootProgress[] = [];
  return {
    payloads,
    onProgress: (progress: BootProgress) => {
      BootProgressSchema.parse(progress);
      // The payload as sent, not the parse's copy: parsing strips unknown
      // keys, which would hide a leaked id from the checks below.
      payloads.push(progress);
    },
    /** Each report as its step ids and the active index. */
    sequence: () =>
      payloads.map((progress) => [progress.steps.map((step) => step.id), progress.active]),
  };
}

interface FakeSandbox {
  id: string;
  name: string;
  snapshot: string;
  state: string;
  recoverable: boolean;
  errorReason?: string;
  env: Record<string, string>;
  labels: Record<string, string>;
  previewToken: string;
  /** Overrides the preview URL Daytona hands out. */
  previewUrl?: string;
  /** start.sh is up, so the control server answers. */
  booted: boolean;
  /** The egress login the running control server holds in memory. */
  egress?: unknown;
  /** The routes table the running control server holds in memory. */
  routes?: unknown;
  /** Shown instead of `state` for this many more API reads: a transition in progress. */
  transient?: { state: string; reads: number };
  /** Forces every control request to fail with this response. */
  failure?: { status: number; body: string };
  /** Control requests fail like a dead connection. */
  unreachable?: boolean;
  /** REST reads that still show the error before a requested recovery completes. */
  recovering?: number;
}

type CreateOptions = Parameters<DaytonaSandboxApi["create"]>[0];

/** In-memory Daytona: the sandboxes behind both the fake seam and the REST stub. */
function createFakeDaytona() {
  const sandboxes: FakeSandbox[] = [];
  const calls: string[] = [];
  const creates: CreateOptions[] = [];
  const egressPosts: Array<{ sandboxId: string; previewToken: string; body: unknown }> = [];
  const routesPosts: Array<{ sandboxId: string; body: unknown }> = [];
  const computers = createFakeComputerProvider();
  const control: {
    failure?: Error;
    touchFailure?: Error;
    /** How every control server answers POST /v1/egress, instead of taking the login. */
    egressReply?: { status: number; body: string };
    /** How every control server answers POST /v1/egress/routes, instead of taking them. */
    routesReply?: { status: number; body: string };
  } = {};
  let nextId = 1;
  let nextToken = 1;

  function seed(input: Partial<FakeSandbox> & { name: string }): FakeSandbox {
    const sandbox: FakeSandbox = {
      id: `sbx-${nextId++}`,
      snapshot: SNAPSHOT,
      state: "started",
      recoverable: false,
      env: {},
      labels: {},
      previewToken: `preview-token-${nextToken++}`,
      booted: false,
      ...input,
    };
    sandboxes.push(sandbox);
    return sandbox;
  }

  /** A sandbox this provider would have created for the machine. */
  function seedFor(machineId: string, input: Partial<FakeSandbox> = {}): FakeSandbox {
    return seed({
      name: sandboxName(machineId),
      labels: { hushMachineId: machineId },
      env: { HUSH_CONTROL_TOKEN: expectedToken(machineId) },
      ...input,
    });
  }

  function byId(id: string): FakeSandbox | undefined {
    return sandboxes.find((candidate) => candidate.id === id);
  }

  function byIdOrName(key: string): FakeSandbox | undefined {
    return sandboxes.find((candidate) => candidate.id === key || candidate.name === key);
  }

  /** What an API read sees; a transition in progress shows its transient state. */
  function read(sandbox: FakeSandbox): DaytonaSandboxRow {
    let state = sandbox.state;
    if (sandbox.transient && sandbox.transient.reads > 0) {
      state = sandbox.transient.state;
      sandbox.transient.reads -= 1;
    }
    return {
      sandboxId: sandbox.id,
      state,
      recoverable: sandbox.recoverable,
      ...(sandbox.errorReason ? { errorReason: sandbox.errorReason } : {}),
    };
  }

  /** Every start runs the entrypoint with the sandbox env and rotates the preview token. */
  function start(sandbox: FakeSandbox): void {
    sandbox.state = "started";
    sandbox.recoverable = false;
    delete sandbox.errorReason;
    sandbox.previewToken = `preview-token-${nextToken++}`;
    sandbox.booted = Boolean(sandbox.env.HUSH_CONTROL_TOKEN);
    delete sandbox.egress;
    delete sandbox.routes;
  }

  /** Stopping ends every process; files survive. */
  function stop(sandbox: FakeSandbox): void {
    sandbox.state = "stopped";
    sandbox.booted = false;
    delete sandbox.egress;
    delete sandbox.routes;
  }

  /** Names are unique per organization. */
  function create(options: CreateOptions): FakeSandbox | undefined {
    if (sandboxes.some((candidate) => candidate.name === options.name)) return undefined;
    const sandbox = seed({
      name: options.name,
      snapshot: options.snapshot,
      labels: { ...options.labels },
      env: { ...options.envVars },
      state: "stopped",
    });
    start(sandbox);
    return sandbox;
  }

  function mustFind(id: string): FakeSandbox {
    const sandbox = byId(id);
    if (!sandbox) throw new Error(`Sandbox ${id} not found`);
    return sandbox;
  }

  function failIfAsked(): void {
    if (control.failure) throw control.failure;
  }

  const api: DaytonaSandboxApi = {
    async find(name) {
      calls.push(`find ${name}`);
      failIfAsked();
      const sandbox = sandboxes.find((candidate) => candidate.name === name);
      return sandbox ? read(sandbox) : undefined;
    },
    async create(options) {
      calls.push(`create ${options.name}`);
      failIfAsked();
      creates.push(structuredClone(options));
      const sandbox = create(options);
      return sandbox ? read(sandbox) : undefined;
    },
    async start(id) {
      calls.push(`start ${id}`);
      failIfAsked();
      start(mustFind(id));
    },
    async stop(id) {
      calls.push(`stop ${id}`);
      failIfAsked();
      stop(mustFind(id));
    },
    async recover(id) {
      calls.push(`recover ${id}`);
      failIfAsked();
      // Like Daytona's v0 runners: recovery leaves the sandbox stopped.
      const sandbox = mustFind(id);
      sandbox.recoverable = false;
      delete sandbox.errorReason;
      stop(sandbox);
    },
    async previewLink(id, port) {
      calls.push(`preview ${id}`);
      failIfAsked();
      const sandbox = mustFind(id);
      return {
        url: sandbox.previewUrl ?? `https://${port}-${id}.${PROXY_DOMAIN}`,
        token: sandbox.previewToken,
      };
    },
    async touch(id) {
      calls.push(`touch ${id}`);
      if (control.touchFailure) throw control.touchFailure;
      failIfAsked();
    },
  };

  return {
    api,
    sandboxes,
    calls,
    creates,
    egressPosts,
    routesPosts,
    computers,
    control,
    seed,
    seedFor,
    byId,
    byIdOrName,
    read,
    start,
    stop,
    create,
  };
}
type FakeDaytona = ReturnType<typeof createFakeDaytona>;

/** What reached each screen of a machine's sandbox, as its control server saw it. */
function screensOf(fake: FakeDaytona, machineId: string): FakeComputerInspection["screens"] {
  const sandbox = fake.sandboxes.find((candidate) => candidate.name === sandboxName(machineId));
  return sandbox ? fake.computers.inspect(sandbox.id).screens : new Map();
}

function callsOf(fake: FakeDaytona, verb: string): string[] {
  return fake.calls.filter((call) => call.startsWith(`${verb} `));
}

interface RestRequest {
  method: string;
  host: string;
  path: string;
  authorization: string | null;
  redirect: RequestInit["redirect"];
  body: unknown;
}

/** Daytona's error envelope, as the live API returns it. */
function apiError(status: number, message: string | string[], path: string) {
  return {
    path,
    timestamp: "2026-01-01T00:00:00.000Z",
    statusCode: status,
    error: "Error",
    message,
  };
}

/**
 * In-process stand-in for Daytona's REST API over the fake's sandboxes.
 * Lifecycle calls answer with a transient state that reads show for
 * `transientReads` more GETs before the final one, like the real control plane.
 */
async function startRestStub(fake: FakeDaytona) {
  const requests: RestRequest[] = [];
  const settings = {
    transientReads: 1,
    unreachable: false,
    /** Fixed answers by "METHOD /path", ahead of the routes. */
    overrides: new Map<string, { status: number; body?: unknown; raw?: string }>(),
  };

  function sandboxJson(sandbox: FakeSandbox, shownState?: string) {
    if (!shownState && sandbox.recovering !== undefined) {
      if (sandbox.recovering > 0) {
        sandbox.recovering -= 1;
      } else {
        delete sandbox.recovering;
        fake.start(sandbox);
      }
    }
    const row = shownState ? undefined : fake.read(sandbox);
    return {
      id: sandbox.id,
      organizationId: "org-test",
      name: sandbox.name,
      snapshot: sandbox.snapshot,
      user: "hush",
      // Daytona returns the sandbox env on single reads, control token included.
      env: sandbox.env,
      labels: sandbox.labels,
      public: false,
      target: TARGET,
      cpu: 2,
      gpu: 0,
      memory: 4,
      disk: 8,
      state: shownState ?? row?.state,
      recoverable: sandbox.recoverable,
      errorReason: sandbox.errorReason ?? null,
      toolboxProxyUrl: "https://toolbox.daytona.test/toolbox",
    };
  }

  function transition(sandbox: FakeSandbox, transient: string): string {
    if (settings.transientReads > 0) {
      sandbox.transient = { state: transient, reads: settings.transientReads };
      return transient;
    }
    return sandbox.state;
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const text = await readRequestBody(req);
    const override = settings.overrides.get(`${req.method} ${url.pathname}`);
    if (override) {
      if (override.raw !== undefined) {
        res.writeHead(override.status, { "content-type": "text/html" });
        res.end(override.raw);
      } else {
        respondJson(res, override.status, override.body ?? {});
      }
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/sandbox") {
      const body = JSON.parse(text) as {
        name: string;
        snapshot: string;
        labels: Record<string, string>;
        env: Record<string, string>;
      };
      const sandbox = fake.create({
        name: body.name,
        snapshot: body.snapshot,
        labels: body.labels,
        envVars: body.env,
        autoStopMinutes: 0,
        autoArchiveMinutes: 0,
      });
      if (!sandbox) {
        const message = `Sandbox with name ${body.name} already exists`;
        respondJson(res, 409, apiError(409, message, url.pathname));
        return;
      }
      const shown = settings.transientReads > 0 ? "creating" : sandbox.state;
      transition(sandbox, "pulling_snapshot");
      respondJson(res, 200, sandboxJson(sandbox, shown));
      return;
    }
    const match = /^\/api\/sandbox\/([^/]+)(\/.*)?$/.exec(url.pathname);
    const sandbox = match?.[1] ? fake.byIdOrName(decodeURIComponent(match[1])) : undefined;
    if (!sandbox) {
      const message = `Sandbox with ID or name ${match?.[1] ?? ""} not found`;
      respondJson(res, 404, apiError(404, message, url.pathname));
      return;
    }
    const route = `${req.method} ${match?.[2] ?? ""}`;
    const preview = /^GET \/ports\/(\d+)\/preview-url$/.exec(route);
    if (preview) {
      respondJson(res, 200, {
        sandboxId: sandbox.id,
        url: sandbox.previewUrl ?? `https://${preview[1]}-${sandbox.id}.${PROXY_DOMAIN}`,
        token: sandbox.previewToken,
      });
      return;
    }
    switch (route) {
      case "GET ":
        respondJson(res, 200, sandboxJson(sandbox));
        return;
      case "POST /start":
        fake.start(sandbox);
        respondJson(res, 200, sandboxJson(sandbox, transition(sandbox, "starting")));
        return;
      case "POST /recover":
        // Like Daytona's v2 runners: the answer comes before the recovery job
        // runs, so reads still show the error until it lands started.
        sandbox.recovering = settings.transientReads;
        respondJson(res, 200, sandboxJson(sandbox, sandbox.state));
        return;
      case "POST /stop":
        fake.stop(sandbox);
        respondJson(res, 200, sandboxJson(sandbox, transition(sandbox, "stopping")));
        return;
      case "POST /last-activity":
        res.writeHead(201);
        res.end();
        return;
      default:
        respondJson(res, 404, apiError(404, "Cannot route", url.pathname));
    }
  });
  const port = await listen(server);

  // Rewrites the API host to the stub, recording what the client sent.
  const restFetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = new URL(String(input));
    const headers = new Headers(init?.headers);
    requests.push({
      method: init?.method ?? "GET",
      host: url.host,
      path: `${url.pathname}${url.search}`,
      authorization: headers.get("authorization"),
      redirect: init?.redirect,
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    });
    if (settings.unreachable) throw new TypeError("fetch failed");
    return realFetch(`http://127.0.0.1:${port}${url.pathname}${url.search}`, { ...init, headers });
  }) as typeof fetch;

  const api = createDaytonaSandboxApi({
    apiKey: API_KEY,
    apiUrl: API_URL,
    target: TARGET,
    fetchImpl: restFetch,
    pollIntervalMs: 1,
  });

  return { api, fetch: restFetch, requests, settings, close: () => closeServer(server) };
}
type RestStub = Awaited<ReturnType<typeof startRestStub>>;

function routesOf(rest: RestStub): string[] {
  return rest.requests.map((request) => `${request.method} ${request.path}`);
}

interface SeenRequest {
  origin: string;
  pathname: string;
  /** The screen the request named, in its JSON body or its query; undefined when none. */
  screen: string | undefined;
  /** The body's `unattended` flag as sent; undefined when absent. */
  unattended: unknown;
  sandboxId: string | undefined;
  authorization: string | null;
  previewToken: string | null;
  skipWarning: string | null;
  skipActivity: string | null;
  redirect: RequestInit["redirect"];
  headerValues: string[];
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
 * In-process stand-in for Daytona's preview proxy plus every sandbox's
 * control server. The proxy answers for a sandbox that is not started and
 * for a stale preview token (with x-daytona-error-code); a sandbox whose
 * desktop is not up answers 502; the control server checks the bearer token.
 * Like the control server, each request reaches the screen it names (the
 * default one when it names none) on the sandbox's one machine.
 */
async function startControlStub(fake: FakeDaytona) {
  const server = createServer(async (req, res) => {
    const sandbox = fake.byId(String(req.headers["x-fake-sandbox"] ?? ""));
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const pathname = url.pathname;
    if (sandbox?.state !== "started") {
      respondJson(
        res,
        400,
        { message: "Sandbox is not started" },
        {
          "x-daytona-error-code": "SANDBOX_NOT_STARTED",
        },
      );
      return;
    }
    if (req.headers["x-daytona-preview-token"] !== sandbox.previewToken) {
      respondJson(
        res,
        401,
        { message: "Invalid or expired token" },
        {
          "x-daytona-error-code": "UNAUTHORIZED",
        },
      );
      return;
    }
    if (!sandbox.booted) {
      respondJson(res, 502, { error: "nothing listens on 7070" });
      return;
    }
    if (req.headers.authorization !== `Bearer ${sandbox.env.HUSH_CONTROL_TOKEN}`) {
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
      fake.egressPosts.push({ sandboxId: sandbox.id, previewToken: sandbox.previewToken, body });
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
      fake.routesPosts.push({ sandboxId: sandbox.id, body });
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
    // Files live per sandbox, shared by its screens, and survive a stop like
    // the sandbox's disk.
    const computer = fake.computers.computer({
      machineId: sandbox.id,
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
  // Rewrites https://7070-<id>.proxy.test to the stub, recording what the
  // adapter sent; an unknown or unreachable sandbox fails like a dead connection.
  const controlFetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = new URL(String(input));
    const sandboxId = /^7070-([A-Za-z0-9-]+)\.proxy\.test$/.exec(url.hostname)?.[1];
    const headers = new Headers(init?.headers);
    const body: unknown = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    seen.push({
      origin: url.origin,
      pathname: url.pathname,
      screen: screenOf(url, body),
      unattended: isRecord(body) ? body.unattended : undefined,
      sandboxId,
      authorization: headers.get("authorization"),
      previewToken: headers.get("x-daytona-preview-token"),
      skipWarning: headers.get("x-daytona-skip-preview-warning"),
      skipActivity: headers.get("x-daytona-skip-last-activity-update"),
      redirect: init?.redirect,
      headerValues: [...headers.values()],
    });
    hooks.onRequest?.(url.pathname);
    const sandbox = sandboxId ? fake.byId(sandboxId) : undefined;
    if (url.protocol !== "https:" || !sandbox || sandbox.unreachable) {
      throw new TypeError("fetch failed");
    }
    headers.set("x-fake-sandbox", sandbox.id);
    return realFetch(`http://127.0.0.1:${port}${url.pathname}${url.search}`, { ...init, headers });
  }) as typeof fetch;
  return { controlFetch, seen, hooks, close: () => closeServer(server) };
}

interface DaytonaHarness {
  provider: ComputerProvider;
  fake: FakeDaytona;
  seen: SeenRequest[];
  hooks: { onRequest?: (pathname: string) => void };
  controlFetch: typeof fetch;
  rest: RestStub | undefined;
  /** A fresh provider over the same sandboxes, as after an API restart. */
  restart(options?: { egress?: ComputerEgress }): ComputerProvider;
  cleanup(): Promise<void>;
}

async function startHarness(
  options: {
    /** Drive the provider through the REST seam and stub instead of the fake seam. */
    rest?: boolean;
    autoStopMinutes?: number;
    timezone?: string;
    egress?: ComputerEgress;
    egressRoutes?: (screen: ScreenRef) => Promise<EgressRoute[]>;
    wrapApi?: (fake: FakeDaytona) => DaytonaSandboxApi;
  } = {},
): Promise<DaytonaHarness> {
  const fake = createFakeDaytona();
  const control = await startControlStub(fake);
  const rest = options.rest ? await startRestStub(fake) : undefined;
  const sandboxApi = rest?.api ?? options.wrapApi?.(fake) ?? fake.api;
  const providerWith = (egress: ComputerEgress | undefined) =>
    createDaytonaComputerProvider({
      apiKey: API_KEY,
      controlSecret: CONTROL_SECRET,
      snapshot: SNAPSHOT,
      sandboxApi,
      controlFetch: control.controlFetch,
      ...(options.autoStopMinutes === undefined
        ? {}
        : { autoStopMinutes: options.autoStopMinutes }),
      ...(options.timezone ? { timezone: options.timezone } : {}),
      ...(egress ? { egress } : {}),
      ...(options.egressRoutes ? { egressRoutes: options.egressRoutes } : {}),
    });
  return {
    provider: providerWith(options.egress),
    fake,
    seen: control.seen,
    hooks: control.hooks,
    controlFetch: control.controlFetch,
    rest,
    restart: (restarted = options) => providerWith(restarted.egress),
    cleanup: async () => {
      await control.close();
      await rest?.close();
    },
  };
}

describeComputerConformance("daytona computer (stubbed seam)", async () => {
  const harness = await startHarness();
  return {
    provider: harness.provider,
    machineId: "m-daytona-conformance",
    screenId: "bot-one",
    otherScreenId: "bot-two",
    otherMachineId: "m-daytona-elsewhere",
    screens: (machineId) => screensOf(harness.fake, machineId),
    cleanup: harness.cleanup,
  };
});

describeComputerConformance("daytona computer (REST stub)", async () => {
  const harness = await startHarness({ rest: true });
  return {
    provider: harness.provider,
    machineId: "m-daytona-rest",
    screenId: "bot-one",
    otherScreenId: "bot-two",
    otherMachineId: "m-daytona-rest-elsewhere",
    screens: (machineId) => screensOf(harness.fake, machineId),
    cleanup: harness.cleanup,
  };
});

// A Confidential bot's computer: a machine of its own, named by the bot id.
describeComputerConformance(
  "daytona computer (stubbed seam, own machine)",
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

describeComputerConformance(
  "daytona computer (REST stub, own machine)",
  async () => {
    const harness = await startHarness({ rest: true });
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

describeComputerConformance("daytona computer (stubbed seam, egress)", async () => {
  const harness = await startHarness({ egress: EGRESS });
  return {
    provider: harness.provider,
    machineId: "m-daytona-egress",
    screenId: "bot-one",
    otherScreenId: "bot-two",
    otherMachineId: "m-daytona-egress-elsewhere",
    screens: (machineId) => screensOf(harness.fake, machineId),
    cleanup: harness.cleanup,
  };
});

describe("daytona computer provider", () => {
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
    } finally {
      await harness.cleanup();
    }
  });

  it("has kind daytona", async () => {
    const harness = await startHarness();
    try {
      expect(harness.provider.kind).toBe("daytona");
    } finally {
      await harness.cleanup();
    }
  });

  it("refuses machine ids that cannot name a sandbox, and bad screen ids", async () => {
    const harness = await startHarness();
    try {
      for (const machineId of ["", "m/../other", "m id", "x".repeat(65)]) {
        expect(() => harness.provider.computer(screenOn(machineId)), machineId).toThrow(
          "A Daytona computer needs a machine id",
        );
      }
      for (const screenId of ["", "-bot", "_bot", "bot/../other", "bot id", "x".repeat(65)]) {
        expect(() => harness.provider.computer(screenOn("m-ids", screenId)), screenId).toThrow(
          "A Daytona computer needs a screen id",
        );
      }
      expect(() =>
        harness.provider.computer(screenOn("x".repeat(64), "y".repeat(64))),
      ).not.toThrow();
      expect(() => harness.provider.computer(screenOn("m-ids", null))).not.toThrow();
      expect(harness.fake.calls).toEqual([]);
    } finally {
      await harness.cleanup();
    }
  });

  it("refuses auto-stop and auto-archive intervals that are not whole minutes", () => {
    const base = { apiKey: API_KEY, controlSecret: CONTROL_SECRET, snapshot: SNAPSHOT };
    expect(() => createDaytonaComputerProvider({ ...base, autoStopMinutes: -1 })).toThrow(
      "autoStopMinutes must be a whole number of minutes",
    );
    expect(() => createDaytonaComputerProvider({ ...base, autoArchiveMinutes: 1.5 })).toThrow(
      "autoArchiveMinutes must be a whole number of minutes",
    );
  });

  it("maps sandbox states to computer states without starting anything", async () => {
    const harness = await startHarness();
    try {
      const machineId = "m-status";
      const computer = harness.provider.computer(screenOn(machineId));
      expect(await computer.status()).toBe("off");
      const sandbox = harness.fake.seedFor(machineId, { state: "stopped" });
      const table: Array<[string, string]> = [
        ["destroyed", "off"],
        ["destroying", "off"],
        ["stopped", "off"],
        ["stopping", "off"],
        ["archived", "off"],
        ["archiving", "off"],
        ["paused", "off"],
        ["pausing", "off"],
        ["creating", "starting"],
        ["pending_build", "starting"],
        ["pulling_snapshot", "starting"],
        ["building_snapshot", "starting"],
        ["starting", "starting"],
        ["restoring", "starting"],
        ["resuming", "starting"],
        ["resizing", "starting"],
        ["snapshotting", "starting"],
        ["forking", "starting"],
        ["unknown", "starting"],
        ["error", "error"],
        ["build_failed", "error"],
      ];
      for (const [state, expected] of table) {
        sandbox.state = state;
        expect(await computer.status(), state).toBe(expected);
      }
      sandbox.state = "started";
      sandbox.booted = true;
      expect(await computer.status()).toBe("running");
      sandbox.booted = false;
      expect(await computer.status()).toBe("starting");
      harness.fake.control.failure = new Error("Daytona lookup failed (500).");
      expect(await computer.status()).toBe("error");
      // Status checks only look: they never create, start, recover, stop, or touch.
      expect(harness.fake.calls.filter((call) => !/^(find|preview) /.test(call))).toEqual([]);
    } finally {
      await harness.cleanup();
    }
  });

  it("creates the machine's sandbox on its region's clock", async () => {
    const harness = await startHarness({ timezone: "Europe/Berlin" });
    try {
      const machineId = "m-clock";
      await harness.provider.computer(screenOn(machineId)).ensureRunning();
      expect(harness.fake.creates.map((create) => create.envVars)).toEqual([
        { TZ: "Europe/Berlin", HUSH_CONTROL_TOKEN: expectedToken(machineId) },
      ]);
    } finally {
      await harness.cleanup();
    }
  });

  it("creates the machine's sandbox with its own derived control token", async () => {
    const harness = await startHarness();
    try {
      const machineId = "m-token";
      const computer = harness.provider.computer(screenOn(machineId));
      await computer.ensureRunning();
      const token = expectedToken(machineId);
      expect(token).toMatch(/^[0-9a-f]{64}$/);
      expect(token).not.toContain(CONTROL_SECRET);
      expect(harness.fake.creates).toEqual([
        {
          name: sandboxName(machineId),
          snapshot: SNAPSHOT,
          labels: { hushMachineId: machineId },
          envVars: { HUSH_CONTROL_TOKEN: token },
          autoStopMinutes: 30,
          autoArchiveMinutes: 7 * 24 * 60,
        },
      ]);
      expect(JSON.stringify(harness.fake.creates)).not.toContain(CONTROL_SECRET);
      expect(harness.fake.calls).toContain("touch sbx-1");

      await computer.exec("echo through the proxy");
      const sandbox = harness.fake.byId("sbx-1");
      expect(harness.seen.map((request) => request.pathname)).toEqual(["/healthz", "/v1/shell"]);
      for (const request of harness.seen) {
        expect(request.origin).toBe(`https://7070-sbx-1.${PROXY_DOMAIN}`);
        expect(request.authorization).toBe(`Bearer ${token}`);
        expect(request.previewToken).toBe(sandbox?.previewToken);
        expect(request.skipWarning).toBe("true");
        // Only idle health polling skips the activity update.
        expect(request.skipActivity).toBe(request.pathname === "/healthz" ? "true" : null);
        expect(request.redirect).toBe("manual");
      }

      await harness.provider.computer(screenOn("m-other")).ensureRunning();
      const otherToken = harness.fake.creates[1]?.envVars.HUSH_CONTROL_TOKEN;
      expect(otherToken).toBe(expectedToken("m-other"));
      expect(otherToken).not.toBe(token);
    } finally {
      await harness.cleanup();
    }
  });

  it("passes a configured auto-stop interval", async () => {
    const harness = await startHarness({ autoStopMinutes: 5 });
    try {
      await harness.provider.computer(screenOn("m-autostop")).ensureRunning();
      expect(harness.fake.creates[0]?.autoStopMinutes).toBe(5);
    } finally {
      await harness.cleanup();
    }
  });

  it("starts a stopped or archived sandbox instead of creating one", async () => {
    const harness = await startHarness();
    try {
      for (const state of ["stopped", "archived"]) {
        const machineId = `m-${state}`;
        const sandbox = harness.fake.seedFor(machineId, { state });
        const staleToken = sandbox.previewToken;
        const computer = harness.provider.computer(screenOn(machineId));
        await computer.ensureRunning();
        expect(harness.fake.calls).toContain(`start ${sandbox.id}`);
        // The start rotated the preview token; the client uses the new one.
        expect(sandbox.previewToken).not.toBe(staleToken);
        expect((await computer.exec(`echo ${state}`)).stdout).toContain(state);
        expect(harness.seen.at(-1)?.previewToken).toBe(sandbox.previewToken);
      }
      expect(harness.fake.creates).toEqual([]);
    } finally {
      await harness.cleanup();
    }
  });

  it("stops a started sandbox, keeping its files for a fresh desktop", async () => {
    const harness = await startHarness();
    try {
      const computer = harness.provider.computer(screenOn("m-stop"));
      await computer.ensureRunning();
      await computer.writeFile("notes.txt", "kept across stop");
      await computer.stop();
      expect(callsOf(harness.fake, "stop")).toEqual(["stop sbx-1"]);
      expect(await computer.status()).toBe("off");
      // Control requests never wake a stopped computer.
      await expect(computer.exec("ls")).rejects.toThrow("The computer is off.");
      expect(harness.fake.byId("sbx-1")?.state).toBe("stopped");

      await computer.ensureRunning();
      expect(harness.fake.creates).toHaveLength(1);
      expect(callsOf(harness.fake, "start")).toEqual(["start sbx-1"]);
      expect(await computer.status()).toBe("running");
      expect(await computer.readFile("notes.txt")).toBe("kept across stop");
    } finally {
      await harness.cleanup();
    }
  });

  it("treats stop of a missing, stopping, stopped, or archived sandbox as a noop", async () => {
    const harness = await startHarness();
    try {
      await expect(
        harness.provider.computer(screenOn("m-missing")).stop(),
      ).resolves.toBeUndefined();
      for (const state of ["stopping", "stopped", "archived"]) {
        harness.fake.seedFor(`m-${state}`, { state });
        await expect(
          harness.provider.computer(screenOn(`m-${state}`)).stop(),
        ).resolves.toBeUndefined();
      }
      expect(callsOf(harness.fake, "stop")).toEqual([]);
    } finally {
      await harness.cleanup();
    }
  });

  it("waits out a transition before starting or stopping", { timeout: 10_000 }, async () => {
    const harness = await startHarness();
    try {
      const stopping = harness.fake.seedFor("m-settling", {
        state: "stopped",
        transient: { state: "stopping", reads: 1 },
      });
      await harness.provider.computer(screenOn("m-settling")).ensureRunning();
      expect(harness.fake.calls).toEqual([
        "find hush-computer-m-settling",
        "find hush-computer-m-settling",
        `start ${stopping.id}`,
        `preview ${stopping.id}`,
        `touch ${stopping.id}`,
      ]);

      const starting = harness.fake.seedFor("m-booting", {
        state: "started",
        booted: true,
        transient: { state: "starting", reads: 1 },
      });
      await harness.provider.computer(screenOn("m-booting")).stop();
      expect(callsOf(harness.fake, "stop")).toEqual([`stop ${starting.id}`]);
    } finally {
      await harness.cleanup();
    }
  });

  it("restarts a started sandbox's dead desktop exactly once", async () => {
    const harness = await startHarness();
    const machineId = "m-dead-desktop";
    const sandbox = harness.fake.seedFor(machineId, { state: "started", booted: false });
    const staleToken = sandbox.previewToken;
    // Each health probe takes ten seconds of fake time, so the second one is
    // past the restart grace period.
    vi.useFakeTimers({ toFake: ["Date"] });
    harness.hooks.onRequest = (pathname) => {
      if (pathname === "/healthz") vi.setSystemTime(Date.now() + 10_000);
    };
    try {
      await harness.provider.computer(screenOn(machineId)).ensureRunning();
    } finally {
      vi.useRealTimers();
      harness.hooks.onRequest = undefined;
    }
    try {
      expect(harness.fake.creates).toEqual([]);
      expect(harness.fake.calls.filter((call) => /^(start|stop) /.test(call))).toEqual([
        `stop ${sandbox.id}`,
        `start ${sandbox.id}`,
      ]);
      expect(sandbox.previewToken).not.toBe(staleToken);
      expect(harness.seen.at(-1)?.previewToken).toBe(sandbox.previewToken);
      expect(await harness.provider.computer(screenOn(machineId)).status()).toBe("running");
    } finally {
      await harness.cleanup();
    }
  });

  it("recovers a recoverable error and refuses an unrecoverable one", async () => {
    const harness = await startHarness();
    try {
      const recoverable = harness.fake.seedFor("m-recover", {
        state: "error",
        recoverable: true,
        errorReason: "runner lost",
      });
      const computer = harness.provider.computer(screenOn("m-recover"));
      await computer.ensureRunning();
      // Recovery left it stopped, so the boot starts it.
      expect(harness.fake.calls.filter((call) => /^(recover|start) /.test(call))).toEqual([
        `recover ${recoverable.id}`,
        `start ${recoverable.id}`,
      ]);
      expect(await computer.status()).toBe("running");

      const broken = harness.fake.seedFor("m-broken", { state: "error", recoverable: false });
      broken.errorReason = `disk failure on ${broken.id}`;
      await expect(harness.provider.computer(screenOn("m-broken")).ensureRunning()).rejects.toThrow(
        "The cloud computer failed: disk failure on [redacted]",
      );
      expect(callsOf(harness.fake, "recover")).toHaveLength(1);
    } finally {
      await harness.cleanup();
    }
  });

  it("waits out a recovery that answers before it completes", async () => {
    const harness = await startHarness({ rest: true });
    try {
      harness.fake.seedFor("m-recover-rest", {
        state: "error",
        recoverable: true,
        errorReason: "runner lost",
      });
      const rest = harness.rest;
      if (!rest) throw new Error("missing REST stub");
      rest.settings.transientReads = 3;
      const computer = harness.provider.computer(screenOn("m-recover-rest"));
      await computer.ensureRunning();
      const lifecycle = routesOf(rest).filter((route) => route.startsWith("POST "));
      expect(lifecycle).toEqual([
        "POST /api/sandbox/sbx-1/recover",
        "POST /api/sandbox/sbx-1/last-activity",
      ]);
      expect(await computer.status()).toBe("running");
    } finally {
      await harness.cleanup();
    }
  });

  it("never names a sandbox that fails while it is created", async () => {
    const harness = await startHarness({ rest: true });
    try {
      const rest = harness.rest;
      if (!rest) throw new Error("missing REST stub");
      const sandboxId = "0f0e0d0c-new-sandbox";
      rest.settings.overrides.set("POST /api/sandbox", {
        status: 200,
        body: {
          id: sandboxId,
          state: "error",
          recoverable: false,
          errorReason: `Sandbox ${sandboxId} failed to start`,
        },
      });
      const error = await rejection(
        harness.provider.computer(screenOn("m-create-fails")).ensureRunning(),
      );
      expect(error?.message).toContain("Daytona create failed: Sandbox [redacted] failed to start");
      expect(error?.message).not.toContain(sandboxId);
    } finally {
      await harness.cleanup();
    }
  });

  it("uses the sandbox another process created when the name is taken", async () => {
    const machineId = "m-race";
    const harness = await startHarness({
      wrapApi: (fake) => ({
        ...fake.api,
        async create(options) {
          // Another API process wins the race between lookup and create.
          fake.seedFor(machineId, { state: "started", booted: true });
          return fake.api.create(options);
        },
      }),
    });
    try {
      const computer = harness.provider.computer(screenOn(machineId));
      await computer.ensureRunning();
      expect(callsOf(harness.fake, "create")).toHaveLength(1);
      expect(harness.fake.sandboxes).toHaveLength(1);
      expect(await computer.status()).toBe("running");
      expect(harness.seen.at(-1)?.sandboxId).toBe(harness.fake.sandboxes[0]?.id);
    } finally {
      await harness.cleanup();
    }
  });

  it("reports pull then verify on create, boot then verify on start, verify alone when started", async () => {
    const harness = await startHarness();
    try {
      const created = bootProgress();
      await harness.provider.computer(screenOn("m-progress-create")).ensureRunning(created);
      expect(created.sequence()).toEqual([
        [["pull", "verify"], 0],
        [["pull", "verify"], 1],
      ]);

      const started = bootProgress();
      harness.fake.seedFor("m-progress-start", { state: "stopped" });
      await harness.provider.computer(screenOn("m-progress-start")).ensureRunning(started);
      expect(started.sequence()).toEqual([
        [["boot", "verify"], 0],
        [["boot", "verify"], 1],
      ]);

      const running = bootProgress();
      harness.fake.seedFor("m-progress-running", { state: "started", booted: true });
      await harness.provider.computer(screenOn("m-progress-running")).ensureRunning(running);
      expect(running.sequence()).toEqual([[["verify"], 0]]);

      // Only step ids and times cross: never a sandbox id or a preview token.
      const reported = JSON.stringify([created.payloads, started.payloads, running.payloads]);
      expect(reported).not.toContain("sbx-");
      for (const sandbox of harness.fake.sandboxes) {
        expect(reported).not.toContain(sandbox.previewToken);
      }
    } finally {
      await harness.cleanup();
    }
  });

  it("slots boot after pull when another process wins the create and its sandbox is still starting", {
    timeout: 10_000,
  }, async () => {
    const machineId = "m-race-starting";
    const harness = await startHarness({
      wrapApi: (fake) => ({
        ...fake.api,
        async create(options) {
          // The winner's sandbox is still starting when this process looks again.
          fake.seedFor(machineId, {
            state: "started",
            booted: true,
            transient: { state: "starting", reads: 1 },
          });
          return fake.api.create(options);
        },
      }),
    });
    try {
      const progress = bootProgress();
      await harness.provider.computer(screenOn(machineId)).ensureRunning(progress);
      expect(progress.sequence()).toEqual([
        [["pull", "verify"], 0],
        [["pull", "boot", "verify"], 1],
        [["pull", "boot", "verify"], 2],
      ]);
      expect(callsOf(harness.fake, "create")).toHaveLength(1);
    } finally {
      await harness.cleanup();
    }
  });

  it("reports boot once through a transition wait", { timeout: 10_000 }, async () => {
    const harness = await startHarness();
    try {
      harness.fake.seedFor("m-settling-progress", {
        state: "stopped",
        transient: { state: "stopping", reads: 1 },
      });
      const progress = bootProgress();
      await harness.provider.computer(screenOn("m-settling-progress")).ensureRunning(progress);
      // The wait reports boot; the start it leads to does not report it again.
      expect(progress.sequence()).toEqual([
        [["boot", "verify"], 0],
        [["boot", "verify"], 1],
      ]);
    } finally {
      await harness.cleanup();
    }
  });

  it("appends start when a started sandbox's desktop is restarted", async () => {
    const harness = await startHarness();
    const machineId = "m-dead-desktop-progress";
    harness.fake.seedFor(machineId, { state: "started", booted: false });
    const progress = bootProgress();
    // How many stops the fake had seen when start was reported.
    let stopsAtStart: number | undefined;
    // As above: the second health probe is past the restart grace period.
    vi.useFakeTimers({ toFake: ["Date"] });
    harness.hooks.onRequest = (pathname) => {
      if (pathname === "/healthz") vi.setSystemTime(Date.now() + 10_000);
    };
    try {
      await harness.provider.computer(screenOn(machineId)).ensureRunning({
        onProgress: (report) => {
          progress.onProgress(report);
          if (report.steps[report.active]?.id === "start") {
            stopsAtStart = callsOf(harness.fake, "stop").length;
          }
        },
      });
    } finally {
      vi.useRealTimers();
      harness.hooks.onRequest = undefined;
    }
    try {
      // The restarted desktop's health wait reads as start: verify never returns.
      expect(progress.sequence()).toEqual([
        [["verify"], 0],
        [["verify", "start"], 1],
      ]);
      // Reported ahead of the stop, so the pane shows it through the restart.
      expect(stopsAtStart).toBe(0);
      expect(callsOf(harness.fake, "start")).toHaveLength(1);
    } finally {
      await harness.cleanup();
    }
  });

  it("shares one in-flight boot and boots again after it settles", async () => {
    const harness = await startHarness();
    try {
      const computer = harness.provider.computer(screenOn("m-shared"));
      await Promise.all([computer.ensureRunning(), computer.ensureRunning()]);
      expect(callsOf(harness.fake, "create")).toHaveLength(1);
      await computer.stop();
      await computer.ensureRunning();
      expect(callsOf(harness.fake, "create")).toHaveLength(1);
      expect(callsOf(harness.fake, "start")).toEqual(["start sbx-1"]);
      expect(await computer.status()).toBe("running");
    } finally {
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

      // Both bots boot at once: one sandbox, one boot, the machine's token.
      await Promise.all([a.ensureRunning(), b.ensureRunning()]);
      expect(harness.fake.calls).toEqual([
        `find ${sandboxName(machineId)}`,
        `create ${sandboxName(machineId)}`,
        "preview sbx-1",
        "touch sbx-1",
      ]);
      expect(harness.fake.creates).toEqual([
        {
          name: sandboxName(machineId),
          snapshot: SNAPSHOT,
          labels: { hushMachineId: machineId },
          envVars: { HUSH_CONTROL_TOKEN: expectedToken(machineId) },
          autoStopMinutes: 30,
          autoArchiveMinutes: 7 * 24 * 60,
        },
      ]);
      expect(await b.status()).toBe("running");
      await a.writeFile("notes.txt", "one home");
      expect(await b.readFile("notes.txt")).toBe("one home");

      // Stopping from either screen stops the machine; either one starts it again.
      await b.stop();
      expect(callsOf(harness.fake, "stop")).toEqual(["stop sbx-1"]);
      expect(await a.status()).toBe("off");
      await expect(a.exec("ls")).rejects.toThrow("The computer is off.");
      await a.ensureRunning();
      expect(callsOf(harness.fake, "start")).toEqual(["start sbx-1"]);
      expect(await b.status()).toBe("running");
      expect(await b.readFile("notes.txt")).toBe("one home");

      // Another owner's bot gets a machine of its own.
      await harness.provider.computer(botScreen({ id: "bot-c", userId: "user-2" })).ensureRunning();
      expect(harness.fake.creates).toHaveLength(2);
      expect(harness.fake.creates[1]?.name).not.toBe(sandboxName(machineId));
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

  it("re-derives a rotated preview token after the proxy refuses the old one", async () => {
    const harness = await startHarness();
    try {
      const computer = harness.provider.computer(screenOn("m-rotate"));
      await computer.ensureRunning();
      await computer.exec("echo first");
      const sandbox = harness.fake.byId("sbx-1");
      if (!sandbox) throw new Error("missing sandbox");
      // Restarted behind the adapter's back: the old preview token is dead.
      harness.fake.stop(sandbox);
      harness.fake.start(sandbox);
      await expect(computer.exec("echo stale")).rejects.toThrow(
        "Computer control /v1/shell failed (401)",
      );
      const findsBefore = callsOf(harness.fake, "find").length;
      const result = await computer.exec("echo fresh");
      expect(result.stdout).toContain("echo fresh");
      expect(callsOf(harness.fake, "find")).toHaveLength(findsBefore + 1);
      expect(harness.seen.at(-1)?.previewToken).toBe(sandbox.previewToken);
    } finally {
      await harness.cleanup();
    }
  });

  it("re-derives the sandbox after a connection failure", async () => {
    const harness = await startHarness();
    try {
      const computer = harness.provider.computer(screenOn("m-unreachable"));
      await computer.ensureRunning();
      const sandbox = harness.fake.byId("sbx-1");
      if (!sandbox) throw new Error("missing sandbox");
      sandbox.unreachable = true;
      await expect(computer.exec("echo lost")).rejects.toThrow("is unreachable");
      sandbox.unreachable = false;
      const findsBefore = callsOf(harness.fake, "find").length;
      expect((await computer.exec("echo back")).stdout).toContain("echo back");
      expect(callsOf(harness.fake, "find")).toHaveLength(findsBefore + 1);
    } finally {
      await harness.cleanup();
    }
  });

  it("refuses a preview URL that is not a plain https origin", async () => {
    const harness = await startHarness();
    try {
      const urls = [
        "http://7070-sbx.proxy.test",
        "https://user:pass@7070-sbx.proxy.test",
        "https://7070-sbx.proxy.test/steal",
        "https://7070-sbx.proxy.test/?x=1",
        "https://7070-sbx.proxy.test/#fragment",
        "https://evil.example/steal?x=",
        "not a url",
      ];
      for (const [index, previewUrl] of urls.entries()) {
        const machineId = `m-url-${index}`;
        harness.fake.seedFor(machineId, { state: "started", booted: true, previewUrl });
        await expect(
          harness.provider.computer(screenOn(machineId)).ensureRunning(),
          previewUrl,
        ).rejects.toThrow("The cloud computer's control endpoint is invalid.");
      }
      expect(harness.seen).toEqual([]);
    } finally {
      await harness.cleanup();
    }
  });

  it("boots even when the activity refresh fails", async () => {
    const harness = await startHarness();
    try {
      harness.fake.control.touchFailure = new Error("Daytona activity failed (500).");
      const computer = harness.provider.computer(screenOn("m-touch"));
      await computer.ensureRunning();
      expect(callsOf(harness.fake, "touch")).toEqual(["touch sbx-1"]);
      expect(await computer.status()).toBe("running");
    } finally {
      await harness.cleanup();
    }
  });

  it("redacts every credential from control errors", async () => {
    const harness = await startHarness();
    try {
      const machineId = "m-redact-control";
      const computer = harness.provider.computer(screenOn(machineId));
      await computer.ensureRunning();
      const sandbox = harness.fake.byId("sbx-1");
      if (!sandbox) throw new Error("missing sandbox");
      const secrets = [
        API_KEY,
        CONTROL_SECRET,
        expectedToken(machineId),
        sandbox.previewToken,
        "sbx-1",
      ];
      sandbox.failure = { status: 500, body: `boom ${secrets.join(" ")}` };
      const error = await rejection(computer.exec("ls"));
      expect(error?.message).toContain("Computer control /v1/shell failed (500)");
      expect(error?.message).toContain("[redacted]");
      for (const secret of secrets) expect(error?.message).not.toContain(secret);
    } finally {
      await harness.cleanup();
    }
  });

  it("redacts every credential from Daytona API errors", async () => {
    const harness = await startHarness();
    try {
      const machineId = "m-redact-api";
      const computer = harness.provider.computer(screenOn(machineId));
      await computer.ensureRunning();
      const sandbox = harness.fake.byId("sbx-1");
      if (!sandbox) throw new Error("missing sandbox");
      const secrets = [
        API_KEY,
        CONTROL_SECRET,
        expectedToken(machineId),
        sandbox.previewToken,
        "sbx-1",
      ];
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

describe("daytona computer egress", () => {
  /** The control routes the sandboxes saw, in order. */
  function routes(harness: DaytonaHarness): string[] {
    return harness.seen.map((request) => request.pathname);
  }

  it("creates the sandbox with egress on and hands its healthy control server the login", async () => {
    const harness = await startHarness({ egress: EGRESS });
    try {
      const machineId = "machine-1";
      const computer = harness.provider.computer(screenOn(machineId));
      await computer.ensureRunning();
      expect(harness.fake.creates.map((create) => create.envVars)).toEqual([
        { HUSH_EGRESS: "1", HUSH_CONTROL_TOKEN: expectedToken(machineId) },
      ]);
      const sandbox = harness.fake.byId("sbx-1");
      expect(harness.fake.egressPosts).toEqual([
        {
          sandboxId: "sbx-1",
          previewToken: sandbox?.previewToken,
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
      expect(post?.screen).toBeUndefined();
      // The secret itself never enters the sandbox or Daytona's stored env.
      const sent = JSON.stringify([harness.fake.creates, harness.fake.egressPosts]);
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

  it("asks Daytona's REST API for the flag at create", async () => {
    const harness = await startHarness({ rest: true, egress: EGRESS });
    try {
      const machineId = "m-egress-rest";
      await harness.provider.computer(screenOn(machineId)).ensureRunning();
      const create = harness.rest?.requests.find(
        (request) => request.method === "POST" && request.path === "/api/sandbox",
      );
      expect(create?.body).toMatchObject({
        env: { HUSH_EGRESS: "1", HUSH_CONTROL_TOKEN: expectedToken(machineId) },
      });
      expect(harness.fake.egressPosts.map((post) => post.body)).toEqual([egressLogin(machineId)]);
    } finally {
      await harness.cleanup();
    }
  });

  it("sends it again after every start, through the start's new preview token", async () => {
    const harness = await startHarness({ egress: EGRESS });
    try {
      const machineId = "m-egress-restart";
      const computer = harness.provider.computer(screenOn(machineId));
      await computer.ensureRunning();
      await computer.stop();
      await computer.ensureRunning();
      const sandbox = harness.fake.byId("sbx-1");
      expect(callsOf(harness.fake, "create")).toHaveLength(1);
      expect(callsOf(harness.fake, "start")).toEqual(["start sbx-1"]);
      expect(harness.fake.egressPosts).toHaveLength(2);
      expect(harness.fake.egressPosts[1]?.previewToken).toBe(sandbox?.previewToken);
      expect(harness.fake.egressPosts[0]?.previewToken).not.toBe(sandbox?.previewToken);
      expect(sandbox?.egress).toEqual(egressLogin(machineId));
    } finally {
      await harness.cleanup();
    }
  });

  it("sends it to the restarted desktop through the swapped handle", async () => {
    const harness = await startHarness({ egress: EGRESS });
    const machineId = "m-egress-dead-desktop";
    const sandbox = harness.fake.seedFor(machineId, { state: "started", booted: false });
    const staleToken = sandbox.previewToken;
    // Each health probe takes ten seconds of fake time, so the second one is
    // past the restart grace period.
    vi.useFakeTimers({ toFake: ["Date"] });
    harness.hooks.onRequest = (pathname) => {
      if (pathname === "/healthz") vi.setSystemTime(Date.now() + 10_000);
    };
    try {
      await harness.provider.computer(screenOn(machineId)).ensureRunning();
    } finally {
      vi.useRealTimers();
      harness.hooks.onRequest = undefined;
    }
    try {
      expect(harness.fake.calls.filter((call) => /^(start|stop) /.test(call))).toEqual([
        `stop ${sandbox.id}`,
        `start ${sandbox.id}`,
      ]);
      expect(sandbox.previewToken).not.toBe(staleToken);
      expect(harness.fake.egressPosts).toEqual([
        { sandboxId: sandbox.id, previewToken: sandbox.previewToken, body: egressLogin(machineId) },
      ]);
      expect(sandbox.egress).toEqual(egressLogin(machineId));
    } finally {
      await harness.cleanup();
    }
  });

  it("sends it again when a start behind its back rotates the preview token", async () => {
    const harness = await startHarness({ egress: EGRESS });
    try {
      const machineId = "m-egress-rotate";
      const computer = harness.provider.computer(screenOn(machineId));
      await computer.ensureRunning();
      const sandbox = harness.fake.byId("sbx-1");
      if (!sandbox) throw new Error("missing sandbox");
      // Restarted behind the adapter's back: a new control server without the login.
      harness.fake.stop(sandbox);
      harness.fake.start(sandbox);
      await expect(computer.exec("echo stale")).rejects.toThrow(
        "Computer control /v1/shell failed (401)",
      );
      const before = harness.seen.length;
      expect((await computer.exec("echo fresh")).stdout).toContain("echo fresh");
      expect(routes(harness).slice(before)).toEqual(["/v1/egress", "/v1/shell"]);
      expect(harness.fake.egressPosts.at(-1)?.previewToken).toBe(sandbox.previewToken);
      expect(sandbox.egress).toEqual(egressLogin(machineId));
    } finally {
      await harness.cleanup();
    }
  });

  it("never lets a request racing a start reach the new server before its login", async () => {
    let onStart: (() => void) | undefined;
    const harness = await startHarness({
      egress: EGRESS,
      // Daytona does not promise a new preview token on every start.
      wrapApi: (fake) => ({
        ...fake.api,
        async start(id) {
          const kept = fake.byId(id)?.previewToken;
          await fake.api.start(id);
          const sandbox = fake.byId(id);
          if (sandbox && kept) sandbox.previewToken = kept;
          onStart?.();
        },
      }),
    });
    try {
      const machineId = "m-egress-race";
      const booter = harness.provider.computer(screenOn(machineId, "bot-a"));
      const racer = harness.provider.computer(screenOn(machineId, "bot-b"));
      await booter.ensureRunning();
      await booter.stop();
      const sandbox = harness.fake.byId("sbx-1");
      if (!sandbox) throw new Error("missing sandbox");
      // Whether the control server held the login when each act reached it.
      const landed: boolean[] = [];
      harness.hooks.onRequest = (pathname) => {
        if (pathname === "/v1/act") landed.push(sandbox.egress !== undefined);
      };
      let racing: Promise<void> | undefined;
      // Another screen acts the moment the new control server is up, before
      // the boot's own login reaches it.
      onStart = () => {
        racing = racer.act([{ type: "move", x: 1, y: 2 }]);
      };
      await booter.ensureRunning();
      await racing;
      expect(callsOf(harness.fake, "start")).toEqual(["start sbx-1"]);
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
      expect(harness.fake.byId("sbx-1")?.egress).toEqual(egressLogin(machineId));
    } finally {
      await harness.cleanup();
    }
  });

  it("sends it once to a started sandbox after an API restart, with a rotated secret", async () => {
    const harness = await startHarness({ egress: EGRESS });
    try {
      const machineId = "m-egress-api-restart";
      await harness.provider.computer(screenOn(machineId)).ensureRunning();
      const rotated = { ...EGRESS, secret: "rotated-egress-secret-for-tests-0001" };
      const restarted = harness.restart({ egress: rotated }).computer(screenOn(machineId));
      const before = harness.seen.length;
      await restarted.exec("echo after restart");
      await restarted.exec("echo again");
      await readFirstChunk(restarted);
      expect(routes(harness).slice(before)).toEqual([
        "/v1/egress",
        "/v1/shell",
        "/v1/shell",
        "/v1/stream",
      ]);
      expect(harness.fake.egressPosts.map((post) => post.body)).toEqual([
        egressLogin(machineId),
        egressLogin(machineId, rotated),
      ]);
      expect(callsOf(harness.fake, "create")).toHaveLength(1);
      expect(callsOf(harness.fake, "start")).toEqual([]);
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
      for (const create of harness.fake.creates) {
        expect(create.envVars).not.toHaveProperty("HUSH_EGRESS");
      }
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
      const sandbox = harness.fake.byId("sbx-1");
      if (!sandbox) throw new Error("missing sandbox");
      sandbox.failure = { status: 500, body: `boom ${secrets.join(" ")}` };
      const controlError = await rejection(computer.exec("ls"));
      expect(controlError?.message).toContain("Computer control /v1/shell failed (500)");
      delete sandbox.failure;

      harness.fake.control.failure = new Error(`denied ${secrets.join(" and ")}`);
      const apiErrors = [
        await rejection(computer.ensureRunning()),
        await rejection(computer.stop()),
      ];
      delete harness.fake.control.failure;

      // An unrecoverable error reason is redacted too.
      const broken = harness.fake.seedFor("m-egress-broken", { state: "error" });
      broken.errorReason = `failed with ${expectedEgressPassword("m-egress-broken")}`;
      const failed = await rejection(
        harness.provider.computer(screenOn("m-egress-broken")).ensureRunning(),
      );
      expect(failed?.message).toBe("The cloud computer failed: failed with [redacted]");

      for (const error of [controlError, ...apiErrors]) {
        expect(error?.message).toContain("[redacted]");
        for (const secret of secrets) expect(error?.message).not.toContain(secret);
      }
    } finally {
      await harness.cleanup();
    }
  });
});

describe("daytona computer owner routes", () => {
  const link = "00000000-0000-4000-8000-00000000000a";
  const routed: EgressRoute[] = [{ screenId: "bot-1", linkId: link }];
  const routedBody = {
    routes: [
      {
        screen: "bot-1",
        username: `link:${link}`,
        password: createHmac("sha256", EGRESS.secret)
          .update(`hush-relay-sandbox-v1:${link}`)
          .digest("hex"),
      },
    ],
  };

  function routes(harness: DaytonaHarness): string[] {
    return harness.seen.map((request) => request.pathname);
  }

  it("hands every start its screens' routes before the login, and refreshes them without starting", async () => {
    let table: EgressRoute[] = routed;
    const asked: ScreenRef[] = [];
    const harness = await startHarness({
      egress: EGRESS,
      egressRoutes: async (screen) => {
        asked.push(screen);
        return table;
      },
    });
    try {
      const machineId = "m-routes-boot";
      const computer = harness.provider.computer(screenOn(machineId));
      await computer.refreshEgress?.();
      expect(harness.fake.creates).toEqual([]);
      expect(harness.seen).toEqual([]);

      await computer.ensureRunning();
      expect(routes(harness)).toEqual(["/healthz", "/v1/egress/routes", "/v1/egress"]);
      expect(asked).toEqual([screenOn(machineId)]);
      const sandbox = harness.fake.byId("sbx-1");
      expect(sandbox?.routes).toEqual(routedBody);
      expect(JSON.stringify(harness.fake.routesPosts)).not.toContain(EGRESS.secret);

      table = [];
      await computer.refreshEgress?.();
      expect(sandbox?.routes).toEqual({ routes: [] });

      // Stopped: the next start gets them; a refresh never starts it.
      await computer.stop();
      const calls = harness.fake.calls.length;
      await computer.refreshEgress?.();
      expect(callsOf(harness.fake, "start")).toEqual([]);
      expect(harness.fake.calls.slice(calls).every((call) => !call.startsWith("start"))).toBe(true);
      expect(await computer.status()).toBe("off");
    } finally {
      await harness.cleanup();
    }
  });

  it("fails a route refresh and boot closed on an image from before owner routes", async () => {
    const harness = await startHarness({ egress: EGRESS, egressRoutes: async () => routed });
    try {
      const machineId = "m-routes-legacy";
      harness.fake.control.routesReply = { status: 404, body: '{"error": "not found"}' };
      const computer = harness.provider.computer(screenOn(machineId));
      await expect(computer.ensureRunning()).rejects.toThrow(EGRESS_UNROUTED_MESSAGE);
      await expect(computer.refreshEgress?.()).rejects.toThrow(EGRESS_UNROUTED_MESSAGE);
      expect(harness.fake.byId("sbx-1")?.egress).toBeUndefined();
      await expect(computer.exec("echo leaked")).rejects.toThrow(EGRESS_UNROUTED_MESSAGE);
      expect(screensOf(harness.fake, machineId).get("bot-1")?.execs ?? []).toEqual([]);
    } finally {
      await harness.cleanup();
    }
  });

  it("routes a task session created since the last send before its first request", async () => {
    let table: EgressRoute[] = routed;
    const harness = await startHarness({ egress: EGRESS, egressRoutes: async () => table });
    try {
      const machineId = "m-routes-new-session";
      const parent = harness.provider.computer(screenOn(machineId));
      await parent.ensureRunning();
      table = [...routed, { screenId: "session-1", linkId: link }];
      const session = harness.provider.computer(screenOn(machineId, "session-1"));
      const before = harness.seen.length;
      await session.exec("echo session");
      expect(routes(harness).slice(before)).toEqual([
        "/v1/egress/routes",
        "/v1/egress",
        "/v1/shell",
      ]);
      expect(harness.fake.byId("sbx-1")?.routes).toEqual({
        routes: [routedBody.routes[0], { ...routedBody.routes[0], screen: "session-1" }],
      });
      await session.exec("echo again");
      await parent.exec("echo parent");
      expect(routes(harness).slice(before + 3)).toEqual(["/v1/shell", "/v1/shell"]);
    } finally {
      await harness.cleanup();
    }
  });

  it("sends the routes before the next request when a refresh fails before the send", async () => {
    let table: EgressRoute[] = [];
    const harness = await startHarness({ egress: EGRESS, egressRoutes: async () => table });
    try {
      const computer = harness.provider.computer(screenOn("m-routes-refresh-fails"));
      await computer.ensureRunning();
      table = routed;
      harness.fake.control.failure = new Error("Daytona list failed");
      await expect(computer.refreshEgress?.()).rejects.toThrow("Daytona list failed");
      delete harness.fake.control.failure;
      const before = harness.seen.length;
      await computer.exec("echo routed");
      expect(routes(harness).slice(before)).toEqual([
        "/v1/egress/routes",
        "/v1/egress",
        "/v1/shell",
      ]);
      expect(harness.fake.byId("sbx-1")?.routes).toEqual(routedBody);
    } finally {
      await harness.cleanup();
    }
  });
});

describe("daytona computer REST seam", () => {
  async function startRest() {
    const fake = createFakeDaytona();
    const rest = await startRestStub(fake);
    return { fake, rest, api: rest.api };
  }

  it("finds a sandbox by name, never exposing its env, and maps 404 to undefined", async () => {
    const { fake, rest, api } = await startRest();
    try {
      expect(await api.find(sandboxName("m-missing"))).toBeUndefined();
      fake.seedFor("m-find", { state: "stopped" });
      const row = await api.find(sandboxName("m-find"));
      expect(row).toEqual({ sandboxId: "sbx-1", state: "stopped", recoverable: false });
      expect(JSON.stringify(row)).not.toContain(expectedToken("m-find"));
      const request = {
        method: "GET",
        host: API_HOST,
        authorization: `Bearer ${API_KEY}`,
        redirect: "error",
        body: undefined,
      };
      expect(rest.requests).toEqual([
        { ...request, path: "/api/sandbox/hush-computer-m-missing" },
        { ...request, path: "/api/sandbox/hush-computer-m-find" },
      ]);
    } finally {
      await rest.close();
    }
  });

  it("creates from the snapshot with the exact request and polls until started", async () => {
    const { rest, api } = await startRest();
    try {
      const token = expectedToken("m-create");
      const row = await api.create({
        name: sandboxName("m-create"),
        snapshot: SNAPSHOT,
        labels: { hushMachineId: "m-create" },
        envVars: { HUSH_CONTROL_TOKEN: token },
        autoStopMinutes: 30,
        autoArchiveMinutes: 10_080,
      });
      expect(row).toEqual({ sandboxId: "sbx-1", state: "started", recoverable: false });
      // creating (the POST), pulling_snapshot (first read), then started.
      expect(routesOf(rest)).toEqual([
        "POST /api/sandbox",
        "GET /api/sandbox/sbx-1",
        "GET /api/sandbox/sbx-1",
      ]);
      expect(rest.requests[0]?.body).toEqual({
        name: sandboxName("m-create"),
        snapshot: SNAPSHOT,
        user: "hush",
        env: { HUSH_CONTROL_TOKEN: token },
        labels: { hushMachineId: "m-create" },
        public: false,
        autoStopInterval: 30,
        autoArchiveInterval: 10_080,
        autoDeleteInterval: -1,
        target: TARGET,
      });
    } finally {
      await rest.close();
    }
  });

  it("returns undefined when the name is already taken", async () => {
    const { fake, rest, api } = await startRest();
    try {
      fake.seedFor("m-taken");
      const created = await api.create({
        name: sandboxName("m-taken"),
        snapshot: SNAPSHOT,
        labels: { hushMachineId: "m-taken" },
        envVars: { HUSH_CONTROL_TOKEN: expectedToken("m-taken") },
        autoStopMinutes: 30,
        autoArchiveMinutes: 10_080,
      });
      expect(created).toBeUndefined();
      expect(routesOf(rest)).toEqual(["POST /api/sandbox"]);
    } finally {
      await rest.close();
    }
  });

  it("starts, stops, and recovers through the lifecycle endpoints, waiting for each", async () => {
    const { fake, rest, api } = await startRest();
    try {
      const sandbox = fake.seedFor("m-life", { state: "stopped" });
      await api.start(sandbox.id);
      expect(sandbox.state).toBe("started");
      await api.stop(sandbox.id);
      expect(sandbox.state).toBe("stopped");
      sandbox.state = "error";
      sandbox.recoverable = true;
      await api.recover(sandbox.id);
      expect(sandbox.state).toBe("started");
      await api.touch(sandbox.id);
      expect(await api.previewLink(sandbox.id, 7070)).toEqual({
        url: `https://7070-${sandbox.id}.${PROXY_DOMAIN}`,
        token: sandbox.previewToken,
      });
      expect(routesOf(rest)).toEqual([
        "POST /api/sandbox/sbx-1/start",
        "GET /api/sandbox/sbx-1",
        "GET /api/sandbox/sbx-1",
        "POST /api/sandbox/sbx-1/stop",
        "GET /api/sandbox/sbx-1",
        "GET /api/sandbox/sbx-1",
        "POST /api/sandbox/sbx-1/recover",
        "GET /api/sandbox/sbx-1",
        "GET /api/sandbox/sbx-1",
        "POST /api/sandbox/sbx-1/last-activity",
        "GET /api/sandbox/sbx-1/ports/7070/preview-url",
      ]);
      for (const request of rest.requests) {
        expect(request.host).toBe(API_HOST);
        expect(request.authorization).toBe(`Bearer ${API_KEY}`);
        expect(request.redirect).toBe("error");
        expect(request.body).toBeUndefined();
      }
    } finally {
      await rest.close();
    }
  });

  it("maps API failures to actionable, redacted errors", async () => {
    const { rest, api } = await startRest();
    try {
      const lookup = `GET /api/sandbox/${sandboxName("m-errors")}`;
      const find = () => api.find(sandboxName("m-errors"));
      const cases: Array<[number, unknown, string]> = [
        [
          401,
          apiError(401, "Unauthorized", "/"),
          "Daytona rejected the API key. Check DAYTONA_API_KEY.",
        ],
        [403, apiError(403, "Forbidden", "/"), "The Daytona API key lacks write:sandboxes."],
        [429, apiError(429, "Too Many Requests", "/"), "Daytona is rate limiting requests"],
        [
          500,
          apiError(500, `upstream echoed ${API_KEY}`, "/"),
          "Daytona lookup failed (500): upstream echoed [redacted]",
        ],
      ];
      for (const [status, body, message] of cases) {
        rest.settings.overrides.set(lookup, { status, body });
        const error = await rejection(find());
        expect(error?.message, String(status)).toContain(message);
        expect(error?.message).not.toContain(API_KEY);
      }
      // Never the raw body: an HTML error page contributes nothing.
      rest.settings.overrides.set(lookup, { status: 502, raw: "<html>secret page</html>" });
      expect((await rejection(find()))?.message).toBe("Daytona lookup failed (502).");

      const createOptions = {
        name: sandboxName("m-errors"),
        snapshot: SNAPSHOT,
        labels: { hushMachineId: "m-errors" },
        envVars: { HUSH_CONTROL_TOKEN: expectedToken("m-errors") },
        autoStopMinutes: 30,
        autoArchiveMinutes: 10_080,
      };
      for (const [status, message] of [
        [404, "Snapshot hush-computer not found"],
        [400, "Snapshot hush-computer is not active"],
      ] as const) {
        rest.settings.overrides.set("POST /api/sandbox", {
          status,
          body: apiError(status, message, "/api/sandbox"),
        });
        await expect(api.create(createOptions)).rejects.toThrow(
          `The cloud computer's snapshot "${SNAPSHOT}" is not installed or is inactive. Run: pnpm computer:daytona-snapshot`,
        );
      }
      rest.settings.overrides.set("POST /api/sandbox", {
        status: 400,
        body: apiError(400, ["autoStopInterval must be an integer"], "/api/sandbox"),
      });
      await expect(api.create(createOptions)).rejects.toThrow(
        "Daytona create failed (400): autoStopInterval must be an integer",
      );

      rest.settings.unreachable = true;
      await expect(find()).rejects.toThrow("Daytona lookup failed: the API is unreachable.");
    } finally {
      await rest.close();
    }
  });

  it("fails a transition that errors or outlasts its deadline", async () => {
    const { fake, rest } = await startRest();
    try {
      const impatient = createDaytonaSandboxApi({
        apiKey: API_KEY,
        apiUrl: API_URL,
        fetchImpl: rest.fetch,
        pollIntervalMs: 1,
        maxWaitMs: 20,
      });
      const stuck = fake.seedFor("m-stuck", { state: "stopped" });
      rest.settings.transientReads = Number.POSITIVE_INFINITY;
      await expect(impatient.start(stuck.id)).rejects.toThrow(
        "Daytona did not start the computer in time.",
      );
      await expect(impatient.stop(stuck.id)).rejects.toThrow(
        "Daytona did not stop the computer in time.",
      );

      rest.settings.transientReads = 1;
      const failing = fake.seedFor("m-failing", {
        state: "error",
        errorReason: "no capacity in region",
      });
      rest.settings.overrides.set(`POST /api/sandbox/${failing.id}/start`, { status: 200 });
      await expect(impatient.start(failing.id)).rejects.toThrow(
        "Daytona start failed: no capacity in region",
      );

      // A recovery waits out the unchanged error, but not past its deadline.
      const unrecovered = fake.seedFor("m-unrecovered", {
        state: "error",
        recoverable: true,
        errorReason: "runner lost",
      });
      rest.settings.overrides.set(`POST /api/sandbox/${unrecovered.id}/recover`, { status: 200 });
      await expect(impatient.recover(unrecovered.id)).rejects.toThrow(
        "Daytona did not recover the computer in time.",
      );
      // A recovery that fails for good stops waiting at once.
      unrecovered.recoverable = false;
      unrecovered.errorReason = `disk failure on ${unrecovered.id}`;
      await expect(impatient.recover(unrecovered.id)).rejects.toThrow(
        "Daytona recover failed: disk failure on [redacted]",
      );

      // A new sandbox that fails while it is created is never named.
      rest.settings.overrides.set("POST /api/sandbox", {
        status: 200,
        body: { id: "sbx-new", state: "creating" },
      });
      rest.settings.overrides.set("GET /api/sandbox/sbx-new", {
        status: 200,
        body: { id: "sbx-new", state: "error", errorReason: "runner failed to create sbx-new" },
      });
      const error = await rejection(
        impatient.create({
          name: sandboxName("m-new"),
          snapshot: SNAPSHOT,
          labels: { hushMachineId: "m-new" },
          envVars: { HUSH_CONTROL_TOKEN: expectedToken("m-new") },
          autoStopMinutes: 30,
          autoArchiveMinutes: 10_080,
        }),
      );
      expect(error?.message).toBe("Daytona create failed: runner failed to create [redacted]");
    } finally {
      await rest.close();
    }
  });

  it("refuses an API URL that is not plain https", () => {
    for (const apiUrl of [
      "http://api.daytona.test/api",
      "https://user:pass@api.daytona.test/api",
      "https://api.daytona.test/api?x=1",
      "not a url",
    ]) {
      expect(() => createDaytonaSandboxApi({ apiKey: API_KEY, apiUrl }), apiUrl).toThrow(
        "The Daytona API URL",
      );
    }
  });

  it("sends the API key only to the API and never to the preview proxy", async () => {
    const harness = await startHarness({ rest: true });
    try {
      const computer = harness.provider.computer(screenOn("m-rest"));
      await computer.ensureRunning();
      await computer.exec("echo via rest");
      expect(harness.rest && routesOf(harness.rest)).toEqual([
        "GET /api/sandbox/hush-computer-m-rest",
        "POST /api/sandbox",
        "GET /api/sandbox/sbx-1",
        "GET /api/sandbox/sbx-1",
        "GET /api/sandbox/sbx-1/ports/7070/preview-url",
        "POST /api/sandbox/sbx-1/last-activity",
      ]);
      for (const request of harness.rest?.requests ?? []) {
        expect(request.host).toBe(API_HOST);
        expect(request.authorization).toBe(`Bearer ${API_KEY}`);
      }
      expect(harness.seen.length).toBeGreaterThan(0);
      for (const request of harness.seen) {
        expect(request.headerValues.join(" ")).not.toContain(API_KEY);
      }
    } finally {
      await harness.cleanup();
    }
  });

  it("is the provider's default, aimed at app.daytona.io in the configured region", async () => {
    const harness = await startHarness({ rest: true });
    const rest = harness.rest;
    if (!rest) throw new Error("missing REST stub");
    rest.settings.transientReads = 0;
    vi.stubGlobal("fetch", rest.fetch);
    try {
      const provider = createDaytonaComputerProvider({
        apiKey: API_KEY,
        controlSecret: CONTROL_SECRET,
        snapshot: SNAPSHOT,
        target: TARGET,
        controlFetch: harness.controlFetch,
      });
      await provider.computer(screenOn("m-default")).ensureRunning();
    } finally {
      vi.unstubAllGlobals();
    }
    try {
      expect(rest.requests.map((request) => `${request.method} ${request.host}`)).toContain(
        "POST app.daytona.io",
      );
      expect(rest.requests.every((request) => request.host === "app.daytona.io")).toBe(true);
      expect(rest.requests.find((request) => request.method === "POST")?.body).toMatchObject({
        name: sandboxName("m-default"),
        snapshot: SNAPSHOT,
        target: TARGET,
      });
    } finally {
      await harness.cleanup();
    }
  });
});
