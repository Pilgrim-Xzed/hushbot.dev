import type { CmoRole, MarketingItemStatus } from "@hush/contracts";
import {
  ARTICLE_OPENING_MAX_LENGTH,
  MARKETING_SPACE_ARCHIVED_MAX,
  MARKETING_SPACE_DRAFTS_MAX,
  MARKETING_SPACE_RUNS_MAX,
  MarketingSpaceSchema,
  POST_FENCES_PER_PAGE_MAX,
  SCHEDULE_DAYS,
} from "@hush/contracts";
import { describe, expect, it } from "vitest";
import { BotNotFoundError } from "./chat.js";
import { cmoPageId, cmoSectionId, cmoStructurePages } from "./cmo-structure.js";
import type { Bot, MarketingItem, Page, Schedule } from "./domain.js";
import { createBotEvents } from "./events.js";
import { createBotLocks } from "./locks.js";
import { marketingBodyHash, wireMarketingItem } from "./marketing-items.js";
import { marketingSpace } from "./marketing-space.js";
import { createMemoryRepos } from "./memory.js";
import { seedEntitlement } from "./test-support.js";

// Fake ids and sample content only.
const SPACE = "space-a";
const CREATED = new Date("2026-09-01T00:00:00.000Z");
const START = new Date("2026-10-12T08:00:00.000Z");
const minutes = (count: number) => new Date(START.getTime() - count * 60_000);

async function setup() {
  const repos = createMemoryRepos();
  const { teamId } = await seedEntitlement(repos, "owner");
  const clock = { now: START };
  const deps = {
    repos,
    locks: createBotLocks(),
    events: createBotEvents(repos.events, repos.bots),
    now: () => clock.now,
  };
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
  for (const page of cmoStructurePages({ teamId, spaceId: SPACE, at: CREATED })) {
    await repos.pages.create(page);
  }
  let pageCount = 0;
  /** A page under `parent` (a fixed page's role, or a page id), written by the bot at `at`. */
  const page = async (
    parent: CmoRole | { id: string },
    title: string,
    body: string,
    at = START,
  ): Promise<Page> => {
    pageCount += 1;
    const created: Page = {
      id: `page-${String(pageCount).padStart(3, "0")}`,
      teamId,
      spaceId: SPACE,
      parentId: typeof parent === "string" ? cmoPageId(SPACE, parent) : parent.id,
      title,
      body,
      position: pageCount,
      revision: 2,
      updatedBy: "bot",
      createdAt: CREATED,
      updatedAt: at,
    };
    await repos.pages.create(created);
    return created;
  };
  /** Rewrites a fixed page's body, as the bot would. */
  const write = async (role: CmoRole, body: string, at = START) => {
    const current = (await repos.pages.findById(teamId, cmoPageId(SPACE, role)))!;
    await repos.pages.update({ ...current, body, updatedAt: at }, current.revision);
  };
  let itemCount = 0;
  const item = async (overrides: Partial<MarketingItem> = {}): Promise<MarketingItem> => {
    itemCount += 1;
    const body = overrides.body ?? `A fictional post number ${itemCount}.`;
    const created: MarketingItem = {
      id: `item-${String(itemCount).padStart(3, "0")}`,
      botId: bot.id,
      kind: "post",
      channel: "x",
      status: "proposed",
      path: "api",
      title: `Fictional item ${itemCount}`,
      body,
      bodyHash: marketingBodyHash(body),
      checks: [],
      metrics: [],
      version: 1,
      createdAt: minutes(1000 - itemCount),
      updatedAt: minutes(1000 - itemCount),
      ...overrides,
    };
    await repos.marketingItems.create(created);
    return created;
  };
  let scheduleCount = 0;
  const schedule = async (overrides: Partial<Schedule>): Promise<Schedule> => {
    scheduleCount += 1;
    const created: Schedule = {
      id: `schedule-${scheduleCount}`,
      botId: bot.id,
      instruction: "Slot.",
      days: [...SCHEDULE_DAYS],
      time: "08:30",
      timeZone: "UTC",
      enabled: true,
      nextRunAt: null,
      lastRunAt: null,
      lastOutcome: null,
      useComputer: false,
      freshStart: true,
      effort: "medium",
      createdAt: CREATED,
      updatedAt: CREATED,
      ...overrides,
    };
    await repos.schedules.create(created);
    return created;
  };
  const read = () => marketingSpace(deps, { userId: "owner", botId: bot.id });
  return { repos, teamId, clock, deps, bot, page, write, item, schedule, read };
}

