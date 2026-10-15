import type { Bot } from "@hush/contracts";
import { expect, test, vi } from "vitest";
import type { CommandActions } from "./commands";
import { workspaceCommands } from "./commands";

const bot = (id: string, overrides: Partial<Bot> = {}): Bot => ({
  id,
  name: id,
  description: "",
  character: "hush",
  createdAt: "2026-01-01T00:00:00.000Z",
  ...overrides,
});

const actions = (): CommandActions => ({
  openOverview: vi.fn(),
  openAssistant: vi.fn(),
  openBot: vi.fn(),
  openArea: vi.fn(),
  newBot: vi.fn(),
  showView: vi.fn(),
  showComputer: vi.fn(),
});

test("lists home, the assistant, every bot but the assistant, the areas and new bot", () => {
  const bots = [
    bot("hush", { isWorkspaceAssistant: true, name: "Hush" }),
    bot("a", { name: "Archive", description: "Keeps notes." }),
    bot("a-task", { name: "Sort", parentBotId: "a" }),
    bot("orphan", { name: "Lost", parentBotId: "gone" }),
  ];
  const commands = workspaceCommands(bots, undefined, actions());
  expect(commands.map((command) => command.id)).toEqual([
    "home",
    "workspace-assistant",
    "bot-a",
    "bot-a-task",
    "bot-orphan",
    "threads",
    "gather",
    "spaces",
    "mailbox",
    "team",
    "settings",
    "new-bot",
  ]);
  expect(commands.find((command) => command.id === "bot-a")?.detail).toBe("Keeps notes.");
  expect(commands.find((command) => command.id === "bot-a-task")?.detail).toBe("Archive · Task");
  expect(commands.find((command) => command.id === "bot-orphan")?.detail).toBe("Bot · Task");
});

test("a selected bot adds its views and computer, each naming the bot", () => {
  const acted = actions();
  const selected = bot("a", { name: "Archive" });
  const commands = workspaceCommands([selected], selected, acted);
  const ids = commands.map((command) => command.id);
  expect(ids.slice(-4)).toEqual(["view-chat", "view-schedule", "view-skills", "computer"]);
  expect(commands.find((command) => command.id === "view-skills")?.detail).toBe(
    "Archive · Manage bot capabilities",
  );
  commands.find((command) => command.id === "view-schedule")?.onSelect();
  expect(acted.showView).toHaveBeenCalledWith("schedule");
  commands.find((command) => command.id === "computer")?.onSelect();
  expect(acted.showComputer).toHaveBeenCalledOnce();
  commands.find((command) => command.id === "bot-a")?.onSelect();
  expect(acted.openBot).toHaveBeenCalledWith("a");
  commands.find((command) => command.id === "team")?.onSelect();
  expect(acted.openArea).toHaveBeenCalledWith("team");
});
