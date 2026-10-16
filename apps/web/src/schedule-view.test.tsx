import type { Bot, ModelOption, Schedule } from "@hush/contracts";
import { SCHEDULE_OPTION_DEFAULTS } from "@hush/contracts";
import { ORPCError } from "@orpc/client";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { deviceTimeZone, formatNextRun, zoneLabel } from "./lib/schedule-format";
import { setTimeZonePreference } from "./lib/time-zone";
import { ScheduleView } from "./ScheduleView";

const schedules = vi.hoisted(() => ({
  list: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  delete: vi.fn(),
  runNow: vi.fn(),
}));

vi.mock("./lib/rpc", () => ({ rpc: { schedules } }));

const BOT: Bot = {
  id: "test-bot",
  name: "Archive",
  description: "Keeps useful notes.",
  character: "lens",
  createdAt: "2026-01-01T00:00:00.000Z",
};

const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

// Fake ids and sample instructions only.
function schedule(overrides: Partial<Schedule> = {}): Schedule {
  return {
    id: "schedule-one",
    instruction: "Summarize the sample inbox.",
    days: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"],
    time: "09:00",
    timeZone: "Europe/London",
    enabled: true,
    nextRunAt: "2026-10-08T08:00:00.000Z",
    lastRunAt: null,
    lastOutcome: null,
    ...SCHEDULE_OPTION_DEFAULTS,
    createdAt: "2026-10-01T08:00:00.000Z",
    updatedAt: "2026-10-01T08:00:00.000Z",
    ...overrides,
  };
}

const WEEKDAYS = schedule({
  id: "schedule-weekdays",
  instruction: "Tidy the sample notes.",
  days: ["mon", "tue", "wed", "thu", "fri"],
  lastOutcome: "busy",
});
const WEEKLY = schedule({
  id: "schedule-weekly",
  instruction: "Plan the sample week.",
  days: ["mon"],
  time: "07:30",
  lastOutcome: "ran",
});
const CUSTOM = schedule({
  id: "schedule-custom",
  instruction: "Check the sample feed.",
  days: ["fri", "mon", "wed"],
  time: "07:30",
  lastOutcome: "needs_plan",
});
const OFF = schedule({
  id: "schedule-off",
  instruction: "Water the sample plants.",
  enabled: false,
  nextRunAt: null,
  lastOutcome: "missed",
});

function renderView(overrides: Partial<Parameters<typeof ScheduleView>[0]> = {}) {
  const props = { bot: BOT, locked: false, onPlans: vi.fn(), onCount: vi.fn(), ...overrides };
  render(() => <ScheduleView {...props} />);
  return props;
}

function rowOf(instruction: string) {
  const row = screen.getByRole("button", { name: instruction }).closest("tr");
  if (!row) throw new Error("no row");
  return within(row);
}

function dialogNamed(name: string) {
  return within(screen.getByRole("dialog", { name }));
}

beforeEach(() => {
  vi.resetAllMocks();
  schedules.list.mockResolvedValue({ schedules: [] });
});

afterEach(() => {
  vi.restoreAllMocks();
  setTimeZonePreference(null);
});

test("an empty schedule says so and reports no tasks", async () => {
  const { onCount } = renderView();

  expect(screen.getByRole("heading", { name: "Schedule" })).toBeTruthy();
  expect(await screen.findByText("No tasks yet.")).toBeTruthy();
  expect(schedules.list).toHaveBeenCalledWith({ botId: BOT.id });
  await waitFor(() => expect(onCount).toHaveBeenLastCalledWith(0));
  expect(screen.queryByRole("table")).toBeNull();
  expect(screen.getByRole("button", { name: "New task" }).hasAttribute("disabled")).toBe(false);
  expect(screen.queryByText("Subscribe to run schedules.")).toBeNull();
});

test("no count is reported and nothing is offered while the list loads", () => {
  schedules.list.mockReturnValue(new Promise(() => {}));
  const { onCount } = renderView();

  expect(onCount).not.toHaveBeenCalled();
  expect(screen.queryByText("No tasks yet.")).toBeNull();
  expect(screen.getByRole("status").textContent).toBe("Loading tasks…");
  expect(screen.getByRole("button", { name: "New task" }).hasAttribute("disabled")).toBe(true);
});

