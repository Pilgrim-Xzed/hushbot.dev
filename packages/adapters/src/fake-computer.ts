import type { ComputerState } from "@hush/contracts";
import type { Computer, ComputerAction, ComputerProvider, FileEntry } from "@hush/core";

/**
 * In-memory computer for tests and offline development. Semantics mirror the
 * cloud providers: off until booted, paths jailed to the home directory, exec
 * echoes its command back so transcripts stay deterministic. Screens on one
 * machine share its state and home, and keep their own input and views.
 */
export interface FakeComputerProvider extends ComputerProvider {
  readonly kind: "fake";
  /** Live internals of one machine, for assertions. */
  inspect(machineId: string): FakeComputerInspection;
}

/** What happened on one screen. */
export interface FakeScreenInspection {
  execs: string[];
  actions: ComputerAction[][];
  /** Live views opened so far. */
  streams: number;
}

export interface FakeComputerInspection extends FakeScreenInspection {
  state: ComputerState;
  /** The machine's one home, shared by every screen. */
  files: Map<string, string>;
  /** ensureRunning calls so far, and whether each one listened for progress. */
  boots: { onProgress: boolean }[];
  /** Desktop restarts so far; files and profiles stayed through each. */
  restarts: number;
  /** Sign-outs so far; files stayed through each. */
  signOuts: number;
  /** Which machine this is: one higher after every destroy. */
  generation: number;
  /** Each screen's own share of execs, actions and streams; null is the default screen. */
  screens: Map<string | null, FakeScreenInspection>;
}

/** 1x1 transparent PNG, so observe() returns a decodable screenshot. */
const TINY_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const SCREEN = { width: 1600, height: 1000 };
const STREAM_BOUNDARY = "hushframe";
/** The control server resends an unchanged screen this often. */
const STREAM_KEEPALIVE_MS = 2_000;

/** One frame as a multipart part in the control server's framing. */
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

/**
 * A live view like the control server's: a frame at once, then one per
 * keepalive until the signal aborts, the reader cancels, or the computer stops.
 */
function liveStream(
  record: FakeComputerInspection,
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
        if (record.state !== "running") {
          end?.();
          return;
        }
        // Like the control server's one-frame slot: a slow reader never builds a backlog.
        if ((controller.desiredSize ?? 0) > 0) controller.enqueue(part);
      }, STREAM_KEEPALIVE_MS);
      // A view nobody closed must not hold a test process open.
      timer.unref();
    },
    cancel() {
      stop();
    },
  });
}

/**
 * Resolves a path relative to the computer home, rejecting absolute paths and
 * any traversal that would escape it — the same jail the computer image's
 * control server enforces.
 */
function normalizeHomePath(input: string): string {
  if (input.startsWith("/")) {
    throw new Error(`Path must be relative to the home directory: ${input}`);
  }
  const parts: string[] = [];
  for (const segment of input.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      if (parts.length === 0) {
        throw new Error(`Path escapes the home directory: ${input}`);
      }
      parts.pop();
      continue;
    }
    parts.push(segment);
  }
  return parts.join("/");
}

function createFakeComputer(
  record: FakeComputerInspection,
  screen: FakeScreenInspection,
): Computer {
  const assertRunning = (): void => {
    if (record.state !== "running") {
      throw new Error("The computer is off. Boot it before sending commands.");
    }
  };
  return {
    async status() {
      return record.state;
    },
    async ensureRunning(options) {
      record.boots.push({ onProgress: options?.onProgress !== undefined });
      record.state = "running";
    },
    async stop() {
      record.state = "off";
    },
    async refreshEgress() {
      // A fake machine has no egress to hand over.
    },
    async restartDesktop() {
      assertRunning();
      record.restarts += 1;
    },
    async signOut() {
      assertRunning();
      record.signOuts += 1;
    },
    async destroy() {
      // Machine and home gone; the next ensureRunning is a fresh machine's first boot.
      record.files.clear();
      record.boots.length = 0;
      record.state = "off";
      record.generation += 1;
    },
    async exec(command) {
      assertRunning();
      record.execs.push(command);
      screen.execs.push(command);
      return { exitCode: 0, stdout: `${command}\n`, stderr: "" };
    },
    async observe(options) {
      assertRunning();
      const width = Math.min(options?.maxWidth ?? SCREEN.width, SCREEN.width);
      const height = Math.round((width * SCREEN.height) / SCREEN.width);
      // Like a current image; with no browser, there is no owner's account to keep off.
      return { pngBase64: TINY_PNG_BASE64, width, height, screen: { ...SCREEN }, handsOff: true };
    },
    async stream(signal) {
      assertRunning();
      record.streams += 1;
      screen.streams += 1;
      return {
        contentType: `multipart/x-mixed-replace; boundary=${STREAM_BOUNDARY}`,
        body: liveStream(record, signal),
      };
    },
    async act(actions) {
      assertRunning();
      record.actions.push(actions.map((action) => ({ ...action })));
      screen.actions.push(actions.map((action) => ({ ...action })));
    },
    async readFile(path) {
      assertRunning();
      const key = normalizeHomePath(path);
      const content = record.files.get(key);
      if (content === undefined) throw new Error(`No such file: ${path}`);
      return content;
    },
    async writeFile(path, content) {
      assertRunning();
      record.files.set(normalizeHomePath(path), content);
    },
    async listFiles(path) {
      assertRunning();
      const dir = normalizeHomePath(path);
      const prefix = dir === "" ? "" : `${dir}/`;
      const entries = new Map<string, FileEntry>();
      for (const [key, content] of record.files) {
        if (!key.startsWith(prefix)) continue;
        const rest = key.slice(prefix.length);
        const slash = rest.indexOf("/");
        if (slash === -1) {
          entries.set(rest, { name: rest, kind: "file", size: content.length });
        } else {
          const name = rest.slice(0, slash);
          if (!entries.has(name)) entries.set(name, { name, kind: "dir", size: 0 });
        }
      }
      return [...entries.values()].sort((a, b) => a.name.localeCompare(b.name));
    },
  };
}

export function createFakeComputerProvider(): FakeComputerProvider {
  const records = new Map<string, FakeComputerInspection>();
  const recordFor = (machineId: string): FakeComputerInspection => {
    let record = records.get(machineId);
    if (!record) {
      record = {
        state: "off",
        files: new Map(),
        execs: [],
        actions: [],
        streams: 0,
        boots: [],
        restarts: 0,
        signOuts: 0,
        generation: 1,
        screens: new Map(),
      };
      records.set(machineId, record);
    }
    return record;
  };
  const screenOf = (record: FakeComputerInspection, screenId: string | null) => {
    let screen = record.screens.get(screenId);
    if (!screen) {
      screen = { execs: [], actions: [], streams: 0 };
      record.screens.set(screenId, screen);
    }
    return screen;
  };
  return {
    kind: "fake",
    computer({ machineId, screenId }) {
      const record = recordFor(machineId);
      return createFakeComputer(record, screenOf(record, screenId));
    },
    inspect(machineId) {
      return recordFor(machineId);
    },
  };
}
