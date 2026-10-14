import type { MarketingBlock, MessageBlock } from "@hush/contracts";
import { describe, expect, it } from "vitest";
import { cmoAutopilotSetup, savedSetupPage } from "./cmo-autopilot-setup.js";
import { cmoPageId } from "./cmo-structure.js";
import type { Bot, Message, Page } from "./domain.js";
import { createMemoryRepos } from "./memory.js";

const NOW = new Date("2026-10-13T12:00:00Z");
const bot: Bot = {
  id: "bot",
  userId: "owner",
  name: "CMO",
  character: "hush",
  description: "",
  templateId: "cmo",
  templateSpaceId: "space",
  templateSetup: "ready",
  createdAt: NOW,
};
const intent: MessageBlock = {
  kind: "text",
  text: "Server setup instruction",
  cmoSetupIntent: "autopilot",
};
const text: MessageBlock = { kind: "text", text: "Please start on autopilot." };
function message(
  seq: number,
  role: Message["role"],
  blocks: MessageBlock[],
  over: Partial<Message> = {},
): Message {
  return { id: `message-${seq}`, botId: bot.id, seq, role, blocks, createdAt: NOW, ...over };
}
const initial = () => message(1, "user", [intent]);
const plan: MarketingBlock = {
  kind: "marketing",
  id: "plan",
  version: 1,
  card: {
    type: "plan",
    objective: "Learn which product message works",
    channels: [{ id: "x", label: "X", rationale: "Existing audience", deliverable: "Drafts" }],
    metric: "Qualified replies",
    budget: "No spend",
  },
};
const autoPlan = (): MarketingBlock => ({
  ...plan,
  auto: {
    by: "autopilot",
    at: NOW.toISOString(),
    page: { spaceId: "space", pageId: cmoPageId("space", "campaign"), revision: 2 },
    workMode: "recurring",
  },
});

describe("initial CMO autopilot authority", () => {
  it("uses the first real owner message by sequence, without changing message order", () => {
    const messages = [message(8, "user", [text]), initial(), message(0, "bot", [text])];
    const ids = messages.map(({ id }) => id);
    expect(cmoAutopilotSetup(messages, bot)).toBe(true);
    expect(messages.map(({ id }) => id)).toEqual(ids);
  });
  it("never upgrades natural language, bot text, or a later owner marker into consent", () => {
    expect(cmoAutopilotSetup([message(1, "user", [text])], bot)).toBe(false);
    expect(cmoAutopilotSetup([message(0, "bot", [intent]), message(1, "user", [text])], bot)).toBe(
      false,
    );
    expect(cmoAutopilotSetup([message(1, "user", [text]), message(2, "user", [intent])], bot)).toBe(
      false,
    );
    expect(cmoAutopilotSetup([], bot)).toBe(false);
  });
  it("ignores scheduled and other-bot authority markers", () => {
    expect(cmoAutopilotSetup([message(1, "user", [intent], { scheduleId: "task" })], bot)).toBe(
      false,
    );
    expect(cmoAutopilotSetup([message(1, "user", [intent], { botId: "another" })], bot)).toBe(
      false,
    );
    expect(
      cmoAutopilotSetup([message(0, "user", [text], { scheduleId: "task" }), initial()], bot),
    ).toBe(true);
  });
  it("never delegates initial setup to a child or ordinary bot", () => {
    expect(cmoAutopilotSetup([initial()], { ...bot, parentBotId: "parent" })).toBe(false);
    expect(cmoAutopilotSetup([initial()], { ...bot, templateId: undefined })).toBe(false);
  });
  it("ends setup after a genuine bot plan autopilot receipt", () => {
    expect(cmoAutopilotSetup([initial(), message(2, "bot", [autoPlan()])], bot)).toBe(false);
  });
  it.each(["once", "recurring", undefined] as const)(
    "ends setup after owner plan confirmation (%s)",
    (workMode) => {
      const confirmed: MarketingBlock = {
        ...plan,
        response: {
          version: 1,
          action: "confirm",
          snapshot: plan.card,
          ...(workMode ? { workMode } : {}),
        },
      };
      expect(cmoAutopilotSetup([initial(), message(2, "bot", [confirmed])], bot)).toBe(false);
    },
  );
  it("ignores plan markers on owner or other-bot messages", () => {
    expect(cmoAutopilotSetup([initial(), message(2, "user", [autoPlan()])], bot)).toBe(true);
    expect(
      cmoAutopilotSetup([initial(), message(2, "bot", [autoPlan()], { botId: "another" })], bot),
    ).toBe(true);
  });
  it("keeps setup active for an unanswered plan or a requested revision", () => {
    expect(cmoAutopilotSetup([initial(), message(2, "bot", [plan])], bot)).toBe(true);
    const revision: MarketingBlock = {
      ...plan,
      response: { version: 1, action: "revise", note: "Update the audience", snapshot: plan.card },
    };
    expect(cmoAutopilotSetup([initial(), message(2, "bot", [revision])], bot)).toBe(true);
  });
  it("does not treat a saved brief as the completed plan", () => {
    const brief: MarketingBlock = {
      kind: "marketing",
      id: "brief",
      version: 1,
      card: {
        type: "brief",
        product: "Example",
        audience: "Small teams",
        promise: "Plan together",
        facts: [],
        voice: "Clear",
        constraints: [],
        assumptions: [],
      },
      auto: {
        by: "autopilot",
        at: NOW.toISOString(),
        page: { spaceId: "space", pageId: cmoPageId("space", "brief"), revision: 2 },
      },
    };
    expect(cmoAutopilotSetup([initial(), message(2, "bot", [brief])], bot)).toBe(true);
  });
});

