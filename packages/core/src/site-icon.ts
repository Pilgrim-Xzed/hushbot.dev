import { normalizeProductUrl } from "@hush/contracts";
import type { Message } from "./domain.js";
import { tokenizeHtml } from "./html.js";
import { SITE_SNAPSHOT_PAGE_BYTES, SITE_SNAPSHOT_TIMEOUT_MS } from "./jobs/site-crawl.js";
import type { MessageRepo } from "./repos.js";
import type { SafeFetch } from "./safe-fetch.js";
import { parseAllowedUrl, urlHost } from "./url-policy.js";

/**
 * A site's icon for the previews the owner reviews (a search result, a
 * post's avatar), read by the server so the browser never calls the site.
 * Only a host the bot already named in its chat is read, through the same
 * SafeFetch as the crawl; the icon must be a small raster image whose bytes
 * are what its type says. Nothing here logs, and nothing throws: a site
 * without a usable icon is null and the preview shows a monogram.
 */
export const SITE_ICON_MAX_BYTES = 64 * 1024;
/** One icon read's whole budget: the home page, then at most three images. */
export const SITE_ICON_BUDGET_MS = 20_000;
/** `<link>` icons tried, best first, before `/favicon.ico`. */
export const SITE_ICON_LINKS_TRIED = 2;
/** The newest messages a bot's named hosts are read from. */
export const SITE_ICON_MESSAGES_MAX = 200;
/** How long a bot's named hosts are trusted before its messages are read again. */
export const SITE_ICON_HOSTS_TTL_MS = 5 * 60_000;
/** A host missing from a list older than this re-reads it: a card may have just named it. */
export const SITE_ICON_HOSTS_RECHECK_MS = 15_000;
export const SITE_ICON_TTL_MS = 24 * 60 * 60_000;
export const SITE_ICON_MISS_TTL_MS = 60 * 60_000;
/**
 * Icons (or their absence) kept, one per bot and host, least recently used
 * dropped first. Per bot, never shared: an answer from another owner's read
 * would tell, by how fast it came, that someone else's bot names that site.
 */
export const SITE_ICON_CACHE_MAX = 200;
/** `<link>` icons a page may offer before the rest are ignored. */
const CANDIDATES_MAX = 32;
/** An apple-touch-icon without `sizes` is 180 pixels by convention. */
const TOUCH_ICON_SIZE = 180;
/** The smallest icon that stays sharp in the preview's circle on a dense screen. */
const SHARP_SIZE = 32;

export const SITE_ICON_MEDIA_TYPES = [
  "image/png",
  "image/x-icon",
  "image/jpeg",
  "image/gif",
  "image/webp",
] as const;
export type SiteIconMediaType = (typeof SITE_ICON_MEDIA_TYPES)[number];

export interface SiteIcon {
  bytes: Uint8Array;
  /** The type the bytes were checked to be. */
  mediaType: SiteIconMediaType;
}

type IconFormat = "png" | "ico" | "jpeg" | "gif" | "webp";

const FORMAT_TYPE: Readonly<Record<IconFormat, SiteIconMediaType>> = {
  png: "image/png",
  ico: "image/x-icon",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
};

/** What each accepted Content-Type may hold. An .ico that is really a PNG is common. */
const DECLARED_FORMATS: Readonly<Record<string, readonly IconFormat[]>> = {
  "image/png": ["png"],
  "image/x-icon": ["ico", "png"],
  "image/vnd.microsoft.icon": ["ico", "png"],
  "image/jpeg": ["jpeg"],
  "image/gif": ["gif"],
  "image/webp": ["webp"],
};

const EXTENSION_FORMATS: Readonly<Record<string, IconFormat | "svg">> = {
  png: "png",
  ico: "ico",
  jpg: "jpeg",
  jpeg: "jpeg",
  gif: "gif",
  webp: "webp",
  svg: "svg",
};

const ascii = (bytes: Uint8Array, from: number, text: string): boolean => {
  for (let i = 0; i < text.length; i += 1) {
    if (bytes[from + i] !== text.charCodeAt(i)) return false;
  }
  return true;
};

