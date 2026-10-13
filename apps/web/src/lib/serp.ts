/*
 * A page as a results page lists it: the pure rules behind the fixes
 * document's search preview. Nothing here reaches the owner's site; the
 * site's icon comes from the API's own origin (`/site-icon`).
 */

/** Where a results page starts cutting a title, and a description. */
export const SERP_TITLE_LIMIT = 60;
export const SERP_DESCRIPTION_LIMIT = 160;
/** How many FAQ questions a result shows under its snippet. */
export const SERP_FAQ_ROWS = 3;

export type SerpSide = "now" | "after";
export type SerpMode = "desktop" | "mobile";
/** One field of a result before and after the fixes; an empty string is a page without one. */
export type SerpVersions = { now: string; after: string };
/** What a schema fix adds to a result: FAQ questions, or only its type. */
export type SerpRichResult = { type: string; questions: string[] };
/** A length meter: within the limit, within 10% over it, or beyond. */
export type SerpMeterState = "ok" | "warn" | "over";
export type SerpBreadcrumb = { origin: string; segments: string[] };

const BRAND_SEPARATORS = [" | ", " - ", " – ", " — ", " · "] as const;
const BRAND_MAX_LENGTH = 30;
const BREADCRUMB_SEGMENTS = 3;
const RICH_TYPE_MAX_LENGTH = 60;

/** Characters as a reader counts them: code points, whitespace runs as one space. */
export function charCount(text: string): number {
  return Array.from(text.trim().replace(/\s+/g, " ")).length;
}

/** The meter's color: up to the limit, within 10% over it, or beyond. */
export function meterState(count: number, limit: number): SerpMeterState {
  if (count <= limit) return "ok";
  return count <= limit * 1.1 ? "warn" : "over";
}

/** An http(s) page URL, tolerating a bare host ("example.com/pricing"). */
function pageUrl(url: string): URL | null {
  const text = url.trim();
  if (!text) return null;
  // A bare host gets a scheme; anything that names its own ("mailto:") keeps it.
  const bare = !/^[a-z][a-z\d+.-]*:(?!\d)/i.test(text);
  for (const candidate of bare ? [text, `https://${text}`] : [text]) {
    let parsed: URL;
    try {
      parsed = new URL(candidate);
    } catch {
      continue;
    }
    if ((parsed.protocol === "https:" || parsed.protocol === "http:") && parsed.hostname) {
      return parsed;
    }
  }
  return null;
}

/** The page's host, lowercased ("www.example.com"); null when the URL names none. */
export function hostOf(url: string): string | null {
  return pageUrl(url)?.hostname ?? null;
}

/** The host's first label without "www.", capitalised: "plume.example" → "Plume". */
function hostLabel(host: string): string {
  const label = host.replace(/^www\./, "").split(".")[0] ?? host;
  return label.charAt(0).toUpperCase() + label.slice(1);
}

const comparable = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

/**
 * The brand a title carries: the part after its last " | ", " - ", " — " or
 * " · " while it is short. A part that spells the host wins wherever it sits
 * ("Plume | Exam practice" on plume.example).
 */
