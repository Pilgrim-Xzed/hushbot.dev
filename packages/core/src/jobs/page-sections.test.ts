import { describe, expect, it } from "vitest";
import { cmoPageId, cmoSectionId } from "../cmo-structure.js";
import type { Page } from "../domain.js";
import { createMemoryRepos } from "../memory.js";
import { seedEntitlement } from "../test-support.js";
import { findTemplatePage, replaceSection, rewritePage } from "./page-sections.js";

const NOW = new Date("2026-10-11T12:00:00.000Z");

describe("replaceSection", () => {
  const body = "Purpose line.\n\n## Search\n\n- old line\n\n## Traffic\n\n- traffic line\n";

  it("replaces one section's lines and leaves the others as they are", () => {
    expect(replaceSection(body, "## Search", ["- new one", "- new two"])).toBe(
      "Purpose line.\n\n## Search\n\n- new one\n- new two\n\n## Traffic\n\n- traffic line\n",
    );
    expect(replaceSection(body, "## Traffic", ["- t2"])).toBe(
      "Purpose line.\n\n## Search\n\n- old line\n\n## Traffic\n\n- t2\n",
    );
  });

  it("adds a missing section at the end, and empties one with no lines", () => {
    expect(replaceSection(body, "## Web vitals", ["- v"])).toBe(`${body}\n## Web vitals\n\n- v\n`);
    expect(replaceSection("", "## Search", ["- a"])).toBe("## Search\n\n- a\n");
    expect(replaceSection(body, "## Search", [])).toBe(
      "Purpose line.\n\n## Search\n\n## Traffic\n\n- traffic line\n",
    );
  });
});

describe("findTemplatePage and rewritePage", () => {
  const RESULTS = cmoPageId("space", "results");

  async function setup(ready = true) {
    const repos = createMemoryRepos();
    const { teamId } = await seedEntitlement(repos, "user-1");
    await repos.bots.create({
      id: "bot-1",
      userId: "user-1",
      name: "CMO",
      description: "",
      character: "hush",
      templateId: "cmo",
      templateSpaceId: "space",
      templateSetup: ready ? "ready" : "pending",
      createdAt: NOW,
    });
    // Nested and renamed: found by its role's id all the same.
    const page: Page = {
      id: RESULTS,
      teamId,
      spaceId: "space",
      parentId: cmoSectionId("space", "measure"),
      title: "Numbers",
      body: "Results.\n",
      position: 0,
      revision: 1,
      updatedBy: "owner",
      createdAt: NOW,
      updatedAt: NOW,
    };
    await repos.pages.create(page);
    return { repos, page, teamId, deps: { repos, now: () => NOW } };
  }

  it("finds the fixed page by role only on a ready template", async () => {
    const t = await setup();
    expect((await findTemplatePage(t.deps, "bot-1", "results"))?.id).toBe(RESULTS);
    expect(await findTemplatePage(t.deps, "bot-1", "site")).toBeNull();
    expect(await findTemplatePage(t.deps, "bot-9", "results")).toBeNull();
    const pending = await setup(false);
    expect(await findTemplatePage(pending.deps, "bot-1", "results")).toBeNull();
  });

  it("writes as the bot with a bumped revision, retries once from a concurrent edit, and skips a no-op", async () => {
    const t = await setup();
    expect(await rewritePage(t.deps, t.page, (body) => `${body}more\n`)).toBe(true);
    expect(await t.repos.pages.findById(t.teamId, RESULTS)).toMatchObject({
      body: "Results.\nmore\n",
      revision: 2,
      updatedBy: "bot",
    });
    // Stale page in hand: the page is read afresh, so the write builds on the current text.
    expect(await rewritePage(t.deps, t.page, (body) => `${body}again\n`)).toBe(true);
    expect((await t.repos.pages.findById(t.teamId, RESULTS))?.body).toBe("Results.\nmore\nagain\n");
    expect(await rewritePage(t.deps, t.page, (body) => body)).toBe(true);
    expect((await t.repos.pages.findById(t.teamId, RESULTS))?.revision).toBe(3);
    // Someone wins the race between the read and the write: one retry from theirs.
    const update = t.repos.pages.update.bind(t.repos.pages);
    let raced = false;
    t.repos.pages.update = async (page, expected) => {
      if (!raced) {
        raced = true;
        const current = (await t.repos.pages.findById(t.teamId, RESULTS))!;
        await update({ ...current, body: "Theirs.\n", revision: current.revision + 1 }, expected);
      }
      return update(page, expected);
    };
    expect(await rewritePage(t.deps, t.page, (body) => `${body}mine\n`)).toBe(true);
    expect((await t.repos.pages.findById(t.teamId, RESULTS))?.body).toBe("Theirs.\nmine\n");
  });

  it("keeps a move made after the job read the page: it writes over a fresh copy", async () => {
    const t = await setup();
    // The job holds its copy; the structure then files the page elsewhere (a move keeps the revision).
    const held = (await findTemplatePage(t.deps, "bot-1", "results"))!;
    const moved = { ...held, parentId: "elsewhere", position: 4 };
    expect(await t.repos.pages.update(moved, held.revision)).toBe(true);
    expect(await rewritePage(t.deps, held, (body) => `${body}more\n`)).toBe(true);
    expect(await t.repos.pages.findById(t.teamId, RESULTS)).toMatchObject({
      parentId: "elsewhere",
      position: 4,
      body: "Results.\nmore\n",
      revision: 2,
    });
  });
});
