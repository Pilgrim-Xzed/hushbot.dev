import { parseSitemap } from "../html.js";
import type { SafeFetch, SafeFetchResult } from "../safe-fetch.js";
import { parseAllowedUrl } from "../url-policy.js";

/**
 * What every crawl of the owner's own site shares: the snapshot job and the
 * research run read pages the same way (the URL policy, one size and time
 * cap per page, a few at a time) and name them the same way. Pure helpers
 * over a SafeFetch; nothing here touches a repository.
 */
export const SITE_SNAPSHOT_PAGE_BYTES = 512 * 1024;
export const SITE_SNAPSHOT_TIMEOUT_MS = 10_000;
/** Child sitemaps read from a sitemap index. */
export const SITE_SNAPSHOT_SITEMAPS_MAX = 3;
/** Pages fetched at once. */
export const CRAWL_CONCURRENCY = 4;
const TITLE_MAX = 80;
/** Links that are not pages: not worth a fetch. */
const SKIP_EXTENSIONS = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "svg",
  "ico",
  "css",
  "js",
  "mjs",
  "json",
  "xml",
  "pdf",
  "zip",
  "gz",
  "mp4",
  "mp3",
  "webm",
  "woff",
  "woff2",
  "ttf",
]);

export const fetchOk = (result: SafeFetchResult): boolean =>
  result.status >= 200 && result.status < 300;

/** One page over the URL policy; null when it is refused or the fetch fails, never a throw. */
export async function tryFetch(
  fetch: SafeFetch,
  url: string,
  maxBytes: number,
): Promise<SafeFetchResult | null> {
  if (!parseAllowedUrl(url)) return null;
  try {
    return await fetch.fetchText(url, { maxBytes, timeoutMs: SITE_SNAPSHOT_TIMEOUT_MS });
  } catch {
    return null;
  }
}

/**
 * A page title as a crawl records it: control characters stripped, the
 * separator the records use replaced, cut to 80 with an ellipsis (never
 * through a surrogate pair: the title is stored as JSON, and a lone
 * surrogate is not valid there); "no title" when the page has none.
 */
export function safeTitle(title: string | null): string {
  if (!title) return "no title";
  const clean = title
    .replace(/\p{Cc}/gu, "")
    .replaceAll("·", "-")
    .trim();
  if (!clean) return "no title";
  if (clean.length <= TITLE_MAX) return clean;
  // The exact cut the snapshot page's lines are diffed by, moved back one
  // only when it would fall between the halves of a surrogate pair.
  const end = /[\uD800-\uDBFF]/.test(clean.charAt(TITLE_MAX - 2)) ? TITLE_MAX - 2 : TITLE_MAX - 1;
  return `${clean.slice(0, end)}…`;
}

/** The candidate without its fragment when it is on the site; null otherwise. */
export function sameOrigin(origin: string, candidate: string): URL | null {
  try {
    const url = new URL(candidate);
    if (url.origin !== origin) return null;
    url.hash = "";
    return url;
  } catch {
    return null;
  }
}

/** A same-origin candidate that looks like a page, as a string; null otherwise. */
export function pageUrl(origin: string, candidate: string): string | null {
  const url = sameOrigin(origin, candidate);
  if (!url) return null;
  const extension = url.pathname.split(".").pop()?.toLowerCase() ?? "";
  return url.pathname.includes(".") && SKIP_EXTENSIONS.has(extension) ? null : url.href;
}

/** Page URLs listed by sitemap.xml, following a sitemap index a little way; empty when there is none. */
export async function sitemapPages(fetch: SafeFetch, origin: string): Promise<string[]> {
  const sitemap = await tryFetch(fetch, `${origin}/sitemap.xml`, SITE_SNAPSHOT_PAGE_BYTES);
  if (!sitemap || !fetchOk(sitemap)) return [];
  const parsed = parseSitemap(sitemap.text);
  if (parsed.kind === "urlset") return parsed.locs;
  if (parsed.kind !== "sitemapindex") return [];
  const locs: string[] = [];
  const children = parsed.locs
    .filter((loc) => sameOrigin(origin, loc) !== null)
    .slice(0, SITE_SNAPSHOT_SITEMAPS_MAX);
  for (const child of children) {
    const result = await tryFetch(fetch, child, SITE_SNAPSHOT_PAGE_BYTES);
    if (result && fetchOk(result)) locs.push(...parseSitemap(result.text).locs);
  }
  return locs;
}

/** Runs `work` over `inputs` a few at a time, keeping the input order. */
export async function mapBounded<T, R>(
  inputs: readonly T[],
  work: (input: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(inputs.length);
  let next = 0;
  const lane = async () => {
    while (next < inputs.length) {
      const index = next;
      next += 1;
      results[index] = await work(inputs[index] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(CRAWL_CONCURRENCY, inputs.length) }, lane));
  return results;
}
