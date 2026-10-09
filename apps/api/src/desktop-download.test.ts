import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import {
  createDesktopDownloadApp,
  DESKTOP_DOWNLOAD_PREFIX,
  LATEST_TTL_MS,
  macInstallerName,
  parseLatestRelease,
} from "./desktop-download.js";

const UPSTREAM = "https://releases.example.test/hush/latest/download/";

const YML = [
  "version: 1.2.3",
  "files:",
  "  - url: Hush-1.2.3-universal.zip",
  "    sha512: abc",
  "path: Hush-1.2.3-universal.zip",
  "releaseDate: '2026-10-09T08:00:00.000Z'",
  "",
].join("\n");

interface Seen {
  url: string;
  method: string;
  headers: Headers;
}

/** A release store holding one channel file and the DMG it names. */
function store(options: { yml?: string | null; dmg?: Uint8Array | null; status?: number } = {}) {
  const seen: Seen[] = [];
  const yml = options.yml === undefined ? YML : options.yml;
  const dmg = options.dmg === undefined ? new TextEncoder().encode("DMG-BYTES") : options.dmg;
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = input instanceof URL ? input.href : input instanceof Request ? input.url : input;
    seen.push({ url, method: init?.method ?? "GET", headers: new Headers(init?.headers) });
    if (url.endsWith("/latest-mac.yml")) {
      if (yml === null) return new Response(null, { status: 404 });
      return new Response(yml, { headers: { "content-type": "text/yaml" } });
    }
    if (url.endsWith(`/${macInstallerName("1.2.3")}`) && dmg !== null) {
      if (init?.method === "HEAD") {
        return new Response(null, { headers: { "content-length": String(dmg.length) } });
      }
      const range = new Headers(init?.headers).get("range");
      if (range) {
        return new Response(dmg.slice(2), {
          status: 206,
          headers: { "content-range": `bytes 2-${dmg.length - 1}/${dmg.length}` },
        });
      }
      return new Response(dmg, {
        headers: {
          "content-type": "application/octet-stream",
          "content-length": String(dmg.length),
          "set-cookie": "tracker=1",
          etag: '"dmg-1.2.3"',
        },
      });
    }
    return new Response(null, { status: options.status ?? 404 });
  };
  return { fetchImpl, seen };
}

function mounted(app: Hono): Hono {
  return new Hono().route(DESKTOP_DOWNLOAD_PREFIX, app);
}

describe("parseLatestRelease", () => {
  it("reads the version and release date the channel file names", () => {
    expect(parseLatestRelease(YML)).toEqual({
      version: "1.2.3",
      releaseDate: "2026-10-09T08:00:00.000Z",
    });
    expect(parseLatestRelease("version: 2.0.0\n")).toEqual({ version: "2.0.0", releaseDate: null });
    expect(parseLatestRelease("files:\n  - url: x.zip\n")).toBeNull();
    expect(parseLatestRelease("version: latest\n")).toBeNull();
  });
});

