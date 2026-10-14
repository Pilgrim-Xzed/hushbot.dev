import type { JobDeps, JobPayload } from "../jobs.js";
import { resumeSeoChange } from "../seo.js";
import { createSeoLiveVerifier } from "../seo-live.js";

/** Resumes only persisted approval, then follows the exact PR through deployment and public output. */
export async function seoRefreshJob(deps: JobDeps, payload: JobPayload): Promise<void> {
  if (!deps.connections || !payload.itemId) return;
  const row = await deps.repos.seo.change(payload.botId, payload.itemId);
  if (!row) return;
  await resumeSeoChange(
    { ...deps.connections, verifier: createSeoLiveVerifier(deps.fetch) },
    row.userId,
    {
      botId: payload.botId,
      changeId: payload.itemId,
    },
  );
}
