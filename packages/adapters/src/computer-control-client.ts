import { createHmac } from "node:crypto";
import type { ComputerFrameRequest } from "@hush/contracts";
import {
  COMPUTER_FRAME_MAX_BYTES,
  ComputerFrameMetaSchema,
  ComputerFrameRequestSchema,
} from "@hush/contracts";
import type {
  ComputerAction,
  ComputerActOptions,
  ComputerExecOptions,
  ComputerFrameAnswer,
  ComputerObserveOptions,
  ComputerPage,
  ComputerPageOptions,
  ComputerScreenshot,
  ComputerStream,
  EgressRoute,
  ScreenRef,
} from "@hush/core";
import {
  ComputerChallengeError,
  ComputerChallengeSchema,
  ComputerFrameUnsupportedError,
  ComputerHandsOffError,
  ComputerPageUnsupportedError,
} from "@hush/core";
import * as z from "zod";

/**
 * Shared client for the hush computer control protocol (infra/computer/
 * control.py): bearer-token auth, JSON POST commands, bounded response reads,
 * and a multipart GET stream. Every computer adapter speaks the exact same
 * protocol and differs only in base URL, transport, and token. This module
 * must never log: the token is a credential and error bodies may describe user
 * activity.
 */

/**
 * A machine's control token for the cloud computers: hex HMAC-SHA256 of the
 * machine id under the deployment's control secret. Stable per machine,
 * distinct across machines, and never stored.
 */
export function controlTokenFor(controlSecret: string, machineId: string): string {
  return createHmac("sha256", controlSecret).update(machineId).digest("hex");
}

/**
 * A machine's password at the egress proxy (apps/egress), whose username is
 * the machine id: hex HMAC-SHA256 under the deployment's egress secret. The
 * proxy recomputes it, so the secret never enters a sandbox and rotating it
 * revokes every machine's login.
 */
export function egressPasswordFor(egressSecret: string, machineId: string): string {
  return createHmac("sha256", egressSecret).update(`hush-egress-v1:${machineId}`).digest("hex");
}

/**
 * A sandbox's password at the relay for a screen routed through its owner's
 * Mac, whose username is `link:<linkId>`. Its prefix keeps it from ever
 * passing as a machine login or a desktop's link login.
 */
export function relaySandboxPasswordFor(egressSecret: string, linkId: string): string {
  return createHmac("sha256", egressSecret).update(`hush-relay-sandbox-v1:${linkId}`).digest("hex");
}

/**
 * The owner's Mac's password for its link `linkId` at the relay, good until
 * `exp` (unix seconds). Only the API derives it, for the consenting device.
 */
export function relayDesktopPasswordFor(egressSecret: string, linkId: string, exp: number): string {
  return createHmac("sha256", egressSecret)
    .update(`hush-relay-desktop-v1:${linkId}:${exp}`)
    .digest("hex");
}

/** The egress proxy every browser on a cloud machine reaches the internet through. */
export interface ComputerEgress {
  /** The proxy's IPv4 literal or DNS name. */
  host: string;
  port: number;
  /** SHA-256 of the proxy certificate's DER, 64 lowercase hex characters; the machines pin it. */
  fingerprint: string;
  /** Per-deployment secret each machine's password derives from; never sent anywhere. */
  secret: string;
}

/** The control server's rule for a screen id (infra/computer/control.py); bot ids are UUIDs. */
export const SCREEN_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

/**
 * Routes that act on one screen. Files live in the machine's shared home,
 * so the file routes never name one.
 */
const SCREEN_ROUTES: ReadonlySet<string> = new Set([
  "/v1/shell",
  "/v1/observe",
  "/v1/act",
  "/v1/page",
]);
/** A page read may open an address and wait for it to load first. */
export const PAGE_REQUEST_TIMEOUT_MS = 45_000;

