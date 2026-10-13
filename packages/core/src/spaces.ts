import { randomUUID } from "node:crypto";
import type { PageAuthor } from "@hush/contracts";
import {
  PAGE_DEPTH_MAX,
  PAGE_SEARCH_RESULTS_MAX,
  PAGES_PER_SPACE_MAX,
  PageBodyInput,
  PageSearchQueryInput,
  PageTitleInput,
  SPACES_PER_WORKSPACE_MAX,
  SpaceNameInput,
} from "@hush/contracts";
import type { ChatDeps } from "./chat.js";
import { cmoKeyOf, fixedChildCount, isCmoSpace } from "./cmo-structure.js";
import type { Page, Space, Team } from "./domain.js";
import { LimitReachedError } from "./errors.js";
import { NoTeamError } from "./teams.js";

/** Thrown when the space does not exist or belongs to another workspace. */
export class SpaceNotFoundError extends Error {
  constructor() {
    super("Space not found");
    this.name = "SpaceNotFoundError";
  }
}

/** Thrown when the page does not exist, is in another space, or belongs to another workspace. */
export class PageNotFoundError extends Error {
  constructor() {
    super("Page not found");
    this.name = "PageNotFoundError";
  }
}

/** Thrown when a save names a revision the page has moved past (someone edited it since). */
export class PageConflictError extends Error {
  constructor() {
    super("Page changed");
    this.name = "PageConflictError";
  }
}

/** Thrown when a page would move under itself or one of its own subpages. */
export class PageMoveError extends Error {
  constructor() {
    super("A page cannot move into its own subpages");
    this.name = "PageMoveError";
  }
}

/**
 * Thrown when a change would rename, move or delete a CMO Space's section or
 * fixed page; their bodies stay editable. Carries no content.
 */
export class PageFixedError extends Error {
  constructor() {
    super("That page is fixed");
    this.name = "PageFixedError";
  }
}

/** Thrown when the owner deletes the Space a ready CMO works in. */
export class SpaceFixedError extends Error {
  constructor() {
    super("That space is in use");
    this.name = "SpaceFixedError";
  }
}

export type SpaceDeps = Pick<ChatDeps, "repos" | "now" | "locks">;

/** A space with how many pages it holds. */
export interface SpaceWithCount extends Space {
  pageCount: number;
}

/**
 * Writes to a workspace's spaces and pages hold this key, never the bare workspace id:
 * bot runs use their own bot ids, so their writes cannot deadlock their runs.
 */
export function spacesLock(teamId: string): string {
  return `spaces:${teamId}`;
}

/**
 * Tells every bot stream of the owner that a Space changed, with its id
 * alone: no page content is ever evented. Best effort.
 */
export async function announceSpaceChange(
  deps: Pick<ChatDeps, "repos" | "events">,
  userId: string,
  spaceId: string,
): Promise<void> {
  const bots = await deps.repos.bots.listByUserId(userId).catch(() => []);
  await Promise.all(
    bots.map((entry) =>
      deps.events
        .append(entry.id, (seq) => ({ type: "space.changed", seq, spaceId }))
        .catch(() => {}),
    ),
  );
}

/** Only the account's owned workspace grants library access; joined teams do not. */
export async function requireWorkspace(
  deps: Pick<SpaceDeps, "repos">,
  userId: string,
): Promise<Team> {
  const team = await deps.repos.teams.findByOwnerId(userId);
  if (!team) throw new NoTeamError();
  return team;
}

/** A page's depth (a root page is 1), walking up through `byId`. */
function depthOf(byId: ReadonlyMap<string, Page>, page: Page): number {
  let depth = 1;
  let parent = page.parentId === null ? undefined : byId.get(page.parentId);
  // Bounded by the page count, so even a corrupt cycle ends.
  while (parent && depth <= byId.size) {
    depth += 1;
    parent = parent.parentId === null ? undefined : byId.get(parent.parentId);
  }
  return depth;
}

/** The ids of a page and every page beneath it. */
function subtreeIds(pages: readonly Page[], rootId: string): string[] {
  const ids = new Set([rootId]);
  // The set grows while it is walked, so each level is found in turn.
  for (const id of ids) {
    for (const page of pages) {
      if (page.parentId === id) ids.add(page.id);
    }
  }
  return [...ids];
}

/**
 * Adds a space, counted and inserted in one step. No ownership check: callers
 * are the owner's services, which check it, or the bot's own tools. Throws
 * LimitReachedError("spaces").
 */
