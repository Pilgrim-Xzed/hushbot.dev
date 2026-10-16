import type { ScheduleDay } from "@hush/contracts";
import {
  CMO_SLOTS,
  findCmoSlot,
  priorBrowserSlotInstruction,
  SCHEDULE_OPTION_DEFAULTS,
  SCHEDULES_PER_BOT_MAX,
  slotInstruction,
  slotMinuteOffset,
  slotTime,
} from "@hush/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { pauseAutopilot, resumeAutopilot } from "./autopilot-service.js";
import { BotArchivedError, BotNotFoundError, sendMessage } from "./chat.js";
import type { Schedule } from "./domain.js";
import { SubscriptionRequiredError } from "./entitlements.js";
import { LimitReachedError } from "./errors.js";
import { createBotEvents } from "./events.js";
import type { BotLocks } from "./locks.js";
import { createBotLocks } from "./locks.js";
import { createMemoryRepos } from "./memory.js";
import type { ScheduleRule } from "./schedules.js";
import {
  BUSY_RETRY_MS,
  claimForRunNow,
  createSchedule,
  deleteSchedule,
  fireDueSchedules,
  listSchedules,
  MISSED_GRACE_MS,
  nextOccurrence,
  previousOccurrence,
  refreshedSlotFields,
  ScheduleNotFoundError,
  SlotScheduleError,
  updateSchedule,
  upsertCmoSlotSchedules,
} from "./schedules.js";
import { seedEntitlement } from "./test-support.js";

const EVERY_DAY: ScheduleDay[] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const WEEKDAYS: ScheduleDay[] = ["mon", "tue", "wed", "thu", "fri"];

/** nextOccurrence as ISO strings, for readable expectations. */
function next(rule: Partial<ScheduleRule> & Pick<ScheduleRule, "time">, after: string): string {
  return nextOccurrence(
    { days: EVERY_DAY, timeZone: "UTC", ...rule },
    new Date(after),
  ).toISOString();
}

describe("previousOccurrence", () => {
  const previous = (
    rule: Partial<ScheduleRule> & Pick<ScheduleRule, "time">,
    before: string,
  ): string =>
    previousOccurrence(
      { days: EVERY_DAY, timeZone: "UTC", ...rule },
      new Date(before),
    ).toISOString();

  it("finds the last firing strictly before the given instant", () => {
    expect(previous({ time: "09:00" }, "2026-01-05T10:00:00.000Z")).toBe(
      "2026-01-05T09:00:00.000Z",
    );
    expect(previous({ time: "09:00" }, "2026-01-05T09:00:00.000Z")).toBe(
      "2026-01-04T09:00:00.000Z",
    );
    // Weekdays only: Monday morning looks back to Friday.
    expect(previous({ time: "09:00", days: WEEKDAYS }, "2026-01-05T08:00:00.000Z")).toBe(
      "2026-01-02T09:00:00.000Z",
    );
    // Once a week: a whole week back.
    expect(previous({ time: "09:00", days: ["mon"] }, "2026-01-05T09:00:00.000Z")).toBe(
      "2025-12-29T09:00:00.000Z",
    );
  });

  it("agrees with nextOccurrence across a DST change", () => {
    const rule = { days: EVERY_DAY, time: "08:30", timeZone: "America/New_York" };
    // New York falls back on 2026-11-01: 08:30 is 12:30Z before and 13:30Z after.
    const after = new Date("2026-11-01T14:00:00.000Z");
    expect(previousOccurrence(rule, after).toISOString()).toBe("2026-11-01T13:30:00.000Z");
    const before = previousOccurrence(rule, new Date("2026-11-01T13:30:00.000Z"));
    expect(before.toISOString()).toBe("2026-10-31T12:30:00.000Z");
    expect(nextOccurrence(rule, before).toISOString()).toBe("2026-11-01T13:30:00.000Z");
  });
});

