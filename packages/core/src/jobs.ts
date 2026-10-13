import type { ConnectionDeps } from "./connections.js";
import type { MarketingItem } from "./domain.js";
import { analyticsPullJob } from "./jobs/analytics-pull.js";
import { cwvPullJob } from "./jobs/cwv-pull.js";
import { hnWatchJob, nextHnMetricsAt } from "./jobs/hn-watch.js";
import { measureItemJob } from "./jobs/measure-item.js";
import { publishDeliverJob } from "./jobs/publish-deliver.js";
import { siteSnapshotJob } from "./jobs/site-snapshot.js";
import type { Repos } from "./repos.js";
import type { SafeFetch } from "./safe-fetch.js";
import { FETCH_URL_MAX_LENGTH } from "./url-policy.js";

/**
 * Background work the CMO bot's ledger needs done by code, not the model:
 * crawling the owner's site, checking a published item is still live,
 * reading public metrics, delivering authorized items through the owner's
 * connections and pulling their own analytics. One queue interface, two
 * implementations (the API's in-process queue and apps/worker on Postgres),
 * the same handlers.
 */
export const JOB_NAMES = [
  "site.snapshot",
  "measure.item",
  "hn.watch",
  "publish.deliver",
  "analytics.pull",
  "cwv.pull",
] as const;
export type JobName = (typeof JOB_NAMES)[number];

/** Opaque ids and, for a snapshot or a vitals read, the owner's own site URL: nothing else ever rides along. */
export interface JobPayload {
  botId: string;
  itemId?: string;
  url?: string;
}

export interface JobQueue {
  /** Runs the job once, at `runAt` or as soon as possible. */
  enqueue(name: JobName, payload: JobPayload, runAt?: Date): Promise<void>;
}

export interface JobDeps {
  repos: Repos;
  now: () => Date;
  fetch: SafeFetch;
  /**
   * The connections hub's deps (the vault, the provider registry, the shared
   * locks), the same object the API's router uses; set whenever a registry
   * exists, since the vitals audit needs no connection. Null or absent,
   * delivery fails every authorized api item with "auth", an autopilot item
   * waits (nothing changes, the scan comes back), and the analytics and
   * vitals jobs do nothing.
   */
  connections?: ConnectionDeps | null;
}

export type JobHandler = (deps: JobDeps, payload: JobPayload) => Promise<void>;

export const JOB_HANDLERS: Readonly<Record<JobName, JobHandler>> = {
  "site.snapshot": siteSnapshotJob,
  "measure.item": measureItemJob,
  "hn.watch": hnWatchJob,
  "publish.deliver": publishDeliverJob,
  "analytics.pull": analyticsPullJob,
  "cwv.pull": cwvPullJob,
};

const JOB_NAME_SET: ReadonlySet<string> = new Set(JOB_NAMES);
const ID_MAX_LENGTH = 128;

export function isJobName(name: string): name is JobName {
  return JOB_NAME_SET.has(name);
}

const isId = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= ID_MAX_LENGTH;

/** A payload read back from a queue; null when it is not one of ours. */
export function parseJobPayload(value: unknown): JobPayload | null {
  if (typeof value !== "object" || value === null) return null;
  const { botId, itemId, url } = value as Record<string, unknown>;
  if (!isId(botId)) return null;
  if (itemId !== undefined && !isId(itemId)) return null;
  if (url !== undefined && (typeof url !== "string" || url.length > FETCH_URL_MAX_LENGTH)) {
    return null;
  }
  return {
    botId,
    ...(itemId === undefined ? {} : { itemId }),
    ...(url === undefined ? {} : { url }),
  };
}

/**
 * The lock a connection's refresh and deliveries hold on the shared bot
 * locks, so a verify never races a publish on the same token. Never the bare
 * connection id: that could collide with a bot's own run lock.
 */
export function connectionLockKey(connectionId: string): string {
  return `connection:${connectionId}`;
}

export interface DueJob {
  name: JobName;
  payload: JobPayload;
}

/**
 * The jobs a scan enqueues for the items `listDue` returned: the delivery of
 * an authorized api item (one a restarted queue forgot), of an autopilot one
 * whose time came (scheduled; the send-time check runs in the job), or of a
 * delivering one presumed dead (a crash mid-call), otherwise a liveness
 * check, plus a metrics read for Hacker News items that still have reads to
 * come. Handlers are idempotent, so a job enqueued twice costs one fetch and
 * never a second post.
 */
export function dueJobs(items: readonly MarketingItem[], now: Date): DueJob[] {
  const jobs: DueJob[] = [];
  for (const item of items) {
    const payload = { botId: item.botId, itemId: item.id };
    if (
      (item.status === "authorized" ||
        item.status === "scheduled" ||
        item.status === "delivering") &&
      item.path === "api"
    ) {
      jobs.push({ name: "publish.deliver", payload });
      continue;
    }
    jobs.push({ name: "measure.item", payload });
    const metricsAt = nextHnMetricsAt(item);
    if (metricsAt && metricsAt.getTime() <= now.getTime()) {
      jobs.push({ name: "hn.watch", payload });
    }
  }
  return jobs;
}
