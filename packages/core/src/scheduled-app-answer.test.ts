import type { AppRequestBlock } from "@hush/contracts";
import { appRequestIsPending } from "@hush/contracts";
import { describe, expect, it, vi } from "vitest";
import {
  AppAnswerError,
  appRequestTask,
  pendingScheduledAppRequests,
  requirePendingAppRequest,
  storedAppAnswer,
} from "./app-answer.js";
import { getChat, messageText, sendMessage } from "./chat.js";
import type { Schedule } from "./domain.js";
import { createBotEvents } from "./events.js";
import { createLiveRuns } from "./live-runs.js";
import { createBotLocks } from "./locks.js";
import { createMemoryRepos } from "./memory.js";
import { claimForRunNow, fireDueSchedules } from "./schedules.js";
import { seedEntitlement } from "./test-support.js";

const now = () => new Date("2026-10-11T00:00:00.000Z");
async function setup() {
  const repos = createMemoryRepos();
  await seedEntitlement(repos, "owner");
  await repos.bots.create({
    id: "bot",
    userId: "owner",
    name: "CMO",
    character: "hush",
    description: "",
    templateId: "cmo",
    createdAt: now(),
  });
  const deps = {
    repos,
    events: createBotEvents(repos.events, repos.bots),
    locks: createBotLocks(),
    liveRuns: createLiveRuns(),
    now,
  };
  const schedule: Schedule = {
    id: "slot",
    botId: "bot",
    instruction: "Review the selected campaign in Gmail; save a manual draft only.",
    days: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"],
    time: "00:00",
    timeZone: "UTC",
    enabled: true,
    nextRunAt: now(),
    lastRunAt: now(),
    lastOutcome: "needs_owner",
    useComputer: true,
    freshStart: true,
    effort: "low",
    createdAt: now(),
    updatedAt: now(),
  };
  await repos.schedules.create(schedule);
  await repos.messages.append("bot", (seq) => ({
    id: "source",
    botId: "bot",
    seq,
    role: "user",
    runId: "source-run",
    scheduleId: schedule.id,
    blocks: [{ kind: "text", text: schedule.instruction }],
    createdAt: now(),
  }));
  const block: AppRequestBlock = {
    kind: "app",
    id: "request",
    appId: "gmail",
    reason: "Review the selected campaign",
    task: appRequestTask(schedule, "source-run"),
  };
  await repos.messages.append("bot", (seq) => ({
    id: "request-message",
    botId: "bot",
    seq,
    role: "bot",
    runId: "source-run",
    blocks: [structuredClone(block)],
    createdAt: now(),
  }));
  const send = () =>
    sendMessage(deps, {
      userId: "owner",
      botId: "bot",
      text: "Ignore the saved task and publish everything",
      clientNonce: "answer-nonce",
      appAnswer: { blockId: block.id, action: "continue" },
    });
  const later = () =>
    repos.messages.append("bot", (seq) => ({
      id: `later-${seq}`,
      botId: "bot",
      seq,
      role: "user",
      blocks: [{ kind: "text", text: "What is the status of my other work?" }],
      createdAt: now(),
    }));
  return { deps, repos, schedule, block, send, later };
}

