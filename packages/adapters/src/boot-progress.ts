import type { BootProgress, BootStepId } from "@hush/contracts";
import type { EnsureRunningOptions } from "@hush/core";

/**
 * Reports a cloud boot's steps to the caller's `onProgress` in the contract's
 * vocabulary. A step never moves backwards and never repeats: a step reached
 * ahead of plan marks the ones it skipped done, and a step the plan did not
 * foresee (a desktop restart, a transition after a lost create race) slots in
 * right after the active one. Only step ids and ISO times cross.
 */
export interface BootReporter {
  /** The steps this boot expects, in order; ignored once a step is active. */
  plan(ids: readonly BootStepId[]): void;
  /** The step now in progress. */
  step(id: BootStepId): void;
}

/** Weights sum to ~100 across a typical path; expectedMs drives in-step easing in the web. */
const STEP_SHAPE: Record<BootStepId, { weight: number; expectedMs: number }> = {
  reserve: { weight: 20, expectedMs: 3_000 },
  boot: { weight: 20, expectedMs: 5_000 },
  pull: { weight: 40, expectedMs: 30_000 },
  // Sized for a desktop restart's health wait, which runs under it; a fresh
  // boot's start lasts a second and the bar barely moves, which is fine.
  start: { weight: 10, expectedMs: 15_000 },
  verify: { weight: 50, expectedMs: 15_000 },
};

export function createBootReporter(
  options: EnsureRunningOptions | undefined,
  now: () => Date = () => new Date(),
): BootReporter {
  let steps: BootStepId[] = [];
  let active = -1;
  const startedAt = now().toISOString();
  return {
    plan(ids) {
      if (active === -1) steps = [...ids];
    },
    step(id) {
      const index = steps.indexOf(id);
      // Active or done: never back, never twice.
      if (index >= 0 && index <= active) return;
      if (index < 0) {
        steps.splice(active + 1, 0, id);
        active += 1;
      } else {
        // A planned step reached; the ones skipped read done.
        active = index;
      }
      const progress: BootProgress = {
        steps: steps.map((step) => ({ id: step, ...STEP_SHAPE[step] })),
        active,
        stepStartedAt: now().toISOString(),
        startedAt,
      };
      options?.onProgress?.(progress);
    },
  };
}
