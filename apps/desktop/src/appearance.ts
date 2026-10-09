/**
 * The persisted last theme: `appearance.json` in userData holds `{"theme":
 * "light"|"dark"}` and nothing else, written when the renderer reports its
 * theme over IPC, read before the main window exists so its first paint is
 * already the right paper. Pure, like the pet's position parsers.
 */

export type Theme = "light" | "dark";

/** The theme file never needs more than this; anything larger is not ours. */
export const MAX_APPEARANCE_BYTES = 64;

/** A renderer-reported theme; null for anything but the two literals. */
export function parseTheme(raw: unknown): Theme | null {
  return raw === "light" || raw === "dark" ? raw : null;
}

/** The appearance file's text: the theme and nothing else. */
export function formatStoredTheme(theme: Theme): string {
  return JSON.stringify({ theme });
}

/** The theme read back from disk; null for anything else, including no file. */
export function parseStoredTheme(text: string | null): Theme | null {
  if (text === null) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  return parseTheme((raw as Record<string, unknown>).theme);
}
