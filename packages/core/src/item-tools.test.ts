import type { CmoRole, WeeklyPlan } from "@hush/contracts";
import { campaignTag, destinationId } from "@hush/contracts";
import { describe, expect, it, vi } from "vitest";
import type { AgentToolResult } from "./agent.js";
import { findCmoPage } from "./cmo-space.js";
import { cmoPageId, cmoSectionId } from "./cmo-structure.js";
import type { MarketingItem, Page } from "./domain.js";
import type { ItemToolOptions, ProposeOptions, SiteSnapshotQueue } from "./item-tools.js";
import {
  bodySimilarity,
  draftGrantDestinations,
  executeItemTool,
  ITEMS_LIST_MAX,
  isItemToolName,
  itemToolDefs,
  proposeItem,
  waitingProposals,
} from "./item-tools.js";
import { createRecordingQueue, seedConnection } from "./jobs/test-support.js";
import { createBotLocks } from "./locks.js";
import { marketingBodyHash, marketingItemId } from "./marketing-items.js";
import { createMemoryRepos } from "./memory.js";
import type { PublishCard } from "./proposal-review.js";
import { createMemoryVault } from "./secret-vault.js";
import { createBot } from "./services.js";
import { seedEntitlement } from "./test-support.js";

const NOW = new Date("2026-10-11T12:00:00.000Z");
const bot = { id: "bot", userId: "owner" };

