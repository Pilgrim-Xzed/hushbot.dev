import type { ComputerFrameMeta } from "@hush/contracts";
import { COMPUTER_FRAME_MAX_BYTES, ComputerFrameMetaSchema } from "@hush/contracts";
import type { Accessor } from "solid-js";
import { createEffect, createSignal, on, onCleanup, untrack } from "solid-js";
import { createDocumentVisibility } from "./solid/document-visibility";

/**
 * The live screen requests the next frame only after drawing the previous one.
 * Providers without frame support fall back to the multipart stream. Both
 * paths report connection state and preserve physical screen coordinates.
 */

/** Pixel size of a desktop. */
export type ScreenSize = { width: number; height: number };

/**
 * One part of the stream: an encoded image, its declared type and, when the
 * server scaled it down, the size of the screen it shows (X-Screen-Size).
 */
export type ComputerFrame = { bytes: Uint8Array<ArrayBuffer>; type: string; screen?: ScreenSize };

export type MultipartParser = {
  /** Feeds the next chunk of the body; returns every frame it completed. */
  push(chunk: Uint8Array): ComputerFrame[];
};

const DASH = 0x2d;
const MAX_HEADER_BYTES = 8 * 1024;
const MAX_PART_BYTES = 32 * 1024 * 1024;
const MAX_SCREEN_SIDE = 16_384;
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const LINE_END = encoder.encode("\r\n");
const HEAD_END = encoder.encode("\r\n\r\n");

function matchesAt(bytes: Uint8Array, pattern: Uint8Array, at: number): boolean {
  for (let offset = 0; offset < pattern.length; offset += 1) {
    if (bytes[at + offset] !== pattern[offset]) return false;
  }
  return true;
}

function indexOf(bytes: Uint8Array, pattern: Uint8Array, from = 0): number {
  for (let at = from; at + pattern.length <= bytes.length; at += 1) {
    if (matchesAt(bytes, pattern, at)) return at;
  }
  return -1;
}

function concat(head: Uint8Array<ArrayBuffer>, tail: Uint8Array): Uint8Array<ArrayBuffer> {
  if (head.length === 0) return tail.slice();
  const joined = new Uint8Array(head.length + tail.length);
  joined.set(head);
  joined.set(tail, head.length);
  return joined;
}

type PartHeaders = { type: string; length: number | null; screen?: ScreenSize };

function parseScreenSize(value: string): ScreenSize | undefined {
  const match = /^(\d{1,5})x(\d{1,5})$/.exec(value);
  if (!match) return undefined;
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (width < 1 || height < 1 || width > MAX_SCREEN_SIDE || height > MAX_SCREEN_SIDE) {
    return undefined;
  }
  return { width, height };
}

function parsePartHeaders(text: string): PartHeaders {
  const headers: PartHeaders = { type: "", length: null };
  for (const line of text.split("\r\n")) {
    const colon = line.indexOf(":");
    if (colon < 0) continue;
    const name = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (name === "content-type") headers.type = value;
    else if (name === "content-length" && /^\d+$/.test(value)) {
      const declared = Number(value);
      headers.length = declared <= MAX_PART_BYTES ? declared : null;
    } else if (name === "x-screen-size") {
      const screen = parseScreenSize(value);
      if (screen) headers.screen = screen;
    }
  }
  return headers;
}

/**
 * Splits a multipart body into frames as its bytes arrive. A part's
 * Content-Length completes it the moment its last byte lands; without one,
 * the part ends where the next boundary begins. Malformed parts are skipped
 * and the parser resyncs on the next boundary.
 */
