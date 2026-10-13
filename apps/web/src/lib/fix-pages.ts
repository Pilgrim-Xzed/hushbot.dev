import type {
  MarketingFix,
  MarketingItem,
  MarketingItemFix,
  MarketingItemStatus,
} from "@hush/contracts";
import { MARKETING_FIX_KINDS, MARKETING_ITEM_BODY_MAX_LENGTH } from "@hush/contracts";
import type { SerpRichResult, SerpVersions } from "./serp";
import { brandOf, hostOf, richResultOf } from "./serp";

/*
 * Site fixes as a results page lists their pages: the fixes card and the
 * Space's Fixes read the same rules here, so a page shows the same result in
 * both. Pure: what to group, what each field reads now and after, and what a
 * ledger row's fix is, from its structured `fix` or, on an older row, the
 * text the server wrote for it.
 */

export const FIX_KIND_NAMES: Record<MarketingFix["kind"], string> = {
  title: "Title",
  meta: "Meta description",
  h1: "H1",
  canonical: "Canonical",
  schema: "Schema",
  alt: "Alt text",
  link: "Link",
  other: "Other",
};

export const FIX_PATH_NAMES: Record<MarketingFix["path"], string> = {
  cms: "CMS",
  pr: "Pull request",
  manual: "By hand",
};

/** A product name a results page could show as a site's name. */
const SITE_NAME_MAX_LENGTH = 30;

/** What a page's result reads from a fix: which field, and its text before and after. */
type FixChange = Pick<MarketingItemFix, "kind" | "before" | "after">;

/** One page a set of fixes changes, with its fixes in order (the page's link is `url`). */
export type FixPage<T = MarketingFix> = {
  key: string;
  url: string;
  fixes: T[];
};

/** A page across fixes: scheme, host, path and query; a trailing slash or a fragment aside. */
export function fixPageKey(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}${parsed.search}`;
  } catch {
    return url.trim();
  }
}

/** Fixes by page, in the order they first name each page. */
export function fixPages<T extends { url: string }>(fixes: readonly T[]): FixPage<T>[] {
  const pages = new Map<string, FixPage<T>>();
  for (const fix of fixes) {
    const key = fixPageKey(fix.url);
    const page = pages.get(key);
    if (page) page.fixes.push(fix);
    else pages.set(key, { key, url: fix.url, fixes: [fix] });
  }
  return [...pages.values()];
}

/** A page's address as the owner reads it: no scheme, no trailing slash. */
export const pageLabel = (url: string) =>
  url
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/$/, "");

/** A URL's host without "www.", to tell whether two addresses are one site. */
export const bareHost = (url: string | undefined) =>
  url ? hostOf(url)?.replace(/^www\./, "") : null;

/**
 * One field of a page's result: its first fix's old value now, its last
 * chosen fix's new value after; undefined when no fix touches the field.
 */
export function fixVersions<T extends FixChange>(
  fixes: readonly T[],
  kind: "title" | "meta",
  chosen: (fix: T) => boolean,
): SerpVersions | undefined {
  const touching = fixes.filter((fix) => fix.kind === kind);
  const first = touching[0];
  if (!first) return undefined;
  const applied = touching.findLast(chosen);
  return { now: first.before, after: applied?.after ?? first.before };
}

/** What the first chosen schema fix adds under the page's result; null when none reads. */
export function fixRich<T extends FixChange>(
  fixes: readonly T[],
  chosen: (fix: T) => boolean,
): SerpRichResult | null {
  for (const fix of fixes) {
    if (fix.kind !== "schema" || !chosen(fix)) continue;
    const rich = richResultOf(fix.after);
    if (rich) return rich;
  }
  return null;
}

/**
 * The name a page's result shows: the new title's brand, else the product on
 * its own site while the name is short; undefined leaves it to the preview's
 * host rule.
 */
export function fixSiteName(
  url: string,
  title: SerpVersions | undefined,
  identity: { product?: string | undefined; siteUrl?: string | undefined },
): string | undefined {
  const host = bareHost(url);
  const fromTitle = brandOf(title?.after, hostOf(url));
  if (fromTitle) return fromTitle;
  const product = identity.product?.trim();
  return product &&
    Array.from(product).length <= SITE_NAME_MAX_LENGTH &&
    host &&
    host === bareHost(identity.siteUrl)
    ? product
    : undefined;
}

/** What an older fix row says: `{kind} on {url}: {before} → {after}`, as the server wrote it. */
const FIX_BODY = new RegExp(`^(${MARKETING_FIX_KINDS.join("|")}) on (\\S+): ([\\s\\S]*)$`);
const ARROW = " → ";

/**
 * The fix an older row's text holds (rows from before the structured `fix`),
 * with the page it names. Null when the text doesn't read as one: a body the
 * server cut short, an arrow inside either value, or an empty side. Those
 * show their text as it is.
 */
export function parseFixBody(body: string): (FixChange & { url: string }) | null {
  if (body.length >= MARKETING_ITEM_BODY_MAX_LENGTH && body.endsWith("…")) return null;
  const match = FIX_BODY.exec(body);
  if (!match) return null;
  const [, kind, url, change] = match;
  const sides = (change ?? "").split(ARROW);
  if (sides.length !== 2) return null;
  const before = sides[0]?.trim() ?? "";
  const after = sides[1]?.trim() ?? "";
  const known = MARKETING_FIX_KINDS.find((each) => each === kind);
  if (!known || !url || !before || !after) return null;
  return { kind: known, url, before, after };
}

/** A fix row's change: its structured `fix`, else its text read back; null when neither reads. */
export function fixOf(item: Pick<MarketingItem, "kind" | "body" | "fix">): MarketingItemFix | null {
  if (item.kind !== "fix") return null;
  if (item.fix) return item.fix;
  const parsed = parseFixBody(item.body);
  return parsed ? { kind: parsed.kind, before: parsed.before, after: parsed.after } : null;
}

/** The page a fix row changes: its own link, else the one its text names. */
export function fixUrlOf(
  item: Pick<MarketingItem, "kind" | "body" | "fix" | "url">,
): string | null {
  if (item.kind !== "fix") return null;
  if (item.url) return item.url;
  return item.fix ? null : (parseFixBody(item.body)?.url ?? null);
}

/** What the owner set aside or let lapse: still listed with its page, no longer part of After. */
const SET_ASIDE: ReadonlySet<MarketingItemStatus> = new Set(["skipped", "expired", "stale"]);

/** Whether a fix row still counts toward its page's After: waiting, on its way or done. */
export function fixChosen(item: Pick<MarketingItem, "status">): boolean {
  return !SET_ASIDE.has(item.status);
}

/**
 * A page's result from its ledger rows, by the fixes card's rules: rows
 * whose change can't be read add nothing, and a row set aside counts as a
 * fix left unchosen.
 */
export function fixPageResult(
  rows: readonly MarketingItem[],
  identity: { product?: string | undefined; siteUrl?: string | undefined },
  url: string,
): {
  title: SerpVersions | undefined;
  description: SerpVersions | undefined;
  rich: SerpRichResult | null;
  siteName: string | undefined;
} {
  const changes = rows.flatMap((item) => {
    const change = fixOf(item);
    return change ? [{ ...change, chosen: fixChosen(item) }] : [];
  });
  const chosen = (change: { chosen: boolean }) => change.chosen;
  const title = fixVersions(changes, "title", chosen);
  return {
    title,
    description: fixVersions(changes, "meta", chosen),
    rich: fixRich(changes, chosen),
    siteName: fixSiteName(url, title, identity),
  };
}