async function fixture(cardType: "brief" | "plan" = "brief") {
  const repos = createMemoryRepos();
  await repos.bots.create(bot);
  await repos.teams.create({ id: "team", ownerId: "owner", name: "Example", createdAt: NOW });
  await repos.spaces.create({
    id: "space",
    teamId: "team",
    name: "Product",
    createdAt: NOW,
    updatedAt: NOW,
  });
  const page: Page = {
    id: cmoPageId("space", cardType === "brief" ? "brief" : "campaign"),
    teamId: "team",
    spaceId: "space",
    parentId: null,
    title: "Saved setup",
    body: "Evidence from the product website.",
    position: 0,
    revision: 2,
    updatedBy: "bot",
    createdAt: NOW,
    updatedAt: NOW,
  };
  await repos.pages.create(page);
  if (cardType === "plan") {
    await repos.pages.create({
      ...page,
      id: cmoPageId("space", "brief"),
      title: "Product brief",
      body: "## Summary\n\nA fictional planning tool for small teams.",
    });
  }
  const written = new Map([[page.id, page.revision]]);
  const read = (target = bot, type = cardType, map: ReadonlyMap<string, number> = written) =>
    savedSetupPage({ repos }, target, type, map);
  return { repos, page, written, read };
}

describe("saved setup page evidence", () => {
  it.each(["brief", "plan"] as const)(
    "returns the canonical %s receipt after a successful bot write",
    async (type) => {
      const f = await fixture(type);
      expect(await f.read()).toEqual({ spaceId: "space", pageId: f.page.id, revision: 2 });
      expect(await f.repos.pages.findById("team", f.page.id)).toEqual(f.page);
      expect([...f.written]).toEqual([[f.page.id, 2]]);
    },
  );
  it("rejects a failed write, stale revision and a write to the wrong page", async () => {
    const f = await fixture();
    expect(await f.read(bot, "brief", new Map())).toBeNull();
    expect(await f.read(bot, "brief", new Map([[f.page.id, 3]]))).toBeNull();
    expect(await f.read(bot, "brief", new Map([["unrelated-page", 2]]))).toBeNull();
    expect(await f.read(bot, "plan")).toBeNull();
  });
  it("rejects an owner edit after the bot's successful write", async () => {
    const f = await fixture();
    await f.repos.pages.update(
      { ...f.page, revision: 3, body: "Owner's correction", updatedBy: "owner" },
      2,
    );
    expect(await f.read()).toBeNull();
    expect(await f.read(bot, "brief", new Map([[f.page.id, 3]]))).toBeNull();
  });
  it.each(["owner", "blank", "starter"] as const)(
    "requires real bot content, not a %s page",
    async (mode) => {
      const f = await fixture();
      const page: Page = {
        ...f.page,
        ...(mode === "owner"
          ? { updatedBy: "owner" as const }
          : mode === "blank"
            ? { body: " \n " }
            : { revision: 1 }),
      };
      await f.repos.pages.update(page, 2);
      f.written.set(page.id, page.revision);
      expect(await f.read()).toBeNull();
    },
  );
  it.each([
    { templateSpaceId: "new-space" },
    { userId: "another-owner" },
    { parentBotId: "parent" },
    { templateId: undefined },
    { templateSetup: "pending" as const },
  ])("rechecks the live bot identity and binding (%j)", async (patch) => {
    const f = await fixture();
    await f.repos.bots.create({ ...bot, ...patch });
    expect(await f.read()).toBeNull();
  });
  it("rejects a space moved outside the owner's team or a missing page", async () => {
    const f = await fixture();
    const space = (await f.repos.spaces.findById("team", "space"))!;
    await f.repos.spaces.create({ ...space, teamId: "different-team" });
    expect(await f.read()).toBeNull();
    await f.repos.spaces.create(space);
    await f.repos.pages.deleteMany("team", [f.page.id]);
    expect(await f.read()).toBeNull();
  });
  it("rejects a canonical-looking page belonging to another space", async () => {
    const f = await fixture();
    await f.repos.pages.update({ ...f.page, spaceId: "different-space" }, 2);
    expect(await f.read()).toBeNull();
  });
  it.each(["missing", "starter", "placeholder", "blank", "other-space"] as const)(
    "does not activate a plan with a %s product brief",
    async (mode) => {
      const f = await fixture("plan");
      const briefId = cmoPageId("space", "brief");
      const brief = (await f.repos.pages.findById("team", briefId))!;
      if (mode === "missing") await f.repos.pages.deleteMany("team", [briefId]);
      else
        await f.repos.pages.update(
          {
            ...brief,
            ...(mode === "starter"
              ? { revision: 1 }
              : mode === "placeholder"
                ? { body: "## Summary\n\nNot set. Add the product and audience." }
                : mode === "blank"
                  ? { body: "## Summary\n\n \n\n## Sources\n\nA product website." }
                  : { spaceId: "another-space" }),
          },
          brief.revision,
        );
      expect(await f.read()).toBeNull();
    },
  );
  it("uses an earlier saved brief with owner corrections when plan setup resumes", async () => {
    const f = await fixture("plan");
    const brief = (await f.repos.pages.findById("team", cmoPageId("space", "brief")))!;
    await f.repos.pages.update(
      {
        ...brief,
        revision: 3,
        updatedBy: "owner",
        body: "## Summary\n\nThe owner's corrected product facts.",
      },
      brief.revision,
    );
    expect(f.written.has(brief.id)).toBe(false);
    expect(await f.read()).toEqual({ spaceId: "space", pageId: f.page.id, revision: 2 });
  });
});
