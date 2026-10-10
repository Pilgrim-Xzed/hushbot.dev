import { Hono } from "hono";
import type { DesktopUpdatesOptions } from "./desktop-updates.js";
import { DESKTOP_UPDATES_CHANNEL_FILE } from "./desktop-updates.js";

/**
 * The landing page's download link. Mount with
 * `app.route(DESKTOP_DOWNLOAD_PREFIX, createDesktopDownloadApp(...))` and list
 * the prefix with the API paths. Like the update feed it reads nothing from
 * the session and logs nothing; unlike it, its addresses never change: `/mac`
 * always names the newest published build, so a link printed anywhere stays
 * right after every release. The bytes never pass through here: the answer
 * is a redirect to the versioned file in the release store, which serves a
 * 230 MB disk image from its own edge far faster than a relay through the
 * cluster could.
 */
export const DESKTOP_DOWNLOAD_PREFIX = "/desktop/download";

/** How long one answer from the channel file stands in for the next read. */
export const LATEST_TTL_MS = 60_000;

/** The DMG every release publishes next to its update zip (electron-builder's artifactName). */
export function macInstallerName(version: string): string {
  return `Hush-${version}-universal.dmg`;
}

const VERSION = /^version:\s*['"]?(\d+\.\d+\.\d+)['"]?\s*$/m;
const RELEASE_DATE = /^releaseDate:\s*['"]?([^'"\n]+?)['"]?\s*$/m;

export interface LatestRelease {
  version: string;
  releaseDate: string | null;
}

/** The version the channel file names, or null when it is not a channel file. */
export function parseLatestRelease(yaml: string): LatestRelease | null {
  const version = VERSION.exec(yaml)?.[1];
  if (!version) return null;
  return { version, releaseDate: RELEASE_DATE.exec(yaml)?.[1] ?? null };
}

export interface DesktopDownloadOptions extends DesktopUpdatesOptions {
  now?: () => number;
}

function reply(status: number, error: string): Response {
  return Response.json({ error }, { status, headers: { "x-content-type-options": "nosniff" } });
}

/** One sentence on a plain page, for a browser that followed the download link. */
function unavailable(status: number, text: string): Response {
  const html = `<!doctype html><meta charset="utf-8"><title>Hush</title><p>${text}</p>`;
  return new Response(html, {
    status,
    headers: {
      "cache-control": "no-store",
      "content-security-policy": "default-src 'none'",
      "content-type": "text/html; charset=utf-8",
      "retry-after": "600",
      "x-content-type-options": "nosniff",
    },
  });
}

/**
 * `/mac` sends the browser to the newest release's DMG under its versioned
 * file name in the store; `/latest.json` tells a page which version that is.
 * Both read the same channel file the updater does, so the link and the app
 * can never disagree about what "latest" is, and a release becomes
 * downloadable the moment its channel file is published (the last file a
 * release uploads).
 */
export function createDesktopDownloadApp(options: DesktopDownloadOptions): Hono {
  const app = new Hono();
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? Date.now;
  const base = () =>
    options.upstream === null || options.upstream.endsWith("/")
      ? options.upstream
      : `${options.upstream}/`;
  let cached: { release: LatestRelease; at: number } | null = null;

  /** The newest release, "none" while nothing is published yet, null when the store cannot say. */
  const latest = async (signal: AbortSignal): Promise<LatestRelease | "none" | null> => {
    if (options.upstream === null) return "none";
    if (cached && now() - cached.at < LATEST_TTL_MS) return cached.release;
    let text: string;
    try {
      const response = await fetchImpl(new URL(DESKTOP_UPDATES_CHANNEL_FILE, base() ?? ""), {
        headers: { "accept-encoding": "identity" },
        redirect: "follow",
        signal,
      });
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        return response.status === 404 ? "none" : null;
      }
      text = await response.text();
    } catch {
      return null;
    }
    const release = parseLatestRelease(text);
    if (!release) return null;
    cached = { release, at: now() };
    return release;
  };

  app.on(["GET", "HEAD"], "/mac", async (c) => {
    const release = await latest(c.req.raw.signal);
    // A person follows this link, so the answer is a page, not an error object.
    if (release === "none") return unavailable(503, "No release yet.");
    if (release === null) return unavailable(503, "Couldn’t reach the download. Try again later.");
    // The address is an alias for whatever is newest: never cached, so the
    // next release shows up within LATEST_TTL_MS; the file itself is
    // immutable and the store says so.
    return new Response(null, {
      status: 302,
      headers: {
        "cache-control": "no-cache",
        location: new URL(macInstallerName(release.version), base() ?? "").href,
        "x-content-type-options": "nosniff",
      },
    });
  });
  app.get("/latest.json", async (c) => {
    const release = await latest(c.req.raw.signal);
    if (release === "none") return reply(404, "no release");
    if (release === null) return reply(502, "upstream");
    return Response.json(
      {
        version: release.version,
        releaseDate: release.releaseDate,
        mac: `${DESKTOP_DOWNLOAD_PREFIX}/mac`,
      },
      {
        headers: {
          // Public release metadata: any page may read which version is out.
          "access-control-allow-origin": "*",
          "cache-control": "public, max-age=300",
          "x-content-type-options": "nosniff",
        },
      },
    );
  });
  app.all("*", () => reply(404, "not found"));
  return app;
}
