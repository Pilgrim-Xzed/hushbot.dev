import {
  CMO_PAGE_TITLES,
  CMO_PRIOR_KIT_BODIES,
  CMO_ROLES,
  CMO_SECTIONS,
  findBotTemplate,
  SPACES_PER_WORKSPACE_MAX,
} from "@hush/contracts";
import { describe, expect, it, vi } from "vitest";
import {
  BRIEF_DIGEST_MAX_LENGTH,
  botTemplateContext,
  briefDigest,
  COMPETITORS_MAX,
  competitorNames,
  isBriefUnset,
  retryBotTemplateSetup,
} from "./bot-templates.js";
import { BotNotFoundError, wireBot } from "./chat.js";
import { cmoPageId, cmoSectionId, templatePageId } from "./cmo-structure.js";
import { createBotLocks } from "./locks.js";
import { createMemoryRepos } from "./memory.js";
import { createBot, createBotSession } from "./services.js";
import { seedEntitlement } from "./test-support.js";

async function setup() {
  const repos = createMemoryRepos();
  const { teamId } = await seedEntitlement(repos, "owner", { planId: "classified" });
  const now = () => new Date("2026-10-11T12:00:00.000Z");
  return { repos, teamId, now, locks: createBotLocks() };
}
const input = {
  userId: "owner",
  name: "CMO",
  templateId: "cmo",
  clientNonce: "fake-cmo-draft",
} as const;
const template = findBotTemplate("cmo")!;
/** The context a fresh kit yields: its brief page at revision 1, fresh, the placeholder summary along. */
async function freshContext(deps: Awaited<ReturnType<typeof setup>>, spaceId: string) {
  const pages = await deps.repos.pages.listBySpace(deps.teamId, spaceId);
  const brief = pages.find((page) => page.title === CMO_PAGE_TITLES.brief)!;
  return {
    id: "cmo",
    spaceId,
    briefPage: { id: brief.id, revision: 1 },
    fresh: true,
    brief: briefDigest(template.pages[0]!.body),
    // The kit's guidance under the claims heading is not a claim.
    facts: [],
  };
}