export async function addSpace(deps: SpaceDeps, teamId: string, name: string): Promise<Space> {
  const parsed = SpaceNameInput.safeParse(name);
  if (!parsed.success) throw new Error("Invalid space");
  return deps.locks.withLock(spacesLock(teamId), async () => {
    const existing = await deps.repos.spaces.listByTeamId(teamId);
    if (existing.length >= SPACES_PER_WORKSPACE_MAX) throw new LimitReachedError("spaces");
    const now = deps.now();
    const space: Space = {
      id: randomUUID(),
      teamId,
      name: parsed.data,
      createdAt: now,
      updatedAt: now,
    };
    await deps.repos.spaces.create(space);
    return space;
  });
}

/**
 * Adds a page after its last sibling, at revision 1. No ownership check (see
 * addSpace). Throws SpaceNotFoundError, PageNotFoundError (for the parent) or
 * LimitReachedError("pages" | "depth").
 */
export async function addPage(
  deps: SpaceDeps,
  teamId: string,
  input: {
    spaceId: string;
    parentId: string | null;
    title: string;
    body: string;
    author: PageAuthor;
  },
): Promise<Page> {
  const title = PageTitleInput.safeParse(input.title);
  const body = PageBodyInput.safeParse(input.body);
  if (!title.success || !body.success) throw new Error("Invalid page");
  return deps.locks.withLock(spacesLock(teamId), async () => {
    if (!(await deps.repos.spaces.findById(teamId, input.spaceId))) throw new SpaceNotFoundError();
    const pages = await deps.repos.pages.listBySpace(teamId, input.spaceId);
    const byId = new Map(pages.map((page) => [page.id, page]));
    const parent = input.parentId === null ? null : byId.get(input.parentId);
    if (parent === undefined) throw new PageNotFoundError();
    if (pages.length >= PAGES_PER_SPACE_MAX) throw new LimitReachedError("pages");
    if (parent && depthOf(byId, parent) >= PAGE_DEPTH_MAX) throw new LimitReachedError("depth");
    const now = deps.now();
    const page: Page = {
      id: randomUUID(),
      teamId,
      spaceId: input.spaceId,
      parentId: input.parentId,
      title: title.data,
      body: body.data,
      position: pages
        .filter((sibling) => sibling.parentId === input.parentId)
        .reduce((end, sibling) => Math.max(end, sibling.position + 1), 0),
      revision: 1,
      updatedBy: input.author,
      createdAt: now,
      updatedAt: now,
    };
    await deps.repos.pages.create(page);
    return page;
  });
}

/**
 * Replaces a page's title and/or body as `author`, bumping its revision. With
 * `revision` (the owner's saves), a page edited since throws
 * PageConflictError, so the owner never silently overwrites the bot; without
 * it (the bot's writes), the edit applies over whatever is there. A given
 * `spaceId` must be the page's. No ownership check (see addSpace). Throws
 * PageNotFoundError or PageConflictError.
 */
export async function editPage(
  deps: SpaceDeps,
  teamId: string,
  input: {
    pageId: string;
    spaceId?: string;
    title?: string;
    body?: string;
    author: PageAuthor;
    revision?: number;
  },
): Promise<Page> {
  const title = input.title === undefined ? undefined : PageTitleInput.safeParse(input.title);
  const body = input.body === undefined ? undefined : PageBodyInput.safeParse(input.body);
  if (title?.success === false || body?.success === false) throw new Error("Invalid page");
  return deps.locks.withLock(spacesLock(teamId), async () => {
    const current = await deps.repos.pages.findById(teamId, input.pageId);
    if (!current || (input.spaceId !== undefined && current.spaceId !== input.spaceId)) {
      throw new PageNotFoundError();
    }
    if (input.revision !== undefined && input.revision !== current.revision) {
      throw new PageConflictError();
    }
    if (title?.data !== undefined && title.data !== current.title && cmoKeyOf(current)) {
      throw new PageFixedError();
    }
    const next: Page = {
      ...current,
      title: title?.data ?? current.title,
      body: body?.data ?? current.body,
      revision: current.revision + 1,
      updatedBy: input.author,
      updatedAt: deps.now(),
    };
    // Only another process can have written in between; it wins.
    if (!(await deps.repos.pages.update(next, current.revision))) throw new PageConflictError();
    return next;
  });
}

async function withPageCount(deps: Pick<SpaceDeps, "repos">, space: Space) {
  return { ...space, pageCount: await deps.repos.pages.countBySpace(space.teamId, space.id) };
}

export async function listSpaces(
  deps: Pick<SpaceDeps, "repos">,
  input: { userId: string },
): Promise<SpaceWithCount[]> {
  const team = await requireWorkspace(deps, input.userId);
  const spaces = await deps.repos.spaces.listByTeamId(team.id);
  return Promise.all(spaces.map((space) => withPageCount(deps, space)));
}

