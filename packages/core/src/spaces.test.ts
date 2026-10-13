import {
  PAGE_DEPTH_MAX,
  PAGE_SEARCH_RESULTS_MAX,
  PAGES_PER_SPACE_MAX,
  SPACES_PER_WORKSPACE_MAX,
} from "@hush/contracts";
import { describe, expect, it } from "vitest";
import { cmoPageId, cmoSectionId } from "./cmo-structure.js";
import type { Page } from "./domain.js";
import { LimitReachedError } from "./errors.js";
import type { BotLocks } from "./locks.js";
import { createBotLocks } from "./locks.js";
import { createMemoryRepos } from "./memory.js";
import { createBot } from "./services.js";
import {
  createPage,
  createSpace,
  deletePage,
  deleteSpace,
  editPage,
  getPage,
  listAllPages,
  listPages,
  listSpaces,
  movePage,
  PageConflictError,
  PageFixedError,
  PageMoveError,
  PageNotFoundError,
  renameSpace,
  SpaceFixedError,
  SpaceNotFoundError,
  searchPages,
  updatePage,
} from "./spaces.js";
import { NoTeamError } from "./teams.js";
import { seedEntitlement } from "./test-support.js";

const T0 = "2026-03-02T08:00:00.000Z";

async function setup() {
  const repos = createMemoryRepos();
  let current = Date.parse(T0);
  for (const index of [1, 2]) {
    await repos.teams.create({
      id: `team-${index}`,
      ownerId: `user-${index}`,
      name: "Example workspace",
      createdAt: new Date(T0),
    });
  }
  // Records every lock key, so tests can tell the spaces lock from the run lock.
  const lockKeys: string[] = [];
  const inner = createBotLocks();
  const locks: BotLocks = {
    withLock(key, work) {
      lockKeys.push(key);
      return inner.withLock(key, work);
    },
  };
  const deps = { repos, now: () => new Date(current), locks };
  return {
    repos,
    deps,
    lockKeys,
    at: (iso: string) => {
      current = Date.parse(iso);
    },
  };
}

const owner = { userId: "user-1" };

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => {
      throw new Error("expected a rejection");
    },
    (error: unknown) => error,
  );
}

async function limit(promise: Promise<unknown>): Promise<string> {
  const error = await rejection(promise);
  expect(error).toBeInstanceOf(LimitReachedError);
  return (error as LimitReachedError).limit;
}

/** A space with root pages A, B and C, and A1, A2 under A. */
async function seedTree(deps: Awaited<ReturnType<typeof setup>>["deps"]) {
  const space = await createSpace(deps, { ...owner, name: "Notes" });
  const target = { ...owner, spaceId: space.id };
  const a = await createPage(deps, { ...target, title: "A" });
  const b = await createPage(deps, { ...target, title: "B" });
  const c = await createPage(deps, { ...target, title: "C" });
  const a1 = await createPage(deps, { ...target, parentId: a.id, title: "A1" });
  const a2 = await createPage(deps, { ...target, parentId: a.id, title: "A2" });
  return { space, target, a, b, c, a1, a2 };
}

/** Each page as [title, parent title, position], in the repo's order. */
function shape(pages: Page[]): [string, string | null, number][] {
  const titles = new Map(pages.map((page) => [page.id, page.title]));
  return pages.map((page) => [
    page.title,
    page.parentId === null ? null : (titles.get(page.parentId) ?? "?"),
    page.position,
  ]);
}