export const DEFAULT_EXEC_TIMEOUT_MS = 60_000;
export const EXEC_REQUEST_SLACK_MS = 10_000;
export const REQUEST_TIMEOUT_MS = 30_000;
export const ACT_REQUEST_TIMEOUT_MS = 120_000;
export const HEALTH_PROBE_TIMEOUT_MS = 2_000;
export const MAX_OBSERVE_RESPONSE_BYTES = 5 * 1024 * 1024;
export const MAX_RESPONSE_BYTES = 1024 * 1024;
// The control server caps file content at 1 MiB, but it serializes JSON with
// ASCII escaping, which can expand the content several-fold on the wire.
export const MAX_FILE_RESPONSE_BYTES = 8 * 1024 * 1024;
export const DEFAULT_STREAM_CONTENT_TYPE = "multipart/x-mixed-replace; boundary=hushframe";

export const ShellResponseSchema = z.object({
  exitCode: z.number().int(),
  stdout: z.string(),
  stderr: z.string(),
});
export const ObserveResponseSchema = z
  .object({
    /** Images from before the format option carry a PNG under this name alone. */
    pngBase64: z.string().min(1).optional(),
    jpegBase64: z.string().min(1).optional(),
    mediaType: z.enum(["image/png", "image/jpeg"]).optional(),
    width: z.number().int().min(1),
    height: z.number().int().min(1),
    screen: z.object({ width: z.number().int().min(1), height: z.number().int().min(1) }),
    /** The human check the screen's browser reports; older images send none. */
    challenge: ComputerChallengeSchema.nullable().optional(),
    /** Legacy site-gate marker; new runtimes omit it. */
    handsOff: z.boolean().optional(),
  })
  .refine(
    (shot) => shot.pngBase64 !== undefined || shot.jpegBase64 !== undefined,
    "A screenshot carries an image",
  );
export type ObserveResponse = z.infer<typeof ObserveResponseSchema>;

/** The control server's screenshot as the core sees it: one image and its type. */
export function screenshotOf(response: ObserveResponse): ComputerScreenshot {
  const { pngBase64, jpegBase64, mediaType: _declared, ...rest } = response;
  return jpegBase64 !== undefined
    ? { base64: jpegBase64, mediaType: "image/jpeg", ...rest }
    : { base64: pngBase64 ?? "", mediaType: "image/png", ...rest };
}

/** The /v1/observe body for the options; a plain body is the PNG of the screen now. */
export function observeRequestBody(options?: ComputerObserveOptions): Record<string, unknown> {
  return {
    ...(options?.maxWidth ? { maxWidth: options.maxWidth } : {}),
    ...(options?.format === "jpeg" ? { format: "jpeg" } : {}),
    ...(options?.settleMs ? { settleMs: options.settleMs } : {}),
  };
}

/** A /v1/frame request's hold, in ms; the answer names the header when it was honoured. */
export const FRAME_WAIT_HEADER = "x-hush-frame-wait";
export const FRAME_WAITED_HEADER = "x-hush-frame-waited";
/**
 * How the control server refuses the bot's /v1/act: while the screen shows a
 * human check, or under the retired site policy on an older runtime.
 * The legacy refusal never names the account or site.
 */
const RefusalSchema = z.discriminatedUnion("error", [
  z.object({
    error: z.literal("challenge"),
    challenge: ComputerChallengeSchema,
    performed: z.number().int().min(0).default(0),
  }),
  z.object({
    error: z.literal("hands_off"),
    performed: z.number().int().min(0).default(0),
  }),
]);

/** /v1/act's body; unattended remains run context for wire compatibility. */
export function actRequestBody(
  actions: ComputerAction[],
  options?: ComputerActOptions,
): { actions: ComputerAction[]; holder?: "owner"; unattended?: true } {
  return {
    actions,
    ...(options?.holder ? { holder: options.holder } : {}),
    ...(options?.unattended ? { unattended: true as const } : {}),
  };
}

