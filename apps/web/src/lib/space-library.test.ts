import type { PageSummary } from "@hush/contracts";
import { describe, expect, it } from "vitest";
import {
  libraryChildren,
  libraryFolder,
  libraryTitleMatches,
  sortLibraryPages,
} from "./space-library";

function page(id: string, fields: Partial<PageSummary> = {}): PageSummary {
  return {
    id,
    spaceId: "space-a",
    parentId: null,
    title: id,
    position: 0,
    revision: 1,
    updatedBy: "owner",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...fields,
  };
}

describe("Space library browsing", () => {
  it("shows only direct children and keeps another Space out of each folder", () => {
    const pages = [
      page("folder"),
      page("child", { parentId: "folder" }),
      page("nested", { parentId: "child" }),
      page("other", { spaceId: "space-b", parentId: "folder" }),
    ];
    expect(libraryChildren(pages, "space-a", null).map((entry) => entry.id)).toEqual(["folder"]);
    expect(libraryChildren(pages, "space-a", "folder").map((entry) => entry.id)).toEqual(["child"]);
  });

  it("recovers orphan and self-parent pages at the Space root", () => {
    const pages = [page("orphan", { parentId: "missing" }), page("self", { parentId: "self" })];
    expect(libraryChildren(pages, "space-a", null)).toEqual(pages);
    expect(libraryChildren(pages, "space-a", "self")).toEqual([]);
  });

  it("searches nested titles within a folder without leaking sibling or other-Space matches", () => {
    const pages = [
      page("folder", { title: "Launch folder" }),
      page("child", { parentId: "folder", title: "Launch brief" }),
      page("nested", { parentId: "child", title: "Launch draft" }),
      page("sibling", { title: "Launch outside" }),
      page("other", { spaceId: "space-b", title: "Launch elsewhere" }),
    ];
    expect(
      libraryTitleMatches(pages, "space-a", "folder", " LAUNCH ").map((entry) => entry.id),
    ).toEqual(["child", "nested"]);
    expect(libraryTitleMatches(pages, "space-a", null, "launch")).toHaveLength(4);
    expect(libraryTitleMatches(pages, null, null, "launch")).toHaveLength(5);
  });

  it("keeps empty CMO sections browsable while ordinary leaf pages open as documents", () => {
    expect(libraryFolder(page("strategy", { role: "strategy" }), 0)).toBe(true);
    expect(libraryFolder(page("brief", { role: "brief" }), 0)).toBe(false);
    expect(libraryFolder(page("notes"), 1)).toBe(true);
    expect(libraryFolder(page("notes"), 0)).toBe(false);
  });

  it("sorts folders first with a stable selected order without mutating summaries", () => {
    const pages = [
      page("draft-10", { title: "Draft 10", updatedAt: "2026-03-01T00:00:00.000Z" }),
      page("folder-z", { title: "Z folder" }),
      page("draft-2", { title: "Draft 2", updatedAt: "2026-02-01T00:00:00.000Z" }),
      page("folder-a", { title: "A folder", updatedAt: "2026-02-01T00:00:00.000Z" }),
    ];
    const counts = new Map([
      ["folder-z", 1],
      ["folder-a", 1],
    ]);
    expect(sortLibraryPages(pages, counts, "name").map((entry) => entry.id)).toEqual([
      "folder-a",
      "folder-z",
      "draft-2",
      "draft-10",
    ]);
    expect(sortLibraryPages(pages, counts, "recent").map((entry) => entry.id)).toEqual([
      "folder-a",
      "folder-z",
      "draft-10",
      "draft-2",
    ]);
    expect(pages[0]?.id).toBe("draft-10");
  });
});
