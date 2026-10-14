import { createHash } from "node:crypto";
import { CMO_CHANGED_HEADING } from "@hush/contracts";
import type { Page } from "../domain.js";
import { sectionLines } from "../draft-lint.js";
import type { HtmlSummary } from "../html.js";
import { summarizeHtml, tokenizeHtml } from "../html.js";
import type { JobDeps, JobPayload } from "../jobs.js";
import { expireMarketingItems } from "../marketing-items.js";
import type { SafeFetch, SafeFetchResult } from "../safe-fetch.js";
import { mediaType } from "../safe-fetch.js";
import { parseAllowedUrl } from "../url-policy.js";
import { findTemplatePage } from "./page-sections.js";
import {
  fetchOk,
  mapBounded,
  pageUrl,
  SITE_SNAPSHOT_PAGE_BYTES,
  safeTitle,
  sitemapPages,
  tryFetch,
} from "./site-crawl.js";

export {
  SITE_SNAPSHOT_PAGE_BYTES,
  SITE_SNAPSHOT_SITEMAPS_MAX,
  SITE_SNAPSHOT_TIMEOUT_MS,
  safeTitle,
} from "./site-crawl.js";

/**
 * The Measure slot's crawl of the owner's own site: the page it was given,
 * then up to SITE_SNAPSHOT_PAGES_MAX same-origin pages from sitemap.xml (or
 * the page's links), each reduced to what a crawler records. The result
 * replaces the template Space's "Site snapshot" page: what changed since the
 * previous snapshot first, opened by the line that says when this job wrote
 * it (other jobs and the owner write the page too, so its `updatedAt` cannot
 * date the changes), then one line per page.
 */
export const SITE_SNAPSHOT_PAGES_MAX = 50;
export const SITE_PAGES_HEADING = "## Pages";
const FILE_BYTES = 64 * 1024;
const SEP = " · ";

export interface PageRecord {
  url: string;
  /** What the line says after the URL: the parts a diff compares by name. */
  parts: string[];
}

const PART_NAMES = ["title", "meta", "h1", "canonical", "content"] as const;
/** More than a prompt excerpt, still bounded per public page; raw text is never persisted. */
export const SITE_CONTENT_TEXT_MAX = 64 * 1024;
const CONTENT_OMIT = new Set([
  "head",
  "title",
  "script",
  "style",
  "svg",
  "template",
  "noscript",
  "iframe",
  "object",
  "canvas",
  "nav",
  "footer",
]);
const CONTENT_LINES = new Set([
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "p",
  "div",
  "li",
  "ul",
  "ol",
  "dl",
  "dt",
  "dd",
  "br",
  "hr",
  "tr",
  "td",
  "th",
  "table",
  "section",
  "article",
  "aside",
  "header",
  "main",
  "blockquote",
  "pre",
  "figure",
  "figcaption",
  "form",
  "fieldset",
  "legend",
  "details",
  "summary",
]);
const VOID_ELEMENTS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);

/** Stable visible-text evidence, not a semantic interpretation or rendered-browser diff. */
export function siteContentFingerprint(html: string): string {
  let content = "";
  const omitted: string[] = [];
  for (const token of tokenizeHtml(html.slice(0, SITE_SNAPSHOT_PAGE_BYTES))) {
    if (token.type === "text") {
      if (omitted.length === 0) content += token.text.replace(/\s+/g, " ");
    } else if (token.type === "open") {
      const hidden = "hidden" in token.attrs || token.attrs["aria-hidden"] === "true";
      if (omitted.length > 0 || CONTENT_OMIT.has(token.name) || hidden) {
        if (!token.selfClosing && !VOID_ELEMENTS.has(token.name)) omitted.push(token.name);
      } else if (CONTENT_LINES.has(token.name)) content += " ";
    } else if (omitted.length > 0) {
      const at = omitted.lastIndexOf(token.name);
      if (at >= 0) omitted.splice(at);
    } else if (CONTENT_LINES.has(token.name)) content += " ";
    // Collapse across markup too: cosmetic wrapping and whitespace do not create a change.
    if (content.length >= SITE_CONTENT_TEXT_MAX) {
      content = content.replace(/\s+/g, " ");
      if (content.length >= SITE_CONTENT_TEXT_MAX) break;
    }
  }
  const normalized = content.replace(/\s+/g, " ").trim().slice(0, SITE_CONTENT_TEXT_MAX);
  return `v1:${createHash("sha256").update(normalized).digest("hex")}`;
}

export interface SiteFiles {
  robots: boolean;
  llms: boolean;
}

export interface SiteSnapshot {
  files: SiteFiles | null;
  pages: PageRecord[];
}

function recordOf(url: string, result: SafeFetchResult | null): PageRecord {
  if (!result) return { url, parts: ["unreachable"] };
  if (!fetchOk(result)) return { url, parts: [`status ${result.status}`] };
  const summary = summarizeHtml(result.text, result.finalUrl);
  return { url, parts: partsOf(summary, result.finalUrl, result.text) };
}

