import { createHash, randomUUID } from "node:crypto";
import type {
  appContract,
  MarketingBlock,
  ModelOption,
  WeeklyPlan,
  WeeklyReview,
} from "@hush/contracts";
import {
  CMO_REVIEW_DUE,
  CMO_REVIEW_HEADINGS,
  CMO_SLOTS,
  MARKETING_RUNS_CAP,
  RESULTS_WEEKS,
  SCHEDULE_DAYS,
} from "@hush/contracts";
import type { AgentRuntime, MarketingItem, Repos, Run, SiteSnapshotQueue } from "@hush/core";
import { cmoPageId, createMemoryRepos, SCHEDULED_PROMPT_PREFIX } from "@hush/core";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { ContractRouterClient } from "@orpc/contract";
import type { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { createApp } from "./app.js";

type AppClient = ContractRouterClient<typeof appContract>;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const DAILY = { days: [...SCHEDULE_DAYS], time: "09:00", timeZone: "UTC" };
const MODELS: ModelOption[] = [
  { id: "scripted", name: "Scripted", contextWindow: null },
  { id: "fictional/quick-v1", name: "Quick", contextWindow: 32_000 },
];

/** A runtime that answers at once, or holds every run until `release` is called. */
function createRuntime(options: { hold?: boolean } = {}) {
  const prompts: string[] = [];
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const runtime: AgentRuntime = {
    inference: "standard",
    async *run({ prompt }) {
      prompts.push(prompt);
      if (options.hold) await held;
      yield { type: "done", text: "Sample reply." };
    },
  };
  return { runtime, prompts, release: () => release() };
}

/** A client with its own cookie jar, so one app can serve several accounts. */
function connect(app: Hono): AppClient {
  let cookie: string | undefined;
  return createORPCClient(
    new RPCLink({
      url: "http://hush.test/rpc",
      fetch: async (input, init) => {
        const request = new Request(input, init);
        if (cookie) request.headers.set("cookie", cookie);
        const response = await app.request(request);
        const changed = response.headers.getSetCookie().at(-1);
        if (changed) cookie = changed.split(";", 1)[0];
        return response;
      },
    }),
  );
}

function harness(
  options: {
    runtime?: AgentRuntime;
    models?: ModelOption[];
    jobs?: SiteSnapshotQueue;
    repos?: Repos;
  } = {},
) {
  const repos = options.repos ?? createMemoryRepos();
  // Sunday 2026-03-01, mid-morning UTC.
  const clock = { ms: Date.parse("2026-03-01T10:00:00.000Z") };
  const app = createApp({
    repos,
    now: () => new Date(clock.ms),
    scheduleTickMs: 0,
    runtime: options.runtime ?? null,
    model: options.runtime ? "scripted" : null,
    models: options.models ?? [],
    jobs: options.jobs ?? null,
  });
  const settle = async (botId: string): Promise<Run> => {
    for (let attempt = 0; attempt < 2000; attempt += 1) {
      const run = await repos.runs.findLatestByBot(botId);
      if (run && run.status !== "queued" && run.status !== "running") return run;
      await sleep(1);
    }
    throw new Error("Sample run did not settle");
  };
  return { repos, clock, app, client: connect(app), another: () => connect(app), settle };
}

/** A new account with a team on the largest plan, so every gated action passes. */
async function signIn(client: AppClient): Promise<void> {
  await client.auth.onboard();
  await client.auth.confirmBackup();
  await client.teams.create({ name: "Fictional workspace" });
  await client.billing.subscribe({ planId: "top_secret", term: "month" });
}

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

/** A ledger row as the bot's authorize answer would have written it. */
async function seedItem(
  repos: Repos,
  botId: string,
  at: Date,
  overrides: Partial<MarketingItem> = {},
): Promise<MarketingItem> {
  const body = overrides.body ?? "A fictional post about imaginary lighthouses.";
  const item: MarketingItem = {
    id: randomUUID(),
    botId,
    kind: "post",
    channel: "x",
    status: "waiting",
    path: "handoff",
    title: "Fictional lighthouse note",
    body,
    bodyHash: sha256(body),
    checks: [],
    metrics: [],
    version: 1,
    createdAt: at,
    updatedAt: at,
    ...overrides,
  };
  await repos.marketingItems.create(item);
  return item;
}

const plan: MarketingBlock = {
  kind: "marketing",
  id: "sample-plan",
  version: 1,
  card: {
    type: "plan",
    objective: "A fictional Morrow launch",
    channels: [
      { id: "x", label: "X", rationale: "Sample audience fit", deliverable: "Launch post" },
      { id: "reddit", label: "Reddit", rationale: "Sample demand", deliverable: "Helpful reply" },
    ],
    metric: "Owner-supplied aggregate trial starts",
    budget: "No external spend",
  },
};

/** What a weekly review stores on the bot's autopilot row: the plan it set for this week. */
const weeklyPlan: WeeklyPlan = {
  weekOf: "2026-03-02",
  cadence: { x: 14, linkedin: 3, cms: 2 },
  topics: ["Setup in five minutes", "Pricing clarity"],
  experiment: {
    channel: "x",
    change: "Post at 8:30 AM instead of noon",
    startsOn: "2026-03-02",
    endsOn: "2026-03-08",
    baseline: 0.036,
  },
};

/** ...and the review of last week it came from. Numbers nobody measured are absent. */
const weeklyReview: WeeklyReview = {
  weekOf: "2026-02-23",
  channels: [
    {
      channel: "x",
      out: 12,
      removed: 0,
      measured: 9,
      impressions: 4210,
      engagedRate: 0.029,
      visits: 31,
    },
    { channel: "linkedin", out: 3, removed: 0 },
    { channel: "cms", out: 1, removed: 0, visits: 85 },
  ],
  tried: {
    channel: "x",
    change: "Open each post with a question",
    startsOn: "2026-02-23",
    endsOn: "2026-03-01",
    baseline: 0.026,
    verdict: "better",
    rate: 0.036,
    posts: 12,
  },
  learned: "Questions draw replies; links in the first post don't.",
  ownerAsk: "Turn on autopilot for articles on the example.com blog.",
};

/** A CMO bot whose chat ends on the bot's plan card, ready for the owner's answer. */
async function cmoBotWithPlan(f: ReturnType<typeof harness>) {
  const { bot } = await f.client.bots.create({
    name: "CMO",
    templateId: "cmo",
    clientNonce: "cmo",
  });
  await f.repos.messages.append(bot.id, (seq) => ({
    id: "proposal",
    botId: bot.id,
    seq,
    role: "bot",
    blocks: [structuredClone(plan)],
    createdAt: new Date(f.clock.ms),
  }));
  return bot;
}

describe("items", () => {
  it("lists the owner's items newest first, narrowed by status, never another account's", async () => {
    const f = harness();
    await signIn(f.client);
    const { bot } = await f.client.bots.create({ name: "Scout" });
    const at = (minutes: number) => new Date(f.clock.ms - minutes * 60_000);
    const oldest = await seedItem(f.repos, bot.id, at(30), { status: "published", remoteId: "7" });
    const middle = await seedItem(f.repos, bot.id, at(20));
    const newest = await seedItem(f.repos, bot.id, at(10), {
      channel: "cms",
      url: "https://example.com/p",
    });

    const { items } = await f.client.items.list({ botId: bot.id });
    expect(items.map((item) => item.id)).toEqual([newest.id, middle.id, oldest.id]);
    // Absent fields stay absent on the wire; set ones come through as given.
    expect(items[1]).not.toHaveProperty("remoteId");
    expect(items[1]).not.toHaveProperty("url");
    expect(items[1]).not.toHaveProperty("publishedAt");
    expect(items[0]).toMatchObject({ channel: "cms", url: "https://example.com/p", version: 1 });
    expect(items[2]).toMatchObject({ status: "published", remoteId: "7" });
    expect(items[1]?.createdAt).toBe(at(20).toISOString());

    expect(
      (await f.client.items.list({ botId: bot.id, status: ["published"] })).items.map((i) => i.id),
    ).toEqual([oldest.id]);
    expect(
      (await f.client.items.list({ botId: bot.id, status: ["waiting", "published"] })).items,
    ).toHaveLength(3);

    const stranger = f.another();
    await signIn(stranger);
    await expect(stranger.items.list({ botId: bot.id })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(f.client.items.list({ botId: randomUUID() })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("records the owner's receipt with the destination's own id, once", async () => {
    const f = harness();
    await signIn(f.client);
    const { bot } = await f.client.bots.create({ name: "Scout" });
    const seeded = await seedItem(f.repos, bot.id, new Date(f.clock.ms - 60_000));
    f.clock.ms += 60_000;

    const { item } = await f.client.items.markPosted({
      botId: bot.id,
      id: seeded.id,
      url: "https://x.com/fictional_handle/status/1234567890123",
      version: 1,
    });
    expect(item).toMatchObject({
      id: seeded.id,
      status: "published",
      remoteId: "1234567890123",
      publishedAt: new Date(f.clock.ms).toISOString(),
      updatedAt: new Date(f.clock.ms).toISOString(),
      version: 2,
    });
    expect(item).not.toHaveProperty("url");
    expect(item).not.toHaveProperty("verifiedAt");
    expect((await f.client.items.list({ botId: bot.id })).items).toEqual([item]);

    // The version the owner saw is spent: a repeat, or a second receipt, changes nothing.
    const again = { botId: bot.id, id: seeded.id, url: "https://x.com/i/status/9" };
    await expect(f.client.items.markPosted({ ...again, version: 1 })).rejects.toMatchObject({
      code: "CONFLICT",
    });
    await expect(f.client.items.markPosted({ ...again, version: 2 })).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect((await f.client.items.list({ botId: bot.id })).items).toEqual([item]);
  });

  it("keeps the owner's own page URL for site and cms items, and takes the bot's browser posts", async () => {
    const f = harness();
    await signIn(f.client);
    const { bot } = await f.client.bots.create({ name: "Scout" });
    const at = new Date(f.clock.ms);
    const page = await seedItem(f.repos, bot.id, at, { channel: "cms", kind: "article" });
    const posted = await f.client.items.markPosted({
      botId: bot.id,
      id: page.id,
      url: "https://example.com/blog/fictional-lighthouses",
      version: 1,
    });
    expect(posted.item).toMatchObject({
      status: "published",
      url: "https://example.com/blog/fictional-lighthouses",
    });
    expect(posted.item).not.toHaveProperty("remoteId");

    const browser = await seedItem(f.repos, bot.id, at, {
      channel: "reddit",
      kind: "comment",
      status: "authorized",
      path: "browser",
    });
    const reply = await f.client.items.markPosted({
      botId: bot.id,
      id: browser.id,
      url: "https://www.reddit.com/r/fictional/comments/abc123/title/def456/",
      version: 1,
    });
    expect(reply.item).toMatchObject({ status: "published", remoteId: "abc123/def456" });
  });

  it("refuses a link that isn't the channel's without echoing it, and hides other bots' items", async () => {
    const f = harness();
    await signIn(f.client);
    const { bot } = await f.client.bots.create({ name: "Scout" });
    const { bot: other } = await f.client.bots.create({ name: "Other" });
    const seeded = await seedItem(f.repos, bot.id, new Date(f.clock.ms));
    const link = "https://news.ycombinator.com/item?id=424242";
    const refused = await f.client.items
      .markPosted({ botId: bot.id, id: seeded.id, url: link, version: 1 })
      .then(
        () => {
          throw new Error("expected the receipt to be refused");
        },
        (error: unknown) => error as { code: string; message: string },
      );
    expect(refused.code).toBe("BAD_REQUEST");
    expect(refused.message).not.toContain("424242");
    expect((await f.client.items.list({ botId: bot.id })).items[0]).toMatchObject({
      status: "waiting",
      version: 1,
    });

    // The same owner's other bot, a stranger, and an unknown id all read as missing.
    const receipt = { id: seeded.id, url: "https://x.com/i/status/1", version: 1 };
    await expect(f.client.items.markPosted({ botId: other.id, ...receipt })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(
      f.client.items.markPosted({ botId: bot.id, ...receipt, id: randomUUID() }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    const stranger = f.another();
    await signIn(stranger);
    await expect(stranger.items.markPosted({ botId: bot.id, ...receipt })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(
      stranger.items.dismiss({ botId: bot.id, id: seeded.id, version: 1 }),
    ).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("dismisses what still waits on the owner, and nothing that has moved on", async () => {
    const f = harness();
    await signIn(f.client);
    const { bot } = await f.client.bots.create({ name: "Scout" });
    const at = new Date(f.clock.ms);
    const waiting = await seedItem(f.repos, bot.id, at);
    const proposed = await seedItem(f.repos, bot.id, at, { status: "proposed" });
    const authorized = await seedItem(f.repos, bot.id, at, {
      status: "authorized",
      path: "browser",
    });

    const dismissed = await f.client.items.dismiss({ botId: bot.id, id: waiting.id, version: 1 });
    expect(dismissed.item).toMatchObject({ id: waiting.id, status: "skipped", version: 2 });
    expect(
      (await f.client.items.dismiss({ botId: bot.id, id: proposed.id, version: 1 })).item,
    ).toMatchObject({ status: "skipped", version: 2 });
    await expect(
      f.client.items.dismiss({ botId: bot.id, id: authorized.id, version: 1 }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(
      f.client.items.dismiss({ botId: bot.id, id: waiting.id, version: 1 }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(
      (await f.client.items.list({ botId: bot.id, status: ["skipped"] })).items.map((i) => i.id),
    ).toEqual(expect.arrayContaining([waiting.id, proposed.id]));
  });
});

describe("feed", () => {
  it("splits what waits on the owner from what shipped, and counts today's runs", async () => {
    const { runtime } = createRuntime();
    const f = harness({ runtime });
    await signIn(f.client);
    const { bot } = await f.client.bots.create({ name: "Scout" });
    const at = (minutes: number) => new Date(f.clock.ms - minutes * 60_000);
    const waitingOld = await seedItem(f.repos, bot.id, at(50));
    const waitingNew = await seedItem(f.repos, bot.id, at(40));
    const published = await seedItem(f.repos, bot.id, at(30), {
      status: "published",
      remoteId: "1",
    });
    const draft = await seedItem(f.repos, bot.id, at(25), { status: "draft" });
    const removed = await seedItem(f.repos, bot.id, at(20), { status: "removed", remoteId: "2" });
    const failed = await seedItem(f.repos, bot.id, at(15), { status: "failed" });
    await seedItem(f.repos, bot.id, at(10), { status: "skipped" });
    await seedItem(f.repos, bot.id, at(5), { status: "authorized", path: "browser" });

    const feed = await f.client.feed.get({ botId: bot.id });
    expect(feed.waiting.map((item) => item.id)).toEqual([waitingNew.id, waitingOld.id]);
    expect(feed.shipped.map((item) => item.id)).toEqual([
      failed.id,
      removed.id,
      draft.id,
      published.id,
    ]);
    expect(feed).toMatchObject({ runsToday: 0, runsCap: MARKETING_RUNS_CAP, editFreeRate: null });
    expect(MARKETING_RUNS_CAP).toBe(40);

    // Every run the bot starts today counts, whoever started it; yesterday's don't.
    await f.client.chat.send({ botId: bot.id, text: "Sample ask one.", clientNonce: "one" });
    await f.settle(bot.id);
    await f.client.chat.send({ botId: bot.id, text: "Sample ask two.", clientNonce: "two" });
    await f.settle(bot.id);
    expect((await f.client.feed.get({ botId: bot.id })).runsToday).toBe(2);
    f.clock.ms = Date.parse("2026-03-02T00:00:00.000Z");
    expect((await f.client.feed.get({ botId: bot.id })).runsToday).toBe(0);

    const stranger = f.another();
    await signIn(stranger);
    await expect(stranger.feed.get({ botId: bot.id })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("adds what needs the owner and what is going out, and keeps waiting as older desktops read it", async () => {
    const f = harness();
    await signIn(f.client);
    const { bot } = await f.client.bots.create({ name: "Scout" });
    const at = (minutes: number) => new Date(f.clock.ms - minutes * 60_000);
    const api = { path: "api" as const, destinationId: "connection-1:account" };
    const handoff = await seedItem(f.repos, bot.id, at(50));
    const proposed = await seedItem(f.repos, bot.id, at(40), { ...api, status: "proposed" });
    const authorized = await seedItem(f.repos, bot.id, at(30), { ...api, status: "authorized" });
    const delivering = await seedItem(f.repos, bot.id, at(20), { ...api, status: "delivering" });
    await seedItem(f.repos, bot.id, at(10), { status: "authorized", path: "browser" });
    const published = await seedItem(f.repos, bot.id, at(5), {
      ...api,
      status: "published",
      remoteId: "1",
    });

    const feed = await f.client.feed.get({ botId: bot.id });
    const ids = (items: readonly { id: string }[]) => items.map((item) => item.id);
    expect(ids(feed.needsYou ?? [])).toEqual([proposed.id, handoff.id]);
    expect(ids(feed.goingOut ?? [])).toEqual([delivering.id, authorized.id]);
    // Exactly what it always held: a proposal is not in it.
    expect(ids(feed.waiting)).toEqual([delivering.id, authorized.id, handoff.id]);
    expect(ids(feed.shipped)).toEqual([published.id]);
    // Items on the wire, not rows: dates as ISO strings.
    expect(feed.needsYou?.[0]?.createdAt).toBe(at(40).toISOString());
    // No brief card or site in the chat yet: no brand.
    expect(feed.brand).toEqual({});
  });

  it("measures how much of what the owner authorized went out as the bot wrote it", async () => {
    const f = harness();
    await signIn(f.client);
    const { bot } = await f.client.bots.create({ name: "Scout" });
    const publishItem = (id: string) => ({
      id,
      kind: "post" as const,
      channel: "x" as const,
      title: `Fictional ${id}`,
      body: `Sample body ${id}`,
      path: "handoff" as const,
    });
    const authorized: MarketingBlock = {
      kind: "marketing",
      id: "sample-publish",
      version: 1,
      card: {
        type: "publish",
        objective: "Sample launch",
        items: [publishItem("a"), publishItem("b"), publishItem("c")],
      },
      response: {
        version: 1,
        action: "authorize",
        selectedIds: ["a", "b"],
        edits: [{ id: "a", body: "The owner's own words." }],
        snapshot: {
          type: "publish",
          objective: "Sample launch",
          items: [{ ...publishItem("a"), body: "The owner's own words." }, publishItem("b")],
        },
      },
    };
    await f.repos.messages.append(bot.id, (seq) => ({
      id: "card",
      botId: bot.id,
      seq,
      role: "bot",
      blocks: [authorized],
      createdAt: new Date(f.clock.ms),
    }));
    expect((await f.client.feed.get({ botId: bot.id })).editFreeRate).toBe(0.5);
  });

  it("puts autopilot's queue in Going out and says why each proposal waits", async () => {
    const f = harness();
    await signIn(f.client);
    const { bot } = await f.client.bots.create({ name: "Scout" });
    const at = (minutes: number) => new Date(f.clock.ms - minutes * 60_000);
    const api = { path: "api" as const, destinationId: "connection-1:account" };
    const later = new Date(f.clock.ms + 3 * 60 * 60_000);
    // A row knocked out of shape still reads: the wire carries `needs` only while proposed.
    const queued = await seedItem(f.repos, bot.id, at(40), {
      ...api,
      status: "scheduled",
      grantId: "mandate-1",
      scheduledFor: later,
      needs: "paused",
    });
    const held = await seedItem(f.repos, bot.id, at(30), {
      ...api,
      status: "proposed",
      needs: "first_post",
    });
    const plain = await seedItem(f.repos, bot.id, at(20), { ...api, status: "proposed" });
    const thread = "A fictional first post.\n\nA fictional second post.";
    const shipped = await seedItem(f.repos, bot.id, at(10), {
      ...api,
      body: thread,
      status: "published",
      remoteId: "1001",
      remoteParts: ["1002"],
      chargedMillicents: 3000,
      grantId: "mandate-1",
      publishedAt: at(10),
    });
    const taken = await seedItem(f.repos, bot.id, at(5), {
      ...api,
      status: "removed",
      remoteId: "1003",
      takenDownAt: at(1),
      approvedAt: at(5),
    });

    const feed = await f.client.feed.get({ botId: bot.id });
    const byId = (items: readonly { id: string }[] | undefined) =>
      (items ?? []).map((item) => item.id);
    expect(byId(feed.goingOut)).toEqual([queued.id]);
    expect(feed.goingOut?.[0]).toMatchObject({
      status: "scheduled",
      grantId: "mandate-1",
      scheduledFor: later.toISOString(),
    });
    expect(feed.goingOut?.[0]).not.toHaveProperty("needs");
    // Older desktops still see it on its way.
    expect(byId(feed.waiting)).toEqual([queued.id]);
    expect(byId(feed.needsYou)).toEqual([plain.id, held.id]);
    expect(feed.needsYou?.[1]?.needs).toBe("first_post");
    expect(feed.needsYou?.[0]).not.toHaveProperty("needs");
    expect(byId(feed.shipped)).toEqual([taken.id, shipped.id]);
    expect(feed.shipped[1]).toMatchObject({ remoteParts: ["1002"], chargedMillicents: 3000 });
    expect(feed.shipped[0]).toMatchObject({
      status: "removed",
      takenDownAt: at(1).toISOString(),
    });
  });

  it("carries the weekly review and the plan it set, and leaves out either once it no longer reads", async () => {
    const f = harness();
    await signIn(f.client);
    const { bot } = await f.client.bots.create({
      name: "CMO",
      templateId: "cmo",
      clientNonce: "cmo",
    });
    const keys = (feed: object) => Object.keys(feed).sort();
    const older = [
      "brand",
      "editFreeRate",
      "goingOut",
      "needsYou",
      "runsCap",
      "runsToday",
      "shipped",
      "waiting",
    ];
    // Before the first review the Feed reads exactly as it did.
    expect(keys(await f.client.feed.get({ botId: bot.id }))).toEqual(older);

    const at = new Date(f.clock.ms);
    const saved = await f.repos.marketingAutopilot.save(
      {
        botId: bot.id,
        pausedAt: null,
        quietFrom: 21 * 60,
        quietTo: 8 * 60,
        discloseAi: false,
        plan: weeklyPlan,
        review: weeklyReview,
        version: 0,
        createdAt: at,
        updatedAt: at,
      },
      null,
    );
    const feed = await f.client.feed.get({ botId: bot.id });
    expect(feed.review).toEqual(weeklyReview);
    expect(feed.plan).toEqual(weeklyPlan);
    expect(keys(feed)).toEqual([...older, "plan", "review"].sort());

    // A stored review that no longer parses reads as absent; the plan and the Feed still read.
    const broken = { ...weeklyReview, learned: "", weekOf: "the week of 23 Feb" };
    const kept = await f.repos.marketingAutopilot.save(
      { ...saved, review: broken as unknown as WeeklyReview },
      saved.version,
    );
    const without = await f.client.feed.get({ botId: bot.id });
    expect(without).not.toHaveProperty("review");
    expect(without.plan).toEqual(weeklyPlan);
    expect(keys(without)).toEqual([...older, "plan"].sort());
    // And so does a broken plan.
    await f.repos.marketingAutopilot.save(
      { ...kept, plan: { ...weeklyPlan, topics: [] } as WeeklyPlan },
      kept.version,
    );
    expect(keys(await f.client.feed.get({ botId: bot.id }))).toEqual(older);
  });
});

describe("reads that are never gated", () => {
  it("keeps autopilot, the CMO Space's Library and Results open, and Pause working, when the plan lapses", async () => {
    const f = harness();
    await signIn(f.client);
    const { bot } = await f.client.bots.create({
      name: "CMO",
      templateId: "cmo",
      clientNonce: "cmo",
    });
    const { userId } = await f.client.auth.me();
    const team = await f.repos.teams.findByOwnerId(userId);
    const subscription = team && (await f.repos.subscriptions.findByTeamId(team.id));
    if (!subscription) throw new Error("expected the sample plan");
    await f.repos.subscriptions.save({
      ...subscription,
      currentPeriodEnd: new Date(f.clock.ms - 1),
    });

    expect((await f.client.autopilot.get({ botId: bot.id })).settings.version).toBe(0);
    expect((await f.client.autopilot.pause({ botId: bot.id })).settings.pausedAt).toBe(
      new Date(f.clock.ms).toISOString(),
    );
    expect((await f.client.autopilot.resume({ botId: bot.id })).settings).not.toHaveProperty(
      "pausedAt",
    );
    expect(await f.client.marketingSpace.get({ botId: bot.id })).toEqual({
      spaceId: bot.templateSpaceId,
      drafts: [],
      articles: [],
      archived: [],
      runs: [],
    });
    const results = await f.client.marketingSpace.results({ botId: bot.id });
    expect(results.weeks).toHaveLength(RESULTS_WEEKS);
    expect(results).toMatchObject({ live: 0, removed: 0, editFreeRate: null, top: [] });
  });
});

/** The Measure slot as a confirmed plan leaves it, placed in `timeZone`. */
async function placeMeasureSlot(repos: Repos, botId: string, timeZone: string, at: Date) {
  await repos.schedules.create({
    id: `slot-measure-${botId}`,
    botId,
    instruction: "Slot Measure.",
    days: [...SCHEDULE_DAYS],
    time: "07:05",
    timeZone,
    enabled: true,
    nextRunAt: null,
    lastRunAt: null,
    lastOutcome: null,
    useComputer: false,
    freshStart: true,
    effort: "low",
    slot: "measure",
    createdAt: at,
    updatedAt: at,
  });
}

describe("marketingSpace.results", () => {
  /** Wednesday 4 March 2026, 10:00 in New York (EST until 8 March). */
  const WEDNESDAY = Date.parse("2026-03-04T15:00:00.000Z");

  async function cmo() {
    const f = harness();
    f.clock.ms = WEDNESDAY;
    await signIn(f.client);
    const { bot } = await f.client.bots.create({
      name: "CMO",
      templateId: "cmo",
      clientNonce: "cmo",
    });
    /** Something that went out at `at` through the owner's account: published unless said otherwise. */
    const out = (at: Date, overrides: Partial<MarketingItem> = {}) =>
      seedItem(f.repos, bot.id, at, {
        path: "api",
        destinationId: "connection-1:account",
        status: "published",
        remoteId: String(at.getTime()),
        publishedAt: at,
        ...overrides,
      });
    return { f, bot, out };
  }

  it("counts twelve weeks in the CMO's slot zone, the reader's only while it has none (X8)", async () => {
    const { f, bot, out } = await cmo();
    // Sunday 23:30 in New York, already Monday in UTC.
    await out(new Date("2026-03-02T04:30:00.000Z"));
    await out(new Date("2026-02-25T17:00:00.000Z"), { channel: "linkedin", status: "removed" });
    // A Sunday before the twelve weeks, and a proposal that never went out: neither counts.
    await out(new Date("2025-12-14T12:00:00.000Z"));
    await seedItem(f.repos, bot.id, new Date(f.clock.ms), { path: "api", status: "proposed" });

    const utc = await f.client.marketingSpace.results({ botId: bot.id, timeZone: "UTC" });
    expect(utc.weeks).toHaveLength(RESULTS_WEEKS);
    expect(utc.weeks.map((week) => week.start).slice(0, 2)).toEqual(["2025-12-15", "2025-12-22"]);
    expect(utc.weeks.at(-1)).toEqual({ start: "2026-03-02", out: 1, byChannel: { x: 1 } });
    expect(utc.weeks.at(-2)).toEqual({ start: "2026-02-23", out: 1, byChannel: { linkedin: 1 } });
    expect(utc.weeks.slice(0, -2).every((week) => week.out === 0)).toBe(true);
    expect(utc).toMatchObject({ live: 1, removed: 1, editFreeRate: null });
    // Before any slot, the reader's own zone is the one that counts.
    const york = await f.client.marketingSpace.results({
      botId: bot.id,
      timeZone: "America/New_York",
    });
    expect(york.weeks.at(-1)).toMatchObject({ start: "2026-03-02", out: 0 });
    expect(york.weeks.at(-2)).toEqual({
      start: "2026-02-23",
      out: 2,
      byChannel: { x: 1, linkedin: 1 },
    });

    // Once the slots sit in New York they decide, whatever zone the reader sends, so
    // Results agrees with the weekly review.
    await placeMeasureSlot(f.repos, bot.id, "America/New_York", new Date(f.clock.ms));
    for (const zone of [{ timeZone: "UTC" }, { timeZone: "Asia/Tokyo" }, {}]) {
      const { weeks } = await f.client.marketingSpace.results({ botId: bot.id, ...zone });
      expect(weeks.at(-1)).toMatchObject({ start: "2026-03-02", out: 0 });
      expect(weeks.at(-2)).toEqual({
        start: "2026-02-23",
        out: 2,
        byChannel: { x: 1, linkedin: 1 },
      });
    }
  });

  it("names what worked by each item's latest Google sample, never a sum, and charts the owner's own totals oldest first (R20)", async () => {
    const { f, bot, out } = await cmo();
    const google = (at: string, clicks: number, sessions: number) => ({
      at: new Date(at),
      source: "google",
      values: { days: 7, clicks, impressions: clicks * 10, sessions },
    });
    const thread = await out(new Date("2026-01-20T15:00:00.000Z"), {
      title: "Example launch thread",
      metrics: [
        google("2026-01-27T15:00:00.000Z", 5, 10),
        google("2026-02-19T15:00:00.000Z", 12, 40),
      ],
    });
    const guide = await out(new Date("2026-02-02T15:00:00.000Z"), {
      kind: "article",
      channel: "cms",
      title: "Example guide",
      url: "https://example.com/blog/example-guide",
      metrics: [google("2026-02-09T15:00:00.000Z", 50, 20)],
    });
    // Read on X, never by Google: no visits to show.
    await out(new Date("2026-02-10T15:00:00.000Z"), {
      metrics: [
        {
          at: new Date("2026-02-11T15:00:00.000Z"),
          source: "x",
          values: { impressions: 900, engagements: 30 },
        },
      ],
    });

    const before = await f.client.marketingSpace.results({ botId: bot.id });
    expect(before.top).toEqual([
      { itemId: thread.id, title: "Example launch thread", channel: "x", clicks: 12, sessions: 40 },
      { itemId: guide.id, title: "Example guide", channel: "cms", clicks: 50, sessions: 20 },
    ]);
    // Nothing pulled from the owner's analytics yet: no series to chart.
    expect(before.series ?? []).toEqual([]);

    for (const [day, clicks] of [
      ["2026-03-03", 4],
      ["2026-03-01", 2],
      ["2026-03-02", 3],
    ] as const) {
      await f.repos.marketingMeasures.upsert({
        botId: bot.id,
        day,
        clicks,
        impressions: clicks * 100,
        sessions: clicks * 5,
      });
    }
    expect((await f.client.marketingSpace.results({ botId: bot.id })).series).toEqual([
      { day: "2026-03-01", clicks: 2, impressions: 200, sessions: 10 },
      { day: "2026-03-02", clicks: 3, impressions: 300, sessions: 15 },
      { day: "2026-03-03", clicks: 4, impressions: 400, sessions: 20 },
    ]);
  });
});

describe("the weekly review", () => {
  /** The reviewed week's digest line, as code appends it to a due Measure run's message. */
  const REVIEW_LINE = `${CMO_REVIEW_DUE} (week of`;

  it("is recorded by Monday's Measure run, once, and agrees with the Feed, Results and the Space's pages (X8)", async () => {
    const offered: string[][] = [];
    const prompts: string[] = [];
    const answers: string[] = [];
    const runtime: AgentRuntime = {
      inference: "standard",
      async *run({ prompt, tools, executeTool }) {
        prompts.push(prompt);
        offered.push(tools.map((tool) => tool.name));
        if (!tools.some((tool) => tool.name === "plan_review")) {
          yield { type: "done", text: "Sample reply." };
          return;
        }
        const result = await executeTool("plan_review", {
          learned: "Questions draw replies.",
          experiment: null,
          cadence: { x: 7 },
          topics: ["Setup in five minutes", "Pricing clarity"],
        });
        answers.push(result.parts.map((part) => (part.type === "text" ? part.text : "")).join(""));
        yield { type: "done", text: result.isError ? "Refused." : "Recorded." };
      },
    };
    const f = harness({ runtime });
    // Monday 2 March 2026, 10:00 in New York.
    f.clock.ms = Date.parse("2026-03-02T15:00:00.000Z");
    await signIn(f.client);
    const bot = await cmoBotWithPlan(f);
    await f.client.chat.send({
      botId: bot.id,
      text: "Confirm",
      clientNonce: "confirm",
      marketingAnswer: {
        blockId: plan.id,
        version: 1,
        action: "confirm",
        selectedIds: ["x", "reddit"],
        timeZone: "America/New_York",
      },
      marketingCards: true,
    });
    expect((await f.settle(bot.id)).status).toBe("done");
    // Last week on X: one post out on Sunday at 23:30 in New York, already Monday in UTC.
    const sunday = new Date("2026-03-02T04:30:00.000Z");
    await seedItem(f.repos, bot.id, sunday, {
      path: "api",
      destinationId: "connection-1:account",
      status: "published",
      remoteId: "1",
      publishedAt: sunday,
    });
    const measure = (await f.client.schedules.list({ botId: bot.id })).schedules.find(
      (schedule) => schedule.slot === "measure",
    );
    if (!measure) throw new Error("expected the Measure slot");
    const target = { botId: bot.id, scheduleId: measure.id };

    const first = offered.length;
    await f.client.schedules.runNow(target);
    expect((await f.settle(bot.id)).status).toBe("done");
    expect(offered[first]).toContain("plan_review");
    expect(prompts[first]).toContain(REVIEW_LINE);
    expect(answers).toHaveLength(1);
    expect(answers[0]).toMatch(/^Recorded\./);

    // The Feed carries the review of last week and the plan it set for this one.
    const feed = await f.client.feed.get({ botId: bot.id });
    expect(feed.review).toMatchObject({ weekOf: "2026-02-23", learned: "Questions draw replies." });
    expect(feed.review?.channels).toContainEqual(
      expect.objectContaining({ channel: "x", out: 1, removed: 0 }),
    );
    expect(feed.review).not.toHaveProperty("tried");
    expect(feed.plan).toMatchObject({
      weekOf: "2026-03-02",
      cadence: { x: 7 },
      topics: ["Setup in five minutes", "Pricing clarity"],
    });
    expect(feed.plan).not.toHaveProperty("experiment");

    // Code wrote its renderings onto the pages it owns, found by role.
    const spaceId = bot.templateSpaceId;
    if (!spaceId) throw new Error("expected the template Space");
    const section = async (role: "results" | "campaign" | "experiments", heading: string) => {
      const { page } = await f.client.pages.get({ spaceId, pageId: cmoPageId(spaceId, role) });
      const start = page.body.indexOf(heading);
      expect(start).toBeGreaterThanOrEqual(0);
      return page.body.slice(start + heading.length).split("\n## ")[0] ?? "";
    };
    const aggregate = await section("results", CMO_REVIEW_HEADINGS.results);
    expect(aggregate).toMatch(/^### Week of /m);
    expect(aggregate).toContain("Questions draw replies.");
    expect(await section("campaign", CMO_REVIEW_HEADINGS.thisWeek)).toContain("X: 7");
    expect(await section("experiments", CMO_REVIEW_HEADINGS.running)).toContain("None this week.");

    // Results counts last week as the review did, whatever zone the reader sends.
    const { weeks } = await f.client.marketingSpace.results({ botId: bot.id, timeZone: "UTC" });
    expect(weeks.at(-1)).toMatchObject({ start: "2026-03-02", out: 0 });
    expect(weeks.at(-2)).toMatchObject({ start: "2026-02-23", out: 1 });

    // Once a week: the next Measure run is offered no review, and nothing changes.
    f.clock.ms += 60 * 60_000;
    const second = offered.length;
    await f.client.schedules.runNow(target);
    expect((await f.settle(bot.id)).status).toBe("done");
    expect(offered[second]).not.toContain("plan_review");
    expect(prompts[second]).not.toContain(REVIEW_LINE);
    const again = await f.client.feed.get({ botId: bot.id });
    expect(again.review).toEqual(feed.review);
    expect(again.plan).toEqual(feed.plan);
  });
});

describe("schedules.runNow", () => {
  it("fires a schedule on request as a scheduled message, and reports a busy bot", async () => {
    const { runtime, prompts, release } = createRuntime({ hold: true });
    const f = harness({ runtime });
    await signIn(f.client);
    const { bot } = await f.client.bots.create({ name: "Scout" });
    const instruction = "Count the fictional lighthouses.";
    const { schedule } = await f.client.schedules.create({ botId: bot.id, instruction, ...DAILY });
    f.clock.ms += 60_000;

    const target = { botId: bot.id, scheduleId: schedule.id };
    const { runId } = await f.client.schedules.runNow(target);
    expect(runId).toEqual(expect.any(String));
    // Busy: the first run still holds the bot.
    expect(await f.client.schedules.runNow(target)).toEqual({ runId: null });
    release();
    expect((await f.settle(bot.id)).id).toBe(runId);

    const { messages, run } = await f.client.chat.get({ botId: bot.id });
    expect(messages[0]).toMatchObject({
      role: "user",
      runId,
      scheduleId: schedule.id,
      blocks: [{ kind: "text", text: instruction }],
    });
    // Metering reaches the wire once the run settles: one model turn, no tokens reported.
    expect(run).toMatchObject({ id: runId, status: "done", steps: 1, tokens: 0 });
    expect(prompts).toEqual([`${SCHEDULED_PROMPT_PREFIX}${instruction}`]);
    // Recorded like a fired occurrence; the next one stays where it was.
    expect((await f.client.schedules.list({ botId: bot.id })).schedules).toEqual([
      {
        ...schedule,
        lastRunAt: new Date(f.clock.ms).toISOString(),
        lastOutcome: "ran",
        updatedAt: new Date(f.clock.ms).toISOString(),
      },
    ]);

    // A schedule that is switched off can still be run by hand.
    await f.client.schedules.update({ ...target, enabled: false });
    f.clock.ms += 60_000;
    const second = await f.client.schedules.runNow(target);
    expect(second.runId).toEqual(expect.any(String));
    expect(second.runId).not.toBe(runId);
    expect((await f.settle(bot.id)).id).toBe(second.runId);
    expect((await f.client.chat.get({ botId: bot.id })).messages).toHaveLength(4);
  });

  it("is owner-scoped and gated like a send", async () => {
    const { runtime } = createRuntime();
    const f = harness({ runtime });
    await signIn(f.client);
    const { bot } = await f.client.bots.create({ name: "Scout" });
    const { bot: other } = await f.client.bots.create({ name: "Other" });
    const { schedule } = await f.client.schedules.create({
      botId: bot.id,
      instruction: "Water the fictional garden.",
      ...DAILY,
    });
    await expect(
      f.client.schedules.runNow({ botId: other.id, scheduleId: schedule.id }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      f.client.schedules.runNow({ botId: bot.id, scheduleId: randomUUID() }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    const stranger = f.another();
    await signIn(stranger);
    await expect(
      stranger.schedules.runNow({ botId: bot.id, scheduleId: schedule.id }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });

    // The plan lapses: nothing is sent, and the schedule records nothing.
    const { userId } = await f.client.auth.me();
    const team = await f.repos.teams.findByOwnerId(userId);
    const subscription = team && (await f.repos.subscriptions.findByTeamId(team.id));
    if (!subscription) throw new Error("expected the sample plan");
    await f.repos.subscriptions.save({
      ...subscription,
      currentPeriodEnd: new Date(f.clock.ms - 1),
    });
    await expect(
      f.client.schedules.runNow({ botId: bot.id, scheduleId: schedule.id }),
    ).rejects.toMatchObject({ code: "SUBSCRIPTION_REQUIRED", data: { reason: "expired" } });
    expect((await f.client.chat.get({ botId: bot.id })).messages).toEqual([]);
    expect((await f.client.schedules.list({ botId: bot.id })).schedules[0]).toMatchObject({
      lastRunAt: null,
      lastOutcome: null,
    });
  });
});

describe("schedules on a model", () => {
  it("stores an offered model on a schedule and refuses any other, never repeating it", async () => {
    const { runtime } = createRuntime();
    const f = harness({ runtime, models: MODELS });
    await signIn(f.client);
    const { bot } = await f.client.bots.create({ name: "Scout" });
    const valid = { botId: bot.id, instruction: "Tidy the fictional notes.", ...DAILY };
    const { schedule } = await f.client.schedules.create({ ...valid, model: "fictional/quick-v1" });
    expect(schedule.model).toBe("fictional/quick-v1");
    expect((await f.client.schedules.list({ botId: bot.id })).schedules).toEqual([schedule]);

    const target = { botId: bot.id, scheduleId: schedule.id };
    const switched = await f.client.schedules.update({ ...target, model: "scripted" });
    expect(switched.schedule.model).toBe("scripted");
    const cleared = await f.client.schedules.update({ ...target, model: null });
    expect(cleared.schedule).not.toHaveProperty("model");

    const unknown = "fictional/never-offered";
    const refused = await f.client.schedules.update({ ...target, model: unknown }).then(
      () => {
        throw new Error("expected the model to be refused");
      },
      (error: unknown) => error as { code: string; message: string },
    );
    expect(refused.code).toBe("BAD_REQUEST");
    expect(refused.message).not.toContain(unknown);
    await expect(f.client.schedules.create({ ...valid, model: unknown })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    expect((await f.client.schedules.list({ botId: bot.id })).schedules).toEqual([
      cleared.schedule,
    ]);
  });

  it("offers no model without a connected one", async () => {
    const f = harness({ models: MODELS });
    await signIn(f.client);
    const { bot } = await f.client.bots.create({ name: "Scout" });
    await expect(
      f.client.schedules.create({
        botId: bot.id,
        instruction: "Tidy the fictional notes.",
        ...DAILY,
        model: "scripted",
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect((await f.client.schedules.list({ botId: bot.id })).schedules).toEqual([]);
  });

  it("keeps a template's slot schedule: it shows its slot, switches off, and never deletes", async () => {
    const f = harness();
    await signIn(f.client);
    const { bot } = await f.client.bots.create({ name: "Scout" });
    // Listed in creation order: the template's slot came first.
    const at = new Date(f.clock.ms - 60_000);
    await f.repos.schedules.create({
      id: "slot-measure",
      botId: bot.id,
      instruction: "Slot Measure.",
      days: [...SCHEDULE_DAYS],
      time: "07:05",
      timeZone: "UTC",
      enabled: true,
      nextRunAt: new Date("2026-03-02T07:05:00.000Z"),
      lastRunAt: null,
      lastOutcome: null,
      useComputer: false,
      freshStart: true,
      effort: "low",
      slot: "measure",
      createdAt: at,
      updatedAt: at,
    });
    const { schedule: own } = await f.client.schedules.create({
      botId: bot.id,
      instruction: "Water the fictional garden.",
      ...DAILY,
    });
    const listed = (await f.client.schedules.list({ botId: bot.id })).schedules;
    expect(listed.map((schedule) => schedule.id)).toEqual(["slot-measure", own.id]);
    expect(listed[0]).toMatchObject({ slot: "measure", effort: "low", freshStart: true });
    expect(listed[1]).not.toHaveProperty("slot");

    const target = { botId: bot.id, scheduleId: "slot-measure" };
    await expect(f.client.schedules.delete(target)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect((await f.client.schedules.update({ ...target, enabled: false })).schedule).toMatchObject(
      { slot: "measure", enabled: false, nextRunAt: null },
    );
    expect(await f.client.schedules.delete({ botId: bot.id, scheduleId: own.id })).toEqual({
      ok: true,
    });
    expect((await f.client.schedules.list({ botId: bot.id })).schedules).toHaveLength(1);
  });
});

describe("a plan confirmed in the owner's zone", () => {
  const answer = (timeZone?: string) => ({
    blockId: plan.id,
    version: 1,
    action: "confirm" as const,
    selectedIds: ["x", "reddit"],
    ...(timeZone ? { timeZone } : {}),
  });

  it("refuses an unknown zone before storing anything", async () => {
    const { runtime } = createRuntime();
    const f = harness({ runtime });
    await signIn(f.client);
    const bot = await cmoBotWithPlan(f);
    await expect(
      f.client.chat.send({
        botId: bot.id,
        text: "Confirm",
        clientNonce: "confirm",
        marketingAnswer: answer("Mars/Olympus_Mons"),
        marketingCards: true,
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(
      (await f.repos.messages.listByBot(bot.id)).filter((message) => message.role === "user"),
    ).toHaveLength(0);
  });

  it("sets the CMO slots in that zone, which the owner can run but not delete", async () => {
    const { runtime } = createRuntime();
    const f = harness({ runtime });
    await signIn(f.client);
    const bot = await cmoBotWithPlan(f);
    await f.client.chat.send({
      botId: bot.id,
      text: "Confirm",
      clientNonce: "confirm",
      marketingAnswer: answer("Europe/London"),
      marketingCards: true,
    });
    expect((await f.settle(bot.id)).status).toBe("done");
    const { schedules } = await f.client.schedules.list({ botId: bot.id });
    expect(schedules.map((schedule) => schedule.slot).sort()).toEqual(
      CMO_SLOTS.map((slot) => slot.id).sort(),
    );
    for (const schedule of schedules) expect(schedule.timeZone).toBe("Europe/London");
    const bySlot = Object.fromEntries(schedules.map((schedule) => [schedule.slot, schedule]));
    // Measure always; the slots whose skills the plan picked; the rest off.
    expect(bySlot.measure?.enabled).toBe(true);
    expect(bySlot.social?.enabled).toBe(true);
    expect(bySlot.communities?.enabled).toBe(true);
    expect(bySlot.search?.enabled).toBe(false);
    expect(bySlot.content?.enabled).toBe(false);
    const measure = bySlot.measure;
    if (!measure) throw new Error("expected the Measure slot");
    await expect(
      f.client.schedules.delete({ botId: bot.id, scheduleId: measure.id }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(
      (await f.client.schedules.runNow({ botId: bot.id, scheduleId: measure.id })).runId,
    ).toEqual(expect.any(String));
    await f.settle(bot.id);
  });
});

describe("a saved template page", () => {
  it("outdates the open items drafted from its earlier revision, and nothing else", async () => {
    const f = harness();
    await signIn(f.client);
    const { bot } = await f.client.bots.create({
      name: "CMO",
      templateId: "cmo",
      clientNonce: "cmo",
    });
    const spaceId = bot.templateSpaceId;
    if (!spaceId) throw new Error("expected the template Space");
    const { pages } = await f.client.pages.list({ spaceId });
    const campaign = pages.find((page) => page.title === "Campaign");
    const brief = pages.find((page) => page.title === "Product brief");
    if (!campaign || !brief) throw new Error("expected the template's pages");
    const at = new Date(f.clock.ms);
    const fromPage = { pageId: campaign.id, revision: campaign.revision };
    const waiting = await seedItem(f.repos, bot.id, at, fromPage);
    const authorized = await seedItem(f.repos, bot.id, at, {
      ...fromPage,
      status: "authorized",
      path: "browser",
    });
    const published = await seedItem(f.repos, bot.id, at, {
      ...fromPage,
      status: "published",
      remoteId: "1",
    });
    const otherPage = await seedItem(f.repos, bot.id, at, {
      pageId: brief.id,
      revision: brief.revision,
    });
    const unbound = await seedItem(f.repos, bot.id, at);
    f.clock.ms += 60_000;

    const { page } = await f.client.pages.update({
      spaceId,
      pageId: campaign.id,
      revision: campaign.revision,
      body: "A fictional campaign, rewritten by the owner.",
    });
    expect(page.revision).toBe(campaign.revision + 1);
    const byId = Object.fromEntries(
      (await f.client.items.list({ botId: bot.id })).items.map((item) => [item.id, item]),
    );
    expect(byId[waiting.id]).toMatchObject({ status: "stale", version: 2 });
    expect(byId[authorized.id]).toMatchObject({ status: "stale", version: 2 });
    expect(byId[published.id]).toMatchObject({ status: "published", version: 1 });
    expect(byId[otherPage.id]).toMatchObject({ status: "waiting", version: 1 });
    expect(byId[unbound.id]).toMatchObject({ status: "waiting", version: 1 });

    // An item drafted from the page as it now stands is current, and a later save
    // of some other Space touches nothing.
    const current = await seedItem(f.repos, bot.id, new Date(f.clock.ms), {
      pageId: campaign.id,
      revision: page.revision,
    });
    const { space } = await f.client.spaces.create({ name: "Fictional notes" });
    const note = await f.client.pages.create({ spaceId: space.id, title: "Note", body: "One." });
    await f.client.pages.update({
      spaceId: space.id,
      pageId: note.page.id,
      revision: note.page.revision,
      body: "Two.",
    });
    const after = (await f.client.items.list({ botId: bot.id })).items;
    expect(after.find((item) => item.id === current.id)).toMatchObject({
      status: "waiting",
      version: 1,
    });
    expect(after.filter((item) => item.status === "stale")).toHaveLength(2);
  });
});

describe("jobs", () => {
  it("hands the bot's site snapshot request to the queue", async () => {
    const enqueued: unknown[][] = [];
    const jobs: SiteSnapshotQueue = {
      async enqueue(name, payload) {
        enqueued.push([name, payload]);
      },
    };
    const runtime: AgentRuntime = {
      inference: "standard",
      async *run({ tools, executeTool }) {
        if (tools.some((tool) => tool.name === "site_snapshot")) {
          const result = await executeTool("site_snapshot", { url: "https://example.com/" });
          yield { type: "done", text: result.isError ? "Failed." : "Queued." };
          return;
        }
        yield { type: "done", text: "No snapshot tool." };
      },
    };
    const f = harness({ runtime, jobs });
    await signIn(f.client);
    const { bot } = await f.client.bots.create({
      name: "CMO",
      templateId: "cmo",
      clientNonce: "cmo",
    });
    await f.client.chat.send({ botId: bot.id, text: "Snapshot the site.", clientNonce: "snap" });
    expect((await f.settle(bot.id)).status).toBe("done");
    // The crawl, and the search, traffic and web vitals reads that go with it.
    expect(enqueued[0]).toEqual(["site.snapshot", { botId: bot.id, url: "https://example.com/" }]);
    expect(enqueued.map(([name]) => name).sort()).toEqual([
      "analytics.pull",
      "cwv.pull",
      "site.snapshot",
    ]);
    for (const [, payload] of enqueued) expect(payload).toMatchObject({ botId: bot.id });
    const { messages } = await f.client.chat.get({ botId: bot.id });
    expect(messages.at(-1)?.blocks).toContainEqual(expect.objectContaining({ text: "Queued." }));

    // A bot without the CMO skills is never offered the tool.
    const { bot: plain } = await f.client.bots.create({ name: "Plain" });
    await f.client.chat.send({ botId: plain.id, text: "Snapshot.", clientNonce: "plain" });
    await f.settle(plain.id);
    expect(enqueued).toHaveLength(3);
  });
});
