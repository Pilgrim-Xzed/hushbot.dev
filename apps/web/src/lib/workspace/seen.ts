import type { Bot, ChatPreview } from "@hush/contracts";
import type { Accessor } from "solid-js";
import { createEffect, createSignal, onCleanup } from "solid-js";
import { loadSeen, mergeSeen, SEEN_STORAGE_KEY, saveSeen } from "../chat-seen";

/**
 * A bot first seen on this device adopts its current seq silently, so only
 * messages that arrive afterwards count as unread. Null when nothing is new.
 */
export function adoptSeen(
  seen: Readonly<Record<string, number>>,
  bots: readonly Bot[],
  previews: Readonly<Record<string, ChatPreview>>,
): Record<string, number> | null {
  let adopted: Record<string, number> | null = null;
  for (const bot of bots) {
    if (seen[bot.id] !== undefined) continue;
    const preview = previews[bot.id];
    if (!preview) continue;
    adopted = adopted ?? { ...seen };
    adopted[bot.id] = preview.message?.seq ?? 0;
  }
  return adopted;
}

/** The open chat is read as it renders: its mark moves to the latest message. Null when it already had. */
export function advanceSeen(
  seen: Readonly<Record<string, number>>,
  botId: string,
  latest: number | undefined,
): Record<string, number> | null {
  if (latest === undefined) return null;
  const known = seen[botId];
  if (known !== undefined && known >= latest) return null;
  return { ...seen, [botId]: latest };
}

/** Another window's marks merged in; the same map when nothing moved. */
export function mergeStoredSeen(
  current: Record<string, number>,
  stored: Readonly<Record<string, number>>,
): Record<string, number> {
  const merged = mergeSeen(current, stored);
  return Object.entries(merged).every(([botId, seq]) => current[botId] === seq) ? current : merged;
}

export type SeenMarksOptions = {
  bots: Accessor<readonly Bot[]>;
  previews: Accessor<Readonly<Record<string, ChatPreview>>>;
  selectedId: Accessor<string | undefined>;
  /** The open chat is on screen and being read. */
  reading: Accessor<boolean>;
};

/**
 * The last message seq this device saw per bot, persisted and shared with
 * other windows (the desktop pet); drives the unread badges.
 */
export function createSeenMarks(options: SeenMarksOptions): Accessor<Record<string, number>> {
  const [seen, setSeen] = createSignal<Record<string, number>>(loadSeen());

  createEffect(() => {
    const adopted = adoptSeen(seen(), options.bots(), options.previews());
    if (adopted) setSeen(saveSeen(adopted));
  });

  const onStorage = (event: StorageEvent) => {
    if (event.key !== SEEN_STORAGE_KEY && event.key !== null) return;
    setSeen((current) => mergeStoredSeen(current, loadSeen()));
  };
  window.addEventListener("storage", onStorage);
  onCleanup(() => window.removeEventListener("storage", onStorage));

  createEffect(() => {
    const botId = options.selectedId();
    if (!options.reading() || !botId) return;
    const advanced = advanceSeen(seen(), botId, options.previews()[botId]?.message?.seq);
    if (advanced) setSeen(saveSeen(advanced));
  });

  return seen;
}
