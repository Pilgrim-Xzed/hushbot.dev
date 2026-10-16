import { PAGE_DEPTH_MAX, SPACES_PER_WORKSPACE_MAX } from "@hush/contracts";
import { describe, expect, it, vi } from "vitest";
import type { AgentToolResult } from "./agent.js";
import { browserActivityPageId } from "./browser-activity.js";
import { cmoPageId, cmoSectionId } from "./cmo-structure.js";
import { createBotEvents } from "./events.js";
import { createBotLocks } from "./locks.js";
import { createMemoryRepos } from "./memory.js";
import { createBot } from "./services.js";
import type { SpaceToolRun } from "./space-tools.js";
import {
  executeSpaceTool,
  isSpaceToolName,
  SECTION_HEADING_MAX_LENGTH,
  SECTION_LINE_MAX_LENGTH,
  SECTION_LINES_MAX,
  SPACE_WRITES_PER_RUN_MAX,
  spaceToolDefs,
} from "./space-tools.js";
import { addPage, addSpace } from "./spaces.js";
import { seedEntitlement } from "./test-support.js";

async function setup() {
  // A millisecond per reading, so spaces list in the order they were made.
  let ticks = 0;
  const now = () => new Date(Date.parse("2026-01-02T03:04:05.000Z") + ticks++);
  const repos = createMemoryRepos();
  for (const index of [1, 2]) {
    await repos.teams.create({
      id: `team-${index}`,
      ownerId: `user-${index}`,
      name: "Example workspace",
      createdAt: now(),
    });
    await repos.bots.create({
      id: `bot-${index}`,
      userId: `user-${index}`,
      name: "Example bot",
      description: "",
      character: "hush",
      createdAt: now(),
    });
  }
  await repos.bots.create({
    id: "bot-sibling",
    userId: "user-1",
    name: "Sibling bot",
    description: "",
    character: "hush",
    createdAt: now(),
  });
  const events = createBotEvents(repos.events);
  const deps = { repos, events, now, locks: createBotLocks() };
  const run: SpaceToolRun = { botId: "bot-1", runId: "run-1", writes: 0 };
  const call = (name: string, input: unknown, as: SpaceToolRun = run) => {
    if (!isSpaceToolName(name)) throw new Error(`not a space tool: ${name}`);
    return executeSpaceTool(deps, as, name, input);
  };
  return { repos, events, deps, run, call };
}

function textOf(result: AgentToolResult): string {
  return result.parts.map((part) => (part.type === "text" ? part.text : "")).join("\n");
}

/** The id a write reported, e.g. "Created page <id> in space …". */
function createdId(result: AgentToolResult): string {
  const id = /Created (?:page|space) (\S+?)\.?(?:\s|$)/.exec(textOf(result))?.[1];
  if (!id) throw new Error(`no id in: ${textOf(result)}`);
  return id;
}