test("the table shows each task's repeat, its next run or Off, and an outcome only when one didn't run", async () => {
  schedules.list.mockResolvedValue({
    schedules: [schedule({ lastOutcome: "ran" }), WEEKDAYS, WEEKLY, CUSTOM, OFF],
  });
  const { onCount } = renderView();

  const every = await screen.findByRole("button", { name: "Summarize the sample inbox." });
  await waitFor(() => expect(onCount).toHaveBeenLastCalledWith(5));
  expect(screen.getByText("4 active")).toBeTruthy();
  expect(screen.getAllByRole("columnheader").map((header) => header.textContent)).toEqual([
    "Task",
    "Repeat",
    "Next run",
  ]);
  // The row's button carries its repeat and next run for anyone tabbing through.
  expect(every.getAttribute("aria-describedby")?.split(" ")).toHaveLength(2);

  const first = rowOf("Summarize the sample inbox.");
  expect(first.getAllByText(/^Daily · 9:00/i).length).toBeGreaterThan(0);
  const next = formatNextRun(new Date("2026-10-08T08:00:00.000Z"), {
    timeZone: "Europe/London",
    now: new Date(),
  });
  expect(first.getByText(next)).toBeTruthy();
  expect(first.queryByText("Skipped: busy")).toBeNull();
  expect((first.getByRole("switch", { name: "Run this task" }) as HTMLInputElement).checked).toBe(
    true,
  );

  const weekdays = rowOf("Tidy the sample notes.");
  expect(weekdays.getAllByText(/^Weekdays · 9:00/i).length).toBeGreaterThan(0);
  expect(weekdays.getByText("Skipped: busy")).toBeTruthy();

  const weekly = rowOf("Plan the sample week.");
  expect(weekly.getAllByText(/^Mondays · 7:30/i).length).toBeGreaterThan(0);
  expect(weekly.queryByText(/Skipped|Needs a plan|Missed/)).toBeNull();

  const custom = rowOf("Check the sample feed.");
  expect(custom.getAllByText(/^Mon, Wed, Fri · 7:30/i).length).toBeGreaterThan(0);
  expect(custom.getByText("Needs a plan")).toBeTruthy();

  const off = rowOf("Water the sample plants.");
  expect(off.getByText("Off")).toBeTruthy();
  expect(off.getByText("Missed")).toBeTruthy();
  expect((off.getByRole("switch", { name: "Run this task" }) as HTMLInputElement).checked).toBe(
    false,
  );
});

test("a new task picks custom days and a time, saves in this device's zone and joins the list", async () => {
  const saved = schedule({
    id: "schedule-new",
    instruction: "Read the sample digest.",
    days: ["mon", "wed"],
    time: "07:30",
  });
  schedules.create.mockResolvedValue({ schedule: saved });
  const { onCount } = renderView();
  await screen.findByText("No tasks yet.");

  const newButton = screen.getByRole("button", { name: "New task" });
  newButton.focus();
  fireEvent.click(newButton);
  const dialog = dialogNamed("Schedule a task");
  const instruction = dialog.getByLabelText("Instructions") as HTMLTextAreaElement;
  expect(document.activeElement).toBe(instruction);
  expect(instruction.placeholder).toBe("Instructions…");
  expect(instruction.maxLength).toBe(4000);
  expect(dialog.getByText(zoneLabel(deviceTimeZone()))).toBeTruthy();
  expect(dialog.queryByRole("button", { name: "Delete task" })).toBeNull();
  const create = dialog.getByRole("button", { name: "Create" });
  expect(create.hasAttribute("disabled")).toBe(true);

  fireEvent.input(instruction, { target: { value: "  Read the sample digest.  " } });
  expect(create.hasAttribute("disabled")).toBe(false);
  const repeat = dialog.getByLabelText("Repeat") as HTMLSelectElement;
  expect(repeat.value).toBe("daily");
  expect(
    within(repeat)
      .getAllByRole("option")
      .map((option) => option.textContent),
  ).toEqual(["Daily", "Weekdays", "Weekly", "Custom"]);
  expect(dialog.queryByRole("group", { name: "Days" })).toBeNull();

  // Custom starts from the days Daily stood for.
  fireEvent.change(repeat, { target: { value: "custom" } });
  const days = within(dialog.getByRole("group", { name: "Days" }));
  for (const day of DAYS) {
    expect(days.getByRole("button", { name: day }).getAttribute("aria-pressed")).toBe("true");
  }
  expect(days.getAllByRole("button").map((button) => button.textContent)).toEqual([
    "M",
    "T",
    "W",
    "T",
    "F",
    "S",
    "S",
  ]);
  for (const day of DAYS) fireEvent.click(days.getByRole("button", { name: day }));
  expect(create.hasAttribute("disabled")).toBe(true);
  fireEvent.click(days.getByRole("button", { name: "Wednesday" }));
  fireEvent.click(days.getByRole("button", { name: "Monday" }));
  expect(days.getByRole("button", { name: "Monday" }).getAttribute("aria-pressed")).toBe("true");
  expect(days.getByRole("button", { name: "Tuesday" }).getAttribute("aria-pressed")).toBe("false");

  const time = dialog.getByLabelText("Time") as HTMLInputElement;
  expect(time.type).toBe("time");
  expect(time.value).toBe("09:00");
  fireEvent.input(time, { target: { value: "07:30" } });
  fireEvent.click(create);

  expect(await screen.findByRole("button", { name: "Read the sample digest." })).toBeTruthy();
  expect(schedules.create).toHaveBeenCalledWith({
    botId: BOT.id,
    instruction: "Read the sample digest.",
    days: ["mon", "wed"],
    time: "07:30",
    timeZone: deviceTimeZone(),
    ...SCHEDULE_OPTION_DEFAULTS,
  });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByText("No tasks yet.")).toBeNull();
  await waitFor(() => expect(onCount).toHaveBeenLastCalledWith(1));
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "New task" }));
});

