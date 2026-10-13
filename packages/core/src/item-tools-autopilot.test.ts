import type { AutopilotScope } from "@hush/contracts";
import { destinationId, X_POST_MILLICENTS } from "@hush/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentToolResult } from "./agent.js";
import type * as AutopilotService from "./autopilot-service.js";
import { covers, pauseAutopilot, routeProposal } from "./autopilot-service.js";
import { cmoPageId } from "./cmo-structure.js";
import type { MarketingItem, StandingGrant } from "./domain.js";
import type { ItemToolOptions, ProposeOptions } from "./item-tools.js";
import {
  draftGrantDestinations,
  executeItemTool,
  isProposal,
  PROPOSE_DAILY_LIMITS,
  proposedOnDay,
  proposeItem,
} from "./item-tools.js";
import { createRecordingQueue, seedConnection } from "./jobs/test-support.js";
import { createBotLocks } from "./locks.js";
import { marketingBodyHash, marketingItemId } from "./marketing-items.js";
import { createMemoryRepos } from "./memory.js";
import { createCriticMemory, reviewPublishCopy } from "./proposal-review.js";
import { createMemoryVault } from "./secret-vault.js";
import { seedEntitlement } from "./test-support.js";

// The gate as the service decides it, unless a test says otherwise.
vi.mock("./autopilot-service.js", async (importOriginal) => {
  const actual = await importOriginal<typeof AutopilotService>();
  return {
    ...actual,
    covers: vi.fn(actual.covers),
    routeProposal: vi.fn(actual.routeProposal),
  };
});

afterEach(() => {
  vi.mocked(covers).mockClear();
  vi.mocked(routeProposal).mockClear();
});

// A Sunday, noon UTC: outside the default quiet hours (9 PM to 8 AM).
const NOW = new Date("2026-10-11T12:00:00.000Z");
const DAY = 86_400_000;
const HOUR = 3_600_000;
const SOCIAL = destinationId("conn-1", "account");
const BLOG = destinationId("conn-1", "blog");
const cmo = { id: "bot", userId: "owner", templateSpaceId: "space" };
const DAY_KEY = "2026-10-11";

function textOf(result: AgentToolResult): string {
  return result.parts.map((part) => (part.type === "text" ? part.text : "")).join("\n");
}

const idFor = (channel: string, body: string, day = DAY_KEY) =>
  marketingItemId("bot", `propose:${channel}:${day}`, marketingBodyHash(body));

const xPost = (body: string, over: Record<string, unknown> = {}) => ({
  channel: "x",
  kind: "post",
  title: "Launch note",
  body,
  ...over,
});

/** The run's review as the executor wires it: `sure` is the critic's explicit PASS. */
const sureReview: NonNullable<ProposeOptions["review"]> = async () => ({ ok: true, sure: true });

async function setup(options: { connections?: "one" | "two-cms" | "two-x" } = {}) {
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
  await seedConnection(repos, vault, NOW, { botId: "bot", userId: "owner" });
  if (options.connections === "two-x") {
    await seedConnection(repos, vault, NOW, {
      id: "conn-2",
      botId: "bot",
      userId: "owner",
      destinations: [{ target: "account", kind: "social", name: "Second account" }],
    });
  }
  if (options.connections === "two-cms") {
    await seedConnection(repos, vault, NOW, {
      id: "conn-2",
      botId: "bot",
      userId: "owner",
      destinations: [{ target: "blog", kind: "cms", name: "Second blog" }],
    });
  }
  const clock = { now: NOW };
  const queue = createRecordingQueue();
  const deps = { repos, now: () => clock.now, jobs: queue, locks: createBotLocks() };
  const call = (
    name: "propose_post" | "propose_article",
    input: unknown,
    extra: Partial<ItemToolOptions> = {},
  ) => executeItemTool(deps, cmo, name, input, { propose: true, timeZone: "UTC", ...extra });
  const page = async (id: string, body: string, parentId = cmoPageId("space", "media")) => {
    const stored = {
      id,
      teamId,
      spaceId: "space",
      parentId,
      title: `Article ${id}`,
      body,
      position: 0,
      revision: 1,
      updatedBy: "bot" as const,
      createdAt: NOW,
      updatedAt: NOW,
    };
    await repos.pages.create(stored);
    return stored;
  };
  /** A live 30-day mandate of `scope` at its destination, as Allow writes it. */
  const mandate = async (scope: AutopilotScope, over: Partial<StandingGrant> = {}) => {
    const grant: StandingGrant = {
      id: `mandate-${scope}`,
      botId: "bot",
      scope,
      destinationId: scope === "x_posts" ? SOCIAL : BLOG,
      cap: scope === "x_posts" ? 2 : 1,
      holdMinutes: scope === "x_posts" ? 120 : 240,
      minGapMinutes: scope === "x_posts" ? 180 : 720,
      ...(scope === "x_posts" ? { feeCapMillicents: 500_000 } : {}),
      consentVersion: 1,
      expiresAt: new Date(NOW.getTime() + 30 * DAY),
      createdAt: new Date(NOW.getTime() - DAY),
      revokedAt: null,
      ...over,
    };
    await repos.standingGrants.create(grant);
    return grant;
  };
  /** An item on the ledger; the defaults are a post the owner sent from the Feed last week. */
  let seq = 0;
  const ledger = async (over: Partial<MarketingItem> = {}) => {
    seq += 1;
    const body = over.body ?? `Earlier fictional post number ${seq} about charts.`;
    const item: MarketingItem = {
      id: `earlier-${seq}`,
      botId: "bot",
      kind: "post",
      channel: "x",
      status: "published",
      path: "api",
      destinationId: SOCIAL,
      title: "Earlier note",
      body,
      bodyHash: marketingBodyHash(body),
      proposedHash: marketingBodyHash(body),
      approvedAt: new Date(NOW.getTime() - 7 * DAY),
      publishedAt: new Date(NOW.getTime() - 7 * DAY),
      remoteId: "1234567890",
      checks: [],
      metrics: [],
      version: 2,
      createdAt: new Date(NOW.getTime() - 7 * DAY),
      updatedAt: new Date(NOW.getTime() - 7 * DAY),
      ...over,
    };
    await repos.marketingItems.create(item);
    return item;
  };
  return { repos, deps, clock, queue, call, page, mandate, ledger };
}

