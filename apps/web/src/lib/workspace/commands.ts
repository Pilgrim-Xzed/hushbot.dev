import type { Bot } from "@hush/contracts";
import type { WorkspaceCommand } from "../../CommandPalette";
import type { WorkspaceArea } from "../../WorkspaceRail";
import { botArt, CHARACTER_LABELS } from "../bot-identity";
import type { StageView } from "../types";

export type CommandActions = {
  openOverview: () => void;
  openAssistant: () => void;
  openBot: (botId: string) => void;
  openArea: (area: Exclude<WorkspaceArea, "bots">) => void;
  newBot: () => void;
  showView: (view: StageView) => void;
  showComputer: () => void;
};

const AREAS = [
  ["threads", "Threads", "Follow up on bot replies"],
  ["gather", "Gather", "Talk with your workspace"],
  ["spaces", "Spaces", "Pages and shared knowledge"],
  ["mailbox", "Mailbox", "Shared workspace inbox"],
  ["team", "Teams", "People and workspace access"],
  ["settings", "Settings", "Appearance and account"],
] as const;

const VIEWS = [
  ["chat", "Chat", "Continue the conversation"],
  ["schedule", "Schedule", "Recurring tasks and reminders"],
  ["skills", "Skills", "Manage bot capabilities"],
] as const;

/** Everything the command palette can open, in its fixed order. */
export function workspaceCommands(
  bots: readonly Bot[],
  selected: Bot | undefined,
  actions: CommandActions,
): WorkspaceCommand[] {
  return [
    {
      id: "home",
      label: "Home",
      detail: "Workspace overview",
      keywords: "dashboard activity",
      onSelect: actions.openOverview,
    },
    {
      id: "workspace-assistant",
      label: "Hush",
      detail: "Workspace assistant",
      keywords: "parent assistant workspace chat",
      image: botArt({ character: "hush" }),
      onSelect: actions.openAssistant,
    },
    ...bots
      .filter((bot) => !bot.isWorkspaceAssistant)
      .map((bot) => ({
        id: `bot-${bot.id}`,
        label: bot.name,
        detail: bot.parentBotId
          ? `${bots.find((parent) => parent.id === bot.parentBotId)?.name ?? "Bot"} · ${bot.threadSourceMessageId ? "Thread" : "Task"}`
          : bot.description || "Open conversation",
        keywords: `bot chat ${CHARACTER_LABELS[bot.character]}`,
        image: botArt(bot),
        onSelect: () => actions.openBot(bot.id),
      })),
    ...AREAS.map(([target, label, detail]) => ({
      id: target,
      label,
      detail,
      onSelect: () => actions.openArea(target),
    })),
    {
      id: "new-bot",
      label: "New bot",
      detail: "Create a new companion",
      keywords: "add create",
      onSelect: actions.newBot,
    },
    ...(selected
      ? VIEWS.map(([view, label, detail]) => ({
          id: `view-${view}`,
          label,
          detail: `${selected.name} · ${detail}`,
          onSelect: () => actions.showView(view),
        }))
      : []),
    ...(selected
      ? [
          {
            id: "computer",
            label: "Computer",
            detail: `${selected.name} · Open the desktop`,
            onSelect: actions.showComputer,
          },
        ]
      : []),
  ];
}