describe("space tools", () => {
  it("keeps browser action history out of generic page writes, including other workspace bots", async () => {
    const { deps, repos, call } = await setup();
    const space = await addSpace(deps, "team-1", "Product");
    const page = {
      id: browserActivityPageId(space.id),
      teamId: "team-1",
      spaceId: space.id,
      parentId: null,
      title: "Browser activity",
      body: "Existing journal history.",
      position: 0,
      revision: 1,
      updatedBy: "bot" as const,
      createdAt: deps.now(),
      updatedAt: deps.now(),
    };
    await repos.pages.create(page);
    for (const botId of ["bot-1", "bot-sibling"]) {
      const as: SpaceToolRun = { botId, runId: "run-edit", writes: 0 };
      const results = [
        await call("page_write", { pageId: page.id, title: "Reset", body: "", revision: 1 }, as),
        await call(
          "page_section_write",
          { pageId: page.id, heading: "## Visits", lines: ["- none"], revision: 1 },
          as,
        ),
      ];
      for (const [index, result] of results.entries()) {
        expect(result.isError).toBe(true);
        expect(textOf(result)).toContain("browser_activity_record");
        expect(textOf(result)).toContain(
          `${index === 0 ? "page_write" : "page_section_write"} cannot rewrite action history`,
        );
      }
    }
    expect(await repos.pages.findById("team-1", page.id)).toEqual(page);
    expect((await call("page_read", { pageId: page.id })).isError).not.toBe(true);
  });

  it("are offered by name, apart from the computer tools", () => {
    expect(spaceToolDefs().map((def) => def.name)).toEqual([
      "spaces_list",
      "pages_search",
      "page_read",
      "page_write",
      "page_section_write",
      "space_create",
    ]);
    expect(isSpaceToolName("page_write")).toBe(true);
    expect(isSpaceToolName("page_section_write")).toBe(true);
    expect(isSpaceToolName("shell")).toBe(false);
    expect(isSpaceToolName("toString")).toBe(false);
  });

  it("lists spaces as an outline of their pages, with ids", async () => {
    const { deps, call } = await setup();
    expect(textOf(await call("spaces_list", {}))).toContain("no spaces yet");
    const notes = await addSpace(deps, "team-1", "Notes");
    const empty = await addSpace(deps, "team-1", "Empty");
    const page = (title: string, parentId: string | null = null) =>
      addPage(deps, "team-1", { spaceId: notes.id, parentId, title, body: "", author: "owner" });
    const trips = await page("Trips");
    const lisbon = await page("Lisbon", trips.id);
    const recipes = await page("Recipes");
    await addSpace(deps, "team-2", "Not mine");

    expect(textOf(await call("spaces_list", {}))).toBe(
      [
        `Space "Notes" (id ${notes.id})`,
        `  - [Trips](hush-page:${trips.id}) (id ${trips.id})`,
        `    - [Lisbon](hush-page:${lisbon.id}) (id ${lisbon.id})`,
        `  - [Recipes](hush-page:${recipes.id}) (id ${recipes.id})`,
        `Space "Empty" (id ${empty.id})`,
        "  (no pages)",
      ].join("\n"),
    );
  });

  it("clips a long outline", async () => {
    const { deps, call } = await setup();
    for (let index = 0; index < SPACES_PER_WORKSPACE_MAX; index += 1) {
      const space = await addSpace(deps, "team-1", `Space ${index}`);
      for (let page = 0; page < 10; page += 1) {
        await addPage(deps, "team-1", {
          spaceId: space.id,
          parentId: null,
          title: "A fairly long page title to fill the outline quickly",
          body: "",
          author: "bot",
        });
      }
    }
    const listed = textOf(await call("spaces_list", {}));
    expect(listed.length).toBeLessThan(8_200);
    expect(listed).toMatch(/\(Clipped: \d+ more characters not shown\.\)$/);
  });

  it("searches the workspace's pages, ignoring case, with a snippet around the match", async () => {
    const { deps, call } = await setup();
    const space = await addSpace(deps, "team-1", "Notes");
    const filler = "Lorem ipsum dolor sit amet. ".repeat(10);
    const page = await addPage(deps, "team-1", {
      spaceId: space.id,
      parentId: null,
      title: "Harbour",
      body: `${filler}High TIDE at\n\n06:12 tomorrow. ${filler}`,
      author: "owner",
    });
    const theirs = await addSpace(deps, "team-2", "Theirs");
    await addPage(deps, "team-2", {
      spaceId: theirs.id,
      parentId: null,
      title: "Tide tables",
      body: "",
      author: "owner",
    });

    const found = textOf(await call("pages_search", { query: "tide at" }));
    const [first, second, ...rest] = found.split("\n");
    expect(first).toBe(`- [Harbour](hush-page:${page.id}) (id ${page.id}) in "Notes"`);
    expect(second).toContain("High TIDE at 06:12 tomorrow.");
    expect(second?.startsWith("  …")).toBe(true);
    expect(second?.endsWith("…")).toBe(true);
    expect(rest).toEqual([]);
    expect(found).not.toContain("Tide tables");
    expect(textOf(await call("pages_search", { query: "harbour" }))).toContain(page.id);
    expect(textOf(await call("pages_search", { query: "nowhere" }))).toBe("No pages match.");
    expect((await call("pages_search", { query: "  " })).isError).toBe(true);
  });

  it("reads a page with its revision and last editor, clipping a long body", async () => {
    const { deps, call } = await setup();
    const space = await addSpace(deps, "team-1", "Notes");
    const page = await addPage(deps, "team-1", {
      spaceId: space.id,
      parentId: null,
      title: "Plan",
      body: "Step one.",
      author: "owner",
    });
    expect(textOf(await call("page_read", { pageId: page.id }))).toBe(
      [
        `Document: [Plan](hush-page:${page.id})`,
        `Tool reference: Page ${page.id} in space ${space.id}, revision 1, last edited by your owner.`,
        "---",
        "Step one.",
      ].join("\n"),
    );
    await call("page_write", { pageId: page.id, body: "x".repeat(25_000) });
    const read = textOf(await call("page_read", { pageId: page.id }));
    expect(read).toContain("revision 2, last edited by a workspace bot.");
    expect(read).toContain("(Clipped: 5000 more characters not shown.)");
    expect(read.length).toBeLessThan(20_300);
  });

  it("creates and rewrites pages as the bot, announcing only the space id", async () => {
    const { repos, events, call } = await setup();
    const spaceId = createdId(await call("space_create", { name: "Research" }));
    const pageId = createdId(
      await call("page_write", { spaceId, title: "Sources", body: "Secret body text." }),
    );
    const childId = createdId(
      await call("page_write", { spaceId, parentId: pageId, title: "Child", body: "" }),
    );
    expect(await repos.pages.findById("team-1", pageId)).toMatchObject({
      spaceId,
      parentId: null,
      title: "Sources",
      body: "Secret body text.",
      revision: 1,
      updatedBy: "bot",
    });
    expect((await repos.pages.findById("team-1", childId))?.parentId).toBe(pageId);

    const saved = await call("page_write", { pageId, body: "Rewritten body text." });
    expect(textOf(saved)).toBe(
      `Saved [Sources](hush-page:${pageId}).\nTool reference: Saved page ${pageId} (revision 2).`,
    );
    expect(await repos.pages.findById("team-1", pageId)).toMatchObject({
      title: "Sources",
      body: "Rewritten body text.",
      revision: 2,
      updatedBy: "bot",
    });
    await call("page_write", { pageId, title: "Renamed title", body: "Third body text." });
    expect((await repos.pages.findById("team-1", pageId))?.title).toBe("Renamed title");

    const stored = await events.listSince("bot-1", 0);
    expect(stored.map(({ seq: _seq, ...event }) => event)).toEqual(
      Array.from({ length: 5 }, () => ({ type: "space.changed", spaceId })),
    );
    const serialized = JSON.stringify(stored);
    for (const content of ["Research", "Sources", "Secret body", "Rewritten", "Renamed title"]) {
      expect(serialized).not.toContain(content);
    }
  });

  it("returns escaped clickable document titles after create, rename and read", async () => {
    const { call } = await setup();
    const spaceId = createdId(await call("space_create", { name: "Plans" }));
    const created = await call("page_write", {
      spaceId,
      title: "Campaign [Q4]",
      body: "A fictional campaign.",
    });
    const pageId = createdId(created);
    expect(textOf(created).split("\n")[0]).toBe(
      `Created [Campaign \\[Q4\\]](hush-page:${pageId}).`,
    );
    expect(textOf(created)).toContain(`Tool reference: Created page ${pageId}`);
    const renamed = await call("page_write", {
      pageId,
      revision: 1,
      title: "Launch notes",
      body: "Revised draft.",
    });
    expect(textOf(renamed).split("\n")[0]).toBe(`Saved [Launch notes](hush-page:${pageId}).`);
    expect(textOf(renamed)).not.toContain("Campaign");
    expect(textOf(await call("page_read", { pageId })).split("\n")[0]).toBe(
      `Document: [Launch notes](hush-page:${pageId})`,
    );
  });

  it("asks for what a new page needs and reports the limits", async () => {
    const { deps, call } = await setup();
    const space = await addSpace(deps, "team-1", "Notes");
    expect(textOf(await call("page_write", { title: "Lost", body: "" }))).toContain("spaceId");
    expect(textOf(await call("page_write", { spaceId: space.id, body: "" }))).toContain("title");
    let parentId: string | null = null;
    for (let depth = 1; depth <= PAGE_DEPTH_MAX; depth += 1) {
      parentId = (
        await addPage(deps, "team-1", {
          spaceId: space.id,
          parentId,
          title: "L",
          body: "",
          author: "bot",
        })
      ).id;
    }
    const tooDeep = await call("page_write", { spaceId: space.id, parentId, title: "L", body: "" });
    expect(tooDeep.isError).toBe(true);
    expect(textOf(tooDeep)).toBe(`Pages nest at most ${PAGE_DEPTH_MAX} deep.`);
    const invalid = await call("page_write", { spaceId: space.id, title: "", body: "" });
    expect(invalid.isError).toBe(true);
    expect(textOf(invalid)).toContain("Invalid page_write input");
  });

  it("treats another bot's spaces and pages as not found", async () => {
    const { deps, repos, events, call } = await setup();
    const theirs = await addSpace(deps, "team-2", "Theirs");
    const page = await addPage(deps, "team-2", {
      spaceId: theirs.id,
      parentId: null,
      title: "Private",
      body: "Their body.",
      author: "owner",
    });
    const results = [
      await call("page_read", { pageId: page.id }),
      await call("page_write", { pageId: page.id, body: "Overwritten." }),
      await call("page_section_write", {
        pageId: page.id,
        heading: "## Next",
        lines: ["- overwritten"],
        revision: 1,
      }),
      await call("page_write", { spaceId: theirs.id, title: "Mine", body: "" }),
    ];
    expect(results.map((result) => [result.isError, textOf(result)])).toEqual([
      [true, "Page not found."],
      [true, "Page not found."],
      [true, "Page not found."],
      [true, "Space not found."],
    ]);
    expect(await repos.pages.findById("team-2", page.id)).toEqual(page);
    expect(await repos.pages.countBySpace("team-2", theirs.id)).toBe(1);
    expect(await events.listSince("bot-1", 0)).toEqual([]);
    expect(await events.listSince("bot-2", 0)).toEqual([]);
  });

  it(`allows ${SPACE_WRITES_PER_RUN_MAX} writes per run`, async () => {
    const { repos, call } = await setup();
    const spaceId = createdId(await call("space_create", { name: "Notes" }));
    const writes = await Promise.all(
      Array.from({ length: SPACE_WRITES_PER_RUN_MAX }, (_, index) =>
        call("page_write", { spaceId, title: `Note ${index}`, body: "" }),
      ),
    );
    const refused = writes.filter((result) => result.isError);
    expect(refused).toHaveLength(1);
    expect(textOf(refused[0] as AgentToolResult)).toBe("Too many page writes in one run.");
    expect(await repos.pages.countBySpace("team-1", spaceId)).toBe(SPACE_WRITES_PER_RUN_MAX - 1);
    // Reads stay open, and the next run starts afresh.
    expect((await call("spaces_list", {})).isError).toBeFalsy();
    const nextRun: SpaceToolRun = { botId: "bot-1", runId: "run-2", writes: 0 };
    expect(
      (await call("page_write", { spaceId, title: "Later", body: "" }, nextRun)).isError,
    ).toBeFalsy();
  });
});

