/** Long enough for a few words, short enough for the sidebar. */
const NAME_FROM_MESSAGE_MAX = 32;

const TRAILING = /[\s.,;:!?…'"“”‘’()-]+$/u;

/**
 * The name a new bot takes when its owner leaves it unnamed: the opening words
 * of its first message, cut at a word and never longer than a sidebar row.
 */
export function nameFromMessage(text: string): string {
  const line = (text.trim().split("\n")[0] ?? "").replace(/\s+/g, " ").trim();
  // Counted in code points, so a cut never splits an emoji or other astral character.
  const chars = Array.from(line);
  let name = line;
  if (chars.length > NAME_FROM_MESSAGE_MAX) {
    const cut = chars.slice(0, NAME_FROM_MESSAGE_MAX + 1).join("");
    const space = cut.lastIndexOf(" ");
    name = space > 0 ? cut.slice(0, space) : chars.slice(0, NAME_FROM_MESSAGE_MAX).join("");
  }
  return name.replace(TRAILING, "") || "New bot";
}
