import { describe, expect, it } from "vitest";
import type * as z from "zod";
import { MODEL_ID_MAX_LENGTH, RunSchema } from "./chat.js";
import { appContract } from "./rpc.js";
import {
  CreateScheduleInput,
  SCHEDULE_OUTCOMES,
  SCHEDULE_SLOT_MAX_LENGTH,
  ScheduleSchema,
  UpdateScheduleInput,
} from "./schedules.js";

function inputOf(procedure: unknown) {
  return (procedure as { "~orpc": { inputSchema: z.ZodType } })["~orpc"].inputSchema;
}
function outputOf(procedure: unknown) {
  return (procedure as { "~orpc": { outputSchema: z.ZodType } })["~orpc"].outputSchema;
}

const schedule = {
  id: "s1",
  instruction: "Slot Measure.",
  days: ["mon"],
  time: "07:05",
  timeZone: "UTC",
  enabled: true,
  nextRunAt: null,
  lastRunAt: null,
  lastOutcome: null,
  useComputer: false,
  freshStart: true,
  effort: "low",
  createdAt: "2026-10-11T07:00:00.000Z",
  updatedAt: "2026-10-11T07:00:00.000Z",
};
const create = {
  botId: "b1",
  instruction: "Check the site",
  days: ["mon"],
  time: "07:00",
  timeZone: "UTC",
};

describe("schedule slots and models", () => {
  it("carries a template slot and an owner model on the wire, both optional", () => {
    expect(ScheduleSchema.parse(schedule)).toEqual(schedule);
    const slotted = { ...schedule, slot: "measure", model: "deepseek/deepseek-v4.1-flash" };
    expect(ScheduleSchema.parse(slotted)).toEqual(slotted);
    expect(
      ScheduleSchema.safeParse({ ...schedule, slot: "x".repeat(SCHEDULE_SLOT_MAX_LENGTH + 1) })
        .success,
    ).toBe(false);
    expect(
      ScheduleSchema.safeParse({ ...schedule, model: "x".repeat(MODEL_ID_MAX_LENGTH + 1) }).success,
    ).toBe(false);
  });

  it("lets the owner set a model but never a slot", () => {
    expect(CreateScheduleInput.parse({ ...create, slot: "measure" })).not.toHaveProperty("slot");
    expect(CreateScheduleInput.parse({ ...create, model: " m/1 " }).model).toBe("m/1");
    expect(CreateScheduleInput.parse(create)).not.toHaveProperty("model");
    expect(CreateScheduleInput.safeParse({ ...create, model: "" }).success).toBe(false);
    const update = { botId: "b1", scheduleId: "s1" };
    expect(UpdateScheduleInput.parse({ ...update, slot: "measure" })).not.toHaveProperty("slot");
    expect(UpdateScheduleInput.parse({ ...update, model: "m/1" }).model).toBe("m/1");
    expect(UpdateScheduleInput.parse({ ...update, model: null }).model).toBeNull();
    expect(UpdateScheduleInput.safeParse({ ...update, model: "" }).success).toBe(false);
    expect(
      UpdateScheduleInput.safeParse({ ...update, model: "x".repeat(MODEL_ID_MAX_LENGTH + 1) })
        .success,
    ).toBe(false);
  });

  it("runs a schedule now, scoped to its bot, and reports the run or that the bot was busy", () => {
    const input = inputOf(appContract.schedules.runNow);
    expect(input.parse({ botId: "b1", scheduleId: "s1", extra: 1 })).toEqual({
      botId: "b1",
      scheduleId: "s1",
    });
    expect(input.safeParse({ scheduleId: "s1" }).success).toBe(false);
    expect(input.safeParse({ botId: "b1" }).success).toBe(false);
    const output = outputOf(appContract.schedules.runNow);
    expect(output.parse({ runId: "r1" })).toEqual({ runId: "r1" });
    expect(output.parse({ runId: null })).toEqual({ runId: null });
    expect(output.safeParse({}).success).toBe(false);
  });
});

describe("run metering", () => {
  const run = { id: "r1", status: "done", createdAt: "2026-10-11T07:00:00.000Z" };

  it("keeps steps and tokens optional and non-negative", () => {
    expect(RunSchema.parse(run)).toEqual(run);
    const metered = { ...run, steps: 12, tokens: 34_000 };
    expect(RunSchema.parse(metered)).toEqual(metered);
    for (const bad of [{ steps: -1 }, { tokens: 1.5 }, { steps: "12" }]) {
      expect(RunSchema.safeParse({ ...run, ...bad }).success).toBe(false);
    }
  });
});

describe("schedule outcomes", () => {
  it("adds the computer stops and the silent outcomes after the original codes", () => {
    expect(SCHEDULE_OUTCOMES).toEqual([
      "ran",
      "busy",
      "needs_plan",
      "missed",
      "human_check",
      "needs_owner",
      "failed",
      "runtime_outdated",
      "nothing_due",
      "paused",
      "changed",
      "waiting_app",
    ]);
    for (const lastOutcome of [
      "human_check",
      "needs_owner",
      "failed",
      "nothing_due",
      "waiting_app",
    ]) {
      const ran = { ...schedule, lastRunAt: "2026-10-12T07:05:00.000Z", lastOutcome };
      expect(outputOf(appContract.schedules.list).parse({ schedules: [ran] })).toEqual({
        schedules: [ran],
      });
    }
    expect(ScheduleSchema.safeParse({ ...schedule, lastOutcome: "origin" }).success).toBe(false);
  });
});
