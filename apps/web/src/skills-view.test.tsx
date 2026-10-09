import type { AddSkillResult, Bot, BotSkill } from "@hush/contracts";
import type { SkillId } from "@hush/contracts/skills";
import { findSkill, SKILLS } from "@hush/contracts/skills";
import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { deviceTimeZone, recurrenceLabel } from "./lib/schedule-format";
import { SkillsView } from "./SkillsView";

const skills = vi.hoisted(() => ({
  list: vi.fn(),
  add: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
}));

vi.mock("./lib/rpc", () => ({ rpc: { skills } }));

// Fake ids only; skills come from the built-in catalog.
const BOT: Bot = {
  id: "test-bot",
  name: "Archive",
  description: "Keeps useful notes.",
  character: "lens",
  computerType: "confidential",
  createdAt: "2026-01-01T00:00:00.000Z",
};

function botSkill(skillId: SkillId, overrides: Partial<BotSkill> = {}): BotSkill {
  return { skillId, enabled: true, addedAt: "2026-10-01T08:00:00.000Z", ...overrides };
}

function added(
  skillId: SkillId,
  created = { tasks: 0, pages: 0 },
  skipped: AddSkillResult["skipped"] = null,
): AddSkillResult {
  return { skill: botSkill(skillId), created, skipped };
}

function catalog(skillId: SkillId) {
  const skill = findSkill(skillId);
  if (!skill) throw new Error("not in the catalog");
  return skill;
}

function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  let reject: (error: unknown) => void = () => {};
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function renderView(overrides: Partial<Parameters<typeof SkillsView>[0]> = {}) {
  const props = {
    bot: BOT,
    locked: false,
    onPlans: vi.fn(),
    onCount: vi.fn(),
    onOpenView: vi.fn(),
    ...overrides,
  };
  render(() => <SkillsView {...props} />);
  return props;
}

function region(name: string) {
  return within(screen.getByRole("region", { name }));
}

function dialogNamed(name: string) {
  return within(screen.getByRole("dialog", { name }));
}

function cardOf(control: HTMLElement) {
  const card = control.closest("li");
  if (!card) throw new Error("no card");
  return card;
}

async function openMenu(skillName: string) {
  fireEvent.click(await screen.findByRole("button", { name: `${skillName} options` }));
  return within(screen.getByRole("menu", { name: `${skillName} options` }));
}

beforeEach(() => {
  vi.resetAllMocks();
  skills.list.mockResolvedValue({ skills: [] });
});

afterEach(() => {
  vi.restoreAllMocks();
});

test("a bot without skills shows the whole library and reports none", async () => {
  const { onCount } = renderView();

  expect(screen.getByRole("heading", { level: 2, name: "Skills" })).toBeTruthy();
  const library = within(await screen.findByRole("region", { name: "Library" }));
  expect(skills.list).toHaveBeenCalledWith({ botId: BOT.id });
  await waitFor(() => expect(onCount).toHaveBeenLastCalledWith(0));
  expect(screen.queryByRole("region", { name: "On Archive" })).toBeNull();

  // Every library card, in catalog order, each with its own Add.
  expect(library.getAllByRole("heading", { level: 4 }).map((name) => name.textContent)).toEqual(
    SKILLS.map((skill) => skill.name),
  );
  expect(
    library
      .getAllByRole("button", { name: /^Add / })
      .map((button) => button.getAttribute("aria-label")),
  ).toEqual(SKILLS.map((skill) => `Add ${skill.name}`));

  // A card: its description describes Add, and its chips say what it uses.
  const chief = catalog("chief_of_staff");
  const add = library.getByRole("button", {
    name: "Add Chief of staff",
    description: chief.description,
  });
  const card = within(cardOf(add));
  expect(card.getAllByRole("listitem").map((chip) => chip.textContent)).toEqual([
    "Spaces",
    "Schedule",
    "Asks you",
  ]);
  const researcher = within(cardOf(library.getByRole("button", { name: "Add Researcher" })));
  expect(researcher.getAllByRole("listitem").map((chip) => chip.textContent)).toEqual([
    "Computer",
    "Spaces",
  ]);
  expect(screen.getByRole("status").textContent).toBe("");
});