/** /v1/shell's body; unattended no longer removes desktop access. */
export function shellRequestBody(
  command: string,
  timeoutMs: number,
  options?: ComputerExecOptions,
): { command: string; timeoutMs: number; unattended?: true } {
  return { command, timeoutMs, ...(options?.unattended ? { unattended: true as const } : {}) };
}
/** /v1/page's answer: the extension's page (null when no web page is open) and the screen's human check. */
export const PageResponseSchema = z.object({
  page: z
    .object({
      url: z.string(),
      title: z.string().default(""),
      total: z.number().int().min(0),
      text: z.string(),
      links: z.array(z.object({ text: z.string(), href: z.string() })).optional(),
    })
    .nullable(),
  challenge: ComputerChallengeSchema.nullable().optional(),
});
export const ReadFileResponseSchema = z.object({ content: z.string() });
export const ListFilesResponseSchema = z.object({
  entries: z.array(
    z.object({ name: z.string(), kind: z.enum(["file", "dir"]), size: z.number().int().min(0) }),
  ),
});
export const LooseResponseSchema = z.looseObject({});

export interface ComputerControlClientOptions {
  /** Control server origin, e.g. "http://127.0.0.1:49210" or "https://computer.example". */
  baseUrl: string;
  /** Bearer token; always redacted from error details. */
  token: string;
  /** Test/transport seam; defaults to the global fetch. */
  fetchImpl?: typeof fetch;
  /** Extra secrets to redact from error details alongside the token. */
  alsoRedact?: readonly string[];
  /**
   * Called when a request fails before an HTTP response arrives, so the
   * caller can invalidate its endpoint cache (the server may have moved).
   */
  onConnectionFailure?: () => void;
  /**
   * The screen this client drives on a shared machine; screen routes and the
   * stream carry it. Null or absent is the machine's default screen, which
   * every control server version serves.
   */
  screenId?: string | null;
}