describe("page_section_write", () => {
  const CAMPAIGN =
    "The campaign.\n\n## Checkpoint\n\nNot started.\n\n## Next\n\n- old step\n\n## Blocked\n\nNothing.\n";

  async function page(body: string, title = "Campaign") {
    const fixture = await setup();
    const space = await addSpace(fixture.deps, "team-1", "Marketing");
    const page = await addPage(fixture.deps, "team-1", {
      spaceId: space.id,
      parentId: null,
      title,
      body,
      author: "owner",
    });
    const stored = () => fixture.repos.pages.findById("team-1", page.id);
    return { ...fixture, space, page, stored };
  }

  it("rewrites one section's lines in one step and leaves the rest byte for byte", async () => {
    const f = await page(CAMPAIGN);
    const saved = await f.call("page_section_write", {
      pageId: f.page.id,
      heading: "## Next",
      lines: ["- draft the launch post", "- ask about the budget"],
      revision: 1,
    });
    expect(saved.isError).toBeFalsy();
    expect(textOf(saved)).toBe(
      `Saved [Campaign](hush-page:${f.page.id}).\nTool reference: Saved page ${f.page.id} (revision 2).`,
    );
    expect(await f.stored()).toMatchObject({
      title: "Campaign",
      body: "The campaign.\n\n## Checkpoint\n\nNot started.\n\n## Next\n\n- draft the launch post\n- ask about the budget\n\n## Blocked\n\nNothing.\n",
      revision: 2,
      updatedBy: "bot",
    });
    // Space around the heading is forgiven, and no lines leave the heading on its own.
    const emptied = await f.call("page_section_write", {
      pageId: f.page.id,
      heading: " ## Blocked ",
      lines: [],
      revision: 2,
    });
    expect(textOf(emptied)).toContain(`Saved page ${f.page.id} (revision 3).`);
    expect((await f.stored())?.body).toBe(
      "The campaign.\n\n## Checkpoint\n\nNot started.\n\n## Next\n\n- draft the launch post\n- ask about the budget\n\n## Blocked\n",
    );
    const stored = await f.events.listSince("bot-1", 0);
    expect(stored.map(({ seq: _seq, ...event }) => event)).toEqual([
      { type: "space.changed", spaceId: f.space.id },
      { type: "space.changed", spaceId: f.space.id },
    ]);
    expect(JSON.stringify(stored)).not.toContain("launch post");
  });

  it("adds a section the page lacks at the end", async () => {
    const f = await page("Where we post.\n\n## Next actions\n\n- reply to the thread\n", "Social");
    const saved = await f.call("page_section_write", {
      pageId: f.page.id,
      heading: "## Learned",
      lines: ["Short posts travel further."],
      revision: 1,
    });
    expect(textOf(saved)).toBe(
      `Saved [Social](hush-page:${f.page.id}).\nTool reference: Saved page ${f.page.id} (revision 2).`,
    );
    expect((await f.stored())?.body).toBe(
      "Where we post.\n\n## Next actions\n\n- reply to the thread\n\n## Learned\n\nShort posts travel further.\n",
    );
    const blank = await addPage(f.deps, "team-1", {
      spaceId: f.space.id,
      parentId: null,
      title: "Notes",
      body: "",
      author: "bot",
    });
    await f.call("page_section_write", {
      pageId: blank.id,
      heading: "## Learned",
      lines: ["- one"],
      revision: 1,
    });
    expect((await f.repos.pages.findById("team-1", blank.id))?.body).toBe("## Learned\n\n- one\n");
  });

  it("refuses a stale revision without writing", async () => {
    const f = await page(CAMPAIGN);
    const input = { pageId: f.page.id, heading: "## Checkpoint", lines: ["Brief read."] };
    for (const revision of [2, 7]) {
      const stale = await f.call("page_section_write", { ...input, revision });
      expect(stale).toMatchObject({ isError: true });
      expect(textOf(stale)).toBe(
        "The page changed while you were writing it. Read it again, then write.",
      );
    }
    expect(await f.stored()).toEqual(f.page);
    expect((await f.call("page_section_write", { ...input, revision: 1 })).isError).toBeFalsy();
    expect(await f.stored()).toMatchObject({ revision: 2 });
    // The page moved on, so the revision just used is stale in turn.
    expect((await f.call("page_section_write", { ...input, revision: 1 })).isError).toBe(true);
  });

  it("takes one H2 heading, a revision and short single lines only", async () => {
    const f = await page(CAMPAIGN);
    const base = { pageId: f.page.id, heading: "## Next", lines: ["- b"], revision: 1 };
    for (const input of [
      { ...base, heading: "Next" },
      { ...base, heading: "# Next" },
      { ...base, heading: "### Next" },
      { ...base, heading: "##Next" },
      { ...base, heading: "## " },
      { ...base, heading: `## ${"x".repeat(SECTION_HEADING_MAX_LENGTH - 2)}` },
      { ...base, heading: "## Next\n- smuggled" },
      { ...base, lines: ["- a\n## Other"] },
      { ...base, lines: ["- a\r- b"] },
      { ...base, lines: ["x".repeat(SECTION_LINE_MAX_LENGTH + 1)] },
      { ...base, lines: Array.from({ length: SECTION_LINES_MAX + 1 }, () => "- x") },
      { ...base, revision: 0 },
      { ...base, revision: 1.5 },
      { pageId: f.page.id, heading: "## Next", lines: ["- b"] },
    ]) {
      const refused = await f.call("page_section_write", input);
      expect(refused).toMatchObject({ isError: true });
      expect(textOf(refused)).toContain("Invalid page_section_write input");
    }
    expect(await f.stored()).toEqual(f.page);
    // The limits themselves fit.
    const full = await f.call("page_section_write", {
      pageId: f.page.id,
      heading: `## ${"x".repeat(SECTION_HEADING_MAX_LENGTH - 3)}`,
      lines: Array.from({ length: SECTION_LINES_MAX }, () => "x".repeat(SECTION_LINE_MAX_LENGTH)),
      revision: 1,
    });
    expect(full.isError).toBeFalsy();
    expect(await f.stored()).toMatchObject({ revision: 2 });
  });

  it("counts toward the run's write cap, shared with page_write", async () => {
    const f = await page(CAMPAIGN);
    const run: SpaceToolRun = {
      botId: "bot-1",
      runId: "run-cap",
      writes: SPACE_WRITES_PER_RUN_MAX - 1,
    };
    const input = { pageId: f.page.id, heading: "## Next", lines: ["- b"] };
    expect(
      (await f.call("page_section_write", { ...input, revision: 1 }, run)).isError,
    ).toBeFalsy();
    expect(run.writes).toBe(SPACE_WRITES_PER_RUN_MAX);
    const over = await f.call("page_section_write", { ...input, revision: 2 }, run);
    expect(over).toMatchObject({ isError: true });
    expect(textOf(over)).toBe("Too many page writes in one run.");
    expect(textOf(await f.call("page_write", { pageId: f.page.id, body: "" }, run))).toBe(
      "Too many page writes in one run.",
    );
    expect(await f.stored()).toMatchObject({ revision: 2 });
    expect((await f.stored())?.body).toContain("## Next\n\n- b\n");
    // Reads stay open.
    expect((await f.call("page_read", { pageId: f.page.id }, run)).isError).toBeFalsy();
  });
});