export function createMultipartParser(boundary: string): MultipartParser {
  const delimiter = encoder.encode(`--${boundary}`);
  const bodyEnd = encoder.encode(`\r\n--${boundary}`);
  let buffer: Uint8Array<ArrayBuffer> = new Uint8Array(0);
  let phase: "delimiter" | "headers" | "body" | "done" = "delimiter";
  let part: PartHeaders = { type: "", length: null };

  return {
    push(chunk) {
      const frames: ComputerFrame[] = [];
      if (phase === "done") return frames;
      buffer = concat(buffer, chunk);
      for (;;) {
        if (phase === "delimiter") {
          const at = indexOf(buffer, delimiter);
          if (at < 0) {
            // Keep only a tail that could begin a delimiter split across chunks.
            buffer = buffer.slice(Math.max(0, buffer.length - delimiter.length + 1));
            break;
          }
          const after = at + delimiter.length;
          if (buffer.length < after + 2) {
            buffer = buffer.slice(at);
            break;
          }
          if (buffer[after] === DASH && buffer[after + 1] === DASH) {
            phase = "done";
            buffer = new Uint8Array(0);
            break;
          }
          const lineEnd = indexOf(buffer, LINE_END, after);
          if (lineEnd < 0) {
            if (buffer.length - after <= MAX_HEADER_BYTES) {
              buffer = buffer.slice(at);
              break;
            }
            buffer = buffer.slice(after);
            continue;
          }
          // The line end stays: an empty header block is then one blank line.
          buffer = buffer.slice(lineEnd);
          phase = "headers";
        }
        if (phase === "headers") {
          const end = indexOf(buffer, HEAD_END);
          if (end < 0 && buffer.length <= MAX_HEADER_BYTES) break;
          if (end < 0 || end > MAX_HEADER_BYTES) {
            // A header block this long is not ours: resync on the next delimiter.
            phase = "delimiter";
            continue;
          }
          part = parsePartHeaders(decoder.decode(buffer.subarray(LINE_END.length, end)));
          buffer = buffer.slice(end + HEAD_END.length);
          phase = "body";
        }
        if (phase === "body") {
          let size: number;
          let consumed: number;
          if (part.length !== null) {
            if (buffer.length < part.length) break;
            size = part.length;
            consumed = part.length;
          } else {
            const at = indexOf(buffer, bodyEnd);
            if (at < 0) {
              if (buffer.length > MAX_PART_BYTES) {
                buffer = buffer.slice(buffer.length - bodyEnd.length + 1);
                phase = "delimiter";
              }
              break;
            }
            size = at;
            // The delimiter stays for the next part.
            consumed = at + LINE_END.length;
          }
          if (size > 0) {
            const frame: ComputerFrame = { bytes: buffer.slice(0, size), type: part.type };
            if (part.screen) frame.screen = part.screen;
            frames.push(frame);
          }
          buffer = buffer.slice(consumed);
          phase = "delimiter";
        }
      }
      return frames;
    },
  };
}

/** The boundary of a multipart content type, or null for anything else. */
export function multipartBoundary(contentType: string | null): string | null {
  if (!contentType || !/^\s*multipart\//i.test(contentType)) return null;
  const match = /;\s*boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentType);
  return match?.[1] ?? match?.[2] ?? null;
}

/** The server answered the stream with a non-2xx status. */
export class ComputerStreamError extends Error {
  readonly status: number;

  constructor(status: number) {
    super(`Screen stream answered ${status}`);
    this.name = "ComputerStreamError";
    this.status = status;
  }
}

export type OpenComputerStreamOptions = {
  url: string;
  signal: AbortSignal;
  onFrame: (frame: ComputerFrame) => void;
  fetchImpl?: typeof fetch;
};

// Resolved per call so a test's stubbed global applies.
const globalFetch: typeof fetch = (input, init) => globalThis.fetch(input, init);

/**
 * Reads one screen stream until its body ends (resolves) or fails (rejects;
 * a non-2xx answer rejects with a ComputerStreamError carrying the status).
 * Aborting the signal cancels the body, which closes the connection.
 */