describe("spaces", () => {
  it("creates, lists and renames spaces with their page counts", async () => {
    const { deps, at } = await setup();
    const space = await createSpace(deps, { ...owner, name: "  Notes  " });
    expect(space).toEqual({
      id: expect.any(String),
      teamId: "team-1",
      name: "Notes",
      pageCount: 0,
      createdAt: new Date(T0),
      updatedAt: new Date(T0),
    });
    await createPage(deps, { ...owner, spaceId: space.id, title: "Reading list" });
    at("2026-03-02T09:00:00.000Z");
    const renamed = await renameSpace(deps, { ...owner, spaceId: space.id, name: "Work" });
    expect(renamed).toMatchObject({
      name: "Work",
      pageCount: 1,
      updatedAt: new Date("2026-03-02T09:00:00.000Z"),
    });
    expect(await listSpaces(deps, owner)).toEqual([renamed]);
    expect(await listSpaces(deps, { ...owner, userId: "user-2" })).toEqual([]);
  });

  it("caps a workspace's spaces under the spaces lock, never the run lock", async () => {
    const { repos, deps, lockKeys } = await setup();
    const results = await Promise.allSettled(
      Array.from({ length: SPACES_PER_WORKSPACE_MAX + 2 }, (_, index) =>
        createSpace(deps, { ...owner, name: `Space ${index}` }),
      ),
    );
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(
      SPACES_PER_WORKSPACE_MAX,
    );
    for (const result of results) {
      if (result.status === "rejected") {
        expect(result.reason).toBeInstanceOf(LimitReachedError);
        expect((result.reason as LimitReachedError).limit).toBe("spaces");
      }
    }
    expect(await repos.spaces.listByTeamId("team-1")).toHaveLength(SPACES_PER_WORKSPACE_MAX);
    expect(new Set(lockKeys)).toEqual(new Set(["spaces:team-1"]));
    // The cap is per workspace.
    await expect(
      createSpace(deps, { ...owner, userId: "user-2", name: "Notes" }),
    ).resolves.toBeDefined();
  });

  it("deletes a space with all its pages, idempotently and only through its own workspace", async () => {
    const { repos, deps } = await setup();
    const { space, a } = await seedTree(deps);
    await deleteSpace(deps, { ...owner, userId: "user-2", spaceId: space.id });
    expect(await repos.pages.countBySpace("team-1", space.id)).toBe(5);
    await expect(
      deleteSpace(deps, { ...owner, userId: "user-without-workspace", spaceId: space.id }),
    ).rejects.toBeInstanceOf(NoTeamError);
    await deleteSpace(deps, { ...owner, spaceId: space.id });
    await deleteSpace(deps, { ...owner, spaceId: space.id });
    expect(await listSpaces(deps, owner)).toEqual([]);
    expect(await repos.pages.findById("team-1", a.id)).toBeNull();
    expect(await repos.pages.countBySpace("team-1", space.id)).toBe(0);
  });

  it("treats another workspace's or user's space as not found", async () => {
    const { deps } = await setup();
    const space = await createSpace(deps, { ...owner, name: "Notes" });
    const other = { ...owner, userId: "user-2", spaceId: space.id };
    expect(await rejection(renameSpace(deps, { ...other, name: "Mine" }))).toBeInstanceOf(
      SpaceNotFoundError,
    );
    expect(await rejection(listPages(deps, other))).toBeInstanceOf(SpaceNotFoundError);
    expect(await rejection(createPage(deps, { ...other, title: "Mine" }))).toBeInstanceOf(
      SpaceNotFoundError,
    );
    expect(
      await rejection(listSpaces(deps, { ...owner, userId: "user-without-workspace" })),
    ).toBeInstanceOf(NoTeamError);
    expect((await listSpaces(deps, owner))[0]?.name).toBe("Notes");
  });
});