test("nothing is counted or offered while the list loads", () => {
  skills.list.mockReturnValue(new Promise(() => {}));
  const { onCount } = renderView();

  expect(screen.getByRole("heading", { name: "Skills" })).toBeTruthy();
  expect(onCount).not.toHaveBeenCalled();
  expect(screen.queryByRole("region", { name: "Library" })).toBeNull();
  expect(screen.queryByRole("button", { name: /^Add / })).toBeNull();
});

test("Back to chat leaves skill choices untouched", async () => {
  const onBack = vi.fn();
  renderView({ onBack });
  await screen.findByRole("region", { name: "Library" });

  fireEvent.click(screen.getByRole("button", { name: "Back to chat" }));

  expect(onBack).toHaveBeenCalledTimes(1);
  expect(skills.add).not.toHaveBeenCalled();
  expect(skills.update).not.toHaveBeenCalled();
  expect(skills.remove).not.toHaveBeenCalled();
});

test("added skills sit on the bot in the order they were added, dimmed when off", async () => {
  skills.list.mockResolvedValue({
    skills: [botSkill("researcher"), botSkill("chief_of_staff", { enabled: false })],
  });
  const { onCount } = renderView();

  const onBot = within(await screen.findByRole("region", { name: "On Archive" }));
  // The count is the skills the bot uses: added and on.
  await waitFor(() => expect(onCount).toHaveBeenLastCalledWith(1));
  expect(onBot.getAllByRole("heading", { level: 4 }).map((name) => name.textContent)).toEqual([
    "Researcher",
    "Chief of staff",
  ]);
  const researcher = onBot.getByRole("switch", {
    name: "Use Researcher",
    description: catalog("researcher").description,
  }) as HTMLInputElement;
  const chief = onBot.getByRole("switch", { name: "Use Chief of staff" }) as HTMLInputElement;
  expect(researcher.checked).toBe(true);
  expect(chief.checked).toBe(false);
  expect(cardOf(researcher).hasAttribute("data-off")).toBe(false);
  expect(cardOf(chief).hasAttribute("data-off")).toBe(true);
  expect(onBot.queryByRole("button", { name: /^Add / })).toBeNull();

  const library = region("Library");
  expect(library.getAllByRole("button", { name: /^Add / })).toHaveLength(SKILLS.length - 2);
  expect(library.queryByRole("button", { name: "Add Researcher" })).toBeNull();
  expect(library.queryByRole("button", { name: "Add Chief of staff" })).toBeNull();
});

test("with every skill added, the library says so", async () => {
  skills.list.mockResolvedValue({ skills: SKILLS.map((skill) => botSkill(skill.id)) });
  const { onCount } = renderView();

  expect(await screen.findByText("Every skill is on Archive.")).toBeTruthy();
  await waitFor(() => expect(onCount).toHaveBeenLastCalledWith(SKILLS.length));
  expect(region("Library").queryByRole("button")).toBeNull();
  expect(region("On Archive").getAllByRole("switch")).toHaveLength(SKILLS.length);
});

test("library search matches names, descriptions, and capabilities locally without hiding installed skills", async () => {
  skills.list.mockResolvedValue({ skills: [botSkill("chief_of_staff")] });
  const { onCount } = renderView();
  const search = await screen.findByRole("searchbox", { name: "Search skills" });

  fireEvent.input(search, { target: { value: "  RESEARCHER  " } });
  expect(region("Library").getAllByRole("button", { name: /^Add / })).toHaveLength(1);
  expect(region("Library").getByRole("button", { name: "Add Researcher" })).toBeTruthy();
  expect(region("On Archive").getByRole("switch", { name: "Use Chief of staff" })).toBeTruthy();

  fireEvent.input(search, { target: { value: catalog("researcher").description } });
  expect(region("Library").getByRole("button", { name: "Add Researcher" })).toBeTruthy();

  fireEvent.input(search, { target: { value: "computer" } });
  expect(
    region("Library")
      .getAllByRole("button", { name: /^Add / })
      .map((button) => button.getAttribute("aria-label")),
  ).toEqual(
    SKILLS.filter((skill) => skill.uses.includes("computer")).map((skill) => `Add ${skill.name}`),
  );
  expect(skills.list).toHaveBeenCalledTimes(1);
  expect(skills.add).not.toHaveBeenCalled();
  expect(skills.update).not.toHaveBeenCalled();
  expect(onCount).toHaveBeenCalledTimes(1);
  expect(onCount).toHaveBeenLastCalledWith(1);
});