/** The raster format the bytes open with, or null for anything else (SVG and HTML included). */
function sniffFormat(bytes: Uint8Array): IconFormat | null {
  // PNG: the signature, then the IHDR chunk every PNG starts with.
  if (
    bytes.length >= 24 &&
    [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((byte, i) => bytes[i] === byte) &&
    ascii(bytes, 12, "IHDR")
  ) {
    return "png";
  }
  // ICO: reserved 0, type 1 (2 is a cursor), at least one 16-byte directory entry.
  if (
    bytes.length >= 22 &&
    bytes[0] === 0 &&
    bytes[1] === 0 &&
    bytes[2] === 1 &&
    bytes[3] === 0 &&
    ((bytes[4] ?? 0) | ((bytes[5] ?? 0) << 8)) > 0
  ) {
    return "ico";
  }
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "jpeg";
  }
  if (bytes.length >= 6 && (ascii(bytes, 0, "GIF87a") || ascii(bytes, 0, "GIF89a"))) return "gif";
  if (bytes.length >= 12 && ascii(bytes, 0, "RIFF") && ascii(bytes, 8, "WEBP")) return "webp";
  return null;
}

/**
 * The icon when its declared type is an accepted raster type and its bytes
 * are that type; null otherwise. The checked format names the type served.
 */
export function checkSiteIcon(bytes: Uint8Array, contentType: string): SiteIcon | null {
  if (bytes.length === 0 || bytes.length > SITE_ICON_MAX_BYTES) return null;
  const allowed = DECLARED_FORMATS[contentType];
  const format = sniffFormat(bytes);
  if (!allowed || !format || !allowed.includes(format)) return null;
  return { bytes, mediaType: FORMAT_TYPE[format] };
}

/**
 * A host as the route and the allow-list compare it: lowercased, a dotted
 * public name with no port, path or credentials that the URL policy allows;
 * null otherwise. IP literals and local names are never a site here.
 */
export function siteIconHost(value: string): string | null {
  const host = value.toLowerCase();
  if (!host || host.length > 253) return null;
  const url = normalizeProductUrl(host);
  if (url !== `https://${host}/` || !parseAllowedUrl(url)) return null;
  return host;
}

function hostOf(url: string): string | null {
  const normalized = normalizeProductUrl(url);
  if (!normalized) return null;
  try {
    return siteIconHost(new URL(normalized).hostname);
  } catch {
    return null;
  }
}

/**
 * Every host the bot already names in its newest messages: the site the
 * owner handed it and the pages on its fixes cards. Links inside post copy
 * are not read: a page could steer the bot into linking a stranger's site,
 * and opening the preview must never make the server call that site. Such
 * link cards show the monogram.
 */
export function siteIconHosts(messages: readonly Message[]): Set<string> {
  const hosts = new Set<string>();
  const add = (url: string) => {
    const host = hostOf(url);
    if (host) hosts.add(host);
  };
  for (const message of messages.slice(-SITE_ICON_MESSAGES_MAX)) {
    for (const block of message.blocks) {
      if (block.kind === "site") add(block.url);
      if (block.kind !== "marketing") continue;
      const { card } = block;
      if (card.type === "fixes") {
        for (const fix of card.fixes) add(fix.url);
      }
    }
  }
  return hosts;
}

/** `www.` and the bare name are one site. */
function siteRoot(host: string): string {
  return host.startsWith("www.") ? host.slice(4) : host;
}

/** Whether the named hosts include `host`, `www.` or not. */
export function siteIconAllowed(hosts: ReadonlySet<string>, host: string): boolean {
  if (hosts.has(host)) return true;
  const root = siteRoot(host);
  // One `www.` comes or goes, never two: `www.www.site` is not the site `www.site` names.
  if (root.startsWith("www.")) return false;
  return hosts.has(root) || hosts.has(`www.${root}`);
}

/**
 * The URL when it is on the site: the host itself or one of its subdomains
 * (`www.` dropped first). A parent domain is not the site: `github.io` is not
 * `you.github.io`'s.
 */
function onSite(site: string, url: string): URL | null {
  const parsed = parseAllowedUrl(url);
  if (!parsed) return null;
  const host = urlHost(parsed);
  const root = siteRoot(site);
  return host === root || host.endsWith(`.${root}`) ? parsed : null;
}

interface Candidate {
  url: string;
  /** Lower is better: a sharp PNG, an unsized raster, an ICO, then the rest. */
  tier: number;
  size: number;
  order: number;
}

/** The largest side `sizes` names ("16x16 32x32" is 32); 0 when it names none ("any"). */
function largestSize(sizes: string | undefined): number {
  let largest = 0;
  for (const token of (sizes ?? "").toLowerCase().split(/\s+/)) {
    const match = /^(\d{1,4})x(\d{1,4})$/.exec(token);
    if (match) largest = Math.max(largest, Number(match[1]), Number(match[2]));
  }
  return largest;
}