describe("CMO template setup", () => {
  it("creates an owned, linked kit without schedules, credentials, or a persisted nonce", async () => {
    const deps = await setup();
    const bot = await createBot(deps, input);
    expect(bot).toMatchObject({ templateId: "cmo", templateSetup: "ready" });
    expect(await deps.repos.spaces.listByTeamId(deps.teamId)).toEqual([
      expect.objectContaining({ id: bot.templateSpaceId }),
    ]);
    const spaceId = bot.templateSpaceId!;
    const pages = await deps.repos.pages.listBySpace(deps.teamId, spaceId);
    // Four sections at the top, each holding its fixed pages in table order.
    expect(pages).toHaveLength(CMO_SECTIONS.length + template.pages.length);
    expect(pages.filter((page) => page.parentId === null).map((page) => page.title)).toEqual([
      "Strategy",
      "Channels",
      "Content",
      "Measure",
    ]);
    for (const section of CMO_SECTIONS) {
      const sectionId = cmoSectionId(spaceId, section.key);
      expect(pages.find((page) => page.id === sectionId)).toMatchObject({
        parentId: null,
        body: `${section.purpose}\n`,
      });
      expect(
        pages.filter((page) => page.parentId === sectionId).map((page) => [page.id, page.title]),
      ).toEqual(section.roles.map((role) => [cmoPageId(spaceId, role), CMO_PAGE_TITLES[role]]));
    }
    // Each fixed page keeps its kit body and the id of its slot.
    for (const [slot, role] of CMO_ROLES.entries()) {
      expect(pages.find((page) => page.id === templatePageId(spaceId, slot))).toMatchObject({
        title: CMO_PAGE_TITLES[role],
        body: template.pages[slot]?.body,
      });
    }
    expect(pages.every((page) => page.revision === 1 && page.updatedBy === "owner")).toBe(true);
    // Every template skill, on, in catalog order; no starter kit came with any.
    const skills = await deps.repos.skills.listByBot(bot.id);
    expect(skills.map((skill) => skill.skillId).sort()).toEqual([...template.skillIds].sort());
    expect(skills.every((skill) => skill.enabled)).toBe(true);
    expect(await deps.repos.schedules.listByBot(bot.id)).toEqual([]);
    expect(await deps.repos.spaces.listByTeamId(deps.teamId)).toHaveLength(1);
    expect(JSON.stringify(bot)).not.toContain(input.clientNonce);
    expect(wireBot(bot)).not.toHaveProperty("userId");
    expect(await botTemplateContext(deps, bot)).toEqual(
      await freshContext(deps, bot.templateSpaceId!),
    );
  });

  it("reuses the same bot at its plan limit after a response loss, restart, and concurrent retries", async () => {
    const deps = await setup();
    const first = await createBot(deps, input);
    await deps.repos.bots.rename(first.id, "Renamed marketer");
    const restarted = { ...deps, locks: createBotLocks() };
    const results = await Promise.all(Array.from({ length: 5 }, () => createBot(restarted, input)));
    expect(new Set(results.map((bot) => bot.id))).toEqual(new Set([first.id]));
    expect(results.every((bot) => bot.name === "Renamed marketer")).toBe(true);
    expect(await deps.repos.bots.listByUserId("owner")).toHaveLength(1);
    expect(await deps.repos.spaces.listByTeamId(deps.teamId)).toHaveLength(1);
    expect(await deps.repos.pages.listBySpace(deps.teamId, first.templateSpaceId!)).toHaveLength(
      CMO_SECTIONS.length + template.pages.length,
    );
  });

  it("keeps a failed kit's bot and resumes once without changing edited content or removed skills", async () => {
    const deps = await setup();
    const complete = vi
      .spyOn(deps.repos.bots, "completeTemplateSetup")
      .mockRejectedValueOnce(new Error("simulated storage failure"));
    const pending = await createBot(deps, input);
    expect(pending.templateSetup).toBe("pending");
    expect(await deps.repos.spaces.listByTeamId(deps.teamId)).toEqual([]);
    expect(await deps.repos.bots.findById(pending.id)).toEqual(pending);
    const ready = await retryBotTemplateSetup(
      { ...deps, locks: createBotLocks() },
      { userId: "owner", botId: pending.id },
    );
    expect(ready.templateSetup).toBe("ready");
    const [brief] = await deps.repos.pages.listBySpace(deps.teamId, ready.templateSpaceId!);
    const edited = { ...brief!, body: "Owner's fictional positioning", revision: 2 };
    await deps.repos.pages.update(edited, 1);
    await deps.repos.skills.delete(ready.id, "product_marketing");
    expect(await createBot(deps, input)).toEqual(ready);
    expect(await deps.repos.pages.findById(deps.teamId, brief!.id)).toEqual(edited);
    expect(
      (await deps.repos.skills.listByBot(ready.id)).map((skill) => skill.skillId).sort(),
    ).toEqual(template.skillIds.filter((skillId) => skillId !== "product_marketing").sort());
    expect(complete).toHaveBeenCalledTimes(2);
  });

  it("recovers an uncertain successful commit and never creates a second kit", async () => {
    const deps = await setup();
    const original = deps.repos.bots.completeTemplateSetup;
    vi.spyOn(deps.repos.bots, "completeTemplateSetup").mockImplementationOnce(async (kit) => {
      await original(kit);
      throw new Error("response lost");
    });
    const bot = await createBot(deps, input);
    expect(bot.templateSetup).toBe("ready");
    expect(await createBot(deps, input)).toEqual(bot);
    expect(await deps.repos.spaces.listByTeamId(deps.teamId)).toHaveLength(1);
  });

  it("leaves setup pending at the space limit and permits retry when there is room", async () => {
    const deps = await setup();
    for (let i = 0; i < SPACES_PER_WORKSPACE_MAX; i++)
      await deps.repos.spaces.create({
        id: `space-${i}`,
        teamId: deps.teamId,
        name: "Fictional space",
        createdAt: deps.now(),
        updatedAt: deps.now(),
      });
    const pending = await createBot(deps, input);
    expect(pending.templateSetup).toBe("pending");
    await deps.repos.spaces.delete(deps.teamId, "space-0");
    expect(
      (await retryBotTemplateSetup(deps, { userId: "owner", botId: pending.id })).templateSetup,
    ).toBe("ready");
    expect(await deps.repos.spaces.listByTeamId(deps.teamId)).toHaveLength(
      SPACES_PER_WORKSPACE_MAX,
    );
  });

  it("isolates same-nonce creations across owners and same-name products within an owner", async () => {
    const deps = await setup();
    const sub = (await deps.repos.subscriptions.findByTeamId(deps.teamId))!;
    await deps.repos.subscriptions.save({ ...sub, planId: "top_secret" });
    await seedEntitlement(deps.repos, "other");
    const first = await createBot(deps, input);
    const second = await createBot(deps, { ...input, clientNonce: "another-product" });
    const other = await createBot(deps, { ...input, userId: "other" });
    expect(new Set([first.id, second.id, other.id]).size).toBe(3);
    expect(
      new Set([first.templateSpaceId, second.templateSpaceId, other.templateSpaceId]).size,
    ).toBe(3);
    await expect(
      retryBotTemplateSetup(deps, { userId: "other", botId: first.id }),
    ).rejects.toBeInstanceOf(BotNotFoundError);
    expect(await deps.repos.spaces.findById("team-other", first.templateSpaceId!)).toBeNull();
  });

  it("inherits the parent's live binding and respects renamed or deleted spaces", async () => {
    const deps = await setup();
    const pendingWrite = vi
      .spyOn(deps.repos.bots, "completeTemplateSetup")
      .mockRejectedValueOnce(new Error("offline"));
    const parent = await createBot(deps, input);
    const child = await createBotSession(deps, { userId: "owner", botId: parent.id });
    expect(await botTemplateContext(deps, child)).toEqual({ id: "cmo", spaceId: null });
    pendingWrite.mockRestore();
    await retryBotTemplateSetup(deps, { userId: "owner", botId: parent.id });
    const space = (await deps.repos.spaces.findById(deps.teamId, parent.templateSpaceId!))!;
    await deps.repos.spaces.update({ ...space, name: "Renamed product" });
    expect(await botTemplateContext(deps, child)).toEqual(await freshContext(deps, space.id));
    await deps.repos.spaces.delete(deps.teamId, space.id);
    expect(await botTemplateContext(deps, child)).toEqual({ id: "cmo", spaceId: null });
    await retryBotTemplateSetup(deps, { userId: "owner", botId: parent.id });
    expect(await deps.repos.spaces.listByTeamId(deps.teamId)).toEqual([]);
  });

  it("refuses reusing a nonce for another template kind, including a cross-process insert race", async () => {
    const deps = await setup();
    const first = await createBot(deps, input);
    await expect(
      createBot(deps, { userId: "owner", name: "Ordinary", clientNonce: input.clientNonce }),
    ).rejects.toBeInstanceOf(BotNotFoundError);
    const prior = await deps.repos.subscriptions.findByTeamId(deps.teamId);
    await deps.repos.subscriptions.save({ ...prior!, planId: "top_secret" });
    // Simulate another process winning the insert between read and createOnce.
    vi.spyOn(deps.repos.bots, "createOnce").mockResolvedValueOnce(first);
    await expect(
      createBot(deps, { userId: "owner", name: "Ordinary", clientNonce: "race" }),
    ).rejects.toBeInstanceOf(BotNotFoundError);
    expect(await deps.repos.bots.listByUserId("owner")).toHaveLength(1);
  });

  it("leaves ordinary bot creation unchanged", async () => {
    const deps = await setup();
    const bot = await createBot(deps, { userId: "owner", name: "Plain" });
    expect(bot).not.toHaveProperty("templateId");
    expect(await botTemplateContext(deps, bot)).toBeUndefined();
    expect(await deps.repos.spaces.listByTeamId(deps.teamId)).toEqual([]);
    expect(await deps.repos.skills.listByBot(bot.id)).toEqual([]);
    await expect(
      retryBotTemplateSetup(deps, { userId: "owner", botId: bot.id }),
    ).rejects.toBeInstanceOf(BotNotFoundError);
  });
});

