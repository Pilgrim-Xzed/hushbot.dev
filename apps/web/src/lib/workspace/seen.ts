import type { Bot, ChatPreview } from "@hush/contracts";
import type { Accessor } from "solid-js";
import { createEffect, createSignal, onCleanup } from "solid-js";
import { loadSeen, mergeSeen, SEEN_STORAGE_KEY, saveSeen } from "../chat-seen";

/** The chat's latest seq, silent occurrences included; an older server tells only its message's. */
export function latestSeq(preview: ChatPreview): number | undefined {
  return preview.seq ?? preview.message?.seq;
}

/**
 * A bot first seen on this device adopts its current seq silently, so only
 * messages that arrive afterwards count as unread; a known bot whose only
 * news since its mark is silent occurrences moves past them, so they never
 * count. Null when nothing is new.
 */
export function adoptSeen(
  seen: Readonly<Record<string, number>>,
  bots: readonly Bot[],
  previews: Readonly<Record<string, ChatPreview>>,
): Record<string, number> | null {
  let adopted: Record<string, number> | null = null;
  for (const bot of bots) {
    const preview = previews[bot.id];
    if (!preview) continue;
    const known = seen[bot.id];
    const latest = latestSeq(preview) ?? 0;
    const spoken = preview.message?.seq ?? 0;
    if (known !== undefined && (known < spoken || known >= latest)) continue;
    adopted = adopted ?? { ...seen };
    adopted[bot.id] = latest;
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
    const preview = options.previews()[botId];
    const advanced = advanceSeen(seen(), botId, preview ? latestSeq(preview) : undefined);
    if (advanced) setSeen(saveSeen(advanced));
  });

  return seen;
}
