import type { PageSummary } from "@hush/contracts";
import { isCmoSectionKey } from "@hush/contracts";
import { descendantIds } from "./space-tree";

export const LIBRARY_PAGE_SIZE = 24;
export type LibrarySort = "recent" | "name";

/** Only the current folder's children; missing parents are recovered at the Space root. */
export function libraryChildren(
  pages: readonly PageSummary[],
  spaceId: string,
  parentId: string | null,
): PageSummary[] {
  const own = pages.filter((page) => page.spaceId === spaceId);
  const ids = new Set(own.map((page) => page.id));
  return own.filter((page) =>
    parentId === null
      ? page.parentId === null || page.parentId === page.id || !ids.has(page.parentId)
      : page.parentId === parentId && page.id !== parentId,
  );
}

/** Title search stays complete within the current Space or folder without fetching bodies. */
export function libraryTitleMatches(
  pages: readonly PageSummary[],
  spaceId: string | null,
  parentId: string | null,
  query: string,
): PageSummary[] {
  const own = spaceId === null ? pages : pages.filter((page) => page.spaceId === spaceId);
  const descendants = parentId === null ? null : new Set(descendantIds(own, parentId));
  const text = query.trim().toLocaleLowerCase();
  return own.filter(
    (page) =>
      (!descendants || descendants.has(page.id)) && page.title.toLocaleLowerCase().includes(text),
  );
}

export function libraryFolder(page: PageSummary, childCount: number): boolean {
  return childCount > 0 || Boolean(page.role && isCmoSectionKey(page.role));
}

/** Folders lead; the selected order applies within folders and documents alike. */
export function sortLibraryPages(
  pages: readonly PageSummary[],
  counts: ReadonlyMap<string, number>,
  sort: LibrarySort,
): PageSummary[] {
  return [...pages].sort(
    (a, b) =>
      Number(libraryFolder(b, counts.get(b.id) ?? 0)) -
        Number(libraryFolder(a, counts.get(a.id) ?? 0)) ||
      (sort === "recent"
        ? Date.parse(b.updatedAt) - Date.parse(a.updatedAt)
        : a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: "base" })) ||
      a.id.localeCompare(b.id),
  );
}