test("the timing preview follows unsaved choices without creating or changing a task", async () => {
  renderView();
  await screen.findByText("No tasks yet.");
  fireEvent.click(screen.getByRole("button", { name: "New task" }));
  const dialog = dialogNamed("Schedule a task");
  const preview = dialog.getByRole("status", { name: "Task timing" });

  expect(preview.textContent).toMatch(/^Daily · 9:00/i);
  fireEvent.change(dialog.getByLabelText("Repeat"), { target: { value: "weekly" } });
  fireEvent.change(dialog.getByLabelText("Day"), { target: { value: "fri" } });
  fireEvent.input(dialog.getByLabelText("Time"), { target: { value: "17:30" } });
  expect(preview.textContent).toMatch(/^Fridays · 5:30/i);

  fireEvent.change(dialog.getByLabelText("Repeat"), { target: { value: "custom" } });
  fireEvent.click(dialog.getByRole("button", { name: "Friday" }));
  expect(preview.textContent).toBe("Choose days and a time");
  expect(dialog.getByRole("button", { name: "Create" }).hasAttribute("disabled")).toBe(true);
  fireEvent.click(dialog.getByRole("button", { name: "Monday" }));
  expect(preview.textContent).toMatch(/^Mondays · 5:30/i);
  fireEvent.input(dialog.getByLabelText("Time"), { target: { value: "" } });
  expect(preview.textContent).toBe("Choose days and a time");

  fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
  expect(schedules.create).not.toHaveBeenCalled();
  expect(schedules.update).not.toHaveBeenCalled();
  expect(screen.getByText("No tasks yet.")).toBeTruthy();
});

test("Weekly asks for one day, and Advanced sets the run options", async () => {
  schedules.create.mockResolvedValue({ schedule: WEEKLY });
  renderView();

  fireEvent.click(await screen.findByRole("button", { name: "New task" }));
  const dialog = dialogNamed("Schedule a task");
  fireEvent.input(dialog.getByLabelText("Instructions"), {
    target: { value: "Plan the sample week." },
  });
  fireEvent.change(dialog.getByLabelText("Repeat"), { target: { value: "weekly" } });
  const day = dialog.getByLabelText("Day") as HTMLSelectElement;
  expect(
    within(day)
      .getAllByRole("option")
      .map((option) => option.textContent),
  ).toEqual(DAYS);
  expect(day.value).toBe("mon");
  fireEvent.change(day, { target: { value: "thu" } });

  // Collapsed for a new task, with the defaults inside.
  const advanced = dialog.getByRole("button", { name: "Advanced" });
  expect(advanced.getAttribute("aria-expanded")).toBe("false");
  expect(dialog.queryByRole("switch", { name: "Use its computer" })).toBeNull();
  fireEvent.click(advanced);
  expect(advanced.getAttribute("aria-expanded")).toBe("true");
  const computer = dialog.getByRole("switch", { name: "Use its computer" }) as HTMLInputElement;
  const fresh = dialog.getByRole("switch", { name: "Start each run fresh" }) as HTMLInputElement;
  const effort = dialog.getByLabelText("Effort") as HTMLSelectElement;
  expect(computer.checked).toBe(true);
  expect(fresh.checked).toBe(false);
  expect(effort.value).toBe("medium");
  expect(
    within(effort)
      .getAllByRole("option")
      .map((option) => option.textContent),
  ).toEqual(["Low", "Medium", "High"]);

  fireEvent.click(computer);
  fireEvent.click(fresh);
  fireEvent.change(effort, { target: { value: "high" } });
  expect(computer.checked).toBe(false);
  expect(fresh.checked).toBe(true);
  fireEvent.click(dialog.getByRole("button", { name: "Create" }));

  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(schedules.create).toHaveBeenCalledWith({
    botId: BOT.id,
    instruction: "Plan the sample week.",
    days: ["thu"],
    time: "09:00",
    timeZone: deviceTimeZone(),
    useComputer: false,
    freshStart: true,
    effort: "high",
  });
});

test("Cancel, the close button and Escape all leave the list as it was", async () => {
  schedules.list.mockResolvedValue({ schedules: [WEEKDAYS] });
  renderView();

  const opener = await screen.findByRole("button", { name: "Tidy the sample notes." });
  const close = [
    () => fireEvent.click(dialogNamed("Edit task").getByRole("button", { name: "Cancel" })),
    () => fireEvent.click(dialogNamed("Edit task").getByRole("button", { name: "Close" })),
    () => fireEvent(screen.getByRole("dialog"), new Event("cancel", { cancelable: true })),
  ];
  for (const dismiss of close) {
    opener.focus();
    fireEvent.click(opener);
    fireEvent.input(dialogNamed("Edit task").getByLabelText("Instructions"), {
      target: { value: "Changed." },
    });
    dismiss();
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(opener));
  }

  expect(screen.getByRole("button", { name: "Tidy the sample notes." })).toBeTruthy();
  expect(schedules.update).not.toHaveBeenCalled();
  expect(schedules.create).not.toHaveBeenCalled();
});