describe("nextOccurrence", () => {
  it("fires at the next local time, strictly after the given instant", () => {
    expect(next({ time: "09:00" }, "2026-01-05T08:00:00.000Z")).toBe("2026-01-05T09:00:00.000Z");
    expect(next({ time: "09:00" }, "2026-01-05T08:59:59.999Z")).toBe("2026-01-05T09:00:00.000Z");
    // Exactly on the slot: that one counts as fired.
    expect(next({ time: "09:00" }, "2026-01-05T09:00:00.000Z")).toBe("2026-01-06T09:00:00.000Z");
    expect(next({ time: "00:00" }, "2026-01-05T23:59:00.000Z")).toBe("2026-01-06T00:00:00.000Z");
    expect(next({ time: "23:59" }, "2026-01-05T23:59:00.000Z")).toBe("2026-01-06T23:59:00.000Z");
  });

  it("fires only on the chosen weekdays", () => {
    // 2026-01-09 is a Friday.
    expect(next({ days: WEEKDAYS, time: "09:00" }, "2026-01-09T10:00:00.000Z")).toBe(
      "2026-01-12T09:00:00.000Z",
    );
    expect(next({ days: ["sat", "sun"], time: "09:00" }, "2026-01-05T08:00:00.000Z")).toBe(
      "2026-01-10T09:00:00.000Z",
    );
    expect(next({ days: ["sun", "sat"], time: "09:00" }, "2026-01-10T09:00:00.000Z")).toBe(
      "2026-01-11T09:00:00.000Z",
    );
    // A single weekday whose slot today has passed waits a week.
    expect(next({ days: ["mon"], time: "09:00" }, "2026-01-05T09:00:00.000Z")).toBe(
      "2026-01-12T09:00:00.000Z",
    );
    expect(next({ days: ["mon"], time: "09:00" }, "2026-01-05T08:00:00.000Z")).toBe(
      "2026-01-05T09:00:00.000Z",
    );
  });

  it("uses the zone's local date and weekday, including half- and quarter-hour offsets", () => {
    const kolkata = { timeZone: "Asia/Kolkata" };
    expect(next({ ...kolkata, time: "09:00" }, "2026-01-05T00:00:00.000Z")).toBe(
      "2026-01-05T03:30:00.000Z",
    );
    // 23:30 local on the 5th: tomorrow's 00:15 is still the 5th in UTC.
    expect(next({ ...kolkata, time: "00:15" }, "2026-01-05T18:00:00.000Z")).toBe(
      "2026-01-05T18:45:00.000Z",
    );
    // Chatham is UTC+12:45 in June: Monday 09:00 there is Sunday 20:15 UTC.
    expect(
      next(
        { days: ["mon"], timeZone: "Pacific/Chatham", time: "09:00" },
        "2026-06-14T00:00:00.000Z",
      ),
    ).toBe("2026-06-14T20:15:00.000Z");
    expect(
      next(
        { days: ["sun"], timeZone: "Pacific/Chatham", time: "09:00" },
        "2026-06-14T00:00:00.000Z",
      ),
    ).toBe("2026-06-20T20:15:00.000Z");
  });

  it("moves a time skipped by spring-forward to the end of the gap (America/New_York)", () => {
    const zone = { timeZone: "America/New_York" };
    // 2026-03-08: 02:00 EST jumps to 03:00 EDT at 07:00 UTC.
    expect(next({ ...zone, time: "01:59" }, "2026-03-07T12:00:00.000Z")).toBe(
      "2026-03-08T06:59:00.000Z",
    );
    expect(next({ ...zone, time: "02:00" }, "2026-03-07T12:00:00.000Z")).toBe(
      "2026-03-08T07:00:00.000Z",
    );
    expect(next({ ...zone, time: "02:30" }, "2026-03-07T12:00:00.000Z")).toBe(
      "2026-03-08T07:00:00.000Z",
    );
    expect(next({ ...zone, time: "03:00" }, "2026-03-07T12:00:00.000Z")).toBe(
      "2026-03-08T07:00:00.000Z",
    );
    // The next day the time exists again, now on daylight time.
    expect(next({ ...zone, time: "02:30" }, "2026-03-08T07:00:00.000Z")).toBe(
      "2026-03-09T06:30:00.000Z",
    );
    expect(next({ ...zone, time: "09:00" }, "2026-03-07T12:00:00.000Z")).toBe(
      "2026-03-07T14:00:00.000Z",
    );
    expect(next({ ...zone, time: "09:00" }, "2026-03-07T14:00:00.000Z")).toBe(
      "2026-03-08T13:00:00.000Z",
    );
  });

  it("fires a time repeated by fall-back once, at its first occurrence (America/New_York)", () => {
    const zone = { timeZone: "America/New_York" };
    // 2026-11-01: 02:00 EDT falls back to 01:00 EST at 06:00 UTC, so 01:30 happens twice.
    expect(next({ ...zone, time: "01:30" }, "2026-10-31T12:00:00.000Z")).toBe(
      "2026-11-01T05:30:00.000Z",
    );
    // Neither just after the first occurrence nor during the repeated hour does it fire again.
    expect(next({ ...zone, time: "01:30" }, "2026-11-01T05:30:00.000Z")).toBe(
      "2026-11-02T06:30:00.000Z",
    );
    expect(next({ ...zone, time: "01:30" }, "2026-11-01T06:15:00.000Z")).toBe(
      "2026-11-02T06:30:00.000Z",
    );
    expect(next({ ...zone, time: "00:59" }, "2026-10-31T12:00:00.000Z")).toBe(
      "2026-11-01T04:59:00.000Z",
    );
    expect(next({ ...zone, time: "02:00" }, "2026-10-31T12:00:00.000Z")).toBe(
      "2026-11-01T07:00:00.000Z",
    );
  });

  it("handles both of Europe/London's transitions", () => {
    const zone = { timeZone: "Europe/London" };
    // 2026-03-29: 01:00 GMT jumps to 02:00 BST at 01:00 UTC.
    expect(next({ ...zone, time: "01:30" }, "2026-03-28T12:00:00.000Z")).toBe(
      "2026-03-29T01:00:00.000Z",
    );
    expect(next({ ...zone, time: "09:00" }, "2026-03-28T12:00:00.000Z")).toBe(
      "2026-03-29T08:00:00.000Z",
    );
    // 2026-10-25: 02:00 BST falls back to 01:00 GMT at 01:00 UTC.
    expect(next({ ...zone, time: "01:30" }, "2026-10-24T12:00:00.000Z")).toBe(
      "2026-10-25T00:30:00.000Z",
    );
    expect(next({ ...zone, time: "01:30" }, "2026-10-25T00:30:00.000Z")).toBe(
      "2026-10-26T01:30:00.000Z",
    );
  });

  it("handles a quarter-hour zone's transitions (Pacific/Chatham)", () => {
    const zone = { timeZone: "Pacific/Chatham" };
    // 2026-09-27: 02:45 +12:45 jumps to 03:45 +13:45 at 14:00 UTC the day before.
    expect(next({ ...zone, time: "03:00" }, "2026-09-26T00:00:00.000Z")).toBe(
      "2026-09-26T14:00:00.000Z",
    );
    // 2026-04-05: 03:45 +13:45 falls back to 02:45 +12:45; 03:00 fires at its first occurrence.
    expect(next({ ...zone, time: "03:00" }, "2026-04-04T00:00:00.000Z")).toBe(
      "2026-04-04T13:15:00.000Z",
    );
  });

  it("fires once per local day across a whole DST week", () => {
    const rule = { days: EVERY_DAY, time: "01:30", timeZone: "America/New_York" };
    const fired: string[] = [];
    let after = new Date("2026-10-30T12:00:00.000Z");
    for (let count = 0; count < 4; count += 1) {
      after = nextOccurrence(rule, after);
      fired.push(after.toISOString());
    }
    expect(fired).toEqual([
      "2026-10-31T05:30:00.000Z",
      "2026-11-01T05:30:00.000Z",
      "2026-11-02T06:30:00.000Z",
      "2026-11-03T06:30:00.000Z",
    ]);
  });

  it("needs at least one day", () => {
    expect(() => next({ days: [], time: "09:00" }, "2026-01-05T08:00:00.000Z")).toThrow();
  });
});

/** Monday 2026-03-02, 08:00 UTC. */
const T0 = "2026-03-02T08:00:00.000Z";
const INSTRUCTION = "Summarize my inbox.";

async function setup(options: { plan?: boolean; currentPeriodEnd?: Date; cmo?: boolean } = {}) {
  const repos = createMemoryRepos();
  let current = Date.parse(T0);
  await repos.users.create({
    id: "user-1",
    accountHash: "hash",
    createdAt: new Date(T0),
    backupConfirmedAt: null,
  });
  if (options.plan ?? true) {
    await seedEntitlement(repos, "user-1", { currentPeriodEnd: options.currentPeriodEnd });
  }
  for (const id of ["bot-1", "bot-2"]) {
    await repos.bots.create({
      id,
      userId: "user-1",
      name: "Testbot",
      description: "",
      character: "hush",
      ...(options.cmo && id === "bot-1" ? { templateId: "cmo" as const } : {}),
      createdAt: new Date(T0),
    });
  }
  const started: string[] = [];
  const deps = {
    repos,
    events: createBotEvents(repos.events),
    now: () => new Date(current),
    locks: createBotLocks(),
    executor: {
      start: (runId: string) => {
        started.push(runId);
      },
    },
  };
  return {
    repos,
    deps,
    started,
    at: (iso: string) => {
      current = Date.parse(iso);
    },
  };
}

const weekdays9am = {
  userId: "user-1",
  botId: "bot-1",
  instruction: INSTRUCTION,
  days: WEEKDAYS,
  time: "09:00",
  timeZone: "UTC",
};

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => {
      throw new Error("expected a rejection");
    },
    (error: unknown) => error,
  );
}

