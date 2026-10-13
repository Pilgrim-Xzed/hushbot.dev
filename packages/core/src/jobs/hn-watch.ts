import { MARKETING_ITEM_METRICS_MAX } from "@hush/contracts";
import type { MarketingItem } from "../domain.js";
import type { JobDeps, JobPayload } from "../jobs.js";
import { MARKETING_CHECK_DELAYS_MS } from "../marketing-items.js";
import { MarketingItemConflictError } from "../repos.js";
import type { SafeFetch } from "../safe-fetch.js";

/**
 * Public numbers for a Hacker News item, read from Algolia's HN API on the
 * liveness cadence (a day, a week, a month after publishing): points and the
 * comment count. A read that fails still records an empty entry, so a dead
 * thread is not re-read every scan.
 */
export const HN_ITEM_API = "https://hn.algolia.com/api/v1/items/";
export const HN_METRICS_SOURCE = "hn";
export const HN_WATCH_BYTES = 4 * 1024 * 1024;
export const HN_WATCH_TIMEOUT_MS = 10_000;
/** Comment nodes counted before a thread is called "at least this many". */
export const HN_COMMENT_NODES_MAX = 50_000;
const HN_ID = /^\d{1,20}$/;

/**
 * When the item's next metrics read is due: null unless it is a published
 * Hacker News item with an id and reads still to come.
 */
export function nextHnMetricsAt(
  item: Pick<MarketingItem, "channel" | "status" | "remoteId" | "publishedAt" | "metrics">,
): Date | null {
  if (item.channel !== "hacker_news" || item.status !== "published") return null;
  if (!item.remoteId || !HN_ID.test(item.remoteId) || !item.publishedAt) return null;
  const reads = item.metrics.filter((entry) => entry.source === HN_METRICS_SOURCE).length;
  const delay = MARKETING_CHECK_DELAYS_MS[reads];
  return delay === undefined ? null : new Date(item.publishedAt.getTime() + delay);
}

/** Points and comments from an Algolia item document; null when it is not one. */
export function hnMetricsOf(document: unknown): { points: number; comments: number } | null {
  if (typeof document !== "object" || document === null) return null;
  const root = document as { points?: unknown; children?: unknown };
  const points = typeof root.points === "number" && Number.isFinite(root.points) ? root.points : 0;
  let comments = 0;
  const stack: unknown[] = Array.isArray(root.children) ? [...root.children] : [];
  while (stack.length > 0 && comments < HN_COMMENT_NODES_MAX) {
    const node = stack.pop();
    if (typeof node !== "object" || node === null) continue;
    comments += 1;
    const children = (node as { children?: unknown }).children;
    // One at a time: spreading a very wide thread into push() overflows the call stack.
    if (Array.isArray(children)) for (const child of children) stack.push(child);
  }
  return { points, comments };
}

async function readHnMetrics(
  fetch: SafeFetch,
  remoteId: string,
): Promise<{ points: number; comments: number } | null> {
  try {
    const result = await fetch.fetchText(`${HN_ITEM_API}${remoteId}`, {
      maxBytes: HN_WATCH_BYTES,
      timeoutMs: HN_WATCH_TIMEOUT_MS,
    });
    if (result.status < 200 || result.status >= 300) return null;
    return hnMetricsOf(JSON.parse(result.text));
  } catch {
    return null;
  }
}

export async function hnWatchJob(deps: JobDeps, payload: JobPayload): Promise<void> {
  if (!payload.itemId) return;
  const item = await deps.repos.marketingItems.findById(payload.itemId);
  if (!item || item.botId !== payload.botId) return;
  const now = deps.now();
  const due = nextHnMetricsAt(item);
  if (!due || due.getTime() > now.getTime()) return;
  const values = (await readHnMetrics(deps.fetch, item.remoteId as string)) ?? {};
  const metrics = [...item.metrics, { at: now, source: HN_METRICS_SOURCE, values }].slice(
    -MARKETING_ITEM_METRICS_MAX,
  );
  try {
    await deps.repos.marketingItems.update({ ...item, metrics, updatedAt: now });
  } catch (error) {
    if (!(error instanceof MarketingItemConflictError)) throw error;
  }
}