export async function openComputerStream({
  url,
  signal,
  onFrame,
  fetchImpl = globalFetch,
}: OpenComputerStreamOptions): Promise<void> {
  const response = await fetchImpl(url, { credentials: "include", cache: "no-store", signal });
  const body = response.body;
  const boundary = multipartBoundary(response.headers.get("content-type"));
  if (!response.ok || !body || !boundary || signal.aborted) {
    await body?.cancel().catch(() => {});
    if (!response.ok) throw new ComputerStreamError(response.status);
    if (signal.aborted) return;
    throw new TypeError("Not a multipart stream");
  }
  const reader = body.getReader();
  const stop = () => {
    reader.cancel().catch(() => {});
  };
  signal.addEventListener("abort", stop, { once: true });
  try {
    const parser = createMultipartParser(boundary);
    for (;;) {
      const { done, value } = await reader.read();
      if (done || signal.aborted) return;
      for (const frame of parser.push(value)) onFrame(frame);
    }
  } finally {
    signal.removeEventListener("abort", stop);
    stop();
  }
}

/** No frame for this long (3x the server's 2s keepalive) means the stream stalled. */
export const STALL_MS = 6_000;
/** A single capture can wait for desktop startup, up to the control client's deadline. */
export const FRAME_REQUEST_TIMEOUT_MS = 30_000;
export const RECONNECT_MIN_MS = 500;
export const RECONNECT_MAX_MS = 5_000;

/**
 * connecting: no frame from this attempt yet, and none drawn for this bot.
 * live: frames are arriving. reconnecting: the stream dropped after a frame.
 * offline: the server refused the stream (the computer is not running).
 * idle: disabled. paused: hidden, retaining the last painted frame and connection state.
 */
export type ComputerStreamStatus =
  | "connecting"
  | "live"
  | "reconnecting"
  | "offline"
  | "idle"
  | "paused";

/** A decoded frame: an ImageBitmap in the browser, a stand-in under jsdom. */
export type DecodedFrame = {
  readonly width: number;
  readonly height: number;
  /** A patch's destination is in physical screen pixels; omission draws a full frame. */
  drawTo(canvas: HTMLCanvasElement, region?: FrameRegion): void;
  close(): void;
};

export type FrameRegion = { x: number; y: number; width: number; height: number };

/**
 * A view this many device pixels wide gets the screen's own 1920 pixels: a
 * 1440 frame would be stretched by a quarter. Narrower views stay at 1440,
 * whose full frames are half the bytes of the screen's own.
 */
const FRAME_FULL_TIER_PIXELS = 1800;
/** The widest tier an API from before the 1920 tier accepts. */
const FRAME_LEGACY_MAX_WIDTH = 1440;

/** Capture tiers preserve the pane's pixel density, bounded by `widest`. */
export function computerFrameWidth(
  width: number,
  pixelRatio = 1,
  widest: 1440 | 1920 = 1920,
): 640 | 960 | 1440 | 1920 {
  const pixels = width * Math.max(1, pixelRatio);
  if (pixels > FRAME_FULL_TIER_PIXELS) return widest;
  return pixels > 960 ? 1440 : pixels > 640 ? 960 : 640;
}

export const FRAME_INTERVAL_MS = 34;
export const FRAME_UNCHANGED_MIN_MS = 100;
export const FRAME_UNCHANGED_MAX_MS = 250;
/**
 * Each request asks the computer to hold until its screen changes, this long
 * at most: an unchanged screen then costs no round trip, and a change comes
 * back within one. A computer from before holds answers at once and says so
 * by omitting the waited header; the request then backs off as before.
 */
export const FRAME_WAIT_MS = 10_000;
/**
 * Once the computer has shown it holds, a held request's deadline: the hold,
 * then a slow round trip. Until then requests keep the capture's deadline.
 */
export const FRAME_HELD_DEADLINE_MS = FRAME_WAIT_MS + 15_000;

class InvalidComputerFrame extends Error {}