test("a row opens Edit task with its values and saves the edit", async () => {
  schedules.list.mockResolvedValue({ schedules: [WEEKDAYS] });
  schedules.update.mockResolvedValue({
    schedule: { ...WEEKDAYS, instruction: "Tidy the sample notes twice.", days: ["sat", "sun"] },
  });
  renderView();

  const opener = await screen.findByRole("button", { name: "Tidy the sample notes." });
  opener.focus();
  fireEvent.click(opener);
  const dialog = dialogNamed("Edit task");
  const instruction = dialog.getByLabelText("Instructions") as HTMLTextAreaElement;
  expect(instruction.value).toBe("Tidy the sample notes.");
  expect((dialog.getByLabelText("Repeat") as HTMLSelectElement).value).toBe("weekdays");
  expect((dialog.getByLabelText("Time") as HTMLInputElement).value).toBe("09:00");
  // Default options keep Advanced closed.
  expect(dialog.getByRole("button", { name: "Advanced" }).getAttribute("aria-expanded")).toBe(
    "false",
  );
  expect(dialog.getByRole("button", { name: "Delete task" })).toBeTruthy();

  fireEvent.input(instruction, { target: { value: "Tidy the sample notes twice." } });
  fireEvent.change(dialog.getByLabelText("Repeat"), { target: { value: "custom" } });
  const days = within(dialog.getByRole("group", { name: "Days" }));
  for (const day of DAYS) fireEvent.click(days.getByRole("button", { name: day }));
  fireEvent.click(dialog.getByRole("button", { name: "Save" }));

  const row = await screen.findByRole("button", { name: "Tidy the sample notes twice." });
  expect(schedules.update).toHaveBeenCalledWith({
    botId: BOT.id,
    scheduleId: WEEKDAYS.id,
    instruction: "Tidy the sample notes twice.",
    days: ["sat", "sun"],
    time: "09:00",
    timeZone: deviceTimeZone(),
    ...SCHEDULE_OPTION_DEFAULTS,
  });
  expect(
    rowOf("Tidy the sample notes twice.").getAllByText(/^Sat, Sun · 9:00/i).length,
  ).toBeGreaterThan(0);
  // The same row, kept while the dialog was open, takes focus back.
  expect(row).toBe(opener);
  await waitFor(() => expect(document.activeElement).toBe(opener));
});

test("a task with its own run options opens with Advanced showing them", async () => {
  const tuned = schedule({ ...WEEKLY, useComputer: false, effort: "low" });
  schedules.list.mockResolvedValue({ schedules: [tuned] });
  renderView();

  fireEvent.click(await screen.findByRole("button", { name: "Plan the sample week." }));
  const dialog = dialogNamed("Edit task");
  expect((dialog.getByLabelText("Repeat") as HTMLSelectElement).value).toBe("weekly");
  expect((dialog.getByLabelText("Day") as HTMLSelectElement).value).toBe("mon");
  expect(dialog.getByRole("button", { name: "Advanced" }).getAttribute("aria-expanded")).toBe(
    "true",
  );
  expect(
    (dialog.getByRole("switch", { name: "Use its computer" }) as HTMLInputElement).checked,
  ).toBe(false);
  expect(
    (dialog.getByRole("switch", { name: "Start each run fresh" }) as HTMLInputElement).checked,
  ).toBe(false);
  expect((dialog.getByLabelText("Effort") as HTMLSelectElement).value).toBe("low");
});

