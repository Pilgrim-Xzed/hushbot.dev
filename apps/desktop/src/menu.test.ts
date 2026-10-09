import type { MenuItemConstructorOptions } from "electron";
import { describe, expect, it } from "vitest";
import { CHECK_FOR_UPDATES_LABEL, menuTemplate } from "./menu.js";
import { APP_NAME } from "./window-options.js";

function flatten(items: readonly MenuItemConstructorOptions[]): MenuItemConstructorOptions[] {
  return items.flatMap((item) => [
    item,
    ...(Array.isArray(item.submenu) ? flatten(item.submenu) : []),
  ]);
}

/** Clicks a menu item found by label; the item must exist. */
function click(item: MenuItemConstructorOptions | undefined) {
  expect(item).toBeDefined();
  (item?.click as (() => void) | undefined)?.();
}

function actions() {
  const calls: string[] = [];
  return {
    calls,
    checkForUpdates: () => calls.push("check"),
    showAbout: () => calls.push("about"),
  };
}

describe("menuTemplate", () => {
  it("gives macOS the app menu with About, Check for Updates…, Edit and Window", () => {
    const deps = actions();
    const template = menuTemplate("darwin", deps);
    expect(template.map((item) => item.label ?? item.role)).toEqual([
      APP_NAME,
      "editMenu",
      "windowMenu",
    ]);
    const items = flatten(template);
    expect(items.some((item) => item.role === "about")).toBe(true);
    expect(items.some((item) => item.role === "quit")).toBe(true);
    const check = items.find((item) => item.label === CHECK_FOR_UPDATES_LABEL);
    expect(check?.enabled).not.toBe(false);
    click(check);
    expect(deps.calls).toEqual(["check"]);
  });

  it("gives other platforms a File menu with the same actions", () => {
    const deps = actions();
    const template = menuTemplate("win32", deps);
    expect(template.map((item) => item.label ?? item.role)).toEqual([
      "File",
      "editMenu",
      "windowMenu",
    ]);
    const items = flatten(template);
    const check = items.find((item) => item.label === CHECK_FOR_UPDATES_LABEL);
    expect(check?.enabled).not.toBe(false);
    const about = items.find((item) => item.label === `About ${APP_NAME}`);
    click(about);
    click(check);
    expect(deps.calls).toEqual(["about", "check"]);
  });

  it("never disables Check for Updates…: when updates are off, the click explains why", () => {
    for (const platform of ["darwin", "win32", "linux"]) {
      const items = flatten(menuTemplate(platform, actions()));
      const checks = items.filter((item) => item.label === CHECK_FOR_UPDATES_LABEL);
      expect(checks).toHaveLength(1);
      expect(checks[0]).not.toHaveProperty("enabled");
    }
  });
});
