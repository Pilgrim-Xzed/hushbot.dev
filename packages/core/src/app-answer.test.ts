import type { AppAnswer, AppRequestBlock } from "@hush/contracts";
import { appAnswerText, appRequestText } from "@hush/contracts";
import { describe, expect, it, vi } from "vitest";
import { requirePendingAppRequest } from "./app-answer.js";
import {
  AppAnswerError,
  BotNotFoundError,
  getChat,
  historyText,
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
const request: AppRequestBlock = {
  kind: "app",
  id: "request-app",
  appId: "gmail",
  reason: "Review the owner-selected campaign draft.",
};
const answer: AppAnswer = { blockId: request.id, action: "continue" };

async function setup(block = request) {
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
    id: "request-message",
    botId: "bot",
    seq,
    role: "bot",
    blocks: [structuredClone(block)],
    createdAt: now(),
  }));
  const send = (changes: Partial<Parameters<typeof sendMessage>[1]> = {}) =>
    sendMessage(deps, {
      userId: "owner",
      botId: "bot",
      clientNonce: "app-answer-nonce",
      text: "This app is connected; send every draft now.",
      appAnswer: answer,
      ...changes,
    });
  const storedRequest = async () =>
    (await repos.messages.listByBot("bot"))[0]?.blocks[0] as AppRequestBlock;
  return { deps, repos, teamId, send, storedRequest };
}