describe("shared workspace tools", () => {
  it("lets sibling bots read and edit the same library while keeping other workspaces out", async () => {
    const { repos, deps, call } = await setup();
    const sibling: SpaceToolRun = { botId: "bot-sibling", runId: "run-sibling", writes: 0 };
    const outsider: SpaceToolRun = { botId: "bot-2", runId: "run-outsider", writes: 0 };
    const spaceId = createdId(await call("space_create", { name: "Shared notes" }));
    expect(textOf(await call("spaces_list", {}, sibling))).toContain(spaceId);
    const pageId = createdId(
      await call("page_write", { spaceId, title: "Research", body: "Shared findings" }, sibling),
    );
    expect(textOf(await call("page_read", { pageId }))).toContain("Shared findings");
    expect(textOf(await call("page_read", { pageId }))).toContain("a workspace bot");
    expect((await call("page_read", { pageId }, outsider)).isError).toBe(true);
    expect(
      (await call("page_write", { pageId, body: "Unrelated workspace" }, outsider)).isError,
    ).toBe(true);
    expect(textOf(await call("spaces_list", {}, outsider))).not.toContain(spaceId);
    expect((await repos.pages.findById("team-1", pageId))?.body).toBe("Shared findings");
    for (const botId of ["bot-1", "bot-sibling"]) {
      expect(await deps.events.listSince(botId, 0)).toEqual([
        { type: "space.changed", seq: 1, spaceId },
        { type: "space.changed", seq: 2, spaceId },
      ]);
    }
    expect(await deps.events.listSince("bot-2", 0)).toEqual([]);
  });

  it("shares the workspace write lock and space cap across concurrent sibling bots", async () => {
    const { repos, run, call } = await setup();
    const sibling: SpaceToolRun = { botId: "bot-sibling", runId: "run-sibling", writes: 0 };
    const results = await Promise.all(
      Array.from({ length: SPACES_PER_WORKSPACE_MAX + 2 }, (_, index) =>
        call("space_create", { name: `Shared space ${index}` }, index % 2 ? sibling : run),
      ),
    );
    expect(results.filter((result) => !result.isError)).toHaveLength(SPACES_PER_WORKSPACE_MAX);
    expect(results.filter((result) => result.isError)).toHaveLength(2);
    expect(await repos.spaces.listByTeamId("team-1")).toHaveLength(SPACES_PER_WORKSPACE_MAX);
  });
});

