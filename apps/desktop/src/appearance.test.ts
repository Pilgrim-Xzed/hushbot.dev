import { describe, expect, it } from "vitest";
import {
  formatStoredAppearance,
  MAX_APPEARANCE_BYTES,
  parseStoredAppearance,
  parseTextSize,
  parseTheme,
  TEXT_SIZES,
} from "./appearance.js";

describe("parseTheme", () => {
  it("accepts only the two literals", () => {
    expect(parseTheme("light")).toBe("light");
    expect(parseTheme("dark")).toBe("dark");
    for (const raw of ["system", "Dark", "", null, undefined, 1, {}, ["dark"]]) {
      expect(parseTheme(raw)).toBeNull();
    }
  });
});

describe("parseTextSize", () => {
  it("accepts only the offered steps", () => {
    for (const size of TEXT_SIZES) expect(parseTextSize(size)).toBe(size);
    for (const raw of [0, 0.5, 1.05, 2, 3, -1, Number.NaN, Infinity, "1.1", null, undefined, {}]) {
      expect(parseTextSize(raw)).toBeNull();
    }
  });
});

describe("stored appearance", () => {
  it("writes only the theme and the text size, and reads them back", () => {
    for (const theme of ["light", "dark"] as const) {
      for (const textSize of TEXT_SIZES) {
        const text = formatStoredAppearance({ theme, textSize });
        expect(Object.keys(JSON.parse(text))).toEqual(["theme", "textSize"]);
        expect(text.length).toBeLessThanOrEqual(MAX_APPEARANCE_BYTES);
        expect(parseStoredAppearance(text)).toEqual({ theme, textSize });
      }
    }
  });

  it("leaves out what is not known yet", () => {
    expect(formatStoredAppearance({ theme: "dark", textSize: null })).toBe('{"theme":"dark"}');
    expect(formatStoredAppearance({ theme: null, textSize: 1.25 })).toBe('{"textSize":1.25}');
  });

  it("reads a theme-only file from before text sizes", () => {
    expect(parseStoredAppearance('{"theme":"light"}')).toEqual({ theme: "light", textSize: null });
  });

  it("drops unknown fields and rejects anything else, part by part", () => {
    expect(parseStoredAppearance('{"theme":"dark","accent":"rose"}')).toEqual({
      theme: "dark",
      textSize: null,
    });
    expect(parseStoredAppearance('{"theme":"sepia","textSize":1.1}')).toEqual({
      theme: null,
      textSize: 1.1,
    });
    expect(parseStoredAppearance('{"theme":"dark","textSize":9}')).toEqual({
      theme: "dark",
      textSize: null,
    });
    for (const text of [null, "", "not json", "null", '"dark"', "[]", "{}", '{"theme":null}']) {
      expect(parseStoredAppearance(text)).toEqual({ theme: null, textSize: null });
    }
  });
});
