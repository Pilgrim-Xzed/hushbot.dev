import { existsSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const DEFAULT_LISTEN_HOST = "127.0.0.1";

/** The interface the API binds: API_HOST, or loopback so a local stack stays private. */
export function resolveListenHost(env: NodeJS.ProcessEnv): string {
  const host = env.API_HOST?.trim();
  return host ? host : DEFAULT_LISTEN_HOST;
}

export type TrustedProxy = "none" | "gclb" | "cloudflare";

/**
 * Which reverse proxy, if any, is trusted for the client address:
 * HUSH_TRUSTED_PROXY=gclb for a Google Cloud external Application Load
 * Balancer, cloudflare for Cloudflare's proxy in front of that balancer. Set
 * either only where that proxy is the sole way to reach the API (for
 * cloudflare: the balancer admits Cloudflare's addresses alone); anyone who
 * could go around it could otherwise pick their own key.
 */
export function resolveTrustedProxy(env: NodeJS.ProcessEnv): TrustedProxy {
  const mode = env.HUSH_TRUSTED_PROXY?.trim() ?? "";
  if (mode === "" || mode === "none") return "none";
  if (mode === "gclb" || mode === "cloudflare") return mode;
  throw new Error(
    `Unknown HUSH_TRUSTED_PROXY value "${mode}" (expected "gclb", "cloudflare" or "none")`,
  );
}

/**
 * Idle keep-alive (ms) for the API's own HTTP server. A Google Cloud load
 * balancer reuses idle backend connections for 600 s and needs the backend to
 * hold them longer, or it sends into a closing socket and answers 502; Node's
 * default is 5 s. Null keeps Node's default.
 */
export function keepAliveBehind(proxy: TrustedProxy): number | null {
  return proxy === "none" ? null : 620_000;
}

/**
 * The address a rate limit keys on. Behind a Google Cloud load balancer the
 * socket peer is the balancer itself, which would give every client one
 * shared key; the balancer appends `<client>, <balancer>` to X-Forwarded-For,
 * so the client is the second-to-last entry. Behind Cloudflare that entry is
 * Cloudflare's edge, and the visitor is CF-Connecting-IP, which Cloudflare
 * sets itself. Without a usable header the next hop in stands in. The address
 * is only ever hashed, never stored or logged.
 */
export function clientAddressBehind(
  proxy: TrustedProxy,
  socketAddress: string | undefined,
  forwardedFor: string | undefined,
  connectingIp?: string,
): string | undefined {
  const visitor = connectingIp?.trim();
  if (proxy === "cloudflare" && visitor) return visitor;
  if (proxy === "none" || !forwardedFor) return socketAddress;
  const hops = forwardedFor
    .split(",")
    .map((hop) => hop.trim())
    .filter((hop) => hop.length > 0);
  return hops.length >= 2 ? hops[hops.length - 2] : socketAddress;
}

/**
 * The built web app to serve on the API's own origin, from HUSH_WEB_DIST
 * (relative to the repository root). Null, as in development, leaves that to
 * Vite. The directory must hold an index.html.
 */
export function resolveWebDist(env: NodeJS.ProcessEnv): string | null {
  const value = env.HUSH_WEB_DIST?.trim();
  if (!value) return null;
  const dir = path.resolve(repoRoot, value);
  if (
    !existsSync(dir) ||
    !statSync(dir).isDirectory() ||
    !existsSync(path.join(dir, "index.html"))
  ) {
    throw new Error("HUSH_WEB_DIST must name a directory holding the built web app (index.html)");
  }
  return dir;
}

/**
 * Where the desktop update feed reads `latest-mac.yml` and the release zips,
 * from HUSH_DESKTOP_UPDATES_UPSTREAM: an https directory URL (the public
 * release store). Null leaves the feed answering 404, as in development. The
 * API fetches from it server-side; desktop clients only ever talk to this API.
 */
export function resolveDesktopUpdatesUpstream(env: NodeJS.ProcessEnv): string | null {
  const value = env.HUSH_DESKTOP_UPDATES_UPSTREAM?.trim();
  if (!value) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("HUSH_DESKTOP_UPDATES_UPSTREAM must be an https URL");
  }
  if (url.protocol !== "https:" || url.search || url.hash) {
    throw new Error(
      "HUSH_DESKTOP_UPDATES_UPSTREAM must be an https URL without a query or fragment",
    );
  }
  return url.href.endsWith("/") ? url.href : `${url.href}/`;
}