describe("pages", () => {
  it("creates pages after their last sibling, as the owner, at revision 1", async () => {
    const { repos, deps, lockKeys } = await setup();
    const { space, target, a, a1, a2 } = await seedTree(deps);
    expect(a).toEqual({
      id: expect.any(String),
      teamId: "team-1",
      spaceId: space.id,
      parentId: null,
      title: "A",
      body: "",
      position: 0,
      revision: 1,
      updatedBy: "owner",
      createdAt: new Date(T0),
      updatedAt: new Date(T0),
    });
    expect([a1.position, a2.position]).toEqual([0, 1]);
    // A gap left by a delete never makes a new page share a position.
    await deletePage(deps, { ...target, pageId: a1.id });
    const a3 = await createPage(deps, { ...target, parentId: a.id, title: "A3" });
    expect(a3.position).toBe(2);
    expect(shape(await listPages(deps, target))).toEqual([
      ["A", null, 0],
      ["B", null, 1],
      ["C", null, 2],
      ["A2", "A", 1],
      ["A3", "A", 2],
    ]);
    expect(await repos.pages.findById("team-1", a3.id)).toEqual(a3);
    expect(lockKeys.every((key) => key === "spaces:team-1")).toBe(true);
  });

  it("caps the pages in a space, counted and inserted in one step", async () => {
    const { repos, deps } = await setup();
    const space = await createSpace(deps, { ...owner, name: "Notes" });
    const results = await Promise.allSettled(
      Array.from({ length: PAGES_PER_SPACE_MAX + 2 }, (_, index) =>
        createPage(deps, { ...owner, spaceId: space.id, title: `Page ${index}` }),
      ),
    );
    const refused = results.flatMap((result) =>
      result.status === "rejected" ? [result.reason] : [],
    );
    expect(refused).toHaveLength(2);
    for (const error of refused) expect((error as LimitReachedError).limit).toBe("pages");
    expect(await repos.pages.countBySpace("team-1", space.id)).toBe(PAGES_PER_SPACE_MAX);
    // Positions stay unique even when created concurrently.
    const positions = (await repos.pages.listBySpace("team-1", space.id)).map(
      (page) => page.position,
    );
    expect(new Set(positions).size).toBe(PAGES_PER_SPACE_MAX);
    // The cap is per space.
    const another = await createSpace(deps, { ...owner, name: "More" });
    await expect(
      createPage(deps, { ...owner, spaceId: another.id, title: "First" }),
    ).resolves.toBeDefined();
  });

  it(`nests pages at most ${PAGE_DEPTH_MAX} deep`, async () => {
    const { deps } = await setup();
    const space = await createSpace(deps, { ...owner, name: "Notes" });
    const target = { ...owner, spaceId: space.id };
    let parentId: string | null = null;
    for (let depth = 1; depth <= PAGE_DEPTH_MAX; depth += 1) {
      parentId = (await createPage(deps, { ...target, parentId, title: `Level ${depth}` })).id;
    }
    expect(await limit(createPage(deps, { ...target, parentId, title: "Too deep" }))).toBe("depth");
    expect(await listPages(deps, target)).toHaveLength(PAGE_DEPTH_MAX);
  });

  it("finds a parent only in the same space of the same bot", async () => {
    const { deps } = await setup();
    const { target, a } = await seedTree(deps);
    const elsewhere = await createSpace(deps, { ...owner, name: "Elsewhere" });
    expect(
      await rejection(
        createPage(deps, { ...owner, spaceId: elsewhere.id, parentId: a.id, title: "X" }),
      ),
    ).toBeInstanceOf(PageNotFoundError);
    expect(
      await rejection(createPage(deps, { ...target, parentId: "missing", title: "X" })),
    ).toBeInstanceOf(PageNotFoundError);
  });

  it("saves the owner's edit only at the revision they read", async () => {
    const { deps, at } = await setup();
    const { target, a } = await seedTree(deps);
    at("2026-03-02T09:00:00.000Z");
    const saved = await updatePage(deps, { ...target, pageId: a.id, revision: 1, body: "Mine." });
    expect(saved).toEqual({
      ...a,
      body: "Mine.",
      revision: 2,
      updatedBy: "owner",
      updatedAt: new Date("2026-03-02T09:00:00.000Z"),
    });
    // The bot writes over whatever is there, with no revision to check.
    const botEdit = await editPage(deps, "team-1", {
      pageId: a.id,
      body: "Theirs.",
      author: "bot",
    });
    expect(botEdit).toMatchObject({ body: "Theirs.", title: "A", revision: 3, updatedBy: "bot" });
    // A save still based on revision 2 would silently overwrite the bot: refused.
    expect(
      await rejection(
        updatePage(deps, { ...target, pageId: a.id, revision: 2, body: "Mine again." }),
      ),
    ).toBeInstanceOf(PageConflictError);
    expect(await getPage(deps, { ...target, pageId: a.id })).toEqual(botEdit);
    // Keeping theirs' revision applies the save, title included.
    await expect(
      updatePage(deps, { ...target, pageId: a.id, revision: 3, title: " Renamed ", body: "Mine." }),
    ).resolves.toMatchObject({ title: "Renamed", body: "Mine.", revision: 4, updatedBy: "owner" });
  });

  it("moves a page among new siblings and numbers both sibling lists densely", async () => {
    const { deps } = await setup();
    const { target, a, b, a2 } = await seedTree(deps);
    const moved = await movePage(deps, { ...target, pageId: b.id, parentId: a.id, index: 1 });
    expect(shape(moved)).toEqual([
      ["A", null, 0],
      ["C", null, 1],
      ["A1", "A", 0],
      ["B", "A", 1],
      ["A2", "A", 2],
    ]);
    // A move is not an edit: revisions and authors stay.
    const byId = new Map(moved.map((page) => [page.id, page]));
    expect(byId.get(b.id)).toMatchObject({
      revision: 1,
      updatedBy: "owner",
      updatedAt: b.updatedAt,
    });

    // Reordering within one parent, with an index past the end clamped to it.
    expect(
      shape(await movePage(deps, { ...target, pageId: a.id, parentId: null, index: 9 })),
    ).toEqual([
      ["C", null, 0],
      ["A", null, 1],
      ["A1", "A", 0],
      ["B", "A", 1],
      ["A2", "A", 2],
    ]);
    // Back to the root, at the front.
    expect(
      shape(await movePage(deps, { ...target, pageId: a2.id, parentId: null, index: 0 })),
    ).toEqual([
      ["A2", null, 0],
      ["C", null, 1],
      ["A", null, 2],
      ["A1", "A", 0],
      ["B", "A", 1],
    ]);
  });

  it("refuses to move a page into itself or its own subpages", async () => {
    const { deps } = await setup();
    const { target, a, a1 } = await seedTree(deps);
    const before = await listPages(deps, target);
    expect(
      await rejection(movePage(deps, { ...target, pageId: a.id, parentId: a1.id, index: 0 })),
    ).toBeInstanceOf(PageMoveError);
    expect(
      await rejection(movePage(deps, { ...target, pageId: a.id, parentId: a.id, index: 0 })),
    ).toBeInstanceOf(PageMoveError);
    expect(await listPages(deps, target)).toEqual(before);
  });

  it("refuses a move that would nest the moved subpages too deep", async () => {
    const { deps } = await setup();
    const { target, a, a1 } = await seedTree(deps);
    // A deep chain: Y1 > Y2 > Y3.
    const y1 = await createPage(deps, { ...target, title: "Y1" });
    const y2 = await createPage(deps, { ...target, parentId: y1.id, title: "Y2" });
    const y3 = await createPage(deps, { ...target, parentId: y2.id, title: "Y3" });
    // A spans two levels (A > A1): under Y3 its child would sit at depth 5.
    expect(
      await limit(movePage(deps, { ...target, pageId: a.id, parentId: y3.id, index: 0 })),
    ).toBe("depth");
    const moved = await movePage(deps, { ...target, pageId: a.id, parentId: y2.id, index: 0 });
    expect(moved.find((page) => page.id === a1.id)?.parentId).toBe(a.id);
    expect(moved.find((page) => page.id === a.id)?.parentId).toBe(y2.id);
  });

  it("deletes a page with its subpages, idempotently", async () => {
    const { repos, deps } = await setup();
    const { target, a, b, a1 } = await seedTree(deps);
    const deeper = await createPage(deps, { ...target, parentId: a1.id, title: "A1a" });
    await deletePage(deps, { ...target, pageId: a.id });
    await deletePage(deps, { ...target, pageId: a.id });
    expect(shape(await listPages(deps, target))).toEqual([
      ["B", null, 1],
      ["C", null, 2],
    ]);
    expect(await repos.pages.findById("team-1", deeper.id)).toBeNull();
    expect(await repos.pages.findById("team-1", b.id)).not.toBeNull();
  });

  it("treats another workspace's or another space's page as not found", async () => {
    const { repos, deps } = await setup();
    const { target, a } = await seedTree(deps);
    const elsewhere = await createSpace(deps, { ...owner, name: "Elsewhere" });
    const otherWorkspace = { ...target, userId: "user-2", pageId: a.id };
    const otherSpace = { ...target, spaceId: elsewhere.id, pageId: a.id };
    for (const other of [otherWorkspace, otherSpace]) {
      expect(await rejection(getPage(deps, other))).toBeInstanceOf(PageNotFoundError);
      expect(
        await rejection(updatePage(deps, { ...other, revision: 1, body: "Mine." })),
      ).toBeInstanceOf(PageNotFoundError);
      expect(
        await rejection(movePage(deps, { ...other, parentId: null, index: 0 })),
      ).toBeInstanceOf(PageNotFoundError);
      await deletePage(deps, other);
    }
    expect(
      await rejection(getPage(deps, { ...target, userId: "user-without-workspace", pageId: a.id })),
    ).toBeInstanceOf(NoTeamError);
    expect(await repos.pages.findById("team-1", a.id)).toEqual(a);
  });
});

