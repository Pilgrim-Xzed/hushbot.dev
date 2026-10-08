import type { PageSummary } from "@hush/contracts";

/*
 * Pure helpers over a bot's flat page summaries (as `pages.all` returns them):
 * where a page sits, what sits under it, and how long ago it changed.
 */

function byId(pages: readonly PageSummary[]): Map<string, PageSummary> {
  return new Map(pages.map((page) => [page.id, page]));
}

/** The page a page sits under, or null at the root (a parent missing from the list counts as root). */
function parentOf(pages: ReadonlyMap<string, PageSummary>, page: PageSummary): string | null {
  return page.parentId !== null && page.parentId !== page.id && pages.has(page.parentId)
    ? page.parentId
    : null;
}

function byIdOrder(a: PageSummary, b: PageSummary): number {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** The ids above a page, root first; empty for a root page or one not in the list. */
export function ancestorIds(pages: readonly PageSummary[], pageId: string): string[] {
  const index = byId(pages);
  const chain: string[] = [];
  let current = index.get(pageId);
  while (current) {
    const parent = parentOf(index, current);
    if (parent === null || chain.includes(parent) || parent === pageId) break;
    chain.unshift(parent);
    current = index.get(parent);
  }
  return chain;
}

/** How deep a page sits (a root page is 1); 0 when it is not in the list. */
export function pageDepth(pages: readonly PageSummary[], pageId: string): number {
  return pages.some((page) => page.id === pageId) ? ancestorIds(pages, pageId).length + 1 : 0;
}

/** Every page below a page, at any depth — what deleting it removes along with it. */
export function descendantIds(pages: readonly PageSummary[], pageId: string): string[] {
  const found = new Set<string>();
  const queue = [pageId];
  for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
    for (const page of pages) {
      if (page.parentId === next && page.id !== pageId && !found.has(page.id)) {
        found.add(page.id);
        queue.push(page.id);
      }
    }
  }
  return [...found];
}

/** The pages directly under a page, in their order (position, then id so it never flickers). */
export function childPages(pages: readonly PageSummary[], pageId: string): PageSummary[] {
  return pages
    .filter((page) => page.parentId === pageId && page.id !== pageId)
    .sort((a, b) => a.position - b.position || byIdOrder(a, b));
}

/** Most recently edited first, as the library lists pages; a tie keeps a stable order. */
export function byRecent(pages: readonly PageSummary[]): PageSummary[] {
  return [...pages].sort(
    (a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt) || byIdOrder(a, b),
  );
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;
/** Ages up to this many weeks read as weeks; older ones as a date. */
const WEEKS_SHOWN = 4;

/**
 * How long ago a page changed, shortest first: `now`, `5m`, `1h`, `3d`, `1w`, then a
 * short date (`8 Oct`, with the year when it is not this one). A time ahead of `now`
 * (a skewed clock) reads as `now`.
 */
export function pageAge(value: string, now: number, locale?: string): string {
  const at = Date.parse(value);
  if (Number.isNaN(at)) return "";
  const elapsed = now - at;
  if (elapsed < MINUTE) return "now";
  if (elapsed < HOUR) return `${Math.floor(elapsed / MINUTE)}m`;
  if (elapsed < DAY) return `${Math.floor(elapsed / HOUR)}h`;
  if (elapsed < WEEK) return `${Math.floor(elapsed / DAY)}d`;
  if (elapsed < (WEEKS_SHOWN + 1) * WEEK) return `${Math.floor(elapsed / WEEK)}w`;
  const date = new Date(at);
  const sameYear = date.getFullYear() === new Date(now).getFullYear();
  return new Intl.DateTimeFormat(locale, {
    day: "numeric",
    month: "short",
    ...(sameYear ? {} : { year: "numeric" }),
  }).format(date);
}
