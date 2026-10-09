import type { OutgoingHttpHeaders } from "node:http";
import { join } from "node:path";
import { readSmallFile, writeSmallFile } from "./small-file.js";

/**
 * How electron-updater is configured, kept apart from the Electron wiring so
 * the settings that matter for privacy and safety are unit-tested:
 *
 * - `logger = null`: its default logger is `console` and it logs the feed URL
 *   and the staging id (AppUpdater.js:179, :330, :518).
 * - `allowDowngrade = false` **after** `channel`, whose setter silently turns
 *   downgrades on (AppUpdater.js:33-45).
 * - `requestHeaders` overrides the `x-user-staging-id` header every metadata
 *   request carries (AppUpdater.js:386-387, computeFinalHeaders :333-338) with
 *   a constant, and `.updaterId` is pre-seeded with the nil UUID (which
 *   `UUID.check` accepts) so no per-install id is ever generated, let alone
 *   sent. The nil id puts every install inside any staged rollout.
 * - Downloads and installs are explicit: the controller decides.
 */

/** The nil UUID: accepted by electron-updater, identifies nobody. */
export const STAGING_ID = "00000000-0000-0000-0000-000000000000";
/** What leaves the machine in place of the staging id. */
export const STAGING_HEADER = "x-user-staging-id";
export const STAGING_HEADER_VALUE = "0";
/** electron-updater's own file name for the staging id, in userData. */
export const UPDATER_ID_FILE = ".updaterId";
export const UPDATE_CHANNEL = "latest";

/** The slice of electron-updater's AppUpdater this module touches. */
export type ConfigurableUpdater = {
  logger: unknown;
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  allowPrerelease: boolean;
  allowDowngrade: boolean;
  channel: string | null;
  requestHeaders: OutgoingHttpHeaders | null;
  setFeedURL(options: { provider: "generic"; url: string; channel: string }): void;
};

export function configureAutoUpdater(updater: ConfigurableUpdater, url: string): void {
  updater.logger = null;
  updater.autoDownload = false;
  updater.autoInstallOnAppQuit = false;
  updater.allowPrerelease = false;
  updater.channel = UPDATE_CHANNEL;
  // After `channel`: its setter turns downgrades on.
  updater.allowDowngrade = false;
  updater.requestHeaders = { [STAGING_HEADER]: STAGING_HEADER_VALUE };
  updater.setFeedURL({ provider: "generic", url, channel: UPDATE_CHANNEL });
}

/** Writes the constant staging id unless it is already there. Best effort. */
export function seedUpdaterId(userData: string): void {
  const file = join(userData, UPDATER_ID_FILE);
  if (readSmallFile(file, STAGING_ID.length) === STAGING_ID) return;
  writeSmallFile(file, STAGING_ID);
}