test("an empty search result can be cleared without losing keyboard focus", async () => {
  renderView();
  const search = await screen.findByRole("searchbox", { name: "Search skills" });
  fireEvent.input(search, { target: { value: "no matching specialty" } });
  expect(region("Library").queryByRole("button", { name: /^Add / })).toBeNull();
  expect(region("Library").getByText("No skills match that search.")).toBeTruthy();
  const clear = region("Library").getByRole("button", { name: "Clear search" });
  clear.focus();
  fireEvent.click(clear);

  expect((search as HTMLInputElement).value).toBe("");
  expect(document.activeElement).toBe(search);
  expect(region("Library").getAllByRole("button", { name: /^Add / })).toHaveLength(SKILLS.length);
});

test("capability filters intersect search while installed skills stay available", async () => {
  skills.list.mockResolvedValue({ skills: [botSkill("chief_of_staff")] });
  renderView();
  const search = await screen.findByRole("searchbox", { name: "Search skills" });
  const filters = within(screen.getByRole("group", { name: "Filter skills" }));
  const computer = filters.getByRole("button", { name: "Computer" });
  fireEvent.click(computer);

  expect(computer.getAttribute("aria-pressed")).toBe("true");
  expect(filters.getByRole("button", { name: "All skills" }).getAttribute("aria-pressed")).toBe(
    "false",
  );
  expect(
    region("Library")
      .getAllByRole("button", { name: /^Add / })
      .map((button) => button.getAttribute("aria-label")),
  ).toEqual(
    SKILLS.filter((skill) => skill.uses.includes("computer")).map((skill) => `Add ${skill.name}`),
  );
  fireEvent.input(search, { target: { value: "researcher" } });
  expect(region("Library").getAllByRole("button", { name: /^Add / })).toHaveLength(1);
  expect(region("Library").getByRole("button", { name: "Add Researcher" })).toBeTruthy();
  expect(region("On Archive").getByRole("switch", { name: "Use Chief of staff" })).toBeTruthy();

  fireEvent.input(search, { target: { value: "no matching skill" } });
  fireEvent.click(region("Library").getByRole("button", { name: "Reset filters" }));
  expect(document.activeElement).toBe(search);
  expect((search as HTMLInputElement).value).toBe("");
  expect(filters.getByRole("button", { name: "All skills" }).getAttribute("aria-pressed")).toBe(
    "true",
  );
  expect(region("Library").getAllByRole("button", { name: /^Add / })).toHaveLength(
    SKILLS.length - 1,
  );
  expect(skills.list).toHaveBeenCalledTimes(1);
});