function partsOf(summary: HtmlSummary, finalUrl: string, html: string): string[] {
  const canonical =
    summary.canonical === null ? "missing" : summary.canonical === finalUrl ? "ok" : "differs";
  return [
    safeTitle(summary.title),
    `meta ${summary.description?.length ?? 0}`,
    `h1 ${summary.h1.length}`,
    `canonical ${canonical}`,
    `content ${siteContentFingerprint(html)}`,
  ];
}

/** Page URLs from sitemap.xml (following a sitemap index a little way), then the page's links. */
async function discover(fetch: SafeFetch, origin: string, root: HtmlSummary): Promise<string[]> {
  // The page's links follow, so a thin or off-origin sitemap is topped up.
  return [...(await sitemapPages(fetch, origin)), ...root.links];
}

async function filePresent(fetch: SafeFetch, url: string): Promise<boolean> {
  const result = await tryFetch(fetch, url, FILE_BYTES);
  // A soft 404 answers 200 with an HTML page; a real file is plain text.
  return result !== null && fetchOk(result) && mediaType(result.contentType) !== "text/html";
}

/** Crawls the site; null when its first page cannot be read. */
export async function crawlSite(fetch: SafeFetch, startUrl: string): Promise<SiteSnapshot | null> {
  const root = await tryFetch(fetch, startUrl, SITE_SNAPSHOT_PAGE_BYTES);
  if (!root || !fetchOk(root)) return null;
  const rootUrl = new URL(root.finalUrl);
  rootUrl.hash = "";
  const origin = rootUrl.origin;
  const rootSummary = summarizeHtml(root.text, root.finalUrl);
  const urls: string[] = [];
  const seen = new Set([rootUrl.href]);
  for (const candidate of await discover(fetch, origin, rootSummary)) {
    if (urls.length >= SITE_SNAPSHOT_PAGES_MAX - 1) break;
    const url = pageUrl(origin, candidate);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    urls.push(url);
  }
  const others = await mapBounded(urls, async (url) =>
    recordOf(url, await tryFetch(fetch, url, SITE_SNAPSHOT_PAGE_BYTES)),
  );
  const [robots, llms] = await Promise.all([
    filePresent(fetch, `${origin}/robots.txt`),
    filePresent(fetch, `${origin}/llms.txt`),
  ]);
  return {
    files: { robots, llms },
    pages: [
      { url: rootUrl.href, parts: partsOf(rootSummary, root.finalUrl, root.text) },
      ...others,
    ],
  };
}

const presence = (present: boolean) => (present ? "present" : "missing");

const CHECKED = /^Checked (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)$/;

/** The line the job opens the Changed section with: when it wrote it. */
export function snapshotCheckedLine(at: Date): string {
  return `Checked ${at.toISOString()}`;
}

/**
 * When the snapshot job last wrote the page's Changed section, from the line
 * it opens it with; null when there is none (a page written before the line,
 * or one edited away). The vitals job and the owner leave that line be.
 */
export function snapshotCheckedAt(body: string): Date | null {
  for (const line of sectionLines(body, CMO_CHANGED_HEADING)) {
    const match = CHECKED.exec(line);
    if (!match?.[1]) continue;
    const at = new Date(match[1]);
    return Number.isNaN(at.getTime()) ? null : at;
  }
  return null;
}

/** The Changed section's lines without the job's Checked line: what moved on the site. */
export function snapshotChangeLines(body: string): string[] {
  return sectionLines(body, CMO_CHANGED_HEADING).filter((line) => !CHECKED.test(line));
}

/** The previous snapshot, read back from the page the last run wrote. */
export function parseSnapshotPage(body: string): SiteSnapshot {
  const at = body.indexOf(SITE_PAGES_HEADING);
  if (at < 0) return { files: null, pages: [] };
  let files: SiteFiles | null = null;
  const pages: PageRecord[] = [];
  for (const raw of body.slice(at + SITE_PAGES_HEADING.length).split("\n")) {
    const line = raw.trim();
    if (line.startsWith("## ")) break;
    if (line.startsWith("robots.txt ")) {
      const [robots = "", llms = ""] = line.split(SEP);
      files = { robots: robots.endsWith("present"), llms: llms.endsWith("present") };
      continue;
    }
    if (!line.startsWith("- http")) continue;
    const [url = "", ...parts] = line.slice(2).split(SEP);
    if (url) pages.push({ url, parts });
  }
  return { files, pages };
}

