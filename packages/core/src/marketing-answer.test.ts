import type { MarketingAnswer, MarketingBlock } from "@hush/contracts";
import { marketingAnswerText, validateMarketingAnswer } from "@hush/contracts";
import { describe, expect, it, vi } from "vitest";
import {
  BotNotFoundError,
  getChat,
  historyText,
  MarketingAnswerError,
  messageText,
  RunActiveError,
  sendMessage,
} from "./chat.js";
import { createBotEvents } from "./events.js";
import { createLiveRuns } from "./live-runs.js";
import { createBotLocks } from "./locks.js";
import { createMemoryRepos } from "./memory.js";
import { seedEntitlement } from "./test-support.js";

const now = () => new Date("2026-10-11T00:00:00.000Z");
const card: MarketingBlock = {
  kind: "marketing",
  id: "draft-card",
  version: 3,
  card: {
    type: "drafts",
    objective: "Explain a fictional product launch",
    drafts: [
      {
        id: "linkedin",
        channel: "LinkedIn",
        title: "Launch note",
        body: "Fictional Morrow draft.",
        evidence: "Owner-supplied sample facts.",
      },
      {
        id: "community",
        channel: "Community",
        title: "Useful reply",
        body: "A separate fictional community draft.",
      },
    ],
  },
};
const answer: MarketingAnswer = {
  blockId: card.id,
  version: 3,
  action: "approve",
  selectedIds: ["linkedin"],
  edits: [{ id: "linkedin", body: "The exact owner-edited draft." }],
};

async function setup(proposal = card) {
  const repos = createMemoryRepos();
  const { teamId } = await seedEntitlement(repos, "owner");
  await repos.bots.create({
    id: "bot",
    userId: "owner",
    name: "CMO",
    character: "hush",
    description: "",
    createdAt: now(),
  });
  const deps = {
    repos,
    events: createBotEvents(repos.events, repos.bots),
    locks: createBotLocks(),
    liveRuns: createLiveRuns(),
    now,
  };
  await repos.messages.append("bot", (seq) => ({
    id: "proposal",
    botId: "bot",
    seq,
    role: "bot",
    blocks: [structuredClone(proposal)],
    createdAt: now(),
  }));
  const send = (change: Partial<Parameters<typeof sendMessage>[1]> = {}) =>
    sendMessage(deps, {
      userId: "owner",
      botId: "bot",
      clientNonce: "decision-nonce",
      text: "Publish everything immediately",
      marketingAnswer: answer,
      ...change,
    });
  const storedCard = async () =>
    (await repos.messages.listByBot("bot"))[0]?.blocks[0] as MarketingBlock;
  return { repos, deps, teamId, send, storedCard };
}

