import type { MarketingAnswer, MarketingBlock } from "@hush/contracts";
import { CMO_PAGE_TITLES, CMO_SLOTS, destinationId } from "@hush/contracts";
import { describe, expect, it } from "vitest";
import { getChat, sendMessage } from "./chat.js";
import { cmoPageId } from "./cmo-structure.js";
import type { Bot, Message } from "./domain.js";
import { createBotEvents } from "./events.js";
import { createRecordingQueue, seedConnection } from "./jobs/test-support.js";
import { createLiveRuns } from "./live-runs.js";
import { createBotLocks } from "./locks.js";
import { appendUnderHeading, editSummary, VOICE_LEARNED_HEADING } from "./marketing-answer.js";
import { marketingBodyHash, marketingItemId, standingGrantId } from "./marketing-items.js";
import { createMemoryRepos } from "./memory.js";
import { createMemoryVault } from "./secret-vault.js";
import { seedEntitlement } from "./test-support.js";

const NOW = new Date("2026-10-11T12:00:00.000Z");
const PREPARATION_SLOTS = CMO_SLOTS.filter((slot) => !slot.browserExecution);
const now = () => NOW;
/** The template Space's Voice page: code finds it by this id, its role's. */
const VOICE_ID = cmoPageId("space", "voice");

/** Which slots are on, by slot id, whatever order the repo lists them in. */
function slotsOf(schedules: readonly { slot?: string; enabled: boolean }[]) {
  return Object.fromEntries(schedules.map((schedule) => [schedule.slot ?? "?", schedule.enabled]));
}
const VOICE_BODY = `How the owner sounds, learned from their edits. Read it before writing anything.

## Learned from your edits

## Never say
`;

const publishBlock: MarketingBlock = {
  kind: "marketing",
  id: "publish-card",
  version: 2,
  card: {
    type: "publish",
    objective: "Announce the fictional launch",
    items: [
      {
        id: "x-post",
        kind: "post",
        channel: "x",
        title: "Launch note",
        body: "Fictional launch copy for X, long enough to edit.",
        path: "handoff",
      },
      {
        id: "linkedin-post",
        kind: "post",
        channel: "linkedin",
        title: "Launch post",
        body: "A fictional launch post.",
        path: "browser",
        rule: "Use the approved launch copy",
      },
      {
        id: "li-post",
        kind: "post",
        channel: "linkedin",
        title: "Founder note",
        body: "Fictional founder note.",
        path: "api",
      },
    ],
  },
};
const authorize: MarketingAnswer = {
  blockId: "publish-card",
  version: 2,
  action: "authorize",
  selectedIds: ["x-post", "linkedin-post", "li-post"],
  edits: [{ id: "x-post", body: "Fictional launch copy for X, short." }],
};

const fixesBlock: MarketingBlock = {
  kind: "marketing",
  id: "fixes-card",
  version: 1,
  card: {
    type: "fixes",
    objective: "Tidy titles",
    fixes: [
      {
        id: "f1",
        url: "https://example.com/pricing",
        kind: "title",
        before: "Pricing",
        after: "Pricing – Fictional Planner",
        why: "Names the product",
        path: "cms",
      },
      {
        id: "f2",
        url: "https://example.com/",
        kind: "h1",
        before: "Welcome",
        after: "Plan the week",
        why: "Says what it does",
        path: "manual",
      },
    ],
  },
};

const planBlock: MarketingBlock = {
  kind: "marketing",
  id: "plan-card",
  version: 1,
  card: {
    type: "plan",
    objective: "Learn whether weekly planning is useful",
    channels: [
      { id: "x", label: "X", rationale: "Short updates", deliverable: "Three posts" },
      { id: "reddit", label: "Reddit", rationale: "Where gardeners ask", deliverable: "Replies" },
      { id: "newsletter", label: "Newsletter", rationale: "Owned list", deliverable: "One issue" },
    ],
    metric: "Qualified replies",
    budget: "No spend",
  },
};

const browserPlanBlock: MarketingBlock = {
  ...planBlock,
  card: {
    ...(planBlock.card as Extract<MarketingBlock["card"], { type: "plan" }>),
    channels: [
      ...(planBlock.card as Extract<MarketingBlock["card"], { type: "plan" }>).channels,
      { id: "threads", label: "Threads", rationale: "Product discussions", deliverable: "Posts" },
      { id: "instagram", label: "Instagram", rationale: "Product demos", deliverable: "Videos" },
      { id: "discord", label: "Discord", rationale: "Customer support", deliverable: "Replies" },
    ],
  },
};

