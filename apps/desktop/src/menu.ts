import type { MenuItemConstructorOptions } from "electron";
import { APP_NAME } from "./window-options.js";

/**
 * The application menu: About, "Check for Updates…" (enabled only while the
 * updater is on), and the standard Edit and Window items so copy, paste and
 * the window shortcuts work. Pure: main.ts builds it with Menu.buildFromTemplate.
 */
export const CHECK_FOR_UPDATES_LABEL = "Check for Updates…";

export type MenuActions = {
  checkForUpdates: () => void;
  showAbout: () => void;
};

export function menuTemplate(
  platform: string,
  updaterEnabled: boolean,
  actions: MenuActions,
): MenuItemConstructorOptions[] {
  const check: MenuItemConstructorOptions = {
    label: CHECK_FOR_UPDATES_LABEL,
    enabled: updaterEnabled,
    click: () => actions.checkForUpdates(),
  };
  const first: MenuItemConstructorOptions =
    platform === "darwin"
      ? {
          label: APP_NAME,
          submenu: [
            { role: "about" },
            { type: "separator" },
            check,
            { type: "separator" },
            { role: "services" },
            { type: "separator" },
            { role: "hide" },
            { role: "hideOthers" },
            { role: "unhide" },
            { type: "separator" },
            { role: "quit" },
          ],
        }
      : {
          label: "File",
          submenu: [
            check,
            { label: `About ${APP_NAME}`, click: () => actions.showAbout() },
            { type: "separator" },
            { role: "quit" },
          ],
        };
  return [first, { role: "editMenu" }, { role: "windowMenu" }];
}
