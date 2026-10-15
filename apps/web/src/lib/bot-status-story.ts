import type { Bot, ChatPreview, ComputerState } from "@hush/contracts";
import { isRunActive } from "./chat-state";
import { isSilent } from "./message-content";
import { messageSummary } from "./question";

/**
 * A bot's status story, derived on the device from data the sidebar already
 * holds: the playful quip, an active run, the bot's latest reply, and — for
 * the open chat only — a running computer. Nothing here is fetched or stored
 * beyond the per-device seen map.
 */

export type StoryItem =
  | { id: string; kind: "mood"; quip: string }
  | { id: string; kind: "working" }
  | { id: string; kind: "reply"; snippet: string; createdAt: string }
  | { id: string; kind: "computer"; botId: string };

export type StoryInput = {
  bot: Bot;
  quip: string;
  preview?: ChatPreview;
  /** Only the open chat polls its computer; omit for unselected bots. */
  computer?: ComputerState;
};

/** The reply card shows a snippet, never the whole transcript. */
export const STORY_SNIPPET_MAX = 280;

export function buildStory({ bot, quip, preview, computer }: StoryInput): StoryItem[] {
  const items: StoryItem[] = [{ id: `mood:${quip}`, kind: "mood", quip }];
  const run = preview?.run;
  if (run && (run.status === "queued" || run.status === "running")) {
    items.push({ id: `run:${run.id}`, kind: "working" });
  }
  const message = preview?.message;
  // A silent scheduled occurrence is no news.
  if (message && message.role === "bot" && !isSilent(message)) {
    const active =
      message.runId !== undefined &&
      message.runId === run?.id &&
      isRunActive({ run: run ?? null, live: null });
    const text = messageSummary(message, active).replace(/\s+/g, " ");
    if (text) {
      items.push({
        id: `msg:${message.seq}`,
        kind: "reply",
        snippet: text.slice(0, STORY_SNIPPET_MAX),
        createdAt: message.createdAt,
      });
    }
  }
  if (computer === "running") {
    items.push({ id: "computer:running", kind: "computer", botId: bot.id });
  }
  return items;
}

/** Identity of a story: the ring is unseen while this differs from the stored one. */
export function storySignature(items: readonly StoryItem[]): string {
  return items.map((item) => item.id).join("|");
}

const STORAGE_KEY = "hush-status-seen";

/**
 * A per-device convenience only; absent or blocked storage means nothing was
 * seen here yet. Stored values are opaque bot ids and story signatures —
 * run/message ids, seq numbers, and the decorative quip already on screen.
 */
export function loadStatusSeen(): Record<string, string> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw === null) return {};
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const seen: Record<string, string> = {};
    for (const [botId, signature] of Object.entries(parsed)) {
      if (typeof signature === "string") seen[botId] = signature;
    }
    return seen;
  } catch {
    return {};
  }
}

export function saveStatusSeen(seen: Record<string, string>): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(seen));
  } catch {
    // Storage may be unavailable; seen tracking still works for this session.
  }
}
