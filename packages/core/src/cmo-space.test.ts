import type { CmoRole } from "@hush/contracts";
import {
  CMO_CHANGED_HEADING,
  CMO_PAGE_TITLES,
  CMO_PRIOR_KIT_BODIES,
  CMO_ROLES,
  findBotTemplate,
  findCmoSlot,
} from "@hush/contracts";
import { describe, expect, it, vi } from "vitest";
import { botTemplateContext } from "./bot-templates.js";
import type { ChatDeps } from "./chat.js";
import { slotDigest } from "./cmo-digest.js";
import {
  CMO_STRUCTURE_RECHECK_MS,
  ensureCmoStructure,
  ensureCmoStructures,
  findCmoPage,
  findRolePage,
} from "./cmo-space.js";
import { cmoPageId, cmoSectionId, planCmoStructure, templatePageId } from "./cmo-structure.js";
import { voiceLearnedLines } from "./critic.js";
import type { Bot, Page } from "./domain.js";
import { createBotEvents } from "./events.js";
import { siteSnapshotJob, snapshotCheckedLine } from "./jobs/site-snapshot.js";
import { createFakeSafeFetch } from "./jobs/test-support.js";
import { createBotLocks } from "./locks.js";
import { appendVoiceEdit } from "./marketing-answer.js";
import { marketingBodyHash } from "./marketing-items.js";
import { createMemoryRepos } from "./memory.js";
import { seedEntitlement } from "./test-support.js";

// Fake ids and sample content only.
const SPACE = "space-a";
const CREATED = new Date("2026-09-01T00:00:00.000Z");
const EDITED = new Date("2026-10-01T09:30:00.000Z");
const START = new Date("2026-10-12T08:00:00.000Z");
const kit = findBotTemplate("cmo")!.pages;

type Era = "flat" | "first-kit";

async function setup(era: Era = "flat") {
  const repos = createMemoryRepos();
  const { teamId } = await seedEntitlement(repos, "owner");
  const clock = { now: START };
  const locks = createBotLocks();
  const keys: string[] = [];
  const withLock = locks.withLock.bind(locks);
  locks.withLock = (key, work) => {
    keys.push(key);
    return withLock(key, work);
  };
  const events = createBotEvents(repos.events, repos.bots);
  const deps = { repos, locks, events, now: () => clock.now };
  const bot: Bot = {
    id: "cmo",
    userId: "owner",
    name: "CMO",
    description: "",
    character: "hush",
    templateId: "cmo",
    templateSpaceId: SPACE,
    templateSetup: "ready",
    createdAt: CREATED,
  };
  await repos.bots.create(bot);
  await repos.spaces.create({
    id: SPACE,
    teamId,
    name: "Example Co · Marketing",
    createdAt: CREATED,
    updatedAt: CREATED,
  });
  const roles: readonly CmoRole[] =
    era === "flat" ? CMO_ROLES.slice(0, 13) : ["brief", "campaign", "results"];
  for (const [position, role] of roles.entries()) {
    await repos.pages.create({
      id: templatePageId(SPACE, position),
      teamId,
      spaceId: SPACE,
      parentId: null,
      // The owner renamed Voice; the upgrade gives it its title back.
      title: role === "voice" ? "Tone" : CMO_PAGE_TITLES[role],
      body: era === "flat" ? kit[position]!.body : CMO_PRIOR_KIT_BODIES[position]!,
      position,
      revision: position + 2,
      updatedBy: position % 2 === 0 ? "bot" : "owner",
      createdAt: CREATED,
      updatedAt: EDITED,
    });
  }
  const pages = () => repos.pages.listBySpace(teamId, SPACE);
  const spaceEvents = async () =>
    (await repos.events.listSince(bot.id, 0)).filter((event) => event.type === "space.changed");
  return { repos, teamId, clock, keys, deps, bot, pages, spaceEvents };
}

const byId = (pages: readonly Page[], id: string) => pages.find((page) => page.id === id);