describe("briefDigest", () => {
  it("takes the text under ## Summary up to the next heading, blank runs collapsed", () => {
    const body = [
      "Purpose line.",
      "",
      "## Summary",
      "",
      "Fictional tide tables for small harbours.   ",
      "",
      "",
      "",
      "Sold to harbour masters.",
      "",
      "## Product and audience",
      "",
      "Not this.",
    ].join("\n");
    expect(briefDigest(body)).toBe(
      "Fictional tide tables for small harbours.\n\nSold to harbour masters.",
    );
    expect(briefDigest("## summary\r\nLower case heading.\r\n")).toBe("Lower case heading.");
    expect(briefDigest("# Summary\n\nAn H1 is not the section.")).toBe("");
    expect(briefDigest("## Summary\n\n\n")).toBe("");
    expect(briefDigest("")).toBe("");
  });

  it("cuts a long summary at the cap with an ellipsis", () => {
    const digest = briefDigest(`## Summary\n\n${"word ".repeat(1000)}`);
    expect(digest).toHaveLength(BRIEF_DIGEST_MAX_LENGTH);
    expect(digest.endsWith("…")).toBe(true);
    expect(digest).not.toMatch(/\s…$/);
  });
});

describe("botTemplateContext brief", () => {
  it("carries the brief page and the owner's current summary, and nothing when missing, empty or unreadable", async () => {
    const deps = await setup();
    const bot = await createBot(deps, input);
    const pages = await deps.repos.pages.listBySpace(deps.teamId, bot.templateSpaceId!);
    const brief = pages.find((page) => page.title === CMO_PAGE_TITLES.brief)!;
    const write = (body: string, revision: number) =>
      deps.repos.pages.update({ ...brief, body, revision: revision + 1 }, revision);
    await write(
      "Purpose.\n\n## Summary\n\nFictional harbour tide tables.\n\n## Supported claims and sources\n\n- 40 harbours covered (owner, 2026-10)\n\n## Other\n\nx",
      1,
    );
    // The page rides along at the revision just written, for a write that needs it, with its claims.
    expect(await botTemplateContext(deps, bot)).toEqual({
      id: "cmo",
      spaceId: bot.templateSpaceId,
      briefPage: { id: brief.id, revision: 2 },
      brief: "Fictional harbour tide tables.",
      facts: ["40 harbours covered (owner, 2026-10)"],
    });
    // Only the root brief page counts: a same-titled child page is not it.
    await write("Purpose.\n\n## Summary\n\n## Other", 2);
    await deps.repos.pages.create({
      ...brief,
      id: "child-brief",
      parentId: brief.id,
      body: "## Summary\n\nNot the brief.",
    });
    expect(await botTemplateContext(deps, bot)).toEqual({
      id: "cmo",
      spaceId: bot.templateSpaceId,
      briefPage: { id: brief.id, revision: 3 },
      facts: [],
    });
    // Renamed, it is the brief all the same: found by its role.
    await deps.repos.pages.update(
      { ...brief, title: "Renamed", body: "## Summary\n\nStill the brief.", revision: 4 },
      3,
    );
    expect(await botTemplateContext(deps, bot)).toMatchObject({
      briefPage: { id: brief.id, revision: 4 },
      brief: "Still the brief.",
    });
    // No brief page at all: neither the page nor a summary.
    await deps.repos.pages.deleteMany(deps.teamId, [brief.id]);
    expect(await botTemplateContext(deps, bot)).toEqual({
      id: "cmo",
      spaceId: bot.templateSpaceId,
    });
    vi.spyOn(deps.repos.pages, "listBySpace").mockRejectedValueOnce(new Error("offline"));
    expect(await botTemplateContext(deps, bot)).toEqual({
      id: "cmo",
      spaceId: bot.templateSpaceId,
    });
  });

  it("is fresh only while the brief, Campaign and Results read exactly as the template wrote them", async () => {
    const deps = await setup();
    const bot = await createBot(deps, input);
    const pages = await deps.repos.pages.listBySpace(deps.teamId, bot.templateSpaceId!);
    const page = (title: string) => pages.find((candidate) => candidate.title === title)!;
    const fresh = async () => (await botTemplateContext(deps, bot))?.fresh;
    expect(await fresh()).toBe(true);
    // A fresh brief is an unset one: the swap and the write-at-once never meet a set brief.
    expect(isBriefUnset((await botTemplateContext(deps, bot))?.brief)).toBe(true);
    // Saved again unchanged, or with other line endings: still the template's text.
    const brief = page(CMO_PAGE_TITLES.brief);
    await deps.repos.pages.update(
      { ...brief, body: `${brief.body.replaceAll("\n", "\r\n")}\r\n`, revision: 2 },
      1,
    );
    expect(await fresh()).toBe(true);
    // The owner's words under another heading, the summary still the placeholder.
    await deps.repos.pages.update(
      {
        ...brief,
        body: brief.body.replace(
          "## Voice and constraints\n\nNot set.",
          "## Voice and constraints\n\nNever mention fictional rivals.",
        ),
        revision: 3,
      },
      2,
    );
    expect((await botTemplateContext(deps, bot))?.brief).toMatch(/^Not set\./);
    expect(await fresh()).toBeUndefined();
    await deps.repos.pages.update({ ...brief, revision: 4 }, 3);
    expect(await fresh()).toBe(true);
    // Campaign or Results changed, or gone: the Space is no longer new.
    for (const title of [CMO_PAGE_TITLES.campaign, CMO_PAGE_TITLES.results]) {
      const other = page(title);
      await deps.repos.pages.update(
        { ...other, body: `${other.body}\nA fictional plan.`, revision: 2 },
        1,
      );
      expect(await fresh()).toBeUndefined();
      await deps.repos.pages.update({ ...other, revision: 3 }, 2);
      expect(await fresh()).toBe(true);
    }
    // Renamed or moved, Results is still Results; gone, the Space is not new.
    const results = page(CMO_PAGE_TITLES.results);
    await deps.repos.pages.update({ ...results, title: "Renamed", parentId: null, revision: 4 }, 3);
    expect(await fresh()).toBe(true);
    // A body an earlier kit wrote counts as written by the template too.
    const campaign = page(CMO_PAGE_TITLES.campaign);
    await deps.repos.pages.update({ ...campaign, body: CMO_PRIOR_KIT_BODIES[1]!, revision: 4 }, 3);
    expect(await fresh()).toBe(true);
    await deps.repos.pages.deleteMany(deps.teamId, [results.id]);
    expect(await fresh()).toBeUndefined();
    vi.spyOn(deps.repos.pages, "listBySpace").mockRejectedValueOnce(new Error("offline"));
    expect(await fresh()).toBeUndefined();
  });

  it("is fresh for a first-kit Space whose three pages nobody touched", async () => {
    const deps = await setup();
    const bot = await createBot(deps, input);
    const pages = await deps.repos.pages.listBySpace(deps.teamId, bot.templateSpaceId!);
    // The 330d55f kit's Product brief, Campaign and Results, as that kit wrote them.
    for (const [index, role] of (["brief", "campaign", "results"] as const).entries()) {
      const target = pages.find((page) => page.id === cmoPageId(bot.templateSpaceId!, role))!;
      await deps.repos.pages.update(
        { ...target, body: CMO_PRIOR_KIT_BODIES[index]!, revision: 2 },
        1,
      );
    }
    const context = await botTemplateContext(deps, bot);
    expect(context?.fresh).toBe(true);
    expect(isBriefUnset(context?.brief)).toBe(true);
  });

  it("is fresh for a Space whose Campaign and Results the kit before the weekly review wrote", async () => {
    const deps = await setup();
    const bot = await createBot(deps, input);
    const pages = await deps.repos.pages.listBySpace(deps.teamId, bot.templateSpaceId!);
    for (const [index, role] of [
      [3, "campaign"],
      [4, "results"],
    ] as const) {
      const target = pages.find((page) => page.id === cmoPageId(bot.templateSpaceId!, role))!;
      await deps.repos.pages.update(
        { ...target, body: CMO_PRIOR_KIT_BODIES[index]!, revision: 2 },
        1,
      );
    }
    expect((await botTemplateContext(deps, bot))?.fresh).toBe(true);
  });
});