const fence = (info: string, body: string) => `\`\`\`post ${info}\n${body}\n\`\`\``;

describe("marketingSpace drafts", () => {
  it("lists post blocks on pages, newest page first, skipping sections and malformed blocks", async () => {
    const t = await setup();
    await t.write(
      "campaign",
      [
        "## Drafts and review",
        "",
        fence('channel="x" title="Launch day"', "We shipped offline sync today."),
        "",
        fence(
          'channel="LinkedIn" title="Launch note" status="approved" id="0123456789abcdef"',
          "A longer note for the launch.",
        ),
        "",
        fence('channel="x"', "No title, so not a post block."),
        "",
        "```js\nconsole.log('code stays code');\n```",
      ].join("\n"),
      minutes(30),
    );
    const ideas = await t.page(
      "communities",
      "Thread ideas",
      fence('channel="Reddit" title="Night logs" community="r/example"', "Helpful answer."),
      minutes(10),
    );
    // A section holds pages, never drafts.
    const strategy = (await t.repos.pages.findById(t.teamId, cmoSectionId(SPACE, "strategy")))!;
    await t.repos.pages.update(
      { ...strategy, body: fence('channel="x" title="Lost"', "Never listed.") },
      strategy.revision,
    );

    const space = await t.read();
    const campaign = cmoPageId(SPACE, "campaign");
    expect(space.drafts).toEqual([
      {
        id: `${ideas.id}:0`,
        pageId: ideas.id,
        pageTitle: "Thread ideas",
        channel: "Reddit",
        title: "Night logs",
        body: "Helpful answer.",
        community: "r/example",
        approved: false,
        updatedAt: minutes(10).toISOString(),
      },
      {
        id: `${campaign}:0`,
        pageId: campaign,
        pageTitle: "Campaign",
        channel: "x",
        title: "Launch day",
        body: "We shipped offline sync today.",
        approved: false,
        updatedAt: minutes(30).toISOString(),
      },
      {
        id: `${campaign}:0123456789abcdef`,
        pageId: campaign,
        pageTitle: "Campaign",
        channel: "LinkedIn",
        title: "Launch note",
        body: "A longer note for the launch.",
        approved: true,
        updatedAt: minutes(30).toISOString(),
      },
    ]);
    expect(MarketingSpaceSchema.safeParse(wire(space)).success).toBe(true);
  });

  it("drops a block an item took up, by its body or by its channel and title", async () => {
    const t = await setup();
    await t.item({ body: "Proposed as written." });
    const edited = "The bot's original words.";
    await t.item({
      body: "The owner's edit.",
      bodyHash: marketingBodyHash("The owner's edit."),
      proposedHash: marketingBodyHash(edited),
    });
    await t.item({ channel: "x", title: "Same title", body: "Something else entirely." });
    await t.item({ channel: "cms", kind: "article", title: "Guide", body: "An article." });
    await t.write(
      "social",
      [
        fence('channel="x" title="Body match"', "Proposed as written."),
        fence('channel="x" title="Edited match"', edited),
        fence('channel="X / Twitter" title="same title "', "A new body, same place and title."),
        fence('channel="blog" title="Guide"', "Another article body."),
        fence('channel="LinkedIn" title="Same title"', "Another network keeps it."),
        fence('channel="Notes" title="Same title"', "No network named keeps it."),
      ].join("\n\n"),
    );
    const { drafts } = await t.read();
    expect(drafts.map((draft) => draft.body)).toEqual([
      "Another network keeps it.",
      "No network named keeps it.",
    ]);
    // Ids keep each block's place on the page.
    expect(drafts.map((draft) => draft.id.split(":")[1])).toEqual(["4", "5"]);
  });

  it(`reads at most ${POST_FENCES_PER_PAGE_MAX} blocks a page and ${MARKETING_SPACE_DRAFTS_MAX} in all`, async () => {
    const t = await setup();
    const many = (page: number) =>
      Array.from({ length: 60 }, (_, index) =>
        fence(`channel="x" title="Page ${page} draft ${index}"`, `Body ${page}.${index}.`),
      ).join("\n\n");
    const newest = await t.page("social", "First", many(1), minutes(1));
    const second = await t.page("social", "Second", many(2), minutes(2));
    await t.page("social", "Third", many(3), minutes(3));
    const { drafts } = await t.read();
    expect(drafts).toHaveLength(MARKETING_SPACE_DRAFTS_MAX);
    expect(drafts.filter((draft) => draft.pageId === newest.id)).toHaveLength(
      POST_FENCES_PER_PAGE_MAX,
    );
    expect(drafts.filter((draft) => draft.pageId === second.id)).toHaveLength(50);
    expect(drafts.at(-1)?.title).toBe("Page 2 draft 49");
  });

  it(`stops at ${MARKETING_SPACE_DRAFTS_MAX} in the middle of a page`, async () => {
    const t = await setup();
    const some = (page: number) =>
      Array.from({ length: 40 }, (_, index) =>
        fence(`channel="x" title="Page ${page} draft ${index}"`, `Body ${page}.${index}.`),
      ).join("\n\n");
    await t.page("social", "First", some(1), minutes(1));
    await t.page("social", "Second", some(2), minutes(2));
    const third = await t.page("social", "Third", some(3), minutes(3));
    const { drafts } = await t.read();
    expect(drafts).toHaveLength(MARKETING_SPACE_DRAFTS_MAX);
    expect(drafts.filter((draft) => draft.pageId === third.id)).toHaveLength(20);
    expect(drafts.at(-1)?.title).toBe("Page 3 draft 19");
  });
});