describe("proposeItem and the autopilot gate", () => {
  it("creates an auto route scheduled under the mandate and queues it at its time", async () => {
    const t = await setup();
    const grant = await t.mandate("x_posts");
    const at = new Date("2026-10-13T18:30:00.000Z");
    vi.mocked(covers).mockResolvedValueOnce({ covered: true, cap: 2 });
    vi.mocked(routeProposal).mockImplementationOnce(async (_deps, input) => {
      const route = { kind: "auto" as const, grant, scheduledFor: at };
      await input.onAuto?.(route);
      return route;
    });
    const body = "Slack water tables for Example Co sailors.";
    const result = await t.call("propose_post", xPost(body), { timeZone: "America/New_York" });
    const id = marketingItemId("bot", "propose:x:2026-10-11", marketingBodyHash(body));
    expect(textOf(result)).toBe(
      `Scheduled ${id}; it goes out Tue 2:30 PM unless your owner stops it.`,
    );
    const stored = await t.repos.marketingItems.findById(id);
    expect(stored).toMatchObject({
      status: "scheduled",
      path: "api",
      destinationId: SOCIAL,
      grantId: grant.id,
      scheduledFor: at,
      bodyHash: marketingBodyHash(body),
      proposedHash: marketingBodyHash(body),
    });
    // A bot decision is never the owner's approval.
    expect(stored).not.toHaveProperty("approvedAt");
    expect(stored).not.toHaveProperty("needs");
    expect(t.queue.jobs).toEqual([
      { name: "publish.deliver", payload: { botId: "bot", itemId: id }, runAt: at },
    ]);
    // The gate read the row it would create, and the run's review.
    expect(vi.mocked(routeProposal).mock.calls[0]?.[1]).toMatchObject({
      bot: cmo,
      draft: { channel: "x", kind: "post", path: "api", destinationId: SOCIAL, body },
      criticPassed: false,
      competitors: [],
    });
  });

  it("holds an ask route with its chip, and refuses what the gate refuses", async () => {
    const t = await setup();
    vi.mocked(routeProposal).mockResolvedValueOnce({ kind: "ask", needs: "first_post" });
    const body = "Tide tables you can read at a glance.";
    expect(textOf(await t.call("propose_post", xPost(body)))).toBe(
      `Proposed ${idFor("x", body)}; it waits for your owner (First post).`,
    );
    expect(await t.repos.marketingItems.findById(idFor("x", body))).toMatchObject({
      status: "proposed",
      needs: "first_post",
    });
    expect(await t.repos.marketingItems.findById(idFor("x", body))).not.toHaveProperty("grantId");
    // A plain ask is slice 1's proposal, word for word.
    vi.mocked(routeProposal).mockResolvedValueOnce({ kind: "ask" });
    const plain = "Spring tides and your moorings.";
    expect(textOf(await t.call("propose_post", xPost(plain)))).toBe(
      `Proposed ${idFor("x", plain)}; it waits for your owner in the Feed.`,
    );
    expect(await t.repos.marketingItems.findById(idFor("x", plain))).not.toHaveProperty("needs");
    const refusal = "X is full: 2 queued to go out. Propose nothing more on X until they do.";
    vi.mocked(routeProposal).mockResolvedValueOnce({ kind: "refuse", message: refusal });
    const refused = await t.call("propose_post", xPost("Harbour charts compared."));
    expect(refused).toEqual({ parts: [{ type: "text", text: refusal }], isError: true });
    expect(await t.repos.marketingItems.listByBot("bot")).toHaveLength(2);
    expect(t.queue.jobs).toEqual([]);
    // Only the gate writes a scheduled row: an "auto" it did not write sends nothing.
    const grant = await t.mandate("x_posts");
    vi.mocked(routeProposal).mockResolvedValueOnce({
      kind: "auto",
      grant,
      scheduledFor: new Date(NOW.getTime() + 2 * HOUR),
    });
    const unwritten = await t.call("propose_post", xPost("Neap tides, gently explained."));
    expect(unwritten.isError).toBe(true);
    expect(await t.repos.marketingItems.listByBot("bot")).toHaveLength(2);
    expect(t.queue.jobs).toEqual([]);
  });

  it("asks the gate only for an X post or an article an adapter carries", async () => {
    const t = await setup();
    // LinkedIn, Reddit and handoffs never go out under a mandate: the gate is never asked.
    expect(
      (await t.call("propose_post", xPost("A founder note on tides.", { channel: "linkedin" })))
        .isError,
    ).toBeUndefined();
    expect(
      (
        await t.call("propose_post", {
          channel: "reddit",
          kind: "post",
          title: "Question",
          body: "How do you read tide tables? I work on Example Co.",
          community: "r/sailing",
          rule: "Be kind.",
        })
      ).isError,
    ).toBeUndefined();
    expect(covers).not.toHaveBeenCalled();
    expect(routeProposal).not.toHaveBeenCalled();
    expect(await t.repos.marketingItems.listByBot("bot")).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ channel: "linkedin", status: "proposed" }),
        expect.objectContaining({ channel: "reddit", status: "waiting", path: "handoff" }),
      ]),
    );
    // An X post is.
    await t.call("propose_post", xPost("Slack water explained."));
    expect(covers).toHaveBeenCalledWith(expect.anything(), {
      botId: "bot",
      channel: "x",
      destinationId: SOCIAL,
    });
    expect(routeProposal).toHaveBeenCalledTimes(1);
  });

  it("refuses an article page outside Media before anything reaches the gate (X5)", async () => {
    const t = await setup();
    await t.mandate("cms_publish");
    await t.page("loose", "An article saved in the wrong place.", cmoPageId("space", "campaign"));
    expect(textOf(await t.call("propose_article", { pageId: "loose" }))).toBe(
      "Save the article as its own page under Media first.",
    );
    expect(covers).not.toHaveBeenCalled();
    expect(routeProposal).not.toHaveBeenCalled();
    expect(await t.repos.marketingItems.listByBot("bot")).toEqual([]);
  });

  it("raises the day's limit to the mandate's cap and drops the waiting cap while covered", async () => {
    const t = await setup();
    const grant = await t.mandate("x_posts", { cap: 5 });
    const bodies = [
      "Morning tides on the north coast.",
      "Why datum matters for small boats.",
      "Three apps compared for harbour charts.",
      "Slack water explained in one chart.",
      "Spring tides and what they mean for moorings.",
      "A sixth idea for the same day.",
    ];
    vi.mocked(covers).mockResolvedValue({ covered: true, cap: 5 });
    vi.mocked(routeProposal).mockImplementation(async (_deps, input) => {
      const route = {
        kind: "auto" as const,
        grant,
        scheduledFor: new Date(input.draft.createdAt.getTime() + 2 * HOUR),
      };
      await input.onAuto?.(route);
      return route;
    });
    try {
      // max(3, 5) today; nothing waits for the owner, so no waiting cap either.
      for (const body of bodies.slice(0, 5)) {
        expect((await t.call("propose_post", xPost(body))).isError).toBeUndefined();
      }
      expect(textOf(await t.call("propose_post", xPost(bodies[5]!)))).toBe(
        "Today's limit for X is reached (5). Propose nothing more on X today.",
      );
    } finally {
      vi.mocked(covers).mockReset();
      vi.mocked(routeProposal).mockReset();
    }
  });

  it("keeps the waiting cap and slice 1's limit while not covered (a paused mandate)", async () => {
    const t = await setup();
    vi.mocked(covers).mockResolvedValue({ covered: false, cap: 0 });
    vi.mocked(routeProposal).mockResolvedValue({ kind: "ask", needs: "paused" });
    try {
      for (const body of [
        "Morning tides on the north coast.",
        "Why datum matters for small boats.",
        "Three apps compared for harbour charts.",
      ]) {
        expect((await t.call("propose_post", xPost(body))).isError).toBeUndefined();
      }
      t.clock.now = new Date(NOW.getTime() + DAY);
      expect(textOf(await t.call("propose_post", xPost("Slack water explained.")))).toBe(
        "X is full: 3 wait for your owner. Propose nothing more on X until they decide.",
      );
    } finally {
      vi.mocked(covers).mockReset();
      vi.mocked(routeProposal).mockReset();
    }
  });

  it("keeps the waiting cap for a hold the gate found paused after covers looked", async () => {
    const t = await setup();
    for (const n of [1, 2, 3]) {
      await t.ledger({
        body: `A held fictional post number ${n} about moorings.`,
        status: "proposed",
        needs: "paused",
        approvedAt: undefined,
        publishedAt: undefined,
        remoteId: undefined,
        createdAt: new Date(NOW.getTime() - DAY),
        version: 1,
      });
    }
    // Covered when the limits were read; paused by the time the gate decided.
    vi.mocked(covers).mockResolvedValueOnce({ covered: true, cap: 2 });
    vi.mocked(routeProposal).mockResolvedValueOnce({ kind: "ask", needs: "paused" });
    const body = "Harbour charts compared for weekend sailors.";
    expect(textOf(await t.call("propose_post", xPost(body)))).toBe(
      "X is full: 3 wait for your owner. Propose nothing more on X until they decide.",
    );
    expect(await t.repos.marketingItems.findById(idFor("x", body))).toBeNull();
    // Other holds never wait on the cap while covered.
    vi.mocked(covers).mockResolvedValueOnce({ covered: true, cap: 2 });
    vi.mocked(routeProposal).mockResolvedValueOnce({ kind: "ask", needs: "sensitive" });
    await t.call("propose_post", xPost(body));
    expect(await t.repos.marketingItems.findById(idFor("x", body))).toMatchObject({
      needs: "sensitive",
    });
  });

  it("checks in R1's order: the destination, then the article's page", async () => {
    const t = await setup({ connections: "two-cms" });
    await t.page("loose", "An article saved in the wrong place.", cmoPageId("space", "campaign"));
    // Two blogs and none named: where it goes is settled first.
    expect(textOf(await t.call("propose_article", { pageId: "loose" }))).toMatch(
      /^Name the destination: /,
    );
    expect(textOf(await t.call("propose_article", { pageId: "loose", destinationId: BLOG }))).toBe(
      "Save the article as its own page under Media first.",
    );
  });

  it("checks the duplicate guard before the time window", async () => {
    const t = await setup();
    const body = "Tide tables you can read at a glance, made for harbour masters.";
    await t.call("propose_post", xPost(body));
    t.clock.now = new Date(NOW.getTime() + DAY);
    expect(
      textOf(
        await t.call("propose_post", xPost(`${body}!`, { scheduledFor: "2020-01-01T00:00:00Z" })),
      ),
    ).toBe("Too close to a post from 2026-10-11; say something new.");
  });

  it("hands the gate the run's verdict and the Competitors page's names", async () => {
    const t = await setup();
    const unsure = await proposeItem(t.deps, cmo, xPost("Charts at a glance.") as never, {
      review: async () => ({ ok: true, sure: false }),
      competitors: ["Example Rival"],
    });
    expect(unsure.ok).toBe(true);
    expect(vi.mocked(routeProposal).mock.calls[0]?.[1]).toMatchObject({
      criticPassed: false,
      competitors: ["Example Rival"],
    });
    await proposeItem(t.deps, cmo, xPost("Harbour charts compared.") as never, {
      review: sureReview,
    });
    expect(vi.mocked(routeProposal).mock.calls[1]?.[1]).toMatchObject({
      criticPassed: true,
      competitors: [],
    });
  });
});

