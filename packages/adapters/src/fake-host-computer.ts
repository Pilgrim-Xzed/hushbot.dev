import type { Computer, ComputerAction, ComputerProvider } from "@hush/core";

/**
 * In-memory stand-in for the owner's own machine, for offline development and
 * tests (the real macOS control daemon arrives in Phase 2 as the "host"
 * provider over the same control-client protocol). Unlike the sandbox fakes it
 * is never powered off — it is either reachable ("running") or not ("error") —
 * and it is GUI-only: shell and file access to a personal machine are refused.
 */
export interface FakeHostComputerProvider extends ComputerProvider {
  readonly kind: "host";
  /** Simulate the daemon being up or down (one machine backs every bot). */
  setReachable(reachable: boolean): void;
  /** The one machine's internals, whichever bot drove it. */
  inspect(): FakeHostInspection;
}

export interface FakeHostInspection {
  actions: ComputerAction[][];
  streams: number;
  ensureCalls: number;
}

/** A Retina-ish desktop, distinct from the sandbox fake's size so scaling differs. */
const SCREEN = { width: 1512, height: 982 };
/** 1x1 transparent PNG, so observe() returns a decodable screenshot. */
const TINY_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const STREAM_BOUNDARY = "hushframe";
const STREAM_KEEPALIVE_MS = 2_000;
/** The phrase the core treats as "the computer went away" (see isComputerGone). */
const UNREACHABLE = "Your owner's computer is unreachable.";
const GUI_ONLY = "Not available on your owner's computer.";

function framePart(): Uint8Array {
  const png = Buffer.from(TINY_PNG_BASE64, "base64");
  return new Uint8Array(
    Buffer.concat([
      Buffer.from(
        `--${STREAM_BOUNDARY}\r\nContent-Type: image/png\r\nContent-Length: ${png.byteLength}\r\n\r\n`,
      ),
      png,
      Buffer.from("\r\n"),
    ]),
  );
}

function liveStream(
  state: { reachable: boolean },
  signal: AbortSignal,
): ReadableStream<Uint8Array> {
  const part = framePart();
  let timer: ReturnType<typeof setInterval> | undefined;
  let end: (() => void) | undefined;
  const stop = (): void => {
    clearInterval(timer);
    if (end) signal.removeEventListener("abort", end);
  };
  return new ReadableStream<Uint8Array>({
    start(controller) {
      if (signal.aborted) {
        controller.close();
        return;
      }
      end = () => {
        stop();
        controller.close();
      };
      signal.addEventListener("abort", end, { once: true });
      controller.enqueue(part);
      timer = setInterval(() => {
        if (!state.reachable) {
          end?.();
          return;
        }
        if ((controller.desiredSize ?? 0) > 0) controller.enqueue(part);
      }, STREAM_KEEPALIVE_MS);
      timer.unref();
    },
    cancel() {
      stop();
    },
  });
}

function createFakeHostComputer(
  state: { reachable: boolean },
  record: FakeHostInspection,
): Computer {
  const assertReachable = (): void => {
    if (!state.reachable) throw new Error(UNREACHABLE);
  };
  return {
    async status() {
      return state.reachable ? "running" : "error";
    },
    async ensureRunning() {
      record.ensureCalls += 1;
      assertReachable();
    },
    async stop() {
      // The owner's machine is never powered off by hush.
    },
    async refreshEgress() {
      // The owner's machine browses from its own network already.
    },
    async exec() {
      throw new Error(GUI_ONLY);
    },
    async observe(options) {
      assertReachable();
      const width = Math.min(options?.maxWidth ?? SCREEN.width, SCREEN.width);
      const height = Math.round((width * SCREEN.height) / SCREEN.width);
      return {
        base64: TINY_PNG_BASE64,
        mediaType: "image/png",
        width,
        height,
        screen: { ...SCREEN },
      };
    },
    async stream(signal) {
      assertReachable();
      record.streams += 1;
      return {
        contentType: `multipart/x-mixed-replace; boundary=${STREAM_BOUNDARY}`,
        body: liveStream(state, signal),
      };
    },
    async act(actions) {
      assertReachable();
      record.actions.push(actions.map((action) => ({ ...action })));
    },
    async readFile() {
      throw new Error(GUI_ONLY);
    },
    async writeFile() {
      throw new Error(GUI_ONLY);
    },
    async listFiles() {
      throw new Error(GUI_ONLY);
    },
  };
}

export function createFakeHostComputerProvider(): FakeHostComputerProvider {
  const state = { reachable: true };
  const record: FakeHostInspection = { actions: [], streams: 0, ensureCalls: 0 };
  return {
    kind: "host",
    // The owner's own machine has one screen, whichever bot asks.
    computer() {
      return createFakeHostComputer(state, record);
    },
    setReachable(reachable) {
      state.reachable = reachable;
    },
    inspect() {
      return record;
    },
  };
}