describe("marketingSpace articles", () => {
  it("lists article and video pages under Media that no item names, newest first", async () => {
    const t = await setup();
    const long = `# Example guide\n\n${"Keepers wrote every ship down. ".repeat(80)}`;
    const guide = await t.page("media", "Articles/Example guide", long, minutes(5));
    const demo = await t.page(
      "media",
      "Video/Example demo",
      "Shot list: the cliff path.",
      minutes(15),
    );
    const nested = await t.page(guide, "Deep dive", "A page inside an article.", minutes(10));
    await t.page("media", "Empty", "  \n", minutes(1));
    const bound = await t.page("media", "Proposed already", "Bound to an item.", minutes(2));
    await t.item({ channel: "cms", kind: "article", pageId: bound.id, revision: 2 });
    await t.page("campaign", "Articles/Not under Media", "Elsewhere.", minutes(1));

    const { articles } = await t.read();
    expect(articles.map((article) => [article.pageId, article.kind, article.title])).toEqual([
      [guide.id, "article", "Example guide"],
      [nested.id, "article", "Deep dive"],
      [demo.id, "video", "Example demo"],
    ]);
    expect(articles[0]).toMatchObject({
      revision: 2,
      updatedBy: "bot",
      updatedAt: minutes(5).toISOString(),
    });
    expect(articles[0]?.opening).toBe(long.slice(0, ARTICLE_OPENING_MAX_LENGTH));
    expect(articles[2]?.opening).toBe("Shot list: the cliff path.");
  });

  it("never ends an opening on half a character", async () => {
    const t = await setup();
    const body = `${"a".repeat(ARTICLE_OPENING_MAX_LENGTH - 1)}🌊 and the tide.`;
    await t.page("media", "Articles/Tide", body);
    const [article] = (await t.read()).articles;
    expect(article?.opening).toBe("a".repeat(ARTICLE_OPENING_MAX_LENGTH - 1));
  });
});

