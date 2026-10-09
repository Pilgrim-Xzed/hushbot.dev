import type { BotCharacter } from "@hush/contracts";

export const CHARACTER_LABELS: Record<BotCharacter, string> = {
  hush: "Hush",
  lens: "Lens",
  scout: "Scout",
  patch: "Patch",
};

export function botArt({ character }: { character: BotCharacter }): string {
  return `/assets/bots/${character}-confidential.png`;
}