describe("createSchedule", () => {
  it("stores the days in week order, the canonical zone and the next occurrence", async () => {
    const { deps } = await setup();
    const schedule = await createSchedule(deps, {
      ...weekdays9am,
      days: ["fri", "mon"],
      timeZone: "europe/london",
    });
    expect(schedule).toEqual({
      id: expect.any(String),
      botId: "bot-1",
      instruction: INSTRUCTION,
      days: ["mon", "fri"],
      time: "09:00",
      timeZone: "Europe/London",
      enabled: true,
      nextRunAt: new Date("2026-03-02T09:00:00.000Z"),
      lastRunAt: null,
      lastOutcome: null,
      useComputer: true,
      freshStart: false,
      effort: "medium",
      createdAt: new Date(T0),
      updatedAt: new Date(T0),
    });
    expect(await listSchedules(deps, { userId: "user-1", botId: "bot-1" })).toEqual([schedule]);
    expect(await listSchedules(deps, { userId: "user-1", botId: "bot-2" })).toEqual([]);
  });

  it("stores the chosen run options", async () => {
    const { deps } = await setup();
    const schedule = await createSchedule(deps, {
      ...weekdays9am,
      useComputer: false,
      freshStart: true,
      effort: "low",
    });
    expect(schedule).toMatchObject({ useComputer: false, freshStart: true, effort: "low" });
    expect(await deps.repos.schedules.findById("bot-1", schedule.id)).toEqual(schedule);
  });

  it("stores a disabled schedule without a next occurrence", async () => {
    const { deps } = await setup();
    const schedule = await createSchedule(deps, { ...weekdays9am, enabled: false });
    expect(schedule).toMatchObject({ enabled: false, nextRunAt: null });
  });

  it("stores the owner's model, never a slot, and leaves both off when not given", async () => {
    const { deps } = await setup();
    const plain = await createSchedule(deps, weekdays9am);
    expect(plain).not.toHaveProperty("model");
    expect(plain).not.toHaveProperty("slot");
    const picked = await createSchedule(deps, {
      ...weekdays9am,
      model: " example/fast ",
      // Only a template assigns slots; the owner's input drops it.
      ...({ slot: "measure" } as object),
    });
    expect(picked.model).toBe("example/fast");
    expect(picked).not.toHaveProperty("slot");
    expect(await deps.repos.schedules.findById("bot-1", picked.id)).toEqual(picked);
  });

  it("checks ownership, then the plan, and stores nothing when refused", async () => {
    const { repos, deps } = await setup({ plan: false });
    expect(
      await rejection(createSchedule(deps, { ...weekdays9am, userId: "user-2" })),
    ).toBeInstanceOf(BotNotFoundError);
    expect(
      await rejection(createSchedule(deps, { ...weekdays9am, botId: "missing" })),
    ).toBeInstanceOf(BotNotFoundError);
    const refused = await rejection(createSchedule(deps, weekdays9am));
    expect(refused).toBeInstanceOf(SubscriptionRequiredError);
    expect((refused as SubscriptionRequiredError).reason).toBe("no_team");
    expect(await repos.schedules.listByBot("bot-1")).toEqual([]);
    await expect(listSchedules(deps, { userId: "user-2", botId: "bot-1" })).rejects.toBeInstanceOf(
      BotNotFoundError,
    );
  });

  it("requires a subscription before storing a schedule", async () => {
    const { repos, deps } = await setup({ plan: false });
    await repos.teams.create({
      id: "t1",
      ownerId: "user-1",
      name: "Blind Spot",
      createdAt: new Date(T0),
    });
    await expect(createSchedule(deps, weekdays9am)).rejects.toMatchObject({
      reason: "no_subscription",
    });
    expect(await repos.schedules.listByBot("bot-1")).toEqual([]);
  });

  it("caps a bot's schedules, counted and inserted in one step", async () => {
    const { repos, deps } = await setup();
    const results = await Promise.allSettled(
      Array.from({ length: SCHEDULES_PER_BOT_MAX + 2 }, () => createSchedule(deps, weekdays9am)),
    );
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(
      SCHEDULES_PER_BOT_MAX,
    );
    const refused = results.flatMap((result) =>
      result.status === "rejected" ? [result.reason] : [],
    );
    expect(refused).toHaveLength(2);
    for (const error of refused) {
      expect(error).toBeInstanceOf(LimitReachedError);
      expect((error as LimitReachedError).limit).toBe("schedules");
    }
    expect(await repos.schedules.listByBot("bot-1")).toHaveLength(SCHEDULES_PER_BOT_MAX);
    // The cap is per bot.
    await expect(createSchedule(deps, { ...weekdays9am, botId: "bot-2" })).resolves.toBeDefined();
  });
});