describe("desktop download", () => {
  it("serves the newest DMG under a stable address with its versioned file name", async () => {
    const upstream = store();
    const app = mounted(
      createDesktopDownloadApp({ upstream: UPSTREAM, fetchImpl: upstream.fetchImpl }),
    );
    const response = await app.request(`${DESKTOP_DOWNLOAD_PREFIX}/mac`);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("DMG-BYTES");
    expect(response.headers.get("content-type")).toBe("application/x-apple-diskimage");
    expect(response.headers.get("content-disposition")).toBe(
      'attachment; filename="Hush-1.2.3-universal.dmg"',
    );
    expect(response.headers.get("cache-control")).toBe("no-cache");
    expect(response.headers.get("etag")).toBe('"dmg-1.2.3"');
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(upstream.seen.map((call) => call.url)).toEqual([
      `${UPSTREAM}latest-mac.yml`,
      `${UPSTREAM}Hush-1.2.3-universal.dmg`,
    ]);
    expect(upstream.seen.every((call) => call.headers.get("accept-encoding") === "identity")).toBe(
      true,
    );
  });

  it("answers HEAD and ranges for the installer like any asset", async () => {
    const upstream = store();
    const app = mounted(
      createDesktopDownloadApp({ upstream: UPSTREAM, fetchImpl: upstream.fetchImpl }),
    );
    const head = await app.request(`${DESKTOP_DOWNLOAD_PREFIX}/mac`, { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(head.body).toBeNull();
    const partial = await app.request(`${DESKTOP_DOWNLOAD_PREFIX}/mac`, {
      headers: { range: "bytes=2-" },
    });
    expect(partial.status).toBe(206);
    expect(await partial.text()).toBe("G-BYTES");
    expect(partial.headers.get("content-range")).toBe("bytes 2-8/9");
  });

  it("tells a page which version is out, readable from any origin, and caches briefly", async () => {
    let clock = 1_000;
    const upstream = store();
    const app = mounted(
      createDesktopDownloadApp({
        upstream: UPSTREAM,
        fetchImpl: upstream.fetchImpl,
        now: () => clock,
      }),
    );
    const first = await app.request(`${DESKTOP_DOWNLOAD_PREFIX}/latest.json`);
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({
      version: "1.2.3",
      releaseDate: "2026-10-09T08:00:00.000Z",
      mac: "/desktop/download/mac",
    });
    expect(first.headers.get("access-control-allow-origin")).toBe("*");
    expect(first.headers.get("cache-control")).toBe("public, max-age=300");
    // The channel file was read once for both answers inside the TTL…
    await app.request(`${DESKTOP_DOWNLOAD_PREFIX}/mac`);
    expect(upstream.seen.filter((call) => call.url.endsWith("latest-mac.yml"))).toHaveLength(1);
    // …and again once it expires, so a new release is picked up without a restart.
    clock += LATEST_TTL_MS;
    await app.request(`${DESKTOP_DOWNLOAD_PREFIX}/latest.json`);
    expect(upstream.seen.filter((call) => call.url.endsWith("latest-mac.yml"))).toHaveLength(2);
  });

  it("tells a person there is no release yet, and a page when the store is unreachable", async () => {
    // Before the first release (no upstream, or no channel file there) the link is a plain page.
    const missing = store({ yml: null });
    for (const app of [
      mounted(createDesktopDownloadApp({ upstream: null })),
      mounted(createDesktopDownloadApp({ upstream: UPSTREAM, fetchImpl: missing.fetchImpl })),
    ]) {
      const page = await app.request(`${DESKTOP_DOWNLOAD_PREFIX}/mac`);
      expect(page.status).toBe(503);
      expect(page.headers.get("content-type")).toBe("text/html; charset=utf-8");
      expect(page.headers.get("cache-control")).toBe("no-store");
      expect(page.headers.get("content-security-policy")).toBe("default-src 'none'");
      expect(await page.text()).toContain("No release yet.");
      const json = await app.request(`${DESKTOP_DOWNLOAD_PREFIX}/latest.json`);
      expect(json.status).toBe(404);
      expect(await json.json()).toEqual({ error: "no release" });
    }
    const broken = store({ yml: "not: a channel file\n" });
    const parsed = mounted(
      createDesktopDownloadApp({ upstream: UPSTREAM, fetchImpl: broken.fetchImpl }),
    );
    const page = await parsed.request(`${DESKTOP_DOWNLOAD_PREFIX}/mac`);
    expect(page.status).toBe(503);
    expect(await page.text()).toContain("Try again later.");
    expect((await parsed.request(`${DESKTOP_DOWNLOAD_PREFIX}/latest.json`)).status).toBe(502);
    // Nothing else lives under the prefix.
    expect((await parsed.request(`${DESKTOP_DOWNLOAD_PREFIX}/windows`)).status).toBe(404);
    expect((await parsed.request(`${DESKTOP_DOWNLOAD_PREFIX}/../rpc/auth/me`)).status).toBe(404);
  });

  it("never forwards the caller's cookies or identifying headers to the store", async () => {
    const upstream = store();
    const app = mounted(
      createDesktopDownloadApp({ upstream: UPSTREAM, fetchImpl: upstream.fetchImpl }),
    );
    await app.request(`${DESKTOP_DOWNLOAD_PREFIX}/mac`, {
      headers: { cookie: "__Host-hush=secret", authorization: "Bearer x", "user-agent": "me" },
    });
    for (const call of upstream.seen) {
      expect(call.headers.get("cookie")).toBeNull();
      expect(call.headers.get("authorization")).toBeNull();
      expect(call.headers.get("user-agent")).toBeNull();
    }
  });
});
