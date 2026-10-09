import type { UpdateDisabledReason, UpdateErrorCode, UpdateState } from "./bridge.js";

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
  /** Asks the feed; null when the running version is current. */
  check(): Promise<{ version: string } | null>;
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
  /** When the last check that really ran started; coalesced or ignored calls never move it. */
  lastCheckStarted(): number | undefined;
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
/** Background checks run about every hour, jittered so installs never line up. */
export const CHECK_INTERVAL_MS = 60 * 60 * 1000;
export const CHECK_JITTER_MS = 5 * 60 * 1000;
/** Coming back to the app checks again once the last check is at least this old. */
export const FOCUS_CHECK_GAP_MS = 15 * 60 * 1000;

/** The delay before the next background check: an hour give or take five minutes. */
export function nextCheckDelay(random: () => number = Math.random): number {
  return Math.round(CHECK_INTERVAL_MS + (random() * 2 - 1) * CHECK_JITTER_MS);
}

/**
 * Whether coming back to the app should check: nothing has been checked yet,
 * or the last check that ran started at least FOCUS_CHECK_GAP_MS ago.
 */
export function focusCheckDue(lastStarted: number | undefined, now: number): boolean {
  return lastStarted === undefined || now - lastStarted >= FOCUS_CHECK_GAP_MS;
}

/**
 * Why this build cannot update, or undefined when it can. Without a feed or
 * unpackaged it is a development build; on macOS a release must run from an
 * Applications folder (`inApplications` is asked only there: it is macOS-only).
 */
export function disabledReason(input: {
  feed: boolean;
  packaged: boolean;
  platform: string;
  inApplications: () => boolean;
}): UpdateDisabledReason | undefined {
  if (!input.feed || !input.packaged) return "development";
  if (input.platform === "darwin" && !input.inApplications()) return "location";
  return undefined;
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
  /** Set when this build cannot update: the controller stays `disabled` with this reason. */
  disabled?: UpdateDisabledReason;
  currentVersion: string;
  backend: UpdaterBackend;
  /** Whether the machine has a network at all; `net.isOnline()` in the shell. */
  online?: () => boolean;
  now?: () => number;
}): UpdaterController {
  const online = input.online ?? (() => true);
  const now = input.now ?? (() => Date.now());
  const disabled = input.disabled;
  let state: UpdateState =
    disabled === undefined ? { status: "idle" } : { status: "disabled", reason: disabled };
  let pending: Promise<UpdateState> | undefined;
  let lastStarted: number | undefined;
  /** The version the last positive check downloaded; what a stalled install returns to. */
  let readyVersion = "";
  let lastProgress = 0;
  const listeners = new Set<(state: UpdateState) => void>();

  const transition = (next: UpdateState): UpdateState => {
    state = next;
    for (const listener of listeners) listener(state);
    return state;
  };

  const run = async (): Promise<UpdateState> => {
    lastStarted = now();
    transition({ status: "checking" });
    let found: { version: string } | null;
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
    return transition({ status: "ready", version: found.version });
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
      if (disabled !== undefined) return Promise.resolve(state);
      if (state.status === "ready" || state.status === "installing") return Promise.resolve(state);
      if (pending) return pending;
      pending = run().finally(() => {
        pending = undefined;
      });
      return pending;
    },
    lastCheckStarted: () => lastStarted,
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
      if (state.status === "installing") transition({ status: "ready", version: readyVersion });
    },
  };
}
