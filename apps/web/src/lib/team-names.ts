/** Quiet two-word names offered on the team step. Never sent anywhere unless picked. */
export const TEAM_NAMES: readonly string[] = [
  "Quiet Harbor",
  "Paper Lantern",
  "Night Shift",
  "Velvet Static",
  "Low Signal",
  "Blind Spot",
  "Soft Landing",
  "Still Water",
  "Dead Drop",
  "Back Room",
  "Grey Market",
  "Hidden Track",
  "Slow Burn",
  "Small Hours",
  "Silent Partner",
  "Folded Note",
  "Closed Circuit",
  "Safe House",
  "Lamp Light",
  "North Window",
  "Cold Coffee",
  "Margin Notes",
  "Under Wraps",
  "Sealed Room",
];

/**
 * `count` distinct names, avoiding `exclude` while enough remain, so a
 * reshuffle always shows something new. Deterministic under an injected random.
 */
export function suggestTeamNames(
  count: number,
  random: () => number = Math.random,
  exclude: readonly string[] = [],
): string[] {
  const fresh = TEAM_NAMES.filter((name) => !exclude.includes(name));
  const pool = fresh.length >= count ? fresh : [...TEAM_NAMES];
  const picked: string[] = [];
  for (let index = 0; index < Math.min(count, pool.length); index += 1) {
    // A partial Fisher–Yates shuffle: each pick swaps into the settled prefix.
    const swap = index + Math.floor(random() * (pool.length - index));
    const chosen = pool[swap] as string;
    pool[swap] = pool[index] as string;
    pool[index] = chosen;
    picked.push(chosen);
  }
  return picked;
}