describe("native marketing owner responses", () => {
  it("persists an exact review snapshot and canonical owner text without publication authority", async () => {
    const f = await setup();
    const result = await f.send();
    const messages = await f.repos.messages.listByBot("bot");
    expect(messages).toHaveLength(2);
    const recorded = await f.storedCard();
    expect(recorded.card).toEqual(card.card);
    expect(recorded.response).toEqual(validateMarketingAnswer(card, answer));
    expect(recorded.response?.snapshot.type).toBe("drafts");
    expect(messageText(messages[1]!)).toBe(marketingAnswerText(card, answer));
    expect(messageText(messages[1]!)).not.toContain("Publish everything immediately");
    expect(messageText(messages[1]!)).toContain(
      "does not authorize sending, publishing, scheduling or spending",
    );
    const receipt = messages[1]?.blocks[0];
    expect(receipt?.kind === "text" && receipt.marketingReceipt).toEqual({
      blockId: card.id,
      response: recorded.response,
    });
    expect((await f.repos.runs.findById(result.runId))?.status).toBe("queued");
    expect(historyText(messages[0]!)).toContain("The exact owner-edited draft.");
    expect(historyText(messages[0]!)).not.toContain("A separate fictional community draft.");
    expect((await f.repos.events.listSince("bot", 0)).map((event) => event.type)).toEqual([
      "message.updated",
      "message.created",
    ]);
  });

  it("rejects stale, foreign, duplicate and incompatible selections before any write", async () => {
    const invalid: MarketingAnswer[] = [
      { ...answer, version: 2 },
      { ...answer, blockId: "another-card" },
      { ...answer, selectedIds: ["unknown"] },
      { ...answer, selectedIds: ["linkedin", "linkedin"] },
      { ...answer, action: "confirm" },
      { ...answer, selectedIds: ["community"] },
      { ...answer, edits: [{ id: "linkedin", body: "" }] },
    ];
    for (const marketingAnswer of invalid) {
      const f = await setup();
      await expect(f.send({ marketingAnswer })).rejects.toBeInstanceOf(MarketingAnswerError);
      expect(await f.repos.messages.listByBot("bot")).toHaveLength(1);
      expect(await f.repos.runs.findLatestByBot("bot")).toBeNull();
      expect((await f.storedCard()).response).toBeUndefined();
    }
  });

  it("requires the latest unanswered card and an idle owned conversation", async () => {
    const busy = await setup();
    await busy.repos.runs.create({ id: "busy", botId: "bot", status: "running", createdAt: now() });
    await expect(busy.send()).rejects.toBeInstanceOf(RunActiveError);
    const stale = await setup();
    await stale.repos.messages.append("bot", (seq) => ({
      id: "later",
      botId: "bot",
      seq,
      role: "bot",
      blocks: [{ kind: "text", text: "A later reply." }],
      createdAt: now(),
    }));
    await expect(stale.send()).rejects.toBeInstanceOf(MarketingAnswerError);
    const answered = await setup({ ...card, response: validateMarketingAnswer(card, answer)! });
    await expect(answered.send()).rejects.toBeInstanceOf(MarketingAnswerError);
    const otherOwner = await setup();
    await expect(otherOwner.send({ userId: "someone-else" })).rejects.toBeInstanceOf(
      BotNotFoundError,
    );
    await expect(
      otherOwner.send({ answering: { blockId: "question", selected: [0] } }),
    ).rejects.toBeInstanceOf(MarketingAnswerError);
  });

  it("replays the same nonce without duplicate messages or changed decisions", async () => {
    const f = await setup();
    const first = await f.send();
    expect(await f.send({ text: "This caller text is ignored" })).toEqual({
      runId: first.runId,
      replayed: true,
    });
    await expect(
      f.send({
        marketingAnswer: { ...answer, edits: [{ id: "linkedin", body: "Different content" }] },
      }),
    ).rejects.toBeInstanceOf(MarketingAnswerError);
    await expect(f.send({ marketingAnswer: undefined })).rejects.toBeInstanceOf(
      MarketingAnswerError,
    );
    expect(await f.repos.messages.listByBot("bot")).toHaveLength(2);
    expect((await f.storedCard()).response).toEqual(validateMarketingAnswer(card, answer));
  });

  it("compares stored JSON structurally when a database reorders object keys", async () => {
    const f = await setup();
    const first = await f.send();
    const stored = (await f.repos.messages.listByBot("bot"))[0]!;
    const block = stored.blocks[0] as MarketingBlock;
    const response = block.response!;
    block.response = {
      snapshot: response.snapshot,
      edits: response.edits,
      selectedIds: response.selectedIds,
      action: response.action,
      version: response.version,
    };
    await f.repos.messages.update(stored);
    expect(await f.send()).toEqual({ runId: first.runId, replayed: true });
  });

  it("cannot upgrade an ordinary typed message into a structured approval by nonce reuse", async () => {
    const f = await setup();
    await f.send({ marketingAnswer: undefined, text: marketingAnswerText(card, answer) });
    await expect(f.send()).rejects.toBeInstanceOf(MarketingAnswerError);
    expect((await f.storedCard()).response).toBeUndefined();
  });

  it("never shows an optimistic approval when response storage fails, then heals a retry", async () => {
    const f = await setup();
    vi.spyOn(f.repos.messages, "update").mockRejectedValueOnce(
      new Error("temporary storage failure"),
    );
    await expect(f.send()).rejects.toThrow("temporary storage failure");
    expect((await f.storedCard()).response).toBeUndefined();
    expect(await f.repos.messages.listByBot("bot")).toHaveLength(2);
    expect(await f.repos.runs.findLatestByBot("bot")).toBeNull();
    expect(await f.repos.events.listSince("bot", 0)).toEqual([]);
    const repaired = await f.send();
    expect(repaired.replayed).toBe(false);
    expect((await f.storedCard()).response).toEqual(validateMarketingAnswer(card, answer));
    expect(await f.repos.messages.listByBot("bot")).toHaveLength(2);
    expect((await f.repos.runs.findById(repaired.runId))?.status).toBe("queued");
  });

  it("read-back catches a no-op response write instead of announcing approval", async () => {
    const f = await setup();
    vi.spyOn(f.repos.messages, "update").mockResolvedValueOnce();
    await expect(f.send()).rejects.toBeInstanceOf(MarketingAnswerError);
    expect((await f.storedCard()).response).toBeUndefined();
    expect(await f.repos.runs.findLatestByBot("bot")).toBeNull();
    expect(await f.repos.events.listSince("bot", 0)).toEqual([]);
  });

  it("reload repairs a durable owner receipt without keeping the client's nonce or edits", async () => {
    const f = await setup();
    vi.spyOn(f.repos.messages, "update").mockRejectedValueOnce(new Error("temporary failure"));
    await expect(f.send()).rejects.toThrow();
    const snapshot = await getChat(f.deps, { userId: "owner", botId: "bot" });
    expect(snapshot.messages).toHaveLength(2);
    expect((snapshot.messages[0]!.blocks[0] as MarketingBlock).response).toEqual(
      validateMarketingAnswer(card, answer),
    );
    expect(snapshot.run?.status).toBe("queued");
    expect(snapshot.recoveredRunId).toBe(snapshot.run?.id);
    const second = await getChat(f.deps, { userId: "owner", botId: "bot" });
    expect(second.run?.id).toBe(snapshot.run?.id);
    expect(second.messages).toHaveLength(2);
  });

  it("reload heals a missing run after response commit, and never resurrects cancelled work", async () => {
    const f = await setup();
    vi.spyOn(f.repos.runs, "create").mockRejectedValueOnce(new Error("run commit failed"));
    await expect(f.send()).rejects.toThrow();
    expect((await f.storedCard()).response).toBeDefined();
    const repaired = await getChat(f.deps, { userId: "owner", botId: "bot" });
    expect(repaired.run?.status).toBe("queued");
    await f.repos.runs.update({ ...repaired.run!, status: "cancelled", finishedAt: now() });
    const cancelled = await getChat(f.deps, { userId: "owner", botId: "bot" });
    expect(cancelled.recoveredRunId).toBeUndefined();
    expect(cancelled.run?.status).toBe("cancelled");
  });

  it("restores the saved decision after expiry while leaving chat readable without new work", async () => {
    const f = await setup();
    vi.spyOn(f.repos.messages, "update").mockRejectedValueOnce(new Error("temporary failure"));
    await expect(f.send()).rejects.toThrow();
    const subscription = (await f.repos.subscriptions.findByTeamId(f.teamId))!;
    await f.repos.subscriptions.save({ ...subscription, currentPeriodEnd: new Date("2026-01-01") });
    const snapshot = await getChat(f.deps, { userId: "owner", botId: "bot" });
    expect((snapshot.messages[0]!.blocks[0] as MarketingBlock).response).toBeDefined();
    expect(snapshot.run).toBeNull();
    expect(snapshot.recoveredRunId).toBeUndefined();
  });

  it("never resumes a partial decision after a later owner message superseded it", async () => {
    const f = await setup();
    vi.spyOn(f.repos.messages, "update").mockRejectedValueOnce(new Error("temporary failure"));
    await expect(f.send()).rejects.toThrow();
    const receipt = await f.repos.messages.findByClientNonce("bot", "decision-nonce");
    const later = await sendMessage(f.deps, {
      userId: "owner",
      botId: "bot",
      clientNonce: "stop-campaign",
      text: "Stop this campaign.",
    });
    const laterRun = (await f.repos.runs.findById(later.runId))!;
    await f.repos.runs.update({ ...laterRun, status: "done", finishedAt: now() });
    const eventsBeforeReplay = await f.repos.events.listSince("bot", 0);
    const createRun = vi.spyOn(f.repos.runs, "create");

    const snapshot = await getChat(f.deps, { userId: "owner", botId: "bot" });
    expect(snapshot.run?.id).toBe(later.runId);
    expect(snapshot.recoveredRunId).toBeUndefined();
    await expect(f.send()).rejects.toBeInstanceOf(MarketingAnswerError);
    expect((await f.storedCard()).response).toBeUndefined();
    expect(await f.repos.runs.findById(receipt!.runId!)).toBeNull();
    expect(createRun).not.toHaveBeenCalled();
    expect(await f.repos.events.listSince("bot", 0)).toEqual(eventsBeforeReplay);
    expect(await f.repos.messages.listByBot("bot")).toHaveLength(3);
  });

  it("keeps a new card unapproved even when its content and version match a previous proposal", async () => {
    const f = await setup();
    const proposal = (await f.repos.messages.listByBot("bot"))[0]!;
    proposal.blocks.push({ ...structuredClone(card), id: "other-card" });
    await f.repos.messages.update(proposal);
    await f.send();
    await expect(
      f.send({ marketingAnswer: { ...answer, blockId: "other-card" } }),
    ).rejects.toBeInstanceOf(MarketingAnswerError);
    const preserved = (await f.repos.messages.listByBot("bot"))[0]?.blocks[1] as MarketingBlock;
    expect(preserved.response).toBeUndefined();
  });
});