describe("ensureCmoStructure", () => {
  it("upgrades a flat Space under the spaces lock, keeping every page's revision and text", async () => {
    const t = await setup();
    const before = await t.pages();
    expect(await ensureCmoStructure(t.deps, t.bot)).toBe(true);
    expect(t.keys).toEqual([`spaces:${t.teamId}`]);
    const after = await t.pages();
    expect(after).toHaveLength(18);
    for (const page of before) {
      const moved = byId(after, page.id)!;
      expect(moved).toMatchObject({
        revision: page.revision,
        body: page.body,
        updatedBy: page.updatedBy,
        updatedAt: page.updatedAt,
      });
    }
    const voice = byId(after, cmoPageId(SPACE, "voice"))!;
    expect(voice).toMatchObject({ title: "Voice", parentId: cmoSectionId(SPACE, "strategy") });
    expect(byId(after, cmoPageId(SPACE, "experiments"))?.parentId).toBe(
      cmoSectionId(SPACE, "measure"),
    );
    expect(
      planCmoStructure({
        teamId: t.teamId,
        spaceId: SPACE,
        spaceCreatedAt: CREATED,
        pages: after,
        boundPageIds: new Set(),
      }),
    ).toEqual({ create: [], move: [], retitle: [] });
    // Announced once, with the Space's id alone.
    expect(await t.spaceEvents()).toEqual([
      expect.objectContaining({ type: "space.changed", spaceId: SPACE }),
    ]);
    expect(JSON.stringify(await t.spaceEvents())).not.toContain("Product brief");
  });

  it("gives a first-kit Space its missing pages, and a later check plans nothing", async () => {
    const t = await setup("first-kit");
    expect(await ensureCmoStructure(t.deps, t.bot)).toBe(true);
    const after = await t.pages();
    expect(after).toHaveLength(18);
    expect(byId(after, cmoPageId(SPACE, "media"))).toMatchObject({
      body: kit[CMO_ROLES.indexOf("media")]!.body,
      revision: 1,
      createdAt: CREATED,
    });
    t.clock.now = new Date(START.getTime() + CMO_STRUCTURE_RECHECK_MS);
    expect(await ensureCmoStructure(t.deps, t.bot)).toBe(true);
    expect(await t.spaceEvents()).toHaveLength(1);
  });

  it("returns false on a lost write, records nothing, and succeeds when tried again", async () => {
    const t = await setup();
    vi.spyOn(t.repos.pages, "update").mockResolvedValueOnce(false);
    expect(await ensureCmoStructure(t.deps, t.bot)).toBe(false);
    expect(await t.spaceEvents()).toEqual([]);
    expect(await ensureCmoStructure(t.deps, t.bot)).toBe(true);
    expect(byId(await t.pages(), cmoPageId(SPACE, "fixes"))?.parentId).toBe(
      cmoSectionId(SPACE, "content"),
    );
  });

  it("checks a Space at most once per window", async () => {
    const t = await setup();
    expect(await ensureCmoStructure(t.deps, t.bot)).toBe(true);
    const list = vi.spyOn(t.repos.pages, "listBySpace");
    t.clock.now = new Date(START.getTime() + CMO_STRUCTURE_RECHECK_MS - 1);
    expect(await ensureCmoStructure(t.deps, t.bot)).toBe(true);
    expect(list).not.toHaveBeenCalled();
    t.clock.now = new Date(START.getTime() + CMO_STRUCTURE_RECHECK_MS);
    expect(await ensureCmoStructure(t.deps, t.bot)).toBe(true);
    expect(list).toHaveBeenCalledTimes(1);
    // Nothing to change: no second announcement.
    expect(await t.spaceEvents()).toHaveLength(1);
  });

  it("resolves a task session to its CMO, and leaves other bots alone", async () => {
    const t = await setup();
    const session: Bot = { ...t.bot, id: "cmo-task", parentBotId: t.bot.id, task: "Example task" };
    await t.repos.bots.create(session);
    expect(await ensureCmoStructure(t.deps, session)).toBe(true);
    expect(await t.pages()).toHaveLength(18);
    const plain: Bot = {
      id: "plain",
      userId: "owner",
      name: "Plain",
      description: "",
      character: "hush",
      createdAt: CREATED,
    };
    const list = vi.spyOn(t.repos.pages, "listBySpace");
    expect(await ensureCmoStructure(t.deps, plain)).toBe(false);
    expect(await ensureCmoStructure(t.deps, { ...t.bot, templateSetup: "pending" })).toBe(false);
    expect(await ensureCmoStructure(t.deps, { ...session, userId: "someone-else" })).toBe(false);
    expect(list).not.toHaveBeenCalled();
    await t.repos.spaces.delete(t.teamId, SPACE);
    t.clock.now = new Date(START.getTime() + CMO_STRUCTURE_RECHECK_MS);
    expect(await ensureCmoStructure(t.deps, t.bot)).toBe(false);
  });

  it("reads the ledger only for root pages that could be articles, filing the bound ones", async () => {
    const t = await setup();
    const listByBot = vi.spyOn(t.repos.marketingItems, "listByBot");
    const root = (id: string, title: string, position: number) =>
      t.repos.pages.create({
        id,
        teamId: t.teamId,
        spaceId: SPACE,
        parentId: null,
        title,
        body: "Example body.\n",
        position,
        revision: 1,
        updatedBy: "bot",
        createdAt: EDITED,
        updatedAt: EDITED,
      });
    await root("launch", "Example launch", 13);
    await root("notes", "Owner notes", 14);
    await t.repos.marketingItems.create({
      id: "item-a",
      botId: t.bot.id,
      kind: "article",
      channel: "cms",
      status: "proposed",
      path: "handoff",
      title: "Example launch",
      body: "Example body.",
      bodyHash: marketingBodyHash("Example body."),
      pageId: "launch",
      revision: 1,
      checks: [],
      metrics: [],
      version: 1,
      createdAt: EDITED,
      updatedAt: EDITED,
    });
    expect(await ensureCmoStructures(t.deps, "owner")).toBeUndefined();
    expect(listByBot).toHaveBeenCalledTimes(1);
    const after = await t.pages();
    expect(byId(after, "launch")?.parentId).toBe(cmoPageId(SPACE, "media"));
    expect(byId(after, "notes")?.parentId).toBeNull();
    // Structured now: the next check never reads the ledger, owner pages or not.
    t.clock.now = new Date(START.getTime() + CMO_STRUCTURE_RECHECK_MS);
    expect(await ensureCmoStructure(t.deps, t.bot)).toBe(true);
    expect(listByBot).toHaveBeenCalledTimes(1);
  });
});