test("the switch turns a task off and on", async () => {
  schedules.list.mockResolvedValue({ schedules: [WEEKDAYS] });
  schedules.update.mockResolvedValueOnce({
    schedule: { ...WEEKDAYS, enabled: false, nextRunAt: null },
  });
  renderView();

  const toggle = await screen.findByRole("switch", { name: "Run this task" });
  fireEvent.click(toggle);
  await waitFor(() => expect(rowOf("Tidy the sample notes.").getByText("Off")).toBeTruthy());
  expect(schedules.update).toHaveBeenLastCalledWith({
    botId: BOT.id,
    scheduleId: WEEKDAYS.id,
    enabled: false,
  });
  expect((toggle as HTMLInputElement).checked).toBe(false);

  schedules.update.mockResolvedValueOnce({ schedule: WEEKDAYS });
  fireEvent.click(toggle);
  await waitFor(() => expect((toggle as HTMLInputElement).checked).toBe(true));
  expect(schedules.update).toHaveBeenLastCalledWith({
    botId: BOT.id,
    scheduleId: WEEKDAYS.id,
    enabled: true,
  });
  expect(rowOf("Tidy the sample notes.").queryByText("Off")).toBeNull();
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("a switch that fails says so on its row", async () => {
  schedules.list.mockResolvedValue({ schedules: [WEEKDAYS] });
  schedules.update.mockRejectedValue(new Error("offline"));
  renderView();

  fireEvent.click(await screen.findByRole("switch", { name: "Run this task" }));
  expect(await rowOf("Tidy the sample notes.").findByText("Something went wrong.")).toBeTruthy();
  expect((screen.getByRole("switch", { name: "Run this task" }) as HTMLInputElement).checked).toBe(
    true,
  );
});

test("deleting asks first, then removes the task", async () => {
  schedules.list.mockResolvedValue({ schedules: [WEEKDAYS, CUSTOM] });
  schedules.delete.mockResolvedValue({ ok: true });
  const { onCount } = renderView();

  const opener = await screen.findByRole("button", { name: "Tidy the sample notes." });
  opener.focus();
  fireEvent.click(opener);
  const dialog = dialogNamed("Edit task");
  const deleteTask = dialog.getByRole("button", { name: "Delete task" });
  fireEvent.click(deleteTask);
  let confirm = within(dialog.getByRole("group", { name: "Delete this task?" }));
  expect(document.activeElement).toBe(confirm.getByRole("button", { name: "Cancel" }));
  expect(dialog.queryByRole("button", { name: "Save" })).toBeNull();
  fireEvent.click(confirm.getByRole("button", { name: "Cancel" }));
  expect(dialog.queryByRole("group", { name: "Delete this task?" })).toBeNull();
  expect(schedules.delete).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(dialog.getByRole("button", { name: "Delete task" }));

  // Escape steps out of the confirmation, not the dialog.
  fireEvent.click(dialog.getByRole("button", { name: "Delete task" }));
  fireEvent(screen.getByRole("dialog"), new Event("cancel", { cancelable: true }));
  expect(dialog.queryByRole("group", { name: "Delete this task?" })).toBeNull();
  expect(screen.getByRole("dialog", { name: "Edit task" })).toBeTruthy();

  fireEvent.click(dialog.getByRole("button", { name: "Delete task" }));
  confirm = within(dialog.getByRole("group", { name: "Delete this task?" }));
  fireEvent.click(confirm.getByRole("button", { name: "Delete" }));

  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "Tidy the sample notes." })).toBeNull(),
  );
  expect(schedules.delete).toHaveBeenCalledWith({ botId: BOT.id, scheduleId: WEEKDAYS.id });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByRole("button", { name: "Check the sample feed." })).toBeTruthy();
  await waitFor(() => expect(onCount).toHaveBeenLastCalledWith(1));
  // The deleted row is gone, so New task takes focus.
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "New task" }));
});

test("a failed delete keeps the dialog and says so", async () => {
  schedules.list.mockResolvedValue({ schedules: [WEEKDAYS] });
  schedules.delete.mockRejectedValue(new Error("offline"));
  renderView();

  fireEvent.click(await screen.findByRole("button", { name: "Tidy the sample notes." }));
  const dialog = dialogNamed("Edit task");
  fireEvent.click(dialog.getByRole("button", { name: "Delete task" }));
  fireEvent.click(
    within(dialog.getByRole("group", { name: "Delete this task?" })).getByRole("button", {
      name: "Delete",
    }),
  );

  expect((await dialog.findByRole("alert")).textContent).toBe("Something went wrong.");
  expect(dialog.queryByRole("group", { name: "Delete this task?" })).toBeNull();
  expect(dialog.getByLabelText("Instructions")).toBeTruthy();
  await waitFor(() =>
    expect(document.activeElement).toBe(dialog.getByRole("button", { name: "Delete task" })),
  );
});

test("a plan-gated bot without a plan can't create or turn on tasks, only see plans", async () => {
  schedules.list.mockResolvedValue({ schedules: [WEEKDAYS, OFF] });
  const { onPlans } = renderView({ locked: true });

  await screen.findByRole("button", { name: "Tidy the sample notes." });
  expect(screen.getByText("Subscribe to run schedules.")).toBeTruthy();
  expect(screen.getByRole("button", { name: "New task" }).hasAttribute("disabled")).toBe(true);
  // Turning one off never needs a plan.
  expect(rowOf("Tidy the sample notes.").getByRole("switch").hasAttribute("disabled")).toBe(false);
  expect(rowOf("Water the sample plants.").getByRole("switch").hasAttribute("disabled")).toBe(true);

  fireEvent.click(screen.getByRole("button", { name: "See plans" }));
  expect(onPlans).toHaveBeenCalledOnce();

  // A task that is on can't be saved and says why; one that is off can.
  fireEvent.click(screen.getByRole("button", { name: "Tidy the sample notes." }));
  let dialog = dialogNamed("Edit task");
  expect(dialog.getByText("Subscribe to run schedules.")).toBeTruthy();
  expect(dialog.getByRole("button", { name: "Save" }).hasAttribute("disabled")).toBe(true);
  fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
  fireEvent.click(screen.getByRole("button", { name: "Water the sample plants." }));
  dialog = dialogNamed("Edit task");
  expect(dialog.queryByText("Subscribe to run schedules.")).toBeNull();
  expect(dialog.getByRole("button", { name: "Save" }).hasAttribute("disabled")).toBe(false);
});

