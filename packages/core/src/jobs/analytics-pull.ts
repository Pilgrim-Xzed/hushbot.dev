import type { Destination } from "@hush/contracts";
import { campaignTag, MARKETING_ITEM_METRICS_MAX, parseDestinationId } from "@hush/contracts";
import type { ConnectionDeps } from "../connections.js";
import { isConnectionConnected, withFreshToken } from "../connections.js";
import type { Connection, MarketingItem, MarketingMeasure } from "../domain.js";
import type { AnalyticsRow, AnalyticsSite, SiteAnalytics } from "../integrations/index.js";
import type { JobDeps, JobPayload } from "../jobs.js";
import { MarketingItemConflictError } from "../repos.js";
import type { SecretRef } from "../secret-vault.js";
import { findTemplatePage, replaceSection, rewritePage } from "./page-sections.js";

/**
 * The owner's own numbers from Google: Search Console clicks and impressions
 * with the top queries, and GA4 sessions, for the last 7 and 30 days, as
 * aggregates only. They land on the Results page's "## Search" and
 * "## Traffic" sections, and each shipped item gets its own figures (by its
 * page URL and by utm_campaign=<campaignTag(item id)>, as `tagOwnLinks` tags
 * its links) a week and a month after it went out; a read that does not
 * answer stores nothing, never a 0, and is tried again at the next pull.
 * The day's 7-day totals are kept as one MarketingMeasure row for the
 * Results charts, for MARKETING_MEASURE_KEEP_DAYS. No row, query or URL
 * beyond the owner's own site is ever stored, and the adapter reads the
 * token itself from the opaque ref. Every read of a connection runs under
 * its lock with the token refreshed first, so an hour-old Google token is
 * renewed rather than refused, and a token the provider does refuse expires
 * the row for the owner to reconnect.
 */
export const ANALYTICS_METRICS_SOURCE = "google";
export const RESULTS_SEARCH_HEADING = "## Search";
export const RESULTS_TRAFFIC_HEADING = "## Traffic";
export const ANALYTICS_QUERIES_MAX = 10;
/** Items given their figures in one run; the rest wait for the next. */
export const ANALYTICS_ITEMS_MAX = 50;
const DAY_MS = 86_400_000;
export const ANALYTICS_RANGE_DAYS = [7, 30] as const;
/** When an item's figures are read, after `publishedAt`: a week and a month. */
export const ANALYTICS_ITEM_DELAYS_MS: readonly number[] = [7 * DAY_MS, 30 * DAY_MS];
/** How long a day's MarketingMeasure row is kept: older rows are pruned at every pull. */
export const MARKETING_MEASURE_KEEP_DAYS = 120;
const SEP = " · ";

interface AnalyticsTarget {
  destination: Destination;
  /** The property as the provider names it, and whether it serves search or traffic rows. */
  site: AnalyticsSite;
  secret: SecretRef;
}

export interface Totals {
  clicks: number;
  impressions: number;
  sessions: number;
}

const EMPTY: Totals = { clicks: 0, impressions: 0, sessions: 0 };

/** The rows' figures added up; a figure a row lacks counts nothing. */
export function sumRows(rows: readonly AnalyticsRow[]): Totals {
  return rows.reduce<Totals>(
    (total, row) => ({
      clicks: total.clicks + (row.clicks ?? 0),
      impressions: total.impressions + (row.impressions ?? 0),
      sessions: total.sessions + (row.sessions ?? 0),
    }),
    EMPTY,
  );
}

function addTotals(a: Totals, b: Totals): Totals {
  return {
    clicks: a.clicks + b.clicks,
    impressions: a.impressions + b.impressions,
    sessions: a.sessions + b.sessions,
  };
}

const day = (at: Date) => at.toISOString().slice(0, 10);

/** The last `days` calendar days up to today, as the provider counts them. */
export function analyticsRange(now: Date, days: number): { start: string; end: string } {
  return { start: day(new Date(now.getTime() - days * DAY_MS)), end: day(now) };
}

/**
 * When the item's next figures are due: null unless it is a published item
 * with reads still to come.
 */
export function nextAnalyticsAt(
  item: Pick<MarketingItem, "status" | "publishedAt" | "metrics">,
): Date | null {
  if (item.status !== "published" || !item.publishedAt) return null;
  const reads = item.metrics.filter((entry) => entry.source === ANALYTICS_METRICS_SOURCE).length;
  const delay = ANALYTICS_ITEM_DELAYS_MS[reads];
  return delay === undefined ? null : new Date(item.publishedAt.getTime() + delay);
}

