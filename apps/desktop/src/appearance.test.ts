import { describe, expect, it } from "vitest";
import {
  formatStoredAppearance,
  MAX_APPEARANCE_BYTES,
  parseEnabled,
  parseStoredAppearance,
  parseTextSize,
  parseTheme,
  TEXT_SIZES,
} from "./appearance.js";

const NONE = { theme: null, textSize: null, mascot: null, autoUpdate: null };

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

describe("parseEnabled", () => {
  it("accepts only a boolean", () => {
    expect(parseEnabled(true)).toBe(true);
    expect(parseEnabled(false)).toBe(false);
    for (const raw of ["true", "false", "off", "", 0, 1, null, undefined, {}, [true]]) {
      expect(parseEnabled(raw)).toBeNull();
    }
  });
});

describe("stored appearance", () => {
  it("writes only the four parts, and reads them back", () => {
    for (const theme of ["light", "dark"] as const) {
      for (const textSize of TEXT_SIZES) {
        for (const mascot of [true, false]) {
          for (const autoUpdate of [true, false]) {
            const appearance = { theme, textSize, mascot, autoUpdate };
            const text = formatStoredAppearance(appearance);
            expect(Object.keys(JSON.parse(text))).toEqual([
              "theme",
              "textSize",
              "mascot",
              "autoUpdate",
            ]);
            expect(text.length).toBeLessThanOrEqual(MAX_APPEARANCE_BYTES);
            expect(parseStoredAppearance(text)).toEqual(appearance);
          }
        }
      }
    }
  });

  it("leaves out what is not known yet, but keeps a switch that is off", () => {
    expect(formatStoredAppearance({ ...NONE, theme: "dark" })).toBe('{"theme":"dark"}');
    expect(formatStoredAppearance({ ...NONE, textSize: 1.25 })).toBe('{"textSize":1.25}');
    expect(formatStoredAppearance({ ...NONE, mascot: false })).toBe('{"mascot":false}');
    expect(formatStoredAppearance({ ...NONE, autoUpdate: false })).toBe('{"autoUpdate":false}');
    expect(formatStoredAppearance(NONE)).toBe("{}");
  });

  it("reads the files from before text sizes and before the switches", () => {
    expect(parseStoredAppearance('{"theme":"light"}')).toEqual({ ...NONE, theme: "light" });
    expect(parseStoredAppearance('{"theme":"dark","textSize":1.1}')).toEqual({
      ...NONE,
      theme: "dark",
      textSize: 1.1,
    });
  });

  it("drops unknown fields and rejects anything else, part by part", () => {
    expect(parseStoredAppearance('{"theme":"dark","accent":"rose"}')).toEqual({
      ...NONE,
      theme: "dark",
    });
    expect(parseStoredAppearance('{"theme":"sepia","textSize":1.1}')).toEqual({
      ...NONE,
      textSize: 1.1,
    });
    expect(parseStoredAppearance('{"theme":"dark","textSize":9}')).toEqual({
      ...NONE,
      theme: "dark",
    });
    expect(parseStoredAppearance('{"mascot":"off","autoUpdate":0}')).toEqual(NONE);
    expect(parseStoredAppearance('{"mascot":false,"autoUpdate":"true"}')).toEqual({
      ...NONE,
      mascot: false,
    });
    for (const text of [null, "", "not json", "null", '"dark"', "[]", "{}", '{"theme":null}']) {
      expect(parseStoredAppearance(text)).toEqual(NONE);
    }
  });
});
