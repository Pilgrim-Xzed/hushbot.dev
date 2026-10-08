/**
 * Per-device read tracking: the last message seq seen in each bot's chat.
 * Stored values carry opaque bot ids and numbers only — never message content.
 */

/** Same-origin windows (the desktop pet, the main window) share these marks. */
export const SEEN_STORAGE_KEY = "hush-chat-seen";

/** A per-device convenience only; absent or blocked storage means nothing was seen here yet. */
export function loadSeen(): Record<string, number> {
  try {
    const raw = localStorage.getItem(SEEN_STORAGE_KEY);
    if (raw === null) return {};
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const seen: Record<string, number> = {};
    for (const [botId, seq] of Object.entries(parsed)) {
      if (typeof seq === "number" && Number.isFinite(seq)) seen[botId] = seq;
    }
    return seen;
  } catch {
    return {};
  }
}

/** Marks only move forward: each bot keeps the higher of the two seqs. */
export function mergeSeen(
  current: Record<string, number>,
  incoming: Record<string, number>,
): Record<string, number> {
  const merged = { ...current };
  for (const [botId, seq] of Object.entries(incoming)) {
    const known = merged[botId];
    if (known === undefined || seq > known) merged[botId] = seq;
  }
  return merged;
}

/**
 * Merges into what is stored, so another window's newer marks survive this
 * write. Returns the map as stored.
 */
export function saveSeen(seen: Record<string, number>): Record<string, number> {
  const merged = mergeSeen(loadSeen(), seen);
  try {
    localStorage.setItem(SEEN_STORAGE_KEY, JSON.stringify(merged));
  } catch {
    // Storage may be unavailable; unread tracking still works for this session.
  }
  return merged;
}

/** New messages since the chat was last seen; an unknown side means none. */
export function unreadCount(
  lastSeenSeq: number | undefined,
  latestSeq: number | undefined,
): number {
  if (lastSeenSeq === undefined || latestSeq === undefined) return 0;
  return Math.max(0, latestSeq - lastSeenSeq);
}

export function formatUnread(count: number): string {
  return count > 99 ? "99+" : String(count);
}
