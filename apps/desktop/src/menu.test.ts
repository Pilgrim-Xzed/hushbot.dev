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
    const template = menuTemplate("darwin", true, deps);
    expect(template.map((item) => item.label ?? item.role)).toEqual([
      APP_NAME,
      "editMenu",
      "windowMenu",
    ]);
    const items = flatten(template);
    expect(items.some((item) => item.role === "about")).toBe(true);
    expect(items.some((item) => item.role === "quit")).toBe(true);
    const check = items.find((item) => item.label === CHECK_FOR_UPDATES_LABEL);
    expect(check?.enabled).toBe(true);
    click(check);
    expect(deps.calls).toEqual(["check"]);
  });

  it("gives other platforms a File menu with the same actions", () => {
    const deps = actions();
    const template = menuTemplate("win32", false, deps);
    expect(template.map((item) => item.label ?? item.role)).toEqual([
      "File",
      "editMenu",
      "windowMenu",
    ]);
    const items = flatten(template);
    const check = items.find((item) => item.label === CHECK_FOR_UPDATES_LABEL);
    expect(check?.enabled).toBe(false);
    const about = items.find((item) => item.label === `About ${APP_NAME}`);
    click(about);
    expect(deps.calls).toEqual(["about"]);
  });

  it("disables Check for Updates… when the updater is off", () => {
    const check = flatten(menuTemplate("darwin", false, actions())).find(
      (item) => item.label === CHECK_FOR_UPDATES_LABEL,
    );
    expect(check?.enabled).toBe(false);
  });
});
