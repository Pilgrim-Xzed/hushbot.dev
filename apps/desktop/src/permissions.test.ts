import { describe, expect, it } from "vitest";
import { permissionAllowed, RENDERER_PERMISSIONS } from "./permissions.js";

const APP = "https://app.example";

describe("permissionAllowed", () => {
  it("grants the app origin the clipboard, notifications and the microphone only", () => {
    expect(permissionAllowed("clipboard-sanitized-write", `${APP}/`, APP)).toBe(true);
    expect(permissionAllowed("notifications", `${APP}/#view=chat`, APP)).toBe(true);
    expect(permissionAllowed("media", `${APP}/`, APP, ["audio"])).toBe(true);
    expect(permissionAllowed("media", `${APP}/`, APP, ["audio", "video"])).toBe(false);
    expect(permissionAllowed("media", `${APP}/`, APP, ["video"])).toBe(false);
    expect(permissionAllowed("media", `${APP}/`, APP)).toBe(false);
  });

  it("denies everything else by default", () => {
    for (const permission of [
      "geolocation",
      "camera",
      "display-capture",
      "clipboard-read",
      "fullscreen",
      "pointerLock",
      "openExternal",
      "hid",
      "usb",
      "unknown",
    ]) {
      expect(permissionAllowed(permission, `${APP}/`, APP), permission).toBe(false);
      expect(RENDERER_PERMISSIONS.has(permission)).toBe(false);
    }
  });

  it("denies other origins and unknown requesters", () => {
    expect(permissionAllowed("notifications", "https://other.example/", APP)).toBe(false);
    expect(permissionAllowed("notifications", "http://app.example/", APP)).toBe(false);
    expect(permissionAllowed("notifications", undefined, APP)).toBe(false);
    expect(permissionAllowed("notifications", "not a url", APP)).toBe(false);
    expect(permissionAllowed("media", "https://other.example/", APP, ["audio"])).toBe(false);
  });
});
