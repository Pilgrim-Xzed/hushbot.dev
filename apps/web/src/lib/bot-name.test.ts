import { describe, expect, it } from "vitest";
import { nameFromMessage } from "./bot-name";

describe("nameFromMessage", () => {
  it("keeps a short first line whole, without trailing punctuation", () => {
    expect(nameFromMessage("  Plan my week.  ")).toBe("Plan my week");
    expect(nameFromMessage("Find flights\nto Lisbon in May")).toBe("Find flights");
  });

  it("cuts a long line at a word, within a sidebar row", () => {
    const name = nameFromMessage("Help me turn a goal into a clear, practical plan.");
    expect(name).toBe("Help me turn a goal into a");
    expect(name.length).toBeLessThanOrEqual(32);
  });

  it("cuts a single long word at the limit", () => {
    expect(nameFromMessage("x".repeat(80))).toBe("x".repeat(32));
  });

  it("never splits an emoji when there is no word to cut at", () => {
    const name = nameFromMessage(`${"資".repeat(31)}🙏よろしく`);
    expect(name).toBe(`${"資".repeat(31)}🙏`);
    expect(Array.from(name).at(-1)).toBe("🙏");
  });

  it("falls back when nothing usable is left", () => {
    expect(nameFromMessage("   ")).toBe("New bot");
    expect(nameFromMessage("?!")).toBe("New bot");
  });
});
