import type { BootProgress } from "@hush/contracts";

/** The active step eases toward, never onto, its end: only the next step completes it. */
export const BOOT_STEP_EASE_CAP = 0.9;

export type BootStepState = "done" | "active" | "pending";

/** The step in progress; an index past either end of the list is held to it. */
export function activeStepIndex(progress: BootProgress): number {
  return Math.min(Math.max(progress.active, 0), progress.steps.length - 1);
}

/** Steps before the active one are done; the ones after it are still pending. */
export function bootStepStates(progress: BootProgress): BootStepState[] {
  const active = activeStepIndex(progress);
  return progress.steps.map((_, index) =>
    index < active ? "done" : index === active ? "active" : "pending",
  );
}

/**
 * Milliseconds since a server instant by this device's clock. Never negative,
 * so a clock running behind the server reads as just started.
 */
export function elapsedSince(iso: string, nowMs: number): number {
  const start = Date.parse(iso);
  return Number.isFinite(start) ? Math.max(0, nowMs - start) : 0;
}

/**
 * How much of the boot is behind it, 0–1: the weights of finished steps plus
 * the active step's weight scaled by its time against the expected time,
 * capped at BOOT_STEP_EASE_CAP.
 */
export function bootFraction(progress: BootProgress, nowMs: number): number {
  const active = activeStepIndex(progress);
  let total = 0;
  let done = 0;
  for (const [index, step] of progress.steps.entries()) {
    total += step.weight;
    if (index < active) done += step.weight;
  }
  const step = progress.steps[active];
  if (!step || total <= 0) return 0;
  const inStep = Math.min(
    BOOT_STEP_EASE_CAP,
    elapsedSince(progress.stepStartedAt, nowMs) / step.expectedMs,
  );
  return Math.min(1, (done + step.weight * inStep) / total);
}

/**
 * The bar only moves forward while the computer stays starting, even when a
 * restarted server reports the same boot with a new start time. Each boot
 * mounts the bar afresh, so a later boot starts over from null.
 */
export function holdFraction(
  previous: number | null,
  progress: BootProgress,
  nowMs: number,
): number {
  const fraction = bootFraction(progress, nowMs);
  return previous === null ? fraction : Math.max(previous, fraction);
}

/** Elapsed time as m:ss; minutes keep counting past an hour. */
export function formatElapsed(ms: number): string {
  const seconds = Math.floor(Math.max(0, ms) / 1_000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}