/** Throws NoTeamError or LimitReachedError("spaces"). */
export async function createSpace(
  deps: SpaceDeps,
  input: { userId: string; name: string },
): Promise<SpaceWithCount> {
  const team = await requireWorkspace(deps, input.userId);
  return { ...(await addSpace(deps, team.id, input.name)), pageCount: 0 };
}

/** Throws NoTeamError or SpaceNotFoundError. */
export async function renameSpace(
  deps: SpaceDeps,
  input: { userId: string; spaceId: string; name: string },
): Promise<SpaceWithCount> {
  const team = await requireWorkspace(deps, input.userId);
  const name = SpaceNameInput.safeParse(input.name);
  if (!name.success) throw new Error("Invalid space");
  const space = await deps.locks.withLock(spacesLock(team.id), async () => {
    const current = await deps.repos.spaces.findById(team.id, input.spaceId);
    if (!current) throw new SpaceNotFoundError();
    const next: Space = { ...current, name: name.data, updatedAt: deps.now() };
    await deps.repos.spaces.update(next);
    return next;
  });
  return withPageCount(deps, space);
}

/**
 * Deletes the space with all its pages; a no-op for a missing space or
 * another workspace's. Throws SpaceFixedError for the Space a ready CMO
 * works in.
 */
export async function deleteSpace(
  deps: SpaceDeps,
  input: { userId: string; spaceId: string },
): Promise<void> {
  const team = await requireWorkspace(deps, input.userId);
  const bots = await deps.repos.bots.listByUserId(input.userId);
  if (
    bots.some(
      (bot) =>
        !bot.parentBotId &&
        bot.templateId === "cmo" &&
        bot.templateSetup === "ready" &&
        bot.templateSpaceId === input.spaceId,
    )
  ) {
    throw new SpaceFixedError();
  }
  await deps.locks.withLock(spacesLock(team.id), () =>
    deps.repos.spaces.delete(team.id, input.spaceId),
  );
}

/** Root pages first, then by parent and position; bodies included. Throws SpaceNotFoundError. */
export async function listPages(
  deps: Pick<SpaceDeps, "repos">,
  input: { userId: string; spaceId: string },
): Promise<Page[]> {
  const team = await requireWorkspace(deps, input.userId);
  if (!(await deps.repos.spaces.findById(team.id, input.spaceId))) {
    throw new SpaceNotFoundError();
  }
  return deps.repos.pages.listBySpace(team.id, input.spaceId);
}

/**
 * Every page of the workspace across its spaces, most recently edited first (then
 * id); bodies included. Throws NoTeamError.
 */
export async function listAllPages(
  deps: Pick<SpaceDeps, "repos">,
  input: { userId: string },
): Promise<Page[]> {
  const team = await requireWorkspace(deps, input.userId);
  const spaces = await deps.repos.spaces.listByTeamId(team.id);
  const pages = await Promise.all(
    spaces.map((space) => deps.repos.pages.listBySpace(team.id, space.id)),
  );
  return pages
    .flat()
    .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime() || a.id.localeCompare(b.id));
}

/**
 * The workspace's pages whose title or body contains `query`, ignoring case, most
 * recently edited first; at most PAGE_SEARCH_RESULTS_MAX, bodies included.
 * The query is user content: never logged. Throws NoTeamError.
 */
export async function searchPages(
  deps: Pick<SpaceDeps, "repos">,
  input: { userId: string; query: string },
): Promise<Page[]> {
  const team = await requireWorkspace(deps, input.userId);
  const query = PageSearchQueryInput.safeParse(input.query);
  if (!query.success) throw new Error("Invalid search");
  return deps.repos.pages.searchByTeamId(team.id, query.data, PAGE_SEARCH_RESULTS_MAX);
}

/** Throws NoTeamError or PageNotFoundError. */
export async function getPage(
  deps: Pick<SpaceDeps, "repos">,
  input: { userId: string; spaceId: string; pageId: string },
): Promise<Page> {
  const team = await requireWorkspace(deps, input.userId);
  const page = await deps.repos.pages.findById(team.id, input.pageId);
  if (!page || page.spaceId !== input.spaceId) throw new PageNotFoundError();
  return page;
}

/** The owner adds a page. Throws as addPage does, or NoTeamError. */
export async function createPage(
  deps: SpaceDeps,
  input: {
    userId: string;
    spaceId: string;
    parentId?: string | null;
    title: string;
    body?: string;
  },
): Promise<Page> {
  const team = await requireWorkspace(deps, input.userId);
  return addPage(deps, team.id, {
    spaceId: input.spaceId,
    parentId: input.parentId ?? null,
    title: input.title,
    body: input.body ?? "",
    author: "owner",
  });
}