export interface ComputerControlClient {
  request<T extends z.ZodType>(
    schema: T,
    pathname: string,
    body: unknown,
    limits: { timeoutMs: number; maxBytes: number },
  ): Promise<z.infer<T>>;
  /** True when GET /healthz answers OK; never throws. */
  probeHealth(): Promise<boolean>;
  /** Live multipart stream; the caller's signal ends it. */
  stream(signal: AbortSignal): Promise<ComputerStream>;
  frame(options: ComputerFrameRequest, signal: AbortSignal): Promise<ComputerFrameAnswer>;
  /**
   * The screen's page as text through POST /v1/page; a control server from
   * before the route throws ComputerPageUnsupportedError, and a human check
   * on the screen ComputerChallengeError, as /v1/act would.
   */
  page(options: ComputerPageOptions): Promise<ComputerPage | null>;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A 409 body in one of the control server's refusal shapes, as its error; null for any other. */
function refusalError(text: string): ComputerChallengeError | ComputerHandsOffError | null {
  let parsed: ReturnType<typeof RefusalSchema.safeParse>;
  try {
    parsed = RefusalSchema.safeParse(JSON.parse(text));
  } catch {
    return null;
  }
  if (!parsed.success) return null;
  const refusal = parsed.data;
  return refusal.error === "challenge"
    ? new ComputerChallengeError(refusal.challenge, refusal.performed)
    : new ComputerHandsOffError(refusal.performed);
}

/** A control server's non-2xx answer; the status lets callers tell a missing route apart. */
class ComputerControlStatusError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

/**
 * Hands a machine's control server its egress login, so its browsers leave
 * through the proxy and never directly. A 404 is a control server from before
 * egress (an image mid-rollout), whose browsers keep the sandbox's network;
 * any other failure throws, so the caller fails the boot closed.
 */
export async function configureEgress(
  client: ComputerControlClient,
  egress: ComputerEgress,
  machineId: string,
): Promise<void> {
  try {
    await client.request(
      LooseResponseSchema,
      "/v1/egress",
      {
        host: egress.host,
        port: egress.port,
        fingerprint: egress.fingerprint,
        username: machineId,
        password: egressPasswordFor(egress.secret, machineId),
      },
      { timeoutMs: REQUEST_TIMEOUT_MS, maxBytes: MAX_RESPONSE_BYTES },
    );
  } catch (error) {
    if (error instanceof ComputerControlStatusError && error.status === 404) return;
    throw error;
  }
}

/**
 * The most routes a control server takes (infra/computer/control.py): more
 * than every bot and task session an owner can have, (20 bots + the
 * assistant) x (1 + 20 sessions) = 441.
 */
export const MAX_EGRESS_ROUTES = 512;

/** A request on a screen routed through its owner's Mac that its machine cannot route. */
export const EGRESS_UNROUTED_MESSAGE =
  "This computer cannot use your Mac connection. Update its desktop and try again.";

/**
 * Hands a machine's control server the screens whose browsers leave through
 * their owner's Mac, replacing every route it held; any other screen keeps
 * the machine's login. Never sends more than MAX_EGRESS_ROUTES. Resolves with
 * the screens past the cap. An old control server (404) rejects active owner
 * routes rather than accepting a connection that would browse through hush.
 * An empty table keeps compatibility with static-only legacy computers.
 */
export async function configureEgressRoutes(
  client: ComputerControlClient,
  egress: ComputerEgress,
  routes: readonly EgressRoute[],
): Promise<ReadonlySet<string>> {
  const held = routes.slice(0, MAX_EGRESS_ROUTES);
  const passwords = held.map((route) => relaySandboxPasswordFor(egress.secret, route.linkId));
  try {
    await client.request(
      LooseResponseSchema,
      "/v1/egress/routes",
      {
        routes: held.map((route, index) => ({
          screen: route.screenId,
          username: `link:${route.linkId}`,
          password: passwords[index],
        })),
      },
      { timeoutMs: REQUEST_TIMEOUT_MS, maxBytes: MAX_RESPONSE_BYTES },
    );
  } catch (error) {
    if (error instanceof ComputerControlStatusError && error.status === 404) {
      if (routes.length > 0) throw new Error(EGRESS_UNROUTED_MESSAGE);
      return new Set();
    }
    const message = error instanceof Error ? error.message : "Computer control failed.";
    throw new Error(
      passwords.reduce((safe, secret) => safe.split(secret).join("[redacted]"), message),
    );
  }
  return new Set(routes.slice(MAX_EGRESS_ROUTES).map((route) => route.screenId));
}

/** What a cloud provider has handed its machines' control servers (createEgressSender). */
export interface EgressSender {
  /**
   * Before a request on `screen`: sends the machine's login and routes unless
   * the control server `key` names already got a send that covered this
   * screen. Rejects when they could not be sent, and for a screen its machine
   * holds no route for, so nothing reaches a browser before its egress is set.
   */
  ready(screen: ScreenRef, key: string, client: () => ComputerControlClient): Promise<void>;
  /**
   * A boot or a grant change: sends them again. Rejects unsupported owner
   * routes, so a caller never acknowledges a connection it could not apply.
   */
  send(screen: ScreenRef, key: string, client: () => ComputerControlClient): Promise<void>;
  /** The machine's control server may hold none of it: its next request sends again. */
  forget(machineId: string): void;
}

/**
 * Sends each machine's control server, which holds them in memory only, its
 * egress login and, with `routes`, its screens' routes as the grants stand
 * when the send starts. `key` names the control server and changes when it
 * does. Sends to a machine go one at a time, so the last to land is the
 * newest; a failed one is retried by the next request. A screen's first
 * request to a control server gets a send of its own unless one already
 * covered it, so a screen created since the last send (a new task session)
 * has its route before its browser is used.
 */
export function createEgressSender(
  egress: ComputerEgress | undefined,
  routes: ((screen: ScreenRef) => Promise<EgressRoute[]>) | undefined,
): EgressSender {
  // Keyed by machine id: the latest send, the control server it went to, and
  // the screens it covers (each existed before it read the routes).
  const sent = new Map<
    string,
    { key: string; screens: Set<string | null>; unrouted: Promise<ReadonlySet<string>> }
  >();
  // Keyed by machine id: the latest send, which the next one waits for.
  const sending = new Map<string, Promise<unknown>>();

  function start(
    login: ComputerEgress,
    screen: ScreenRef,
    key: string,
    client: () => ComputerControlClient,
  ): Promise<ReadonlySet<string>> {
    const { machineId } = screen;
    const last = sent.get(machineId);
    const screens = new Set(last?.key === key ? last.screens : []);
    screens.add(screen.screenId);
    const unrouted: Promise<ReadonlySet<string>> = (sending.get(machineId) ?? Promise.resolve())
      .catch(() => {})
      .then(async () => {
        const control = client();
        let unrouted: ReadonlySet<string> = new Set();
        if (routes) {
          // A fresh desktop has no login. Put its owner routes in place
          // before enabling the machine login, so its browsers cannot start
          // using cloud egress while the route lookup is pending.
          let timeout: ReturnType<typeof setTimeout> | undefined;
          const timedOut = new Promise<never>((_resolve, reject) => {
            timeout = setTimeout(
              () =>
                reject(new Error("The computer connection could not be configured. Try again.")),
              REQUEST_TIMEOUT_MS,
            );
          });
          try {
            const table = await Promise.race([routes(screen), timedOut]);
            unrouted = await configureEgressRoutes(control, login, table);
          } finally {
            clearTimeout(timeout);
          }
        }
        await configureEgress(control, login, machineId);
        return unrouted;
      })
      .catch((error: unknown) => {
        if (sent.get(machineId)?.unrouted === unrouted) sent.delete(machineId);
        throw error;
      });
    sent.set(machineId, { key, screens, unrouted });
    sending.set(machineId, unrouted);
    return unrouted;
  }

  return {
    async ready(screen, key, client) {
      if (!egress) return;
      const last = sent.get(screen.machineId);
      // Without routes, one login serves every screen of the control server.
      const covered =
        last !== undefined && last.key === key && (!routes || last.screens.has(screen.screenId));
      const unrouted = await (covered ? last.unrouted : start(egress, screen, key, client));
      if (screen.screenId !== null && unrouted.has(screen.screenId)) {
        throw new Error(EGRESS_UNROUTED_MESSAGE);
      }
    },
    async send(screen, key, client) {
      if (!egress) return;
      await start(egress, screen, key, client);
    },
    forget(machineId) {
      sent.delete(machineId);
    },
  };
}

/** Reads a response body up to maxBytes, failing instead of buffering more. */
export async function readBounded(response: Response, maxBytes: number): Promise<string> {
  return Buffer.from(await readBoundedBytes(response, maxBytes)).toString("utf8");
}

async function readBoundedBytes(response: Response, maxBytes: number): Promise<Uint8Array> {
  if (Number(response.headers.get("content-length")) > maxBytes) {
    await response.body?.cancel();
    throw new Error(`Computer control response exceeded ${maxBytes} bytes`);
  }
  if (!response.body) return new Uint8Array();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new Error(`Computer control response exceeded ${maxBytes} bytes`);
    }
    chunks.push(value);
  }
  return new Uint8Array(Buffer.concat(chunks));
}