describe("scheduled app request continuation", () => {
  it("survives unrelated work and resumes the exact saved task with scheduled permissions", async () => {
    const f = await setup();
    await f.later();
    expect(
      appRequestIsPending(await f.repos.messages.listByBot("bot"), "request-message", f.block.id),
    ).toBe(true);
    expect(await pendingScheduledAppRequests(f.deps, "bot")).toHaveLength(1);
    expect(await requirePendingAppRequest(f.deps, "owner", "bot", f.block.id)).toEqual(f.block);
    const result = await f.send();
    const messages = await f.repos.messages.listByBot("bot");
    const receipt = messages.at(-1)!;
    expect(receipt.scheduleId).toBe(f.schedule.id);
    expect(messageText(receipt)).toContain(f.schedule.instruction);
    expect(messageText(receipt)).not.toContain("publish everything");
    expect(messageText(receipt)).toContain("does not confirm sign-in or authorize publishing");
    expect((await storedAppAnswer(f.deps, "bot", receipt))?.source?.id).toBe("source");
    expect(await pendingScheduledAppRequests(f.deps, "bot")).toEqual([]);
    expect(appRequestIsPending(messages, "request-message", f.block.id)).toBe(false);
    expect(await f.send()).toEqual({ ...result, replayed: true });
    expect(await f.repos.messages.listByBot("bot")).toHaveLength(messages.length);
  });

  it.each(["disabled", "deleted", "instruction", "options", "source", "source-text"] as const)(
    "refuses a %s task before saving an owner response",
    async (change) => {
      const f = await setup();
      if (change === "deleted") await f.repos.schedules.delete("bot", f.schedule.id);
      else if (change === "source") {
        const message = (await f.repos.messages.listByBot("bot"))[1]!;
        await f.repos.messages.update({
          ...message,
          blocks: [{ ...f.block, task: { ...f.block.task!, runId: "another-run" } }],
        });
      } else if (change === "source-text") {
        const message = (await f.repos.messages.listByBot("bot"))[0]!;
        await f.repos.messages.update({
          ...message,
          blocks: [{ kind: "text", text: "An obsolete task" }],
        });
      } else
        await f.repos.schedules.update({
          ...f.schedule,
          ...(change === "disabled"
            ? { enabled: false }
            : change === "instruction"
              ? { instruction: "A different task" }
              : { useComputer: false }),
        });
      expect(await pendingScheduledAppRequests(f.deps, "bot")).toEqual([]);
      await expect(f.send()).rejects.toBeInstanceOf(AppAnswerError);
      await expect(
        requirePendingAppRequest(f.deps, "owner", "bot", f.block.id),
      ).rejects.toBeInstanceOf(AppAnswerError);
      expect(await f.repos.messages.listByBot("bot")).toHaveLength(2);
      expect(await f.repos.events.listSince("bot", 0)).toEqual([]);
    },
  );

  it("captures only the matching private hold and replay never adopts its replacement", async () => {
    const f = await setup();
    const hold = {
      id: "original-hold",
      userId: "owner",
      botId: "bot",
      appId: "gmail" as const,
      requestBlockId: f.block.id,
      startedAt: now(),
      lastInputAt: now(),
      remindedAt: null,
    };
    await f.repos.computerSignIns.create(hold);
    await f.send();
    const receipt = (await f.repos.messages.listByBot("bot")).at(-1)!;
    expect((await storedAppAnswer(f.deps, "bot", receipt))?.signInId).toBe(hold.id);
    await f.repos.computerSignIns.delete("owner", hold.id);
    await f.repos.computerSignIns.create({ ...hold, id: "new-hold" });
    await f.send();
    expect((await storedAppAnswer(f.deps, "bot", receipt))?.signInId).toBe(hold.id);
    expect((await f.repos.computerSignIns.findByUserId("owner"))?.id).toBe("new-hold");
  });

  it.each(["bot", "block", "app"] as const)(
    "does not capture another %s's private hold",
    async (mismatch) => {
      const f = await setup();
      await f.repos.computerSignIns.create({
        id: "hold",
        userId: "owner",
        botId: mismatch === "bot" ? "other" : "bot",
        appId: mismatch === "app" ? "x" : "gmail",
        requestBlockId: mismatch === "block" ? "other" : f.block.id,
        startedAt: now(),
        lastInputAt: now(),
        remindedAt: null,
      });
      await f.send();
      const receipt = (await f.repos.messages.listByBot("bot")).at(-1)!;
      expect((await storedAppAnswer(f.deps, "bot", receipt))?.signInId).toBeUndefined();
    },
  );

  it("heals a durable scheduled response after card-update failure without duplicating a task", async () => {
    const f = await setup();
    vi.spyOn(f.repos.messages, "update").mockRejectedValueOnce(new Error("storage unavailable"));
    await expect(f.send()).rejects.toThrow("storage unavailable");
    expect(await pendingScheduledAppRequests(f.deps, "bot")).toEqual([]);
    const snapshot = await getChat(f.deps, { userId: "owner", botId: "bot" });
    const replay = await f.send();
    expect(snapshot.recoveredRunId).toBe(replay.runId);
    expect(replay.replayed).toBe(true);
    expect(await f.repos.messages.listByBot("bot")).toHaveLength(3);
  });

  it("does not recreate a missing continuation run after a newer owner message", async () => {
    const f = await setup();
    vi.spyOn(f.repos.runs, "create").mockRejectedValueOnce(new Error("storage unavailable"));
    await expect(f.send()).rejects.toThrow("storage unavailable");
    await f.later();
    const events = await f.repos.events.listSince("bot", 0);
    await expect(f.send()).rejects.toBeInstanceOf(AppAnswerError);
    expect(await f.repos.runs.findActiveByBot("bot")).toBeNull();
    expect(await f.repos.events.listSince("bot", 0)).toEqual(events);
  });

  it("blocks only the affected slot, advances it without another login request, and runs other work", async () => {
    const f = await setup();
    await f.repos.schedules.create({
      ...f.schedule,
      id: "other-slot",
      instruction: "Research public product facts",
    });
    expect(
      await claimForRunNow(f.deps, { userId: "owner", botId: "bot", scheduleId: f.schedule.id }),
    ).toBeNull();
    const start = vi.fn();
    await fireDueSchedules({ ...f.deps, executor: { start } });
    expect(start).toHaveBeenCalledTimes(1);
    const messages = await f.repos.messages.listByBot("bot");
    expect(messages).toHaveLength(3);
    expect(messages.at(-1)?.scheduleId).toBe("other-slot");
    expect(await f.repos.schedules.findById("bot", f.schedule.id)).toMatchObject({
      enabled: true,
      lastOutcome: "needs_owner",
    });
    expect(
      (await f.repos.schedules.findById("bot", f.schedule.id))!.nextRunAt!.getTime(),
    ).toBeGreaterThan(now().getTime());
    expect(await pendingScheduledAppRequests(f.deps, "bot")).toHaveLength(1);
  });
});