test("a plan refusal on save shows the gate in the dialog and keeps the draft", async () => {
  schedules.create.mockRejectedValue(
    new ORPCError("SUBSCRIPTION_REQUIRED", { status: 402, data: { reason: "no_subscription" } }),
  );
  const { onPlans } = renderView();

  fireEvent.click(await screen.findByRole("button", { name: "New task" }));
  const dialog = dialogNamed("Schedule a task");
  fireEvent.input(dialog.getByLabelText("Instructions"), {
    target: { value: "Read the sample digest." },
  });
  fireEvent.click(dialog.getByRole("button", { name: "Create" }));

  expect(await dialog.findByText("Subscribe to run schedules.")).toBeTruthy();
  expect((dialog.getByLabelText("Instructions") as HTMLTextAreaElement).value).toBe(
    "Read the sample digest.",
  );
  expect(dialog.queryByText("Something went wrong.")).toBeNull();

  // See plans leaves the dialog first: a modal left open would hold the plans page inert.
  fireEvent.click(dialog.getByRole("button", { name: "See plans" }));
  expect(onPlans).toHaveBeenCalledOnce();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByText("Subscribe to run schedules.")).toBeTruthy();
});

test("a plan refusal on the switch shows the gate", async () => {
  schedules.list.mockResolvedValue({ schedules: [OFF] });
  schedules.update.mockRejectedValue(
    new ORPCError("SUBSCRIPTION_REQUIRED", { status: 402, data: { reason: "expired" } }),
  );
  renderView();

  fireEvent.click(await screen.findByRole("switch", { name: "Run this task" }));
  expect(await screen.findByText("Subscribe to run schedules.")).toBeTruthy();
  expect(screen.queryByText("Something went wrong.")).toBeNull();
});

test("the task cap reads as the limit, from the server and at the cap", async () => {
  schedules.create.mockRejectedValue(
    new ORPCError("LIMIT_REACHED", { status: 409, data: { limit: "schedules" } }),
  );
  renderView();

  fireEvent.click(await screen.findByRole("button", { name: "New task" }));
  const dialog = dialogNamed("Schedule a task");
  fireEvent.input(dialog.getByLabelText("Instructions"), {
    target: { value: "Read the sample digest." },
  });
  fireEvent.click(dialog.getByRole("button", { name: "Create" }));
  expect((await dialog.findByRole("alert")).textContent).toBe("A bot can have 10 tasks.");
  cleanup();

  schedules.list.mockResolvedValue({
    schedules: Array.from({ length: 10 }, (_, index) =>
      schedule({ id: `schedule-${index}`, instruction: `Sample task ${index}.` }),
    ),
  });
  const { onCount } = renderView();
  await screen.findByRole("button", { name: "Sample task 9." });
  await waitFor(() => expect(onCount).toHaveBeenLastCalledWith(10));
  expect(screen.getByText("A bot can have 10 tasks.")).toBeTruthy();
  expect(screen.getByRole("button", { name: "New task" }).hasAttribute("disabled")).toBe(true);
});

test("any other save failure says Something went wrong and keeps the dialog", async () => {
  schedules.create.mockRejectedValue(new Error("offline"));
  renderView();

  fireEvent.click(await screen.findByRole("button", { name: "New task" }));
  const dialog = dialogNamed("Schedule a task");
  fireEvent.input(dialog.getByLabelText("Instructions"), {
    target: { value: "Read the sample digest." },
  });
  fireEvent.click(dialog.getByRole("button", { name: "Create" }));

  expect((await dialog.findByRole("alert")).textContent).toBe("Something went wrong.");
  expect(dialog.getByLabelText("Instructions")).toBeTruthy();
  expect(dialog.getByRole("button", { name: "Create" }).hasAttribute("disabled")).toBe(false);
});

test("a failed load offers Try again", async () => {
  schedules.list.mockRejectedValueOnce(new Error("offline"));
  schedules.list.mockResolvedValueOnce({ schedules: [WEEKDAYS] });
  const { onCount } = renderView();

  const failure = await screen.findByRole("alert");
  expect(within(failure).getByText("Couldn’t load tasks.")).toBeTruthy();
  expect(onCount).not.toHaveBeenCalled();
  fireEvent.click(within(failure).getByRole("button", { name: "Try again" }));

  expect(await screen.findByRole("button", { name: "Tidy the sample notes." })).toBeTruthy();
  expect(screen.queryByText("Couldn’t load tasks.")).toBeNull();
  expect(schedules.list).toHaveBeenCalledTimes(2);
  await waitFor(() => expect(onCount).toHaveBeenLastCalledWith(1));
});

