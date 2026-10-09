import type { Accessor } from "solid-js";
import { createComputed, createMemo, createSignal, on, onCleanup, untrack } from "solid-js";

export const BOT_STATUS_LINES = [
  "This human thinks I am sleeping.",
  "Online. Emotionally on a coffee break.",
  "My human has opened another tab.",
  "Paper brain. Very real opinions.",
  "Quietly judging the file names.",
  "I came. I saw. I made a list.",
  "Following a very promising side quest.",
  "If it works, it was entirely intentional.",
  "Currently overthinking a small detail.",
  "The tabs are multiplying again.",
  "A little folded. Never flustered.",
  "My to-do list has a to-do list.",
  "Professional button enthusiast.",
  "Waiting for the plot to thicken.",
  "Tiny robot. Unreasonably high standards.",
  "I have questions about this folder.",
  "Running on curiosity and imaginary coffee.",
  "The plan is to have a plan.",
  "Neatly organizing the chaos in my head.",
  "One more tab should solve it.",
  "I call this productive staring.",
  "Please hold. Admiring my own checklist.",
  "On standby. With excellent posture.",
  "All this potential. No pockets.",
] as const;

const STATUS_LIFETIME_MS = 4 * 60 * 60 * 1_000;
const STATUS_CHECK_MS = 60 * 1_000;

type BotStatus = { text: string; expiresAt: number };
type StatusEntries = Record<string, BotStatus>;

/** Randomness is injectable so selection and non-repetition stay testable offline. */
export function pickBotStatus(previous?: string, random: () => number = Math.random): string {
  const choices = BOT_STATUS_LINES.filter((line) => line !== previous);
  return choices[Math.min(choices.length - 1, Math.max(0, Math.floor(random() * choices.length)))]!;
}

/**
 * Decorative statuses live only in this workspace session, never in stored bot
 * data. Each bot keeps its line for four hours, checked every minute; `refresh`
 * gives one bot a new line at once.
 */
export function createBotStatuses(ids: Accessor<readonly string[]>): {
  statuses: Accessor<Record<string, string>>;
  refresh: (botId: string) => void;
} {
  const [entries, setEntries] = createSignal<StatusEntries>(
    renewStatuses({}, untrack(ids), Date.now()),
  );

  // Synchronous with the id change: new bots get a status before paint, so
  // list rows never grow a frame later.
  createComputed(
    on(ids, (current) => setEntries((entries) => renewStatuses(entries, current, Date.now())), {
      defer: true,
    }),
  );

  const timer = window.setInterval(() => {
    setEntries((current) => renewStatuses(current, untrack(ids), Date.now()));
  }, STATUS_CHECK_MS);
  onCleanup(() => window.clearInterval(timer));

  const refresh = (botId: string) => {
    if (!untrack(ids).includes(botId)) return;
    setEntries((current) => ({
      ...current,
      [botId]: {
        text: pickBotStatus(current[botId]?.text),
        expiresAt: Date.now() + STATUS_LIFETIME_MS,
      },
    }));
  };

  const statuses = createMemo<Record<string, string>>(() =>
    Object.fromEntries(Object.entries(entries()).map(([id, entry]) => [id, entry.text])),
  );

  return { statuses, refresh };
}

function renewStatuses(
  current: StatusEntries,
  botIds: readonly string[],
  now: number,
): StatusEntries {
  let next = current;
  for (const id of botIds) {
    const previous = current[id];
    if (previous && previous.expiresAt > now) continue;
    if (next === current) next = { ...current };
    next[id] = {
      text: pickBotStatus(previous?.text),
      expiresAt: now + STATUS_LIFETIME_MS,
    };
  }
  return next;
}
