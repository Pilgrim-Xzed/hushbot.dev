import type { BotCharacter } from "@hush/contracts";

export const CHARACTER_LABELS: Record<BotCharacter, string> = {
  hush: "Hush",
  lens: "Lens",
  scout: "Scout",
  patch: "Patch",
};

/** What each look is like to work with, in a few words; the model hears the same tone. */
export const CHARACTER_TRAITS: Record<BotCharacter, string> = {
  hush: "Calm and discreet",
  lens: "Analytical and precise",
  scout: "Curious and resourceful",
  patch: "Hands-on and practical",
};

/** How much of a name the chat header shows, so breadcrumbs and actions keep their room. */
export const HEADER_NAME_LENGTH = 5;

/** A name cut to the header's length by visible character, with an ellipsis when cut. */
export function headerName(name: string): string {
  const characters = Array.from(
    new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(name),
    (part) => part.segment,
  );
  if (characters.length <= HEADER_NAME_LENGTH) return name;
  return `${characters.slice(0, HEADER_NAME_LENGTH).join("").trimEnd()}…`;
}

export function botArt({ character }: { character: BotCharacter }): string {
  return `/assets/bots/${character}-confidential.png`;
}
