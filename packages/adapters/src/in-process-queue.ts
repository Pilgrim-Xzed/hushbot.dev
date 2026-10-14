import type { JobDeps, JobHandler, JobName, JobPayload, JobQueue } from "@hush/core";
import { dueCodingJobs, dueJobs, dueSeoJobs } from "@hush/core";

/**
 * The API's own job queue: jobs wait in memory and run one at a time on
 * timers, so a self-hosted install needs nothing else. Every SCAN_INTERVAL_MS
 * it asks the ledger which items are due a check and enqueues them. A
 * handler's failure is logged as its bare job name and the queue goes on;
 * a restart forgets what was waiting, which the next scan or run repairs.
 */
export const SCAN_INTERVAL_MS = 10 * 60_000;
/** setTimeout's ceiling; a job further out is re-armed when this fires. */
const TIMER_MAX_MS = 2_147_483_647;

export interface InProcessQueueOptions {
  handlers: Readonly<Record<JobName, JobHandler>>;
  deps: JobDeps;
  /** How often due items are scanned for; SCAN_INTERVAL_MS by default. */
  tick?: number;
  /** Where failures go, one bare line each; console.error by default. */
  log?: (line: string) => void;
}

export interface InProcessQueue extends JobQueue {
  /** Enqueues a liveness check (and a metrics read) for every item due one. */
  scan(): Promise<void>;
  /** Runs everything due now and resolves once the queue is idle; a test seam. */
  drain(): Promise<void>;
  /** Jobs waiting, due or not. */
  readonly size: number;
  /** Ends the timers; later enqueues are dropped. */
  stop(): void;
}

interface Pending {
  name: JobName;
  payload: JobPayload;
  runAt: number;
}

const sameJob = (a: Pending, b: Pick<Pending, "name" | "payload">) =>
  a.name === b.name &&
  a.payload.botId === b.payload.botId &&
  a.payload.itemId === b.payload.itemId &&
  a.payload.url === b.payload.url;

export function createInProcessQueue(options: InProcessQueueOptions): InProcessQueue {
  const { handlers, deps } = options;
  const log = options.log ?? ((line: string) => console.error(line));
  const pending: Pending[] = [];
  let timer: NodeJS.Timeout | null = null;
  let running: Promise<void> | null = null;
  let stopped = false;

  const now = () => deps.now().getTime();

  const takeDue = (): Pending | null => {
    let index = -1;
    for (let i = 0; i < pending.length; i += 1) {
      const job = pending[i] as Pending;
      if (job.runAt <= now() && (index < 0 || job.runAt < (pending[index] as Pending).runAt)) {
        index = i;
      }
    }
    return index < 0 ? null : (pending.splice(index, 1)[0] as Pending);
  };

  const run = (): Promise<void> => {
    if (running) return running;
    running = (async () => {
      for (let job = takeDue(); job; job = takeDue()) {
        try {
          await handlers[job.name](deps, job.payload);
        } catch {
          log(`${job.name} failed`);
        }
      }
    })().finally(() => {
      running = null;
      arm();
    });
    return running;
  };

  /** Points the timer at the earliest waiting job. */
  const arm = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    if (stopped || running || pending.length === 0) return;
    const earliest = Math.min(...pending.map((job) => job.runAt));
    timer = setTimeout(
      () => {
        timer = null;
        void run();
      },
      Math.min(Math.max(0, earliest - now()), TIMER_MAX_MS),
    );
    timer.unref();
  };

  const scan = async () => {
    let items: Awaited<ReturnType<typeof deps.repos.marketingItems.listDue>>;
    try {
      items = await deps.repos.marketingItems.listDue(deps.now());
    } catch {
      log("scan failed");
      return;
    }
    for (const job of dueJobs(items, deps.now())) {
      await queue.enqueue(job.name, job.payload);
    }
    try {
      for (const job of await dueSeoJobs(deps)) await queue.enqueue(job.name, job.payload);
      for (const job of await dueCodingJobs(deps)) await queue.enqueue(job.name, job.payload);
    } catch {
      log("scan failed");
    }
  };

  const ticker = setInterval(() => void scan(), options.tick ?? SCAN_INTERVAL_MS);
  ticker.unref();

  const queue: InProcessQueue = {
    async enqueue(name, payload, runAt) {
      if (stopped) return;
      const job: Pending = { name, payload, runAt: runAt ? runAt.getTime() : now() };
      // The same job twice would cost a second fetch for nothing; asked for sooner (Post now on
      // a post queued for later), it moves up instead of waiting for the later time.
      const waiting = pending.find((entry) => sameJob(entry, job));
      if (waiting) {
        if (job.runAt < waiting.runAt) {
          waiting.runAt = job.runAt;
          arm();
        }
        return;
      }
      pending.push(job);
      arm();
    },
    scan,
    async drain() {
      await run();
    },
    get size() {
      return pending.length;
    },
    stop() {
      stopped = true;
      clearInterval(ticker);
      if (timer) clearTimeout(timer);
      timer = null;
    },
  };
  return queue;
}
