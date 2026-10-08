import { PAGE_DEPTH_MAX, SPACES_PER_WORKSPACE_MAX } from "@hush/contracts";
import { describe, expect, it } from "vitest";
import type { AgentToolResult } from "./agent.js";
import { createBotEvents } from "./events.js";
import { createBotLocks } from "./locks.js";
import { createMemoryRepos } from "./memory.js";
import type { SpaceToolRun } from "./space-tools.js";
import {
  executeSpaceTool,
  isSpaceToolName,
  SPACE_WRITES_PER_RUN_MAX,
  spaceToolDefs,
} from "./space-tools.js";
import { addPage, addSpace } from "./spaces.js";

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
      computerType: "container",
      createdAt: now(),
    });
  }
  await repos.bots.create({
    id: "bot-sibling",
    userId: "user-1",
    name: "Sibling bot",
    description: "",
    character: "hush",
    computerType: "container",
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
  it("are offered by name, apart from the computer tools", () => {
    expect(spaceToolDefs().map((def) => def.name)).toEqual([
      "spaces_list",
      "pages_search",
      "page_read",
      "page_write",
      "space_create",
    ]);
    expect(isSpaceToolName("page_write")).toBe(true);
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
        `  - Trips (id ${trips.id})`,
        `    - Lisbon (id ${lisbon.id})`,
        `  - Recipes (id ${recipes.id})`,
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
    expect(first).toBe(`- Harbour (id ${page.id}) in "Notes"`);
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
        "Title: Plan",
        `Page ${page.id} in space ${space.id}, revision 1, last edited by your owner.`,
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
    expect(textOf(saved)).toBe(`Saved page ${pageId} (revision 2).`);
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
      await call("page_write", { spaceId: theirs.id, title: "Mine", body: "" }),
    ];
    expect(results.map((result) => [result.isError, textOf(result)])).toEqual([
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
