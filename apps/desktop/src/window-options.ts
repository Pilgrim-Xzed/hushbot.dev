/**
 * Every renderer is the Hush web app on the app origin, so every window shares
 * one hardening: no Node in the renderer, context isolation on, Chromium
 * sandbox on. Each window gets its own narrow preload: the main window's
 * exposes `window.hushDesktop` (main-preload.cts), the pet's `window.hushPet`
 * (pet-preload.cts); neither exposes ipcRenderer itself.
 *
 * Chrome follows the HUSH design system: inset traffic lights aligned with the
 * compact app toolbar, and a paper background (the `--paper` token in light and
 * dark) so the window never flashes a foreign color before the app paints. The
 * main window is created hidden and shown on `ready-to-show`.
 */

import { join } from "node:path";
import { deviceArgument, versionArgument } from "./bridge.js";
import { PET_INITIAL } from "./pet.js";

/** The product name. package.json `productName` repeats it; Electron reads that as `app.name`. */
export const APP_NAME = "Hush bot";

/** Fully transparent, not a product color: the pet paints only its own content. */
const TRANSPARENT = "#00000000";

export const HARDENED_WEB_PREFERENCES = {
  contextIsolation: true,
  nodeIntegration: false,
  sandbox: true,
} as const;

/**
 * The icon file for a platform, in `assets/` beside package.json (`app.getAppPath()`).
 * macOS shows it in the Dock and loads only PNG at runtime (the .icns there is for the
 * bundle); Windows wants an .ico on the window; Linux takes the PNG on the window.
 */
export function appIconPath(platform: string, appPath: string): string {
  return join(appPath, "assets", platform === "win32" ? "icon.ico" : "icon.png");
}

/** What the main window's preload needs: its path, the app version and this install's device id. */
export type MainBridge = { preload: string; version: string; deviceId: string };

/**
 * Hidden until `ready-to-show`. `icon` is the window icon where the platform
 * shows one; macOS uses the Dock instead. The version and the device id travel
 * to the sandboxed preload as process arguments, the only channel it has
 * before IPC. `zoom` is the saved text size, so the first paint is already at it.
 */
export function browserWindowOptions(
  backgroundColor: string | undefined,
  bridge: MainBridge,
  icon?: string,
  zoom = 1,
) {
  const additionalArguments: string[] = [
    versionArgument(bridge.version),
    deviceArgument(bridge.deviceId),
  ];
  return {
    title: APP_NAME,
    icon,
    show: false,
    width: 1280,
    height: 800,
    minWidth: 960,
    minHeight: 640,
    titleBarStyle: "hiddenInset",
    trafficLightPosition: { x: 20, y: 15 },
    backgroundColor,
    webPreferences: {
      ...HARDENED_WEB_PREFERENCES,
      preload: bridge.preload,
      additionalArguments,
      zoomFactor: zoom,
    },
  } as const;
}

/**
 * A frameless, transparent, always-on-top window sized to its content. It stays
 * focusable so its input can take keystrokes, and is shown only after its
 * renderer reports a size. The OS never drags it (`movable: false` only stops
 * user moves); validated drag messages move it with setBounds. Spellcheck is
 * off so the pet never triggers a dictionary download.
 */
export function petWindowOptions(preloadPath: string, zoom = 1) {
  return {
    width: PET_INITIAL.width,
    height: PET_INITIAL.height,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: TRANSPARENT,
    hasShadow: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    focusable: true,
    acceptFirstMouse: true,
    hiddenInMissionControl: true,
    roundedCorners: false,
    title: APP_NAME,
    webPreferences: {
      ...HARDENED_WEB_PREFERENCES,
      preload: preloadPath,
      spellcheck: false,
      zoomFactor: zoom,
    },
  } as const;
}
