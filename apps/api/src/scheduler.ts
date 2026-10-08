/** How often due schedules are looked for; a schedule fires within this of its time. */
export const SCHEDULE_TICK_MS = 30_000;

/**
 * Runs `tick` now and then every `intervalMs`, never two at once: a tick
 * still in flight when the next is due is skipped. The timer never keeps the
 * process alive; a failed tick waits for the next one. Returns a stop
 * function.
 */
export function startScheduler(
  tick: () => Promise<unknown>,
  intervalMs: number = SCHEDULE_TICK_MS,
): () => void {
  let ticking = false;
  const run = () => {
    if (ticking) return;
    ticking = true;
    void tick()
      .catch(() => {})
      .finally(() => {
        ticking = false;
      });
  };
  run();
  const timer = setInterval(run, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}
