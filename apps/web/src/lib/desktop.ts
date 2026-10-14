import type { Accessor } from "solid-js";
import { batch, createSignal, onCleanup } from "solid-js";

/**
 * The desktop shell's bridge, `window.hushDesktop`, as the web app sees it.
 * The shapes mirror apps/desktop/src/bridge.ts and main-preload.cts; the
 * shell is detected by this feature, never by the user agent. Everything here
 * is a no-op in a plain browser, so callers never branch on the platform.
 */

/**
 * `ready` may carry `notes`: at most five plain-text lines from the feed's
 * release notes for the update, absent when it has none or the shell predates them.
 */
export type UpdateState =
  | { status: "disabled" | "idle" | "checking" | "up-to-date" | "installing" }
  | { status: "downloading"; percent: number }
  | { status: "ready"; version: string; notes?: string[] }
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
  /**
   * The Mac's links that carry bots' browsers ("Through your Mac"). Optional:
   * older shells lack it and still count as the desktop. The shell fetches its
   * own link credentials; only this install's opaque id, the ids of the bots
   * it carries and a coarse status cross the bridge.
   */
  egress?: {
    deviceId: string;
    /** Calls back with the current state at once, then after every change. */
    subscribe(callback: (state: unknown) => void): () => void;
    /** Re-read this Mac's links after a bot was switched on or off. */
    sync(): Promise<void>;
  };
  /** Zooms every window to the text size; absent in shells older than the setting. */
  setTextSize?(size: number): void;
  /** Shows or hides the mascot, the pet window on the desktop; absent in older shells. */
  setMascot?(enabled: boolean): void;
  /** Starts or stops the shell's own update checks; absent in older shells. */
  setAutoUpdate?(enabled: boolean): void;
  /** Optional local Claude font assets; no filenames, arbitrary file access, or network. */
  loadClaudeFonts?(): Promise<
    { family: "sans" | "mono"; style: "normal" | "italic"; data: Uint8Array }[]
  >;
};

/** One status for every link this Mac holds; "off" when it holds none. */
export type EgressLinkStatus = "off" | "connecting" | "connected" | "offline" | "replaced";

/** One bot's link on this Mac. */
export type EgressBotLinkStatus = Exclude<EgressLinkStatus, "off">;

/** This Mac's links as the shell reports them. */
export type EgressLinkState = {
  status: EgressLinkStatus;
  /** Each bot this Mac carries, by id; null from an older shell, which reports `status` alone. */
  bots: ReadonlyMap<string, EgressBotLinkStatus> | null;
};

/**
 * A switched-on bot's routing as this Mac sees it: its link here, or
 * "elsewhere" when this Mac carries none for it (its grant names another Mac).
 */
export type EgressBotLink = EgressBotLinkStatus | "elsewhere";

const STATUSES = new Set(["disabled", "idle", "checking", "up-to-date", "installing"]);
const ERROR_CODES = new Set(["offline", "feed", "download", "install"]);
const PLATFORMS = new Set(["darwin", "win32", "linux"]);
const LINK_STATUSES = new Set(["off", "connecting", "connected", "offline", "replaced"]);
const BOT_LINK_STATUSES = new Set(["connecting", "connected", "offline", "replaced"]);
/** The ready state's release notes: this many lines at most, each this long at most. */
const NOTES_CAP = 5;
const NOTE_CHARS = 200;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** The notes of a ready state as plain, trimmed, non-empty lines; undefined when none survive. */
function parseNotes(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const notes: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const line = item.trim().slice(0, NOTE_CHARS).trimEnd();
    if (line !== "") notes.push(line);
    if (notes.length === NOTES_CAP) break;
  }
  return notes.length > 0 ? notes : undefined;
}

