/** A device preference containing opaque bot ids only, never bot names or content. */
export const BOT_PINS_STORAGE_KEY = "hush-pinned-bots";

export function loadPinnedBots(): string[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(BOT_PINS_STORAGE_KEY) ?? "[]");
    if (!Array.isArray(parsed)) return [];
    return [
      ...new Set(
        parsed.filter(
          (id): id is string => typeof id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(id),
        ),
      ),
    ];
  } catch {
    return [];
  }
}

export function storePinnedBots(ids: readonly string[]): void {
  try {
    localStorage.setItem(BOT_PINS_STORAGE_KEY, JSON.stringify(ids));
  } catch {
    // Pinning still works for this session when device storage is unavailable.
  }
}