describe("marketingSpace archive and runs", () => {
  it(`archives only skipped, expired and outdated items, newest first, at most ${MARKETING_SPACE_ARCHIVED_MAX}`, async () => {
    const t = await setup();
    const statuses: MarketingItemStatus[] = ["proposed", "published", "failed", "waiting"];
    for (const status of statuses) await t.item({ status });
    for (let index = 0; index < 52; index += 1) await t.item({ status: "skipped" });
    const stale = await t.item({ status: "stale" });
    const expired = await t.item({ status: "expired" });
    const { archived } = await t.read();
    expect(archived).toHaveLength(MARKETING_SPACE_ARCHIVED_MAX);
    expect(archived.slice(0, 2).map((item) => item.id)).toEqual([expired.id, stale.id]);
    expect(new Set(archived.map((item) => item.status))).toEqual(
      new Set(["skipped", "stale", "expired"]),
    );
  });

  it("leaves everything else out of the archive, however recent (X4)", async () => {
    const t = await setup();
    const skipped = await t.item({ status: "skipped" });
    const statuses: MarketingItemStatus[] = [
      "proposed",
      "waiting",
      "authorized",
      "scheduled",
      "delivering",
      "published",
      "draft",
      "failed",
      "removed",
    ];
    for (const status of statuses) await t.item({ status });
    const { archived } = await t.read();
    expect(archived.map((item) => item.id)).toEqual([skipped.id]);
  });

  it("lists the enabled slots' runs over the next 14 days, across a change of clocks", async () => {
    const t = await setup();
    t.clock.now = new Date("2026-10-25T12:00:00.000Z");
    await t.schedule({ slot: "social", time: "08:30", timeZone: "America/New_York" });
    await t.schedule({
      slot: "content",
      days: ["tue", "thu", "sat"],
      time: "09:00",
      timeZone: "America/New_York",
    });
    await t.schedule({ slot: "search", enabled: false });
    // The owner's own schedule is not a slot run.
    await t.schedule({ time: "06:00" });

    const space = await t.read();
    const social = space.runs.filter((run) => run.slot === "social");
    expect(social).toHaveLength(14);
    expect(social.every((run) => run.name === "Social")).toBe(true);
    // 08:30 in New York is 12:30 UTC before the clocks go back on 1 November, 13:30 after.
    expect(social[0]?.at).toBe("2026-10-25T12:30:00.000Z");
    expect(social[6]?.at).toBe("2026-10-31T12:30:00.000Z");
    expect(social[7]?.at).toBe("2026-11-01T13:30:00.000Z");
    expect(social.at(-1)?.at).toBe("2026-11-07T13:30:00.000Z");
    expect(space.runs.filter((run) => run.slot === "content")).toHaveLength(6);
    expect(space.runs.some((run) => run.slot === "search")).toBe(false);
    expect(space.runs.map((run) => run.at)).toEqual([...space.runs.map((run) => run.at)].sort());
    expect(space).not.toHaveProperty("runsBlocked");
  });

  it(`slices runs to ${MARKETING_SPACE_RUNS_MAX}, and says when a slot waits for a plan`, async () => {
    const t = await setup();
    await t.schedule({ slot: "measure", enabled: false, lastOutcome: "needs_plan" });
    expect((await t.read()).runsBlocked).toBeUndefined();
    for (let index = 0; index < 10; index += 1) {
      await t.schedule({ slot: "social", time: `0${index}:15`, lastOutcome: "ran" });
    }
    await t.schedule({ slot: "content", lastOutcome: "needs_plan" });
    const space = await t.read();
    expect(space.runs).toHaveLength(MARKETING_SPACE_RUNS_MAX);
    expect(space.runsBlocked).toBe("needs_plan");
    expect(MarketingSpaceSchema.safeParse(wire(space)).success).toBe(true);
  });
});

describe("marketingSpace access", () => {
  it("reads a task session's parent, and refuses another owner's bot or a bot that is not a ready CMO", async () => {
    const t = await setup();
    await t.page("media", "Articles/Example", "Body.");
    const session: Bot = { ...t.bot, id: "cmo-task", parentBotId: t.bot.id, task: "Example" };
    await t.repos.bots.create(session);
    const fromSession = await marketingSpace(t.deps, { userId: "owner", botId: session.id });
    expect(fromSession).toEqual(await t.read());
    expect(fromSession.spaceId).toBe(SPACE);

    await expect(
      marketingSpace(t.deps, { userId: "stranger", botId: t.bot.id }),
    ).rejects.toBeInstanceOf(BotNotFoundError);
    for (const other of [
      { id: "plain", name: "Plain" },
      { id: "pending", templateId: "cmo" as const, templateSetup: "pending" as const },
      // Still setting up, though its Space exists already.
      {
        id: "setting-up",
        templateId: "cmo" as const,
        templateSetup: "pending" as const,
        templateSpaceId: SPACE,
      },

      { id: "spaceless", templateId: "cmo" as const, templateSetup: "ready" as const },
    ]) {
      await t.repos.bots.create({
        userId: "owner",
        name: "Other",
        description: "",
        character: "hush",
        createdAt: CREATED,
        ...other,
      });
      await expect(
        marketingSpace(t.deps, { userId: "owner", botId: other.id }),
      ).rejects.toBeInstanceOf(BotNotFoundError);
    }
  });

  it("puts the Space in its structure before reading it", async () => {
    const t = await setup();
    await t.repos.pages.deleteMany(t.teamId, [cmoSectionId(SPACE, "measure")]);
    await t.read();
    const pages = await t.repos.pages.listBySpace(t.teamId, SPACE);
    expect(pages.some((page) => page.id === cmoSectionId(SPACE, "measure"))).toBe(true);
  });
});

/** The snapshot as the API sends it. */
function wire(space: Awaited<ReturnType<typeof marketingSpace>>) {
  return { ...space, archived: space.archived.map(wireMarketingItem) };
}