/** An UpdateState from the bridge, or null for anything else (a shell of another version). */
export function parseUpdateState(raw: unknown): UpdateState | null {
  if (!isRecord(raw) || typeof raw.status !== "string") return null;
  const { status } = raw;
  if (STATUSES.has(status)) return { status } as UpdateState;
  if (status === "downloading" && typeof raw.percent === "number" && Number.isFinite(raw.percent)) {
    return { status, percent: raw.percent };
  }
  if (status === "ready" && typeof raw.version === "string") {
    const notes = parseNotes(raw.notes);
    return notes ? { status, version: raw.version, notes } : { status, version: raw.version };
  }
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

/**
 * An EgressLinkState from the bridge, statuses and bot ids alone; entries it
 * does not know are dropped, and anything else is null.
 */
export function parseEgressLinkState(raw: unknown): EgressLinkState | null {
  if (!isRecord(raw) || typeof raw.status !== "string" || !LINK_STATUSES.has(raw.status)) {
    return null;
  }
  const status = raw.status as EgressLinkStatus;
  if (raw.bots === undefined) return { status, bots: null };
  if (!isRecord(raw.bots) || Array.isArray(raw.bots)) return null;
  const bots = new Map<string, EgressBotLinkStatus>();
  for (const [botId, link] of Object.entries(raw.bots)) {
    if (typeof link === "string" && BOT_LINK_STATUSES.has(link)) {
      bots.set(botId, link as EgressBotLinkStatus);
    }
  }
  return { status, bots };
}

/**
 * How this Mac carries one bot (a task session asks with its parent's id).
 * Null while that is not known: before the shell reports, and while it
 * re-reads its links (`settling`), so a bot just switched on reads as
 * connecting rather than as elsewhere.
 */
export function egressBotLink(
  state: EgressLinkState | null,
  botId: string,
  settling: boolean,
): EgressBotLink | null {
  if (!state) return null;
  // An older shell's one status covers every bot it carries; "off" there means none.
  const here = state.bots ? state.bots.get(botId) : state.status === "off" ? null : state.status;
  if (here) return here;
  if (settling) return null;
  // A Mac that could not read its links carries none it knows of: it cannot tell.
  if (state.status === "offline" && (state.bots?.size ?? 0) === 0) return "offline";
  return "elsewhere";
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

/** Whether the shell can zoom its windows to a text size; a browser has its own zoom. */
export function canSetTextSize(): boolean {
  return typeof desktopBridge()?.setTextSize === "function";
}

/** Zooms the desktop's windows to the text size; nothing happens elsewhere. */
export function setDesktopTextSize(size: number): void {
  desktopBridge()?.setTextSize?.(size);
}

/** Whether the shell has a mascot to show or hide; a browser has none, nor has an older shell. */
export function canSetMascot(): boolean {
  return typeof desktopBridge()?.setMascot === "function";
}

/** Shows or hides the desktop's mascot; nothing happens elsewhere. */
export function setDesktopMascot(enabled: boolean): void {
  desktopBridge()?.setMascot?.(enabled);
}

/** Whether the shell checks for updates on its own and can be told not to; a browser never checks. */
export function canSetAutoUpdate(): boolean {
  return typeof desktopBridge()?.setAutoUpdate === "function";
}

/** Starts or stops the desktop's own update checks; nothing happens elsewhere. */
export function setDesktopAutoUpdate(enabled: boolean): void {
  desktopBridge()?.setAutoUpdate?.(enabled);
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

type EgressBridge = NonNullable<HushDesktop["egress"]>;

/** The same bounds the API puts on a device id. */
function isEgressBridge(value: unknown): value is EgressBridge {
  return (
    isRecord(value) &&
    typeof value.deviceId === "string" &&
    value.deviceId.length > 0 &&
    value.deviceId.length <= 128 &&
    typeof value.subscribe === "function" &&
    typeof value.sync === "function"
  );
}

export type EgressLink = {
  /** This install's opaque id: the device a bot's grant names. */
  deviceId: string;
  /** Null until the shell first reports. */
  state: Accessor<EgressLinkState | null>;
  /** How this Mac carries one switched-on bot; null while not known yet. */
  linkOf(botId: string, workspace?: boolean): EgressBotLink | null;
  /**
   * Resolves once the shell re-read its links; never rejects. With a bot, that
   * bot reads as not known yet until then; the others keep their lines.
   */
  sync(botId?: string): Promise<void>;
};

/**
 * The Mac's links as a signal, subscribed for the lifetime of the owning Solid
 * scope. Null outside the macOS desktop and in a shell without one, so callers
 * offer nothing there.
 */
export function createEgressLink(): EgressLink | null {
  const bridge = desktopBridge();
  const egress = bridge?.platform === "darwin" ? bridge.egress : undefined;
  if (!isEgressBridge(egress)) return null;
  const [state, setState] = createSignal<EgressLinkState | null>(null);
  // Which bots this Mac carries is known once a re-read asked from here has finished.
  const [synced, setSynced] = createSignal(false);
  // Bots just switched here or elsewhere, until the re-read they asked for has finished.
  const [pending, setPending] = createSignal<ReadonlyMap<string, number>>(new Map());
  const settle = (botId: string, change: 1 | -1): void => {
    setPending((current) => {
      const next = new Map(current);
      const count = (next.get(botId) ?? 0) + change;
      if (count > 0) next.set(botId, count);
      else next.delete(botId);
      return next;
    });
  };
  const unsubscribe = egress.subscribe((raw) => {
    const next = parseEgressLinkState(raw);
    if (next) setState(next);
  });
  onCleanup(unsubscribe);
  return {
    deviceId: egress.deviceId,
    state,
    linkOf: (botId, workspace) => {
      const current = state();
      if (workspace && (!synced() || pending().has(botId))) return null;
      // Older desktop shells name only the representative bot of the shared
      // workspace link. Its connection still carries every workspace screen.
      if (workspace && synced() && current && current.status !== "off" && current.bots?.size) {
        return current.status;
      }
      return egressBotLink(current, botId, !synced() || pending().has(botId));
    },
    sync: async (botId) => {
      if (botId) settle(botId, 1);
      try {
        await egress.sync();
      } catch {
        // The shell keeps its last links; the status line says what it can.
      } finally {
        batch(() => {
          if (botId) settle(botId, -1);
          setSynced(true);
        });
      }
    },
  };
}
