/**
 * Which requests on the app origin the shell answers from the bundled web app
 * and which it passes through to the hosted API. Pure and security-sensitive:
 * this is the only gate between a URL from the renderer and a file read, so
 * every bundle path is rebuilt from validated segments and never from the raw
 * URL. The API paths (`/rpc`, `/computers`, `/chat-images`, …) are not listed
 * here on purpose: anything that is not a bundle file passes through, so a new
 * API prefix never needs a shell release.
 */

export const INDEX_FILE = "index.html";
export const APPEARANCE_FILE = "hush-appearance.js";
export const ASSETS_DIR = "assets";

export type RendererDecision =
  /** `file` is a validated relative POSIX path inside the bundle. */
  { kind: "bundle"; file: string } | { kind: "pass" } | { kind: "missing" };

/**
 * The CSP for the served index.html. Scripts, styles, fonts and connections
 * are first-party (the API shares the origin); `data:` and `blob:` images are
 * screenshots and local previews; inline styles are Solid's style attributes;
 * `blob:` media is the composer's voice dialog.
 */
export const INDEX_CSP = [
  "default-src 'self'",
  "connect-src 'self'",
  "img-src 'self' data: blob:",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self'",
  "script-src 'self'",
  "media-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "frame-ancestors 'none'",
].join("; ");

/** Vite names bundles `<name>-<hash>.js|css`; those never change under one name. */
const HASHED_BUNDLE = /^assets\/[^/]+-[A-Za-z0-9_-]{8}\.(?:js|css)$/;

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  html: "text/html; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  json: "application/json; charset=utf-8",
  webmanifest: "application/manifest+json",
  txt: "text/plain; charset=utf-8",
  md: "text/markdown; charset=utf-8",
  svg: "image/svg+xml",
  png: "image/png",
  gif: "image/gif",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  avif: "image/avif",
  ico: "image/x-icon",
  woff2: "font/woff2",
  woff: "font/woff",
  ttf: "font/ttf",
  mp3: "audio/mpeg",
  mp4: "video/mp4",
  webm: "video/webm",
  wasm: "application/wasm",
};

/**
 * A relative bundle path from a URL path: percent-decoded, one validated
 * segment at a time. Null when any segment is empty, `.`, `..`, carries a
 * backslash or a NUL, or cannot be decoded, so nothing outside the bundle
 * directory can ever be named.
 */
export function bundlePath(pathname: string): string | null {
  const segments = pathname.split("/").slice(1);
  if (segments.length === 0) return null;
  const safe: string[] = [];
  for (const raw of segments) {
    let segment: string;
    try {
      segment = decodeURIComponent(raw);
    } catch {
      return null;
    }
    if (segment === "" || segment === "." || segment === "..") return null;
    if (segment.includes("/") || segment.includes("\\") || segment.includes("\0")) return null;
    safe.push(segment);
  }
  return safe.join("/");
}

/** True for a document load (the browser's own Accept header names HTML). */
function isNavigation(accept: string | null): boolean {
  return accept?.toLowerCase().includes("text/html") ?? false;
}

/**
 * GET and HEAD of the page, the appearance script and anything under
 * `/assets/` come from the bundle (a missing asset is a 404, never a page);
 * any other navigation gets the page, since the app routes by fragment;
 * everything else, every other method included, passes through to the API.
 */
export function classifyRendererRequest(
  method: string,
  pathname: string,
  accept: string | null,
): RendererDecision {
  if (method !== "GET" && method !== "HEAD") return { kind: "pass" };
  if (pathname === "/" || pathname === `/${INDEX_FILE}`)
    return { kind: "bundle", file: INDEX_FILE };
  if (pathname === `/${APPEARANCE_FILE}`) return { kind: "bundle", file: APPEARANCE_FILE };
  if (pathname === `/${ASSETS_DIR}` || pathname.startsWith(`/${ASSETS_DIR}/`)) {
    const file = bundlePath(pathname);
    return file === null || file === ASSETS_DIR ? { kind: "missing" } : { kind: "bundle", file };
  }
  return isNavigation(accept) ? { kind: "bundle", file: INDEX_FILE } : { kind: "pass" };
}

export function contentTypeFor(file: string): string {
  const dot = file.lastIndexOf(".");
  const extension = dot === -1 ? "" : file.slice(dot + 1).toLowerCase();
  return CONTENT_TYPES[extension] ?? "application/octet-stream";
}

/** Hashed bundles are immutable, other assets revalidate hourly, the page and its preload always. */
export function cacheControlFor(file: string): string {
  if (HASHED_BUNDLE.test(file)) return "public, max-age=31536000, immutable";
  return file.startsWith(`${ASSETS_DIR}/`) ? "public, max-age=3600" : "no-cache";
}

/** The response headers for a bundled file of `size` bytes. */
export function bundleHeaders(file: string, size: number): Record<string, string> {
  const headers: Record<string, string> = {
    "content-type": contentTypeFor(file),
    "content-length": String(size),
    "cache-control": cacheControlFor(file),
    "x-content-type-options": "nosniff",
  };
  if (file === INDEX_FILE) headers["content-security-policy"] = INDEX_CSP;
  return headers;
}

/**
 * Whether the shell serves the bundled renderer: always when packaged, and in
 * development when HUSH_DESKTOP_BUNDLED=1 (then against the development
 * origin, from dist/renderer, which `pnpm build:renderer` fills).
 */
export function rendererBundled(
  env: Readonly<Record<string, string | undefined>>,
  packaged: boolean,
): boolean {
  return packaged || env.HUSH_DESKTOP_BUNDLED === "1";
}
