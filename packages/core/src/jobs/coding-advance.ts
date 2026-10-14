import { advanceCodingTask } from "../coding.js";
import type { JobDeps, JobPayload } from "../jobs.js";

/** Each call advances one short, leased checkpoint; never waits for the whole agent run. */
export async function codingAdvanceJob(deps: JobDeps, payload: JobPayload): Promise<void> {
  if (!deps.coding || !payload.itemId) return;
  await advanceCodingTask(deps.coding, { botId: payload.botId, taskId: payload.itemId });
}
