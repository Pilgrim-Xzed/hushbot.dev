import { afterEach, describe, expect, it, vi } from "vitest";
import { clearDeepLink, formatDeepLink, parseDeepLink } from "./deep-link";

afterEach(() => {
  window.history.replaceState(null, "", "/");
  vi.restoreAllMocks();
});

describe("parseDeepLink", () => {
  it("reads a view with or without an opaque bot id", () => {
    expect(parseDeepLink("#view=chat")).toEqual({ view: "chat" });
    expect(parseDeepLink("#view=call&bot=test-bot_1")).toEqual({
      view: "call",
      botId: "test-bot_1",
    });
    expect(parseDeepLink("bot=cm0abc123xyz&view=chat")).toEqual({
      view: "chat",
      botId: "cm0abc123xyz",
    });
    expect(parseDeepLink("#view=chat&bot=0b7f1c2e-1a2b-4c3d-8e9f-0a1b2c3d4e5f")).toEqual({
      view: "chat",
      botId: "0b7f1c2e-1a2b-4c3d-8e9f-0a1b2c3d4e5f",
    });
  });

  it("rejects anything else outright", () => {
    for (const hash of [
      "",
      "#",
      "#view=computer&bot=test-bot",
      "#bot=test-bot",
      "#view=chat&view=call",
      "#view=chat&bot=a&bot=b",
      "#view=chat&bot=",
      "#view=chat&bot=../../etc",
      "#view=chat&bot=a%20b",
      `#view=chat&bot=${"a".repeat(65)}`,
      "#view=chat&bot=test-bot&next=https://example.com",
    ]) {
      expect(parseDeepLink(hash), hash).toBeNull();
    }
  });
});

describe("formatDeepLink", () => {
  it("round-trips through the parser", () => {
    expect(formatDeepLink({ view: "call", botId: "test-bot" })).toBe("#view=call&bot=test-bot");
    expect(formatDeepLink({ view: "chat" })).toBe("#view=chat");
    for (const link of [{ view: "chat" as const, botId: "test-bot" }, { view: "call" as const }]) {
      expect(parseDeepLink(formatDeepLink(link))).toEqual(link);
    }
  });
});

describe("clearDeepLink", () => {
  it("drops only the fragment, without a history entry or a hashchange", () => {
    window.history.replaceState(null, "", "/?keep=1#view=chat&bot=test-bot");
    const length = window.history.length;
    const onHashChange = vi.fn();
    window.addEventListener("hashchange", onHashChange);
    clearDeepLink();
    window.removeEventListener("hashchange", onHashChange);
    expect(window.location.hash).toBe("");
    expect(window.location.pathname + window.location.search).toBe("/?keep=1");
    expect(window.history.length).toBe(length);
    expect(onHashChange).not.toHaveBeenCalled();
  });
});
