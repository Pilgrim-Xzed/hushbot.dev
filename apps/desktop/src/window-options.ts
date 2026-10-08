/**
 * Every renderer is the Hush web app loaded over the network, so every window
 * shares one hardening: no Node in the renderer, context isolation on, Chromium
 * sandbox on. The main window has no preload; only the pet gets one, and it
 * exposes a few validated calls (see pet-preload.cts).
 *
 * Chrome follows the HUSH design system: inset traffic lights aligned with the
 * compact app toolbar, and a paper background (the `--paper` token in light and
 * dark) so the window never flashes a foreign color before the app paints.
 */

import { join } from "node:path";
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

/** `icon` is the window icon where the platform shows one; macOS uses the Dock instead. */
export function browserWindowOptions(backgroundColor: string | undefined, icon?: string) {
  return {
    title: APP_NAME,
    icon,
    width: 1280,
    height: 800,
    minWidth: 960,
    minHeight: 640,
    titleBarStyle: "hiddenInset",
    trafficLightPosition: { x: 20, y: 15 },
    backgroundColor,
    webPreferences: { ...HARDENED_WEB_PREFERENCES },
  } as const;
}

/**
 * A frameless, transparent, always-on-top window sized to its content. It stays
 * focusable so its input can take keystrokes, and is shown only after its
 * renderer reports a size. The OS never drags it (`movable: false` only stops
 * user moves); validated drag messages move it with setBounds. Spellcheck is
 * off so the pet never triggers a dictionary download.
 */
export function petWindowOptions(preloadPath: string) {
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
    webPreferences: { ...HARDENED_WEB_PREFERENCES, preload: preloadPath, spellcheck: false },
  } as const;
}