describe("what counts as a proposal", () => {
  it("counts scheduled rows, not a grant's draft or a card's item", () => {
    const hash = marketingBodyHash("x");
    expect(isProposal({ proposedHash: hash })).toBe(true);
    // Autopilot keeps the copy it proposed, and its mandate.
    expect(isProposal({ proposedHash: hash, grantId: "mandate" } as never)).toBe(true);
    expect(isProposal({ blockId: "card", proposedHash: hash })).toBe(false);
    // A grant's draft carries no proposed copy.
    expect(isProposal({})).toBe(false);
  });

  it("leaves stale copy out of the day's count, so a rewrite can be proposed again", async () => {
    const t = await setup();
    const article = await t.page("a1", "# Reading tides\n\nA long article body.");
    const first = await proposeItem(t.deps, cmo, { channel: "cms", pageId: "a1" });
    expect(first).toMatchObject({ ok: true, existing: false });
    const row = first.ok ? first.item : null;
    // The bot rewrote the page: the queued copy went stale and never went out.
    await t.repos.marketingItems.update({ ...row!, status: "stale" });
    await t.repos.pages.update(
      { ...article, body: "# Reading tides\n\nAn entirely new piece on charts.", revision: 2 },
      1,
    );
    const items = await t.repos.marketingItems.listByBot("bot");
    expect(proposedOnDay(items, "cms", NOW, "UTC")).toEqual([]);
    expect(await proposeItem(t.deps, cmo, { channel: "cms", pageId: "a1" })).toMatchObject({
      ok: true,
      existing: false,
      item: { revision: 2, status: "proposed" },
    });
    expect(PROPOSE_DAILY_LIMITS.cms).toBe(1);
  });
});

