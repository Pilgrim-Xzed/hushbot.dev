/**
 * The main window's bridge: what `window.hushDesktop` carries between the web
 * app and the shell. The sandboxed preload (main-preload.cts) cannot import
 * this file, so it repeats the channel literals, the process arguments and
 * the state shapes; bridge.test.ts keeps them equal. apps/web/src/lib/desktop.ts
 * holds the renderer's copy of the types.
 */

/** IPC channels. `desktop:` keeps them apart from the pet's `pet:` channels. */
export const BRIDGE_CHANNELS = {
  updaterSubscribe: "desktop:updater-subscribe",
  updaterUnsubscribe: "desktop:updater-unsubscribe",
  /** Main → renderer: an UpdateState after every change (and once on subscribe). */
  updaterState: "desktop:updater-state",
  updaterCheck: "desktop:updater-check",
  updaterInstall: "desktop:updater-install",
  whatsNew: "desktop:whats-new",
  /** Optional local app appearance, read from fixed installed assets; never accepts a path. */
  loadClaudeFonts: "desktop:load-claude-fonts",
  reportTheme: "desktop:report-theme",
  egressSubscribe: "desktop:egress-subscribe",
  egressUnsubscribe: "desktop:egress-unsubscribe",
  /** Main → renderer: an EgressLinkState after every change (and once on subscribe). */
  egressState: "desktop:egress-state",
  egressSync: "desktop:egress-sync",
  /** Renderer → main: the text size to zoom every window to, one of TEXT_SIZES. */
  setTextSize: "desktop:set-text-size",
  /** Renderer → main: whether the mascot window lives on this desktop (a boolean). */
  setMascot: "desktop:set-mascot",
  /** Renderer → main: whether the shell checks for updates on its own (a boolean). */
  setAutoUpdate: "desktop:set-auto-update",
} as const;

export type UpdateErrorCode = "offline" | "feed" | "download" | "install";

/**
 * `ready` may carry `notes`: at most five plain-text lines from the feed's
 * release notes for the update (release-notes.ts), absent when it has none.
 */
export type UpdateState =
  | { status: "disabled" | "idle" | "checking" | "up-to-date" | "installing" }
  | { status: "downloading"; percent: number }
  | { status: "ready"; version: string; notes?: string[] }
  | { status: "error"; code: UpdateErrorCode };

/** At most five plain-text lines for the versions since the last run. */
export type WhatsNew = { version: string; items: string[] };

/** In-memory font bytes only; no installation path or file name crosses the bridge. */
export type ClaudeFont = {
  family: "sans" | "mono";
  style: "normal" | "italic";
  data: Uint8Array;
};

/**
 * This Mac's links for "Through your Mac": `bots` holds the status of each
 * bot it carries, by bot id; a bot missing from it is not carried here.
 * `status` is the best of them, for renderers that predate `bots`, and `off`
 * when no bot routes through this Mac. Never a destination, an address or a
 * credential.
 */
export type EgressStatus = "off" | "connecting" | "connected" | "offline" | "replaced";
export type EgressBotStatus = Exclude<EgressStatus, "off">;
export type EgressLinkState = { status: EgressStatus; bots: Record<string, EgressBotStatus> };

/** The preload learns the app version from the window's process arguments. */
export const VERSION_ARGUMENT = "--hush-version=";
/** ...and this install's opaque device id the same way. */
export const DEVICE_ARGUMENT = "--hush-device=";

/** What main appends to the renderer's argv (webPreferences.additionalArguments). */
export function versionArgument(version: string): string {
  return `${VERSION_ARGUMENT}${version}`;
}

export function deviceArgument(deviceId: string): string {
  return `${DEVICE_ARGUMENT}${deviceId}`;
}