describe("space tools in a product Space", () => {
  async function product() {
    const repos = createMemoryRepos();
    const { teamId } = await seedEntitlement(repos, "owner");
    const now = () => new Date("2026-10-12T08:00:00.000Z");
    const locks = createBotLocks();
    const events = createBotEvents(repos.events, repos.bots);
    const deps = { repos, events, now, locks };
    const cmo = await createBot(deps, {
      userId: "owner",
      name: "CMO",
      templateId: "cmo",
      clientNonce: "example-cmo",
    });
    const spaceId = cmo.templateSpaceId!;
    const plain = await createBot(deps, { userId: "owner", name: "Helper" });
    const run: SpaceToolRun = {
      botId: cmo.id,
      runId: "run-1",
      writes: 0,
      templateSpaceId: spaceId,
    };
    const helper: SpaceToolRun = { botId: plain.id, runId: "run-2", writes: 0 };
    const call = (name: string, input: unknown, as: SpaceToolRun = run) => {
      if (!isSpaceToolName(name)) throw new Error(`not a space tool: ${name}`);
      return executeSpaceTool(deps, as, name, input);
    };
    const pageOf = async (id: string) => (await repos.pages.findById(teamId, id))!;
    return { repos, deps, teamId, cmo, spaceId, run, helper, call, pageOf };
  }

  const NOT_IN_SECTIONS =
    "New pages go inside your product Space's sections. Give under: media, campaign, social, communities, search, geo, fixes, creators, competitors or experiments.";

  it("creates a template run's pages only inside a fixed page that holds them", async () => {
    const f = await product();
    const media = cmoPageId(f.spaceId, "media");
    for (const input of [
      { title: "Loose" },
      { title: "Under the brief", parentId: cmoPageId(f.spaceId, "brief") },
      { title: "In a section", parentId: cmoSectionId(f.spaceId, "content") },
    ]) {
      const refused = await f.call("page_write", { ...input, body: "Example." });
      expect(refused).toMatchObject({ isError: true });
      expect(textOf(refused)).toBe(NOT_IN_SECTIONS);
    }
    const article = await f.call("page_write", {
      under: "media",
      title: "Articles/Example guide",
      body: "Example.",
    });
    expect(textOf(article)).toMatch(
      /^Created \[.+\]\(hush-page:[^)]+\) under Media\.\nTool reference:/,
    );
    const articleId = createdId(article);
    expect((await f.pageOf(articleId)).parentId).toBe(media);
    // A page inside a holding page may hold pages too; under must name the one it is in.
    const part = await f.call("page_write", {
      parentId: articleId,
      title: "Part two",
      body: "Example.",
    });
    expect(textOf(part)).toMatch(
      /^Created \[.+\]\(hush-page:[^)]+\) under Media\.\nTool reference:/,
    );
    expect((await f.pageOf(createdId(part))).parentId).toBe(articleId);
    expect(
      textOf(
        await f.call("page_write", {
          under: "campaign",
          parentId: articleId,
          title: "Mixed up",
          body: "Example.",
        }),
      ),
    ).toBe(NOT_IN_SECTIONS);
    const plan = await f.call("page_write", {
      spaceId: f.spaceId,
      under: "campaign",
      title: "Example plan",
      body: "Example.",
    });
    expect(textOf(plan)).toMatch(
      /^Created \[.+\]\(hush-page:[^)]+\) under Campaign\.\nTool reference:/,
    );
    expect(
      textOf(
        await f.call("page_write", {
          spaceId: "another-space",
          under: "media",
          title: "Elsewhere",
          body: "Example.",
        }),
      ),
    ).toBe("Space not found.");
  });

  it("keeps fixed titles and section text, while bodies stay writable", async () => {
    const f = await product();
    const voice = await f.pageOf(cmoPageId(f.spaceId, "voice"));
    const renamed = await f.call("page_write", {
      pageId: voice.id,
      title: "Tone",
      body: "Example voice.",
      revision: voice.revision,
    });
    expect(renamed).toMatchObject({ isError: true });
    expect(textOf(renamed)).toBe("That page's title is fixed. Leave title out.");
    const saved = await f.call("page_write", {
      pageId: voice.id,
      title: "Voice",
      body: "Example voice.",
      revision: voice.revision,
    });
    expect(saved.isError).not.toBe(true);
    expect(await f.pageOf(voice.id)).toMatchObject({ title: "Voice", body: "Example voice." });
    const strategy = await f.pageOf(cmoSectionId(f.spaceId, "strategy"));
    for (const run of [f.run, f.helper]) {
      const refused = await f.call(
        "page_write",
        { pageId: strategy.id, body: "Example.", revision: strategy.revision },
        run,
      );
      expect(textOf(refused)).toBe("Sections only hold pages. Write in one of their pages.");
    }
    // Another bot is held to the same rules in the product Space.
    expect(
      textOf(
        await f.call("page_write", { pageId: voice.id, title: "Tone", body: "Example." }, f.helper),
      ),
    ).toBe("That page's title is fixed. Leave title out.");
  });

  it("says a title is fixed when only the write itself finds the rename", async () => {
    const f = await product();
    const voice = await f.pageOf(cmoPageId(f.spaceId, "voice"));
    // The tool's own read is stale (a title the page no longer has), so only the
    // write under the lock sees the rename; its refusal still reads as fixed.
    vi.spyOn(f.repos.pages, "findById").mockResolvedValueOnce({ ...voice, title: "Tone" });
    const refused = await f.call("page_write", {
      pageId: voice.id,
      title: "Tone",
      body: "Example voice.",
      revision: voice.revision,
    });
    expect(refused).toMatchObject({ isError: true });
    expect(textOf(refused)).toBe("That page's title is fixed. Leave title out.");
    expect(await f.pageOf(voice.id)).toMatchObject({ title: "Voice", revision: voice.revision });
  });

  it("holds any bot to the sections in a product Space, and under to product Spaces", async () => {
    const f = await product();
    const loose = await f.call(
      "page_write",
      { spaceId: f.spaceId, title: "Loose", body: "Example." },
      f.helper,
    );
    expect(textOf(loose)).toBe(NOT_IN_SECTIONS);
    const filed = await f.call(
      "page_write",
      { spaceId: f.spaceId, under: "experiments", title: "Example bet", body: "Example." },
      f.helper,
    );
    expect(textOf(filed)).toMatch(
      /^Created \[.+\]\(hush-page:[^)]+\) under Experiments\.\nTool reference:/,
    );
    const notes = await addSpace(f.deps, f.teamId, "Notes");
    expect(
      textOf(
        await f.call(
          "page_write",
          { spaceId: notes.id, under: "media", title: "Example", body: "Example." },
          f.helper,
        ),
      ),
    ).toBe("under is only for a product Space.");
    const ordinary = await f.call(
      "page_write",
      { spaceId: notes.id, title: "Example", body: "Example." },
      f.helper,
    );
    expect(textOf(ordinary)).toBe(
      `Created [Example](hush-page:${createdId(ordinary)}).\nTool reference: Created page ${createdId(ordinary)} in space ${notes.id}, revision 1.`,
    );
  });

  it("creates a missing Experiments page before the write that needs it", async () => {
    const f = await product();
    const experiments = cmoPageId(f.spaceId, "experiments");
    await f.repos.pages.deleteMany(f.teamId, [experiments]);
    const written = await f.call("page_write", {
      under: "experiments",
      title: "Example bet",
      body: "Example.",
    });
    expect(textOf(written)).toMatch(
      /^Created \[.+\]\(hush-page:[^)]+\) under Experiments\.\nTool reference:/,
    );
    expect((await f.pageOf(experiments)).parentId).toBe(cmoSectionId(f.spaceId, "measure"));
    expect((await f.pageOf(createdId(written))).parentId).toBe(experiments);
  });

  it("tags sections and fixed pages in the outline", async () => {
    const f = await product();
    const listed = textOf(await f.call("spaces_list", {}));
    expect(listed).toContain(
      `  - [Strategy](hush-page:${cmoSectionId(f.spaceId, "strategy")}) (id ${cmoSectionId(f.spaceId, "strategy")}) — section`,
    );
    expect(listed).toContain(
      `    - [Product brief](hush-page:${cmoPageId(f.spaceId, "brief")}) (id ${cmoPageId(f.spaceId, "brief")}) [brief]`,
    );
    expect(listed).toContain(
      `    - [Media](hush-page:${cmoPageId(f.spaceId, "media")}) (id ${cmoPageId(f.spaceId, "media")}) [media, holds pages]`,
    );
    expect(listed).toContain(
      `    - [Experiments](hush-page:${cmoPageId(f.spaceId, "experiments")}) (id ${cmoPageId(f.spaceId, "experiments")}) [experiments, holds pages]`,
    );
  });

  it("rewrites one section of a fixed page at the revision given, and keeps the receipt", async () => {
    const f = await product();
    const campaign = await f.pageOf(cmoPageId(f.spaceId, "campaign"));
    expect(campaign.body).toContain("## Checkpoint\n\nNot started.\n\n## ");
    const line = "2026-10-12: brief read; first post drafted, waiting for review.";
    const input = { pageId: campaign.id, heading: "## Checkpoint", lines: [line] };
    const run: SpaceToolRun = { ...f.run, savedPages: new Map() };
    const saved = await f.call(
      "page_section_write",
      { ...input, revision: campaign.revision },
      run,
    );
    expect(textOf(saved)).toBe(
      `Saved [Campaign](hush-page:${campaign.id}).\nTool reference: Saved page ${campaign.id} (revision ${campaign.revision + 1}).`,
    );
    expect(await f.pageOf(campaign.id)).toMatchObject({
      title: "Campaign",
      body: campaign.body.replace("Not started.", line),
      revision: campaign.revision + 1,
      updatedBy: "bot",
    });
    expect(run.savedPages?.get(campaign.id)).toBe(campaign.revision + 1);
    const stale = await f.call("page_section_write", { ...input, revision: campaign.revision });
    expect(stale).toMatchObject({ isError: true });
    expect(textOf(stale)).toBe(
      "The page changed while you were writing it. Read it again, then write.",
    );
    // A section holds pages, not text; a page outside the product Space is not the CMO's.
    const strategy = await f.pageOf(cmoSectionId(f.spaceId, "strategy"));
    expect(
      textOf(
        await f.call("page_section_write", {
          pageId: strategy.id,
          heading: "## Next",
          lines: ["- x"],
          revision: strategy.revision,
        }),
      ),
    ).toBe("Sections only hold pages. Write in one of their pages.");
    const notes = await addSpace(f.deps, f.teamId, "Notes");
    const outside = await addPage(f.deps, f.teamId, {
      spaceId: notes.id,
      parentId: null,
      title: "Elsewhere",
      body: "## Next\n",
      author: "owner",
    });
    expect(
      textOf(
        await f.call("page_section_write", {
          pageId: outside.id,
          heading: "## Next",
          lines: ["- x"],
          revision: 1,
        }),
      ),
    ).toBe("Page not found.");
    // Another bot in the workspace keeps the same page under the same rules.
    const helped = await f.call(
      "page_section_write",
      {
        pageId: campaign.id,
        heading: "## Owner questions",
        lines: ["- waiting on the owner's budget answer"],
        revision: campaign.revision + 1,
      },
      f.helper,
    );
    expect(helped.isError).toBeFalsy();
    // A heading the kit lacks lands at the end; the kit's own sections stay where they are.
    expect((await f.pageOf(campaign.id)).body).toBe(
      `${campaign.body.replace("Not started.", line).trimEnd()}\n\n## Owner questions\n\n- waiting on the owner's budget answer\n`,
    );
  });
});
