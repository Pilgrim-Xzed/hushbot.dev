import type { PageSummary } from "@hush/contracts";
import { describe, expect, it } from "vitest";
import { ancestorIds, byRecent, childPages, descendantIds, pageAge, pageDepth } from "./space-tree";

function page(
  id: string,
  parentId: string | null,
  position: number,
  updatedAt = "2026-01-01T00:00:00.000Z",
): PageSummary {
  return {
    id,
    spaceId: "test-space",
    parentId,
    title: id,
    position,
    revision: 1,
    updatedBy: "owner",
    updatedAt,
  };
}

// Out of order on purpose: children are ordered by position, not by list order.
const PAGES = [
  page("stock", "soup", 0),
  page("bread", null, 1),
  page("garnish", "stock", 0),
  page("soup", null, 0),
  page("salt", "garnish", 0),
  page("broth", "soup", 1),
];

describe("pageDepth", () => {
  it("counts a root page as 1 and each level below it", () => {
    expect(pageDepth(PAGES, "soup")).toBe(1);
    expect(pageDepth(PAGES, "stock")).toBe(2);
    expect(pageDepth(PAGES, "salt")).toBe(4);
    expect(pageDepth(PAGES, "unknown")).toBe(0);
  });
});

describe("ancestorIds", () => {
  it("lists the pages above a page, root first", () => {
    expect(ancestorIds(PAGES, "salt")).toEqual(["soup", "stock", "garnish"]);
    expect(ancestorIds(PAGES, "bread")).toEqual([]);
    expect(ancestorIds(PAGES, "unknown")).toEqual([]);
  });

  it("treats a parent missing from the list as the root", () => {
    expect(ancestorIds([page("orphan", "gone", 0)], "orphan")).toEqual([]);
  });

  it("stops at a cycle", () => {
    const pages = [page("a", "b", 0), page("b", "a", 0)];
    expect(ancestorIds(pages, "a")).toEqual(["b"]);
  });
});

describe("descendantIds", () => {
  it("lists every page below a page at any depth", () => {
    expect(descendantIds(PAGES, "soup").sort()).toEqual(["broth", "garnish", "salt", "stock"]);
    expect(descendantIds(PAGES, "garnish")).toEqual(["salt"]);
    expect(descendantIds(PAGES, "bread")).toEqual([]);
  });

  it("never lists the page itself, even through a cycle", () => {
    const pages = [page("a", "b", 0), page("b", "a", 0)];
    expect(descendantIds(pages, "a")).toEqual(["b"]);
  });
});

describe("childPages", () => {
  it("lists only the pages directly under a page, by position", () => {
    expect(childPages(PAGES, "soup").map((entry) => entry.id)).toEqual(["stock", "broth"]);
    expect(childPages(PAGES, "salt")).toEqual([]);
  });

  it("breaks a position tie by id so the order never flickers", () => {
    const tied = [page("b", "p", 0), page("a", "p", 0)];
    expect(childPages(tied, "p").map((entry) => entry.id)).toEqual(["a", "b"]);
  });

  it("keeps the summaries it was given and never lists a page under itself", () => {
    const self = page("loop", "loop", 0);
    expect(childPages([self], "loop")).toEqual([]);
    expect(childPages(PAGES, "soup")[0]).toBe(PAGES[0]);
  });
});

describe("byRecent", () => {
  it("puts the most recently edited first without changing the list it was given", () => {
    const pages = [
      page("old", null, 0, "2026-01-01T00:00:00.000Z"),
      page("new", null, 1, "2026-03-01T00:00:00.000Z"),
      page("b", null, 2, "2026-02-01T00:00:00.000Z"),
      page("a", null, 3, "2026-02-01T00:00:00.000Z"),
    ];
    expect(byRecent(pages).map((entry) => entry.id)).toEqual(["new", "a", "b", "old"]);
    expect(pages[0]?.id).toBe("old");
  });
});

describe("pageAge", () => {
  const NOW = Date.parse("2026-10-07T12:00:00.000Z");
  const ago = (ms: number) => new Date(NOW - ms).toISOString();
  const MINUTE = 60_000;
  const HOUR = 60 * MINUTE;
  const DAY = 24 * HOUR;

  it("reads the newest changes as now, minutes, hours, days and weeks", () => {
    expect(pageAge(ago(0), NOW)).toBe("now");
    expect(pageAge(ago(59_999), NOW)).toBe("now");
    expect(pageAge(ago(5 * MINUTE), NOW)).toBe("5m");
    expect(pageAge(ago(59 * MINUTE), NOW)).toBe("59m");
    expect(pageAge(ago(HOUR), NOW)).toBe("1h");
    expect(pageAge(ago(23 * HOUR + 59 * MINUTE), NOW)).toBe("23h");
    expect(pageAge(ago(3 * DAY), NOW)).toBe("3d");
    expect(pageAge(ago(7 * DAY), NOW)).toBe("1w");
    expect(pageAge(ago(34 * DAY), NOW)).toBe("4w");
  });

  it("reads an older change as a short date, with the year only when it differs", () => {
    expect(pageAge("2026-03-15T12:00:00.000Z", NOW, "en-GB")).toBe("15 Mar");
    expect(pageAge("2025-06-15T12:00:00.000Z", NOW, "en-GB")).toBe("15 Jun 2025");
  });

  it("reads a time ahead of the clock as now, and an unreadable one as nothing", () => {
    expect(pageAge(ago(-5 * MINUTE), NOW)).toBe("now");
    expect(pageAge("not a date", NOW)).toBe("");
  });
});
