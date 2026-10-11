import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PET_INITIAL } from "./pet.js";
import {
  APP_NAME,
  appIconPath,
  browserWindowOptions,
  HARDENED_WEB_PREFERENCES,
  petWindowOptions,
} from "./window-options.js";
import { readWindowPaper } from "./window-theme.js";

const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const tokens = new URL("../../web/src/tokens.css", import.meta.url);
const paper = (prefersDark: boolean) => readWindowPaper(tokens, prefersDark);
const bridge = {
  preload: "/app/dist/main-preload.cjs",
  version: "0.1.0",
  deviceId: "3f2b8c1e-9a4d-4e7b-8c2f-1d5e6a7b8c9d",
};
const mainOptions = (prefersDark: boolean, icon?: string) =>
  browserWindowOptions(paper(prefersDark), bridge, icon);

describe("APP_NAME", () => {
  it("is the productName Electron reads as app.name", () => {
    expect(manifest.productName).toBe(APP_NAME);
  });
});

describe("HARDENED_WEB_PREFERENCES", () => {
  it("keeps Node out of the renderer behind isolation and the sandbox", () => {
    expect(HARDENED_WEB_PREFERENCES).toEqual({
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    });
  });
});

describe("appIconPath", () => {
  it("is the PNG for macOS and Linux and the ICO for Windows, beside package.json", () => {
    expect(appIconPath("darwin", "/app")).toBe(join("/app", "assets", "icon.png"));
    expect(appIconPath("linux", "/app")).toBe(join("/app", "assets", "icon.png"));
    expect(appIconPath("win32", "/app")).toBe(join("/app", "assets", "icon.ico"));
  });

  it("ships every icon file the shell or a bundle loads", () => {
    for (const file of ["icon.png", "icon.ico", "icon.icns"]) {
      expect(existsSync(new URL(`../assets/${file}`, import.meta.url)), file).toBe(true);
    }
  });
});

describe("browserWindowOptions", () => {
  it("hardens the renderer regardless of theme", () => {
    for (const prefersDark of [false, true]) {
      const { webPreferences } = mainOptions(prefersDark);
      expect(webPreferences.contextIsolation).toBe(true);
      expect(webPreferences.nodeIntegration).toBe(false);
      expect(webPreferences.sandbox).toBe(true);
    }
  });

  it("adds only the main preload, the version, the device id and the zoom to the hardening", () => {
    const { webPreferences } = mainOptions(false);
    expect(webPreferences).toMatchObject(HARDENED_WEB_PREFERENCES);
    expect(webPreferences.preload).toBe(bridge.preload);
    expect(webPreferences.additionalArguments).toEqual([
      "--hush-version=0.1.0",
      "--hush-device=3f2b8c1e-9a4d-4e7b-8c2f-1d5e6a7b8c9d",
    ]);
    expect(webPreferences.zoomFactor).toBe(1);
    expect(Object.keys(webPreferences).sort()).toEqual(
      [
        ...Object.keys(HARDENED_WEB_PREFERENCES),
        "preload",
        "additionalArguments",
        "zoomFactor",
      ].sort(),
    );
  });

  it("opens at the saved text size", () => {
    expect(browserWindowOptions(undefined, bridge, undefined, 1.25).webPreferences.zoomFactor).toBe(
      1.25,
    );
  });

  it("starts hidden, to be shown on ready-to-show", () => {
    expect(mainOptions(false).show).toBe(false);
  });

  it("opens at 1280x800 and never shrinks below 960x640", () => {
    const options = mainOptions(false);
    expect(options.width).toBe(1280);
    expect(options.height).toBe(800);
    expect(options.minWidth).toBe(960);
    expect(options.minHeight).toBe(640);
  });

  it("uses inset window chrome with traffic lights on the sidebar brand row", () => {
    const options = mainOptions(false);
    expect(options.titleBarStyle).toBe("hiddenInset");
    expect(options.trafficLightPosition).toEqual({ x: 20, y: 15 });
  });

  it("paints the paper background for the active theme", () => {
    expect(mainOptions(false).backgroundColor).toBe(paper(false));
    expect(mainOptions(true).backgroundColor).toBe(paper(true));
    expect(paper(false)).toMatch(/^#[0-9a-f]{6}$/i);
    expect(paper(true)).toMatch(/^#[0-9a-f]{6}$/i);
    expect(paper(false)).not.toBe(paper(true));
  });

  it("keeps hardened preferences when the appearance asset is unavailable", () => {
    const color = readWindowPaper(new URL("./missing-tokens.css", import.meta.url), false);
    const options = browserWindowOptions(color, bridge);
    expect(options.backgroundColor).toBeUndefined();
    expect(options.webPreferences).toMatchObject(HARDENED_WEB_PREFERENCES);
  });

  it("is titled with the product name and carries the window icon only when given one", () => {
    expect(mainOptions(false).title).toBe(APP_NAME);
    expect(mainOptions(false).icon).toBeUndefined();
    expect(mainOptions(false, "/app/assets/icon.ico").icon).toBe("/app/assets/icon.ico");
  });
});

describe("petWindowOptions", () => {
  const preload = "/app/dist/pet-preload.cjs";

  it("shares the hardening and adds only its preload, spellcheck off and the zoom", () => {
    const { webPreferences } = petWindowOptions(preload);
    expect(webPreferences).toMatchObject(HARDENED_WEB_PREFERENCES);
    expect(webPreferences.preload).toBe(preload);
    expect(webPreferences.spellcheck).toBe(false);
    expect(webPreferences.zoomFactor).toBe(1);
    expect(petWindowOptions(preload, 1.1).webPreferences.zoomFactor).toBe(1.1);
    expect(Object.keys(webPreferences).sort()).toEqual(
      [...Object.keys(HARDENED_WEB_PREFERENCES), "preload", "spellcheck", "zoomFactor"].sort(),
    );
  });

  it("is a frameless, transparent, always-on-top window that stays out of the way", () => {
    const options = petWindowOptions(preload);
    expect(options).toMatchObject({
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: "#00000000",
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
    });
  });

  it("starts at the initial pet size", () => {
    const options = petWindowOptions(preload);
    expect({ width: options.width, height: options.height }).toEqual(PET_INITIAL);
  });

  it("never leaks its preload into the shared preferences or the main window", () => {
    petWindowOptions(preload);
    expect("preload" in HARDENED_WEB_PREFERENCES).toBe(false);
    expect(mainOptions(true).webPreferences.preload).not.toBe(preload);
    expect("additionalArguments" in petWindowOptions(preload).webPreferences).toBe(false);
  });
});