async function frameBytes(
  response: Response,
  signal: AbortSignal,
): Promise<Uint8Array<ArrayBuffer>> {
  const declared = Number(response.headers.get("content-length"));
  if (declared > COMPUTER_FRAME_MAX_BYTES || !response.body) {
    await response.body?.cancel();
    throw new InvalidComputerFrame();
  }
  const reader = response.body.getReader();
  const stop = () => {
    reader.cancel().catch(() => {});
  };
  signal.addEventListener("abort", stop, { once: true });
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      if (signal.aborted) throw new InvalidComputerFrame();
      const { done, value } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > COMPUTER_FRAME_MAX_BYTES) throw new InvalidComputerFrame();
      chunks.push(value);
    }
    if (length === 0) throw new InvalidComputerFrame();
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    return bytes;
  } finally {
    signal.removeEventListener("abort", stop);
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export type ComputerStreamOptions = {
  /** Decodes and draws a frame; tests inject a stand-in for jsdom. */
  decode?: (frame: ComputerFrame) => Promise<DecodedFrame>;
  fetchImpl?: typeof fetch;
  /** The server refused the stream: the parent re-checks the computer's state. */
  onScreenError?: () => void;
};

async function decodeBitmap(frame: ComputerFrame): Promise<DecodedFrame> {
  const bitmap = await createImageBitmap(new Blob([frame.bytes], { type: frame.type }));
  return {
    width: bitmap.width,
    height: bitmap.height,
    drawTo: (canvas, region) => {
      const context = canvas.getContext("2d");
      if (!context) throw new InvalidComputerFrame();
      const target = region ?? { x: 0, y: 0, width: canvas.width, height: canvas.height };
      context.drawImage(bitmap, target.x, target.y, target.width, target.height);
    },
    close: () => bitmap.close(),
  };
}

const isRefusal = (error: unknown) =>
  error instanceof ComputerStreamError && (error.status === 404 || error.status === 409);
export type ComputerSurface = "own" | "local";

export type ComputerStreamParams = {
  botId: string;
  /** Which computer to stream: the bot's own or the owner's own machine. */
  surface: ComputerSurface;
  enabled: boolean;
};

/**
 * A paced request/decode/draw loop per canvas acknowledges only painted
 * revisions. Valid patches update the matching full frame; invalid frames
 * trigger a full refresh. A 501 switches to the legacy stream, which keeps
 * only its latest pending frame. The canvas holds each frame at the frame's
 * own size, so its pixels are drawn once, scaled by the page alone; `screen`
 * names the desktop's size for pointer input. Both paths reconnect with
 * backoff and stop while hidden or disposed; a bot, surface or canvas change
 * discards every stale response. Options are read when used, so a parent's
 * new closures never restart the stream.
 */
export function createComputerStream(
  params: Accessor<ComputerStreamParams>,
  options: ComputerStreamOptions = {},
): {
  status: Accessor<ComputerStreamStatus>;
  /** The canvas to paint, as a ref: `<canvas ref={setCanvas} />`. */
  setCanvas: (el: HTMLCanvasElement | undefined) => void;
  /** The desktop's own pixel size, once a frame has shown it; pointer input maps to it. */
  screen: Accessor<ScreenSize | undefined>;
  /** Ask for a fresh frame after input without adding a second request in flight. */
  refresh: () => void;
} {
  const [canvasRef, setCanvasSignal] = createSignal<HTMLCanvasElement | undefined>();
  const setCanvas = (el: HTMLCanvasElement | undefined) => {
    setCanvasSignal(el);
  };
  const [screen, setScreen] = createSignal<ScreenSize | undefined>();
  let refreshCurrent: (() => void) | null = null;
  const refresh = () => refreshCurrent?.();
  const visible = createDocumentVisibility();
  const [status, setStatus] = createSignal<ComputerStreamStatus>(
    !untrack(params).enabled
      ? "idle"
      : document.visibilityState === "hidden"
        ? "paused"
        : "connecting",
  );
  // The bot + surface whose frame the canvas holds.
  let drawnFor: string | null = null;
  let drawnCanvas: HTMLCanvasElement | undefined;

  createEffect(
    on(
      [() => params().botId, () => params().surface, () => params().enabled, canvasRef],
      ([botId, surface, enabled, canvas]) => {
        const streamKey = `${botId}:${surface}`;
        if (drawnFor !== streamKey || drawnCanvas !== canvas) {
          drawnFor = null;
          drawnCanvas = undefined;
          // A 0x0 canvas is blank and maps no pointer: another bot's frame (or the
          // default 300x150 box) never shows or takes input here.
          if (canvas) {
            canvas.width = 0;
            canvas.height = 0;
          }
          setScreen(undefined);
        }
        if (!enabled || !canvas) {
          setStatus("idle");
          return;
        }
        setStatus("connecting");
        let cancelled = false;
        let paused = true;
        let resumeStatus: ComputerStreamStatus = "connecting";
        let attempt: AbortController | null = null;
        let generation = 0;
        let retry: ReturnType<typeof setTimeout> | undefined;
        let watchdog: ReturnType<typeof setTimeout> | undefined;
        let backoff = RECONNECT_MIN_MS;
        let notified = false;
        let live = false;
        let pending: { frame: ComputerFrame; generation: number } | null = null;
        let decoding = false;
        let legacy = false;
        let revision: string | undefined;
        let frameMeta: ComputerFrameMeta | undefined;
        let unchangedDelay = FRAME_UNCHANGED_MIN_MS;
        let inFlight: number | undefined;
        let wakePending = false;
        // The computer has answered a hold: held requests get the hold's deadline.
        let holdsProven = false;
        // An API from before the 1920 tier refuses it; this viewer then asks for 1440.
        let widest: 1440 | 1920 = 1920;
        const viewport = canvas?.parentElement ?? canvas;
        let maxWidth = computerFrameWidth(
          viewport?.getBoundingClientRect().width ?? 0,
          window.devicePixelRatio,
          widest,
        );

        const isCurrent = (from: number) => !cancelled && !paused && from === generation;
        const markLive = () => {
          drawnFor = streamKey;
          drawnCanvas = canvas;
          backoff = RECONNECT_MIN_MS;
          notified = false;
          if (!live) {
            live = true;
            setStatus("live");
          }
        };

        const draw = async () => {
          decoding = true;
          while (pending && !cancelled && !paused) {
            const { frame, generation: from } = pending;
            pending = null;
            try {
              const image = await (options.decode ?? decodeBitmap)(frame);
              try {
                const target = canvasRef();
                // A frame from an attempt that has since failed is stale.
                if (!isCurrent(from) || !target) continue;
                if (target.width !== image.width) target.width = image.width;
                if (target.height !== image.height) target.height = image.height;
                image.drawTo(target);
                setScreen(frame.screen ?? { width: image.width, height: image.height });
                markLive();
              } finally {
                image.close();
              }
            } catch {
              // An undecodable frame is skipped; the next one replaces it.
            }
          }
          decoding = false;
        };

        const fail = (from: number, error: unknown) => {
          if (!isCurrent(from)) return;
          clearTimeout(watchdog);
          attempt?.abort();
          generation += 1;
          pending = null;
          revision = undefined;
          frameMeta = undefined;
          live = false;
          wakePending = false;
          if (isRefusal(error)) {
            setStatus("offline");
            // Once per failure streak; the parent's state decides what shows.
            if (!notified) {
              notified = true;
              options.onScreenError?.();
            }
          } else {
            setStatus(drawnFor === streamKey ? "reconnecting" : "connecting");
          }
          const wait = backoff;
          backoff = Math.min(RECONNECT_MAX_MS, backoff * 2);
          retry = setTimeout(connect, wait);
        };

        const arm = (current: number, timeout = STALL_MS) => {
          clearTimeout(watchdog);
          watchdog = setTimeout(() => fail(current, null), timeout);
        };

        const connectLegacy = (current: number) => {
          if (!attempt) return;
          arm(current);
          openComputerStream({
            url: `/computers/${encodeURIComponent(botId)}/stream${surface === "local" ? "?surface=local" : ""}`,
            signal: attempt.signal,
            fetchImpl: options.fetchImpl,
            onFrame: (frame) => {
              if (!isCurrent(current)) return;
              arm(current);
              pending = { frame, generation: current };
              if (!decoding) void draw();
            },
          }).then(
            () => fail(current, null),
            (error: unknown) => fail(current, error),
          );
        };

        const requestFrame = async (current: number) => {
          if (!isCurrent(current) || !attempt || inFlight === current) return;
          inFlight = current;
          const signal = attempt.signal;
          const started = Date.now();
          const after = revision;
          const query = new URLSearchParams({ maxWidth: String(maxWidth) });
          if (after !== undefined) query.set("after", after);
          query.set("waitMs", String(FRAME_WAIT_MS));
          if (surface === "local") query.set("surface", "local");
          // A first frame may wait on a starting desktop; a held one on the hold.
          arm(
            current,
            after !== undefined && holdsProven ? FRAME_HELD_DEADLINE_MS : FRAME_REQUEST_TIMEOUT_MS,
          );
          try {
            const response = await (options.fetchImpl ?? globalFetch)(
              `/computers/${encodeURIComponent(botId)}/frame?${query}`,
              { credentials: "include", cache: "no-store", signal },
            );
            if (!isCurrent(current)) {
              await response.body?.cancel().catch(() => {});
              return;
            }
            if (response.status === 501) {
              await response.body?.cancel().catch(() => {});
              legacy = true;
              clearTimeout(watchdog);
              connectLegacy(current);
              return;
            }
            if (response.status === 400 && maxWidth > FRAME_LEGACY_MAX_WIDTH) {
              // An API from before the 1920 tier refuses it: ask for 1440 from now on.
              await response.body?.cancel().catch(() => {});
              widest = FRAME_LEGACY_MAX_WIDTH;
              maxWidth = FRAME_LEGACY_MAX_WIDTH;
              clearTimeout(watchdog);
              scheduleFrame(current, 0);
              return;
            }
            if (!response.ok) {
              await response.body?.cancel().catch(() => {});
              throw new ComputerStreamError(response.status);
            }
            const waited = response.headers.get("x-hush-frame-waited") === "1";
            if (waited) holdsProven = true;
            if (response.status === 204) {
              if (!after) throw new InvalidComputerFrame();
              clearTimeout(watchdog);
              markLive();
              // A computer that held the request already waited for a change:
              // ask again at once. One that answered at once is from before
              // holds: pace the polls as before.
              if (waited) {
                unchangedDelay = FRAME_UNCHANGED_MIN_MS;
                scheduleFrame(current, 0);
                return;
              }
              const delay = unchangedDelay;
              unchangedDelay = Math.min(FRAME_UNCHANGED_MAX_MS, Math.ceil(unchangedDelay * 1.5));
              scheduleFrame(current, delay);
              return;
            }
            let meta: ComputerFrameMeta;
            try {
              meta = ComputerFrameMetaSchema.parse(
                JSON.parse(response.headers.get("x-hush-frame") ?? ""),
              );
            } catch {
              await response.body?.cancel().catch(() => {});
              throw new InvalidComputerFrame();
            }
            const type = response.headers.get("content-type")?.split(";")[0]?.trim();
            const target = canvasRef();
            const patch = meta.patch;
            if (
              !target ||
              meta.width > maxWidth ||
              (type !== "image/jpeg" && type !== "image/png") ||
              (patch &&
                (patch.base !== after ||
                  !frameMeta ||
                  frameMeta.width !== meta.width ||
                  frameMeta.height !== meta.height ||
                  frameMeta.screen.width !== meta.screen.width ||
                  frameMeta.screen.height !== meta.screen.height ||
                  target.width !== meta.width ||
                  target.height !== meta.height))
            ) {
              await response.body?.cancel().catch(() => {});
              throw new InvalidComputerFrame();
            }
            const bytes = await frameBytes(response, signal);
            if (!isCurrent(current)) return;
            let image: DecodedFrame;
            try {
              image = await (options.decode ?? decodeBitmap)({
                bytes,
                type,
                screen: meta.screen,
              });
            } catch {
              throw new InvalidComputerFrame();
            }
            try {
              if (!isCurrent(current) || target !== canvasRef()) return;
              if (
                image.width !== (patch?.width ?? meta.width) ||
                image.height !== (patch?.height ?? meta.height)
              ) {
                throw new InvalidComputerFrame();
              }
              // The canvas is the frame's own size: a patch lands at its encoded
              // place, and a full frame's pixels are scaled once, by the page.
              if (patch) {
                image.drawTo(target, {
                  x: patch.x,
                  y: patch.y,
                  width: patch.width,
                  height: patch.height,
                });
              } else {
                if (target.width !== meta.width) target.width = meta.width;
                if (target.height !== meta.height) target.height = meta.height;
                image.drawTo(target);
              }
              // Only a frame successfully painted on this exact canvas can be acknowledged.
              revision = meta.revision;
              frameMeta = meta;
              setScreen(meta.screen);
              markLive();
            } finally {
              image.close();
            }
            clearTimeout(watchdog);
            unchangedDelay = FRAME_UNCHANGED_MIN_MS;
            scheduleFrame(current, Math.max(0, FRAME_INTERVAL_MS - (Date.now() - started)));
          } catch (error) {
            if (!isCurrent(current)) return;
            if (error instanceof InvalidComputerFrame) {
              clearTimeout(watchdog);
              revision = undefined;
              frameMeta = undefined;
              live = false;
              setStatus(drawnFor === streamKey ? "reconnecting" : "connecting");
              scheduleFrame(current, FRAME_UNCHANGED_MIN_MS);
            } else fail(current, error);
          } finally {
            if (inFlight === current) inFlight = undefined;
          }
        };

        const scheduleFrame = (current: number, delay: number) => {
          clearTimeout(retry);
          if (!isCurrent(current)) return;
          if (wakePending) unchangedDelay = FRAME_UNCHANGED_MIN_MS;
          retry = setTimeout(() => void requestFrame(current), wakePending ? 0 : delay);
          wakePending = false;
        };

        refreshCurrent = () => {
          if (cancelled || paused || legacy || !attempt || attempt.signal.aborted) return;
          unchangedDelay = FRAME_UNCHANGED_MIN_MS;
          if (inFlight === generation) wakePending = true;
          else {
            clearTimeout(retry);
            void requestFrame(generation);
          }
        };

        const connect = (resume = false) => {
          if (cancelled || paused) return;
          generation += 1;
          const current = generation;
          attempt = new AbortController();
          unchangedDelay = FRAME_UNCHANGED_MIN_MS;
          wakePending = false;
          // A desktop can acquire frame support during an image/service upgrade.
          // Re-probe after a disconnected legacy stream instead of pinning this
          // viewer to the old transport until the user closes it.
          if (!resume) {
            revision = undefined;
            frameMeta = undefined;
            legacy = false;
          }
          if (legacy) connectLegacy(current);
          else void requestFrame(current);
        };

        const resize = () => {
          if (cancelled || !viewport) return;
          const next = computerFrameWidth(
            viewport.getBoundingClientRect().width,
            window.devicePixelRatio,
            widest,
          );
          if (next === maxWidth || legacy) return;
          maxWidth = next;
          clearTimeout(retry);
          clearTimeout(watchdog);
          generation += 1;
          attempt?.abort();
          revision = undefined;
          frameMeta = undefined;
          connect();
        };
        const observer =
          typeof ResizeObserver === "function" && viewport ? new ResizeObserver(resize) : undefined;
        observer?.observe(viewport as Element);
        // Moving a window between displays can change pixel density without changing its CSS size.
        window.addEventListener("resize", resize);

        createEffect(
          on(visible, (shown) => {
            if (!shown) {
              if (!paused) resumeStatus = untrack(status);
              paused = true;
              generation += 1;
              clearTimeout(retry);
              clearTimeout(watchdog);
              attempt?.abort();
              pending = null;
              wakePending = false;
              setStatus("paused");
              return;
            }
            paused = false;
            setStatus(resumeStatus);
            // Visibility is a pause, not a failed connection. Retain only the
            // revision painted on this canvas; aborted or late frames never count.
            connect(true);
          }),
        );
        onCleanup(() => {
          cancelled = true;
          clearTimeout(retry);
          clearTimeout(watchdog);
          attempt?.abort();
          pending = null;
          refreshCurrent = null;
          observer?.disconnect();
          window.removeEventListener("resize", resize);
        });
      },
    ),
  );

  return { status, setCanvas, screen, refresh };
}
