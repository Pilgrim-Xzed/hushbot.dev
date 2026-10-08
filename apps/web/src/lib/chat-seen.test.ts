import { afterEach, describe, expect, it, vi } from "vitest";
import { formatUnread, loadSeen, mergeSeen, saveSeen, unreadCount } from "./chat-seen";

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

describe("seen map storage", () => {
  it("round-trips bot ids and seqs", () => {
    expect(loadSeen()).toEqual({});
    saveSeen({ "bot-a": 5, "bot-b": 0 });
    expect(loadSeen()).toEqual({ "bot-a": 5, "bot-b": 0 });
  });

  it("drops invalid entries and malformed payloads", () => {
    localStorage.setItem("hush-chat-seen", JSON.stringify({ good: 3, bad: "five", worse: null }));
    expect(loadSeen()).toEqual({ good: 3 });
    localStorage.setItem("hush-chat-seen", JSON.stringify([1, 2]));
    expect(loadSeen()).toEqual({});
    localStorage.setItem("hush-chat-seen", "not json");
    expect(loadSeen()).toEqual({});
    localStorage.setItem("hush-chat-seen", "null");
    expect(loadSeen()).toEqual({});
  });

  it("only moves marks forward, keeping another window's newer marks", () => {
    saveSeen({ "bot-a": 5, "bot-b": 2 });
    // Another window (the desktop pet) wrote a newer mark for bot-b meanwhile.
    localStorage.setItem("hush-chat-seen", JSON.stringify({ "bot-a": 5, "bot-b": 4 }));
    expect(saveSeen({ "bot-a": 3, "bot-b": 3, "bot-c": 1 })).toEqual({
      "bot-a": 5,
      "bot-b": 4,
      "bot-c": 1,
    });
    expect(loadSeen()).toEqual({ "bot-a": 5, "bot-b": 4, "bot-c": 1 });
  });

  it("survives blocked storage", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(loadSeen()).toEqual({});
    expect(saveSeen({ "bot-a": 1 })).toEqual({ "bot-a": 1 });
  });
});

describe("mergeSeen", () => {
  it("keeps the higher seq per bot without touching either input", () => {
    const current = { "bot-a": 4, "bot-b": 1 };
    const incoming = { "bot-a": 2, "bot-b": 6, "bot-c": 0 };
    expect(mergeSeen(current, incoming)).toEqual({ "bot-a": 4, "bot-b": 6, "bot-c": 0 });
    expect(current).toEqual({ "bot-a": 4, "bot-b": 1 });
  });
});

describe("unreadCount", () => {
  it("counts the seq difference only when both sides are known", () => {
    expect(unreadCount(2, 5)).toBe(3);
    expect(unreadCount(5, 5)).toBe(0);
    expect(unreadCount(7, 5)).toBe(0);
    expect(unreadCount(undefined, 5)).toBe(0);
    expect(unreadCount(2, undefined)).toBe(0);
    expect(unreadCount(undefined, undefined)).toBe(0);
  });
});

describe("formatUnread", () => {
  it("caps the badge at 99+", () => {
    expect(formatUnread(1)).toBe("1");
    expect(formatUnread(99)).toBe("99");
    expect(formatUnread(100)).toBe("99+");
  });
});
