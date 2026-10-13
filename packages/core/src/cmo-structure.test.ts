import type { CmoRole } from "@hush/contracts";
import {
  CMO_PAGE_TITLES,
  CMO_PRIOR_KIT_BODIES,
  CMO_ROLES,
  CMO_SECTIONS,
  findBotTemplate,
  PAGE_DEPTH_MAX,
} from "@hush/contracts";
import { describe, expect, it } from "vitest";
import type { CmoPlan } from "./cmo-structure.js";
import {
  cmoCanonicalTitle,
  cmoKeyOf,
  cmoPageId,
  cmoPlanNeedsLedger,
  cmoSectionId,
  cmoStructure,
  cmoStructurePages,
  fixedChildCount,
  holdingRoleOf,
  isCmoSpace,
  isUnderMedia,
  planCmoStructure,
  templatePageId,
} from "./cmo-structure.js";
import type { Page } from "./domain.js";

// Fake ids and sample content only.
const SPACE = "space-a";
const TEAM = "team-a";
const CREATED = new Date("2026-09-01T00:00:00.000Z");
const EDITED = new Date("2026-10-01T09:30:00.000Z");
const kit = findBotTemplate("cmo")!.pages;

function page(fields: Partial<Page> & Pick<Page, "id" | "title">): Page {
  return {
    teamId: TEAM,
    spaceId: SPACE,
    parentId: null,
    body: "Example body.\n",
    position: 0,
    revision: 3,
    updatedBy: "bot",
    createdAt: CREATED,
    updatedAt: EDITED,
    ...fields,
  };
}

/** A Space as 41174ec made it: thirteen fixed pages at the top, in kit order. */
function flatSpace(): Page[] {
  return CMO_ROLES.slice(0, 13).map((role, position) =>
    page({
      id: templatePageId(SPACE, position),
      title: CMO_PAGE_TITLES[role],
      body: kit[position]!.body,
      position,
    }),
  );
}

/** A Space as 330d55f made it: the Product brief, Campaign and Results only. */
function firstKitSpace(): Page[] {
  return (["brief", "campaign", "results"] as const).map((role, position) =>
    page({
      id: templatePageId(SPACE, position),
      title: CMO_PAGE_TITLES[role],
      body: CMO_PRIOR_KIT_BODIES[position]!,
      position,
    }),
  );
}

function plan(pages: readonly Page[], bound: readonly string[] = []): CmoPlan {
  return planCmoStructure({
    teamId: TEAM,
    spaceId: SPACE,
    spaceCreatedAt: CREATED,
    pages,
    boundPageIds: new Set(bound),
  });
}

/** What applying a plan leaves: what ensureCmoStructure writes, in memory. */
function applied(pages: readonly Page[], next: CmoPlan): Page[] {
  const byId = new Map(pages.map((entry) => [entry.id, { ...entry }]));
  for (const created of next.create) byId.set(created.id, created);
  for (const { page: moved, parentId, position } of next.move) {
    byId.set(moved.id, { ...byId.get(moved.id)!, parentId, position });
  }
  for (const { page: renamed, title } of next.retitle) {
    byId.set(renamed.id, { ...byId.get(renamed.id)!, title });
  }
  return [...byId.values()];
}

const role = (id: CmoRole) => cmoPageId(SPACE, id);
const section = (key: (typeof CMO_SECTIONS)[number]["key"]) => cmoSectionId(SPACE, key);

/** Each list's titles, by parent, in position order. */
function tree(pages: readonly Page[]): Record<string, string[]> {
  const titles = new Map(pages.map((entry) => [entry.id, entry.title]));
  const lists: Record<string, Page[]> = {};
  for (const entry of pages) {
    const parent = entry.parentId === null ? "(root)" : (titles.get(entry.parentId) ?? "?");
    lists[parent] = [...(lists[parent] ?? []), entry];
  }
  return Object.fromEntries(
    Object.entries(lists).map(([parent, list]) => [
      parent,
      list.sort((a, b) => a.position - b.position).map((entry) => entry.title),
    ]),
  );
}

