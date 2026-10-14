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

export function botArt({ character }: { character: BotCharacter }): string {
  return `/assets/bots/${character}-confidential.png`;
}
