import { Hono } from "hono";

/**
 * Where the desktop app's generic electron-updater provider looks. Mount with
 * `app.route(DESKTOP_UPDATES_PREFIX, createDesktopUpdatesApp(...))` before the
 * web app fallback, and list the prefix with the API paths so the web app never
 * answers for it. Nothing under it reads the session or runs the request guard:
 * the updater is not a browser and carries no cookie.
 */
export const DESKTOP_UPDATES_PREFIX = "/desktop/updates";

/** The channel file the macOS updater fetches (it may append `?noCache=…`). */
export const DESKTOP_UPDATES_CHANNEL_FILE = "latest-mac.yml";

/**
 * The only assets served: the universal zip named in the channel file and its
 * blockmap, plus the running version's blockmap for differential downloads.
 */
export const DESKTOP_UPDATE_ASSET = /^Hush-\d+\.\d+\.\d+-universal\.zip(\.blockmap)?$/;

export interface DesktopUpdatesOptions {
  /** Base URL the files are read from (a directory, with or without a trailing slash); null disables the feed. */
  upstream: string | null;
  fetchImpl?: typeof fetch;
}

/**
 * Request headers forwarded upstream, and nothing else: cookies, authorization
 * and the updater's own identifying headers stop here.
 */
const FORWARDED_REQUEST_HEADERS = ["range", "if-range", "if-none-match", "if-modified-since"];

/**
 * Response headers the updater relies on; everything else (set-cookie above all)
 * is dropped. The content type is not among them: it is pinned per route below.
 */
const FORWARDED_RESPONSE_HEADERS = [
  "content-length",
  "accept-ranges",
  "content-range",
  "etag",
  "last-modified",
];

const IMMUTABLE = "public, max-age=31536000, immutable";

/** Statuses relayed with the upstream body and headers (ok, partial, not modified). */
const RELAYED_STATUSES = new Set([200, 206, 304]);

/**
 * Statuses relayed as status only. The updater reads nothing but the code from
 * these (a missing old blockmap means "download the full zip"), and the upstream
 * body is often an HTML page that must never render under the app origin.
 */
const STATUS_ONLY = new Map<number, string>([
  [404, "not found"],
  [416, "range"],
]);

/**
 * A 206 answering several ranges comes back as multipart and the updater needs
 * the boundary from the type; anything else gets the route's pinned type.
 */
const MULTIPART_BYTERANGES = /^multipart\/byteranges\s*;\s*boundary=(?:"[^"]+"|[^\s";]+)$/i;

function reply(status: number, error: string): Response {
  return Response.json({ error }, { status, headers: { "x-content-type-options": "nosniff" } });
}

function upstreamUrl(base: string, name: string): URL {
  return new URL(name, base.endsWith("/") ? base : `${base}/`);
}

export interface Route {
  cacheControl: string;
  contentType: string;
  /** Assets download, they never display, whatever a client makes of the bytes. */
  attachment: boolean | string;
}

const CHANNEL_ROUTE: Route = {
  cacheControl: "no-cache",
  contentType: "text/yaml; charset=utf-8",
  attachment: false,
};

const ASSET_ROUTE: Route = {
  cacheControl: IMMUTABLE,
  contentType: "application/octet-stream",
  attachment: true,
};

/**
 * The first-party update feed: a read-only, cookie-free pass-through from the
 * release store to the desktop updater. Bodies stream; nothing is buffered
 * and nothing is logged.
 */
/** Streams one named file from the release store, as a route describes it. */
export type UpstreamRelay = (
  method: "GET" | "HEAD",
  name: string,
  incoming: Headers,
  signal: AbortSignal,
  route: Route,
) => Promise<Response>;

/**
 * The pass-through every desktop file shares: forwards only the headers a
 * download needs, asks for identity bytes, relays the statuses the updater
 * interprets itself, and answers everything else with its own small JSON.
 */
export function createUpstreamRelay(options: DesktopUpdatesOptions): UpstreamRelay {
  const fetchImpl = options.fetchImpl ?? fetch;
  const upstream = options.upstream;
  return async (method, name, incoming, signal, route) => {
    if (upstream === null) return reply(404, "not found");
    const headers = new Headers();
    for (const key of FORWARDED_REQUEST_HEADERS) {
      const value = incoming.get(key);
      if (value !== null) headers.set(key, value);
    }
    // Bytes must pass through unchanged: fetch would otherwise ask for gzip and
    // decompress the body while the relayed content-length still counted the wire.
    headers.set("accept-encoding", "identity");
    let response: Response;
    try {
      response = await fetchImpl(upstreamUrl(upstream, name), {
        method,
        headers,
        redirect: "follow",
        signal,
      });
    } catch {
      return reply(502, "upstream");
    }
    if (!RELAYED_STATUSES.has(response.status)) {
      await response.body?.cancel().catch(() => undefined);
      const statusOnly = STATUS_ONLY.get(response.status);
      return statusOnly === undefined ? reply(502, "upstream") : reply(response.status, statusOnly);
    }
    const out = new Headers({
      "cache-control": route.cacheControl,
      "x-content-type-options": "nosniff",
    });
    if (route.attachment) {
      out.set(
        "content-disposition",
        typeof route.attachment === "string"
          ? `attachment; filename="${route.attachment}"`
          : "attachment",
      );
    }
    for (const key of FORWARDED_RESPONSE_HEADERS) {
      const value = response.headers.get(key);
      if (value !== null) out.set(key, value);
    }
    // An upstream that compressed anyway was decoded by fetch; its length is not ours.
    const encoding = response.headers.get("content-encoding");
    if (encoding !== null && encoding !== "identity") out.delete("content-length");
    const upstreamType = response.headers.get("content-type") ?? "";
    out.set(
      "content-type",
      response.status === 206 && MULTIPART_BYTERANGES.test(upstreamType)
        ? upstreamType
        : route.contentType,
    );
    const bodyless = method === "HEAD" || response.status === 304;
    if (bodyless) await response.body?.cancel().catch(() => undefined);
    return new Response(bodyless ? null : response.body, { status: response.status, headers: out });
  };
}

export function createDesktopUpdatesApp(options: DesktopUpdatesOptions): Hono {
  const app = new Hono();
  const serve = createUpstreamRelay(options);

  app.on(["GET", "HEAD"], `/${DESKTOP_UPDATES_CHANNEL_FILE}`, (c) =>
    serve(
      c.req.method as "GET" | "HEAD",
      DESKTOP_UPDATES_CHANNEL_FILE,
      c.req.raw.headers,
      c.req.raw.signal,
      CHANNEL_ROUTE,
    ),
  );
  app.on(["GET", "HEAD"], "/:asset", async (c) => {
    const asset = c.req.param("asset");
    if (!DESKTOP_UPDATE_ASSET.test(asset)) return reply(404, "not found");
    return serve(
      c.req.method as "GET" | "HEAD",
      asset,
      c.req.raw.headers,
      c.req.raw.signal,
      ASSET_ROUTE,
    );
  });
  // Nothing else under the prefix exists, whatever the host app serves elsewhere.
  app.all("*", () => reply(404, "not found"));
  return app;
}