describe("CMO structure ids", () => {
  it("keeps the position-derived template ids and namespaces the sections apart", () => {
    // Golden: these ids are stored in every existing Space; they never change.
    expect(templatePageId("space-a", 0)).toBe(
      "c7dd24d985ec7fbeae20ebaed21a4ab785ad270aaf051a4ed86e213765fb9ec8",
    );
    expect(templatePageId("space-a", 13)).toBe(
      "c1ea748403803f5b94196b5e81b033da7e0c62c489357f263ab71eebfc99833f",
    );
    expect(cmoSectionId("space-a", "strategy")).toBe(
      "dc714a8e0ed74900c36627a59bdefaa13ccb970dbc730d42d2866868dd68a48b",
    );
    expect(cmoPageId(SPACE, "brief")).toBe(templatePageId(SPACE, 0));
    expect(cmoPageId(SPACE, "experiments")).toBe(templatePageId(SPACE, 13));
    expect(cmoPageId("space-b", "brief")).not.toBe(cmoPageId(SPACE, "brief"));
    const structure = cmoStructure(SPACE);
    expect(structure.keys.size).toBe(CMO_SECTIONS.length + CMO_ROLES.length);
    expect(cmoStructure(SPACE)).toBe(structure);
  });

  it("names each structure page's key and canonical title", () => {
    expect(cmoKeyOf({ id: role("media"), spaceId: SPACE })).toBe("media");
    expect(cmoKeyOf({ id: section("content"), spaceId: SPACE })).toBe("content");
    // The same id in another Space is no structure page there.
    expect(cmoKeyOf({ id: role("media"), spaceId: "space-b" })).toBeNull();
    expect(cmoKeyOf({ id: "owner-page", spaceId: SPACE })).toBeNull();
    expect(cmoCanonicalTitle("measure")).toBe("Measure");
    expect(cmoCanonicalTitle("geo")).toBe("AI visibility");
    expect(isCmoSpace(SPACE, flatSpace())).toBe(true);
    expect(isCmoSpace(SPACE, [page({ id: "owner-page", title: "Notes" })])).toBe(false);
  });

  it("finds the holding page above a page, and what lies strictly under Media", () => {
    const pages = [
      ...cmoStructurePages({ teamId: TEAM, spaceId: SPACE, at: CREATED }),
      page({ id: "article", title: "Articles/Example", parentId: role("media") }),
      page({ id: "draft", title: "Example draft", parentId: "article" }),
      page({ id: "brief-note", title: "Example note", parentId: role("brief") }),
      page({ id: "loose", title: "Loose", parentId: section("strategy") }),
      page({ id: "root", title: "Root" }),
    ];
    expect(holdingRoleOf(SPACE, pages, "draft")).toBe("media");
    expect(holdingRoleOf(SPACE, pages, role("experiments"))).toBe("experiments");
    expect(holdingRoleOf(SPACE, pages, "brief-note")).toBeNull();
    expect(holdingRoleOf(SPACE, pages, "loose")).toBeNull();
    expect(holdingRoleOf(SPACE, pages, section("content"))).toBeNull();
    expect(holdingRoleOf(SPACE, pages, "root")).toBeNull();
    expect(holdingRoleOf(SPACE, pages, "missing")).toBeNull();
    expect(isUnderMedia(SPACE, pages, "article")).toBe(true);
    expect(isUnderMedia(SPACE, pages, "draft")).toBe(true);
    expect(isUnderMedia(SPACE, pages, role("media"))).toBe(false);
    expect(isUnderMedia(SPACE, pages, role("campaign"))).toBe(false);
    expect(isUnderMedia(SPACE, pages, section("content"))).toBe(false);
    expect(isUnderMedia(SPACE, pages, "root")).toBe(false);
  });

  it("counts the fixed children that lead each list", () => {
    expect(fixedChildCount(SPACE, null)).toBe(4);
    expect(fixedChildCount(SPACE, section("strategy"))).toBe(4);
    expect(fixedChildCount(SPACE, section("content"))).toBe(2);
    expect(fixedChildCount(SPACE, section("measure"))).toBe(3);
    expect(fixedChildCount(SPACE, role("media"))).toBe(0);
    expect(fixedChildCount(SPACE, "owner-page")).toBe(0);
  });
});