describe("drafts and live articles at one CMS (R18)", () => {
  it("leaves a destination under a live cms_publish mandate out of the drafts grant", async () => {
    const t = await setup();
    await t.repos.standingGrants.create({
      id: "drafts",
      botId: "bot",
      scope: "cms_drafts",
      destinationId: BLOG,
      cap: 2,
      expiresAt: new Date(NOW.getTime() + DAY),
      createdAt: NOW,
      revokedAt: null,
    });
    expect((await draftGrantDestinations(t.deps, "bot")).map((entry) => entry.name)).toEqual([
      "Fake blog",
    ]);
    const live = await t.mandate("cms_publish");
    expect(await draftGrantDestinations(t.deps, "bot")).toEqual([]);
    await t.page("a1", "An article about reading the tides.");
    expect(
      textOf(
        await executeItemTool(t.deps, cmo, "publish_draft", { pageId: "a1" }, { drafts: true }),
      ),
    ).toBe("Your owner has not granted drafts anywhere.");
    // Once the mandate ends, drafts go there again.
    await t.repos.standingGrants.revoke("bot", live.id, NOW);
    expect(await draftGrantDestinations(t.deps, "bot")).toHaveLength(1);
  });
});

describe("under a real mandate", () => {
  it("schedules an X post that passed every check, spaced and held, under the mandate", async () => {
    const t = await setup();
    const grant = await t.mandate("x_posts");
    await t.ledger();
    const body = "Slack water tables for Example Co sailors.";
    const result = await t.call("propose_post", xPost(body), { review: sureReview });
    // Held 2 h from noon: Sunday 2:00 PM.
    expect(textOf(result)).toBe(
      `Scheduled ${idFor("x", body)}; it goes out Sun 2:00 PM unless your owner stops it.`,
    );
    expect(await t.repos.marketingItems.findById(idFor("x", body))).toMatchObject({
      status: "scheduled",
      grantId: grant.id,
      scheduledFor: new Date(NOW.getTime() + 2 * HOUR),
    });
    expect(t.queue.jobs).toEqual([
      {
        name: "publish.deliver",
        payload: { botId: "bot", itemId: idFor("x", body) },
        runAt: new Date(NOW.getTime() + 2 * HOUR),
      },
    ]);
    // The next one keeps the channel's gap: three hours later.
    const next = "Harbour charts compared for weekend sailors.";
    await t.call("propose_post", xPost(next), { review: sureReview });
    expect(await t.repos.marketingItems.findById(idFor("x", next))).toMatchObject({
      status: "scheduled",
      scheduledFor: new Date(NOW.getTime() + 5 * HOUR),
    });
  });

  it("writes the scheduled row before the gate lets go, so a Pause meanwhile returns it", async () => {
    const t = await setup();
    await t.mandate("x_posts");
    await t.ledger();
    // The owner pauses while the gate is deciding; the pause waits for the gate's lock.
    let pausing: Promise<unknown> | null = null;
    const owned = t.repos.marketingItems.hasOwnerPublished.bind(t.repos.marketingItems);
    t.repos.marketingItems.hasOwnerPublished = async (botId, channel) => {
      pausing ??= pauseAutopilot(t.deps, { userId: "owner", botId: "bot" });
      return owned(botId, channel);
    };
    // A slow write, so a pause that did not wait for it would run ahead of the row.
    const create = t.repos.marketingItems.create.bind(t.repos.marketingItems);
    t.repos.marketingItems.create = async (item) => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      return create(item);
    };
    const body = "Slack water tables for Example Co sailors.";
    const result = await t.call("propose_post", xPost(body), { review: sureReview });
    expect(textOf(result)).toMatch(/^Scheduled /);
    await pausing;
    // The pause saw the row and handed it back: nothing stays queued while paused.
    expect(await t.repos.marketingItems.findById(idFor("x", body))).toMatchObject({
      status: "proposed",
      needs: "paused",
    });
    expect(await t.repos.marketingItems.findById(idFor("x", body))).not.toHaveProperty(
      "scheduledFor",
    );
  });

  it("holds what the owner must see first: a first post, sensitive copy, copy without a PASS", async () => {
    const t = await setup();
    await t.mandate("x_posts");
    const first = "Slack water tables for Example Co sailors.";
    expect(textOf(await t.call("propose_post", xPost(first), { review: sureReview }))).toBe(
      `Proposed ${idFor("x", first)}; it waits for your owner (First post).`,
    );
    await t.ledger();
    const sensitive = "Get 20% off tide tables this weekend.";
    await t.call("propose_post", xPost(sensitive), { review: sureReview });
    expect(await t.repos.marketingItems.findById(idFor("x", sensitive))).toMatchObject({
      status: "proposed",
      needs: "sensitive",
    });
    // No review this run, or one that is not sure: Check this.
    const unchecked = "Harbour charts compared for weekend sailors.";
    await t.call("propose_post", xPost(unchecked));
    expect(await t.repos.marketingItems.findById(idFor("x", unchecked))).toMatchObject({
      status: "proposed",
      needs: "check",
    });
  });

  it("holds sensitive copy as sensitive even while the mandate is paused", async () => {
    const t = await setup();
    await t.mandate("x_posts", { pausedAt: NOW, pauseReason: "refused" });
    await t.ledger();
    const sensitive = "A prayer for calm seas and quiet harbours.";
    await t.call("propose_post", xPost(sensitive), { review: sureReview });
    expect(await t.repos.marketingItems.findById(idFor("x", sensitive))).toMatchObject({
      needs: "sensitive",
    });
    const calm = "Harbour charts compared for weekend sailors.";
    await t.call("propose_post", xPost(calm), { review: sureReview });
    expect(await t.repos.marketingItems.findById(idFor("x", calm))).toMatchObject({
      needs: "paused",
    });
  });

  it("refuses with the gate's words once the queue is full, and plainly asks at another account", async () => {
    const t = await setup();
    await t.mandate("x_posts");
    await t.ledger();
    for (const body of ["Morning tides on the north coast.", "Why datum matters for boats."]) {
      await t.call("propose_post", xPost(body), { review: sureReview });
    }
    const full = await t.call("propose_post", xPost("Three apps compared for charts."), {
      review: sureReview,
    });
    expect(full).toEqual({
      parts: [
        {
          type: "text",
          text: "X is full: 2 queued to go out. Propose nothing more on X until they do.",
        },
      ],
      isError: true,
    });
    expect(
      (await t.repos.marketingItems.listByBot("bot")).filter((item) => item.status === "scheduled"),
    ).toHaveLength(2);
  });

  it("holds an X post over the fee limit, tripping the limit only when a plain post can't fit", async () => {
    const t = await setup();
    const grant = await t.mandate("x_posts", { feeCapMillicents: 100_000 });
    await t.ledger();
    // Spent under this mandate: a plain post still fits, a three-part thread does not.
    await t.ledger({
      approvedAt: undefined,
      grantId: grant.id,
      chargedMillicents: 100_000 - 2 * X_POST_MILLICENTS,
      publishedAt: new Date(NOW.getTime() - DAY),
    });
    const thread = ["a".repeat(250), "b".repeat(250), "c".repeat(250)].join("\n\n");
    await t.call("propose_post", xPost(thread), { review: sureReview });
    expect(await t.repos.marketingItems.findById(idFor("x", thread))).toMatchObject({
      status: "proposed",
      needs: "budget",
    });
    expect(
      (await t.repos.standingGrants.listByBot("bot")).find((g) => g.id === grant.id),
    ).not.toHaveProperty("pauseReason");
    // Spent so far that even a plain post can't fit: held, and the fee limit pauses X.
    await t.ledger({
      approvedAt: undefined,
      grantId: grant.id,
      chargedMillicents: 2 * X_POST_MILLICENTS,
      publishedAt: new Date(NOW.getTime() - DAY),
    });
    const plain = "Harbour charts compared for weekend sailors.";
    await t.call("propose_post", xPost(plain), { review: sureReview });
    expect(await t.repos.marketingItems.findById(idFor("x", plain))).toMatchObject({
      needs: "budget",
    });
    expect(
      (await t.repos.standingGrants.listByBot("bot")).find((g) => g.id === grant.id),
    ).toMatchObject({ pauseReason: "spend" });
  });

  it("holds copy the critic flagged this run, again or under a new title, for the owner (Check this)", async () => {
    const flagged = "Tide tables you can read at a glance, made for harbour masters.";
    /** A run whose critic flags the first copy it reads and passes the rest. */
    const run = () => {
      let calls = 0;
      const memory = createCriticMemory();
      const review: NonNullable<ProposeOptions["review"]> = (card) =>
        reviewPublishCopy(
          {
            critic: {
              async review() {
                calls += 1;
                return calls === 1
                  ? { verdict: "flag", reasons: ["p1: reads like an ad"] }
                  : { verdict: "pass" };
              },
            },
          },
          {
            voice: { neverSay: [] },
            learned: async () => [],
            again: "propose",
            signal: new AbortController().signal,
          },
          card,
          memory,
        );
      return { review, calls: () => calls };
    };
    // The same copy again: the owner decides it.
    const again = await setup();
    await again.mandate("x_posts");
    await again.ledger();
    const first = run();
    expect(
      (await again.call("propose_post", xPost(flagged), { review: first.review })).isError,
    ).toBe(true);
    await again.call("propose_post", xPost(flagged), { review: first.review });
    expect(await again.repos.marketingItems.findById(idFor("x", flagged))).toMatchObject({
      status: "proposed",
      needs: "check",
    });
    expect(first.calls()).toBe(1);
    // A fresh PASS under a new label is still the flagged copy.
    const relabel = await setup();
    await relabel.mandate("x_posts");
    await relabel.ledger();
    const second = run();
    expect(
      (await relabel.call("propose_post", xPost(flagged), { review: second.review })).isError,
    ).toBe(true);
    await relabel.call("propose_post", xPost(flagged, { title: "A new label" }), {
      review: second.review,
    });
    expect(await relabel.repos.marketingItems.findById(idFor("x", flagged))).toMatchObject({
      status: "proposed",
      title: "A new label",
      needs: "check",
    });
    expect(second.calls()).toBe(2);
  });

  it("holds copy the run's critic was unsure of (Check this)", async () => {
    const t = await setup();
    await t.mandate("x_posts");
    await t.ledger();
    const body = "Harbour charts compared for weekend sailors.";
    await t.call("propose_post", xPost(body), { review: async () => ({ ok: true, sure: false }) });
    expect(await t.repos.marketingItems.findById(idFor("x", body))).toMatchObject({
      status: "proposed",
      needs: "check",
    });
  });

  it("refuses with the gate's words when no open time remains before the post would expire", async () => {
    const t = await setup();
    await t.mandate("x_posts", { cap: 1 });
    await t.ledger();
    // The owner's own approved posts take each day's one send until past the post's expiry.
    for (let day = 0; day < 4; day += 1) {
      await t.ledger({
        status: "authorized",
        blockId: `card-${day}`,
        proposedHash: undefined,
        publishedAt: undefined,
        remoteId: undefined,
        scheduledFor: new Date(NOW.getTime() + day * DAY + 3 * HOUR),
        createdAt: NOW,
      });
    }
    const refused = await t.call("propose_post", xPost("Slack water explained."), {
      review: sureReview,
    });
    expect(refused).toEqual({
      parts: [
        {
          type: "text",
          text: "X has no open time before this would expire. Propose nothing more on X today.",
        },
      ],
      isError: true,
    });
    expect(await t.repos.marketingItems.findById(idFor("x", "Slack water explained."))).toBeNull();
  });

  it("lets held proposals wait without blocking the channel, unless the mandate is paused", async () => {
    const held = (t: Awaited<ReturnType<typeof setup>>) =>
      Promise.all(
        [1, 2, 3].map((n) =>
          t.ledger({
            body: `A held fictional post number ${n} about moorings.`,
            status: "proposed",
            needs: "sensitive",
            approvedAt: undefined,
            publishedAt: undefined,
            remoteId: undefined,
            createdAt: new Date(NOW.getTime() - DAY),
            version: 1,
          }),
        ),
      );
    const body = "Harbour charts compared for weekend sailors.";
    const open = await setup();
    await open.mandate("x_posts");
    await open.ledger();
    await held(open);
    await open.call("propose_post", xPost(body), { review: sureReview });
    expect(await open.repos.marketingItems.findById(idFor("x", body))).toMatchObject({
      status: "scheduled",
    });
    const paused = await setup();
    await paused.mandate("x_posts", { pausedAt: NOW, pauseReason: "refused" });
    await paused.ledger();
    await held(paused);
    expect(textOf(await paused.call("propose_post", xPost(body), { review: sureReview }))).toBe(
      "X is full: 3 wait for your owner. Propose nothing more on X until they decide.",
    );
  });

  it("asks plainly for a post to another account than the mandate's", async () => {
    const t = await setup({ connections: "two-x" });
    await t.mandate("x_posts");
    await t.ledger();
    const body = "Slack water tables for Example Co sailors.";
    const other = destinationId("conn-2", "account");
    await t.call("propose_post", xPost(body, { destinationId: other }), { review: sureReview });
    const stored = await t.repos.marketingItems.findById(idFor("x", body));
    expect(stored).toMatchObject({ status: "proposed", destinationId: other });
    expect(stored).not.toHaveProperty("needs");
    expect(stored).not.toHaveProperty("grantId");
  });

  it("schedules an article page under Media at a CMS under cms_publish (X5)", async () => {
    const t = await setup();
    const grant = await t.mandate("cms_publish");
    // The owner published an article there before.
    await t.ledger({
      kind: "article",
      channel: "cms",
      destinationId: BLOG,
      remoteId: "post-1",
      url: "https://example.com/blog/earlier",
    });
    await t.page("a1", "# Reading tides\n\nA long article body about tides and datums.");
    const id = marketingItemId("bot", "propose:cms", "a1:1");
    expect(textOf(await t.call("propose_article", { pageId: "a1" }, { review: sureReview }))).toBe(
      `Scheduled ${id}; it goes out Sun 4:00 PM unless your owner stops it.`,
    );
    expect(await t.repos.marketingItems.findById(id)).toMatchObject({
      kind: "article",
      channel: "cms",
      status: "scheduled",
      destinationId: BLOG,
      grantId: grant.id,
      pageId: "a1",
      revision: 1,
    });
  });

  it("checks the whole article page that goes live, not the ledger's clip of it", async () => {
    const t = await setup();
    await t.mandate("cms_publish");
    await t.ledger({
      kind: "article",
      channel: "cms",
      destinationId: BLOG,
      remoteId: "post-1",
      url: "https://example.com/blog/earlier",
    });
    // Past the ledger's 4,000 characters, the page says something the owner must see first.
    const calm = "Tides rise and fall twice a day along the harbour wall. ".repeat(80);
    const body = `# Reading tides\n\n${calm}\n\nEnd with a prayer for calm seas.`;
    expect(body.length).toBeGreaterThan(4_000);
    await t.page("a1", body);
    const cards: string[] = [];
    await t.call(
      "propose_article",
      { pageId: "a1" },
      {
        review: async (card) => {
          cards.push(card.items[0]?.body ?? "");
          return { ok: true, sure: true };
        },
      },
    );
    const id = marketingItemId("bot", "propose:cms", "a1:1");
    const stored = await t.repos.marketingItems.findById(id);
    expect(stored).toMatchObject({ status: "proposed", needs: "sensitive" });
    // The ledger keeps a clip without the line that holds it.
    expect(stored?.body.length).toBeLessThanOrEqual(4_000);
    expect(stored?.body).not.toContain("prayer");
    // The lint and the critic read the page as it would go live.
    expect(cards).toEqual([body]);
    expect(vi.mocked(routeProposal).mock.calls[0]?.[1].draft.body).toBe(body);
  });

  it("holds an article longer than the critic reads whole, whatever it answered (Check this)", async () => {
    const run = (critic: { calls: number }) => {
      const memory = createCriticMemory();
      const review: NonNullable<ProposeOptions["review"]> = (card) =>
        reviewPublishCopy(
          {
            critic: {
              async review() {
                critic.calls += 1;
                return { verdict: "pass" };
              },
            },
          },
          {
            voice: { neverSay: [] },
            learned: async () => [],
            again: "propose",
            signal: new AbortController().signal,
          },
          card,
          memory,
        );
      return review;
    };
    const t = await setup();
    await t.mandate("cms_publish");
    await t.ledger({
      kind: "article",
      channel: "cms",
      destinationId: BLOG,
      remoteId: "post-1",
      url: "https://example.com/blog/earlier",
    });
    const critic = { calls: 0 };
    // Read whole: a PASS vouches, and it goes out under the mandate.
    await t.page("a1", `# Reading tides\n\n${"Slack water comes twice a day. ".repeat(200)}`);
    await t.call("propose_article", { pageId: "a1" }, { review: run(critic) });
    expect(
      await t.repos.marketingItems.findById(marketingItemId("bot", "propose:cms", "a1:1")),
    ).toMatchObject({ status: "scheduled" });
    // Too long to read whole: the owner sees it first.
    const later = await setup();
    await later.mandate("cms_publish");
    await later.ledger({
      kind: "article",
      channel: "cms",
      destinationId: BLOG,
      remoteId: "post-1",
      url: "https://example.com/blog/earlier",
    });
    await later.page("a2", `# Reading tides\n\n${"Neap tides are gentler. ".repeat(1_000)}`);
    await later.call("propose_article", { pageId: "a2" }, { review: run(critic) });
    expect(
      await later.repos.marketingItems.findById(marketingItemId("bot", "propose:cms", "a2:1")),
    ).toMatchObject({ status: "proposed", needs: "check" });
    expect(critic.calls).toBe(2);
  });
});