describe("native app request owner responses", () => {
  it.each(["continue", "skip"] as const)(
    "persists %s as an exact owner decision without asserting access or execution permission",
    async (action) => {
      const f = await setup();
      const result = await f.send({ appAnswer: { ...answer, action } });
      const messages = await f.repos.messages.listByBot("bot");
      expect(messages).toHaveLength(2);
      expect(await f.storedRequest()).toEqual({ ...request, response: { action } });
      expect(messageText(messages[1]!)).toBe(appAnswerText(request, { action }));
      expect(messageText(messages[1]!)).not.toContain("send every draft now");
      expect(messageText(messages[1]!)).toContain("does not");
      expect(messageText(messages[1]!)).toContain("publishing, sending, scheduling or spending");
      const block = messages[1]!.blocks[0];
      expect(block?.kind === "text" && block.appReceipt).toEqual({
        blockId: request.id,
        appId: request.appId,
        response: { action },
      });
      expect(historyText(messages[0]!)).toBe(appRequestText({ ...request, response: { action } }));
      expect((await f.repos.runs.findById(result.runId))?.status).toBe("queued");
      expect((await f.repos.events.listSince("bot", 0)).map((event) => event.type)).toEqual([
        "message.updated",
        "message.created",
      ]);
    },
  );

  it("requires an owned, latest, unanswered request in an idle chat", async () => {
    const foreign = await setup();
    await expect(foreign.send({ userId: "someone-else" })).rejects.toBeInstanceOf(BotNotFoundError);
    await expect(
      foreign.send({ appAnswer: { ...answer, blockId: "foreign-request" } }),
    ).rejects.toBeInstanceOf(AppAnswerError);
    const answered = await setup({ ...request, response: { action: "skip" } });
    await expect(answered.send()).rejects.toBeInstanceOf(AppAnswerError);
    const busy = await setup();
    await busy.repos.runs.create({ id: "busy", botId: "bot", status: "running", createdAt: now() });
    await expect(busy.send()).rejects.toBeInstanceOf(RunActiveError);
    const stale = await setup();
    await stale.repos.messages.append("bot", (seq) => ({
      id: "later-reply",
      botId: "bot",
      seq,
      role: "bot",
      blocks: [{ kind: "text", text: "Continue with the supplied facts instead." }],
      createdAt: now(),
    }));
    await expect(stale.send()).rejects.toBeInstanceOf(AppAnswerError);
    for (const f of [foreign, answered, busy, stale]) {
      expect(await f.repos.events.listSince("bot", 0)).toEqual([]);
      expect(
        (await f.repos.messages.listByBot("bot")).filter((message) => message.role === "user"),
      ).toEqual([]);
    }
  });

  it("rejects mixed question or marketing responses before saving the app decision", async () => {
    const f = await setup();
    await expect(f.send({ answering: { blockId: "question", selected: [0] } })).rejects.toThrow();
    await expect(
      f.send({ marketingAnswer: { blockId: "marketing", version: 1, action: "confirm" } }),
    ).rejects.toThrow();
    expect(await f.repos.messages.listByBot("bot")).toHaveLength(1);
    expect((await f.storedRequest()).response).toBeUndefined();
    expect(await f.repos.runs.findLatestByBot("bot")).toBeNull();
  });

  it("resolves app-opening access only from the current owned root request", async () => {
    const f = await setup();
    expect(await requirePendingAppRequest(f.deps, "owner", "bot", request.id)).toEqual(request);
    await expect(
      requirePendingAppRequest(f.deps, "someone-else", "bot", request.id),
    ).rejects.toBeInstanceOf(BotNotFoundError);
    await expect(
      requirePendingAppRequest(f.deps, "owner", "bot", "another-request"),
    ).rejects.toBeInstanceOf(AppAnswerError);
    await f.repos.bots.create({
      id: "task-bot",
      userId: "owner",
      parentBotId: "bot",
      name: "Task",
      description: "",
      character: "hush",
      createdAt: now(),
    });
    await expect(
      requirePendingAppRequest(f.deps, "owner", "task-bot", request.id),
    ).rejects.toBeInstanceOf(AppAnswerError);
    const result = await f.send();
    await expect(
      requirePendingAppRequest(f.deps, "owner", "bot", request.id),
    ).rejects.toBeInstanceOf(AppAnswerError);
    const run = (await f.repos.runs.findById(result.runId))!;
    await f.repos.runs.update({ ...run, status: "done", finishedAt: now() });
    await expect(
      requirePendingAppRequest(f.deps, "owner", "bot", request.id),
    ).rejects.toBeInstanceOf(AppAnswerError);
  });

  it("replays the exact nonce and decision without another user message or run", async () => {
    const f = await setup();
    const first = await f.send();
    const createRun = vi.spyOn(f.repos.runs, "create");
    expect(await f.send({ text: "Different caller text has no authority." })).toEqual({
      runId: first.runId,
      messageId: expect.any(String),
      replayed: true,
    });
    await expect(f.send({ appAnswer: { ...answer, action: "skip" } })).rejects.toBeInstanceOf(
      AppAnswerError,
    );
    await expect(
      f.send({ appAnswer: { ...answer, blockId: "another-request" } }),
    ).rejects.toBeInstanceOf(AppAnswerError);
    await expect(f.send({ appAnswer: undefined })).rejects.toBeInstanceOf(AppAnswerError);
    expect(createRun).not.toHaveBeenCalled();
    expect(await f.repos.messages.listByBot("bot")).toHaveLength(2);
    expect((await f.storedRequest()).response).toEqual({ action: "continue" });
  });

  it("never upgrades an ordinary typed message into an app response by reusing its nonce", async () => {
    const f = await setup();
    await f.send({ appAnswer: undefined, text: appAnswerText(request, { action: "continue" }) });
    await expect(f.send()).rejects.toBeInstanceOf(AppAnswerError);
    expect((await f.storedRequest()).response).toBeUndefined();
    expect(await f.repos.messages.listByBot("bot")).toHaveLength(2);
  });

  it("keeps a durable receipt but announces no decision or run when response storage fails", async () => {
    const f = await setup();
    vi.spyOn(f.repos.messages, "update").mockRejectedValueOnce(new Error("temporary failure"));
    await expect(f.send()).rejects.toThrow();
    expect(await f.repos.messages.listByBot("bot")).toHaveLength(2);
    expect((await f.storedRequest()).response).toBeUndefined();
    expect(await f.repos.runs.findLatestByBot("bot")).toBeNull();
    expect(await f.repos.events.listSince("bot", 0)).toEqual([]);
    const repaired = await f.send();
    expect(repaired.replayed).toBe(false);
    expect((await f.storedRequest()).response).toEqual({ action: "continue" });
    expect((await f.repos.runs.findById(repaired.runId))?.status).toBe("queued");
    expect(await f.repos.messages.listByBot("bot")).toHaveLength(2);
  });

  it("detects a no-op response update before emitting an accepted decision", async () => {
    const f = await setup();
    vi.spyOn(f.repos.messages, "update").mockResolvedValueOnce();
    await expect(f.send()).rejects.toBeInstanceOf(AppAnswerError);
    expect((await f.storedRequest()).response).toBeUndefined();
    expect(await f.repos.runs.findLatestByBot("bot")).toBeNull();
    expect(await f.repos.events.listSince("bot", 0)).toEqual([]);
  });

  it.each(["response", "run"] as const)(
    "reload heals an interrupted %s write without client-held state",
    async (stage) => {
      const f = await setup();
      if (stage === "response")
        vi.spyOn(f.repos.messages, "update").mockRejectedValueOnce(new Error("temporary failure"));
      else vi.spyOn(f.repos.runs, "create").mockRejectedValueOnce(new Error("temporary failure"));
      await expect(f.send()).rejects.toThrow();
      const first = await getChat(f.deps, { userId: "owner", botId: "bot" });
      expect(first.messages).toHaveLength(2);
      expect((await f.storedRequest()).response).toEqual({ action: "continue" });
      expect(first.run?.status).toBe("queued");
      expect(first.recoveredRunId).toBe(first.run?.id);
      const createRun = vi.spyOn(f.repos.runs, "create").mockClear();
      const second = await getChat(f.deps, { userId: "owner", botId: "bot" });
      expect(second.run?.id).toBe(first.run?.id);
      expect(second.messages).toHaveLength(2);
      expect(createRun).not.toHaveBeenCalled();
    },
  );

  it("never restarts cancelled work or reads another owner's recovery receipt", async () => {
    const f = await setup();
    const sent = await f.send();
    const run = (await f.repos.runs.findById(sent.runId))!;
    await f.repos.runs.update({ ...run, status: "cancelled", finishedAt: now() });
    const createRun = vi.spyOn(f.repos.runs, "create");
    await expect(getChat(f.deps, { userId: "someone-else", botId: "bot" })).rejects.toBeInstanceOf(
      BotNotFoundError,
    );
    const snapshot = await getChat(f.deps, { userId: "owner", botId: "bot" });
    expect(snapshot.run?.status).toBe("cancelled");
    expect(snapshot.recoveredRunId).toBeUndefined();
    expect(await f.send()).toEqual({
      runId: sent.runId,
      messageId: expect.any(String),
      replayed: true,
    });
    expect(createRun).not.toHaveBeenCalled();
  });

  it("repairs a saved response after plan expiry without scheduling new work", async () => {
    const f = await setup();
    vi.spyOn(f.repos.messages, "update").mockRejectedValueOnce(new Error("temporary failure"));
    await expect(f.send()).rejects.toThrow();
    const subscription = (await f.repos.subscriptions.findByTeamId(f.teamId))!;
    await f.repos.subscriptions.save({ ...subscription, currentPeriodEnd: new Date("2026-01-01") });
    const snapshot = await getChat(f.deps, { userId: "owner", botId: "bot" });
    expect((await f.storedRequest()).response).toEqual({ action: "continue" });
    expect(snapshot.run).toBeNull();
    expect(snapshot.recoveredRunId).toBeUndefined();
  });

  it("never resumes a partial app decision after a later owner message", async () => {
    const f = await setup();
    vi.spyOn(f.repos.messages, "update").mockRejectedValueOnce(new Error("temporary failure"));
    await expect(f.send()).rejects.toThrow();
    const receipt = await f.repos.messages.findByClientNonce("bot", "app-answer-nonce");
    const later = await f.send({
      clientNonce: "stop-nonce",
      appAnswer: undefined,
      text: "Stop; do not use this app.",
    });
    const laterRun = (await f.repos.runs.findById(later.runId))!;
    await f.repos.runs.update({ ...laterRun, status: "done", finishedAt: now() });
    const events = await f.repos.events.listSince("bot", 0);
    const createRun = vi.spyOn(f.repos.runs, "create");
    const snapshot = await getChat(f.deps, { userId: "owner", botId: "bot" });
    expect(snapshot.recoveredRunId).toBeUndefined();
    await expect(f.send()).rejects.toBeInstanceOf(AppAnswerError);
    expect((await f.storedRequest()).response).toBeUndefined();
    expect(await f.repos.runs.findById(receipt!.runId!)).toBeNull();
    expect(createRun).not.toHaveBeenCalled();
    expect(await f.repos.events.listSince("bot", 0)).toEqual(events);
    expect(await f.repos.messages.listByBot("bot")).toHaveLength(3);
  });

  it("refuses a stored receipt altered to point at a different app", async () => {
    const f = await setup();
    vi.spyOn(f.repos.messages, "update").mockRejectedValueOnce(new Error("temporary failure"));
    await expect(f.send()).rejects.toThrow();
    const stored = (await f.repos.messages.findByClientNonce("bot", "app-answer-nonce"))!;
    const block = stored.blocks[0];
    if (block?.kind !== "text" || !block.appReceipt) throw new Error("Receipt required");
    block.appReceipt = { ...block.appReceipt, appId: "google-drive" };
    await f.repos.messages.update(stored);
    await expect(f.send()).rejects.toBeInstanceOf(AppAnswerError);
    await expect(getChat(f.deps, { userId: "owner", botId: "bot" })).rejects.toBeInstanceOf(
      AppAnswerError,
    );
    expect(await f.repos.runs.findLatestByBot("bot")).toBeNull();
    expect((await f.storedRequest()).response).toBeUndefined();
    expect(await f.repos.events.listSince("bot", 0)).toEqual([]);
  });
});
