import type { Accessor } from "solid-js";
import { createSignal, onCleanup } from "solid-js";

/**
 * The desktop shell's bridge, `window.hushDesktop`, as the web app sees it.
 * The shapes mirror apps/desktop/src/bridge.ts and main-preload.cts; the
 * shell is detected by this feature, never by the user agent. Everything here
 * is a no-op in a plain browser, so callers never branch on the platform.
 */

export type UpdateState =
  | { status: "disabled" | "idle" | "checking" | "up-to-date" | "installing" }
  | { status: "downloading"; percent: number }
  | { status: "ready"; version: string }
  | { status: "error"; code: "offline" | "feed" | "download" | "install" };

/** At most five plain-text lines for the versions since the last run. */
export type WhatsNew = { version: string; items: string[] };

export type DesktopPlatform = "darwin" | "win32" | "linux";

export type HushDesktop = {
  version: string;
  platform: DesktopPlatform;
  updater: {
    /** Calls back with the current state at once, then after every change. */
    subscribe(callback: (state: UpdateState) => void): () => void;
    check(): Promise<void>;
    install(): Promise<void>;
  };
  /**
   * The release notes since the version this install last ran, once per
   * version: the shell marks them seen before answering, so calling this and
   * discarding the result is how a "release notes off" setting stays quiet
   * without piling notes up for later.
   */
  whatsNew(): Promise<WhatsNew | null>;
  /** The theme in use, so the next launch paints its first frame in it. */
  reportTheme(theme: "light" | "dark"): void;
};

const STATUSES = new Set(["disabled", "idle", "checking", "up-to-date", "installing"]);
const ERROR_CODES = new Set(["offline", "feed", "download", "install"]);
const PLATFORMS = new Set(["darwin", "win32", "linux"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** An UpdateState from the bridge, or null for anything else (a shell of another version). */
export function parseUpdateState(raw: unknown): UpdateState | null {
  if (!isRecord(raw) || typeof raw.status !== "string") return null;
  const { status } = raw;
  if (STATUSES.has(status)) return { status } as UpdateState;
  if (status === "downloading" && typeof raw.percent === "number" && Number.isFinite(raw.percent)) {
    return { status, percent: raw.percent };
  }
  if (status === "ready" && typeof raw.version === "string")
    return { status, version: raw.version };
  if (status === "error" && typeof raw.code === "string" && ERROR_CODES.has(raw.code)) {
    return { status, code: raw.code as "offline" | "feed" | "download" | "install" };
  }
  return null;
}

/** A WhatsNew from the bridge, capped and plain text; null for anything else. */
export function parseWhatsNew(raw: unknown): WhatsNew | null {
  if (!isRecord(raw) || typeof raw.version !== "string" || !Array.isArray(raw.items)) return null;
  const items = raw.items.filter((item): item is string => typeof item === "string").slice(0, 5);
  return items.length > 0 ? { version: raw.version, items } : null;
}

function isBridge(value: unknown): value is HushDesktop {
  if (!isRecord(value) || !isRecord(value.updater)) return false;
  return (
    typeof value.version === "string" &&
    typeof value.platform === "string" &&
    PLATFORMS.has(value.platform) &&
    typeof value.updater.subscribe === "function" &&
    typeof value.updater.check === "function" &&
    typeof value.updater.install === "function" &&
    typeof value.whatsNew === "function" &&
    typeof value.reportTheme === "function"
  );
}

/** `window.hushDesktop` when the desktop shell's preload set it; null in a browser. */
export function desktopBridge(): HushDesktop | null {
  if (typeof window === "undefined") return null;
  const value = (window as { hushDesktop?: unknown }).hushDesktop;
  return isBridge(value) ? value : null;
}

export function isDesktop(): boolean {
  return desktopBridge() !== null;
}

/** Tells the shell the theme in use; nothing happens outside the desktop. */
export function reportTheme(theme: "light" | "dark"): void {
  desktopBridge()?.reportTheme(theme);
}

/** The release notes to show once after an update; null outside the desktop or when there are none. */
export async function whatsNew(): Promise<WhatsNew | null> {
  const bridge = desktopBridge();
  if (!bridge) return null;
  try {
    return parseWhatsNew(await bridge.whatsNew());
  } catch {
    return null;
  }
}

export type Updater = {
  /** Null outside the desktop; the web build shows nothing then. */
  state: Accessor<UpdateState | null>;
  check(): Promise<void>;
  install(): Promise<void>;
};

/**
 * The updater as a signal: subscribed for the lifetime of the owning Solid
 * scope. Outside the desktop the state stays null and the actions resolve at once.
 */
export function createUpdater(): Updater {
  const bridge = desktopBridge();
  const [state, setState] = createSignal<UpdateState | null>(null);
  if (bridge) {
    const unsubscribe = bridge.updater.subscribe((raw) => {
      const next = parseUpdateState(raw);
      if (next) setState(next);
    });
    onCleanup(unsubscribe);
  }
  const quiet = (action: () => Promise<void>) => action().catch(() => undefined);
  return {
    state,
    check: () => (bridge ? quiet(() => bridge.updater.check()) : Promise.resolve()),
    install: () => (bridge ? quiet(() => bridge.updater.install()) : Promise.resolve()),
  };
}