describe("every page", () => {
  it("lists the workspace's pages across its spaces, most recently edited first", async () => {
    const { deps, at } = await setup();
    const { target, a, b, c, a1, a2 } = await seedTree(deps);
    const elsewhere = await createSpace(deps, { ...owner, name: "Elsewhere" });
    at("2026-03-02T09:00:00.000Z");
    const later = await createPage(deps, { ...owner, spaceId: elsewhere.id, title: "Later" });
    at("2026-03-02T10:00:00.000Z");
    const edited = await updatePage(deps, { ...target, pageId: b.id, revision: 1, body: "New." });
    await createSpace(deps, { ...owner, userId: "user-2", name: "Theirs" }).then((space) =>
      createPage(deps, { ...owner, userId: "user-2", spaceId: space.id, title: "Theirs" }),
    );
    // Same edit time: ordered by id.
    const tied = [a, c, a1, a2].map((page) => page.id).sort();
    expect((await listAllPages(deps, owner)).map((page) => page.id)).toEqual([
      edited.id,
      later.id,
      ...tied,
    ]);
    expect(await listAllPages(deps, { ...owner, userId: "user-2" })).toHaveLength(1);
    expect(
      await rejection(listAllPages(deps, { ...owner, userId: "user-without-workspace" })),
    ).toBeInstanceOf(NoTeamError);
  });

  it("searches titles and bodies of the workspace's own pages, capped", async () => {
    const { deps, at } = await setup();
    const space = await createSpace(deps, { ...owner, name: "Notes" });
    const target = { ...owner, spaceId: space.id };
    const titled = await createPage(deps, { ...target, title: "Tide tables" });
    at("2026-03-02T09:00:00.000Z");
    const bodied = await createPage(deps, { ...target, title: "Log", body: "Low TIDE at noon." });
    await createPage(deps, { ...target, title: "Unrelated" });
    const theirs = await createSpace(deps, { ...owner, userId: "user-2", name: "Theirs" });
    await createPage(deps, { ...owner, userId: "user-2", spaceId: theirs.id, title: "Tide" });

    const found = await searchPages(deps, { ...owner, query: "  tide " });
    expect(found.map((page) => page.id)).toEqual([bodied.id, titled.id]);
    expect(await searchPages(deps, { ...owner, query: "nothing like it" })).toEqual([]);
    await expect(searchPages(deps, { ...owner, query: "   " })).rejects.toThrow();
    expect(
      await rejection(
        searchPages(deps, { ...owner, userId: "user-without-workspace", query: "tide" }),
      ),
    ).toBeInstanceOf(NoTeamError);

    for (let index = 0; index < PAGE_SEARCH_RESULTS_MAX; index += 1) {
      await createPage(deps, { ...target, title: `Tide ${index}` });
    }
    expect(await searchPages(deps, { ...owner, query: "tide" })).toHaveLength(
      PAGE_SEARCH_RESULTS_MAX,
    );
  });
});