export function brandOf(title: string | undefined, host?: string | null): string | null {
  const text = title?.trim() ?? "";
  const parts = text.split(new RegExp(BRAND_SEPARATORS.map(escapeRegExp).join("|")));
  if (parts.length < 2) return null;
  const short = (part: string) => part.length > 0 && Array.from(part).length <= BRAND_MAX_LENGTH;
  const trimmed = parts.map((part) => part.trim());
  const label = host ? comparable(host.replace(/^www\./, "").split(".")[0] ?? "") : "";
  const named = label
    ? trimmed.findLast((part) => short(part) && comparable(part) === label)
    : null;
  if (named) return named;
  const last = trimmed.at(-1) ?? "";
  return short(last) ? last : null;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The site's name on a result: the title's brand, else the host's first label. */
export function siteNameFor(title: string | undefined, url: string): string {
  const host = hostOf(url);
  return brandOf(title, host) ?? (host ? hostLabel(host) : url.trim());
}

/** The letter a site shows until its icon loads, or when it has none. */
export function monogramOf(name: string): string {
  const letter = name.match(/[\p{L}\p{N}]/u)?.[0] ?? Array.from(name.trim())[0] ?? "";
  return letter.toUpperCase();
}

function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/** "https://host › seg › seg": the path decoded, three segments at most, "…" beyond. */
export function breadcrumbOf(url: string): SerpBreadcrumb {
  const parsed = pageUrl(url);
  if (!parsed) return { origin: url.trim(), segments: [] };
  const parts = parsed.pathname.split("/").filter(Boolean).map(decodeSegment);
  return {
    origin: `${parsed.protocol}//${parsed.host}`,
    segments:
      parts.length > BREADCRUMB_SEGMENTS ? [...parts.slice(0, BREADCRUMB_SEGMENTS), "…"] : parts,
  };
}

export function breadcrumbText(crumb: SerpBreadcrumb): string {
  return [crumb.origin, ...crumb.segments].join(" › ");
}

/** The app's own icon route: the one image source a preview ever loads. */
export const SITE_ICON_ROUTE = "/site-icon/";

/** The site's icon, served from the app's own origin; undefined when the URL names no host. */
export function siteIconSrc(botId: string, url: string): string | undefined {
  const host = hostOf(url);
  return host
    ? `${SITE_ICON_ROUTE}${encodeURIComponent(botId)}/${encodeURIComponent(host)}`
    : undefined;
}

/**
 * The src when it is the app's own icon route, else undefined: an address on
 * another origin never reaches an img, so the browser never asks a site.
 */
export function ownSiteIcon(src: string | undefined): string | undefined {
  return src?.startsWith(SITE_ICON_ROUTE) ? src : undefined;
}

type JsonObject = Record<string, unknown>;

const isObject = (value: unknown): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The nodes a JSON-LD document holds: itself, the entries of an array, and its `@graph`. */
function nodesOf(data: unknown): JsonObject[] {
  const top = Array.isArray(data) ? data.filter(isObject) : isObject(data) ? [data] : [];
  return top.flatMap((node) => [
    node,
    ...(Array.isArray(node["@graph"]) ? node["@graph"].filter(isObject) : []),
  ]);
}

/** "FAQPage" from "FAQPage", ["FAQPage"] or "https://schema.org/FAQPage". */
function typesOf(node: JsonObject): string[] {
  const raw = node["@type"];
  const values = Array.isArray(raw) ? raw : [raw];
  return values.flatMap((value) => {
    if (typeof value !== "string") return [];
    const type = value.trim().replace(/^.*[/#:]/, "");
    return type ? [Array.from(type).slice(0, RICH_TYPE_MAX_LENGTH).join("")] : [];
  });
}

function questionsOf(faq: JsonObject): string[] {
  const entities = Array.isArray(faq.mainEntity) ? faq.mainEntity : [faq.mainEntity];
  return entities.flatMap((entity) => {
    const name = isObject(entity) && typeof entity.name === "string" ? entity.name.trim() : "";
    return name ? [name.replace(/\s+/g, " ")] : [];
  });
}

const SCRIPT = /^<script\b([^>]*)>([\s\S]*)<\/script\s*>$/i;
const FENCE = /^```[a-z+-]*\s*\n([\s\S]*?)\n?```$/i;

/**
 * What a schema fix adds to its page's result: an FAQPage's questions, or the
 * type of any other JSON-LD. Accepts the bare JSON or its
 * `<script type="application/ld+json">` wrapper; anything unparseable adds nothing.
 */
export function richResultOf(text: string): SerpRichResult | null {
  let source = text.trim();
  source = FENCE.exec(source)?.[1]?.trim() ?? source;
  const script = SCRIPT.exec(source);
  if (script) {
    if (!/\btype\s*=\s*["']?application\/ld\+json\b/i.test(script[1] ?? "")) return null;
    source = script[2]?.trim() ?? "";
  }
  let data: unknown;
  try {
    data = JSON.parse(source);
  } catch {
    return null;
  }
  const nodes = nodesOf(data);
  const faq = nodes.find((node) => typesOf(node).includes("FAQPage"));
  if (faq) return { type: "FAQPage", questions: questionsOf(faq) };
  const type = nodes.map((node) => typesOf(node)[0]).find((value) => value !== undefined);
  return type ? { type, questions: [] } : null;
}
