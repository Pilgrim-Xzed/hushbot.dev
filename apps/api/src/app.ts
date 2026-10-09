import type { HttpBindings } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import type { ComputerSurface, SystemStatus } from "@hush/contracts";
import {
  COMPUTER_FRAME_MAX_BYTES,
  ComputerFrameMetaSchema,
  ComputerFrameRequestSchema,
} from "@hush/contracts";
import type {
  AgentCardProvider,
  AgentMailProvider,
  AgentRuntime,
  BillingProvider,
  BotComputer,
  ChatImageStore,
  Computer,
  ComputerProvider,
  ComputerProviders,
  Repos,
} from "@hush/core";
import {
  authenticate,
  botComputerFor,
  COMPUTER_IDLE_MS,
  ComputerFrameUnsupportedError,
  createBotEvents,
  createBotLocks,
  createComputerBoots,
  createComputerControl,
  createLiveRuns,
  createLocalBillingProvider,
  createRunExecutor,
  fireDueSchedules,
  isChatImageBotId,
  isChatImageId,
  isLocalGrantActive,
  isSessionValid,
  localComputerFor,
  reconcileStaleRuns,
  requireComputerStart,
  validateChatImage,
} from "@hush/core";
import { RPCHandler } from "@orpc/server/fetch";
import type { Context } from "hono";
import { Hono } from "hono";
import type { SessionCookieOptions } from "./cookies.js";
import {
  clearedSessionCookie,
  readSessionToken,
  sessionCookie,
  sessionCookieName,
} from "./cookies.js";
import { createDesktopDownloadApp, DESKTOP_DOWNLOAD_PREFIX } from "./desktop-download.js";
import { createDesktopUpdatesApp, DESKTOP_UPDATES_PREFIX } from "./desktop-updates.js";
import type { TrustedProxy } from "./hosting.js";
import { clientAddressBehind } from "./hosting.js";
import { requestGuard, resolveWebOrigins } from "./request-guard.js";
import type { RequestContext } from "./router.js";
import { createRouter } from "./router.js";
import { SCHEDULE_TICK_MS, startScheduler } from "./scheduler.js";
import { watchSession } from "./session-watch.js";

const DEFAULT_API_PORT = 3102;
/** How often a long-lived stream re-checks that its session still exists. */
export const SESSION_RECHECK_MS = 15_000;

export interface AppOptions {
  repos: Repos;
  mailProvider?: AgentMailProvider | null;
  cardProvider?: AgentCardProvider | null;
  cardReturnUrl?: string | null;
  now?: () => Date;
  /** Defaults to NODE_ENV=production so local development stays on plain http. */
  secureCookies?: boolean;
  /** Null when no model is configured; chat runs then fail fast and visibly. */
  runtime?: AgentRuntime | null;
  /** The model Confidential bots run on; null leaves them without one, never on `runtime`. */
  privateRuntime?: AgentRuntime | null;
  computers?: ComputerProviders | null;
  /**
   * The owner's own machine, additive to and independent of computerType.
   * Null when the host backend is off.
   */
  localComputers?: ComputerProvider | null;
  /** Catalog id of the connected model, for system.status only. */
  model?: string | null;
  /** Values that must never appear in persisted errors (e.g. the API key). */
  secrets?: string[];
  /** Stops a machine nobody has used for this long; 0 never does. */
  computerIdleMs?: number;
  /** The port this API listens on; names the plain-http session cookie. */
  port?: number;
  /** Browser origins allowed to call the API; defaults to the local web app. */
  allowedOrigins?: readonly string[];
  /** Collects payment for plans; defaults to the local provider (instant, free). */
  billing?: BillingProvider;
  /** How often open streams re-check their session; defaults to SESSION_RECHECK_MS. */
  sessionRecheckMs?: number;
  /** How often due schedules fire; defaults to SCHEDULE_TICK_MS, and 0 never fires them. */
  scheduleTickMs?: number;
  /** First-party storage for screenshots explicitly shared into chat. */
  images?: ChatImageStore;
  /** The built web app to serve on this origin; null (development) leaves that to Vite. */
  webDist?: string | null;
  /** The reverse proxy trusted for the client address; defaults to none. */
  trustedProxy?: TrustedProxy;
  /** Required to create an account when set (HUSH_ACCESS_CODE); defaults to open sign-up. */
  accessCode?: string | null;
  /**
   * Where the desktop update feed reads its files (HUSH_DESKTOP_UPDATES_UPSTREAM);
   * null answers 404 under /desktop/updates.
   */
  desktopUpdatesUpstream?: string | null;
}