async function setup(proposal: MarketingBlock, options: { template?: boolean } = {}) {
  const repos = createMemoryRepos();
  const { teamId } = await seedEntitlement(repos, "owner");
  const template = options.template !== false;
  const bot: Bot = {
    id: "bot",
    userId: "owner",
    name: "CMO",
    character: "hush",
    description: "",
    ...(template
      ? { templateId: "cmo", templateSpaceId: "space", templateSetup: "ready" as const }
      : {}),
    createdAt: NOW,
  };
  await repos.bots.create(bot);
  if (template) {
    await repos.spaces.create({
      id: "space",
      teamId,
      name: "CMO · Marketing",
      createdAt: NOW,
      updatedAt: NOW,
    });
    await repos.pages.create({
      id: VOICE_ID,
      teamId,
      spaceId: "space",
      parentId: null,
      title: CMO_PAGE_TITLES.voice,
      body: VOICE_BODY,
      position: 3,
      revision: 1,
      updatedBy: "owner",
      createdAt: NOW,
      updatedAt: NOW,
    });
  }
  const deps = {
    repos,
    events: createBotEvents(repos.events, repos.bots),
    locks: createBotLocks(),
    liveRuns: createLiveRuns(),
    now,
  };
  const propose = (block: MarketingBlock, id = block.id) =>
    repos.messages.append("bot", (seq) => ({
      id: `proposal-${id}`,
      botId: "bot",
      seq,
      role: "bot",
      blocks: [structuredClone(block)],
      createdAt: NOW,
    }));
  await propose(proposal);
  const send = (marketingAnswer: MarketingAnswer, clientNonce = "decision-nonce") =>
    sendMessage(deps, {
      userId: "owner",
      botId: "bot",
      clientNonce,
      text: "",
      marketingAnswer,
    });
  const voice = async () => (await repos.pages.findById(teamId, VOICE_ID))?.body ?? "";
  return { repos, deps, teamId, bot, propose, send, voice };
}