describe("updateSchedule", () => {
  const target = { userId: "user-1", botId: "bot-1" };

  it("keeps the next occurrence when only the instruction changes", async () => {
    const { deps, at } = await setup();
    const created = await createSchedule(deps, weekdays9am);
    at("2026-03-02T08:30:00.000Z");
    const updated = await updateSchedule(deps, {
      ...target,
      scheduleId: created.id,
      instruction: "  Plan the week.  ",
    });
    expect(updated).toEqual({
      ...created,
      instruction: "Plan the week.",
      updatedAt: new Date("2026-03-02T08:30:00.000Z"),
    });
    expect(await deps.repos.schedules.findById("bot-1", created.id)).toEqual(updated);
  });

  it("changes only the run options it is given, keeping the next occurrence", async () => {
    const { deps } = await setup();
    const created = await createSchedule(deps, weekdays9am);
    const scheduleId = created.id;
    const heavy = await updateSchedule(deps, { ...target, scheduleId, effort: "high" });
    expect(heavy).toMatchObject({ ...SCHEDULE_OPTION_DEFAULTS, effort: "high" });
    const unattached = await updateSchedule(deps, {
      ...target,
      scheduleId,
      useComputer: false,
      freshStart: true,
    });
    expect(unattached).toMatchObject({ useComputer: false, freshStart: true, effort: "high" });
    expect(unattached.nextRunAt).toEqual(created.nextRunAt);
    expect(await deps.repos.schedules.findById("bot-1", scheduleId)).toEqual(unattached);
  });

  it("recomputes the next occurrence from now when the recurrence changes", async () => {
    const { deps, at } = await setup();
    const { id } = await createSchedule(deps, weekdays9am);
    at("2026-03-02T10:00:00.000Z");
    const scheduleId = id;
    expect(
      (await updateSchedule(deps, { ...target, scheduleId, time: "18:30" })).nextRunAt,
    ).toEqual(new Date("2026-03-02T18:30:00.000Z"));
    const saturday = await updateSchedule(deps, { ...target, scheduleId, days: ["sat"] });
    expect(saturday.days).toEqual(["sat"]);
    expect(saturday.nextRunAt).toEqual(new Date("2026-03-07T18:30:00.000Z"));
    const kolkata = await updateSchedule(deps, { ...target, scheduleId, timeZone: "Asia/Kolkata" });
    expect(kolkata.nextRunAt).toEqual(new Date("2026-03-07T13:00:00.000Z"));
  });

  it("clears the next occurrence while off and recomputes it from now when back on", async () => {
    const { deps, at } = await setup();
    const { id: scheduleId } = await createSchedule(deps, weekdays9am);
    const off = await updateSchedule(deps, { ...target, scheduleId, enabled: false });
    expect(off.nextRunAt).toBeNull();
    // Tuesday, past 09:00: the next weekday slot is Wednesday's.
    at("2026-03-03T10:00:00.000Z");
    const on = await updateSchedule(deps, { ...target, scheduleId, enabled: true });
    expect(on.nextRunAt).toEqual(new Date("2026-03-04T09:00:00.000Z"));
  });

  it("gates only results that are on", async () => {
    const END = new Date("2026-03-02T08:30:00.000Z");
    const { deps, at } = await setup({ currentPeriodEnd: END });
    const { id: scheduleId } = await createSchedule(deps, weekdays9am);
    at(END.toISOString());
    const expired = async (promise: Promise<unknown>) => {
      const error = await rejection(promise);
      expect(error).toBeInstanceOf(SubscriptionRequiredError);
      expect((error as SubscriptionRequiredError).reason).toBe("expired");
    };
    await expired(updateSchedule(deps, { ...target, scheduleId, instruction: "Plan the week." }));
    const off = await updateSchedule(deps, { ...target, scheduleId, enabled: false });
    expect(off.enabled).toBe(false);
    await expect(
      updateSchedule(deps, { ...target, scheduleId, time: "07:00" }),
    ).resolves.toMatchObject({ time: "07:00", nextRunAt: null });
    await expired(updateSchedule(deps, { ...target, scheduleId, enabled: true }));
    expect((await deps.repos.schedules.findById("bot-1", scheduleId))?.enabled).toBe(false);
  });

  it("sets, keeps and clears the model, and never touches a template's slot", async () => {
    const { deps } = await setup();
    const created = await createSchedule(deps, { ...weekdays9am, model: "example/fast" });
    const scheduleId = created.id;
    const kept = await updateSchedule(deps, { ...target, scheduleId, effort: "low" });
    expect(kept.model).toBe("example/fast");
    const changed = await updateSchedule(deps, { ...target, scheduleId, model: "example/deep" });
    expect(changed.model).toBe("example/deep");
    const cleared = await updateSchedule(deps, { ...target, scheduleId, model: null });
    expect(cleared).not.toHaveProperty("model");
    expect(await deps.repos.schedules.findById("bot-1", scheduleId)).toEqual(cleared);

    await deps.repos.schedules.update({ ...cleared, slot: "measure" });
    const slotted = await updateSchedule(deps, {
      ...target,
      scheduleId,
      instruction: "Owner's words.",
      ...({ slot: "content" } as object),
    });
    expect(slotted).toMatchObject({ slot: "measure", instruction: "Owner's words." });
  });

  it("treats another bot's schedule as not found", async () => {
    const { deps } = await setup();
    const { id: scheduleId } = await createSchedule(deps, weekdays9am);
    expect(
      await rejection(
        updateSchedule(deps, { ...target, botId: "bot-2", scheduleId, time: "07:00" }),
      ),
    ).toBeInstanceOf(ScheduleNotFoundError);
    expect(
      await rejection(updateSchedule(deps, { ...target, scheduleId: "missing", time: "07:00" })),
    ).toBeInstanceOf(ScheduleNotFoundError);
    expect(
      await rejection(updateSchedule(deps, { ...target, userId: "user-2", scheduleId })),
    ).toBeInstanceOf(BotNotFoundError);
    expect((await deps.repos.schedules.findById("bot-1", scheduleId))?.time).toBe("09:00");
  });
});

describe("deleteSchedule", () => {
  it("deletes idempotently and only through its own bot", async () => {
    const { deps } = await setup();
    const { id: scheduleId } = await createSchedule(deps, weekdays9am);
    await deleteSchedule(deps, { userId: "user-1", botId: "bot-2", scheduleId });
    expect(await deps.repos.schedules.findById("bot-1", scheduleId)).not.toBeNull();
    await expect(
      deleteSchedule(deps, { userId: "user-2", botId: "bot-1", scheduleId }),
    ).rejects.toBeInstanceOf(BotNotFoundError);
    await deleteSchedule(deps, { userId: "user-1", botId: "bot-1", scheduleId });
    await deleteSchedule(deps, { userId: "user-1", botId: "bot-1", scheduleId });
    expect(await deps.repos.schedules.listByBot("bot-1")).toEqual([]);
  });

  it("refuses to delete a template's slot schedule", async () => {
    const { deps } = await setup();
    const created = await createSchedule(deps, weekdays9am);
    await deps.repos.schedules.update({ ...created, slot: "measure" });
    await expect(
      deleteSchedule(deps, { userId: "user-1", botId: "bot-1", scheduleId: created.id }),
    ).rejects.toBeInstanceOf(SlotScheduleError);
    expect(await deps.repos.schedules.listByBot("bot-1")).toHaveLength(1);
  });
});

