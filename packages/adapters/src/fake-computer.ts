import type { ComputerFrameRequest, ComputerState } from "@hush/contracts";
import type {
  Computer,
  ComputerAction,
  ComputerFrame,
  ComputerPage,
  ComputerProvider,
  FileEntry,
} from "@hush/core";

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
  /** Addresses opened on this screen, by an open action or a page read with a url. */
  opens: string[];
  /** The page this screen's browser shows; null before any open. */
  currentUrl: string | null;
}

/** A screen's live view state, kept off its inspection record. */
interface FakeScreenView {
  /** Bumped by input: a frame request with an older `after` gets a frame. */
  revision: number;
  /** Held frame requests, woken by input on the screen. */
  watchers: Set<() => void>;
}

const views = new WeakMap<FakeScreenInspection, FakeScreenView>();

function viewOf(screen: FakeScreenInspection): FakeScreenView {
  let view = views.get(screen);
  if (!view) {
    view = { revision: 0, watchers: new Set() };
    views.set(screen, view);
  }
  return view;
}

export interface FakeComputerInspection extends FakeScreenInspection {
  state: ComputerState;
  /** The machine's one home, shared by every screen. */
  files: Map<string, string>;
  /** Pages the fake browser shows by address; an unknown address gets a plain page naming its host. */
  pages: Map<string, Omit<ComputerPage, "challenge">>;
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

/** The screen as one /v1/frame answer: the fake's PNG, named as a revision. */
function fullFrame(revision: string): ComputerFrame {
  return {
    meta: { revision, width: 1, height: 1, screen: { ...SCREEN } },
    contentType: "image/png",
    bytes: new Uint8Array(Buffer.from(TINY_PNG_BASE64, "base64")),
  };
}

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
      // Match the current runtime's screenshot shape; the fake's one PNG
      // stands in for either format.
      return {
        base64: TINY_PNG_BASE64,
        mediaType: "image/png",
        width,
        height,
        screen: { ...SCREEN },
      };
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
    async frame(options: ComputerFrameRequest, signal) {
      assertRunning();
      const view = viewOf(screen);
      // Like the control server: only a hold of some length is one.
      const waited = (options.waitMs ?? 0) > 0;
      const revision = () => `fake_${record.generation}_${view.revision}`;
      if (options.after !== revision()) return { frame: fullFrame(revision()), waited };
      if (!waited || signal.aborted) return { frame: null, waited };
      // Hold like the control server: input on this screen, the deadline or
      // the viewer going away ends it.
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          signal.removeEventListener("abort", done);
          view.watchers.delete(done);
          resolve();
        };
        const timer = setTimeout(done, options.waitMs);
        timer.unref?.();
        signal.addEventListener("abort", done, { once: true });
        view.watchers.add(done);
      });
      return {
        frame: options.after === revision() || signal.aborted ? null : fullFrame(revision()),
        waited,
      };
    },
    async act(actions) {
      assertRunning();
      record.actions.push(actions.map((action) => ({ ...action })));
      screen.actions.push(actions.map((action) => ({ ...action })));
      for (const action of actions) {
        if (action.type === "open") {
          screen.currentUrl = action.url;
          screen.opens.push(action.url);
        }
      }
      // The screen changed: a held frame request answers now.
      const view = viewOf(screen);
      view.revision += 1;
      for (const wake of [...view.watchers]) wake();
    },
    async readPage(options) {
      assertRunning();
      if (options.url) {
        screen.currentUrl = options.url;
        screen.opens.push(options.url);
      }
      const url = screen.currentUrl;
      if (url === null) return null;
      const known = record.pages.get(url);
      const host = (() => {
        try {
          return new URL(url).hostname;
        } catch {
          return url;
        }
      })();
      const whole = known ?? {
        url,
        title: host,
        total: 0,
        text: `Scripted page for ${host}.`,
        links: [],
      };
      const full = whole.text;
      const offset = Math.min(options.offset ?? 0, full.length);
      const limit = options.limit ?? full.length;
      return {
        url: whole.url,
        title: whole.title,
        total: full.length,
        text: full.slice(offset, offset + limit),
        ...(options.links ? { links: [...(whole.links ?? [])] } : {}),
        challenge: null,
      };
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
        pages: new Map(),
        execs: [],
        actions: [],
        streams: 0,
        opens: [],
        currentUrl: null,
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
      screen = { execs: [], actions: [], streams: 0, opens: [], currentUrl: null };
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