/** The range an item's next read covers: a week for the first, a month after. */
function itemRangeDays(item: Pick<MarketingItem, "metrics">): number {
  const reads = item.metrics.filter((entry) => entry.source === ANALYTICS_METRICS_SOURCE).length;
  return reads === 0 ? 7 : 30;
}

/**
 * The bot's live Google connections that measure something: connected now
 * (a hard grant end honoured), with a token, and with at least one
 * analytics destination.
 */
async function googleConnections(
  deps: Pick<JobDeps, "repos">,
  botId: string,
  now: Date,
): Promise<Connection[]> {
  let connections: Connection[];
  try {
    connections = await deps.repos.connections.listByBot(botId);
  } catch {
    return [];
  }
  return connections.filter(
    (connection) =>
      connection.provider === "google" &&
      isConnectionConnected(connection, now) &&
      connection.secretId !== undefined &&
      connection.destinations.some((entry) => entry.kind === "analytics"),
  );
}

/** The connection's analytics destinations matched to the properties the provider lists now; unlisted ones skipped. */
function matchTargets(
  connection: Pick<Connection, "destinations">,
  sites: readonly AnalyticsSite[],
  secret: SecretRef,
): AnalyticsTarget[] {
  const targets: AnalyticsTarget[] = [];
  for (const destination of connection.destinations) {
    if (destination.kind !== "analytics") continue;
    const targetId = parseDestinationId(destination.id)?.targetId;
    const site = sites.find((entry) => entry.id === targetId);
    if (site) targets.push({ destination, site, secret });
  }
  return targets;
}

const figure = (value: number) => value.toLocaleString("en-US");

async function rowsOf(work: () => Promise<AnalyticsRow[]>): Promise<AnalyticsRow[] | null> {
  try {
    return await work();
  } catch {
    // A provider that answers nothing today leaves the page as it was for that property.
    return null;
  }
}

/** One property's totals for the last 7 days, and whether they are search or traffic figures. */
interface PropertyWeek {
  kind: AnalyticsSite["kind"];
  totals: Totals;
}

/** What one connection's properties read: their page lines and their 7-day totals. */
interface PropertyFigures {
  search: string[];
  traffic: string[];
  /** Each property's 7-day totals, by its id. */
  week: Map<string, PropertyWeek>;
  /** False when a property's 7-day read failed, so its totals are missing from `week`. */
  complete: boolean;
}

/** The "## Search" and "## Traffic" lines and the 7-day totals for every property, read once each. */
async function propertyLines(
  analytics: SiteAnalytics,
  targets: readonly AnalyticsTarget[],
  now: Date,
): Promise<PropertyFigures> {
  const search: string[] = [];
  const traffic: string[] = [];
  const weekly = new Map<string, PropertyWeek>();
  let complete = true;
  const date = day(now);
  for (const target of targets) {
    const common = { connection: target.secret, site: target.site.id };
    const totals: Partial<Record<(typeof ANALYTICS_RANGE_DAYS)[number], Totals>> = {};
    for (const days of ANALYTICS_RANGE_DAYS) {
      const rows = await rowsOf(() =>
        analytics.pages({ ...common, range: analyticsRange(now, days) }),
      );
      if (rows) totals[days] = sumRows(rows);
    }
    const week = totals[7];
    const month = totals[30];
    if (week) weekly.set(target.site.id, { kind: target.site.kind, totals: week });
    else complete = false;
    if (!week || !month) continue;
    const name = target.destination.name;
    if (target.site.kind === "search") {
      search.push(
        `- ${name}${SEP}${date}${SEP}7 days: ${figure(week.clicks)} clicks, ${figure(week.impressions)} impressions${SEP}30 days: ${figure(month.clicks)} clicks, ${figure(month.impressions)} impressions`,
      );
      const queries = await rowsOf(() =>
        analytics.queries({
          ...common,
          range: analyticsRange(now, 30),
          limit: ANALYTICS_QUERIES_MAX,
        }),
      );
      for (const row of queries ?? []) {
        search.push(
          `  - ${row.key}${SEP}${figure(row.clicks ?? 0)} clicks${SEP}${figure(row.impressions ?? 0)} impressions`,
        );
      }
    } else {
      traffic.push(
        `- ${name}${SEP}${date}${SEP}7 days: ${figure(week.sessions)} sessions${SEP}30 days: ${figure(month.sessions)} sessions`,
      );
    }
  }
  return { search, traffic, week: weekly, complete };
}

