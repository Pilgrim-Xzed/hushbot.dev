import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { IncomingHttpHeaders, RequestOptions, Server } from "node:http";
import { createServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import electronUpdater from "electron-updater";
import type { AppAdapter } from "electron-updater/out/AppAdapter.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConfigurableUpdater } from "./updater-config.js";
import {
  configureAutoUpdater,
  STAGING_HEADER,
  STAGING_HEADER_VALUE,
  STAGING_ID,
  seedUpdaterId,
  UPDATE_CHANNEL,
  UPDATER_ID_FILE,
} from "./updater-config.js";

/** Mimics AppUpdater: the channel setter turns downgrades on and the logger defaults to console. */
function fakeUpdater() {
  const calls: unknown[] = [];
  let channel: string | null = null;
  const updater: ConfigurableUpdater & { calls: unknown[] } = {
    calls,
    logger: console,
    autoDownload: true,
    autoInstallOnAppQuit: true,
    allowPrerelease: false,
    allowDowngrade: false,
    requestHeaders: null,
    get channel() {
      return channel;
    },
    set channel(value) {
      channel = value;
      this.allowDowngrade = true;
    },
    setFeedURL(options) {
      calls.push(options);
    },
  };
  return updater;
}

describe("configureAutoUpdater", () => {
  it("silences the logger, makes downloads and installs explicit, and forbids downgrades", () => {
    const updater = fakeUpdater();
    configureAutoUpdater(updater, "https://app.example/desktop/updates");
    expect(updater.logger).toBeNull();
    expect(updater.autoDownload).toBe(false);
    expect(updater.autoInstallOnAppQuit).toBe(false);
    expect(updater.allowPrerelease).toBe(false);
    expect(updater.channel).toBe(UPDATE_CHANNEL);
    expect(updater.allowDowngrade).toBe(false);
    expect(updater.calls).toEqual([
      { provider: "generic", url: "https://app.example/desktop/updates", channel: "latest" },
    ]);
  });

  it("replaces the per-install staging id header with a constant", () => {
    const updater = fakeUpdater();
    configureAutoUpdater(updater, "https://app.example/desktop/updates");
    expect(updater.requestHeaders).toEqual({ [STAGING_HEADER]: STAGING_HEADER_VALUE });
    expect(STAGING_HEADER).toBe("x-user-staging-id");
    expect(STAGING_HEADER_VALUE).toBe("0");
  });
});

describe("seedUpdaterId", () => {
  let userData: string;
  beforeEach(() => {
    userData = mkdtempSync(join(tmpdir(), "hush-updater-id-"));
  });
  afterEach(() => rmSync(userData, { recursive: true, force: true }));

  it("writes the nil UUID, which electron-updater accepts and nobody owns", () => {
    expect(STAGING_ID).toMatch(/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/);
    expect(STAGING_ID).toBe("00000000-0000-0000-0000-000000000000");
    seedUpdaterId(userData);
    expect(readFileSync(join(userData, UPDATER_ID_FILE), "utf8")).toBe(STAGING_ID);
  });

  it("replaces an id a previous library run generated and keeps the constant", () => {
    const file = join(userData, UPDATER_ID_FILE);
    writeFileSync(file, "3f2b8c1e-9a4d-5e7b-8c2f-1d5e6a7b8c9d");
    seedUpdaterId(userData);
    expect(readFileSync(file, "utf8")).toBe(STAGING_ID);
    seedUpdaterId(userData);
    expect(readFileSync(file, "utf8")).toBe(STAGING_ID);
  });
});

/**
 * The real library against a local feed, outside Electron: electron-updater
 * accepts an app adapter in place of `electron.app` and the executor it hands
 * the provider is swappable, so the metadata request can be caught on the
 * wire. Pins what `configureAutoUpdater` relies on (`computeFinalHeaders`
 * applying `requestHeaders` last, `UUID.check` taking the nil id) across
 * library upgrades.
 */
describe("electron-updater on the wire", () => {
  type Hit = { path: string; headers: IncomingHttpHeaders };
  const FEED = [
    "version: 9.9.9",
    "files:",
    "  - url: Hush-9.9.9-universal.zip",
    "    sha512: AA==",
    "    size: 1",
    "path: Hush-9.9.9-universal.zip",
    "sha512: AA==",
    "releaseDate: '2026-01-01T00:00:00.000Z'",
    // A 1% rollout: the nil id lands inside it, a random one almost never does.
    "stagingPercentage: 1",
    "",
  ].join("\n");
  let server: Server;
  let origin: string;
  let hits: Hit[];
  let userData: string;

  /** Plain Node http in place of the Electron executor; only `request` is used for metadata. */
  const httpExecutor = {
    request(options: RequestOptions): Promise<string> {
      return new Promise((resolve, reject) => {
        const req = request(options, (response) => {
          let body = "";
          response.setEncoding("utf8");
          response.on("data", (chunk: string) => {
            body += chunk;
          });
          response.on("end", () => resolve(body));
        });
        req.on("error", reject);
        req.end();
      });
    },
  };

  class WireUpdater extends electronUpdater.AppUpdater {
    constructor(app: AppAdapter) {
      super(null, app);
      Object.assign(this, { httpExecutor });
    }
    protected override doDownloadUpdate(): Promise<string[]> {
      return Promise.reject(new Error("not downloaded on the wire"));
    }
    override quitAndInstall(): void {}
  }

  function fakeApp(): AppAdapter {
    return {
      version: "0.1.0",
      name: "Hush bot",
      isPackaged: true,
      appUpdateConfigPath: join(userData, "app-update.yml"),
      userDataPath: userData,
      baseCachePath: join(userData, "cache"),
      whenReady: () => Promise.resolve(),
      relaunch() {},
      quit() {},
      onQuit() {},
    };
  }

  beforeEach(async () => {
    userData = mkdtempSync(join(tmpdir(), "hush-updater-wire-"));
    hits = [];
    server = createServer((req, res) => {
      hits.push({ path: req.url ?? "", headers: req.headers });
      res.setHeader("content-type", "text/yaml");
      res.end(FEED);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(userData, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it("sends the constant in place of the staging id, keeps the nil id on disk and logs nothing", async () => {
    const logs = (["log", "info", "warn", "error", "debug"] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation(() => {}),
    );
    seedUpdaterId(userData);
    const updater = new WireUpdater(fakeApp());
    configureAutoUpdater(updater, `${origin}/desktop/updates`);

    const result = await updater.checkForUpdates();
    expect(result?.isUpdateAvailable).toBe(true);
    expect(result?.updateInfo.version).toBe("9.9.9");
    expect(result?.downloadPromise ?? null).toBeNull();

    expect(hits).toHaveLength(1);
    const hit = hits[0] as Hit;
    expect(hit.path).toMatch(
      /^\/desktop\/updates\/latest(-mac|-linux(-\w+)?)?\.yml(\?noCache=\w+)?$/,
    );
    expect(hit.headers[STAGING_HEADER]).toBe(STAGING_HEADER_VALUE);
    expect(JSON.stringify(hit.headers)).not.toMatch(/[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}/);
    expect(readFileSync(join(userData, UPDATER_ID_FILE), "utf8")).toBe(STAGING_ID);
    for (const log of logs) expect(log).not.toHaveBeenCalled();
  });

  it("would otherwise write a random id, which the header override still keeps off the wire", async () => {
    expect(existsSync(join(userData, UPDATER_ID_FILE))).toBe(false);
    const updater = new WireUpdater(fakeApp());
    configureAutoUpdater(updater, `${origin}/desktop/updates`);
    await updater.checkForUpdates();
    const generated = readFileSync(join(userData, UPDATER_ID_FILE), "utf8");
    expect(generated).toMatch(/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/);
    expect(generated).not.toBe(STAGING_ID);
    expect((hits[0] as Hit).headers[STAGING_HEADER]).toBe(STAGING_HEADER_VALUE);
    expect(JSON.stringify(hits)).not.toContain(generated);
  });
});
