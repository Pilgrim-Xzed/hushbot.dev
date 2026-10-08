import type { BootProgress } from "@hush/contracts";
import { expect, test } from "vitest";
import {
  activeStepIndex,
  bootFraction,
  bootStepStates,
  elapsedSince,
  formatElapsed,
  holdFraction,
} from "./boot-progress";

/** A provider's full boot: weights sum to 100. */
const STEPS: BootProgress["steps"] = [
  { id: "reserve", weight: 2, expectedMs: 1_000 },
  { id: "boot", weight: 24, expectedMs: 18_000 },
  { id: "pull", weight: 50, expectedMs: 40_000 },
  { id: "start", weight: 18, expectedMs: 14_000 },
  { id: "verify", weight: 6, expectedMs: 4_000 },
];

const STARTED_AT = "2026-01-01T00:00:00.000Z";
const STEP_STARTED_AT = "2026-01-01T00:00:30.000Z";
const STEP_START_MS = Date.parse(STEP_STARTED_AT);

const progress = (active: number, overrides: Partial<BootProgress> = {}): BootProgress => ({
  steps: STEPS,
  active,
  stepStartedAt: STEP_STARTED_AT,
  startedAt: STARTED_AT,
  ...overrides,
});

test("the fraction adds finished weights to the active step's eased share", () => {
  // Nothing behind the first step at its first instant.
  expect(bootFraction(progress(0), STEP_START_MS)).toBe(0);
  // Halfway through its expected time, the active step counts half its weight.
  expect(bootFraction(progress(0), STEP_START_MS + 500)).toBeCloseTo(0.01);
  // Reserve and boot are done (26); the image pull is half way (25).
  expect(bootFraction(progress(2), STEP_START_MS + 20_000)).toBeCloseTo(0.51);
});

test("the active step eases toward 90% of its weight and never past it", () => {
  expect(bootFraction(progress(2), STEP_START_MS + 40_000 * 0.9)).toBeCloseTo(
    (26 + 50 * 0.9) / 100,
  );
  // Running long holds the cap; only the next step moves the bar on.
  const late = bootFraction(progress(2), STEP_START_MS + 10 * 60_000);
  expect(late).toBeCloseTo((26 + 50 * 0.9) / 100);
  expect(bootFraction(progress(3), STEP_START_MS)).toBeCloseTo(76 / 100);
  expect(bootFraction(progress(3), STEP_START_MS)).toBeGreaterThan(late);
  // The last step never completes the bar by itself.
  expect(bootFraction(progress(4), STEP_START_MS + 60_000)).toBeCloseTo(0.994);
});

test("the fraction is normalized by the total weight a provider reports", () => {
  const steps: BootProgress["steps"] = [
    { id: "boot", weight: 10, expectedMs: 10_000 },
    { id: "verify", weight: 40, expectedMs: 4_000 },
  ];
  expect(bootFraction(progress(1, { steps }), STEP_START_MS)).toBeCloseTo(0.2);
  expect(bootFraction(progress(1, { steps }), STEP_START_MS + 2_000)).toBeCloseTo(0.6);
});

test("a device clock behind the server never eases a step backward", () => {
  expect(bootFraction(progress(2), STEP_START_MS - 5_000)).toBeCloseTo(26 / 100);
  expect(elapsedSince(STARTED_AT, Date.parse(STARTED_AT) - 5_000)).toBe(0);
  expect(elapsedSince("not a date", Date.now())).toBe(0);
});

test("the bar only moves forward while the computer stays starting", () => {
  const first = holdFraction(null, progress(2), STEP_START_MS + 20_000);
  expect(first).toBeCloseTo(0.51);
  // A report that would draw less (a stale answer, an earlier step) keeps the bar where it was.
  const stale = holdFraction(first, progress(1), STEP_START_MS);
  expect(stale).toBe(first);
  const ahead = holdFraction(stale, progress(3), STEP_START_MS);
  expect(ahead).toBeCloseTo(0.76);
  // A restarted server rejoins the same boot with a new start time and a fresh step clock.
  const rejoined = holdFraction(
    ahead,
    progress(2, { startedAt: "2026-01-01T00:00:10.000Z" }),
    STEP_START_MS,
  );
  expect(rejoined).toBe(ahead);
  // A new boot mounts the bar afresh and starts from its own reading.
  expect(holdFraction(null, progress(0), STEP_START_MS)).toBe(0);
});

test("the checklist marks steps before the active one done and the rest pending", () => {
  expect(bootStepStates(progress(0))).toEqual([
    "active",
    "pending",
    "pending",
    "pending",
    "pending",
  ]);
  expect(bootStepStates(progress(2))).toEqual(["done", "done", "active", "pending", "pending"]);
});

test("an active index outside the steps is held to the list", () => {
  expect(activeStepIndex(progress(99))).toBe(4);
  expect(bootStepStates(progress(99)).at(-1)).toBe("active");
  expect(bootStepStates(progress(99)).filter((state) => state === "done")).toHaveLength(4);
  expect(bootFraction(progress(99), STEP_START_MS)).toBeCloseTo(0.94);
});

test("elapsed time reads as m:ss", () => {
  expect(formatElapsed(0)).toBe("0:00");
  expect(formatElapsed(9_999)).toBe("0:09");
  expect(formatElapsed(75_400)).toBe("1:15");
  expect(formatElapsed(61 * 60_000 + 5_000)).toBe("61:05");
  expect(formatElapsed(-1_000)).toBe("0:00");
});