/** A figure as a stored count: a whole number never below 0, or null for anything else read. */
function wholeCount(value: number): number | null {
  return Number.isFinite(value) && value >= 0 ? Math.round(value) : null;
}

/**
 * The figures properties read, by what they serve: clicks and impressions
 * summed over search properties, sessions over traffic ones. A figure no
 * property of its kind read is left out, never 0 (R20): Search Console alone
 * reads no sessions, and Analytics alone no clicks or impressions.
 */
function figuresByKind(properties: Iterable<PropertyWeek>): Partial<Totals> {
  const sum = { ...EMPTY };
  const read = { search: false, traffic: false };
  for (const { kind, totals } of properties) {
    read[kind] = true;
    if (kind === "search") {
      sum.clicks += totals.clicks;
      sum.impressions += totals.impressions;
    } else {
      sum.sessions += totals.sessions;
    }
  }
  return {
    ...(read.search ? { clicks: sum.clicks, impressions: sum.impressions } : {}),
    ...(read.traffic ? { sessions: sum.sessions } : {}),
  };
}

/**
 * The bot's row for `day` from its properties' 7-day totals (`figuresByKind`):
 * a figure no property of its kind read is null. Null when nothing was read,
 * or a figure read is no count: a row holds only numbers that were read.
 */
function measureOf(
  botId: string,
  day: string,
  week: ReadonlyMap<string, PropertyWeek>,
): MarketingMeasure | null {
  if (week.size === 0) return null;
  const measure: MarketingMeasure = { botId, day, clicks: null, impressions: null, sessions: null };
  const figures = figuresByKind(week.values());
  for (const name of ["clicks", "impressions", "sessions"] as const) {
    const value = figures[name];
    if (value === undefined) continue;
    const whole = wholeCount(value);
    if (whole === null) return null;
    measure[name] = whole;
  }
  return measure;
}

/**
 * One item's figures by property: rows for its own page URL (CMS and site
 * items) and rows tagged with its campaign (utm_campaign=<campaignTag(item
 * id)>, as its links were tagged), over the week or month since it went out.
 * Null when any of those reads did not answer: a partial read is no figure.
 */
async function itemRead(
  analytics: SiteAnalytics,
  targets: readonly AnalyticsTarget[],
  item: MarketingItem,
  now: Date,
): Promise<Map<string, PropertyWeek> | null> {
  const byProperty = new Map<string, PropertyWeek>();
  const filters = [
    ...(item.url ? [{ page: item.url }] : []),
    { utmCampaign: campaignTag(item.id) },
  ];
  for (const target of targets) {
    const common = {
      connection: target.secret,
      site: target.site.id,
      range: analyticsRange(now, itemRangeDays(item)),
    };
    let values = EMPTY;
    for (const filter of filters) {
      const rows = await rowsOf(() => analytics.pages({ ...common, filter }));
      if (!rows) return null;
      values = addTotals(values, sumRows(rows));
    }
    byProperty.set(target.site.id, { kind: target.site.kind, totals: values });
  }
  return byProperty;
}

/** Each due item's figures across the given properties, by property; null for an item a read failed. */
async function itemFigures(
  analytics: SiteAnalytics,
  targets: readonly AnalyticsTarget[],
  items: readonly MarketingItem[],
  now: Date,
): Promise<Map<string, Map<string, PropertyWeek> | null>> {
  const figures = new Map<string, Map<string, PropertyWeek> | null>();
  for (const item of items) figures.set(item.id, await itemRead(analytics, targets, item, now));
  return figures;
}

/** The bot's published items whose next read is due, at most ANALYTICS_ITEMS_MAX. */
async function dueItems(
  deps: Pick<JobDeps, "repos">,
  botId: string,
  now: Date,
): Promise<MarketingItem[]> {
  return (await deps.repos.marketingItems.listByBot(botId, { status: ["published"] }))
    .filter((item) => {
      const due = nextAnalyticsAt(item);
      return due !== null && due.getTime() <= now.getTime();
    })
    .slice(0, ANALYTICS_ITEMS_MAX);
}

/** What one connection's read yields: its properties' lines and totals, and the due items' figures from them. */
interface ConnectionFigures extends PropertyFigures {
  /** Each due item's figures by property, or null when a read of it failed. */
  items: Map<string, Map<string, PropertyWeek> | null>;
}