describe("a CMO Space's fixed pages, for the owner", () => {
  async function product() {
    const repos = createMemoryRepos();
    const { teamId } = await seedEntitlement(repos, "owner");
    const deps = { repos, now: () => new Date(T0), locks: createBotLocks() };
    const cmo = await createBot(deps, {
      userId: "owner",
      name: "CMO",
      templateId: "cmo",
      clientNonce: "example-cmo",
    });
    const spaceId = cmo.templateSpaceId!;
    const owner = { userId: "owner", spaceId };
    return { repos, deps, teamId, cmo, spaceId, owner };
  }

  it("keeps fixed titles while their bodies stay the owner's to edit", async () => {
    const f = await product();
    const voice = cmoPageId(f.spaceId, "voice");
    await expect(
      updatePage(f.deps, { ...f.owner, pageId: voice, revision: 1, title: "Tone" }),
    ).rejects.toBeInstanceOf(PageFixedError);
    await expect(
      updatePage(f.deps, {
        ...f.owner,
        pageId: cmoSectionId(f.spaceId, "strategy"),
        revision: 1,
        title: "Plans",
      }),
    ).rejects.toBeInstanceOf(PageFixedError);
    // The same title sent along with a body is no rename.
    const saved = await updatePage(f.deps, {
      ...f.owner,
      pageId: voice,
      revision: 1,
      title: "Voice",
      body: "Example voice.",
    });
    expect(saved).toMatchObject({ title: "Voice", body: "Example voice.", revision: 2 });
  });

  it("refuses moving or deleting a section or fixed page, or a page holding one", async () => {
    const f = await product();
    const media = cmoPageId(f.spaceId, "media");
    await expect(
      movePage(f.deps, { ...f.owner, pageId: media, parentId: null, index: 9 }),
    ).rejects.toBeInstanceOf(PageFixedError);
    await expect(
      deletePage(f.deps, { ...f.owner, pageId: cmoSectionId(f.spaceId, "content") }),
    ).rejects.toBeInstanceOf(PageFixedError);
    await expect(deletePage(f.deps, { ...f.owner, pageId: media })).rejects.toBeInstanceOf(
      PageFixedError,
    );
    expect(await f.repos.pages.findById(f.teamId, media)).not.toBeNull();
    // An owner page under Media goes, subpages and all.
    const article = await createPage(f.deps, { ...f.owner, parentId: media, title: "Example" });
    await deletePage(f.deps, { ...f.owner, pageId: article.id });
    expect(await f.repos.pages.findById(f.teamId, article.id)).toBeNull();
  });

  it("lands an owner's move after the fixed pages of the list it joins", async () => {
    const f = await product();
    const page = await createPage(f.deps, { ...f.owner, title: "Example notes" });
    const strategy = cmoSectionId(f.spaceId, "strategy");
    const filed = await movePage(f.deps, {
      ...f.owner,
      pageId: page.id,
      parentId: strategy,
      index: 0,
    });
    expect(
      filed
        .filter((entry) => entry.parentId === strategy)
        .sort((a, b) => a.position - b.position)
        .map((entry) => entry.title),
    ).toEqual(["Product brief", "Voice", "Campaign", "Competitors", "Example notes"]);
    const back = await movePage(f.deps, { ...f.owner, pageId: page.id, parentId: null, index: 0 });
    expect(
      back
        .filter((entry) => entry.parentId === null)
        .sort((a, b) => a.position - b.position)
        .map((entry) => entry.title),
    ).toEqual(["Strategy", "Channels", "Content", "Measure", "Example notes"]);
  });

  it("refuses deleting the Space a ready CMO works in", async () => {
    const f = await product();
    await expect(deleteSpace(f.deps, f.owner)).rejects.toBeInstanceOf(SpaceFixedError);
    expect(await f.repos.spaces.findById(f.teamId, f.spaceId)).not.toBeNull();
    // Any other space still goes.
    const other = await createSpace(f.deps, { userId: "owner", name: "Notes" });
    await deleteSpace(f.deps, { userId: "owner", spaceId: other.id });
    expect(await f.repos.spaces.findById(f.teamId, other.id)).toBeNull();
  });
});
