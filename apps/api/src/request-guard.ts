import type { MiddlewareHandler } from "hono";

const DEFAULT_WEB_PORT = 5175;

/**
 * Origins allowed to call the API from a browser: HUSH_WEB_ORIGINS
 * (comma-separated) when set, else the local web app on WEB_PORT.
 */
export function resolveWebOrigins(env: NodeJS.ProcessEnv): string[] {
  const listed = (env.HUSH_WEB_ORIGINS ?? "")
    .split(",")
    .map((origin) => origin.trim().replace(/\/+$/, ""))
    .filter((origin) => origin.length > 0);
  if (listed.length > 0) return listed;
  const port = Number.parseInt(env.WEB_PORT ?? "", 10) || DEFAULT_WEB_PORT;
  return [`http://127.0.0.1:${port}`, `http://localhost:${port}`];
}

/** The media type without parameters, lowercased: "application/json; charset=utf-8" → "application/json". */
function mediaType(contentType: string): string {
  return (contentType.split(";", 1)[0] ?? "").trim().toLowerCase();
}

/**
 * Cross-site request guard for cookie-authenticated routes. A browser
 * attaches the session cookie to any request it sends here, so the request
 * must prove it came from the web app:
 * 1. an `Origin`, when present, must be an allowed web origin (403);
 * 2. `Sec-Fetch-Site: cross-site` is refused outright (403);
 * 3. a POST that declares a body type must declare JSON (415), which a plain
 *    HTML form cannot send without a CORS preflight.
 * oRPC's RPCLink sends every call — no input, input, and streamed outputs —
 * as a POST with `Content-Type: application/json`.
 */
export function requestGuard(allowedOrigins: readonly string[]): MiddlewareHandler {
  const allowed = new Set(allowedOrigins);
  return async (c, next) => {
    const origin = c.req.header("origin");
    if (origin !== undefined && !allowed.has(origin)) return c.json({ error: "forbidden" }, 403);
    if (c.req.header("sec-fetch-site")?.toLowerCase() === "cross-site") {
      return c.json({ error: "forbidden" }, 403);
    }
    const contentType = c.req.header("content-type");
    if (c.req.method === "POST" && contentType !== undefined) {
      if (mediaType(contentType) !== "application/json") {
        return c.json({ error: "unsupported media type" }, 415);
      }
    }
    await next();
  };
}
