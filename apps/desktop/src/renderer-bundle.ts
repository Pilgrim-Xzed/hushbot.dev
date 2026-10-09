import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { bundleHeaders, classifyRendererRequest } from "./renderer-policy.js";

/**
 * The protocol handler for the app origin: bundled files from disk, everything
 * else to the network. Only `fetch`-level types, so it runs the same way under
 * Electron's `protocol.handle` and in a plain Node test.
 *
 * Pass-through is `session.fetch(request, { bypassCustomProtocolHandlers:
 * true })`, which keeps the request as the renderer made it: method, headers,
 * a streamed body for `POST /rpc`, and a streamed response for SSE and the
 * MJPEG frames. The handler sees the request before Chromium's network
 * service adds `Origin`, `Sec-Fetch-*` and `Referer`; forwarded as is, a POST
 * reaches the API with no Origin and `Sec-Fetch-Site: none`, which its guard
 * accepts but is less than a browser sends. Restoring `Origin` for the app
 * origin's own non-GET requests (the only origin that can run in this
 * session) makes `net.fetch` take the app origin as initiator, so the API
 * gets `Origin: <app>`, `Sec-Fetch-Site: same-origin` and the session's
 * cookies, exactly as from a browser (verified in Electron 44: `net.fetch`
 * sends cookies for the default `same-origin` credentials, with or without
 * an Origin header). The `__Host-` session cookie therefore reaches the API
 * on every call.
 */
export type PassThrough = (request: Request) => Promise<Response>;

export type RendererHandlerOptions = {
  /** The app origin (`new URL(webUrl).origin`); every other origin passes through. */
  origin: string;
  /** The bundle directory: the copied `apps/web/dist`. */
  root: string;
  passThrough: PassThrough;
};

function notFound(): Response {
  return new Response(null, { status: 404, headers: { "cache-control": "no-cache" } });
}

/** Streams one validated bundle file; 404 when it is not a regular file. */
async function serveBundled(root: string, file: string, headOnly: boolean): Promise<Response> {
  const path = join(root, ...file.split("/"));
  let size: number;
  try {
    const info = await stat(path);
    if (!info.isFile()) return notFound();
    size = info.size;
  } catch {
    return notFound();
  }
  const headers = bundleHeaders(file, size);
  if (headOnly) return new Response(null, { status: 200, headers });
  const body = Readable.toWeb(createReadStream(path)) as ReadableStream;
  return new Response(body, { status: 200, headers });
}

export function createRendererHandler(
  options: RendererHandlerOptions,
): (request: Request) => Promise<Response> {
  const { origin, root, passThrough } = options;
  return async (request) => {
    let url: URL;
    try {
      url = new URL(request.url);
    } catch {
      return passThrough(request);
    }
    if (url.origin !== origin) return passThrough(request);
    const decision = classifyRendererRequest(
      request.method,
      url.pathname,
      request.headers.get("accept"),
    );
    if (decision.kind === "pass") return passThrough(withOrigin(request, origin));
    if (decision.kind === "missing") return notFound();
    return serveBundled(root, decision.file, request.method === "HEAD");
  };
}

/** The app origin's own non-GET request with the Origin header a browser would have sent. */
function withOrigin(request: Request, origin: string): Request {
  if (request.method === "GET" || request.method === "HEAD" || request.headers.has("origin")) {
    return request;
  }
  try {
    request.headers.set("origin", origin);
  } catch {
    // Immutable headers: forwarded as they are.
  }
  return request;
}