/** What moved between two snapshots, one line each; empty when nothing did. */
export function snapshotChanges(previous: SiteSnapshot, next: SiteSnapshot): string[] {
  if (previous.pages.length === 0 && previous.files === null) {
    return [`- First snapshot: ${next.pages.length} pages`];
  }
  const lines: string[] = [];
  const before = new Map(previous.pages.map((page) => [page.url, page.parts]));
  for (const page of next.pages) {
    const old = before.get(page.url);
    if (old === undefined) {
      lines.push(`- New: ${page.url}`);
      continue;
    }
    if (old.length === 1 || page.parts.length === 1) {
      // One part means the page was not readable: say what it is now.
      if (old.join(SEP) !== page.parts.join(SEP)) {
        const reason = page.parts.length === 1 ? page.parts[0] : "reachable again";
        lines.push(`- Changed: ${page.url} (${reason})`);
      }
      continue;
    }
    const reasons = page.parts
      .map((part, index): string | null =>
        // An older metadata-only snapshot establishes a content baseline on this run.
        part === old[index] || (index === 4 && old[index] === undefined)
          ? null
          : (PART_NAMES[index] ?? "line"),
      )
      .filter((reason): reason is string => reason !== null);
    if (reasons.length > 0) lines.push(`- Changed: ${page.url} (${reasons.join(", ")})`);
  }
  const kept = new Set(next.pages.map((page) => page.url));
  for (const page of previous.pages) {
    if (!kept.has(page.url)) lines.push(`- Removed: ${page.url}`);
  }
  if (next.files && previous.files) {
    if (next.files.robots !== previous.files.robots) {
      lines.push(`- robots.txt now ${presence(next.files.robots)}`);
    }
    if (next.files.llms !== previous.files.llms) {
      lines.push(`- llms.txt now ${presence(next.files.llms)}`);
    }
  }
  return lines;
}

/**
 * The sections after the pages list (other jobs' "## Web vitals", say),
 * exactly as they stand, so a new snapshot leaves them be; empty when there
 * are none.
 */
export function trailingSections(body: string): string {
  const at = body.indexOf(SITE_PAGES_HEADING);
  if (at < 0) return "";
  const rest = body.slice(at + SITE_PAGES_HEADING.length);
  const next = rest.search(/^##\s/m);
  return next < 0 ? "" : rest.slice(next).trimEnd();
}

/**
 * The page body: the purpose line it had, what changed (opened by when the
 * job wrote it, given `checkedAt`), the pages, then any sections other jobs
 * keep there.
 */
export function renderSnapshotPage(
  purpose: string,
  changes: readonly string[],
  snapshot: SiteSnapshot | null,
  trailing = "",
  checkedAt?: Date,
): string {
  const pages = snapshot
    ? [
        ...(snapshot.files
          ? [
              `robots.txt ${presence(snapshot.files.robots)}${SEP}llms.txt ${presence(snapshot.files.llms)}`,
            ]
          : []),
        ...snapshot.pages.map((page) => `- ${[page.url, ...page.parts].join(SEP)}`),
      ]
    : [];
  const section = (heading: string, lines: readonly string[]) =>
    lines.length > 0 ? `${heading}\n\n${lines.join("\n")}` : heading;
  const changed = checkedAt
    ? [snapshotCheckedLine(checkedAt), ...(changes.length > 0 ? ["", ...changes] : [])]
    : changes;
  const sections = [
    purpose,
    section(CMO_CHANGED_HEADING, changed),
    section(SITE_PAGES_HEADING, pages),
    trailing,
  ];
  return `${sections.filter((text) => text.length > 0).join("\n\n")}\n`;
}

/** The bot's Site snapshot page (by role), or null when the bot has no ready template Space. */
export async function findSnapshotPage(
  deps: Pick<JobDeps, "repos">,
  botId: string,
): Promise<Page | null> {
  return findTemplatePage(deps, botId, "site");
}

/**
 * Writes the snapshot over the current page as the bot. The page is read
 * afresh first, after the crawl: a copy held through it would put back a
 * move made meanwhile. A concurrent edit wins once (the page is re-read and
 * the write retried from it); a second loss leaves the page to the next run.
 */
async function writeSnapshotPage(
  deps: Pick<JobDeps, "repos" | "now">,
  page: Page,
  snapshot: SiteSnapshot | null,
  failure: string | null,
): Promise<void> {
  let current: Page | null = await deps.repos.pages.findById(page.teamId, page.id);
  for (let attempt = 0; current && attempt < 2; attempt += 1) {
    const purpose = current.body.split(/^## /m)[0]?.trim() ?? "";
    const previous = parseSnapshotPage(current.body);
    const changes = snapshot
      ? snapshotChanges(previous, snapshot)
      : [failure ?? "- Site unreachable"];
    const now = deps.now();
    const next: Page = {
      ...current,
      body: renderSnapshotPage(
        purpose,
        changes,
        snapshot ?? previous,
        trailingSections(current.body),
        now,
      ),
      revision: current.revision + 1,
      updatedBy: "bot",
      updatedAt: now,
    };
    if (await deps.repos.pages.update(next, current.revision)) return;
    current = await deps.repos.pages.findById(page.teamId, page.id);
  }
}

export async function siteSnapshotJob(deps: JobDeps, payload: JobPayload): Promise<void> {
  // The Measure slot's housekeeping rides along: stale proposals expire here too.
  await expireMarketingItems(deps, payload.botId);
  const page = await findSnapshotPage(deps, payload.botId);
  if (!page) return;
  const start = payload.url ? parseAllowedUrl(payload.url) : null;
  if (!start) {
    await writeSnapshotPage(deps, page, null, "- No site URL to read");
    return;
  }
  const snapshot = await crawlSite(deps.fetch, start.href);
  await writeSnapshotPage(deps, page, snapshot, "- Site unreachable this run");
}