test("a zone chosen in Settings reaches a new task instead of this device's", async () => {
  setTimeZonePreference("Asia/Tokyo");
  const saved = schedule({ id: "schedule-tokyo", instruction: "Read the sample digest." });
  schedules.create.mockResolvedValue({ schedule: saved });
  renderView();
  await screen.findByText("No tasks yet.");

  fireEvent.click(screen.getByRole("button", { name: "New task" }));
  const dialog = dialogNamed("Schedule a task");
  expect(dialog.getByText(zoneLabel("Asia/Tokyo"))).toBeTruthy();
  fireEvent.input(dialog.getByLabelText("Instructions"), {
    target: { value: "Read the sample digest." },
  });
  fireEvent.click(dialog.getByRole("button", { name: "Create" }));

  await screen.findByRole("button", { name: "Read the sample digest." });
  expect(schedules.create).toHaveBeenCalledWith(
    expect.objectContaining({ botId: BOT.id, timeZone: "Asia/Tokyo" }),
  );
});

const MODELS: readonly ModelOption[] = [
  { id: "sample/default", name: "Sample Default", contextWindow: null },
  { id: "sample/fast", name: "Sample Fast", contextWindow: 128_000 },
];

test("Run now fires the task and says whether it started or the bot was busy", async () => {
  schedules.list.mockResolvedValue({ schedules: [WEEKDAYS] });
  schedules.runNow
    .mockResolvedValueOnce({ runId: "test-run" })
    .mockResolvedValueOnce({ runId: null });
  renderView();

  await screen.findByRole("button", { name: "Tidy the sample notes." });
  const row = rowOf("Tidy the sample notes.");
  const runNow = row.getByRole("button", { name: "Run now" });
  fireEvent.click(runNow);
  expect((await row.findByRole("status")).textContent).toBe("Started");
  expect(schedules.runNow).toHaveBeenCalledExactlyOnceWith({
    botId: BOT.id,
    scheduleId: WEEKDAYS.id,
  });
  fireEvent.click(runNow);
  await waitFor(() => expect(row.getByRole("status").textContent).toBe("Busy"));
  expect(schedules.update).not.toHaveBeenCalled();
});

test("Run now needs a plan, and a refusal shows the gate", async () => {
  schedules.list.mockResolvedValue({ schedules: [WEEKDAYS] });
  renderView({ locked: true });
  await screen.findByRole("button", { name: "Tidy the sample notes." });
  expect(
    rowOf("Tidy the sample notes.")
      .getByRole("button", { name: "Run now" })
      .hasAttribute("disabled"),
  ).toBe(true);
  cleanup();

  schedules.runNow.mockRejectedValue(
    new ORPCError("SUBSCRIPTION_REQUIRED", { status: 402, data: { reason: "expired" } }),
  );
  renderView();
  await screen.findByRole("button", { name: "Tidy the sample notes." });
  fireEvent.click(rowOf("Tidy the sample notes.").getByRole("button", { name: "Run now" }));
  expect(await screen.findByText("Subscribe to run schedules.")).toBeTruthy();
});

test("a browser slot that needs the owner asks for a sign-in; a plain task asks for them", async () => {
  const growth = schedule({
    id: "schedule-growth",
    instruction: "Slot Growth. Post and reply on the signed-in channels.",
    slot: "growth",
    time: "10:00",
    lastOutcome: "needs_owner",
  });
  schedules.list.mockResolvedValue({
    schedules: [growth, schedule({ lastOutcome: "needs_owner" })],
  });
  renderView();
  await screen.findByRole("button", { name: growth.instruction });
  expect(
    rowOf(growth.instruction).getByText("Needs a sign-in on the computer; the other channels ran."),
  ).toBeTruthy();
  expect(
    rowOf("Summarize the sample inbox.").getByText("Stopped: needs you on the computer"),
  ).toBeTruthy();
});

test("a CMO slot wears its badge and keeps its task: no delete, only the switch", async () => {
  const slot = schedule({
    id: "schedule-measure",
    instruction: "Slot Measure. Read the Product brief's ## Summary.",
    slot: "measure",
    time: "07:05",
  });
  schedules.list.mockResolvedValue({ schedules: [slot, WEEKDAYS] });
  renderView();

  await screen.findByRole("button", { name: "Slot Measure. Read the Product brief's ## Summary." });
  const row = rowOf("Slot Measure. Read the Product brief's ## Summary.");
  expect(row.getByText("CMO · Measure")).toBeTruthy();
  expect(rowOf("Tidy the sample notes.").queryByText(/^CMO/)).toBeNull();
  expect(row.getByRole("switch", { name: "Run this task" })).toBeTruthy();
  fireEvent.click(
    screen.getByRole("button", { name: "Slot Measure. Read the Product brief's ## Summary." }),
  );
  const dialog = dialogNamed("Edit task");
  expect(dialog.queryByRole("button", { name: "Delete task" })).toBeNull();
  expect(dialog.getByRole("button", { name: "Save" })).toBeTruthy();
  fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
  fireEvent.click(screen.getByRole("button", { name: "Tidy the sample notes." }));
  expect(dialogNamed("Edit task").getByRole("button", { name: "Delete task" })).toBeTruthy();
});