describe("planCmoStructure", () => {
  it("plans nothing for a Space set up in its structure", () => {
    const fresh = cmoStructurePages({ teamId: TEAM, spaceId: SPACE, at: CREATED });
    expect(fresh).toHaveLength(18);
    expect(plan(fresh)).toEqual({ create: [], move: [], retitle: [] });
    expect(cmoPlanNeedsLedger(SPACE, fresh)).toBe(false);
  });

  it("files a flat thirteen-page Space into its four sections, adding Experiments", () => {
    const next = plan(flatSpace());
    expect(next.create.map((entry) => entry.title)).toEqual([
      "Strategy",
      "Channels",
      "Content",
      "Measure",
      "Experiments",
    ]);
    // Created as the Space's own pages: dated with it, by the owner, at revision 1.
    for (const created of next.create) {
      expect(created).toMatchObject({
        teamId: TEAM,
        spaceId: SPACE,
        revision: 1,
        updatedBy: "owner",
        createdAt: CREATED,
        updatedAt: CREATED,
      });
    }
    expect(next.create[0]).toMatchObject({
      parentId: null,
      position: 0,
      body: `${CMO_SECTIONS[0]!.purpose}\n`,
    });
    expect(next.create[4]).toMatchObject({ parentId: section("measure"), position: 2 });
    expect(next.move).toHaveLength(13);
    expect(next.retitle).toEqual([]);
    const after = applied(flatSpace(), next);
    expect(tree(after)).toEqual({
      "(root)": ["Strategy", "Channels", "Content", "Measure"],
      Strategy: ["Product brief", "Voice", "Campaign", "Competitors"],
      Channels: ["Search", "AI visibility", "Communities", "Social", "Creators"],
      Content: ["Media", "Fixes"],
      Measure: ["Results", "Site snapshot", "Experiments"],
    });
    expect(plan(after)).toEqual({ create: [], move: [], retitle: [] });
  });

  it("gives a first-kit Space its eleven missing pages and four sections", () => {
    const next = plan(firstKitSpace());
    expect(next.create).toHaveLength(15);
    expect(next.create.filter((entry) => entry.parentId !== null)).toHaveLength(11);
    // Parents first, so a database's parent key is satisfied page by page.
    const order = next.create.map((entry) => entry.id);
    for (const created of next.create) {
      if (created.parentId !== null) {
        expect(order.indexOf(created.parentId)).toBeLessThan(order.indexOf(created.id));
      }
    }
    expect(next.create.find((entry) => entry.id === role("voice"))?.body).toBe(kit[3]!.body);
    expect(next.move.map((entry) => entry.page.title)).toEqual([
      "Product brief",
      "Campaign",
      "Results",
    ]);
    // Their bodies stay as the first kit wrote them: a move is no edit.
    const after = applied(firstKitSpace(), next);
    expect(after.find((entry) => entry.id === role("campaign"))?.body).toBe(
      CMO_PRIOR_KIT_BODIES[1],
    );
    expect(plan(after)).toEqual({ create: [], move: [], retitle: [] });
  });

  it("files root articles and video plans under Media, and leaves the owner's own pages", () => {
    const pages = [
      ...flatSpace(),
      page({ id: "owner-notes", title: "Owner notes", position: 13 }),
      page({ id: "article", title: "Articles/Example guide", position: 14 }),
      page({ id: "video", title: "Video/Example clip", position: 15 }),
      page({ id: "bound", title: "Example launch plan", position: 16 }),
      page({ id: "media-child", title: "Already filed", parentId: role("media"), position: 0 }),
    ];
    expect(cmoPlanNeedsLedger(SPACE, pages)).toBe(true);
    const after = applied(pages, plan(pages, ["bound"]));
    expect(tree(after)["(root)"]).toEqual([
      "Strategy",
      "Channels",
      "Content",
      "Measure",
      "Owner notes",
    ]);
    expect(tree(after).Media).toEqual([
      "Already filed",
      "Articles/Example guide",
      "Video/Example clip",
      "Example launch plan",
    ]);
    // Without the ledger's binding, an unprefixed page is the owner's and stays.
    expect(tree(applied(pages, plan(pages))).Media).not.toContain("Example launch plan");
  });

  it("leaves a root article whose subpages would sink past the depth limit", () => {
    const pages = [
      ...flatSpace(),
      page({ id: "deep", title: "Articles/Deep", position: 13 }),
      page({ id: "deep-2", title: "Part", parentId: "deep" }),
      page({ id: "deep-3", title: "Section", parentId: "deep-2" }),
    ];
    const after = applied(pages, plan(pages));
    expect(after.find((entry) => entry.id === "deep")?.parentId).toBeNull();
    expect(tree(after)["(root)"]).toContain("Articles/Deep");
  });

  it("lifts a page that nesting would push past the depth limit, appending it above", () => {
    const pages = [
      ...flatSpace(),
      page({ id: "two", title: "Two", parentId: role("social"), position: 0 }),
      page({ id: "three", title: "Three", parentId: "two", position: 0 }),
      page({ id: "four", title: "Four", parentId: "three", position: 0 }),
      page({ id: "three-b", title: "Three B", parentId: "two", position: 1 }),
    ];
    const after = applied(pages, plan(pages));
    // Social now sits at depth 2, so Four would be at 5: it joins Three's parent, last.
    expect(after.find((entry) => entry.id === "four")?.parentId).toBe("two");
    expect(tree(after).Two).toEqual(["Three", "Three B", "Four"]);
    const depth = (id: string): number => {
      const parent = after.find((entry) => entry.id === id)?.parentId ?? null;
      return parent === null ? 1 : 1 + depth(parent);
    };
    for (const entry of after) expect(depth(entry.id)).toBeLessThanOrEqual(PAGE_DEPTH_MAX);
    expect(plan(after)).toEqual({ create: [], move: [], retitle: [] });
  });

  it("restores a renamed fixed page's title without touching its revision", () => {
    const pages = flatSpace().map((entry) =>
      entry.id === role("voice") ? { ...entry, title: "Tone of voice" } : entry,
    );
    const next = plan(pages);
    expect(next.retitle).toEqual([
      { page: pages.find((entry) => entry.id === role("voice")), title: "Voice" },
    ]);
    const voice = applied(pages, next).find((entry) => entry.id === role("voice"));
    expect(voice).toMatchObject({ title: "Voice", revision: 3, updatedAt: EDITED });
  });

  it("needs the ledger only while unstructured root pages could be article pages", () => {
    expect(cmoPlanNeedsLedger(SPACE, flatSpace())).toBe(false);
    expect(
      cmoPlanNeedsLedger(SPACE, [...flatSpace(), page({ id: "a", title: "Articles/Example" })]),
    ).toBe(false);
    const owner = page({ id: "notes", title: "Owner notes", position: 13 });
    expect(cmoPlanNeedsLedger(SPACE, [...flatSpace(), owner])).toBe(true);
    const structured = [
      ...cmoStructurePages({ teamId: TEAM, spaceId: SPACE, at: CREATED }),
      { ...owner, position: 4 },
    ];
    expect(cmoPlanNeedsLedger(SPACE, structured)).toBe(false);
    expect(plan(structured)).toEqual({ create: [], move: [], retitle: [] });
  });
});
