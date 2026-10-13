import {
  MARKETING_ITEM_CHECKS_MAX,
  MARKETING_ITEM_METRICS_MAX,
  marketingItemUrl,
  X_READ_MILLICENTS,
} from "@hush/contracts";
import { autopilotJobDeps, tripOnRemoved } from "../autopilot-service.js";
import { findConnectedDestination, withFreshToken } from "../connections.js";
import type { MarketingItem, MarketingItemCheck, MarketingItemMetrics } from "../domain.js";
import type { JobDeps, JobPayload } from "../jobs.js";
import {
  isMarketingItemExpired,
  nextMarketingCheckAt,
  transitionMarketingItem,
} from "../marketing-items.js";
import { MarketingItemConflictError } from "../repos.js";
import type { SafeFetch } from "../safe-fetch.js";
import { parseAllowedUrl } from "../url-policy.js";

/**
 * A published item's liveness, checked by code a day, a week and a month
 * after it went out: the destination answers, and does not say the post is
 * gone. A removed destination moves the item to "removed", and a removal at
 * an autopilot mandate's destination the owner didn't take down pauses it.
 * An X post autopilot sent is read through X's API (its numbers and
 * liveness, each read a paid one counted against the fee limit); everything
 * else keeps the public check, LinkedIn included (its scopes can't read
 * posts). A read that fails is "unknown": never a breaker, never a charge.
 * The same job expires a proposal nobody acted on in time (3 days for a
 * post, 7 for anything else).
 */
export const MEASURE_ITEM_BYTES = 256 * 1024;
export const MEASURE_ITEM_TIMEOUT_MS = 10_000;

/** Phrases a 200 page shows when the post itself is gone, per channel. */
const GONE_MARKERS: Partial<Record<MarketingItem["channel"], readonly string[]>> = {
  reddit: ["[removed]", "[deleted]"],
  hacker_news: ["No such item."],
};

/** Whether the item is still up where it was published. */
export async function livenessOf(fetch: SafeFetch, item: MarketingItem): Promise<Liveness> {
  const url = marketingItemUrl(item);
  if (!url || !parseAllowedUrl(url)) return "unknown";
  try {
    const result = await fetch.fetchText(url, {
      maxBytes: MEASURE_ITEM_BYTES,
      timeoutMs: MEASURE_ITEM_TIMEOUT_MS,
    });
    if (result.status === 404 || result.status === 410) return "removed";
    if (result.status < 200 || result.status >= 300) return "unknown";
    const markers = GONE_MARKERS[item.channel] ?? [];
    return markers.some((marker) => result.text.includes(marker)) ? "removed" : "live";
  } catch {
    return "unknown";
  }
}

/** Stores the row; null when someone else moved it meanwhile (their write stands). */
async function store(
  deps: Pick<JobDeps, "repos">,
  item: MarketingItem,
): Promise<MarketingItem | null> {
  try {
    return await deps.repos.marketingItems.update(item);
  } catch (error) {
    if (!(error instanceof MarketingItemConflictError)) throw error;
    return null;
  }
}

/** What one check learned: the liveness, any numbers, and the paid reads it took. */
interface Reading {
  state: Liveness;
  metrics?: MarketingItemMetrics;
  reads: number;
}

/**
 * Whether the item is an X post autopilot sent (a mandate item: a grant, no
 * owner approval): only these are read through the paid API. The owner's own
 * posts are their spend, and never read that way.
 */
function readsThroughApi(item: MarketingItem): boolean {
  return (
    item.channel === "x" &&
    item.path === "api" &&
    item.grantId !== undefined &&
    item.approvedAt === undefined &&
    item.destinationId !== undefined &&
    item.remoteId !== undefined
  );
}