describe("role lookups after the upgrade", () => {
  it("find Voice, the brief and the Site snapshot by role, Voice renamed and all nested", async () => {
    const t = await setup();
    await ensureCmoStructure(t.deps, t.bot);
    const voiceId = cmoPageId(SPACE, "voice");
    // The owner names Voice their own way again; lookups follow the id, not the title.
    const voice = byId(await t.pages(), voiceId)!;
    await t.repos.pages.update(
      {
        ...voice,
        title: "Tone",
        body: "Voice.\n\n## Learned from your edits\n\n- keep it short\n\n## Never say\n\n- example-hype\n",
        revision: voice.revision + 1,
      },
      voice.revision,
    );
    expect(await voiceLearnedLines(t.deps, t.bot)).toEqual(["keep it short"]);
    // Only the repositories, clock and events of the chat deps take part.
    await appendVoiceEdit(t.deps as unknown as ChatDeps, t.bot, [
      { channel: "x", title: "Example post", before: "Very long example.", after: "Example." },
    ]);
    expect(byId(await t.pages(), voiceId)?.body).toContain("x/Example post");
    expect((await botTemplateContext(t.deps, t.bot))?.neverSay).toEqual(["example-hype"]);
    expect(findRolePage(await t.pages(), SPACE, "media")?.title).toBe("Media");
    expect((await findCmoPage(t.deps, t.bot.id, "results"))?.parentId).toBe(
      cmoSectionId(SPACE, "measure"),
    );

    // The snapshot job writes the nested Site snapshot page, and the digest reads its changes.
    const fetch = createFakeSafeFetch({
      "https://example.com/": "<title>Example Co</title><h1>Example Co</h1>",
      "https://example.com/sitemap.xml": { status: 404, text: "" },
    });
    await siteSnapshotJob(
      { repos: t.repos, now: () => t.clock.now, fetch },
      { botId: t.bot.id, url: "https://example.com/" },
    );
    const site = byId(await t.pages(), cmoPageId(SPACE, "site"))!;
    expect(site.parentId).toBe(cmoSectionId(SPACE, "measure"));
    expect(site.body).toContain(`${CMO_CHANGED_HEADING}\n\n${snapshotCheckedLine(t.clock.now)}`);
    const digest = await slotDigest(t.deps, {
      bot: t.bot,
      slot: findCmoSlot("measure")!,
      enabledSkills: ["seo"],
      since: new Date(START.getTime() - 60_000),
      now: t.clock.now,
      timeZone: "UTC",
    });
    expect(digest).toContain("First snapshot: 1 pages");
  });

  it("keep a first-kit Space fresh after the upgrade: its three pages are an earlier kit's", async () => {
    const t = await setup("first-kit");
    await ensureCmoStructure(t.deps, t.bot);
    const context = await botTemplateContext(t.deps, t.bot);
    expect(context).toMatchObject({
      spaceId: SPACE,
      briefPage: { id: cmoPageId(SPACE, "brief") },
      fresh: true,
    });
  });
});
