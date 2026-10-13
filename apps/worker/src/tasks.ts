import type { JobDeps } from "@hush/core";
import { dueJobs, JOB_HANDLERS, JOB_NAMES, parseJobPayload } from "@hush/core";
import type { Task, TaskList } from "graphile-worker";

// The log line is a bare word on purpose: no job id, payload field, or any
// other identifier may ever appear in worker output.
export const heartbeat: Task = () => {
  console.log("heartbeat");
};

/**
 * The ledger's jobs as graphile tasks, one per JOB_NAMES entry, over the
 * same handlers the API's in-process queue runs. A payload that is not ours
 * is dropped. A handler's failure is rethrown as the bare job name so
 * graphile retries it on its own backoff and its log line carries nothing
 * from the payload.
 */
export function createJobTasks(deps: JobDeps): TaskList {
  const tasks: TaskList = {};
  for (const name of JOB_NAMES) {
    tasks[name] = async (payload) => {
      const parsed = parseJobPayload(payload);
      if (!parsed) return;
      try {
        await JOB_HANDLERS[name](deps, parsed);
      } catch {
        throw new Error(`${name} failed`);
      }
    };
  }
  return tasks;
}

/** Graphile's crontab fires this; it queues what the ledger says is due, like the API's scan. */
export const LEDGER_SCAN_TASK = "ledger.scan";

export function createScanTask(deps: JobDeps): Task {
  return async (_payload, helpers) => {
    let items: Awaited<ReturnType<typeof deps.repos.marketingItems.listDue>>;
    try {
      items = await deps.repos.marketingItems.listDue(deps.now());
    } catch {
      throw new Error("scan failed");
    }
    for (const job of dueJobs(items, deps.now())) {
      // The job key makes a scan that overlaps a running job a no-op.
      await helpers.addJob(job.name, job.payload, {
        jobKey: `${job.name}:${job.payload.itemId ?? job.payload.botId}`,
      });
    }
  };
}

export const taskRegistry: TaskList = {
  heartbeat,
};