export function createComputerControlClient(
  options: ComputerControlClientOptions,
): ComputerControlClient {
  const fetchImpl = options.fetchImpl ?? fetch;
  const secrets = [options.token, ...(options.alsoRedact ?? [])];
  const screenId = options.screenId ?? null;
  const streamPath =
    screenId === null ? "/v1/stream" : `/v1/stream?screen=${encodeURIComponent(screenId)}`;

  function redact(text: string): string {
    let safe = text;
    for (const secret of secrets) {
      if (secret) safe = safe.split(secret).join("[redacted]");
    }
    return safe.slice(0, 500);
  }

  const client: ComputerControlClient = {
    async page(pageOptions): Promise<ComputerPage | null> {
      const body = {
        ...(pageOptions.url ? { url: pageOptions.url, newTab: pageOptions.newTab ?? false } : {}),
        ...(pageOptions.offset !== undefined ? { offset: pageOptions.offset } : {}),
        ...(pageOptions.limit !== undefined ? { limit: pageOptions.limit } : {}),
        ...(pageOptions.links !== undefined ? { links: pageOptions.links } : {}),
      };
      let answer: z.infer<typeof PageResponseSchema>;
      try {
        answer = await client.request(PageResponseSchema, "/v1/page", body, {
          timeoutMs: PAGE_REQUEST_TIMEOUT_MS,
          maxBytes: MAX_RESPONSE_BYTES,
        });
      } catch (error) {
        if (error instanceof ComputerControlStatusError && error.status === 404)
          throw new ComputerPageUnsupportedError();
        if (error instanceof ComputerControlStatusError && error.status === 503)
          throw new Error("The screen's browser did not answer. Open it and try again.");
        throw error;
      }
      return answer.page ? { ...answer.page, challenge: answer.challenge ?? null } : null;
    },

    async request<T extends z.ZodType>(
      schema: T,
      pathname: string,
      body: unknown,
      limits: { timeoutMs: number; maxBytes: number },
    ): Promise<z.infer<T>> {
      const payloadBody =
        screenId !== null && SCREEN_ROUTES.has(pathname) && isPlainObject(body)
          ? { ...body, screen: screenId }
          : body;
      let response: Response;
      try {
        response = await fetchImpl(`${options.baseUrl}${pathname}`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${options.token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify(payloadBody),
          redirect: "error",
          signal: AbortSignal.timeout(limits.timeoutMs),
        });
      } catch (error) {
        options.onConnectionFailure?.();
        throw error instanceof DOMException && error.name === "TimeoutError"
          ? new Error(`Computer control ${pathname} timed out.`)
          : new Error(`Computer control ${pathname} is unreachable. Is the computer running?`);
      }
      const text = await readBounded(response, limits.maxBytes);
      if (!response.ok) {
        const refusal = response.status === 409 ? refusalError(text) : null;
        if (refusal) throw refusal;
        throw new ComputerControlStatusError(
          `Computer control ${pathname} failed (${response.status}): ${redact(text)}`,
          response.status,
        );
      }
      let payload: unknown;
      try {
        payload = text.trim() === "" ? {} : JSON.parse(text);
      } catch {
        throw new Error(`Computer control ${pathname} returned a malformed response.`);
      }
      const parsed = schema.safeParse(payload);
      if (!parsed.success) {
        throw new Error(`Computer control ${pathname} returned an unexpected response shape.`);
      }
      return parsed.data;
    },

    async probeHealth(): Promise<boolean> {
      try {
        const response = await fetchImpl(`${options.baseUrl}/healthz`, {
          headers: { authorization: `Bearer ${options.token}` },
          redirect: "error",
          signal: AbortSignal.timeout(HEALTH_PROBE_TIMEOUT_MS),
        });
        await response.body?.cancel();
        return response.ok;
      } catch {
        return false;
      }
    },

    async frame(frameOptions, signal): Promise<ComputerFrameAnswer> {
      const parsedOptions = ComputerFrameRequestSchema.safeParse(frameOptions);
      if (!parsedOptions.success) throw new Error("Invalid computer frame request.");
      signal.throwIfAborted();
      const query = new URLSearchParams();
      if (screenId !== null) query.set("screen", screenId);
      if (parsedOptions.data.after !== undefined) query.set("after", parsedOptions.data.after);
      if (parsedOptions.data.maxWidth !== undefined) {
        query.set("maxWidth", String(parsedOptions.data.maxWidth));
      }
      const suffix = query.size ? `?${query}` : "";
      // The hold rides in a header: an image from before holds ignores it
      // and answers at once, where an unknown query field would be refused.
      const waitMs = parsedOptions.data.waitMs;
      const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS + (waitMs ?? 0));
      const requestSignal = AbortSignal.any([signal, timeout]);
      let response: Response;
      try {
        response = await fetchImpl(`${options.baseUrl}/v1/frame${suffix}`, {
          headers: {
            authorization: `Bearer ${options.token}`,
            ...(waitMs !== undefined ? { [FRAME_WAIT_HEADER]: String(waitMs) } : {}),
          },
          redirect: "error",
          signal: requestSignal,
        });
      } catch {
        signal.throwIfAborted();
        options.onConnectionFailure?.();
        throw new Error(
          timeout.aborted
            ? "Computer control /v1/frame timed out."
            : "Computer control /v1/frame is unreachable. Is the computer running?",
        );
      }
      const waited = response.headers.get(FRAME_WAITED_HEADER) === "1";
      if (response.status === 404 || response.status === 204) {
        await response.body?.cancel();
        if (response.status === 404) throw new ComputerFrameUnsupportedError();
        return { frame: null, waited };
      }
      if (!response.ok) {
        const message = await readBounded(response, MAX_RESPONSE_BYTES).catch(() => "");
        throw new Error(
          `Computer control /v1/frame failed (${response.status}): ${redact(message)}`,
        );
      }
      const contentType = response.headers.get("content-type")?.split(";", 1)[0]?.trim();
      const metadata = response.headers.get("x-hush-frame");
      let decoded: unknown;
      try {
        decoded = metadata && metadata.length <= 2048 ? JSON.parse(metadata) : null;
      } catch {
        decoded = null;
      }
      const meta = ComputerFrameMetaSchema.safeParse(decoded);
      if (
        response.status !== 200 ||
        (contentType !== "image/jpeg" && contentType !== "image/png") ||
        !meta.success
      ) {
        await response.body?.cancel();
        throw new Error("Computer control /v1/frame returned an unexpected response shape.");
      }
      const bytes = await readBoundedBytes(response, COMPUTER_FRAME_MAX_BYTES);
      signal.throwIfAborted();
      if (!bytes.byteLength) throw new Error("Computer control /v1/frame returned an empty image.");
      return { frame: { meta: meta.data, contentType, bytes }, waited };
    },

    async stream(signal: AbortSignal): Promise<ComputerStream> {
      // The caller's signal ends the stream; the timer only bounds the connect.
      const controller = new AbortController();
      const onAbort = () => controller.abort(signal.reason);
      if (signal.aborted) onAbort();
      else signal.addEventListener("abort", onAbort, { once: true });
      const connectTimer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
      let response: Response;
      try {
        response = await fetchImpl(`${options.baseUrl}${streamPath}`, {
          headers: { authorization: `Bearer ${options.token}` },
          redirect: "error",
          signal: controller.signal,
        });
      } catch {
        signal.removeEventListener("abort", onAbort);
        options.onConnectionFailure?.();
        throw new Error("Computer control /v1/stream is unreachable. Is the computer running?");
      } finally {
        clearTimeout(connectTimer);
      }
      if (!response.ok || !response.body) {
        const text = await readBounded(response, MAX_RESPONSE_BYTES).catch(() => "");
        signal.removeEventListener("abort", onAbort);
        throw new Error(`Computer control /v1/stream failed (${response.status}): ${redact(text)}`);
      }
      return {
        contentType: response.headers.get("content-type") ?? DEFAULT_STREAM_CONTENT_TYPE,
        body: response.body,
      };
    },
  };
  return client;
}
