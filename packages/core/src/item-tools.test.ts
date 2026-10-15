import { destinationId } from "@hush/contracts";
import { describe, expect, it } from "vitest";
import type { AgentToolResult } from "./agent.js";
import { cmoPageId, cmoSectionId } from "./cmo-structure.js";
import type { MarketingItem } from "./domain.js";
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
import { SOCIAL_BROWSER_REFUSAL } from "./marketing-tool.js";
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
    kind: "article",
    channel: "cms",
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
    name: "items_list" | "item_get" | "item_update" | "site_snapshot",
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
      "item_get",
      "item_update",
      "site_snapshot",
    ]);
    expect(isItemToolName("items_list")).toBe(true);
    expect(isItemToolName("page_read")).toBe(false);
    expect(isItemToolName("toString")).toBe(false);
  });

  it("scopes receipt limitations to the Feed without refusing separate browser tasks", () => {
    const definitions = itemToolDefs({ update: true });
    for (const name of ["item_get", "item_update"]) {
      const description = definitions.find((definition) => definition.name === name)?.description;
      expect(description).toContain("separate owner-requested browser actions");
      expect(description).not.toContain("Never a social post or mail");
    }
  });

  it("lists the bot's items newest first, one line each without the body, capped", async () => {
    const { repos, call } = setup();
    expect(textOf(await call("items_list", {}))).toBe("No items.");
    await repos.marketingItems.create(item({ id: "a", status: "waiting", path: "handoff" }));
    await repos.marketingItems.create(
      item({
        id: "b",
        status: "published",
        url: "https://example.com/launch",
        createdAt: new Date(NOW.getTime() + 1000),
      }),
    );
    await repos.marketingItems.create(item({ id: "elsewhere", botId: "other" }));
    const listed = textOf(await call("items_list", undefined));
    const lines = listed.split("\n");
    expect(lines[0]).toBe("id · version · kind · channel · status · path · title · where");
    expect(lines[1]).toBe(
      "b · v1 · article · cms · published · browser · Launch note · https://example.com/launch",
    );
    expect(lines[2]).toBe("a · v1 · article · cms · waiting · handoff · Launch note · -");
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
      item({ id: "page", channel: "site", kind: "fix", path: "browser" }),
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
    expect(textOf(noId)).toBe("A published site or cms item needs its url.");
    // Neither social nor the owner's own site: it takes a remote id, never a url.
    await repos.marketingItems.create(item({ id: "video", channel: "video", kind: "video" }));
    const badId = await call("item_update", {
      id: "video",
      version: 1,
      status: "published",
      remoteId: "not-a-status-id",
    });
    expect(badId.isError).toBe(true);
    const urlOnVideo = await call("item_update", {
      id: "video",
      version: 1,
      status: "published",
      url: "https://example.com/",
    });
    expect(textOf(urlOnVideo)).toBe("Only site and cms items take a url; give remoteId instead.");
    expect(await repos.marketingItems.findById("video")).toMatchObject({
      status: "authorized",
      version: 1,
    });
    const posted = await call("item_update", {
      id: "item-1",
      version: 1,
      status: "published",
      url: "https://example.com/launch",
    });
    expect(textOf(posted)).toBe("Item item-1 is now published (version 2).");
    expect(await repos.marketingItems.findById("item-1")).toMatchObject({
      status: "published",
      url: "https://example.com/launch",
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
    // A social post or mail is the owner's to post: the bot records no receipt for it.
    for (const channel of ["x", "linkedin", "reddit", "hacker_news", "mail"] as const) {
      await repos.marketingItems.create(
        item({ id: channel, channel, kind: channel === "mail" ? "outreach" : "post" }),
      );
      for (const status of ["published", "failed", "skipped"] as const) {
        const refused = await call("item_update", {
          id: channel,
          version: 1,
          status,
          remoteId: "1234567890",
        });
        expect(refused, `${channel} ${status}`).toEqual({
          parts: [{ type: "text", text: SOCIAL_BROWSER_REFUSAL }],
          isError: true,
        });
      }
      expect(await repos.marketingItems.findById(channel)).toMatchObject({
        status: "authorized",
        version: 1,
      });
    }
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

  it("reads the exact authorized browser copy without broadening scope or another bot's access", async () => {
    const { repos, call } = setup();
    const approved = item({ body: "Owner edited this exact post.\nKeep this paragraph." });
    await repos.marketingItems.create(approved);
    expect(JSON.parse(textOf(await call("item_get", { id: approved.id, version: 1 })))).toEqual({
      id: approved.id,
      version: 1,
      channel: "cms",
      kind: "article",
      path: "browser",
      status: "authorized",
      title: approved.title,
      body: approved.body,
    });
    for (const [id, over] of [
      ["foreign", { botId: "other" }],
      ["handoff", { path: "handoff" }],
      ["api", { path: "api" }],
      ["waiting", { status: "waiting" }],
      ["already-posted", { status: "published", url: "https://example.com/launch" }],
      ["uncertain", { status: "delivering" }],
      ["x", { channel: "x", kind: "post" }],
      ["linkedin", { channel: "linkedin", kind: "post" }],
      ["reddit", { channel: "reddit", kind: "reply" }],
      ["mail", { channel: "mail", kind: "outreach" }],
    ] as const) {
      await repos.marketingItems.create(item({ id, ...over }));
      expect((await call("item_get", { id, version: 1 })).isError, id).toBe(true);
    }
    expect(textOf(await call("item_get", { id: "x", version: 1 }))).toBe(SOCIAL_BROWSER_REFUSAL);
    expect((await call("item_get", { id: approved.id, version: 2 })).isError).toBe(true);
    expect((await call("item_get", { id: approved.id, version: 1 }, false)).isError).toBe(true);
  });

  it("refuses social receipts always and all receipts for owner handoffs", async () => {
    const { repos, call } = setup();
    await repos.marketingItems.create(item({ channel: "x", kind: "post" }));
    await repos.marketingItems.create(item({ id: "handoff", path: "handoff" }));
    await repos.marketingItems.create(item({ id: "foreign", botId: "other" }));
    for (const status of ["published", "failed", "skipped"] as const) {
      const receipt = { id: "item-1", version: 1, status, remoteId: "1234567890" };
      expect((await call("item_update", receipt)).isError).toBe(true);
      expect((await call("item_update", { ...receipt, id: "handoff" })).isError).toBe(true);
      expect((await call("item_update", { ...receipt, id: "foreign" })).isError).toBe(true);
    }
    expect(await repos.marketingItems.findById("item-1")).toMatchObject({
      status: "authorized",
      version: 1,
    });
    expect(await repos.marketingItems.findById("handoff")).toMatchObject({
      status: "authorized",
      version: 1,
    });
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