/** What a `<link>`'s type or extension says it is; "svg" and unknown types are never read. */
function linkFormat(type: string | undefined, url: URL): IconFormat | "svg" | "unknown" | null {
  const declared = (type ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  if (declared) {
    if (declared === "image/svg+xml") return "svg";
    const formats = DECLARED_FORMATS[declared];
    return formats?.[0] ?? null;
  }
  const extension = url.pathname.split(".").pop()?.toLowerCase() ?? "";
  return url.pathname.includes(".") ? (EXTENSION_FORMATS[extension] ?? "unknown") : "unknown";
}

function tierOf(format: IconFormat | "unknown", size: number): number {
  if (format === "png" && size >= SHARP_SIZE) return 0;
  if ((format === "png" || format === "unknown") && size === 0) return 1;
  if (format === "ico") return 2;
  return 3;
}

/**
 * The page's icon links on the site, best first: a PNG of at least 32 pixels
 * (the smallest such), an unsized PNG, an ICO, then the rest. SVG never.
 */
export function siteIconLinks(html: string, pageUrl: string, site: string): string[] {
  let base: URL;
  try {
    base = new URL(pageUrl);
  } catch {
    return [];
  }
  let baseSeen = false;
  const candidates: Candidate[] = [];
  for (const token of tokenizeHtml(html)) {
    if (token.type !== "open") continue;
    if (token.name === "body" || candidates.length >= CANDIDATES_MAX) break;
    const { attrs } = token;
    if (token.name === "base" && !baseSeen && attrs.href !== undefined) {
      // Only the first <base href> counts, as in browsers.
      baseSeen = true;
      try {
        base = new URL(attrs.href.trim(), base);
      } catch {
        // A broken base leaves the page's own URL.
      }
      continue;
    }
    if (token.name !== "link" || !attrs.href) continue;
    const rel = (attrs.rel ?? "").toLowerCase().split(/\s+/);
    const touch = rel.includes("apple-touch-icon") || rel.includes("apple-touch-icon-precomposed");
    if (!touch && !rel.includes("icon")) continue;
    let resolved: URL;
    try {
      resolved = new URL(attrs.href.trim(), base);
    } catch {
      continue;
    }
    resolved.hash = "";
    const url = onSite(site, resolved.href);
    if (!url) continue;
    const format = linkFormat(attrs.type, url);
    if (format === null || format === "svg") continue;
    const size = largestSize(attrs.sizes) || (touch ? TOUCH_ICON_SIZE : 0);
    // A touch icon is a PNG whatever its name says.
    const effective = touch && format === "unknown" ? "png" : format;
    candidates.push({
      url: url.href,
      tier: tierOf(effective, size),
      size,
      order: candidates.length,
    });
  }
  candidates.sort(
    (a, b) =>
      a.tier - b.tier || (a.tier === 0 ? a.size - b.size : b.size - a.size) || a.order - b.order,
  );
  return [...new Set(candidates.map((candidate) => candidate.url))];
}

/**
 * The site's icon over the SSRF-guarded fetch: the home page (at most
 * 512 KiB, the crawl's timeout), its best icon links on the same site, then
 * `/favicon.ico`; each image at most 64 KiB, an accepted raster type whose
 * bytes match it. Null for anything else, a fetch without bytes included.
 */
export async function fetchSiteIcon(fetch: SafeFetch, host: string): Promise<SiteIcon | null> {
  const site = siteIconHost(host);
  const fetchBytes = fetch.fetchBytes?.bind(fetch);
  if (!site || !fetchBytes) return null;
  const deadline = Date.now() + SITE_ICON_BUDGET_MS;
  const timeoutMs = () => Math.min(SITE_SNAPSHOT_TIMEOUT_MS, deadline - Date.now());
  let links: string[] = [];
  let origin = `https://${site}`;
  try {
    const page = await fetch.fetchText(`https://${site}/`, {
      maxBytes: SITE_SNAPSHOT_PAGE_BYTES,
      timeoutMs: timeoutMs(),
    });
    // A page that redirected elsewhere on the site serves its icon there.
    const landed = onSite(site, page.finalUrl);
    if (landed) origin = landed.origin;
    links = siteIconLinks(page.text, page.finalUrl, site);
  } catch {
    // An unreachable or refused site has no icon to read either.
    return null;
  }
  const tries = [...new Set([...links.slice(0, SITE_ICON_LINKS_TRIED), `${origin}/favicon.ico`])];
  for (const url of tries) {
    const remaining = timeoutMs();
    if (remaining <= 0) return null;
    try {
      const image = await fetchBytes(url, {
        maxBytes: SITE_ICON_MAX_BYTES + 1,
        timeoutMs: remaining,
      });
      if (image.status < 200 || image.status >= 300) continue;
      const icon = checkSiteIcon(image.bytes, image.contentType);
      if (icon) return icon;
    } catch {
      // The next candidate, if any.
    }
  }
  return null;
}

export interface SiteIconsDeps {
  messages: Pick<MessageRepo, "listByBot">;
  /** Null (no SafeFetch configured) reads nothing: every icon is absent. */
  fetch: SafeFetch | null;
  now: () => Date;
  /** Defaults to `fetchSiteIcon`. */
  read?: (fetch: SafeFetch, host: string) => Promise<SiteIcon | null>;
}

export interface SiteIcons {
  /**
   * The icon of a host the bot names, or null when it names no such host or
   * the site has none. Ownership is the caller's check.
   */
  get(botId: string, host: string): Promise<SiteIcon | null>;
}

/** A Map kept in recency order: a read moves the key to the end, the oldest drop off past `max`. */
function remember<V>(map: Map<string, V>, key: string, value: V, max: number): void {
  map.delete(key);
  map.set(key, value);
  while (map.size > max) {
    const oldest = map.keys().next();
    if (oldest.done) break;
    map.delete(oldest.value);
  }
}

/**
 * The icon route's memory, in this process: each bot's named hosts for five
 * minutes (re-read sooner when asked for a host they lack), and each bot's
 * icon of a host for a day, or its absence for an hour, 200 at most.
 * Concurrent asks for one bot's host, or one bot's list, share a single read.
 */
export function createSiteIcons(deps: SiteIconsDeps): SiteIcons {
  const read = deps.read ?? fetchSiteIcon;
  const hostLists = new Map<string, { at: number; hosts: Set<string> }>();
  const hostReads = new Map<string, Promise<Set<string>>>();
  const icons = new Map<string, { at: number; icon: SiteIcon | null }>();
  const iconReads = new Map<string, Promise<SiteIcon | null>>();
  const clock = () => deps.now().getTime();

  const readHosts = (botId: string): Promise<Set<string>> => {
    const pending = hostReads.get(botId);
    if (pending) return pending;
    const started = clock();
    const work = deps.messages
      .listByBot(botId)
      .then((messages) => {
        const hosts = siteIconHosts(messages);
        remember(hostLists, botId, { at: started, hosts }, SITE_ICON_CACHE_MAX);
        return hosts;
      })
      // A failed read names nothing and is not kept.
      .catch(() => new Set<string>())
      .finally(() => hostReads.delete(botId));
    hostReads.set(botId, work);
    return work;
  };

  const namedHosts = async (botId: string, host: string): Promise<ReadonlySet<string>> => {
    const cached = hostLists.get(botId);
    const age = cached ? clock() - cached.at : Number.POSITIVE_INFINITY;
    if (cached && age < SITE_ICON_HOSTS_TTL_MS) {
      if (siteIconAllowed(cached.hosts, host) || age < SITE_ICON_HOSTS_RECHECK_MS) {
        return cached.hosts;
      }
    }
    return readHosts(botId);
  };

  const readIcon = (key: string, host: string, fetch: SafeFetch): Promise<SiteIcon | null> => {
    const pending = iconReads.get(key);
    if (pending) return pending;
    const work = read(fetch, host)
      .catch(() => null)
      .then((icon) => {
        remember(icons, key, { at: clock(), icon }, SITE_ICON_CACHE_MAX);
        return icon;
      })
      .finally(() => iconReads.delete(key));
    iconReads.set(key, work);
    return work;
  };

  return {
    async get(botId, value) {
      const host = siteIconHost(value);
      if (!host || !siteIconAllowed(await namedHosts(botId, host), host)) return null;
      // This bot's entry only. A host has no spaces, so the key splits one way.
      const key = `${botId} ${host}`;
      const cached = icons.get(key);
      if (cached) {
        const ttl = cached.icon ? SITE_ICON_TTL_MS : SITE_ICON_MISS_TTL_MS;
        if (clock() - cached.at < ttl) {
          remember(icons, key, cached, SITE_ICON_CACHE_MAX);
          return cached.icon;
        }
        icons.delete(key);
      }
      return deps.fetch ? readIcon(key, host, deps.fetch) : null;
    },
  };
}