function item(overrides: Partial<MarketingItem> = {}): MarketingItem {
  const body = "Fictional launch copy.";
  return {
    id: "item-1",
    botId: "bot",
    kind: "post",
    channel: "x",
    status: "authorized",
    path: "browser",
    title: "Launch note",
    body,
    bodyHash: marketingBodyHash(body),
    checks: [],
    metrics: [],
    version: 1,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function textOf(result: AgentToolResult): string {
  return result.parts.map((part) => (part.type === "text" ? part.text : "")).join("\n");
}

function setup(jobs: SiteSnapshotQueue | null = null) {
  const repos = createMemoryRepos();
  const deps = { repos, now: () => NOW, jobs, locks: createBotLocks() };
  const call = (
    name: "items_list" | "item_update" | "site_snapshot",
    input: unknown,
    update = true,
  ) => executeItemTool(deps, bot, name, input, { update });
  return { repos, deps, call };
}

describe("item tools", () => {
  it("offers publish_draft only where a grant is on", () => {
    expect(itemToolDefs({ update: false, drafts: true }).map((def) => def.name)).toEqual([
      "items_list",
      "site_snapshot",
      "publish_draft",
    ]);
    expect(isItemToolName("publish_draft")).toBe(true);
  });

  it("offer the ledger tools, with item_update only where the bot posts itself", () => {
    expect(itemToolDefs({ update: false }).map((def) => def.name)).toEqual([
      "items_list",
      "site_snapshot",
    ]);
    expect(itemToolDefs({ update: true }).map((def) => def.name)).toEqual([
      "items_list",
      "item_update",
      "site_snapshot",
    ]);
    expect(isItemToolName("items_list")).toBe(true);
    expect(isItemToolName("page_read")).toBe(false);
    expect(isItemToolName("toString")).toBe(false);
  });

  it("lists the bot's items newest first, one line each without the body, capped", async () => {
    const { repos, call } = setup();
    expect(textOf(await call("items_list", {}))).toBe("No items.");
    await repos.marketingItems.create(item({ id: "a", status: "waiting", path: "handoff" }));
    await repos.marketingItems.create(
      item({
        id: "b",
        status: "published",
        remoteId: "1234567890",
        createdAt: new Date(NOW.getTime() + 1000),
      }),
    );
    await repos.marketingItems.create(item({ id: "elsewhere", botId: "other" }));
    const listed = textOf(await call("items_list", undefined));
    const lines = listed.split("\n");
    expect(lines[0]).toBe("id · version · kind · channel · status · path · title · where");
    expect(lines[1]).toBe("b · v1 · post · x · published · browser · Launch note · 1234567890");
    expect(lines[2]).toBe("a · v1 · post · x · waiting · handoff · Launch note · -");
    expect(listed).not.toContain("Fictional launch copy");
    expect(listed).not.toContain("elsewhere");
    expect(textOf(await call("items_list", { status: ["published"] }))).toContain("b · v1");
    expect(textOf(await call("items_list", { status: ["published"] }))).not.toContain("a · v1");
    for (let index = 0; index < ITEMS_LIST_MAX + 5; index += 1) {
      await repos.marketingItems.create(item({ id: `bulk-${index}` }));
    }
    expect(textOf(await call("items_list", {})).split("\n")).toHaveLength(ITEMS_LIST_MAX + 1);
    const invalid = await call("items_list", { status: ["nope"] });
    expect(invalid.isError).toBe(true);
    expect(textOf(invalid)).toMatch(/^Invalid items_list input: /);
  });

  it("records a receipt only for an authorized item the bot posted, with the destination's id", async () => {
    const { repos, call } = setup();
    await repos.marketingItems.create(item());
    await repos.marketingItems.create(
      item({ id: "page", channel: "site", kind: "fix", path: "handoff" }),
    );
    await repos.marketingItems.create(item({ id: "waiting", status: "waiting", path: "handoff" }));
    const refused = await call(
      "item_update",
      { id: "item-1", version: 1, status: "published" },
      false,
    );
    expect(refused).toEqual({
      parts: [{ type: "text", text: "Unknown tool: item_update" }],
      isError: true,
    });
    const missing = await call("item_update", { id: "nope", version: 1, status: "published" });
    expect(textOf(missing)).toBe("Item not found.");
    const stale = await call("item_update", { id: "item-1", version: 2, status: "published" });
    expect(textOf(stale)).toBe(
      "The item changed since you listed it. Call items_list, then try again.",
    );
    const notOurs = await call("item_update", { id: "waiting", version: 1, status: "published" });
    expect(textOf(notOurs)).toBe(
      "Only an authorized or delivering item can be updated; this one is waiting.",
    );
    // An adapter's item takes its receipt from the provider: the model can neither
    // forge one nor end a delivery in progress.
    await repos.marketingItems.create(
      item({ id: "api", path: "api", destinationId: "conn-1:account", status: "delivering" }),
    );
    for (const status of ["published", "failed", "skipped"] as const) {
      const adapterOwned = await call("item_update", {
        id: "api",
        version: 1,
        status,
        remoteId: "1234567890",
      });
      expect(adapterOwned.isError).toBe(true);
      expect(textOf(adapterOwned)).toBe(
        "An adapter delivers this item; the receipt comes from the provider.",
      );
    }
    expect(await repos.marketingItems.findById("api")).toMatchObject({
      status: "delivering",
      version: 1,
    });
    const noId = await call("item_update", { id: "item-1", version: 1, status: "published" });
    expect(noId.isError).toBe(true);
    expect(textOf(noId)).toContain("needs the destination's id in remoteId");
    const badId = await call("item_update", {
      id: "item-1",
      version: 1,
      status: "published",
      remoteId: "not-a-status-id",
    });
    expect(badId.isError).toBe(true);
    const urlOnX = await call("item_update", {
      id: "item-1",
      version: 1,
      status: "published",
      url: "https://example.com/",
    });
    expect(textOf(urlOnX)).toBe("Only site and cms items take a url; give remoteId instead.");
    expect(await repos.marketingItems.findById("item-1")).toMatchObject({
      status: "authorized",
      version: 1,
    });
    const posted = await call("item_update", {
      id: "item-1",
      version: 1,
      status: "published",
      remoteId: "1234567890",
    });
    expect(textOf(posted)).toBe("Item item-1 is now published (version 2).");
    expect(await repos.marketingItems.findById("item-1")).toMatchObject({
      status: "published",
      remoteId: "1234567890",
      publishedAt: NOW,
      version: 2,
    });
    const pageNoUrl = await call("item_update", { id: "page", version: 1, status: "published" });
    expect(textOf(pageNoUrl)).toBe("A published site or cms item needs its url.");
    const pagePosted = await call("item_update", {
      id: "page",
      version: 1,
      status: "published",
      url: "https://example.com/pricing",
    });
    expect(pagePosted.isError).toBeUndefined();
    expect(await repos.marketingItems.findById("page")).toMatchObject({
      status: "published",
      url: "https://example.com/pricing",
    });
  });

  it("marks failures and skips, echoing the note without storing it", async () => {
    const { repos, call } = setup();
    await repos.marketingItems.create(item());
    await repos.marketingItems.create(item({ id: "d", status: "delivering" }));
    const failed = await call("item_update", {
      id: "item-1",
      version: 1,
      status: "failed",
      note: "The subreddit requires more karma.",
    });
    expect(textOf(failed)).toBe(
      "Item item-1 is now failed (version 2). Noted: The subreddit requires more karma.",
    );
    const stored = await repos.marketingItems.findById("item-1");
    expect(stored).toMatchObject({ status: "failed", version: 2 });
    expect(JSON.stringify(stored)).not.toContain("karma");
    // Delivering means a post is under way: it ends published or failed, never skipped.
    const skipped = await call("item_update", { id: "d", version: 1, status: "skipped" });
    expect(skipped).toEqual({
      parts: [{ type: "text", text: "A delivering item cannot become skipped." }],
      isError: true,
    });
    const failedDelivery = await call("item_update", { id: "d", version: 1, status: "failed" });
    expect(textOf(failedDelivery)).toBe("Item d is now failed (version 2).");
  });

  it("queues a site snapshot for the bot when a queue runs", async () => {
    const enqueued: unknown[] = [];
    const queue: SiteSnapshotQueue = {
      async enqueue(name, payload) {
        enqueued.push([name, payload]);
      },
    };
    const offline = setup(null);
    const unavailable = await offline.call("site_snapshot", { url: "https://example.com/" });
    expect(unavailable).toEqual({
      parts: [{ type: "text", text: "Site snapshots are unavailable right now." }],
      isError: true,
    });
    const { call } = setup(queue);
    expect(textOf(await call("site_snapshot", { url: " https://example.com/ " }))).toBe(
      "Queued. The Site snapshot page updates when the crawl finishes.",
    );
    // The measured reads ride along with the crawl.
    expect(enqueued).toEqual([
      ["site.snapshot", { botId: "bot", url: "https://example.com/" }],
      ["analytics.pull", { botId: "bot" }],
      ["cwv.pull", { botId: "bot", url: "https://example.com/" }],
    ]);
    // The crawl's own policy, applied up front: no other schemes, no private or local hosts.
    for (const url of [
      "ftp://example.com/",
      "http://localhost/",
      "https://10.0.0.1/",
      "https://169.254.169.254/latest/meta-data/",
      "https://example.com:8080/",
    ]) {
      const refused = await call("site_snapshot", { url });
      expect(refused).toEqual({
        parts: [{ type: "text", text: "Only public http(s) sites." }],
        isError: true,
      });
    }
    const invalid = await call("site_snapshot", { url: "not a url" });
    expect(invalid.isError).toBe(true);
    expect(textOf(invalid)).toMatch(/^Invalid site_snapshot input: /);
    expect(enqueued).toHaveLength(3);
  });
});

describe("publish_draft", () => {
  const BLOG = destinationId("conn-1", "blog");
  const DAY = 86_400_000;
  const cmo = { id: "bot", userId: "owner", templateSpaceId: "space" };

  async function grantSetup(options: { cap?: number; grant?: boolean; connected?: boolean } = {}) {
    const repos = createMemoryRepos();
    const { teamId } = await seedEntitlement(repos, "owner");
    await repos.bots.create({
      id: "bot",
      userId: "owner",
      name: "CMO",
      description: "",
      character: "hush",
      templateId: "cmo",
      templateSpaceId: "space",
      templateSetup: "ready",
      createdAt: NOW,
    });
    if (options.connected !== false) {
      await seedConnection(repos, createMemoryVault(), NOW, {
        botId: "bot",
        userId: "owner",
        destinations: [{ target: "blog", kind: "cms", name: "Fake blog" }],
      });
    }
    if (options.grant !== false) {
      await repos.standingGrants.create({
        id: "grant-1",
        botId: "bot",
        scope: "cms_drafts",
        destinationId: BLOG,
        cap: options.cap ?? 2,
        expiresAt: new Date(NOW.getTime() + DAY),
        createdAt: NOW,
        revokedAt: null,
      });
    }
    // An article is its own page under its Space's Media.
    const page = async (id: string, spaceId = "space", revision = 1) =>
      repos.pages.create({
        id,
        teamId,
        spaceId,
        parentId: cmoPageId(spaceId, "media"),
        title: `Article ${id}`,
        body: `Body of ${id}.`,
        position: 0,
        revision,
        updatedBy: "bot",
        createdAt: NOW,
        updatedAt: NOW,
      });
    const queue = createRecordingQueue();
    const deps = { repos, now: () => NOW, jobs: queue, locks: createBotLocks() };
    const call = (input: unknown, drafts = true) =>
      executeItemTool(deps, cmo, "publish_draft", input, { update: false, drafts });
    return { repos, deps, queue, page, call };
  }

  it("queues the page as a draft item under the grant, once per page revision", async () => {
    const t = await grantSetup();
    await t.page("a1");
    expect(await draftGrantDestinations(t.deps, "bot")).toMatchObject([
      { grant: { id: "grant-1" }, name: "Fake blog" },
    ]);
    const id = marketingItemId("bot", `grant:${BLOG}`, "a1:1");
    expect(textOf(await t.call({ pageId: "a1" }))).toBe(
      `Queued as a draft: item ${id} (version 1).`,
    );
    expect(await t.repos.marketingItems.findById(id)).toMatchObject({
      kind: "article",
      channel: "cms",
      status: "authorized",
      path: "api",
      destinationId: BLOG,
      // The grant it went out under: its use, and why delivery makes a draft.
      grantId: "grant-1",
      title: "Article a1",
      body: "Body of a1.",
      bodyHash: marketingBodyHash("Body of a1."),
      pageId: "a1",
      revision: 1,
    });
    expect(await t.repos.marketingItems.findById(id)).not.toHaveProperty("blockId");
    expect(t.queue.jobs).toEqual([
      { name: "publish.deliver", payload: { botId: "bot", itemId: id } },
    ]);
    expect(textOf(await t.call({ pageId: "a1", title: "Renamed" }))).toBe(
      `Already sent: item ${id} is authorized (version 1).`,
    );
    expect(t.queue.jobs).toHaveLength(1);
  });

  it("stops at the grant's daily cap, counting only grant items", async () => {
    const t = await grantSetup({ cap: 2 });
    for (const id of ["a1", "a2", "a3"]) await t.page(id);
    await t.repos.marketingItems.create(
      item({
        id: "card",
        status: "authorized",
        path: "api",
        destinationId: BLOG,
        blockId: "card",
        createdAt: NOW,
      }),
    );
    // A Feed approval at the destination takes no slot either.
    await t.repos.marketingItems.create(
      item({
        id: "feed",
        status: "authorized",
        path: "api",
        destinationId: BLOG,
        approvedAt: NOW,
        createdAt: NOW,
      }),
    );
    expect((await t.call({ pageId: "a1" })).isError).toBeUndefined();
    expect((await t.call({ pageId: "a2" })).isError).toBeUndefined();
    const capped = await t.call({ pageId: "a3" });
    expect(capped).toEqual({
      parts: [{ type: "text", text: "The grant's daily cap of 2 is reached. Try again tomorrow." }],
      isError: true,
    });
    expect(t.queue.jobs).toHaveLength(2);
  });

  it("refuses without a grant, outside the Space, for an unknown destination, and when not offered", async () => {
    const none = await grantSetup({ grant: false });
    await none.page("a1");
    expect(textOf(await none.call({ pageId: "a1" }))).toBe(
      "Your owner has not granted drafts anywhere.",
    );
    const t = await grantSetup();
    await t.page("a1");
    await t.page("elsewhere", "other-space");
    expect(textOf(await t.call({ pageId: "elsewhere" }))).toBe(
      "That page is not in your Space. Save the article there first.",
    );
    expect(textOf(await t.call({ pageId: "missing" }))).toBe(
      "That page is not in your Space. Save the article there first.",
    );
    expect(textOf(await t.call({ pageId: "a1", destinationId: "conn-1:other" }))).toBe(
      "No standing grant covers that destination.",
    );
    expect(textOf(await t.call({ pageId: "a1" }, false))).toBe("Unknown tool: publish_draft");
    expect(textOf(await t.call({}))).toMatch(/^Invalid publish_draft input: /);
    expect(t.queue.jobs).toEqual([]);
    // A grant whose connection is gone names nothing, so the tool has nowhere to go.
    const gone = await grantSetup({ connected: false });
    await gone.page("a1");
    expect(await draftGrantDestinations(gone.deps, "bot")).toEqual([]);
    expect(textOf(await gone.call({ pageId: "a1" }))).toBe(
      "Your owner has not granted drafts anywhere.",
    );
  });
});

describe("propose_post and propose_article", () => {
  const SOCIAL = destinationId("conn-1", "account");
  const BLOG = destinationId("conn-1", "blog");
  const cmo = { id: "bot", userId: "owner", templateSpaceId: "space" };
  const DAY_KEY = "2026-10-11";

  async function proposeSetup(
    options: { connections?: "none" | "one" | "two"; review?: ProposeOptions["review"] } = {},
  ) {
    const repos = createMemoryRepos();
    const { teamId } = await seedEntitlement(repos, "owner");
    await repos.bots.create({
      id: "bot",
      userId: "owner",
      name: "CMO",
      description: "",
      character: "hush",
      templateId: "cmo",
      templateSpaceId: "space",
      templateSetup: "ready",
      createdAt: NOW,
    });
    const vault = createMemoryVault();
    if (options.connections !== "none") {
      await seedConnection(repos, vault, NOW, { botId: "bot", userId: "owner" });
    }
    if (options.connections === "two") {
      await seedConnection(repos, vault, NOW, {
        id: "conn-2",
        botId: "bot",
        userId: "owner",
        destinations: [{ target: "account", kind: "social", name: "Second account" }],
      });
    }
    const clock = { now: NOW };
    const queue = createRecordingQueue();
    const deps = { repos, now: () => clock.now, jobs: queue, locks: createBotLocks() };
    const call = (
      name: "propose_post" | "propose_article",
      input: unknown,
      extra: Partial<ItemToolOptions> = {},
    ) =>
      executeItemTool(deps, cmo, name, input, {
        propose: true,
        timeZone: "UTC",
        ...(options.review ? { review: options.review } : {}),
        ...extra,
      });
    const page = async (id: string, body: string, revision = 1) => {
      const stored = {
        id,
        teamId,
        spaceId: "space",
        // An article is its own page under the Space's Media.
        parentId: cmoPageId("space", "media"),
        title: `Article ${id}`,
        body,
        position: 0,
        revision,
        updatedBy: "bot" as const,
        createdAt: NOW,
        updatedAt: NOW,
      };
      await repos.pages.create(stored);
      return stored;
    };
    return { repos, deps, clock, queue, call, page };
  }

  const xPost = (body: string, over: Record<string, unknown> = {}) => ({
    channel: "x",
    kind: "post",
    title: "Launch note",
    body,
    ...over,
  });
  const idFor = (channel: string, body: string, day = DAY_KEY) =>
    marketingItemId("bot", `propose:${channel}:${day}`, marketingBodyHash(body));

  it("are offered only where the run proposes, after the other ledger tools", async () => {
    expect(itemToolDefs({ update: false, drafts: true, propose: true }).map((d) => d.name)).toEqual(
      ["items_list", "site_snapshot", "publish_draft", "propose_post", "propose_article"],
    );
    expect(itemToolDefs({ update: true }).map((d) => d.name)).not.toContain("propose_post");
    const t = await proposeSetup();
    expect(textOf(await t.call("propose_post", xPost("Hi."), { propose: false }))).toBe(
      "Unknown tool: propose_post",
    );
    expect(textOf(await t.call("propose_article", { pageId: "a1" }, { propose: false }))).toBe(
      "Unknown tool: propose_article",
    );
  });

  it("proposes an X post to the one connected account, waiting for the owner's tap", async () => {
    const t = await proposeSetup();
    const body = "Tide tables you can read at a glance.";
    const id = idFor("x", body);
    expect(textOf(await t.call("propose_post", xPost(body)))).toBe(
      `Proposed ${id}; it waits for your owner in the Feed.`,
    );
    const stored = await t.repos.marketingItems.findById(id);
    expect(stored).toMatchObject({
      kind: "post",
      channel: "x",
      status: "proposed",
      path: "api",
      destinationId: SOCIAL,
      title: "Launch note",
      body,
      bodyHash: marketingBodyHash(body),
      proposedHash: marketingBodyHash(body),
    });
    expect(stored).not.toHaveProperty("blockId");
    expect(stored).not.toHaveProperty("grantId");
    expect(stored).not.toHaveProperty("approvedAt");
    // Nothing is queued: it waits for a tap.
    expect(t.queue.jobs).toEqual([]);
    // The same body on the same local day is the same proposal.
    expect(textOf(await t.call("propose_post", xPost(body)))).toBe(`Already proposed: ${id}.`);
    // LinkedIn goes to the same fake account, at its scheduled time.
    const li = "A longer founder note about reading tides in the morning.";
    await t.call("propose_post", {
      ...xPost(li),
      channel: "linkedin",
      scheduledFor: "2026-10-12T10:30:00.000Z",
    });
    expect(await t.repos.marketingItems.findById(idFor("linkedin", li))).toMatchObject({
      status: "proposed",
      destinationId: SOCIAL,
      scheduledFor: new Date("2026-10-12T10:30:00.000Z"),
    });
  });

  it("takes a time only ahead and within the proposal's life: 3 days a post, 7 an article", async () => {
    const t = await proposeSetup();
    const DAY = 86_400_000;
    const at = (ms: number) => new Date(NOW.getTime() + ms).toISOString();
    const post = (scheduledFor: string) =>
      t.call("propose_post", xPost("Slack water at noon.", { scheduledFor }));
    for (const scheduledFor of [at(0), at(-60_000), at(3 * DAY + 1)]) {
      const refused = await post(scheduledFor);
      expect(refused.isError).toBe(true);
      expect(textOf(refused)).toBe("Pick a time within the next 3 days.");
    }
    expect(await t.repos.marketingItems.listByBot("bot")).toEqual([]);
    expect((await post(at(3 * DAY))).isError).toBeUndefined();
    await t.page("a1", "# Tides\n\nAn article about reading the tides.");
    const late = await t.call("propose_article", { pageId: "a1", scheduledFor: at(7 * DAY + 1) });
    expect(late.isError).toBe(true);
    expect(textOf(late)).toBe("Pick a time within the next 7 days.");
    expect(textOf(await t.call("propose_article", { pageId: "a1", scheduledFor: at(-1) }))).toBe(
      "Pick a time within the next 7 days.",
    );
    expect(
      (await t.call("propose_article", { pageId: "a1", scheduledFor: at(7 * DAY) })).isError,
    ).toBeUndefined();
  });

  it("hands a post to the owner without an account, and asks which one when there are two", async () => {
    const none = await proposeSetup({ connections: "none" });
    const body = "Low tide at six; plan the walk.";
    expect(textOf(await none.call("propose_post", xPost(body)))).toBe(
      `Ready for your owner to post: ${idFor("x", body)}.`,
    );
    expect(await none.repos.marketingItems.findById(idFor("x", body))).toMatchObject({
      status: "waiting",
      path: "handoff",
    });
    const two = await proposeSetup({ connections: "two" });
    const asked = await two.call("propose_post", xPost(body));
    expect(asked.isError).toBe(true);
    expect(textOf(asked)).toBe(
      `Name the account: Fake account (${SOCIAL}), Second account (${destinationId("conn-2", "account")}).`,
    );
    expect(
      textOf(await two.call("propose_post", xPost(body, { destinationId: "conn-9:x" }))),
    ).toMatch(/^Name the account: /);
    const named = await two.call(
      "propose_post",
      xPost(body, { destinationId: destinationId("conn-2", "account") }),
    );
    expect(named.isError).toBeUndefined();
    expect(await two.repos.marketingItems.findById(idFor("x", body))).toMatchObject({
      destinationId: destinationId("conn-2", "account"),
    });
  });

  it("holds each channel to its kinds and Reddit to its community, rule and thread", async () => {
    const t = await proposeSetup();
    expect(textOf(await t.call("propose_post", xPost("A reply.", { kind: "reply" })))).toBe(
      'On X propose posts only: kind "post".',
    );
    expect(textOf(await t.call("propose_post", xPost("Hi.", { community: "r/SaaS" })))).toBe(
      "community, rule and inReplyTo are for Reddit only.",
    );
    const reddit = (over: Record<string, unknown>) =>
      t.call("propose_post", {
        channel: "reddit",
        kind: "comment",
        title: "Useful answer",
        body: "Tide apps vary; check the datum first. I work on Example Co.",
        community: "r/sailing",
        rule: "Self-promotion only in the weekly thread.",
        inReplyTo: "abc123",
        ...over,
      });
    const needs =
      'A Reddit item needs community ("r/<name>") and rule (the subreddit\'s self-promotion rule, quoted).';
    expect(textOf(await reddit({ community: undefined }))).toBe(needs);
    expect(textOf(await reddit({ rule: undefined }))).toBe(needs);
    expect((await reddit({ community: "sailing" })).isError).toBe(true);
    const thread =
      "A Reddit comment needs inReplyTo: the thread id from its link, <post> or <post>/<comment>.";
    expect(textOf(await reddit({ inReplyTo: undefined }))).toBe(thread);
    expect(textOf(await reddit({ inReplyTo: "not a thread" }))).toBe(thread);
    expect(textOf(await reddit({ kind: "post", title: "Show and tell" }))).toBe(
      "A new Reddit post answers no thread: leave inReplyTo out, or propose a comment.",
    );
    expect(await t.repos.marketingItems.listByBot("bot")).toEqual([]);
    // A pasted link is read for its ids; Reddit always waits for the owner's hands.
    const posted = await reddit({
      inReplyTo: "https://www.reddit.com/r/sailing/comments/abc123/tides/def456/",
    });
    expect(textOf(posted)).toMatch(/^Ready for your owner to post: [0-9a-f]{64}\.$/);
    const [row] = await t.repos.marketingItems.listByBot("bot");
    expect(row).toMatchObject({
      channel: "reddit",
      kind: "comment",
      status: "waiting",
      path: "handoff",
      community: "r/sailing",
      rule: "Self-promotion only in the weekly thread.",
      inReplyTo: "abc123/def456",
    });
    expect(row).not.toHaveProperty("destinationId");
  });

  it("keeps to the day's limits in the owner's local day: X 3, Reddit 1 per subreddit", async () => {
    const t = await proposeSetup();
    const bodies = [
      "Morning tides on the north coast.",
      "Why datum matters for small boats.",
      "Three apps compared for harbour charts.",
      "A fourth idea for today.",
    ];
    for (const body of bodies.slice(0, 3)) {
      expect((await t.call("propose_post", xPost(body))).isError).toBeUndefined();
    }
    const capped = await t.call("propose_post", xPost(bodies[3]!));
    expect(capped).toEqual({
      parts: [
        {
          type: "text",
          text: "Today's limit for X is reached (3). Propose nothing more on X today.",
        },
      ],
      isError: true,
    });
    // The owner sends one of the three; two still wait.
    const [sent] = await t.repos.marketingItems.listByBot("bot");
    await t.repos.marketingItems.update({ ...sent!, status: "authorized", approvedAt: NOW });
    // 22:00 in New York is still the owner's 2026-10-11, though UTC has moved on.
    t.clock.now = new Date("2026-10-12T02:00:00.000Z");
    const newYork = { timeZone: "America/New_York" };
    expect(textOf(await t.call("propose_post", xPost(bodies[3]!), newYork))).toBe(
      "Today's limit for X is reached (3). Propose nothing more on X today.",
    );
    // Their new day opens it again.
    t.clock.now = new Date("2026-10-12T04:00:00.000Z");
    expect((await t.call("propose_post", xPost(bodies[3]!), newYork)).isError).toBeUndefined();
    // Reddit: at most one per subreddit a day.
    const reddit = (community: string, body: string) =>
      t.call("propose_post", {
        channel: "reddit",
        kind: "post",
        title: "Question",
        body,
        community,
        rule: "Be kind.",
      });
    expect((await reddit("r/sailing", "How do you read tide tables?")).isError).toBeUndefined();
    expect(textOf(await reddit("r/sailing", "Which harbour app do you trust?"))).toBe(
      "Today's limit for r/sailing is reached (1). Propose nothing more there today.",
    );
    expect((await reddit("r/boating", "Which harbour app do you trust?")).isError).toBeUndefined();
    expect(textOf(await reddit("r/kayaking", "Paddling at slack water, any tips?"))).toBe(
      "Today's limit for Reddit is reached (2). Propose nothing more on Reddit today.",
    );
  });

  it("refuses a body too close to a recent one on the channel", async () => {
    const t = await proposeSetup();
    const body = "Tide tables you can read at a glance, made for harbour masters.";
    await t.call("propose_post", xPost(body));
    t.clock.now = new Date("2026-10-20T09:00:00.000Z");
    expect(
      textOf(
        await t.call(
          "propose_post",
          xPost("Tide tables you can read at a glance, made for harbour masters!"),
        ),
      ),
    ).toBe("Too close to a post from 2026-10-11; say something new.");
    // Another channel, or a month later, is fine.
    expect(
      (await t.call("propose_post", { ...xPost(body), channel: "linkedin" })).isError,
    ).toBeUndefined();
    t.clock.now = new Date("2026-11-12T09:00:00.000Z");
    expect((await t.call("propose_post", xPost(`${body}!`))).isError).toBeUndefined();
    expect(bodySimilarity("a b c d", "a b c d")).toBe(1);
    expect(bodySimilarity("a b c d", "e f g h")).toBe(0);
    expect(bodySimilarity("A b, c!", "a B c")).toBe(1);
  });

  it("takes no more on a channel while three of its proposals wait, past their expiry aside", async () => {
    const t = await proposeSetup();
    const bodies = [
      "Morning tides on the north coast.",
      "Why datum matters for small boats.",
      "Three apps compared for harbour charts.",
    ];
    for (const body of bodies) await t.call("propose_post", xPost(body));
    // The next day is under its limit, but three still wait on the owner: code says no, not the prompt.
    t.clock.now = new Date("2026-10-12T09:00:00.000Z");
    const full = await t.call("propose_post", xPost("Slack water explained in one chart."));
    expect(full).toEqual({
      parts: [
        {
          type: "text",
          text: "X is full: 3 wait for your owner. Propose nothing more on X until they decide.",
        },
      ],
      isError: true,
    });
    // Once one is decided, the channel opens.
    const [first] = await t.repos.marketingItems.listByBot("bot");
    await t.repos.marketingItems.update({ ...first!, status: "skipped" });
    expect(
      (await t.call("propose_post", xPost("Slack water explained in one chart."))).isError,
    ).toBeUndefined();
    // Posts expire after three days: the two left from the first day hold nothing back now.
    t.clock.now = new Date("2026-10-14T13:00:00.000Z");
    expect(
      (await t.call("propose_post", xPost("Spring tides and what they mean for moorings.")))
        .isError,
    ).toBeUndefined();
    expect(
      waitingProposals(await t.repos.marketingItems.listByBot("bot"), "x", t.clock.now),
    ).toHaveLength(2);
  });

  it("sends the copy through the run's review and returns its reasons", async () => {
    const seen: PublishCard[] = [];
    const t = await proposeSetup({
      review: async (card) => {
        seen.push(card);
        return card.items[0]?.body.includes("best")
          ? { ok: false, error: 'Fix the copy, then propose it again:\n- p1: says "best".' }
          : { ok: true, sure: false };
      },
    });
    const refused = await t.call("propose_post", xPost("The best tide app."));
    expect(refused).toEqual({
      parts: [{ type: "text", text: 'Fix the copy, then propose it again:\n- p1: says "best".' }],
      isError: true,
    });
    expect(await t.repos.marketingItems.listByBot("bot")).toEqual([]);
    expect(seen[0]).toEqual({
      type: "publish",
      objective: "Launch note",
      items: [
        {
          id: "p1",
          kind: "post",
          channel: "x",
          title: "Launch note",
          body: "The best tide app.",
          path: "api",
        },
      ],
    });
    expect((await t.call("propose_post", xPost("A calm tide app."))).isError).toBeUndefined();
  });

  it("propose_article binds the page's revision, follows it, and keeps one a day", async () => {
    const t = await proposeSetup();
    const page = await t.page("a1", "# Reading tides\n\nA long article body.");
    const id = marketingItemId("bot", "propose:cms", "a1:1");
    expect(textOf(await t.call("propose_article", { pageId: "a1" }))).toBe(
      `Proposed ${id}; it waits for your owner in the Feed.`,
    );
    expect(await t.repos.marketingItems.findById(id)).toMatchObject({
      kind: "article",
      channel: "cms",
      status: "proposed",
      path: "api",
      destinationId: BLOG,
      title: "Article a1",
      body: page.body,
      pageId: "a1",
      revision: 1,
      bodyHash: marketingBodyHash(page.body),
      proposedHash: marketingBodyHash(page.body),
    });
    expect(textOf(await t.call("propose_article", { pageId: "a1" }))).toBe(
      `Already proposed: ${id}.`,
    );
    // A later revision of the same page: the open proposal follows it already.
    await t.repos.pages.update({ ...page, body: "# Reading tides\n\nRevised.", revision: 2 }, 1);
    expect(textOf(await t.call("propose_article", { pageId: "a1" }))).toBe(
      `Already proposed: ${id}.`,
    );
    await t.page("a2", "A second article about something else entirely.");
    expect(textOf(await t.call("propose_article", { pageId: "a2" }))).toBe(
      "Today's limit for articles is reached (1). Propose no more articles today.",
    );
    expect(textOf(await t.call("propose_article", { pageId: "missing" }))).toBe(
      "That page is not in your Space. Save the article there first.",
    );
    expect(t.queue.jobs).toEqual([]);
  });

  it("propose_article never sends a page twice, and holds one article waiting at a time", async () => {
    const t = await proposeSetup();
    const page = await t.page(
      "a1",
      "# Reading tides\n\nA long article body about tides and datums.",
    );
    const id = marketingItemId("bot", "propose:cms", "a1:1");
    await t.call("propose_article", { pageId: "a1" });
    // The owner publishes it; the bot then revises the page and proposes it again days later.
    const stored = (await t.repos.marketingItems.findById(id))!;
    await t.repos.marketingItems.update({ ...stored, status: "published", publishedAt: NOW });
    await t.repos.pages.update(
      { ...page, body: "# Reading tides\n\nAn entirely rewritten piece on charts.", revision: 2 },
      1,
    );
    t.clock.now = new Date("2026-10-13T09:00:00.000Z");
    expect(textOf(await t.call("propose_article", { pageId: "a1" }))).toBe(
      `Already sent: item ${id} is published.`,
    );
    expect(await t.repos.marketingItems.listByBot("bot")).toHaveLength(1);
    const b1 = await t.page("b1", "Harbour charts compared for weekend sailors.");
    await t.call("propose_article", { pageId: "b1" });
    const b1Id = marketingItemId("bot", "propose:cms", "b1:1");
    expect(await t.repos.marketingItems.findById(b1Id)).toMatchObject({ status: "proposed" });
    // A second page waits behind the first, on a later day.
    await t.page("c1", "A note on reading tidal streams near headlands.");
    t.clock.now = new Date("2026-10-14T09:00:00.000Z");
    expect(textOf(await t.call("propose_article", { pageId: "c1" }))).toBe(
      "An article already waits for your owner. Propose no more articles until they decide.",
    );
    // The owner passes on it; the same page, barely changed, is too close to come back.
    const b1Row = (await t.repos.marketingItems.findById(b1Id))!;
    await t.repos.marketingItems.update({ ...b1Row, status: "skipped" });
    await t.repos.pages.update(
      { ...b1, body: "Harbour charts compared for weekend sailors!", revision: 2 },
      1,
    );
    t.clock.now = new Date("2026-10-15T09:00:00.000Z");
    expect(textOf(await t.call("propose_article", { pageId: "b1" }))).toBe(
      "Too close to a post from 2026-10-13; say something new.",
    );
    expect((await t.call("propose_article", { pageId: "c1" })).isError).toBeUndefined();
  });

  it("propose_article hands off without a CMS", async () => {
    const t = await proposeSetup({ connections: "none" });
    await t.page("a1", "Body.");
    const id = marketingItemId("bot", "propose:cms", "a1:1");
    expect(textOf(await t.call("propose_article", { pageId: "a1", title: "Tides" }))).toBe(
      `Ready for your owner to post: ${id}.`,
    );
    expect(await t.repos.marketingItems.findById(id)).toMatchObject({
      status: "waiting",
      path: "handoff",
      title: "Tides",
    });
  });

  it("proposeItem is the one admission path: a new row, the row that stands, or the reason", async () => {
    const t = await proposeSetup();
    const options = { timeZone: "UTC" };
    const body = "Slack water tables for Example Co sailors.";
    const post = { channel: "x", kind: "post", title: "Launch note", body } as const;
    const created = await proposeItem(t.deps, cmo, post, options);
    expect(created).toMatchObject({
      ok: true,
      existing: false,
      item: { id: idFor("x", body), status: "proposed", path: "api", destinationId: SOCIAL },
    });
    expect(await t.repos.marketingItems.findById(idFor("x", body))).toEqual(
      created.ok ? created.item : null,
    );
    const again = await proposeItem(t.deps, cmo, post, options);
    expect(again).toMatchObject({ ok: true, existing: "proposed", item: { id: idFor("x", body) } });
    // Refusals are results with the model's words; nothing is created for them.
    expect(await proposeItem(t.deps, cmo, { ...post, kind: "reply" }, options)).toEqual({
      ok: false,
      error: 'On X propose posts only: kind "post".',
    });
    expect(await proposeItem(t.deps, cmo, { channel: "cms", pageId: "missing" }, options)).toEqual({
      ok: false,
      error: "That page is not in your Space. Save the article there first.",
    });
    // An article's page that already went out resolves to that row.
    const page = await t.page("a1", "# Reading tides\n\nA long article body.");
    const article = await proposeItem(t.deps, cmo, { channel: "cms", pageId: "a1" }, options);
    expect(article).toMatchObject({
      ok: true,
      existing: false,
      item: { pageId: "a1", revision: 1 },
    });
    const row = (await t.repos.marketingItems.findById(article.ok ? article.item.id : ""))!;
    await t.repos.marketingItems.update({ ...row, status: "published", publishedAt: NOW });
    await t.repos.pages.update({ ...page, body: "# Reading tides\n\nRewritten.", revision: 2 }, 1);
    expect(await proposeItem(t.deps, cmo, { channel: "cms", pageId: "a1" }, options)).toMatchObject(
      { ok: true, existing: "sent", item: { id: row.id, status: "published" } },
    );
    expect(await t.repos.marketingItems.listByBot("bot")).toHaveLength(2);
    expect(t.queue.jobs).toEqual([]);
  });
});

describe("article pages in a product Space", () => {
  const BLOG = destinationId("conn-1", "blog");
  const NOT_UNDER_MEDIA = "Save the article as its own page under Media first.";

  async function product() {
    const repos = createMemoryRepos();
    const { teamId } = await seedEntitlement(repos, "owner");
    const locks = createBotLocks();
    const deps = { repos, now: () => NOW, jobs: createRecordingQueue(), locks };
    const cmo = await createBot(deps, {
      userId: "owner",
      name: "CMO",
      templateId: "cmo",
      clientNonce: "example-cmo",
    });
    const spaceId = cmo.templateSpaceId!;
    await seedConnection(repos, createMemoryVault(), NOW, {
      botId: cmo.id,
      userId: "owner",
      destinations: [{ target: "blog", kind: "cms", name: "Fake blog" }],
    });
    await repos.standingGrants.create({
      id: "grant-1",
      botId: cmo.id,
      scope: "cms_drafts",
      destinationId: BLOG,
      cap: 5,
      expiresAt: new Date(NOW.getTime() + 86_400_000),
      createdAt: NOW,
      revokedAt: null,
    });
    let made = 0;
    const page = async (parentId: string | null, title = "Example article") => {
      made += 1;
      const stored = {
        id: `article-${made}`,
        teamId,
        spaceId,
        parentId,
        title,
        body: `Example article ${made}.`,
        position: 20 + made,
        revision: 1,
        updatedBy: "bot" as const,
        createdAt: NOW,
        updatedAt: NOW,
      };
      await repos.pages.create(stored);
      return stored;
    };
    const call = (name: "propose_article" | "publish_draft", pageId: string) =>
      executeItemTool(
        deps,
        cmo,
        name,
        { pageId },
        { propose: true, drafts: true, timeZone: "UTC" },
      );
    return { repos, cmo, spaceId, page, call };
  }

  it("refuses a page outside Media, Media itself and a section, before anything is created", async () => {
    const f = await product();
    const elsewhere = [
      cmoPageId(f.spaceId, "campaign"),
      cmoPageId(f.spaceId, "media"),
      cmoSectionId(f.spaceId, "content"),
      (await f.page(cmoPageId(f.spaceId, "campaign"))).id,
      (await f.page(null, "Owner notes")).id,
    ];
    for (const pageId of elsewhere) {
      for (const name of ["propose_article", "publish_draft"] as const) {
        const refused = await f.call(name, pageId);
        expect(refused).toMatchObject({ isError: true });
        expect(textOf(refused)).toBe(NOT_UNDER_MEDIA);
      }
    }
    expect(await f.repos.marketingItems.listByBot(f.cmo.id, {}, 50)).toEqual([]);
  });

  it("takes a page under Media, at any depth", async () => {
    const f = await product();
    const article = await f.page(cmoPageId(f.spaceId, "media"));
    expect(textOf(await f.call("propose_article", article.id))).toMatch(/^Proposed/);
    const part = await f.page(article.id, "Example part");
    expect(textOf(await f.call("publish_draft", part.id))).toMatch(/^Queued as a draft/);
  });

  it("holds the CMO's own Space to Media even when nothing in it marks the structure", async () => {
    const f = await product();
    // An older Space whose owner deleted every page the template made: no id marks it as a
    // product Space, yet it is the CMO's own, so its article pages still belong under Media.
    const team = (await f.repos.teams.findByOwnerId("owner"))!;
    const made = await f.repos.pages.listBySpace(team.id, f.spaceId);
    await f.repos.pages.deleteMany(
      team.id,
      made.map((entry) => entry.id),
    );
    const loose = await f.page(null, "Owner notes");
    for (const name of ["propose_article", "publish_draft"] as const) {
      const refused = await f.call(name, loose.id);
      expect(textOf(refused)).toBe(NOT_UNDER_MEDIA);
    }
    expect(await f.repos.marketingItems.listByBot(f.cmo.id, {}, 50)).toEqual([]);
    // Checking it put the Space back in its structure.
    expect((await f.repos.pages.findById(team.id, cmoPageId(f.spaceId, "media")))?.parentId).toBe(
      cmoSectionId(f.spaceId, "content"),
    );
  });

  it("files a root article page under Media first, then takes it", async () => {
    const f = await product();
    const article = await f.page(null, "Articles/Example guide");
    const proposed = await f.call("propose_article", article.id);
    expect(proposed.isError).not.toBe(true);
    expect((await f.repos.pages.findById(article.teamId, article.id))?.parentId).toBe(
      cmoPageId(f.spaceId, "media"),
    );
  });
});

describe("plan_review", () => {
  // Monday 12 October 2026: last week is 5 to 11 October.
  const MONDAY = new Date("2026-10-12T07:00:00.000Z");
  const DAY = 86_400_000;

  async function review() {
    const repos = createMemoryRepos();
    await seedEntitlement(repos, "owner");
    const clock = { now: MONDAY };
    const deps = {
      repos,
      now: () => clock.now,
      jobs: createRecordingQueue(),
      locks: createBotLocks(),
    };
    const cmo = await createBot(deps, {
      userId: "owner",
      name: "CMO",
      templateId: "cmo",
      clientNonce: "example-cmo",
    });
    const call = (input: unknown, planReview = true) =>
      executeItemTool(deps, cmo, "plan_review", input, { planReview, timeZone: "UTC" });
    const page = async (role: CmoRole) => (await findCmoPage(deps, cmo.id, role)) as Page;
    const skillOff = async (skillId: "x" | "linkedin") => {
      const skill = (await repos.skills.find(cmo.id, skillId))!;
      await repos.skills.update({ ...skill, enabled: false });
    };
    return { repos, clock, cmo, call, page, skillOff };
  }

  const input = (over: Record<string, unknown> = {}) => ({
    learned: "Questions draw replies.",
    experiment: null,
    cadence: { x: 14 },
    topics: ["setup in 5 minutes"],
    ...over,
  });

  it("is offered only where the run says the review is due, after the other tools", async () => {
    expect(
      itemToolDefs({ update: false, propose: true, planReview: true }).map((def) => def.name),
    ).toEqual(["items_list", "site_snapshot", "propose_post", "propose_article", "plan_review"]);
    expect(itemToolDefs({ update: false, propose: true }).map((def) => def.name)).not.toContain(
      "plan_review",
    );
    expect(isItemToolName("plan_review")).toBe(true);
    const t = await review();
    expect(textOf(await t.call(input(), false))).toBe("Unknown tool: plan_review");
    const invalid = await t.call(input({ topics: [] }));
    expect(invalid.isError).toBe(true);
    expect(textOf(invalid)).toMatch(/^Invalid plan_review input: /);
    expect((await t.call(input({ cadence: { x: 36 } }))).isError).toBe(true);
    expect(await t.repos.marketingAutopilot.find(t.cmo.id)).toBeNull();
  });

  it("refuses a channel outside the owner's plan, a number past their limits, and an experiment without X", async () => {
    const t = await review();
    expect(textOf(await t.call(input({ cadence: { x: 22 } })))).toBe(
      "X takes at most 21 a week within your owner's limits.",
    );
    expect(textOf(await t.call(input({ cadence: { cms: 4 } })))).toBe(
      "Articles takes at most 3 a week within your owner's limits.",
    );
    expect(
      textOf(await t.call(input({ cadence: { x: 3 }, experiment: { change: "Ask a question" } }))),
    ).toBe("An experiment needs X with at least 4 posts this week.");
    // Under the owner's autopilot, X takes no more than its mandate sends.
    await t.repos.standingGrants.create({
      id: "mandate-x",
      botId: t.cmo.id,
      scope: "x_posts",
      destinationId: destinationId("conn-1", "account"),
      cap: 2,
      holdMinutes: 120,
      minGapMinutes: 180,
      feeCapMillicents: 500_000,
      consentVersion: 1,
      expiresAt: new Date(MONDAY.getTime() + 30 * DAY),
      createdAt: MONDAY,
      revokedAt: null,
    });
    expect(textOf(await t.call(input({ cadence: { x: 15 } })))).toBe(
      "X takes at most 14 a week within your owner's limits.",
    );
    // The review never adds a channel: that is the owner's to do.
    await t.skillOff("linkedin");
    expect(textOf(await t.call(input({ cadence: { linkedin: 3 } })))).toBe(
      "LinkedIn isn't in your owner's plan; leave it out.",
    );
    await t.skillOff("x");
    expect(
      textOf(await t.call(input({ cadence: {}, experiment: { change: "Ask a question" } }))),
    ).toBe("An experiment needs X with at least 4 posts this week.");
    expect(await t.repos.marketingAutopilot.find(t.cmo.id)).toBeNull();
  });

  it("records the row, Results, Experiments and Campaign › This week, once a week", async () => {
    const t = await review();
    const consoles = (["log", "info", "warn", "error", "debug"] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation(() => {}),
    );
    const recorded = await t.call(
      input({
        experiment: { change: "Open each post with a question" },
        ownerAsk: "Turn on autopilot for articles.",
      }),
    );
    expect(textOf(recorded)).toBe("Recorded. Campaign › This week and Results are updated.");
    const row = await t.repos.marketingAutopilot.find(t.cmo.id);
    expect(row?.plan).toEqual({
      weekOf: "2026-10-12",
      cadence: { x: 14 },
      topics: ["setup in 5 minutes"],
      experiment: {
        channel: "x",
        change: "Open each post with a question",
        startsOn: "2026-10-12",
        endsOn: "2026-10-18",
      },
    });
    expect(row?.review).toMatchObject({
      weekOf: "2026-10-05",
      learned: "Questions draw replies.",
      ownerAsk: "Turn on autopilot for articles.",
    });
    expect((await t.page("results")).body).toContain(
      "### Week of 5 Oct\n- X: 0 out\n- LinkedIn: 0 out\n- Reddit: 0 posted by your owner\n- Articles: 0 out\n- Learned: Questions draw replies.",
    );
    expect((await t.page("experiments")).body).toContain(
      "## Running\n\n- Open each post with a question (X), 12–18 Oct\n",
    );
    expect((await t.page("campaign")).body).toContain(
      "## This week\n\nWeek of 12 Oct · set by the weekly review\n- X: 14 posts (you tap Post)\n- Topics: setup in 5 minutes\n- Experiment: Open each post with a question (X), until 18 Oct\n\n## Drafts and review",
    );
    expect(textOf(await t.call(input({ learned: "Again." })))).toBe(
      "This week's review is already recorded.",
    );
    // Nothing of the review is ever logged.
    for (const spy of consoles) {
      expect(spy).not.toHaveBeenCalled();
      spy.mockRestore();
    }
    // The next week: a channel left out keeps its number, and the same change runs on from its start.
    t.clock.now = new Date(MONDAY.getTime() + 7 * DAY);
    await t.call(
      input({ cadence: { linkedin: 2 }, experiment: { change: "Open each post with a question" } }),
    );
    expect((await t.repos.marketingAutopilot.find(t.cmo.id))?.plan).toMatchObject({
      weekOf: "2026-10-19",
      cadence: { x: 14, linkedin: 2 },
      experiment: { startsOn: "2026-10-12", endsOn: "2026-10-25" },
    });
  });
});

describe("plan_review when the Space won't take the pages", () => {
  it("keeps the stored record and says plainly that some pages were not updated", async () => {
    const MONDAY = new Date("2026-10-12T07:00:00.000Z");
    const repos = createMemoryRepos();
    await seedEntitlement(repos, "owner");
    const deps = {
      repos,
      now: () => MONDAY,
      jobs: createRecordingQueue(),
      locks: createBotLocks(),
    };
    const cmo = await createBot(deps, {
      userId: "owner",
      name: "CMO",
      templateId: "cmo",
      clientNonce: "example-cmo",
    });
    // Every page write loses, as if someone always wrote first.
    const refusing = {
      ...deps,
      repos: { ...repos, pages: { ...repos.pages, update: async () => false } },
    };
    const result = await executeItemTool(
      refusing,
      cmo,
      "plan_review",
      {
        learned: "Questions draw replies.",
        experiment: null,
        cadence: { x: 7 },
        topics: ["tides"],
      },
      { planReview: true, timeZone: "UTC" },
    );
    expect(textOf(result)).toBe("Recorded. Some Space pages could not be updated.");
    expect((await repos.marketingAutopilot.find(cmo.id))?.plan).toMatchObject({
      weekOf: "2026-10-12",
      cadence: { x: 7 },
    });
    expect((await findCmoPage(deps, cmo.id, "campaign"))?.body).not.toContain("Week of 12 Oct");
  });
});

describe("propose_post: the owner's own links and the week's plan", () => {
  const cmo = { id: "bot", userId: "owner", templateSpaceId: "space" };

  async function setupPosts() {
    const repos = createMemoryRepos();
    await seedEntitlement(repos, "owner");
    await repos.bots.create({
      id: "bot",
      userId: "owner",
      name: "CMO",
      description: "",
      character: "hush",
      templateId: "cmo",
      templateSpaceId: "space",
      templateSetup: "ready",
      createdAt: NOW,
    });
    await seedConnection(repos, createMemoryVault(), NOW, { botId: "bot", userId: "owner" });
    const clock = { now: NOW };
    const deps = {
      repos,
      now: () => clock.now,
      jobs: createRecordingQueue(),
      locks: createBotLocks(),
    };
    const call = (input: Record<string, unknown>, extra: Partial<ItemToolOptions> = {}) =>
      executeItemTool(
        deps,
        cmo,
        "propose_post",
        { kind: "post", title: "Launch note", ...input },
        { propose: true, timeZone: "UTC", siteHost: "example.com", ...extra },
      );
    const plan = (over: Partial<WeeklyPlan>) =>
      repos.marketingAutopilot.save(
        {
          botId: "bot",
          pausedAt: null,
          quietFrom: 21 * 60,
          quietTo: 8 * 60,
          discloseAi: false,
          // NOW is a Sunday: this week began on Monday 5 October.
          plan: { weekOf: "2026-10-05", cadence: {}, topics: ["tide tables"], ...over },
          version: 0,
          createdAt: NOW,
          updatedAt: NOW,
        },
        null,
      );
    return { repos, clock, call, plan };
  }

  const idOf = (channel: string, body: string, day = "2026-10-11") =>
    marketingItemId("bot", `propose:${channel}:${day}`, marketingBodyHash(body));

  it("tags links to the owner's own site on X and LinkedIn only, replacing old tags", async () => {
    const t = await setupPosts();
    const body =
      "Read the guide: https://example.com/guide. Also https://www.Example.com/a?ref=1&utm_source=old#top and https://example.org/elsewhere";
    const id = idOf("x", body);
    const tag = campaignTag(id);
    expect(textOf(await t.call({ channel: "x", body }))).toBe(
      `Proposed ${id}; it waits for your owner in the Feed.`,
    );
    const sent = `Read the guide: https://example.com/guide?utm_source=x&utm_medium=social&utm_campaign=${tag}. Also https://www.Example.com/a?ref=1&utm_source=x&utm_medium=social&utm_campaign=${tag}#top and https://example.org/elsewhere`;
    expect(await t.repos.marketingItems.findById(id)).toMatchObject({
      body: sent,
      bodyHash: marketingBodyHash(sent),
      proposedHash: marketingBodyHash(sent),
    });
    // The same copy again the same day is the same proposal, tagged or not.
    expect(textOf(await t.call({ channel: "x", body }))).toBe(`Already proposed: ${id}.`);
    const note = "A founder note: https://example.com/notes";
    await t.call({ channel: "linkedin", body: note });
    expect((await t.repos.marketingItems.findById(idOf("linkedin", note)))?.body).toBe(
      `${note}?utm_source=linkedin&utm_medium=social&utm_campaign=${campaignTag(idOf("linkedin", note))}`,
    );
    // A LinkedIn post the tags would push past its 3,000 characters goes as written.
    const long = `${"Tide notes for sailors. ".repeat(123)}https://example.com/x`;
    expect(long.length).toBeLessThanOrEqual(3000);
    t.clock.now = new Date(NOW.getTime() + 86_400_000);
    await t.call({ channel: "linkedin", body: long });
    expect(
      (await t.repos.marketingItems.findById(idOf("linkedin", long, "2026-10-12")))?.body,
    ).toBe(long);
    // Reddit posts go as written: the owner posts them.
    const reddit = "We wrote up how we read tides: https://example.com/tides";
    await t.call({
      channel: "reddit",
      kind: "post",
      title: "How we read tides",
      body: reddit,
      community: "r/sailing",
      rule: "Self-promotion is fine on weekends.",
    });
    expect(
      (await t.repos.marketingItems.findById(idOf("reddit", reddit, "2026-10-12")))?.body,
    ).toBe(reddit);
    // Without the owner's site, nothing is tagged.
    const plain = "Tide tables at https://example.com/plain for everyone.";
    await t.call({ channel: "x", body: plain }, { siteHost: undefined });
    expect((await t.repos.marketingItems.findById(idOf("x", plain, "2026-10-12")))?.body).toBe(
      plain,
    );
  });

  it("compares copy without its tags when it guards against repeats", async () => {
    const t = await setupPosts();
    const body = "Read https://example.com/guide today.";
    await t.call({ channel: "x", body });
    expect((await t.repos.marketingItems.findById(idOf("x", body)))?.body).toContain(
      "utm_campaign=",
    );
    t.clock.now = new Date(NOW.getTime() + 86_400_000);
    expect(textOf(await t.call({ channel: "x", body }))).toBe(
      "Too close to a post from 2026-10-11; say something new.",
    );
  });

  it("proposes no more than today's share of the week's plan, read from the row and never above the day's limit", async () => {
    const t = await setupPosts();
    // Three X posts this week; one proposed on Wednesday, and a stale one that never went out.
    await t.plan({ cadence: { x: 3, linkedin: 0 } });
    const earlier = (body: string, over: Partial<MarketingItem>) =>
      t.repos.marketingItems.create(
        item({
          id: `earlier-${over.status ?? "proposed"}`,
          status: "proposed",
          path: "api",
          body,
          bodyHash: marketingBodyHash(body),
          proposedHash: marketingBodyHash(body),
          createdAt: new Date("2026-10-07T09:00:00.000Z"),
          updatedAt: new Date("2026-10-07T09:00:00.000Z"),
          ...over,
        }),
      );
    await earlier("Wednesday's harbour note about moorings.", {});
    await earlier("Thursday's draft about anchors, gone stale.", {
      status: "stale",
      createdAt: new Date("2026-10-08T09:00:00.000Z"),
    });
    // Sunday is Social's last day this week: the 2 still planned go today.
    expect(
      (await t.call({ channel: "x", body: "Tide tables you can read at a glance." })).isError,
    ).toBeUndefined();
    expect(
      (await t.call({ channel: "x", body: "Spring tides and your moorings, explained." })).isError,
    ).toBeUndefined();
    expect(
      textOf(await t.call({ channel: "x", body: "Neap tides are quieter than you think." })),
    ).toBe("Today's limit for X is reached (2). Propose nothing more on X today.");
    // A channel the plan sets to none this week takes nothing.
    expect(textOf(await t.call({ channel: "linkedin", body: "A founder note on tides." }))).toBe(
      "Today's limit for LinkedIn is reached (0). Propose nothing more on LinkedIn today.",
    );
  });

  it("counts only this week's proposals against the plan, and lets a plan the reviews left behind throttle nothing", async () => {
    const t = await setupPosts();
    await t.plan({ cadence: { x: 2 } });
    // Saturday of last week: not this week's.
    await t.repos.marketingItems.create(
      item({
        id: "last-week",
        status: "proposed",
        path: "api",
        body: "Last week's note about moorings.",
        bodyHash: marketingBodyHash("Last week's note about moorings."),
        proposedHash: marketingBodyHash("Last week's note about moorings."),
        createdAt: new Date("2026-10-03T09:00:00.000Z"),
        updatedAt: new Date("2026-10-03T09:00:00.000Z"),
      }),
    );
    expect(
      (await t.call({ channel: "x", body: "Tide tables at a glance." })).isError,
    ).toBeUndefined();
    expect(
      (await t.call({ channel: "x", body: "Spring tides, explained." })).isError,
    ).toBeUndefined();
    expect(textOf(await t.call({ channel: "x", body: "Neap tides are quieter." }))).toBe(
      "Today's limit for X is reached (2). Propose nothing more on X today.",
    );
    // Last week's plan holds until this week's review records; one from before that holds nothing.
    const lastWeek = await setupPosts();
    await lastWeek.plan({ weekOf: "2026-09-28", cadence: { x: 0 } });
    expect(textOf(await lastWeek.call({ channel: "x", body: "Tides on a quiet week." }))).toBe(
      "Today's limit for X is reached (0). Propose nothing more on X today.",
    );
    const stale = await setupPosts();
    await stale.plan({ weekOf: "2026-09-21", cadence: { x: 0 } });
    expect(
      (await stale.call({ channel: "x", body: "Tides on a quiet week." })).isError,
    ).toBeUndefined();
  });

  it("tags after every check: the run's review reads the copy as written, and a post the tags would overfill goes as written", async () => {
    const t = await setupPosts();
    const cards: PublishCard[] = [];
    const review = async (card: PublishCard) => {
      cards.push(card);
      return { ok: true as const, sure: true };
    };
    const body = "Read the guide: https://example.com/guide";
    await t.call({ channel: "x", body }, { review });
    expect(cards.map((card) => card.items[0]?.body)).toEqual([body]);
    expect((await t.repos.marketingItems.findById(idOf("x", body)))?.body).toContain(
      "utm_campaign=",
    );
    // One long link to the owner's site: tagged, it would pass the ledger's 4,000 characters.
    const long = `Read https://example.com/${"a".repeat(3950)}`;
    expect(long.length).toBeLessThanOrEqual(4000);
    await t.call({ channel: "x", body: long });
    expect((await t.repos.marketingItems.findById(idOf("x", long)))?.body).toBe(long);
  });

  it("never lets the plan raise the day's limit", async () => {
    const t = await setupPosts();
    await t.plan({ cadence: { x: 21 } });
    for (const body of ["One tide.", "Two tides, low.", "Three tides, high and dry."]) {
      expect((await t.call({ channel: "x", body })).isError).toBeUndefined();
    }
    expect(textOf(await t.call({ channel: "x", body: "Four tides is too many today." }))).toBe(
      "Today's limit for X is reached (3). Propose nothing more on X today.",
    );
  });
});
