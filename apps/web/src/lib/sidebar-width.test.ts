import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clampSidebarWidth,
  SIDEBAR_WIDTH_DEFAULT,
  SIDEBAR_WIDTH_MAX,
  SIDEBAR_WIDTH_MIN,
  storedSidebarWidth,
  storeSidebarWidth,
  widthFromPointer,
} from "./sidebar-width";

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

describe("clampSidebarWidth", () => {
  it("keeps the width between its bounds and rounds it", () => {
    expect(clampSidebarWidth(305.4)).toBe(305);
    expect(clampSidebarWidth(10)).toBe(SIDEBAR_WIDTH_MIN);
    expect(clampSidebarWidth(999)).toBe(SIDEBAR_WIDTH_MAX);
    expect(clampSidebarWidth(Number.NaN)).toBe(SIDEBAR_WIDTH_DEFAULT);
  });
});

describe("widthFromPointer", () => {
  it("measures the sidebar from its start edge to the pointer", () => {
    expect(widthFromPointer(100, 400)).toBe(300);
    expect(widthFromPointer(0, 1000)).toBe(SIDEBAR_WIDTH_MAX);
    expect(widthFromPointer(500, 100)).toBe(SIDEBAR_WIDTH_MIN);
    expect(widthFromPointer(0, Number.NaN)).toBe(SIDEBAR_WIDTH_DEFAULT);
  });
});

describe("stored width", () => {
  it("round-trips through storage and clamps what it reads", () => {
    expect(storedSidebarWidth()).toBeUndefined();
    storeSidebarWidth(340);
    expect(storedSidebarWidth()).toBe(340);
    localStorage.setItem("hush-sidebar-width", "230");
    expect(storedSidebarWidth()).toBe(SIDEBAR_WIDTH_MIN);
    localStorage.setItem("hush-sidebar-width", "420");
    expect(storedSidebarWidth()).toBe(SIDEBAR_WIDTH_MAX);
    localStorage.setItem("hush-sidebar-width", "9999");
    expect(storedSidebarWidth()).toBe(SIDEBAR_WIDTH_MAX);
    localStorage.setItem("hush-sidebar-width", "wide");
    expect(storedSidebarWidth()).toBeUndefined();
  });

  it("survives blocked storage", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(storedSidebarWidth()).toBeUndefined();
    expect(() => storeSidebarWidth(300)).not.toThrow();
  });
});