describe("competitorNames", () => {
  it("takes each top-level bullet's name under ## Competitors, up to its first separator", () => {
    const body = [
      "Who else solves this problem.",
      "",
      "## Changed since last run",
      "",
      "- Not a competitor — a change line",
      "",
      "## Competitors",
      "",
      "- Example Rival — tide tables for harbours",
      "* **Harbour.example**: charts",
      "1. [Tide Co](https://example.com/tide) (beta)",
      "- Chart-Maker - an app",
      "- Example Rival, again",
      "  - Pricing: a note under a bullet, not a name",
      "Prose between bullets.",
      "- X",
      `- ${"Long".repeat(11)}`,
      "",
      "## Notes",
      "",
      "- Not this either",
    ].join("\n");
    expect(competitorNames(body)).toEqual([
      "Example Rival",
      "Harbour.example",
      "Tide Co",
      "Chart-Maker",
    ]);
    expect(competitorNames("## Notes\n\n- Example Rival")).toEqual([]);
    const many = `## Competitors\n\n${Array.from({ length: 30 }, (_, i) => `- Rival ${i}`).join("\n")}`;
    expect(competitorNames(many)).toHaveLength(COMPETITORS_MAX);
  });

  it("rides along in the template context only when the page names some", async () => {
    const deps = await setup();
    const bot = await createBot(deps, input);
    // The kit's Competitors page names none.
    expect(await botTemplateContext(deps, bot)).not.toHaveProperty("competitors");
    const page = (await deps.repos.pages.findById(
      deps.teamId,
      cmoPageId(bot.templateSpaceId!, "competitors"),
    ))!;
    await deps.repos.pages.update(
      {
        ...page,
        body: `${page.body.replace("## Competitors\n", "## Competitors\n\n- Example Rival — charts\n")}`,
        revision: 2,
      },
      1,
    );
    expect((await botTemplateContext(deps, bot))?.competitors).toEqual(["Example Rival"]);
  });
});