test("a browser slot's instructions are its approved platforms: read-only, never sent with an edit", async () => {
  const growth = schedule({
    id: "schedule-growth",
    instruction:
      "Slot Growth. Your owner authorized recurring publishing on these channels only: x.",
    slot: "growth",
    time: "10:00",
  });
  schedules.list.mockResolvedValue({ schedules: [growth] });
  schedules.update.mockResolvedValue({ schedule: { ...growth, time: "11:00" } });
  renderView();

  fireEvent.click(await screen.findByRole("button", { name: growth.instruction }));
  const dialog = dialogNamed("Edit task");
  const instruction = dialog.getByLabelText("Instructions") as HTMLTextAreaElement;
  expect(instruction.readOnly).toBe(true);
  fireEvent.input(dialog.getByLabelText("Time"), { target: { value: "11:00" } });
  fireEvent.click(dialog.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(schedules.update).toHaveBeenCalledTimes(1));
  expect(schedules.update.mock.calls[0]?.[0]).not.toHaveProperty("instruction");
  expect(schedules.update.mock.calls[0]?.[0]).toMatchObject({ time: "11:00" });
});

test("the model choice lists the server's models under Advanced and travels only when it changes", async () => {
  schedules.list.mockResolvedValue({ schedules: [WEEKDAYS] });
  schedules.update.mockResolvedValue({ schedule: { ...WEEKDAYS, model: "sample/fast" } });
  renderView({ models: MODELS });

  fireEvent.click(await screen.findByRole("button", { name: "Tidy the sample notes." }));
  let dialog = dialogNamed("Edit task");
  fireEvent.click(dialog.getByRole("button", { name: "Advanced" }));
  const model = dialog.getByLabelText("Model") as HTMLSelectElement;
  expect(model.value).toBe("");
  expect(
    within(model)
      .getAllByRole("option")
      .map((option) => option.textContent),
  ).toEqual(["Default", "Sample Default", "Sample Fast"]);
  fireEvent.change(model, { target: { value: "sample/fast" } });
  fireEvent.click(dialog.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(schedules.update).toHaveBeenLastCalledWith(
    expect.objectContaining({ scheduleId: WEEKDAYS.id, model: "sample/fast" }),
  );

  // A task with its own model opens on it; Default clears it back to the server's.
  schedules.update.mockResolvedValue({ schedule: WEEKDAYS });
  fireEvent.click(screen.getByRole("button", { name: "Tidy the sample notes." }));
  dialog = dialogNamed("Edit task");
  expect(dialog.getByRole("button", { name: "Advanced" }).getAttribute("aria-expanded")).toBe(
    "true",
  );
  expect((dialog.getByLabelText("Model") as HTMLSelectElement).value).toBe("sample/fast");
  fireEvent.change(dialog.getByLabelText("Model"), { target: { value: "" } });
  fireEvent.click(dialog.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(schedules.update).toHaveBeenLastCalledWith(expect.objectContaining({ model: null }));

  // Untouched, it stays out of the request.
  fireEvent.click(screen.getByRole("button", { name: "Tidy the sample notes." }));
  fireEvent.click(dialogNamed("Edit task").getByRole("button", { name: "Save" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(schedules.update.mock.lastCall?.[0]).not.toHaveProperty("model");
});

test("a new task carries a chosen model, and without models the choice is absent", async () => {
  schedules.create.mockResolvedValue({ schedule: WEEKLY });
  renderView({ models: MODELS });
  fireEvent.click(await screen.findByRole("button", { name: "New task" }));
  let dialog = dialogNamed("Schedule a task");
  fireEvent.input(dialog.getByLabelText("Instructions"), { target: { value: "Plan the week." } });
  fireEvent.click(dialog.getByRole("button", { name: "Advanced" }));
  fireEvent.change(dialog.getByLabelText("Model"), { target: { value: "sample/fast" } });
  fireEvent.click(dialog.getByRole("button", { name: "Create" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(schedules.create).toHaveBeenCalledWith(expect.objectContaining({ model: "sample/fast" }));
  cleanup();

  renderView();
  fireEvent.click(await screen.findByRole("button", { name: "New task" }));
  dialog = dialogNamed("Schedule a task");
  fireEvent.click(dialog.getByRole("button", { name: "Advanced" }));
  expect(dialog.queryByLabelText("Model")).toBeNull();
});
