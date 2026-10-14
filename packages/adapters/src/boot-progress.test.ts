import type { BootProgress } from "@hush/contracts";
import { BootProgressSchema } from "@hush/contracts";
import { describe, expect, it } from "vitest";
import { createBootReporter } from "./boot-progress.js";

const T0 = new Date("2026-10-14T09:00:00.000Z");

/** A reporter over a stepping clock, with every payload it emitted. */
function reporterWithPayloads() {
  const payloads: BootProgress[] = [];
  let tick = 0;
  const now = () => new Date(T0.getTime() + 1_000 * tick++);
  const report = createBootReporter(
    { onProgress: (progress) => payloads.push(BootProgressSchema.parse(progress)) },
    now,
  );
  return { report, payloads };
}

const ids = (progress: BootProgress) => progress.steps.map((step) => step.id);

describe("createBootReporter", () => {
  it("reports a planned step once, with its shape and the boot's start", () => {
    const { report, payloads } = reporterWithPayloads();
    report.plan(["boot", "verify"]);
    report.step("boot");
    report.step("boot");
    expect(payloads).toHaveLength(1);
    const [progress] = payloads;
    expect(progress?.active).toBe(0);
    expect(ids(progress as BootProgress)).toEqual(["boot", "verify"]);
    expect(progress?.steps[0]).toEqual({ id: "boot", weight: 20, expectedMs: 5_000 });
    expect(progress?.startedAt).toBe(T0.toISOString());
    expect(progress?.stepStartedAt).toBe(new Date(T0.getTime() + 1_000).toISOString());
  });

  it("reaches a planned step ahead, appends an unplanned one after the active step, and never goes back or repeats", () => {
    const { report, payloads } = reporterWithPayloads();
    report.plan(["boot", "verify"]);
    report.step("boot");
    report.step("verify");
    report.step("start");
    expect(payloads.map((progress) => [ids(progress), progress.active])).toEqual([
      [["boot", "verify"], 0],
      [["boot", "verify"], 1],
      [["boot", "verify", "start"], 2],
    ]);
    report.step("verify");
    report.step("boot");
    report.step("start");
    expect(payloads).toHaveLength(3);

    const fresh = reporterWithPayloads();
    fresh.report.plan(["pull", "verify"]);
    fresh.report.step("pull");
    fresh.report.step("boot");
    fresh.report.step("verify");
    expect(fresh.payloads.map((progress) => [ids(progress), progress.active])).toEqual([
      [["pull", "verify"], 0],
      [["pull", "boot", "verify"], 1],
      [["pull", "boot", "verify"], 2],
    ]);
  });

  it("a late plan is ignored and no plan still works", () => {
    const { report, payloads } = reporterWithPayloads();
    report.step("reserve");
    expect(payloads.map((progress) => [ids(progress), progress.active])).toEqual([
      [["reserve"], 0],
    ]);
    report.plan(["boot", "verify"]);
    report.step("reserve");
    expect(payloads).toHaveLength(1);
    report.step("verify");
    expect(ids(payloads[1] as BootProgress)).toEqual(["reserve", "verify"]);

    const silent = createBootReporter(undefined);
    expect(() => {
      silent.plan(["boot"]);
      silent.step("boot");
      silent.step("verify");
    }).not.toThrow();
  });
});
