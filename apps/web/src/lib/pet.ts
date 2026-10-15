import type { Bot, ChatPreview, RunStatus } from "@hush/contracts";
import { RUN_ACTIVE_STATUSES } from "@hush/contracts";
import { unreadCount } from "./chat-seen";
import { awaitsAnswer } from "./question";

const ACTIVE_STATUSES: readonly RunStatus[] = RUN_ACTIVE_STATUSES;

/** Previews are the pet's only feed: per-bot streams would starve the main window's connections. */
export const PET_POLL_MS = 5_000;
/** A reply is on its way: look again sooner. */
export const PET_POLL_ACTIVE_MS = 2_000;

/** Milliseconds since the epoch, or -Infinity for a missing or unreadable date. */
function time(iso: string | undefined): number {
  const parsed = iso === undefined ? Number.NaN : Date.parse(iso);
  return Number.isNaN(parsed) ? Number.NEGATIVE_INFINITY : parsed;
}

/** A queued or running reply. */
export function isWorking(preview: ChatPreview | undefined): boolean {
  const status = preview?.run?.status;
  return status !== undefined && ACTIVE_STATUSES.includes(status);
}

export function anyWorking(previews: readonly ChatPreview[]): boolean {
  return previews.some(isWorking);
}

/**
 * The bot with the newest activity: its latest message, its latest run, or
 * its creation. Seqs are per bot, so only timestamps compare across bots.
 * Previews list every owned bot; one whose details are not loaded is skipped.
 */
export function mostRecentBotId(
  bots: readonly Pick<Bot, "id" | "createdAt">[],
  previews: readonly ChatPreview[],
): string | undefined {
  const byId = new Map(bots.map((bot) => [bot.id, bot]));
  let best: { id: string; at: number } | undefined;
  for (const preview of previews) {
    const bot = byId.get(preview.botId);
    if (!bot) continue;
    const at = Math.max(
      time(bot.createdAt),
      time(preview.message?.createdAt),
      time(preview.run?.createdAt),
    );
    if (!best || at > best.at) best = { id: bot.id, at };
  }
  return best?.id;
}

/** The bot asked its owner to step in on its computer, or stopped on a question for them. */
export function needsYou(preview: ChatPreview): boolean {
  return preview.control.request !== null || awaitsAnswer(preview);
}

/** Per bot, the seqs of the owner's own messages sent past its seen mark. */
export type OwnSeqs = Readonly<Record<string, readonly number[]>>;

/** Unread messages in one chat, leaving out the owner's own. */
function unread(
  preview: ChatPreview,
  seen: Readonly<Record<string, number>>,
  own: OwnSeqs,
): number {
  const mark = seen[preview.botId];
  const latest = preview.message?.seq;
  const count = unreadCount(mark, latest);
  if (count === 0 || mark === undefined || latest === undefined) return count;
  const mine = (own[preview.botId] ?? []).filter((seq) => seq > mark && seq <= latest).length;
  return Math.max(0, count - mine);
}

/** Unread messages across every bot, plus each bot that needs you. */
export function bellCount(
  previews: readonly ChatPreview[],
  seen: Readonly<Record<string, number>>,
  own: OwnSeqs = {},
): number {
  let count = 0;
  for (const preview of previews) {
    count += unread(preview, seen, own);
    if (needsYou(preview)) count += 1;
  }
  return count;
}

/** Where the bell leads: the first bot that needs you, else the newest unread chat. */
export function bellTarget(
  previews: readonly ChatPreview[],
  seen: Readonly<Record<string, number>>,
  own: OwnSeqs = {},
): string | undefined {
  const waiting = previews.find(needsYou);
  if (waiting) return waiting.botId;
  let best: { id: string; at: number } | undefined;
  for (const preview of previews) {
    if (unread(preview, seen, own) === 0) continue;
    const at = time(preview.message?.createdAt);
    if (!best || at > best.at) best = { id: preview.botId, at };
  }
  return best?.id;
}
