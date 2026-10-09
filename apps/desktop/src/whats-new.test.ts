import { describe, expect, it } from "vitest";
import {
  compareVersions,
  formatSeenVersion,
  isVersion,
  parseChangelogJson,
  parseSeenVersion,
  WHATS_NEW_CAP,
  whatsNewBetween,
} from "./whats-new.js";

const RELEASES = [
  { version: "0.3.0", items: ["Three a", "Three b"] },
  { version: "0.2.1", items: ["Two one"] },
  { version: "0.2.0", items: ["Two a", "Two b", "Two c", "Shared"] },
  { version: "0.1.0", items: ["One", "Shared"] },
];

describe("compareVersions", () => {
  it("orders numerically, not lexically, and ignores tags", () => {
    expect(compareVersions("0.10.0", "0.9.0")).toBe(1);
    expect(compareVersions("1.0.0", "1.0.0")).toBe(0);
    expect(compareVersions("0.1.0", "0.1.1")).toBe(-1);
    expect(compareVersions("1.0.0-beta.1", "1.0.0+build")).toBe(0);
    expect(isVersion("0.1.0")).toBe(true);
    expect(isVersion("0.1.0.4")).toBe(false);
    expect(isVersion("v0.1.0")).toBe(false);
    expect(isVersion(1)).toBe(false);
  });
});

describe("parseChangelogJson", () => {
  it("keeps well-formed releases and drops the rest", () => {
    const text = JSON.stringify({
      releases: [
        { version: "0.2.0", items: ["a", "", 3, "b"] },
        { version: "nope", items: ["x"] },
        { version: "0.1.0" },
        "junk",
        null,
      ],
    });
    expect(parseChangelogJson(text)).toEqual([{ version: "0.2.0", items: ["a", "b"] }]);
  });

  it("is empty for anything malformed", () => {
    for (const text of [null, "", "not json", "[]", "{}", '{"releases":{}}', '{"releases":[]}']) {
      expect(parseChangelogJson(text)).toEqual([]);
    }
  });
});

describe("whatsNewBetween", () => {
  it("returns the lines after the seen version up to the current one, newest first", () => {
    expect(whatsNewBetween(RELEASES, "0.1.0", "0.2.1")).toEqual([
      "Two one",
      "Two a",
      "Two b",
      "Two c",
      "Shared",
    ]);
    expect(whatsNewBetween(RELEASES, "0.2.1", "0.3.0")).toEqual(["Three a", "Three b"]);
  });

  it("caps at five lines and never repeats one", () => {
    const lines = whatsNewBetween(RELEASES, "0.0.0", "0.3.0");
    expect(lines).toHaveLength(WHATS_NEW_CAP);
    expect(lines).toEqual(["Three a", "Three b", "Two one", "Two a", "Two b"]);
    expect(new Set(whatsNewBetween(RELEASES, "0.1.0", "0.2.0")).size).toBe(4);
  });

  it("is empty on a downgrade, the same version, or versions the changelog skips", () => {
    expect(whatsNewBetween(RELEASES, "0.3.0", "0.2.0")).toEqual([]);
    expect(whatsNewBetween(RELEASES, "0.3.0", "0.3.0")).toEqual([]);
    expect(whatsNewBetween(RELEASES, "0.3.0", "0.3.5")).toEqual([]);
    expect(whatsNewBetween([], "0.1.0", "0.2.0")).toEqual([]);
  });
});

describe("seen version", () => {
  it("writes only the version and reads it back", () => {
    const text = formatSeenVersion("0.1.0");
    expect(Object.keys(JSON.parse(text))).toEqual(["version"]);
    expect(parseSeenVersion(text)).toBe("0.1.0");
  });

  it("rejects anything but a version", () => {
    for (const text of [null, "", "x", "[]", "{}", '{"version":1}', '{"version":"latest"}']) {
      expect(parseSeenVersion(text)).toBeNull();
    }
  });
});
