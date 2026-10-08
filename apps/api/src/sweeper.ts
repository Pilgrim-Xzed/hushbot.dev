import type { ServiceDeps } from "@hush/core";
import { sweepExpiredSessions } from "@hush/core";

export const SESSION_SWEEP_MS = 60 * 60 * 1000;

/**
 * Deletes expired sessions now and then every `intervalMs`. The timer never
 * keeps the process alive; a failed sweep waits for the next one. Returns a
 * stop function.
 */
export function startSessionSweeper(
  deps: ServiceDeps,
  intervalMs: number = SESSION_SWEEP_MS,
): () => void {
  const sweep = () => {
    void sweepExpiredSessions(deps).catch(() => {});
  };
  sweep();
  const timer = setInterval(sweep, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}