/** Stands in when no model is configured: sends succeed, runs fail fast. */
const disconnectedRuntime: AgentRuntime = {
  inference: "standard",
  async *run() {
    yield { type: "error" as const, message: "No model connected." };
  },
};

/** Stands in when no private model is configured: Confidential runs fail fast. */
const disconnectedPrivateRuntime: AgentRuntime = {
  inference: "standard",
  async *run() {
    yield { type: "error" as const, message: "No private model connected." };
  },
};

/**
 * Which cloud backend serves a slot (cloud, or confidential, which reuses it);
 * every non-Daytona provider reports as E2B.
 */
function cloudBackend(provider: ComputerProvider | null): SystemStatus["computers"]["cloud"] {
  if (!provider) return "none";
  return provider.kind === "daytona" ? "daytona" : "e2b";
}

/** Which backend serves the container slot; every non-microsandbox provider reports as Docker. */
function containerBackend(
  provider: ComputerProvider | null,
): SystemStatus["computers"]["container"] {
  if (!provider) return "none";
  return provider.kind === "microsandbox" ? "microsandbox" : "docker";
}

/** Whether the owner's own machine ("your computer") is available at all. */
function hostBackend(provider: ComputerProvider | null): SystemStatus["computers"]["host"] {
  return provider ? "macos" : "none";
}

/**
 * Passes the stream through, calling `closed` once it ends, fails or is
 * cancelled; `stop` ends it early.
 */
function untilClosed(
  body: ReadableStream<Uint8Array>,
  closed: () => void,
  stop: AbortSignal,
): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  // Stopping ends the stream cleanly: a pending read resolves as done.
  stop.addEventListener("abort", () => void reader.cancel().catch(() => {}), { once: true });
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          closed();
          controller.close();
        } else {
          controller.enqueue(value);
        }
      } catch (error) {
        closed();
        controller.error(error);
      }
    },
    async cancel(reason) {
      closed();
      await reader.cancel(reason);
    },
  });
}

/** The connecting socket's address under @hono/node-server; undefined without one (tests). */
function clientAddressOf(c: Context): string | undefined {
  const bindings = c.env as Partial<HttpBindings> | undefined;
  return bindings?.incoming?.socket?.remoteAddress;
}

const API_PREFIXES = [
  "/rpc",
  "/computers",
  "/chat-images",
  "/healthz",
  DESKTOP_UPDATES_PREFIX,
  DESKTOP_DOWNLOAD_PREFIX,
];

/** True for paths the API owns; the web app never answers for them. */
function isApiPath(requestPath: string): boolean {
  return API_PREFIXES.some(
    (prefix) => requestPath === prefix || requestPath.startsWith(`${prefix}/`),
  );
}

/** Hashed build assets never change; everything else, index.html above all, is revalidated. */
// Vite's bundles carry a content hash and never change; the shared art and
// fonts under /assets do not, so they revalidate hourly; pages every time.
const HASHED_BUNDLE = /^\/assets\/[^/]+-[A-Za-z0-9_-]{8}\.(js|css)$/;

function cacheControlFor(requestPath: string): string {
  if (HASHED_BUNDLE.test(requestPath)) return "public, max-age=31536000, immutable";
  return requestPath.startsWith("/assets/") ? "public, max-age=3600" : "no-cache";
}