describe("upsertCmoSlotSchedules", () => {
  const target = { userId: "user-1", botId: "bot-1" };
  const slotOf = (schedules: Schedule[], id: string) =>
    schedules.find((schedule) => schedule.slot === id) as Schedule;

  it("creates the five slots once, on for the enabled skills and Measure, at the owner's offset", async () => {
    const { deps } = await setup();
    const first = await upsertCmoSlotSchedules(deps, {
      ...target,
      enabledSkills: ["reddit", "x"],
      timeZone: "europe/london",
    });
    expect(first.map((schedule) => schedule.slot)).toEqual(
      CMO_SLOTS.filter((slot) => !slot.browserExecution).map((slot) => slot.id),
    );
    expect(first.map((schedule) => schedule.enabled)).toEqual([true, false, true, true, false]);
    const offset = slotMinuteOffset("user-1");
    for (const slot of CMO_SLOTS.filter((slot) => !slot.browserExecution)) {
      const schedule = slotOf(first, slot.id);
      expect(schedule).toMatchObject({
        botId: "bot-1",
        instruction: slotInstruction(slot, ["reddit", "x"]),
        days: [...slot.days],
        time: slotTime(slot, "user-1"),
        timeZone: "Europe/London",
        useComputer: slot.useComputer,
        freshStart: true,
        effort: slot.effort,
        lastRunAt: null,
        lastOutcome: null,
      });
      expect(Number(schedule.time.slice(3)) % 60).toBe((Number(slot.time.slice(3)) + offset) % 60);
      expect(schedule.nextRunAt === null).toBe(!schedule.enabled);
      expect(schedule).not.toHaveProperty("model");
    }
    expect(slotOf(first, "measure").instruction).toContain("site_snapshot");
    expect(slotOf(first, "communities").instruction).toContain("reddit");
    expect(slotOf(first, "communities").instruction).not.toContain("hacker_news it");
    expect(slotOf(first, "search").instruction).toContain("end the run");
    // Stored as given; the list orders by id, so compare by slot.
    const stored = await listSchedules(deps, target);
    expect(
      CMO_SLOTS.filter((slot) => !slot.browserExecution).map((slot) => slotOf(stored, slot.id)),
    ).toEqual(first);

    // A second confirmation refreshes in place: same ids, a deselected channel's slot goes quiet.
    // The owner's model and effort on a slot survive the new plan.
    await deps.repos.schedules.update({
      ...slotOf(first, "social"),
      model: "example/fast",
      effort: "high",
    });
    const second = await upsertCmoSlotSchedules(deps, {
      ...target,
      enabledSkills: ["articles"],
      timeZone: "Europe/London",
    });
    expect(second.map((schedule) => schedule.id)).toEqual(first.map((schedule) => schedule.id));
    expect(second.map((schedule) => schedule.enabled)).toEqual([true, false, false, false, true]);
    expect(slotOf(second, "social")).toMatchObject({
      enabled: false,
      nextRunAt: null,
      model: "example/fast",
      effort: "high",
    });
    expect(slotOf(second, "content")).toMatchObject({
      enabled: true,
      nextRunAt: expect.any(Date),
      instruction: slotInstruction(CMO_SLOTS[4]!, ["articles"]),
    });
    expect(slotOf(second, "measure").nextRunAt).toEqual(slotOf(first, "measure").nextRunAt);
    expect(await listSchedules(deps, target)).toHaveLength(5);
  });

  it("falls back to UTC for a missing or invalid zone", async () => {
    const { deps } = await setup();
    const none = await upsertCmoSlotSchedules(deps, { ...target, enabledSkills: [] });
    expect(new Set(none.map((schedule) => schedule.timeZone))).toEqual(new Set(["UTC"]));
    const bad = await upsertCmoSlotSchedules(deps, {
      ...target,
      enabledSkills: [],
      timeZone: "Mars/Olympus",
    });
    expect(new Set(bad.map((schedule) => schedule.timeZone))).toEqual(new Set(["UTC"]));
  });

  it("initial setup returns existing slots unchanged instead of refreshing owner choices", async () => {
    const { deps } = await setup();
    await upsertCmoSlotSchedules(deps, { ...target, enabledSkills: ["x"], timeZone: "UTC" });
    const all = await listSchedules(deps, target);
    const social = slotOf(all, "social");
    await updateSchedule(deps, {
      ...target,
      scheduleId: social.id,
      enabled: false,
      instruction: "The owner's saved task.",
      days: ["sun"],
      time: "16:45",
      timeZone: "Asia/Tokyo",
      freshStart: false,
      useComputer: false,
      effort: "high",
      model: "example/owner-model",
    });
    const before = await listSchedules(deps, target);
    const update = vi.spyOn(deps.repos.schedules, "update");
    const create = vi.spyOn(deps.repos.schedules, "create");
    const after = await upsertCmoSlotSchedules(deps, {
      ...target,
      enabledSkills: ["x", "reddit"],
      timeZone: "Europe/London",
      preserveExisting: true,
    });
    expect(after.map((schedule) => [schedule.slot, schedule.enabled])).toEqual([
      ["measure", true],
      ["search", false],
      ["communities", false],
      ["social", false],
      ["content", false],
    ]);
    expect(await listSchedules(deps, target)).toEqual(before);
    expect(update).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it("checks ownership and the plan, and keeps slots outside the owner's schedule cap", async () => {
    const { deps } = await setup();
    await expect(
      upsertCmoSlotSchedules(deps, { userId: "user-2", botId: "bot-1", enabledSkills: [] }),
    ).rejects.toBeInstanceOf(BotNotFoundError);
    // The owner's cap is the owner's: a full owner leaves room for the five slots.
    for (let index = 0; index < SCHEDULES_PER_BOT_MAX; index += 1) {
      await createSchedule(deps, weekdays9am);
    }
    await expect(createSchedule(deps, weekdays9am)).rejects.toBeInstanceOf(LimitReachedError);
    const slots = await upsertCmoSlotSchedules(deps, { ...target, enabledSkills: [] });
    expect(slots).toHaveLength(5);
    expect(await deps.repos.schedules.listByBot("bot-1")).toHaveLength(SCHEDULES_PER_BOT_MAX + 5);
    // Slots never eat the owner's room either.
    await expect(createSchedule(deps, weekdays9am)).rejects.toBeInstanceOf(LimitReachedError);

    const unpaid = await setup({ plan: false });
    await expect(
      upsertCmoSlotSchedules(unpaid.deps, { ...target, enabledSkills: ["x"] }),
    ).rejects.toBeInstanceOf(SubscriptionRequiredError);
    expect(await unpaid.deps.repos.schedules.listByBot("bot-1")).toEqual([]);
  });
});

describe("claimForRunNow", () => {
  const target = { userId: "user-1", botId: "bot-1" };

  it("queues the instruction as a scheduled message and leaves the next occurrence alone", async () => {
    const { repos, deps, started, at } = await setup();
    const schedule = await createSchedule(deps, { ...weekdays9am, enabled: false });
    at("2026-03-02T08:30:00.000Z");
    const claimed = await claimForRunNow(deps, { ...target, scheduleId: schedule.id });
    expect(claimed).toEqual({ runId: expect.any(String) });
    const [message] = await repos.messages.listByBot("bot-1");
    expect(message).toMatchObject({
      role: "user",
      runId: claimed?.runId,
      scheduleId: schedule.id,
      blocks: [{ kind: "text", text: INSTRUCTION }],
    });
    expect(message?.clientNonce?.length).toBeLessThanOrEqual(64);
    expect((await repos.runs.findById(claimed!.runId))?.status).toBe("queued");
    expect(await repos.schedules.findById("bot-1", schedule.id)).toEqual({
      ...schedule,
      lastRunAt: new Date("2026-03-02T08:30:00.000Z"),
      lastOutcome: "ran",
      updatedAt: new Date("2026-03-02T08:30:00.000Z"),
    });
    // The claim is the caller's to start.
    expect(started).toEqual([]);
  });

  it("returns null while the bot is busy and runs again once it is free", async () => {
    const { repos, deps, at } = await setup();
    const schedule = await createSchedule(deps, weekdays9am);
    const first = await claimForRunNow(deps, { ...target, scheduleId: schedule.id });
    expect(await claimForRunNow(deps, { ...target, scheduleId: schedule.id })).toBeNull();
    expect(await repos.messages.listByBot("bot-1")).toHaveLength(1);
    const run = (await repos.runs.findById(first!.runId))!;
    await repos.runs.update({ ...run, status: "done" });
    at("2026-03-02T08:00:01.000Z");
    const second = await claimForRunNow(deps, { ...target, scheduleId: schedule.id });
    expect(second?.runId).not.toBe(first?.runId);
    expect(await repos.messages.listByBot("bot-1")).toHaveLength(2);
  });

  it("checks ownership, the schedule and the plan", async () => {
    const { deps } = await setup();
    const schedule = await createSchedule(deps, weekdays9am);
    await expect(
      claimForRunNow(deps, { userId: "user-2", botId: "bot-1", scheduleId: schedule.id }),
    ).rejects.toBeInstanceOf(BotNotFoundError);
    await expect(
      claimForRunNow(deps, { ...target, botId: "bot-2", scheduleId: schedule.id }),
    ).rejects.toBeInstanceOf(ScheduleNotFoundError);
    const unpaid = await setup({ plan: false });
    await unpaid.repos.schedules.create({ ...schedule, id: "unpaid" });
    await expect(
      claimForRunNow(unpaid.deps, { ...target, scheduleId: "unpaid" }),
    ).rejects.toBeInstanceOf(SubscriptionRequiredError);
    expect(await unpaid.repos.messages.listByBot("bot-1")).toEqual([]);
  });

  it("takes the run lock only after letting go of the schedules lock", async () => {
    // A confirmed plan upserts the slots (schedules lock) from inside its send
    // (run lock); a run-now nesting the two the other way round would wait for good.
    const { repos, deps } = await setup();
    const schedule = await createSchedule(deps, weekdays9am);
    const inner = deps.locks;
    const held: string[] = [];
    const nested: string[] = [];
    const locks: BotLocks = {
      withLock: (key, work) =>
        inner.withLock(key, async () => {
          for (const outer of held) nested.push(`${outer} > ${key}`);
          held.push(key);
          try {
            return await work();
          } finally {
            held.splice(held.lastIndexOf(key), 1);
          }
        }),
    };
    const claimed = await claimForRunNow(
      { ...deps, locks },
      { ...target, scheduleId: schedule.id },
    );
    expect(claimed).toEqual({ runId: expect.any(String) });
    expect(nested).toEqual([]);
    expect(held).toEqual([]);
    expect(await repos.messages.listByBot("bot-1")).toHaveLength(1);
  });

  it("completes beside a decision that holds the run lock and then takes the schedules lock", async () => {
    const { deps } = await setup();
    const schedule = await createSchedule(deps, weekdays9am);
    const inner = deps.locks;
    let open = (): void => {};
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    // The decision keeps the run lock until the run-now asks for it.
    const locks: BotLocks = {
      withLock: (key, work) => {
        if (key === "bot-1") open();
        return inner.withLock(key, work);
      },
    };
    const decision = inner.withLock("bot-1", async () => {
      await gate;
      return upsertCmoSlotSchedules({ ...deps, locks }, { ...target, enabledSkills: [] });
    });
    const claimed = await claimForRunNow(
      { ...deps, locks },
      { ...target, scheduleId: schedule.id },
    );
    expect(claimed).toEqual({ runId: expect.any(String) });
    expect(await decision).toHaveLength(CMO_SLOTS.filter((slot) => !slot.browserExecution).length);
    expect(await listSchedules(deps, target)).toHaveLength(
      CMO_SLOTS.filter((slot) => !slot.browserExecution).length + 1,
    );
  });
});

describe("fireDueSchedules", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const due = "2026-03-02T09:00:00.000Z";
  const tomorrow = new Date("2026-03-03T09:00:00.000Z");

  async function stored(repos: ReturnType<typeof createMemoryRepos>, id: string) {
    return (await repos.schedules.findById("bot-1", id)) as Schedule;
  }

  it("advances paused CMO occurrences without firing and resumes only enabled schedules", async () => {
    const { repos, deps, at, started } = await setup({ cmo: true });
    const on = await createSchedule(deps, weekdays9am);
    const off = await createSchedule(deps, { ...weekdays9am, enabled: false });
    const owner = { userId: "user-1", botId: "bot-1" };
    await pauseAutopilot(deps, { ...owner, work: "all" });
    at(due);
    await fireDueSchedules(deps);
    expect(started).toEqual([]);
    expect(await repos.messages.listByBot("bot-1")).toEqual([]);
    expect(await stored(repos, on.id)).toMatchObject({
      enabled: true,
      nextRunAt: tomorrow,
      lastRunAt: null,
    });
    expect(await claimForRunNow(deps, { ...owner, scheduleId: on.id })).toBeNull();
    await resumeAutopilot(deps, { ...owner, work: "all" });
    expect((await stored(repos, off.id)).enabled).toBe(false);
    at(tomorrow.toISOString());
    await fireDueSchedules(deps);
    expect(started).toHaveLength(1);
  });

  it("runs a slot an older template wrote as the template now writes it, keeping its plan's skills", async () => {
    const { repos, deps, at } = await setup();
    const [, , , social] = await upsertCmoSlotSchedules(deps, {
      userId: "user-1",
      botId: "bot-1",
      enabledSkills: ["x"],
      timeZone: "UTC",
    });
    const slot = findCmoSlot("social")!;
    // As the previous template wrote it: page proposals and a low effort.
    const old =
      "Slot Social. First read the Product brief's ## Summary and the Voice page. Read ## Changed since last run on Social; if it is empty and items_list shows no reply items, end the run. Otherwise, for each of x in turn: skill_read it and follow its daily routine. Claim saved, sent or published only after a tool confirmed it.";
    await repos.schedules.update({ ...social!, instruction: old, effort: "low" });
    expect(refreshedSlotFields({ slot: "social", instruction: old, effort: "low" })).toEqual({
      instruction: slotInstruction(slot, ["x"]),
      effort: "medium",
    });
    at(social!.nextRunAt!.toISOString());
    await fireDueSchedules(deps);
    const [message] = await repos.messages.listByBot("bot-1");
    expect(message?.blocks).toEqual([{ kind: "text", text: slotInstruction(slot, ["x"]) }]);
    expect(await stored(repos, social!.id)).toMatchObject({
      instruction: slotInstruction(slot, ["x"]),
      effort: "medium",
    });
    // Current slots, an owner's effort on one, and owners' own schedules are left alone.
    expect(
      refreshedSlotFields({
        slot: "social",
        instruction: slotInstruction(slot, ["x"]),
        effort: "high",
      }),
    ).toBeNull();
    expect(refreshedSlotFields({ instruction: "Post daily.", effort: "low" })).toBeNull();
    expect(
      refreshedSlotFields({ slot: "social", instruction: "My own words.", effort: "low" }),
    ).toBeNull();
  });

  it("refuses to edit a browser slot's instruction, and lets its time and effort change", async () => {
    const { deps, repos } = await setup({ cmo: true });
    const [growth] = (
      await upsertCmoSlotSchedules(deps, {
        userId: "user-1",
        botId: "bot-1",
        enabledSkills: ["social_growth"],
        timeZone: "UTC",
        browserChannels: ["x"],
      })
    ).filter((schedule) => schedule.slot === "growth");
    await expect(
      updateSchedule(deps, {
        userId: "user-1",
        botId: "bot-1",
        scheduleId: growth!.id,
        instruction: "Post everywhere.",
      }),
    ).rejects.toBeInstanceOf(SlotScheduleError);
    const moved = await updateSchedule(deps, {
      userId: "user-1",
      botId: "bot-1",
      scheduleId: growth!.id,
      time: "11:30",
      effort: "medium",
    });
    expect(moved).toMatchObject({
      time: "11:30",
      effort: "medium",
      instruction: growth!.instruction,
    });
    expect((await repos.schedules.findById("bot-1", growth!.id))?.instruction).toBe(
      growth!.instruction,
    );
  });

  it("upgrades a browser slot's prior wording for the same platforms, and leaves any other text alone", () => {
    const growth = findCmoSlot("growth")!;
    const prior = priorBrowserSlotInstruction(growth, ["x", "threads"]);
    expect(refreshedSlotFields({ slot: "growth", instruction: prior, effort: "high" })).toEqual({
      instruction: slotInstruction(growth, [], ["x", "threads"]),
      effort: "high",
    });
    // Current text, an owner's own words, and a slot that authorizes nothing stay as they are.
    expect(
      refreshedSlotFields({
        slot: "growth",
        instruction: slotInstruction(growth, [], ["x", "threads"]),
        effort: "high",
      }),
    ).toBeNull();
    expect(
      refreshedSlotFields({
        slot: "engagement",
        instruction: `${prior} Also post twice.`,
        effort: "high",
      }),
    ).toBeNull();
    expect(
      refreshedSlotFields({
        slot: "growth",
        instruction: slotInstruction(growth, ["social_growth"]),
        effort: "high",
      }),
    ).toBeNull();
  });

  it("keeps the owner's effort on a digest-era slot through a wording change, and upgrades an older one's", async () => {
    const social = findCmoSlot("social")!;
    const current = slotInstruction(social, ["x"]);
    // A later template rewords a slot written in the digest era: the owner chose high.
    const reworded = current.replace("never present a card", "never present any card");
    expect(reworded).not.toBe(current);
    expect(refreshedSlotFields({ slot: "social", instruction: reworded, effort: "high" })).toEqual({
      instruction: current,
      effort: "high",
    });
    // Measure's digest-era words are its site snapshot.
    const measure = findCmoSlot("measure")!;
    const measureNow = slotInstruction(measure, []);
    expect(measureNow).toContain("site_snapshot");
    const measureReworded = measureNow.replace("do not present cards", "present no cards");
    expect(measureReworded).not.toBe(measureNow);
    expect(
      refreshedSlotFields({ slot: "measure", instruction: measureReworded, effort: "medium" }),
    ).toEqual({ instruction: measureNow, effort: "medium" });
    // Before the digest era: the template's effort comes with its words.
    const measureOld =
      "Slot Measure. Call items_list for published items and note what shipped on the Results page.";
    expect(
      refreshedSlotFields({ slot: "measure", instruction: measureOld, effort: "high" }),
    ).toEqual({ instruction: measureNow, effort: measure.effort });

    // A due run keeps the owner's effort while it takes the new words.
    const { repos, deps, at } = await setup();
    const [, , , slotted] = await upsertCmoSlotSchedules(deps, {
      userId: "user-1",
      botId: "bot-1",
      enabledSkills: ["x"],
      timeZone: "UTC",
    });
    await repos.schedules.update({ ...slotted!, instruction: reworded, effort: "high" });
    at(slotted!.nextRunAt!.toISOString());
    await fireDueSchedules(deps);
    expect(await stored(repos, slotted!.id)).toMatchObject({
      instruction: current,
      effort: "high",
    });
  });

  it("fires a due occurrence once, as a scheduled message in the bot's chat", async () => {
    const consoleSpies = (["log", "info", "warn", "error", "debug"] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation(() => {}),
    );
    const { repos, deps, started, at } = await setup();
    const schedule = await createSchedule(deps, weekdays9am);
    at(due);
    await fireDueSchedules(deps);

    const [message] = await repos.messages.listByBot("bot-1");
    expect(message).toMatchObject({
      role: "user",
      blocks: [{ kind: "text", text: INSTRUCTION }],
      scheduleId: schedule.id,
      clientNonce: `sched:${schedule.id}:${Date.parse(due)}`,
    });
    expect(message?.clientNonce?.length).toBeLessThanOrEqual(64);
    expect(started).toEqual([message?.runId]);
    expect((await repos.runs.findById(message!.runId!))?.status).toBe("queued");
    const [event] = await repos.events.listSince("bot-1", 0);
    expect(event).toMatchObject({
      type: "message.created",
      message: { id: message?.id, scheduleId: schedule.id },
    });
    expect(await stored(repos, schedule.id)).toEqual({
      ...schedule,
      nextRunAt: tomorrow,
      lastRunAt: new Date(due),
      lastOutcome: "ran",
      updatedAt: new Date(due),
    });

    // Another tick at the same moment finds nothing due.
    await fireDueSchedules(deps);
    expect(await repos.messages.listByBot("bot-1")).toHaveLength(1);
    expect(started).toHaveLength(1);
    for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
  });

  it("leaves schedules alone before they are due and while they are off", async () => {
    const { repos, deps, started, at } = await setup();
    const early = await createSchedule(deps, weekdays9am);
    const off = await createSchedule(deps, { ...weekdays9am, enabled: false });
    at("2026-03-02T08:59:59.999Z");
    await fireDueSchedules(deps);
    expect(started).toEqual([]);
    expect(await stored(repos, early.id)).toEqual(early);
    at(due);
    await fireDueSchedules(deps);
    expect(started).toHaveLength(1);
    expect(await stored(repos, off.id)).toEqual(off);
  });

  it("runs an occurrence up to an hour late and records a later one as missed", async () => {
    const { repos, deps, started, at } = await setup();
    const schedule = await createSchedule(deps, weekdays9am);
    at(new Date(Date.parse(due) + MISSED_GRACE_MS).toISOString());
    await fireDueSchedules(deps);
    expect(started).toHaveLength(1);
    expect((await stored(repos, schedule.id)).lastOutcome).toBe("ran");

    // Tomorrow's occurrence, a millisecond past the grace.
    const late = new Date(tomorrow.getTime() + MISSED_GRACE_MS + 1);
    await repos.runs.update({
      ...(await repos.runs.findById(started[0]!))!,
      status: "done",
    });
    at(late.toISOString());
    await fireDueSchedules(deps);
    expect(started).toHaveLength(1);
    expect(await repos.messages.listByBot("bot-1")).toHaveLength(1);
    expect(await stored(repos, schedule.id)).toMatchObject({
      nextRunAt: new Date("2026-03-04T09:00:00.000Z"),
      lastRunAt: late,
      lastOutcome: "missed",
    });
  });

  it("retries a busy bot for a while, then skips the occurrence", async () => {
    const { repos, deps, started, at } = await setup();
    const schedule = await createSchedule(deps, weekdays9am);
    await sendMessage(deps, { userId: "user-1", botId: "bot-1", text: "hi", clientNonce: "n1" });
    at(due);
    await fireDueSchedules(deps);
    at(new Date(Date.parse(due) + BUSY_RETRY_MS).toISOString());
    await fireDueSchedules(deps);
    expect(await stored(repos, schedule.id)).toEqual(schedule);

    const skippedAt = new Date(Date.parse(due) + BUSY_RETRY_MS + 1);
    at(skippedAt.toISOString());
    await fireDueSchedules(deps);
    expect(started).toEqual([]);
    expect(await repos.messages.listByBot("bot-1")).toHaveLength(1);
    expect(await stored(repos, schedule.id)).toMatchObject({
      nextRunAt: tomorrow,
      lastRunAt: skippedAt,
      lastOutcome: "busy",
    });
  });

  it("runs a busy bot's occurrence once it frees up within the window", async () => {
    const { repos, deps, started, at } = await setup();
    const schedule = await createSchedule(deps, weekdays9am);
    const { runId } = await sendMessage(deps, {
      userId: "user-1",
      botId: "bot-1",
      text: "hi",
      clientNonce: "n1",
    });
    at(due);
    await fireDueSchedules(deps);
    expect(started).toEqual([]);
    await repos.runs.update({ ...(await repos.runs.findById(runId))!, status: "done" });
    at("2026-03-02T09:05:00.000Z");
    await fireDueSchedules(deps);
    expect(started).toHaveLength(1);
    const messages = await repos.messages.listByBot("bot-1");
    expect(messages.at(-1)).toMatchObject({
      scheduleId: schedule.id,
      // The nonce names the occurrence, not the moment it fired.
      clientNonce: `sched:${schedule.id}:${Date.parse(due)}`,
    });
  });

  it("records a lapsed plan as needs_plan without running", async () => {
    const { repos, deps, started, at } = await setup({
      currentPeriodEnd: new Date("2026-03-02T08:30:00.000Z"),
    });
    const schedule = await createSchedule(deps, weekdays9am);
    at(due);
    await fireDueSchedules(deps);
    expect(started).toEqual([]);
    expect(await repos.messages.listByBot("bot-1")).toEqual([]);
    expect(await repos.runs.findLatestByBot("bot-1")).toBeNull();
    expect(await stored(repos, schedule.id)).toMatchObject({
      nextRunAt: tomorrow,
      lastRunAt: new Date(due),
      lastOutcome: "needs_plan",
    });
  });

  it("does not fire a container schedule after its subscription expires", async () => {
    const { repos, deps, started, at } = await setup({
      currentPeriodEnd: new Date("2026-03-02T08:30:00.000Z"),
    });
    const schedule = await createSchedule(deps, weekdays9am);
    at(due);
    await fireDueSchedules(deps);
    expect(started).toEqual([]);
    expect(await repos.messages.listByBot("bot-1")).toEqual([]);
    expect(await repos.runs.findLatestByBot("bot-1")).toBeNull();
    expect((await stored(repos, schedule.id)).lastOutcome).toBe("needs_plan");
  });

  it("replays instead of duplicating when an occurrence is fired twice", async () => {
    const { repos, deps, started, at } = await setup();
    const schedule = await createSchedule(deps, weekdays9am);
    at(due);
    await fireDueSchedules(deps);
    // Simulate a lost claim: the same occurrence is due again and the bot is idle.
    await repos.runs.update({ ...(await repos.runs.findById(started[0]!))!, status: "done" });
    await repos.schedules.update({
      ...(await stored(repos, schedule.id)),
      nextRunAt: new Date(due),
    });
    await fireDueSchedules(deps);
    expect(await repos.messages.listByBot("bot-1")).toHaveLength(1);
    expect(started).toEqual([started[0], started[0]]);
    expect(await stored(repos, schedule.id)).toMatchObject({
      nextRunAt: tomorrow,
      lastOutcome: "ran",
    });
  });

  it("skips an occurrence whose bot is gone", async () => {
    const { repos, deps, started, at } = await setup();
    await repos.schedules.create({
      id: "orphan",
      botId: "bot-gone",
      instruction: INSTRUCTION,
      days: WEEKDAYS,
      time: "09:00",
      timeZone: "UTC",
      enabled: true,
      nextRunAt: new Date(due),
      lastRunAt: null,
      lastOutcome: null,
      ...SCHEDULE_OPTION_DEFAULTS,
      createdAt: new Date(T0),
      updatedAt: new Date(T0),
    });
    at(due);
    await expect(fireDueSchedules(deps)).resolves.toBeUndefined();
    expect(started).toEqual([]);
    expect((await repos.schedules.findById("bot-gone", "orphan"))?.nextRunAt).toEqual(tomorrow);
  });

  describe("archived task sessions", () => {
    /** A task session of bot-1 with a weekday schedule of its own. */
    async function withTask() {
      const fixture = await setup();
      await fixture.repos.bots.create({
        id: "task-1",
        userId: "user-1",
        parentBotId: "bot-1",
        name: "Sample task",
        description: "",
        character: "hush",
        createdAt: new Date(T0),
      });
      const schedule = await createSchedule(fixture.deps, { ...weekdays9am, botId: "task-1" });
      const read = async () => (await fixture.repos.schedules.findById("task-1", schedule.id))!;
      return { ...fixture, schedule, read };
    }

    it("advances an archived task's occurrences without firing, and fires again after restore", async () => {
      const { repos, deps, started, at, schedule, read } = await withTask();
      await repos.bots.archive("task-1", new Date(T0));
      at(due);
      await fireDueSchedules(deps);
      expect(started).toEqual([]);
      expect(await repos.messages.listByBot("task-1")).toEqual([]);
      expect(await repos.runs.findLatestByBot("task-1")).toBeNull();
      // Shelved like paused work: the occurrence moves on, and nothing says it ran.
      expect(await read()).toEqual({ ...schedule, nextRunAt: tomorrow, updatedAt: new Date(due) });

      await repos.bots.restore("task-1");
      at(tomorrow.toISOString());
      await fireDueSchedules(deps);
      expect(started).toHaveLength(1);
      expect(await repos.messages.listByBot("task-1")).toMatchObject([
        { role: "user", scheduleId: schedule.id, runId: started[0] },
      ]);
      expect(await read()).toMatchObject({ lastRunAt: tomorrow, lastOutcome: "ran" });
    });

    it("Run now on an archived task is refused as archived and writes nothing", async () => {
      const { repos, deps, started, schedule, read } = await withTask();
      // A stray run that slipped in before the archive: the row still reads archived, not busy.
      const stray = {
        id: "stray",
        botId: "task-1",
        status: "queued" as const,
        createdAt: new Date(T0),
      };
      await repos.runs.create(stray);
      await repos.bots.archive("task-1", new Date(T0));
      const before = await read();
      await expect(
        claimForRunNow(deps, { userId: "user-1", botId: "task-1", scheduleId: schedule.id }),
      ).rejects.toBeInstanceOf(BotArchivedError);
      expect(started).toEqual([]);
      expect(await repos.messages.listByBot("task-1")).toEqual([]);
      expect(await repos.runs.findLatestByBot("task-1")).toEqual(stray);
      expect(await repos.events.listSince("task-1", 0)).toEqual([]);
      expect(await read()).toEqual(before);
    });

    it("an archive that lands after the claim records paused, never ran", async () => {
      const { repos, deps, started, at, read } = await withTask();
      const claim = repos.schedules.claim.bind(repos.schedules);
      vi.spyOn(repos.schedules, "claim").mockImplementationOnce(async (...args) => {
        const won = await claim(...args);
        await repos.bots.archive("task-1", new Date(due));
        return won;
      });
      at(due);
      await fireDueSchedules(deps);
      expect(started).toEqual([]);
      expect(await repos.messages.listByBot("task-1")).toEqual([]);
      expect(await repos.runs.findLatestByBot("task-1")).toBeNull();
      expect(await read()).toMatchObject({
        nextRunAt: tomorrow,
        lastRunAt: new Date(due),
        lastOutcome: "paused",
      });
    });
  });

  it("handles at most `limit` due schedules per call", async () => {
    const { repos, deps, started, at } = await setup();
    await createSchedule(deps, weekdays9am);
    await createSchedule(deps, { ...weekdays9am, botId: "bot-2" });
    at(due);
    await fireDueSchedules(deps, { limit: 1 });
    expect(started).toHaveLength(1);
    await fireDueSchedules(deps, { limit: 1 });
    expect(started).toHaveLength(2);
    expect(await repos.messages.listByBot("bot-1")).toHaveLength(1);
    expect(await repos.messages.listByBot("bot-2")).toHaveLength(1);
  });
});
