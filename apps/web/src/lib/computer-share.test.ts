import { afterEach, describe, expect, it, vi } from "vitest";
import {
  COMPUTER_SHARE_DEFAULT,
  COMPUTER_SHARE_MAX,
  COMPUTER_SHARE_MIN,
  clampShare,
  maxShareForWidth,
  shareFromPointer,
  storedShare,
  storeShare,
} from "./computer-share";

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

describe("clampShare", () => {
  it("keeps the share between its bounds and rounds it", () => {
    expect(clampShare(55.4)).toBe(55);
    expect(clampShare(10)).toBe(COMPUTER_SHARE_MIN);
    expect(clampShare(99)).toBe(COMPUTER_SHARE_MAX);
    expect(clampShare(Number.NaN)).toBe(COMPUTER_SHARE_DEFAULT);
  });
});

describe("shareFromPointer", () => {
  it("measures the computer from the pointer to the workspace's end edge", () => {
    const workspace = { left: 200, width: 1000 };
    expect(shareFromPointer(workspace, 700)).toBe(50);
    expect(shareFromPointer(workspace, 1200)).toBe(COMPUTER_SHARE_MIN);
    expect(shareFromPointer(workspace, 0)).toBe(COMPUTER_SHARE_MAX);
    expect(shareFromPointer({ left: 0, width: 0 }, 50)).toBe(COMPUTER_SHARE_DEFAULT);
  });
});

describe("maxShareForWidth", () => {
  it("caps the share so the chat keeps its 420px floor", () => {
    expect(maxShareForWidth(2000)).toBe(COMPUTER_SHARE_MAX);
    expect(maxShareForWidth(1000)).toBe(58);
    expect(maxShareForWidth(633)).toBe(34);
    expect(maxShareForWidth(500)).toBe(COMPUTER_SHARE_MIN);
  });

  it("leaves an unmeasured workspace uncapped", () => {
    expect(maxShareForWidth(0)).toBe(COMPUTER_SHARE_MAX);
    expect(maxShareForWidth(-1)).toBe(COMPUTER_SHARE_MAX);
  });
});

describe("stored share", () => {
  it("round-trips through storage and clamps what it reads", () => {
    expect(storedShare()).toBeUndefined();
    storeShare(66);
    expect(storedShare()).toBe(66);
    localStorage.setItem("hush-computer-share", "95");
    expect(storedShare()).toBe(COMPUTER_SHARE_MAX);
    localStorage.setItem("hush-computer-share", "wide");
    expect(storedShare()).toBeUndefined();
  });

  it("survives blocked storage", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(storedShare()).toBeUndefined();
    expect(() => storeShare(50)).not.toThrow();
  });
});