/**
 * The built web app on the API's own origin: its files as they are, and
 * index.html for any other GET, since the app routes by fragment. API paths
 * never fall through to it. The headers keep the app out of frames and keep
 * referrers at home; they are set before the file middleware builds its
 * response, which is the only moment they can be.
 */
function serveWebApp(app: Hono, root: string, secure: boolean): void {
  const files = serveStatic({ root });
  const fallback = serveStatic({ root, path: "index.html" });
  app.use("*", async (c, next) => {
    if (isApiPath(c.req.path) || (c.req.method !== "GET" && c.req.method !== "HEAD")) {
      return next();
    }
    c.header("cache-control", cacheControlFor(c.req.path));
    c.header("x-content-type-options", "nosniff");
    c.header("x-frame-options", "DENY");
    c.header("referrer-policy", "no-referrer");
    if (secure) c.header("strict-transport-security", "max-age=31536000");
    await next();
  });
  app.get("*", (c, next) => (isApiPath(c.req.path) ? next() : files(c, next)));
  app.get("*", (c, next) => (isApiPath(c.req.path) ? next() : fallback(c, next)));
}

export function createApp(options: AppOptions): Hono {
  const now = options.now ?? (() => new Date());
  const secure = options.secureCookies ?? process.env.NODE_ENV === "production";
  const cookie: SessionCookieOptions = {
    name: sessionCookieName(secure, options.port ?? DEFAULT_API_PORT),
    secure,
  };
  const sessionRecheckMs = options.sessionRecheckMs ?? SESSION_RECHECK_MS;
  const allowedOrigins = options.allowedOrigins ?? resolveWebOrigins({});
  const trustedProxy = options.trustedProxy ?? "none";
  const runtime = options.runtime ?? null;
  const computers = options.computers ?? null;
  const localComputers = options.localComputers ?? null;
  const events = createBotEvents(options.repos.events, options.repos.bots);
  const liveRuns = createLiveRuns();
  const locks = createBotLocks();
  const control = createComputerControl({ events });
  const idleMs = options.computerIdleMs ?? COMPUTER_IDLE_MS;
  const boots = createComputerBoots({
    events,
    now,
    control,
    idleMs,
    async authorizeStart(botId) {
      const bot = await options.repos.bots.findById(botId);
      if (!bot) throw new Error("Bot not found");
      await requireComputerStart({ repos: options.repos, now }, bot.userId, botId);
    },
  });
  // Machines an earlier process left running are idle-stopped like any other.
  // Every bot on a shared machine is adopted onto it, so each hears its stop.
  if (computers && idleMs > 0) {
    void (async () => {
      for (const bot of await options.repos.bots.listAll()) {
        const target = botComputerFor(computers, bot);
        if (target) await boots.adopt(bot.id, target);
      }
    })().catch(() => {});
  }
  const executor = createRunExecutor({
    repos: options.repos,
    events,
    liveRuns,
    runtime: runtime ?? disconnectedRuntime,
    privateRuntime: options.privateRuntime ?? disconnectedPrivateRuntime,
    computers,
    localComputers,
    boots,
    control,
    now,
    locks,
    secrets: options.secrets,
    images: options.images,
    mailProvider: options.mailProvider,
  });
  // Close out runs stranded by a previous process so bots accept sends again.
  const reconciled = reconcileStaleRuns({ repos: options.repos, events, now, locks }).catch(
    () => {},
  );
  const scheduleTickMs = options.scheduleTickMs ?? SCHEDULE_TICK_MS;
  if (scheduleTickMs > 0) {
    // Every tick waits for that, so a stranded run never makes a bot look busy.
    startScheduler(async () => {
      await reconciled;
      await fireDueSchedules({ repos: options.repos, events, now, locks, executor });
    }, scheduleTickMs);
  }
  const rpc = new RPCHandler(
    createRouter({
      repos: options.repos,
      mailProvider: options.mailProvider,
      cardProvider: options.cardProvider,
      cardReturnUrl: options.cardReturnUrl,
      now,
      events,
      liveRuns,
      executor,
      computers,
      localComputers,
      boots,
      control,
      locks,
      billing: options.billing ?? createLocalBillingProvider(),
      sessionRecheckMs,
      accessCode: options.accessCode ?? null,
      system: {
        modelConnected: runtime !== null,
        privateModelConnected: (options.privateRuntime ?? null) !== null,
        model: runtime ? (options.model ?? null) : null,
        computers: {
          confidential: cloudBackend(computers?.confidential ?? null),
          cloud: cloudBackend(computers?.cloud ?? null),
          container: containerBackend(computers?.container ?? null),
          host: hostBackend(localComputers),
        },
      },
    }),
  );

  const services = { repos: options.repos, now };
  /**
   * The caller's session for a plain (non-RPC) route, re-issuing a renewed
   * cookie and dropping a stale one, like the RPC auth middleware.
   */
  const sessionOf = async (c: Context) => {
    const token = readSessionToken(c.req.header("cookie"), cookie.name);
    if (!token) return null;
    const session = await authenticate(services, token);
    if (!session) {
      c.header("set-cookie", clearedSessionCookie(cookie), { append: true });
      return null;
    }
    if (session.renewed) {
      c.header("set-cookie", sessionCookie(cookie, token, session.expiresAt, now()), {
        append: true,
      });
    }
    return { user: session.user, token };
  };

  /** "local" when the request asks for the owner's own machine, else "own". */
  const surfaceOf = (c: Context): ComputerSurface =>
    c.req.query("surface") === "local" ? "local" : "own";

  /**
   * The owner's authorized screen for the requested surface, or a refusal. The own surface is the bot's own screen on
   * its machine, never another bot's; `own` names that machine for the boot
   * registry. The local surface is resolved independently of computerType and
   * gated by an active grant. View-only: a screen request must never boot.
   */
  const ownedScreen = async (
    c: Context,
    botId: string,
    surface: ComputerSurface,
  ): Promise<{ computer: Computer; own: BotComputer | null } | Response> => {
    c.header("cache-control", "no-store");
    const session = await sessionOf(c);
    if (!session) return c.json({ error: "unauthorized" }, 401);
    const bot = await options.repos.bots.findById(botId);
    if (!bot || bot.userId !== session.user.id) return c.json({ error: "not found" }, 404);
    let computer: Computer | null;
    let own: BotComputer | null = null;
    if (surface === "local") {
      const grant = await options.repos.localGrants.findByBot(bot.id).catch(() => null);
      computer = localComputerFor(localComputers, isLocalGrantActive(grant));
    } else {
      own = botComputerFor(computers, bot);
      computer = own?.computer ?? null;
    }
    if (!computer) return c.json({ error: "off" }, 404);
    return { computer, own };
  };

  const runningScreen = async (c: Context, botId: string, surface: ComputerSurface) => {
    const screen = await ownedScreen(c, botId, surface);
    if (screen instanceof Response) return screen;
    const { computer } = screen;
    const state = await computer.status().catch(() => "error" as const);
    if (state === "starting") return c.json({ error: "starting" }, 409);
    if (state !== "running") return c.json({ error: "off" }, 404);
    return screen;
  };

  const app = new Hono();
  // Request-time failures answer quietly: Hono's default handler would print
  // the error (and its driver details) to the console.
  app.onError((_error, c) => c.json({ error: "internal" }, 500));
  app.get("/healthz", (c) => c.json({ ok: true }));
  // The desktop updater's feed: no session, no guard, no cookies (see desktop-updates.ts).
  app.route(
    DESKTOP_UPDATES_PREFIX,
    createDesktopUpdatesApp({ upstream: options.desktopUpdatesUpstream ?? null }),
  );
  // The landing page's "Download for Mac": always the newest published build.
  app.route(
    DESKTOP_DOWNLOAD_PREFIX,
    createDesktopDownloadApp({ upstream: options.desktopUpdatesUpstream ?? null }),
  );
  // Everything that acts on the session cookie refuses cross-site callers.
  const guard = requestGuard(allowedOrigins);
  app.use("/rpc/*", guard);
  app.use("/computers/*", guard);
  app.use("/chat-images/*", async (c, next) => {
    c.header("cache-control", "no-store");
    c.header("x-content-type-options", "nosniff");
    c.header("cross-origin-resource-policy", "same-origin");
    c.header("content-security-policy", "default-src 'none'; sandbox");
    await next();
  });
  app.use("/chat-images/*", guard);
  app.get("/chat-images/:botId/:imageId", async (c) => {
    const session = await sessionOf(c);
    if (!session) return c.json({ error: "unauthorized" }, 401);
    const botId = c.req.param("botId");
    const imageId = c.req.param("imageId");
    if (!isChatImageBotId(botId) || !isChatImageId(imageId)) {
      return c.json({ error: "not found" }, 404);
    }
    const bot = await options.repos.bots.findById(botId);
    if (!bot || bot.userId !== session.user.id || !options.images) {
      return c.json({ error: "not found" }, 404);
    }
    const image = await options.images.get(botId, imageId).catch(() => null);
    // A slow disk read must not outlive logout or an ownership change.
    if (!(await isSessionValid(services, session.token))) {
      return c.json({ error: "unauthorized" }, 401);
    }
    const current = await options.repos.bots.findById(botId);
    if (!current || current.userId !== session.user.id || !image || image.id !== imageId) {
      return c.json({ error: "not found" }, 404);
    }
    try {
      validateChatImage({ botId, ...image });
    } catch {
      return c.json({ error: "not found" }, 404);
    }
    c.header("content-type", image.mediaType);
    c.header("content-length", String(image.bytes.byteLength));
    c.header("content-disposition", "inline");
    return c.body(new Uint8Array(image.bytes));
  });
  app.get("/computers/:botId/frame", async (c) => {
    const botId = c.req.param("botId");
    const surface = surfaceOf(c);
    // Authorization is checked for every frame. The control request itself
    // proves reachability: no extra provider/CLI status round trip per frame.
    const screen = await ownedScreen(c, botId, surface);
    if (screen instanceof Response) return screen;
    const { computer, own } = screen;
    const after = c.req.query("after");
    const maxWidth = c.req.query("maxWidth");
    const request = ComputerFrameRequestSchema.safeParse({
      ...(after !== undefined ? { after } : {}),
      ...(maxWidth !== undefined ? { maxWidth: Number(maxWidth) } : {}),
    });
    if (!request.success) return c.json({ error: "invalid frame request" }, 400);
    if (!computer.frame) return c.json({ error: "unsupported" }, 501);
    try {
      const frame = await computer.frame(request.data, c.req.raw.signal);
      // A logout or grant revocation during capture must not release its pixels.
      const token = readSessionToken(c.req.header("cookie"), cookie.name);
      if (!token || !(await isSessionValid(services, token))) {
        return c.json({ error: "unauthorized" }, 401);
      }
      if (surface === "local") {
        const grant = await options.repos.localGrants.findByBot(botId).catch(() => null);
        if (!isLocalGrantActive(grant)) return c.json({ error: "off" }, 404);
      }
      if (c.req.raw.signal.aborted) return new Response(null, { status: 499 });
      // Opening a view counts as use, passive frame polling must not defeat
      // the computer's idle shutdown policy.
      if (own && request.data.after === undefined) boots.touch(botId, own);
      if (frame === null) return c.body(null, 204);
      const meta = ComputerFrameMetaSchema.safeParse(frame.meta);
      if (
        !meta.success ||
        (frame.contentType !== "image/jpeg" && frame.contentType !== "image/png") ||
        frame.bytes.length === 0 ||
        frame.bytes.length > COMPUTER_FRAME_MAX_BYTES
      ) {
        return c.json({ error: "invalid frame" }, 502);
      }
      return c.body(new Uint8Array(frame.bytes), 200, {
        "content-type": frame.contentType,
        "x-hush-frame": JSON.stringify(meta.data),
      });
    } catch (error) {
      if (error instanceof ComputerFrameUnsupportedError) {
        return c.json({ error: "unsupported" }, 501);
      }
      return c.json({ error: "off" }, 404);
    }
  });
  app.get("/computers/:botId/screen.png", async (c) => {
    const screen = await runningScreen(c, c.req.param("botId"), surfaceOf(c));
    if (screen instanceof Response) return screen;
    const { computer } = screen;
    try {
      const { pngBase64 } = await computer.observe();
      return c.body(new Uint8Array(Buffer.from(pngBase64, "base64")), 200, {
        "content-type": "image/png",
      });
    } catch {
      return c.json({ error: "off" }, 404);
    }
  });
  app.get("/computers/:botId/stream", async (c) => {
    const botId = c.req.param("botId");
    const token = readSessionToken(c.req.header("cookie"), cookie.name);
    const screen = await runningScreen(c, botId, surfaceOf(c));
    if (screen instanceof Response) return screen;
    const { computer, own } = screen;
    // Opening and closing the bot's own screen count as use of its machine, so
    // an open screen doesn't keep it up forever; the owner's own machine is
    // never in the boot registry, so its view never touches it.
    const touch = own ? () => boots.touch(botId, own) : () => {};
    touch();
    // A session that ends while the screen is open (logout, expiry) closes it.
    const watch = watchSession(
      c.req.raw.signal,
      async () => token !== undefined && (await isSessionValid(services, token)),
      sessionRecheckMs,
    );
    let closed = false;
    const release = () => {
      if (closed) return;
      closed = true;
      watch.stop();
      touch();
    };
    const signal = watch.signal;
    signal.addEventListener("abort", release, { once: true });
    try {
      // The client going away, or the session ending, aborts the upstream capture with it.
      const { contentType, body } = await computer.stream(signal);
      return c.body(untilClosed(body, release, signal), 200, { "content-type": contentType });
    } catch {
      release();
      return c.json({ error: "off" }, 404);
    }
  });
  app.use("/rpc/*", async (c, next) => {
    // Handlers queue cookie writes here; they are appended after the RPC
    // response exists so the handler owns the response envelope.
    const pending: string[] = [];
    const context: RequestContext = {
      cookies: {
        token: readSessionToken(c.req.header("cookie"), cookie.name),
        set: (token, expiresAt) => pending.push(sessionCookie(cookie, token, expiresAt, now())),
        clear: () => pending.push(clearedSessionCookie(cookie)),
      },
      clientAddress: clientAddressBehind(
        trustedProxy,
        clientAddressOf(c),
        c.req.header("x-forwarded-for"),
        c.req.header("cf-connecting-ip"),
      ),
    };
    const { matched, response } = await rpc.handle(c.req.raw, { prefix: "/rpc", context });
    if (matched) {
      const out = c.newResponse(response.body, response);
      for (const cookie of pending) out.headers.append("set-cookie", cookie);
      if (out.headers.get("content-type")?.startsWith("text/event-stream")) {
        // A live stream must reach the browser frame by frame: no proxy or
        // CDN may buffer or transform it on the way.
        out.headers.set("cache-control", "no-cache, no-transform");
        out.headers.set("x-accel-buffering", "no");
      }
      return out;
    }
    await next();
  });
  if (options.webDist) serveWebApp(app, options.webDist, secure);
  return app;
}
