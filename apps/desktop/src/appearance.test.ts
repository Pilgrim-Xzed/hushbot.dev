import { describe, expect, it } from "vitest";
import { formatStoredTheme, parseStoredTheme, parseTheme } from "./appearance.js";

describe("parseTheme", () => {
  it("accepts only the two literals", () => {
    expect(parseTheme("light")).toBe("light");
    expect(parseTheme("dark")).toBe("dark");
    for (const raw of ["system", "Dark", "", null, undefined, 1, {}, ["dark"]]) {
      expect(parseTheme(raw)).toBeNull();
    }
  });
});

describe("stored theme", () => {
  it("writes only the theme and reads it back", () => {
    for (const theme of ["light", "dark"] as const) {
      const text = formatStoredTheme(theme);
      expect(Object.keys(JSON.parse(text))).toEqual(["theme"]);
      expect(parseStoredTheme(text)).toBe(theme);
    }
  });

  it("drops unknown fields and rejects anything else", () => {
    expect(parseStoredTheme('{"theme":"dark","accent":"rose"}')).toBe("dark");
    for (const text of [
      null,
      "",
      "not json",
      "null",
      '"dark"',
      "[]",
      "{}",
      '{"theme":"sepia"}',
      '{"theme":null}',
      '{"theme":["dark"]}',
    ]) {
      expect(parseStoredTheme(text)).toBeNull();
    }
  });
});
