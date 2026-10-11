import type { UpdateErrorCode, UpdateState } from "./bridge.js";

/**
 * The updater as a state machine with an injected backend, so every
 * transition is unit-testable without electron-updater. Modelled on
 * OpenCode's controller: one coalesced `check()` that downloads straight after
 * a positive check (the UI learns of an update only once it is `ready`),
 * `ready` sticky for the session, errors as codes and never messages.
 *
 * States: disabled | idle | checking | downloading | ready | up-to-date |
 * installing | error.
 */

export type UpdaterBackend = {
  /**
   * Asks the feed; null when the running version is current. `notes` are the
   * update's release notes as plain lines (release-notes.ts), if the feed has any.
   */
  check(): Promise<{ version: string; notes?: string[] } | null>;
  /** Downloads the update `check` found into the updater's cache. */
  download(): Promise<void>;
  /** Hands the download to the installer; the app quits once it takes. Throws when it cannot start. */
  install(): void;
};

export type UpdaterController = {
  state(): UpdateState;
  /** Calls the listener at once with the current state, then after every change. */
  subscribe(listener: (state: UpdateState) => void): () => void;
  /** Coalesced: concurrent calls share one check; a ready or installing update is never re-checked. */
  check(): Promise<UpdateState>;
  /** Only from `ready`; otherwise a no-op. */
  install(): Promise<UpdateState>;
  /** Download progress in percent, throttled to PROGRESS_INTERVAL_MS. */
  progress(percent: number): void;
  /** The installer reported an error while the app is still running. */
  installFailed(): void;
  /**
   * The installer has been silent for too long but reported no error: back to
   * `ready` with the download still cached, so the user can ask again while
   * the installer may yet finish and quit the app.
   */
  installStalled(): void;
};

/** Progress is reported at most this often (4 Hz). */
export const PROGRESS_INTERVAL_MS = 250;
/** Background checks run about every six hours, jittered so installs never line up. */
export const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
export const CHECK_JITTER_MS = 30 * 60 * 1000;

/** The delay before the next background check: six hours give or take thirty minutes. */
export function nextCheckDelay(random: () => number = Math.random): number {
  return Math.round(CHECK_INTERVAL_MS + (random() * 2 - 1) * CHECK_JITTER_MS);
}

/** Node and Chromium codes that mean the network, not the feed, is the problem. */
const OFFLINE_CODES: ReadonlySet<string> = new Set([
  "ENOTFOUND",
  "EAI_AGAIN",
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  "ENETUNREACH",
  "ENETDOWN",
  "EHOSTUNREACH",
  "ERR_INTERNET_DISCONNECTED",
  "ERR_NAME_NOT_RESOLVED",
  "ERR_NETWORK_CHANGED",
  "ERR_CONNECTION_REFUSED",
  "ERR_CONNECTION_RESET",
  "ERR_CONNECTION_TIMED_OUT",
  "ERR_ADDRESS_UNREACHABLE",
]);

function isNetworkError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" && OFFLINE_CODES.has(code);
}

/** The code for a failure in `phase`: offline when the network is down, else the phase's own. */
export function errorCode(
  phase: "check" | "download",
  error: unknown,
  online: boolean,
): UpdateErrorCode {
  if (!online || isNetworkError(error)) return "offline";
  return phase === "check" ? "feed" : "download";
}

export function createUpdaterController(input: {
  enabled: boolean;
  currentVersion: string;
  backend: UpdaterBackend;
  /** Whether the machine has a network at all; `net.isOnline()` in the shell. */
  online?: () => boolean;
  now?: () => number;
}): UpdaterController {
  const online = input.online ?? (() => true);
  const now = input.now ?? (() => Date.now());
  let state: UpdateState = input.enabled ? { status: "idle" } : { status: "disabled" };
  let pending: Promise<UpdateState> | undefined;
  /** The version the last positive check downloaded, and its notes; what a stalled install returns to. */
  let readyVersion = "";
  let readyNotes: string[] | undefined;
  let lastProgress = 0;
  const listeners = new Set<(state: UpdateState) => void>();

  const transition = (next: UpdateState): UpdateState => {
    state = next;
    for (const listener of listeners) listener(state);
    return state;
  };

  /** The ready state carries the notes only when the feed had some. */
  const ready = (): UpdateState =>
    readyNotes
      ? { status: "ready", version: readyVersion, notes: readyNotes }
      : { status: "ready", version: readyVersion };

  const run = async (): Promise<UpdateState> => {
    transition({ status: "checking" });
    let found: { version: string; notes?: string[] } | null;
    try {
      found = await input.backend.check();
    } catch (error) {
      return transition({ status: "error", code: errorCode("check", error, online()) });
    }
    if (!found || found.version === input.currentVersion) {
      return transition({ status: "up-to-date" });
    }
    lastProgress = now();
    transition({ status: "downloading", percent: 0 });
    try {
      await input.backend.download();
    } catch (error) {
      return transition({ status: "error", code: errorCode("download", error, online()) });
    }
    readyVersion = found.version;
    readyNotes = found.notes && found.notes.length > 0 ? found.notes : undefined;
    return transition(ready());
  };

  return {
    state: () => state,
    subscribe(listener) {
      listeners.add(listener);
      listener(state);
      return () => {
        listeners.delete(listener);
      };
    },
    check() {
      if (!input.enabled) return Promise.resolve(state);
      if (state.status === "ready" || state.status === "installing") return Promise.resolve(state);
      if (pending) return pending;
      pending = run().finally(() => {
        pending = undefined;
      });
      return pending;
    },
    async install() {
      if (state.status !== "ready") return state;
      transition({ status: "installing" });
      try {
        input.backend.install();
      } catch {
        return transition({ status: "error", code: "install" });
      }
      return state;
    },
    progress(percent) {
      if (state.status !== "downloading") return;
      const at = now();
      if (at - lastProgress < PROGRESS_INTERVAL_MS) return;
      lastProgress = at;
      const clamped = Math.min(100, Math.max(0, Math.round(percent)));
      if (clamped !== state.percent) transition({ status: "downloading", percent: clamped });
    },
    installFailed() {
      if (state.status === "installing") transition({ status: "error", code: "install" });
    },
    installStalled() {
      if (state.status === "installing") transition(ready());
    },
  };
}