/**
 * Reads one connection, under its lock with a fresh token: the properties it
 * lists now, matched to the row's destinations. "none" when it lists none of
 * them; "failed" when the provider would not answer this run.
 */
async function readConnection(
  hub: ConnectionDeps,
  analytics: SiteAnalytics,
  connection: Connection,
  items: readonly MarketingItem[],
  now: Date,
): Promise<ConnectionFigures | "none" | "failed"> {
  try {
    return await withFreshToken(hub, connection, async (row, secret) => {
      // The one call that must answer: a token it refuses expires the row.
      const sites = await analytics.sites(secret);
      const targets = matchTargets(row, sites, secret);
      if (targets.length === 0) return "none" as const;
      const lines = await propertyLines(analytics, targets, now);
      return { ...lines, items: await itemFigures(analytics, targets, items, now) };
    });
  } catch {
    // Pending, revoked, dead or unreachable this run: the next run reads it again.
    return "failed";
  }
}

export async function analyticsPullJob(deps: JobDeps, payload: JobPayload): Promise<void> {
  const now = deps.now();
  // The window holds whatever the reads do: rows past it go first, Google connected or not.
  await deps.repos.marketingMeasures.prune(
    payload.botId,
    day(new Date(now.getTime() - MARKETING_MEASURE_KEEP_DAYS * DAY_MS)),
  );
  const hub = deps.connections ?? null;
  const analytics = hub?.providers.analytics.google;
  if (!hub || !analytics) return;
  const connections = await googleConnections(deps, payload.botId, now);
  if (connections.length === 0) return;
  const items = await dueItems(deps, payload.botId, now);
  const search: string[] = [];
  const traffic: string[] = [];
  /** Each item's figures by property, across connections; null once a read of it failed. */
  const figures = new Map<string, Map<string, PropertyWeek> | null>();
  const week = new Map<string, PropertyWeek>();
  let measured = false;
  let complete = true;
  let everyConnection = true;
  for (const connection of connections) {
    const read = await readConnection(hub, analytics, connection, items, now);
    if (read === "failed") {
      complete = false;
      everyConnection = false;
    }
    if (typeof read === "string") continue;
    measured = true;
    if (!read.complete) complete = false;
    search.push(...read.search);
    traffic.push(...read.traffic);
    for (const [id, found] of read.items) {
      const known = figures.get(id);
      if (known === null) continue;
      if (found === null) {
        figures.set(id, null);
        continue;
      }
      const byProperty = known ?? new Map<string, PropertyWeek>();
      // A property two connections both list counts once, as in the day's row.
      for (const [property, totals] of found) {
        if (!byProperty.has(property)) byProperty.set(property, totals);
      }
      figures.set(id, byProperty);
    }
    // A property two connections both list counts once.
    for (const [id, totals] of read.week) if (!week.has(id)) week.set(id, totals);
  }
  if (!measured) return;
  const page = await findTemplatePage(deps, payload.botId, "results");
  if (page) {
    await rewritePage(deps, page, (body) =>
      replaceSection(
        replaceSection(body, RESULTS_SEARCH_HEADING, search),
        RESULTS_TRAFFIC_HEADING,
        traffic,
      ),
    );
  }
  for (const item of items) {
    // Only a read that reached every connection and answered every query is the item's figure: a
    // failed one stored as 0 would be a number that never was (R20). The item stays due, and the
    // next pull reads it again.
    const byProperty = everyConnection ? figures.get(item.id) : null;
    if (!byProperty) continue;
    // Only the figures some property read: no sessions without Analytics, no clicks without Search Console.
    const values = figuresByKind(byProperty.values());
    const metrics = [
      ...item.metrics,
      {
        at: now,
        source: ANALYTICS_METRICS_SOURCE,
        values: { days: itemRangeDays(item), ...values },
      },
    ].slice(-MARKETING_ITEM_METRICS_MAX);
    try {
      await deps.repos.marketingItems.update({ ...item, metrics, updatedAt: now });
    } catch (error) {
      if (!(error instanceof MarketingItemConflictError)) throw error;
    }
  }
  // Only a read that reached every property is the day's row: a partial one would chart a dip that never was.
  const measure = complete ? measureOf(payload.botId, day(now), week) : null;
  if (measure) await deps.repos.marketingMeasures.upsert(measure);
}