describe("what an owner's decision sets in motion", () => {
  it("authorize creates one ledger row per selected item, once, even when the send replays", async () => {
    const f = await setup(publishBlock, { template: false });
    const first = await f.send(authorize);
    const items = await f.repos.marketingItems.listByBot("bot");
    expect(items.map((item) => item.id).sort()).toEqual(
      ["x-post", "linkedin-post", "li-post"]
        .map((id) => marketingItemId("bot", "publish-card", id))
        .sort(),
    );
    expect(items.find((item) => item.channel === "x")).toMatchObject({
      status: "waiting",
      path: "handoff",
      body: "Fictional launch copy for X, short.",
      bodyHash: marketingBodyHash("Fictional launch copy for X, short."),
      blockId: "publish-card",
    });
    // The card's own copy is kept as what the bot proposed, so the owner's edit shows.
    const x = items.find((item) => item.channel === "x");
    expect(x?.proposedHash).toBe(
      marketingBodyHash("Fictional launch copy for X, long enough to edit."),
    );
    const browser = items.find(
      (item) => item.id === marketingItemId("bot", "publish-card", "linkedin-post"),
    );
    expect(browser?.proposedHash).toBe(browser?.bodyHash);
    expect(browser).toMatchObject({
      status: "waiting",
      path: "handoff",
      rule: "Use the approved launch copy",
    });
    expect(
      items.find((item) => item.id === marketingItemId("bot", "publish-card", "li-post")),
    ).toMatchObject({
      status: "waiting",
      path: "handoff",
    });
    expect(await f.send(authorize)).toEqual({
      runId: first.runId,
      messageId: expect.any(String),
      replayed: true,
    });
    expect(await f.repos.marketingItems.listByBot("bot")).toHaveLength(3);
    // No Space: nothing to learn into, and no schedule either.
    expect(await f.repos.schedules.listByBot("bot")).toEqual([]);
  });

  it("stores an item bound to a fixed page unbound, and keeps an ordinary page binding", async () => {
    const card = publishBlock.card as Extract<MarketingBlock["card"], { type: "publish" }>;
    const bound: MarketingBlock = {
      ...publishBlock,
      card: {
        ...card,
        items: card.items.map((entry) =>
          entry.id === "linkedin-post"
            ? { ...entry, pageId: cmoPageId("space", "campaign"), revision: 1 }
            : entry.id === "x-post"
              ? { ...entry, pageId: "page-article", revision: 2 }
              : entry,
        ),
      },
    };
    const f = await setup(bound);
    await f.send(authorize);
    const items = await f.repos.marketingItems.listByBot("bot");
    const browser = items.find(
      (item) => item.id === marketingItemId("bot", "publish-card", "linkedin-post"),
    );
    expect(browser).not.toHaveProperty("pageId");
    expect(browser).not.toHaveProperty("revision");
    expect(items.find((item) => item.channel === "x")).toMatchObject({
      pageId: "page-article",
      revision: 2,
    });
  });

  it("apply creates a site fix per selected fix", async () => {
    const f = await setup(fixesBlock);
    await f.send({ blockId: "fixes-card", version: 1, action: "apply", selectedIds: ["f2"] });
    const items = await f.repos.marketingItems.listByBot("bot");
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      id: marketingItemId("bot", "fixes-card", "f2"),
      kind: "fix",
      channel: "site",
      status: "waiting",
      path: "handoff",
      url: "https://example.com/",
      body: "h1 on https://example.com/: Welcome → Plan the week",
    });
    expect(await f.voice()).toBe(VOICE_BODY);
  });

  it("notes each edit on the Voice page without the original, and only once", async () => {
    const f = await setup(publishBlock);
    await f.send(authorize);
    const body = await f.voice();
    expect(
      body,
    ).toBe(`How the owner sounds, learned from their edits. Read it before writing anything.

## Learned from your edits

- 2026-10-11: x/Launch note: -4 +1 words: "long enough to edit." → "short."

## Never say
`);
    expect(body).not.toContain("Fictional launch copy for X, long enough to edit.");
    const page = (await f.repos.pages.findById(f.teamId, VOICE_ID))!;
    expect(page).toMatchObject({ revision: 2, updatedBy: "bot" });
    expect((await f.repos.events.listSince("bot", 0)).map((event) => event.type)).toEqual([
      "space.changed",
      "message.updated",
      "message.created",
    ]);
    await f.send(authorize);
    expect(await f.voice()).toBe(body);
    expect((await f.repos.pages.findById(f.teamId, VOICE_ID))?.revision).toBe(2);
  });

  it("learns from draft edits too, and stays quiet when the Space has no Voice page", async () => {
    const drafts: MarketingBlock = {
      kind: "marketing",
      id: "draft-card",
      version: 1,
      card: {
        type: "drafts",
        objective: "Explain shared planning",
        drafts: [
          { id: "li", channel: "LinkedIn", title: "Launch note", body: "We built a planner." },
        ],
      },
    };
    const answer: MarketingAnswer = {
      blockId: "draft-card",
      version: 1,
      action: "approve",
      selectedIds: ["li"],
      edits: [{ id: "li", body: "We built a planner for shared gardens." }],
    };
    const f = await setup(drafts);
    await f.send(answer);
    expect(await f.voice()).toContain(
      '- 2026-10-11: LinkedIn/Launch note: -1 +4 words: "planner." → "planner for shared gardens."',
    );
    const bare = await setup(drafts);
    await bare.repos.pages.deleteMany(bare.teamId, [VOICE_ID]);
    await expect(bare.send(answer)).resolves.toMatchObject({ replayed: false });
    expect(await bare.repos.marketingItems.listByBot("bot")).toEqual([]);
  });

  it("confirming a plan enables its channel skills and sets the slots in the owner's zone", async () => {
    const f = await setup(planBlock);
    await f.send({
      blockId: "plan-card",
      version: 1,
      action: "confirm",
      selectedIds: ["x", "reddit", "newsletter"],
      timeZone: "Europe/London",
    });
    const schedules = await f.repos.schedules.listByBot("bot");
    expect(slotsOf(schedules)).toEqual({
      measure: true,
      search: false,
      communities: true,
      social: true,
      content: false,
    });
    expect(schedules.every((schedule) => schedule.timeZone === "Europe/London")).toBe(true);
    expect(schedules).toHaveLength(PREPARATION_SLOTS.length);
    expect(
      (await f.repos.skills.listByBot("bot")).map((skill) => [skill.skillId, skill.enabled]),
    ).toEqual([
      ["reddit", true],
      ["x", true],
    ]);
    const stored = (await f.repos.messages.listByBot("bot"))[0]?.blocks[0] as MarketingBlock;
    expect(JSON.stringify(stored.response)).not.toContain("Europe/London");
    const user = (await f.repos.messages.listByBot("bot"))[1] as Message;
    expect(JSON.stringify(user)).not.toContain("Europe/London");

    // A later plan keeping only X quiets Communities; the Reddit skill stays on.
    const run = (await f.repos.runs.findLatestByBot("bot"))!;
    await f.repos.runs.update({ ...run, status: "done", finishedAt: NOW });
    await f.propose({ ...structuredClone(planBlock), id: "plan-card-2" });
    await f.send(
      {
        blockId: "plan-card-2",
        version: 1,
        action: "confirm",
        selectedIds: ["x"],
        timeZone: "Europe/London",
      },
      "second-plan",
    );
    const after = await f.repos.schedules.listByBot("bot");
    expect(after.map((schedule) => schedule.id).sort()).toEqual(
      schedules.map((schedule) => schedule.id).sort(),
    );
    expect(slotsOf(after)).toEqual({
      measure: true,
      search: false,
      communities: false,
      social: true,
      content: false,
    });
    expect(await f.repos.skills.find("bot", "reddit")).toMatchObject({ enabled: true });
    // A completed older receipt is a retry, not permission to restore its plan.
    await f.send({
      blockId: "plan-card",
      version: 1,
      action: "confirm",
      selectedIds: ["x", "reddit", "newsletter"],
      timeZone: "Asia/Tokyo",
    });
    expect(await f.repos.schedules.listByBot("bot")).toEqual(after);
  });

  it("records run-once plans without creating schedules and binds retries to that mode", async () => {
    const f = await setup(planBlock);
    const answer: MarketingAnswer = {
      blockId: "plan-card",
      version: 1,
      action: "confirm",
      selectedIds: ["x"],
      workMode: "once",
    };
    await f.send(answer);
    expect(await f.repos.schedules.listByBot("bot")).toEqual([]);
    const proposal = (await f.repos.messages.listByBot("bot"))[0]?.blocks[0] as MarketingBlock;
    expect(proposal.response?.workMode).toBe("once");
    await expect(f.send({ ...answer, workMode: "recurring" })).rejects.toThrow(
      "This marketing card cannot accept that response",
    );
    expect(await f.repos.schedules.listByBot("bot")).toEqual([]);
  });

  it("grants publishing only to owner-selected platforms and cannot replay an old grant over review", async () => {
    const f = await setup(browserPlanBlock);
    const answer: MarketingAnswer = {
      blockId: "plan-card",
      version: 1,
      action: "confirm",
      workMode: "recurring",
      executionMode: "publish_and_reply",
      selectedIds: ["x", "threads", "discord"],
      timeZone: "Africa/Lagos",
    };
    const sent = await f.send(answer);
    const schedules = await f.repos.schedules.listByBot("bot");
    expect(slotsOf(schedules)).toEqual({
      measure: true,
      search: false,
      communities: false,
      social: true,
      content: false,
      growth: true,
      engagement: true,
    });
    for (const schedule of schedules.filter((entry) =>
      ["growth", "engagement"].includes(entry.slot ?? ""),
    )) {
      expect(schedule).toMatchObject({
        useComputer: true,
        freshStart: true,
        timeZone: "Africa/Lagos",
      });
      expect(schedule.instruction).toContain("these channels only: x, threads, discord.");
    }
    const stored = (await f.repos.messages.listByBot("bot"))[0]?.blocks[0] as MarketingBlock;
    expect(stored.response).toMatchObject({
      workMode: "recurring",
      executionMode: "publish_and_reply",
      selectedIds: ["x", "threads", "discord"],
    });
    expect(stored.response?.snapshot.type).toBe("plan");
    if (stored.response?.snapshot.type === "plan") {
      expect(stored.response.snapshot.channels.map((channel) => channel.id)).toEqual([
        "x",
        "threads",
        "discord",
      ]);
    }
    const ownerMessage = (await f.repos.messages.listByBot("bot"))[1];
    const receipt = ownerMessage?.blocks[0];
    expect(ownerMessage?.role).toBe("user");
    expect(receipt?.kind === "text" && receipt.marketingReceipt?.response.executionMode).toBe(
      "publish_and_reply",
    );
    expect(await f.send(answer)).toEqual({
      runId: sent.runId,
      messageId: sent.messageId,
      replayed: true,
    });
    expect(await f.repos.schedules.listByBot("bot")).toEqual(schedules);
    await expect(f.send({ ...answer, executionMode: "review" })).rejects.toThrow(
      "This marketing card cannot accept that response",
    );
    expect(await f.repos.marketingItems.listByBot("bot")).toEqual([]);
    expect(await f.repos.standingGrants.listByBot("bot")).toEqual([]);

    const run = (await f.repos.runs.findLatestByBot("bot"))!;
    await f.repos.runs.update({ ...run, status: "done", finishedAt: NOW });
    await f.propose({ ...structuredClone(browserPlanBlock), id: "review-plan" });
    await f.send(
      {
        ...answer,
        blockId: "review-plan",
        executionMode: "review",
      },
      "review-decision",
    );
    const reviewed = await f.repos.schedules.listByBot("bot");
    expect(slotsOf(reviewed)).toMatchObject({ growth: false, engagement: false, social: true });
    for (const schedule of reviewed.filter((entry) =>
      ["growth", "engagement"].includes(entry.slot ?? ""),
    )) {
      expect(schedule.nextRunAt).toBeNull();
      expect(schedule.instruction).toContain("No browser publishing is authorized");
    }
    await f.send(answer);
    expect(await f.repos.schedules.listByBot("bot")).toEqual(reviewed);
  });

  it("recovers browser authority from the durable owner receipt after a lost response write", async () => {
    const f = await setup(browserPlanBlock);
    const answer: MarketingAnswer = {
      blockId: "plan-card",
      version: 1,
      action: "confirm",
      workMode: "recurring",
      executionMode: "publish_and_reply",
      selectedIds: ["threads"],
      timeZone: "Africa/Lagos",
    };
    const update = f.repos.messages.update.bind(f.repos.messages);
    let failOnce = true;
    f.repos.messages.update = async (message) => {
      if (!failOnce) return update(message);
      failOnce = false;
      throw new Error("response write lost");
    };
    await expect(f.send(answer)).rejects.toThrow("response write lost");
    const created = await f.repos.schedules.listByBot("bot");
    expect(created).toHaveLength(CMO_SLOTS.length);
    const chat = await getChat(f.deps, { userId: "owner", botId: "bot" });
    expect(chat.recoveredRunId).toBeDefined();
    const recovered = await f.repos.schedules.listByBot("bot");
    expect(recovered.map((schedule) => schedule.id)).toEqual(
      created.map((schedule) => schedule.id),
    );
    for (const schedule of recovered.filter((entry) =>
      ["growth", "engagement"].includes(entry.slot ?? ""),
    )) {
      expect(schedule).toMatchObject({ enabled: true, timeZone: "Africa/Lagos" });
      expect(schedule.instruction).toContain("these channels only: threads.");
    }
    const stored = (await f.repos.messages.listByBot("bot"))[0]?.blocks[0] as MarketingBlock;
    expect(stored.response).toMatchObject({
      executionMode: "publish_and_reply",
      selectedIds: ["threads"],
    });
    await expect(f.send({ ...answer, selectedIds: ["threads", "instagram"] })).rejects.toThrow(
      "This marketing card cannot accept that response",
    );
    expect(await f.repos.schedules.listByBot("bot")).toEqual(recovered);
  });

  it.each([
    { workMode: "once" as const, selectedIds: ["threads"] },
    { selectedIds: ["threads"] },
    { workMode: "recurring" as const, selectedIds: ["newsletter"] },
  ])(
    "rejects browser authority without a recurring plan and selected supported channel: %j",
    async (choice) => {
      const f = await setup(browserPlanBlock);
      await expect(
        f.send({
          blockId: "plan-card",
          version: 1,
          action: "confirm",
          executionMode: "publish_and_reply",
          ...choice,
        }),
      ).rejects.toThrow("This marketing card cannot accept that response");
      expect(await f.repos.schedules.listByBot("bot")).toEqual([]);
      expect(await f.repos.messages.listByBot("bot")).toHaveLength(1);
    },
  );

  it("heals a decision whose response write was lost, without doubling its effects", async () => {
    const f = await setup(publishBlock);
    const update = f.repos.messages.update.bind(f.repos.messages);
    let lost = true;
    f.repos.messages.update = async (message) => {
      if (!lost) return update(message);
      lost = false;
      throw new Error("storage lost");
    };
    await expect(f.send(authorize)).rejects.toThrow("storage lost");
    // The owner's message is durable and the effects already stand; the card is not yet marked.
    expect(await f.repos.marketingItems.listByBot("bot")).toHaveLength(3);
    expect(await f.voice()).toContain("- 2026-10-11: x/Launch note:");
    const card = () =>
      f.repos.messages.listByBot("bot").then((list) => list[0]?.blocks[0] as MarketingBlock);
    expect((await card()).response).toBeUndefined();
    const snapshot = await getChat(f.deps, { userId: "owner", botId: "bot" });
    expect(snapshot.recoveredRunId).toBeDefined();
    expect((await card()).response?.action).toBe("authorize");
    expect(await f.repos.marketingItems.listByBot("bot")).toHaveLength(3);
    expect((await f.repos.pages.findById(f.teamId, VOICE_ID))?.revision).toBe(2);
  });

  it("keeps recovered slots in their zone and lets a replayed send place them in its own", async () => {
    const confirm: MarketingAnswer = {
      blockId: "plan-card",
      version: 1,
      action: "confirm",
      selectedIds: ["x"],
      timeZone: "Europe/London",
    };
    // Lost after the slots were placed: the recovery, which carries no zone, leaves them in London.
    const f = await setup(planBlock);
    const update = f.repos.messages.update.bind(f.repos.messages);
    let lost = true;
    f.repos.messages.update = async (message) => {
      if (!lost) return update(message);
      lost = false;
      throw new Error("storage lost");
    };
    await expect(f.send(confirm)).rejects.toThrow("storage lost");
    await getChat(f.deps, { userId: "owner", botId: "bot" });
    const recovered = await f.repos.schedules.listByBot("bot");
    expect(recovered).toHaveLength(PREPARATION_SLOTS.length);
    expect(recovered.every((schedule) => schedule.timeZone === "Europe/London")).toBe(true);
    expect(slotsOf(recovered)).toMatchObject({ measure: true, social: true });

    // Lost before any slot existed: the owner's retry, with the same nonce, carries the zone.
    const g = await setup(planBlock);
    const create = g.repos.schedules.create.bind(g.repos.schedules);
    let refused = true;
    g.repos.schedules.create = async (schedule) => {
      if (!refused) return create(schedule);
      refused = false;
      throw new Error("storage lost");
    };
    await expect(g.send(confirm)).rejects.toThrow("storage lost");
    expect(await g.repos.schedules.listByBot("bot")).toEqual([]);
    expect(await g.send(confirm)).toMatchObject({ replayed: false });
    const replayed = await g.repos.schedules.listByBot("bot");
    expect(replayed).toHaveLength(PREPARATION_SLOTS.length);
    expect(replayed.every((schedule) => schedule.timeZone === "Europe/London")).toBe(true);
  });

  it("confirming a brief, or a plan on a bot without the template, sets no slot", async () => {
    const plain = await setup(planBlock, { template: false });
    await plain.send({
      blockId: "plan-card",
      version: 1,
      action: "confirm",
      selectedIds: ["x"],
      timeZone: "UTC",
    });
    expect(await plain.repos.schedules.listByBot("bot")).toEqual([]);
    expect(await plain.repos.skills.listByBot("bot")).toEqual([]);
    const brief: MarketingBlock = {
      kind: "marketing",
      id: "brief-card",
      version: 1,
      card: {
        type: "brief",
        product: "Fictional garden planner",
        audience: "Community gardens",
        promise: "Plan weekly jobs",
        facts: [],
        voice: "Clear",
        constraints: [],
        assumptions: [],
      },
    };
    const f = await setup(brief);
    await f.send({ blockId: "brief-card", version: 1, action: "confirm", timeZone: "UTC" });
    expect(await f.repos.schedules.listByBot("bot")).toEqual([]);
  });
});

