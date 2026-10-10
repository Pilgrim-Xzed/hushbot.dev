/**
 * The persisted appearance: `appearance.json` in userData holds the last
 * theme, `{"theme": "light"|"dark"}`, and the text size, `{"textSize": 1.1}`,
 * and nothing else. Both are written when the renderer reports them over IPC
 * and read before the main window exists, so its first paint is already the
 * right paper at the right size. Pure, like the pet's position parsers.
 */

export type Theme = "light" | "dark";

/**
 * The interface sizes the renderer may ask for, as zoom factors; 1 is the
 * design's own size. apps/web/src/lib/text-size.ts offers the same steps.
 */
export const TEXT_SIZES = [0.9, 1, 1.1, 1.25, 1.4] as const;
export type TextSize = (typeof TEXT_SIZES)[number];

/** The appearance file never needs more than this; anything larger is not ours. */
export const MAX_APPEARANCE_BYTES = 64;

/** A renderer-reported theme; null for anything but the two literals. */
export function parseTheme(raw: unknown): Theme | null {
  return raw === "light" || raw === "dark" ? raw : null;
}

/** A renderer-asked text size; null for anything but one of the steps. */
export function parseTextSize(raw: unknown): TextSize | null {
  return TEXT_SIZES.find((size) => size === raw) ?? null;
}

export type StoredAppearance = { theme: Theme | null; textSize: TextSize | null };

/** The appearance file's text: what is known of the theme and the text size, and nothing else. */
export function formatStoredAppearance(appearance: StoredAppearance): string {
  return JSON.stringify({
    ...(appearance.theme ? { theme: appearance.theme } : {}),
    ...(appearance.textSize ? { textSize: appearance.textSize } : {}),
  });
}

/** The appearance read back from disk; each part null when missing or not ours. */
export function parseStoredAppearance(text: string | null): StoredAppearance {
  const none = { theme: null, textSize: null };
  if (text === null) return none;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return none;
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return none;
  const record = raw as Record<string, unknown>;
  return { theme: parseTheme(record.theme), textSize: parseTextSize(record.textSize) };
}