/**
 * A mandate X post read through the connection, under its lock with the
 * token refreshed first: `metrics` gives the numbers (and so "live"); with
 * none, `verify` gives the liveness. Each read that answered (2xx or 404)
 * counts one X_READ_MILLICENTS; one that failed makes the check "unknown"
 * (a refused token still expires the connection, as any call does). Null
 * when the connection isn't there to read through: the public check stands.
 */
async function apiReading(deps: JobDeps, item: MarketingItem, now: Date): Promise<Reading | null> {
  const hub = deps.connections ?? null;
  if (!hub || !item.destinationId || !item.remoteId) return null;
  const target = await findConnectedDestination(hub, {
    botId: item.botId,
    destinationId: item.destinationId,
  });
  const social = target ? hub.providers.social[target.connection.provider] : undefined;
  if (!target || !social) return null;
  const remoteId = item.remoteId;
  let reads = 0;
  try {
    return await withFreshToken(hub, target.connection, async (_row, secret) => {
      const values = social.metrics ? await social.metrics({ connection: secret, remoteId }) : null;
      if (social.metrics) reads += 1;
      const numbers = Object.fromEntries(
        Object.entries(values ?? {}).filter(
          (entry): entry is [string, number] =>
            typeof entry[1] === "number" && Number.isFinite(entry[1]),
        ),
      );
      if (values && Object.keys(numbers).length > 0) {
        return { state: "live", metrics: { at: now, source: "x", values: numbers }, reads };
      }
      const state = await social.verify({ connection: secret, remoteId });
      if (state !== "unknown") reads += 1;
      return { state, reads };
    });
  } catch {
    return { state: "unknown", reads };
  }
}

type Liveness = MarketingItemCheck["state"];

export async function measureItemJob(deps: JobDeps, payload: JobPayload): Promise<void> {
  if (!payload.itemId) return;
  const item = await deps.repos.marketingItems.findById(payload.itemId);
  if (!item || item.botId !== payload.botId) return;
  const now = deps.now();
  if (isMarketingItemExpired(item, now)) {
    await store(deps, transitionMarketingItem(item, "expired", now));
    return;
  }
  const due = nextMarketingCheckAt(item);
  // Not published, fully checked, or a check already recorded for this due date.
  if (!due || due.getTime() > now.getTime()) return;
  const reading: Reading = (readsThroughApi(item) ? await apiReading(deps, item, now) : null) ?? {
    state: await livenessOf(deps.fetch, item),
    reads: 0,
  };
  const { state } = reading;
  const checks = [...item.checks, { at: now, state }].slice(-MARKETING_ITEM_CHECKS_MAX);
  const charged = reading.reads * X_READ_MILLICENTS;
  const checked: MarketingItem = {
    ...item,
    checks,
    updatedAt: now,
    ...(state === "live" ? { verifiedAt: now } : {}),
    ...(reading.metrics
      ? { metrics: [...item.metrics, reading.metrics].slice(-MARKETING_ITEM_METRICS_MAX) }
      : {}),
    ...(charged > 0 ? { chargedMillicents: (item.chargedMillicents ?? 0) + charged } : {}),
  };
  const stored = await store(
    deps,
    state === "removed" ? transitionMarketingItem(checked, "removed", now) : checked,
  );
  // The reads were made and paid even when another write won the row: the
  // charge still lands, so the fee limit never misses one.
  if (!stored && charged > 0) await addCharge(deps, item.id, charged, now);
  if (stored?.status === "removed") await tripOnRemoved(autopilotJobDeps(deps), stored);
}

/**
 * Adds paid reads to a row another write moved meanwhile: re-read once and
 * store the charge alone on top of that write; the check itself gives way.
 */
async function addCharge(
  deps: Pick<JobDeps, "repos">,
  id: string,
  charged: number,
  now: Date,
): Promise<void> {
  const current = await deps.repos.marketingItems.findById(id);
  if (!current) return;
  await store(deps, {
    ...current,
    chargedMillicents: (current.chargedMillicents ?? 0) + charged,
    updatedAt: now,
  });
}