test("removing an installed skill reveals and focuses its Add button when the library was filtered", async () => {
  skills.list.mockResolvedValue({ skills: [botSkill("chief_of_staff")] });
  skills.remove.mockResolvedValue({});
  renderView();
  const search = await screen.findByRole("searchbox", { name: "Search skills" });
  fireEvent.click(
    within(screen.getByRole("group", { name: "Filter skills" })).getByRole("button", {
      name: "Computer",
    }),
  );
  fireEvent.input(search, { target: { value: "researcher" } });
  fireEvent.click(
    (await openMenu("Chief of staff")).getByRole("menuitem", { name: "Remove skill" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Remove" }));

  const add = await screen.findByRole("button", { name: "Add Chief of staff" });
  await waitFor(() => expect(document.activeElement).toBe(add));
  expect((search as HTMLInputElement).value).toBe("");
  expect(
    within(screen.getByRole("group", { name: "Filter skills" }))
      .getByRole("button", { name: "All skills" })
      .getAttribute("aria-pressed"),
  ).toBe("true");
  expect(skills.remove).toHaveBeenCalledWith({ botId: BOT.id, skillId: "chief_of_staff" });
});

test("adding a skill shows its playbook and starter kit, all ticked, and creates them", async () => {
  const chief = catalog("chief_of_staff");
  const pending = deferred<AddSkillResult>();
  skills.add.mockReturnValue(pending.promise);
  const { onCount, onOpenView } = renderView();

  const opener = await screen.findByRole("button", { name: "Add Chief of staff" });
  opener.focus();
  fireEvent.click(opener);
  const dialog = dialogNamed("Chief of staff");
  expect(screen.getByRole("dialog", { description: chief.description })).toBeTruthy();
  expect(dialog.getByText("Spaces")).toBeTruthy();
  expect(dialog.getByText("Asks you")).toBeTruthy();
  const submit = dialog.getByRole("button", { name: "Add skill" });
  expect(document.activeElement).toBe(submit);

  // The playbook starts folded away; it opens without repeating the skill's name.
  const toggle = dialog.getByRole("button", { name: "Playbook" });
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  const playbook = document.getElementById(toggle.getAttribute("aria-controls") ?? "");
  expect(playbook?.hidden).toBe(true);
  fireEvent.click(toggle);
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(playbook?.hidden).toBe(false);
  expect(dialog.getByRole("heading", { name: "How to work" })).toBeTruthy();
  expect(dialog.getAllByRole("heading", { name: "Chief of staff" })).toHaveLength(1);
  expect(dialog.getByText("pages_search")).toBeTruthy();

  // One checkbox per suggested task (its first line) and one for the space, all ticked.
  const kit = within(dialog.getByRole("group", { name: "Starter kit" }));
  const [task] = chief.starter.tasks;
  if (!task) throw new Error("no starter task");
  const taskBox = kit.getByRole("checkbox", {
    name: "Prepare my morning briefing.",
    description: recurrenceLabel({ days: [...task.days], time: task.time }),
  }) as HTMLInputElement;
  expect(recurrenceLabel({ days: [...task.days], time: task.time })).toMatch(/^Weekdays · 8:00/);
  const spaceBox = kit.getByRole("checkbox", {
    name: "Briefings space with 2 pages",
    description: "How I like briefings · This week",
  }) as HTMLInputElement;
  expect(kit.getAllByRole("checkbox")).toHaveLength(2);
  expect(taskBox.checked).toBe(true);
  expect(spaceBox.checked).toBe(true);
  expect(dialog.queryByText("Tasks need a plan.")).toBeNull();

  fireEvent.click(submit);
  expect(submit.textContent).toBe("Adding…");
  expect(submit.hasAttribute("disabled")).toBe(true);
  expect(dialog.getByRole("button", { name: "Cancel" }).hasAttribute("disabled")).toBe(true);
  expect(skills.add).toHaveBeenCalledWith({
    botId: BOT.id,
    skillId: "chief_of_staff",
    starter: { tasks: [0], space: true },
    timeZone: deviceTimeZone(),
  });

  pending.resolve(added("chief_of_staff", { tasks: 1, pages: 2 }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  // The card moved up to the bot, its switch on and focused, and the line says what was made.
  const status = within(screen.getByRole("status"));
  expect(status.getByText("Chief of staff added.")).toBeTruthy();
  const onBot = region("On Archive");
  const toggleSkill = onBot.getByRole("switch", { name: "Use Chief of staff" }) as HTMLInputElement;
  expect(toggleSkill.checked).toBe(true);
  await waitFor(() => expect(document.activeElement).toBe(toggleSkill));
  expect(region("Library").queryByRole("button", { name: "Add Chief of staff" })).toBeNull();
  await waitFor(() => expect(onCount).toHaveBeenLastCalledWith(1));
  expect(status.queryByText("Some tasks need a plan.")).toBeNull();

  fireEvent.click(status.getByRole("button", { name: "See tasks" }));
  expect(onOpenView).toHaveBeenLastCalledWith("schedule");
  fireEvent.click(status.getByRole("button", { name: "See pages" }));
  expect(onOpenView).toHaveBeenLastCalledWith("spaces");
});

test("unticking the kit adds only the skill, and no time zone is sent", async () => {
  skills.add.mockResolvedValue(added("note_keeper"));
  renderView();

  fireEvent.click(await screen.findByRole("button", { name: "Add Note keeper" }));
  const dialog = dialogNamed("Note keeper");
  const task = dialog.getByRole("checkbox", { name: "Tidy today’s notes." }) as HTMLInputElement;
  const space = dialog.getByRole("checkbox", {
    name: "Notes space with 2 pages",
  }) as HTMLInputElement;
  fireEvent.click(task);
  fireEvent.click(space);
  expect(task.checked).toBe(false);
  expect(space.checked).toBe(false);
  fireEvent.click(dialog.getByRole("button", { name: "Add skill" }));

  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(skills.add).toHaveBeenCalledWith({
    botId: BOT.id,
    skillId: "note_keeper",
    starter: { tasks: [], space: false },
  });
  const status = within(screen.getByRole("status"));
  expect(status.getByText("Note keeper added.")).toBeTruthy();
  expect(status.queryByRole("button")).toBeNull();
});

test("a skill with no suggested tasks offers only its space", async () => {
  skills.add.mockResolvedValue(added("researcher", { tasks: 0, pages: 2 }));
  const { onOpenView } = renderView();

  fireEvent.click(await screen.findByRole("button", { name: "Add Researcher" }));
  const kit = within(dialogNamed("Researcher").getByRole("group", { name: "Starter kit" }));
  expect(kit.getAllByRole("checkbox")).toHaveLength(1);
  expect(
    kit.getByRole("checkbox", {
      name: "Research space with 2 pages",
      description: "Open questions · Sources",
    }),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Add skill" }));

  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(skills.add).toHaveBeenCalledWith({
    botId: BOT.id,
    skillId: "researcher",
    starter: { tasks: [], space: true },
  });
  const status = within(screen.getByRole("status"));
  expect(status.queryByRole("button", { name: "See tasks" })).toBeNull();
  fireEvent.click(status.getByRole("button", { name: "See pages" }));
  expect(onOpenView).toHaveBeenCalledWith("spaces");
});

test("a plan-gated bot without a plan can't pick starter tasks, only see plans", async () => {
  skills.add.mockResolvedValue(added("chief_of_staff", { tasks: 0, pages: 2 }));
  const { onPlans } = renderView({ locked: true });

  fireEvent.click(await screen.findByRole("button", { name: "Add Chief of staff" }));
  let dialog = dialogNamed("Chief of staff");
  const task = dialog.getByRole("checkbox", {
    name: "Prepare my morning briefing.",
  }) as HTMLInputElement;
  const space = dialog.getByRole("checkbox", {
    name: "Briefings space with 2 pages",
  }) as HTMLInputElement;
  expect(task.checked).toBe(false);
  expect(task.disabled).toBe(true);
  expect(space.checked).toBe(true);
  expect(space.disabled).toBe(false);
  expect(dialog.getByText("Tasks need a plan.")).toBeTruthy();

  // See plans closes the dialog first, so the plans page isn't left inert.
  fireEvent.click(dialog.getByRole("button", { name: "See plans" }));
  expect(onPlans).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("dialog")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Add Chief of staff" }));
  dialog = dialogNamed("Chief of staff");
  fireEvent.click(dialog.getByRole("button", { name: "Add skill" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(skills.add).toHaveBeenCalledWith({
    botId: BOT.id,
    skillId: "chief_of_staff",
    starter: { tasks: [], space: true },
  });
});

test("starter items that were skipped say why", async () => {
  skills.add
    .mockResolvedValueOnce(added("chief_of_staff", { tasks: 0, pages: 2 }, "needs_plan"))
    .mockResolvedValueOnce(added("note_keeper", { tasks: 0, pages: 0 }, "limit"));
  const { onPlans } = renderView();

  fireEvent.click(await screen.findByRole("button", { name: "Add Chief of staff" }));
  fireEvent.click(dialogNamed("Chief of staff").getByRole("button", { name: "Add skill" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  let status = within(screen.getByRole("status"));
  expect(status.getByText("Chief of staff added.")).toBeTruthy();
  expect(status.getByText("Some tasks need a plan.")).toBeTruthy();
  expect(status.queryByRole("button", { name: "See tasks" })).toBeNull();
  fireEvent.click(status.getByRole("button", { name: "See plans" }));
  expect(onPlans).toHaveBeenCalledTimes(1);

  fireEvent.click(screen.getByRole("button", { name: "Add Note keeper" }));
  fireEvent.click(dialogNamed("Note keeper").getByRole("button", { name: "Add skill" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  status = within(screen.getByRole("status"));
  expect(status.getByText("Note keeper added.")).toBeTruthy();
  expect(status.getByText("A task or workspace space limit was reached.")).toBeTruthy();
  expect(status.queryByText("Chief of staff added.")).toBeNull();
  expect(status.queryByText("Some tasks need a plan.")).toBeNull();
});

test("a failed add keeps the dialog and its choices and says so", async () => {
  skills.add.mockRejectedValue(new Error("offline"));
  const { onCount } = renderView();

  fireEvent.click(await screen.findByRole("button", { name: "Add Note keeper" }));
  const dialog = dialogNamed("Note keeper");
  const space = dialog.getByRole("checkbox", {
    name: "Notes space with 2 pages",
  }) as HTMLInputElement;
  fireEvent.click(space);
  fireEvent.click(dialog.getByRole("button", { name: "Add skill" }));

  expect((await dialog.findByRole("alert")).textContent).toBe("Something went wrong.");
  expect(dialog.getByRole("button", { name: "Add skill" }).hasAttribute("disabled")).toBe(false);
  expect(space.checked).toBe(false);
  expect(screen.queryByRole("region", { name: "On Archive" })).toBeNull();
  expect(screen.getByRole("status").textContent).toBe("");
  expect(onCount).toHaveBeenLastCalledWith(0);
});

test("Cancel, the close button and Escape leave the library as it was", async () => {
  renderView();

  const opener = await screen.findByRole("button", { name: "Add Inbox manager" });
  const dismissals = [
    () => fireEvent.click(dialogNamed("Inbox manager").getByRole("button", { name: "Cancel" })),
    () => fireEvent.click(dialogNamed("Inbox manager").getByRole("button", { name: "Close" })),
    () => fireEvent(screen.getByRole("dialog"), new Event("cancel", { cancelable: true })),
  ];
  for (const dismiss of dismissals) {
    opener.focus();
    fireEvent.click(opener);
    expect(screen.getByRole("dialog", { name: "Inbox manager" })).toBeTruthy();
    dismiss();
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(opener));
  }
  expect(skills.add).not.toHaveBeenCalled();
});

test("while an add is in flight Escape waits, but a dialog the browser closed still goes", async () => {
  const pending = deferred<AddSkillResult>();
  skills.add.mockReturnValue(pending.promise);
  renderView();

  fireEvent.click(await screen.findByRole("button", { name: "Add Note keeper" }));
  const dialog = screen.getByRole("dialog", { name: "Note keeper" });
  const submit = within(dialog).getByRole("button", { name: "Add skill" });
  fireEvent.click(submit);
  expect(submit.textContent).toBe("Adding…");

  // Escape asks politely and is told to wait.
  fireEvent(dialog, new Event("cancel", { cancelable: true }));
  expect(screen.getByRole("dialog", { name: "Note keeper" })).toBe(dialog);

  // The browser closed it on its own (a repeated Escape): the view follows along.
  dialog.removeAttribute("open");
  fireEvent(dialog, new Event("close"));
  expect(screen.queryByRole("dialog")).toBeNull();

  // The add still lands.
  pending.resolve(added("note_keeper"));
  await waitFor(() =>
    expect(screen.getByRole("status").textContent).toContain("Note keeper added."),
  );
  expect(region("On Archive").getByRole("switch", { name: "Use Note keeper" })).toBeTruthy();
});

test("the switch turns a skill off and on, and the count follows", async () => {
  skills.list.mockResolvedValue({ skills: [botSkill("chief_of_staff")] });
  const off = deferred<{ skill: BotSkill }>();
  skills.update
    .mockReturnValueOnce(off.promise)
    .mockResolvedValueOnce({ skill: botSkill("chief_of_staff") });
  const { onCount } = renderView();

  const toggle = (await screen.findByRole("switch", {
    name: "Use Chief of staff",
  })) as HTMLInputElement;
  await waitFor(() => expect(onCount).toHaveBeenLastCalledWith(1));
  fireEvent.click(toggle);
  expect(skills.update).toHaveBeenLastCalledWith({
    botId: BOT.id,
    skillId: "chief_of_staff",
    enabled: false,
  });
  expect(toggle.disabled).toBe(true);
  off.resolve({ skill: botSkill("chief_of_staff", { enabled: false }) });

  await waitFor(() => expect(toggle.checked).toBe(false));
  expect(toggle.disabled).toBe(false);
  expect(cardOf(toggle).hasAttribute("data-off")).toBe(true);
  await waitFor(() => expect(onCount).toHaveBeenLastCalledWith(0));

  fireEvent.click(toggle);
  expect(skills.update).toHaveBeenLastCalledWith({
    botId: BOT.id,
    skillId: "chief_of_staff",
    enabled: true,
  });
  await waitFor(() => expect(toggle.checked).toBe(true));
  expect(cardOf(toggle).hasAttribute("data-off")).toBe(false);
  await waitFor(() => expect(onCount).toHaveBeenLastCalledWith(1));
});

test("a switch that fails says so on its card", async () => {
  skills.list.mockResolvedValue({ skills: [botSkill("chief_of_staff")] });
  skills.update.mockRejectedValue(new Error("offline"));
  renderView();

  const toggle = (await screen.findByRole("switch", {
    name: "Use Chief of staff",
  })) as HTMLInputElement;
  fireEvent.click(toggle);

  const card = within(cardOf(toggle));
  expect((await card.findByRole("alert")).textContent).toBe("Something went wrong.");
  expect(toggle.checked).toBe(true);
  expect(toggle.disabled).toBe(false);
});

test("View playbook reads an added skill's playbook, without a starter kit", async () => {
  skills.list.mockResolvedValue({ skills: [botSkill("chief_of_staff")] });
  renderView();

  const options = await screen.findByRole("button", { name: "Chief of staff options" });
  expect(options.getAttribute("aria-expanded")).toBe("false");
  const menu = await openMenu("Chief of staff");
  expect(options.getAttribute("aria-expanded")).toBe("true");
  expect(menu.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
    "View playbook",
    "Remove skill",
  ]);
  expect(document.activeElement).toBe(menu.getByRole("menuitem", { name: "View playbook" }));

  // Escape closes the menu and hands focus back to its button.
  fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
  expect(screen.queryByRole("menu")).toBeNull();
  expect(document.activeElement).toBe(options);

  fireEvent.click(
    (await openMenu("Chief of staff")).getByRole("menuitem", { name: "View playbook" }),
  );
  const dialog = dialogNamed("Chief of staff");
  expect(dialog.getByRole("heading", { name: "How to work" })).toBeTruthy();
  expect(dialog.queryByRole("button", { name: "Playbook" })).toBeNull();
  expect(dialog.queryByRole("group", { name: "Starter kit" })).toBeNull();
  expect(dialog.queryByRole("checkbox")).toBeNull();
  expect(dialog.queryByRole("button", { name: "Add skill" })).toBeNull();
  const closes = dialog.getAllByRole("button", { name: "Close" });
  expect(closes).toHaveLength(2);
  expect(document.activeElement).toBe(closes[1]);

  fireEvent.click(closes[1] as HTMLElement);
  expect(screen.queryByRole("dialog")).toBeNull();
  await waitFor(() => expect(document.activeElement).toBe(options));
  expect(skills.add).not.toHaveBeenCalled();
});

test("removing asks first; Cancel keeps the skill and Remove puts it back in the library", async () => {
  skills.list.mockResolvedValue({ skills: [botSkill("chief_of_staff")] });
  skills.remove.mockResolvedValue({ ok: true });
  const { onCount } = renderView();

  const options = await screen.findByRole("button", { name: "Chief of staff options" });
  fireEvent.click(
    (await openMenu("Chief of staff")).getByRole("menuitem", { name: "Remove skill" }),
  );
  let confirm = within(
    screen.getByRole("group", { name: "Remove Chief of staff? Its tasks and pages stay." }),
  );
  expect(document.activeElement).toBe(confirm.getByRole("button", { name: "Cancel" }));
  fireEvent.click(confirm.getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("group", { name: /^Remove/ })).toBeNull();
  expect(document.activeElement).toBe(options);

  // Escape steps out of the question too.
  fireEvent.click(
    (await openMenu("Chief of staff")).getByRole("menuitem", { name: "Remove skill" }),
  );
  fireEvent.keyDown(screen.getByRole("group", { name: /^Remove/ }), { key: "Escape" });
  expect(screen.queryByRole("group", { name: /^Remove/ })).toBeNull();
  expect(skills.remove).not.toHaveBeenCalled();

  fireEvent.click(
    (await openMenu("Chief of staff")).getByRole("menuitem", { name: "Remove skill" }),
  );
  confirm = within(screen.getByRole("group", { name: /^Remove/ }));
  fireEvent.click(confirm.getByRole("button", { name: "Remove" }));
  expect(skills.remove).toHaveBeenCalledWith({ botId: BOT.id, skillId: "chief_of_staff" });

  const add = await screen.findByRole("button", { name: "Add Chief of staff" });
  expect(screen.queryByRole("region", { name: "On Archive" })).toBeNull();
  await waitFor(() => expect(document.activeElement).toBe(add));
  await waitFor(() => expect(onCount).toHaveBeenLastCalledWith(0));
});

test("a failed remove keeps the skill and says so on its card", async () => {
  skills.list.mockResolvedValue({ skills: [botSkill("bug_triage")] });
  skills.remove.mockRejectedValue(new Error("offline"));
  renderView();

  fireEvent.click((await openMenu("Bug triage")).getByRole("menuitem", { name: "Remove skill" }));
  fireEvent.click(screen.getByRole("button", { name: "Remove" }));

  const toggle = screen.getByRole("switch", { name: "Use Bug triage" });
  const card = within(cardOf(toggle));
  expect((await card.findByRole("alert")).textContent).toBe("Something went wrong.");
  expect(screen.queryByRole("group", { name: /^Remove/ })).toBeNull();
  expect(card.getByText(catalog("bug_triage").description)).toBeTruthy();
  await waitFor(() =>
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Bug triage options" })),
  );
});

test("a failed load offers Try again", async () => {
  skills.list
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({ skills: [botSkill("paid_media")] });
  const { onCount } = renderView();

  const failure = within(await screen.findByRole("alert"));
  expect(failure.getByText("Couldn’t load skills.")).toBeTruthy();
  expect(onCount).not.toHaveBeenCalled();
  expect(screen.queryByRole("region", { name: "Library" })).toBeNull();

  fireEvent.click(failure.getByRole("button", { name: "Try again" }));
  expect(await screen.findByRole("switch", { name: "Use Paid media" })).toBeTruthy();
  expect(screen.queryByText("Couldn’t load skills.")).toBeNull();
  expect(skills.list).toHaveBeenCalledTimes(2);
  await waitFor(() => expect(onCount).toHaveBeenLastCalledWith(1));
});