/**
 * The owner saves a page they read at `revision`; absent fields stay. Throws
 * NoTeamError, PageNotFoundError or PageConflictError.
 */
export async function updatePage(
  deps: SpaceDeps,
  input: {
    userId: string;
    spaceId: string;
    pageId: string;
    revision: number;
    title?: string;
    body?: string;
  },
): Promise<Page> {
  const team = await requireWorkspace(deps, input.userId);
  return editPage(deps, team.id, {
    pageId: input.pageId,
    spaceId: input.spaceId,
    revision: input.revision,
    ...(input.title === undefined ? {} : { title: input.title }),
    ...(input.body === undefined ? {} : { body: input.body }),
    author: "owner",
  });
}

/**
 * Moves a page, with its subpages, to `index` among `parentId`'s children (or
 * the root's, for null), then numbers both sibling lists densely from 0. A
 * move changes no revision: it is not an edit. Returns the space's pages
 * afterwards. Throws NoTeamError, PageNotFoundError, PageMoveError (into
 * its own subtree), LimitReachedError("depth") or PageFixedError (a CMO
 * Space's section or fixed page). In a CMO Space, a page never lands before
 * the sections at the root or a section's fixed pages.
 */
export async function movePage(
  deps: SpaceDeps,
  input: {
    userId: string;
    spaceId: string;
    pageId: string;
    parentId: string | null;
    index: number;
  },
): Promise<Page[]> {
  const team = await requireWorkspace(deps, input.userId);
  return deps.locks.withLock(spacesLock(team.id), async () => {
    const pages = await deps.repos.pages.listBySpace(team.id, input.spaceId);
    const byId = new Map(pages.map((page) => [page.id, page]));
    const page = byId.get(input.pageId);
    if (!page) throw new PageNotFoundError();
    if (cmoKeyOf(page)) throw new PageFixedError();
    const parent = input.parentId === null ? null : byId.get(input.parentId);
    if (parent === undefined) throw new PageNotFoundError();
    const subtree = subtreeIds(pages, page.id);
    if (parent && subtree.includes(parent.id)) throw new PageMoveError();
    // How many levels the moved subtree spans, counting the page itself.
    const height =
      Math.max(...subtree.map((id) => depthOf(byId, byId.get(id) as Page))) -
      depthOf(byId, page) +
      1;
    if ((parent ? depthOf(byId, parent) : 0) + height > PAGE_DEPTH_MAX) {
      throw new LimitReachedError("depth");
    }

    // Pages arrive in position order, so each sibling list is already sorted.
    const siblings = (parentId: string | null) =>
      pages.filter((sibling) => sibling.parentId === parentId && sibling.id !== page.id);
    const target = siblings(input.parentId);
    const first = isCmoSpace(input.spaceId, pages)
      ? fixedChildCount(input.spaceId, input.parentId)
      : 0;
    const index = Math.min(Math.max(input.index, first), target.length);
    target.splice(index, 0, { ...page, parentId: input.parentId });
    const renumbered = [
      ...target,
      ...(page.parentId === input.parentId ? [] : siblings(page.parentId)),
    ];
    const positions = new Map<string | null, number>();
    for (const sibling of renumbered) {
      const position = positions.get(sibling.parentId) ?? 0;
      positions.set(sibling.parentId, position + 1);
      const before = byId.get(sibling.id) as Page;
      if (before.parentId === sibling.parentId && before.position === position) continue;
      const moved = await deps.repos.pages.update({ ...sibling, position }, before.revision);
      // Only another process can have edited it in between.
      if (!moved) throw new PageConflictError();
    }
    return deps.repos.pages.listBySpace(team.id, input.spaceId);
  });
}

/**
 * Deletes the page and its subpages; a no-op for a missing page. Throws
 * NoTeamError, or PageFixedError when a CMO Space's section or fixed page
 * would go with it.
 */
export async function deletePage(
  deps: SpaceDeps,
  input: { userId: string; spaceId: string; pageId: string },
): Promise<void> {
  const team = await requireWorkspace(deps, input.userId);
  await deps.locks.withLock(spacesLock(team.id), async () => {
    const pages = await deps.repos.pages.listBySpace(team.id, input.spaceId);
    if (!pages.some((page) => page.id === input.pageId)) return;
    const ids = subtreeIds(pages, input.pageId);
    if (ids.some((id) => cmoKeyOf({ id, spaceId: input.spaceId }))) throw new PageFixedError();
    await deps.repos.pages.deleteMany(team.id, ids);
  });
}
