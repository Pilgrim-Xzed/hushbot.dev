import { expect, test } from "vitest";
import { suggestTeamNames, TEAM_NAMES } from "./team-names";

/** A repeatable sequence in [0, 1). */
function seeded(values: readonly number[]) {
  let index = 0;
  return () => values[index++ % values.length] ?? 0;
}

test("suggestions are distinct two-word names from the list", () => {
  const names = suggestTeamNames(3, seeded([0.9, 0.1, 0.5]));
  expect(names).toHaveLength(3);
  expect(new Set(names).size).toBe(3);
  for (const name of names) {
    expect(TEAM_NAMES).toContain(name);
    expect(name.split(" ")).toHaveLength(2);
  }
  expect(new Set(TEAM_NAMES).size).toBe(TEAM_NAMES.length);
});

test("an injected random makes suggestions deterministic", () => {
  const values = [0.42, 0.07, 0.93];
  expect(suggestTeamNames(3, seeded(values))).toEqual(suggestTeamNames(3, seeded(values)));
  expect(suggestTeamNames(3, () => 0)).toEqual(TEAM_NAMES.slice(0, 3));
});

test("a reshuffle avoids the names already shown while enough remain", () => {
  const shown = suggestTeamNames(3, () => 0);
  const next = suggestTeamNames(3, () => 0, shown);
  expect(next.some((name) => shown.includes(name))).toBe(false);

  // Excluding almost everything falls back to the whole list rather than coming up short.
  const nearlyAll = TEAM_NAMES.slice(0, TEAM_NAMES.length - 1);
  expect(suggestTeamNames(3, () => 0.5, nearlyAll)).toHaveLength(3);
});

test("never more names than exist", () => {
  expect(suggestTeamNames(TEAM_NAMES.length + 5, Math.random)).toHaveLength(TEAM_NAMES.length);
});
