import { describe, expect, it } from "vitest";
import { MAX_NOTE_CHARS, parseReleaseNotes } from "./release-notes.js";
import { WHATS_NEW_CAP } from "./whats-new.js";

describe("parseReleaseNotes", () => {
  it("reads the feed's list, one line per item, with either marker and any line ending", () => {
    expect(parseReleaseNotes("- Faster bots\n- The pet remembers its spot\n")).toEqual([
      "Faster bots",
      "The pet remembers its spot",
    ]);
    expect(parseReleaseNotes("* One\r\n  * Two\r\n-   Three")).toEqual(["One", "Two", "Three"]);
  });

  it("takes only the list items when there are any, else every non-empty line", () => {
    expect(parseReleaseNotes("## 0.3.0\n\nSince last time:\n- A\n\n- B\n")).toEqual(["A", "B"]);
    expect(parseReleaseNotes("Fixes and improvements.\n\n  \nMore.")).toEqual([
      "Fixes and improvements.",
      "More.",
    ]);
  });

  it("strips simple Markdown and every tag, and collapses whitespace", () => {
    expect(
      parseReleaseNotes(
        "- **Bold** and _quiet_ and `code` and [a link](https://example.test/x) and __more__ and *em*",
      ),
    ).toEqual(["Bold and quiet and code and a link and more and em"]);
    expect(parseReleaseNotes("- **_both_**  ways\t here")).toEqual(["both ways here"]);
    expect(parseReleaseNotes("- <b>Bold</b> <script>alert(1)</script><br/>end")).toEqual([
      "Bold alert(1)end",
    ]);
    expect(parseReleaseNotes("- snake_case stays, 2 * 3 = 6")).toEqual([
      "snake_case stays, 2 3 = 6",
    ]);
    for (const line of parseReleaseNotes(
      "- <a href='x'>link</a>\n- <img src=x onerror=alert(1)>",
    )) {
      expect(line).not.toMatch(/[<>]/);
    }
  });

  it("caps the lines and each line", () => {
    const many = Array.from({ length: WHATS_NEW_CAP + 3 }, (_, i) => `- Line ${i}`).join("\n");
    expect(parseReleaseNotes(many)).toHaveLength(WHATS_NEW_CAP);
    expect(parseReleaseNotes(many)[0]).toBe("Line 0");
    const long = `- ${"x".repeat(MAX_NOTE_CHARS + 50)}`;
    expect(parseReleaseNotes(long)).toEqual(["x".repeat(MAX_NOTE_CHARS)]);
  });

  it("reads the array form in the feed's order, newest first, skipping what is not a note", () => {
    expect(
      parseReleaseNotes([
        { version: "0.3.0", note: "- Three a\n- Three b" },
        { version: "0.2.0", note: null },
        { version: "0.1.0", note: "One" },
        "junk",
        null,
        { version: "0.0.1" },
      ]),
    ).toEqual(["Three a", "Three b", "One"]);
    const releases = Array.from({ length: 4 }, (_, i) => ({
      version: `0.${4 - i}.0`,
      note: `- ${4 - i} a\n- ${4 - i} b`,
    }));
    expect(parseReleaseNotes(releases)).toEqual(["4 a", "4 b", "3 a", "3 b", "2 a"]);
  });

  it("stays quick on a hostile body: the input is bounded before any pattern runs", () => {
    // One line of unmatched markers makes the emphasis pattern backtrack; the
    // caps keep it to a few hundred characters however long the feed's line is.
    const hostile = "*a ".repeat(350_000);
    const started = performance.now();
    const notes = parseReleaseNotes(hostile);
    expect(performance.now() - started).toBeLessThan(500);
    expect(notes).toHaveLength(1);
    expect(notes[0]?.length).toBeLessThanOrEqual(MAX_NOTE_CHARS);
    // Lines past the body cap are never read; the first ones still are.
    const long = `- first\n${"- filler\n".repeat(20_000)}`;
    expect(parseReleaseNotes(long)[0]).toBe("first");
    expect(parseReleaseNotes(long).length).toBeLessThanOrEqual(WHATS_NEW_CAP);
  });

  it("is empty for anything that is not notes", () => {
    for (const raw of [null, undefined, "", "\n\n", "- \n-  ", 1, {}, [], [1, "x"]]) {
      expect(parseReleaseNotes(raw)).toEqual([]);
    }
  });
});