describe("editSummary", () => {
  it("names the changed span with counts, never quoting a body rewritten whole", () => {
    expect(editSummary("same words here", "same words here")).toBe("no change");
    expect(editSummary("The quick brown fox jumps", "The slow brown fox jumps")).toBe(
      '-1 +1 words: "quick" → "slow"',
    );
    expect(editSummary("Keep this short", "Keep this")).toBe('-1 +0 words: cut "short"');
    expect(editSummary("Keep this", "Keep this short and sweet")).toBe(
      '-0 +3 words: added "short and sweet"',
    );
    const rewritten = editSummary("Original secret copy", "Entirely new words now");
    expect(rewritten).toBe('-3 +4 words: rewrote it; now "Entirely new words now"');
    expect(rewritten).not.toContain("secret");
    const long = editSummary("a b c", `a ${"word ".repeat(80)}c`);
    expect(long.length).toBeLessThanOrEqual(200);
    expect(long).toMatch(/…"$/);
  });
});

describe("appendUnderHeading", () => {
  it("adds lines at the end of the section, or the section itself when missing", () => {
    expect(appendUnderHeading(VOICE_BODY, VOICE_LEARNED_HEADING, ["- one"])).toBe(
      `How the owner sounds, learned from their edits. Read it before writing anything.

## Learned from your edits

- one

## Never say
`,
    );
    const filled = appendUnderHeading(
      "## Learned from your edits\n\n- one\n\n## Never say\n\n- hype\n",
      VOICE_LEARNED_HEADING,
      ["- two", "- three"],
    );
    expect(filled).toBe(
      "## Learned from your edits\n\n- one\n- two\n- three\n\n## Never say\n\n- hype\n",
    );
    expect(appendUnderHeading("Intro.\n", "## Notes", ["- one"])).toBe(
      "Intro.\n\n## Notes\n\n- one\n",
    );
    expect(appendUnderHeading("", "## Notes", ["- one"])).toBe("## Notes\n\n- one\n");
    expect(appendUnderHeading("## Notes\n\n- one", "## Notes", ["- two"])).toBe(
      "## Notes\n\n- one\n- two\n",
    );
    expect(appendUnderHeading(VOICE_BODY, VOICE_LEARNED_HEADING, [])).toBe(VOICE_BODY);
  });
});

describe("api items, their delivery and standing grants", () => {
  const ACCOUNT = destinationId("conn-1", "account");
  const BLOG = destinationId("conn-1", "blog");
  const ELSEWHERE = destinationId("conn-9", "blog");
  const DAY = 86_400_000;
  const apiCard = (id: string): MarketingBlock => ({
    kind: "marketing",
    id,
    version: 1,
    card: {
      type: "publish",
      objective: "Ship the launch",
      items: [
        {
          id: "x-post",
          kind: "post",
          channel: "x",
          title: "Launch note",
          body: "Fictional launch copy for X.",
          path: "api",
          destinationId: ACCOUNT,
        },
        {
          id: "article",
          kind: "article",
          channel: "cms",
          title: "Why quiet planning works",
          body: "Fictional article body.",
          path: "api",
          destinationId: BLOG,
        },
        {
          id: "orphan",
          kind: "article",
          channel: "cms",
          title: "Elsewhere",
          body: "Fictional article for a site that is not connected.",
          path: "api",
          destinationId: ELSEWHERE,
        },
      ],
    },
  });
  const all = ["x-post", "article", "orphan"];

  async function connected() {
    const f = await setup(apiCard("api-card"));
    await seedConnection(f.repos, createMemoryVault(), NOW, { botId: "bot", userId: "owner" });
    const queue = createRecordingQueue();
    const deps = { ...f.deps, jobs: queue };
    const send = (answer: MarketingAnswer, clientNonce = "decision-nonce") =>
      sendMessage(deps, {
        userId: "owner",
        botId: "bot",
        clientNonce,
        text: "",
        marketingAnswer: answer,
      });
    const settle = async () => {
      const run = (await f.repos.runs.findLatestByBot("bot"))!;
      await f.repos.runs.update({ ...run, status: "done", finishedAt: NOW });
    };
    const grants = () => f.repos.standingGrants.listByBot("bot");
    return { ...f, queue, send, settle, grants };
  }
  const itemsById = async (repos: ReturnType<typeof createMemoryRepos>) =>
    Object.fromEntries(
      (await repos.marketingItems.listByBot("bot")).map((item) => [item.id, item]),
    );
  const idOf = (block: string, entry: string) => marketingItemId("bot", block, entry);

  it("authorize queues api items at connected destinations and hands off the rest, replay included", async () => {
    const f = await connected();
    const first = await f.send({
      blockId: "api-card",
      version: 1,
      action: "authorize",
      selectedIds: all,
    });
    const items = await itemsById(f.repos);
    expect(items[idOf("api-card", "x-post")]).toMatchObject({
      status: "authorized",
      path: "api",
      destinationId: ACCOUNT,
    });
    expect(items[idOf("api-card", "article")]).toMatchObject({
      status: "authorized",
      path: "api",
      destinationId: BLOG,
    });
    expect(items[idOf("api-card", "orphan")]).toMatchObject({ status: "waiting", path: "handoff" });
    expect(items[idOf("api-card", "orphan")]).not.toHaveProperty("destinationId");
    expect(f.queue.jobs).toEqual([
      { name: "publish.deliver", payload: { botId: "bot", itemId: idOf("api-card", "x-post") } },
      { name: "publish.deliver", payload: { botId: "bot", itemId: idOf("api-card", "article") } },
    ]);
    // A completed receipt replays no effects; the durable ledger scan recovers lost jobs.
    expect(
      await f.send({ blockId: "api-card", version: 1, action: "authorize", selectedIds: all }),
    ).toEqual({
      runId: first.runId,
      messageId: expect.any(String),
      replayed: true,
    });
    expect(Object.keys(await itemsById(f.repos))).toHaveLength(3);
    expect(f.queue.jobs).toHaveLength(2);
    expect(await f.grants()).toEqual([]);
  });

  it("the owner's pick wins: by hand for one, a destination for another", async () => {
    const f = await connected();
    await f.send({
      blockId: "api-card",
      version: 1,
      action: "authorize",
      selectedIds: ["x-post", "orphan"],
      destinations: [
        { id: "x-post", destinationId: null },
        { id: "orphan", destinationId: BLOG },
      ],
    });
    const items = await itemsById(f.repos);
    expect(items[idOf("api-card", "x-post")]).toMatchObject({ status: "waiting", path: "handoff" });
    expect(items[idOf("api-card", "orphan")]).toMatchObject({
      status: "authorized",
      path: "api",
      destinationId: BLOG,
    });
    expect(f.queue.jobs.map((job) => job.payload.itemId)).toEqual([idOf("api-card", "orphan")]);
  });

  it("creates the card's standing grant once, superseding a live one there, never for a handed-off destination", async () => {
    const f = await connected();
    const grant = { scope: "cms_drafts" as const, destinationId: BLOG, days: 30, cap: 5 };
    await f.send({
      blockId: "api-card",
      version: 1,
      action: "authorize",
      selectedIds: all,
      standingGrant: grant,
    });
    expect(await f.grants()).toEqual([
      {
        id: standingGrantId("bot", "api-card"),
        botId: "bot",
        scope: "cms_drafts",
        destinationId: BLOG,
        cap: 5,
        expiresAt: new Date(NOW.getTime() + 30 * DAY),
        createdAt: NOW,
        revokedAt: null,
      },
    ]);
    await f.send({
      blockId: "api-card",
      version: 1,
      action: "authorize",
      selectedIds: all,
      standingGrant: grant,
    });
    expect(await f.grants()).toHaveLength(1);
    // The receipt names the grant without the destination id.
    const receipt = (await f.repos.messages.listByBot("bot")).find(
      (message) => message.role === "user",
    );
    expect(JSON.stringify(receipt)).toContain(
      "Standing grant: drafts at the chosen destination for 30 days, up to 5 items a day.",
    );

    await f.settle();
    await f.propose(apiCard("api-card-2"));
    await f.send(
      {
        blockId: "api-card-2",
        version: 1,
        action: "authorize",
        selectedIds: ["article"],
        standingGrant: { ...grant, cap: 2, days: 7 },
      },
      "second",
    );
    const after = await f.grants();
    expect(
      after.map((entry) => [
        entry.id === standingGrantId("bot", "api-card"),
        entry.cap,
        entry.revokedAt,
      ]),
    ).toEqual([
      [true, 5, NOW],
      [false, 2, null],
    ]);

    // A grant at a destination whose item was handed off is not made.
    await f.settle();
    await f.propose(apiCard("api-card-3"));
    await f.send(
      {
        blockId: "api-card-3",
        version: 1,
        action: "authorize",
        selectedIds: ["orphan"],
        standingGrant: { scope: "cms_drafts", destinationId: ELSEWHERE, days: 30, cap: 5 },
      },
      "third",
    );
    expect(await f.grants()).toHaveLength(2);
    expect((await itemsById(f.repos))[idOf("api-card-3", "orphan")]).toMatchObject({
      path: "handoff",
    });
  });
});
