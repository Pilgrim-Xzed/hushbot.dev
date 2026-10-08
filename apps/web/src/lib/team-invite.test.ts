import { afterEach, expect, test } from "vitest";
import { clearTeamInvite, parseTeamInvite } from "./team-invite";

// Deliberately fake bearer credentials; no real invitation is used by these tests.
const TOKEN = "A".repeat(43);

afterEach(() => {
  window.history.replaceState(null, "", "/");
});

test("accepts one correctly formed invitation in a URL fragment", () => {
  expect(parseTeamInvite(`#invite=${TOKEN}`)).toBe(TOKEN);
  expect(parseTeamInvite(`invite=${TOKEN}`)).toBe(TOKEN);
  const varied = `${"aZ09_-".repeat(7)}A`;
  expect(parseTeamInvite(`#invite=${varied}`)).toBe(varied);
});

test.each([
  "",
  "#",
  "#invite=",
  `#invite=${"A".repeat(42)}`,
  `#invite=${"A".repeat(44)}`,
  `#invite=${"A".repeat(42)}+`,
  `#invite=${"A".repeat(42)}%2F`,
  `#invite=${"A".repeat(42)}%3D`,
  `#invite=${TOKEN}%20`,
  `#invite=${TOKEN}&invite=${TOKEN}`,
  `#invite=${TOKEN}&view=chat`,
  `#other=value&invite=${TOKEN}`,
  `#Invite=${TOKEN}`,
  `#view=chat&bot=test-bot`,
])("rejects ambiguous or malformed invitation input %#", (hash) => {
  expect(parseTeamInvite(hash)).toBeNull();
});

test("clearing replaces the current history entry and preserves unrelated path, query, and state", () => {
  const state = { testMarker: "kept" };
  window.history.replaceState(state, "", `/workspace?view=test#invite=${TOKEN}`);
  const entries = window.history.length;
  clearTeamInvite();
  expect(window.location.pathname).toBe("/workspace");
  expect(window.location.search).toBe("?view=test");
  expect(window.location.hash).toBe("");
  expect(window.history.state).toEqual(state);
  expect(window.history.length).toBe(entries);
  expect(window.location.href).not.toContain(TOKEN);
});
