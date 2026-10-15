import {
  GATHER_HEARTBEAT_MS,
  GATHER_PARTICIPANT_LIMIT,
  GATHER_SIGNAL_LIMIT,
} from "@hush/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentRunRequest, AgentRuntime } from "./agent.js";
import { createChannel } from "./channels.js";
import { BotArchivedError } from "./chat.js";
import { createComputerBoots } from "./computer-boot.js";
import { createComputerControl } from "./computer-control.js";
import { createBotEvents } from "./events.js";
import { createRunExecutor } from "./executor.js";
import { createGatherRooms } from "./gather.js";
import { createLiveRuns } from "./live-runs.js";
import { createBotLocks } from "./locks.js";
import { createMemoryRepos } from "./memory.js";
import { archiveBotSession, restoreBotSession } from "./services.js";
import { seedEntitlement } from "./test-support.js";

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const close of cleanup.splice(0)) close();
});

async function fixture(privateRoom = false) {
  let at = new Date("2026-01-02T00:00:00.000Z");
  const now = () => new Date(at);
  const repos = createMemoryRepos();
  const { teamId } = await seedEntitlement(repos, "owner");
  async function joinMember(userId: string, memberId: string) {
    await repos.teams.createInvite({
      id: `invite-${memberId}`,
      teamId,
      tokenHash: `hash-${memberId}`,
      createdAt: now(),
      expiresAt: new Date(at.getTime() + 60_000),
      usedAt: null,
      revokedAt: null,
    });
    await repos.teams.acceptInvite(`hash-${memberId}`, userId, memberId, now());
  }
  await joinMember("member", "membership-a");
  await joinMember("excluded", "membership-b");
  await repos.bots.create({
    id: "bot-a",
    userId: "owner",
    name: "Helper",
    description: "",
    character: "hush",
    createdAt: now(),
  });
  const channel = await createChannel(
    { repos, now },
    {
      userId: "owner",
      teamId,
      name: "sample",
      visibility: privateRoom ? "private" : "public",
      memberIds: ["membership-a"],
      botIds: ["bot-a"],
    },
  );
  const chat = {
    repos,
    now,
    events: createBotEvents(repos.events, repos.bots),
    locks: createBotLocks(),
  };
  const executor = { start: vi.fn() };
  const rooms = createGatherRooms({ repos, now, chat, executor });
  cleanup.push(rooms.close);
  const join = (userId: string, clientNonce = `sample-${userId}`) =>
    rooms.join({ userId, channelId: channel.id, clientNonce });
  const target = (userId: string, result: Awaited<ReturnType<typeof join>>) => ({
    userId,
    channelId: channel.id,
    roomId: result.room.id,
    participantId: result.participantId,
  });
  return {
    rooms,
    repos,
    chat,
    executor,
    teamId,
    channel,
    join,
    target,
    joinMember,
    advance: (ms: number) => {
      at = new Date(at.getTime() + ms);
    },
  };
}

describe("ephemeral Gather rooms", () => {
  it("reuses one neutral Gather session and excludes prior rooms even on recovered runs", async () => {
    const f = await fixture();
    const requests: AgentRunRequest[] = [];
    const runtime: AgentRuntime = {
      inference: "standard",
      async *run(request) {
        requests.push(request);
        yield { type: "done", text: "A shared answer." };
      },
    };
    const control = createComputerControl({ events: f.chat.events });
    const boots = createComputerBoots({ events: f.chat.events, control });
    const executor = createRunExecutor({
      ...f.chat,
      liveRuns: createLiveRuns(),
      control,
      boots,
      runtime,
      computers: null,
      localComputers: null,
    });
    for (const question of ["First room confidential request", "Second room request"]) {
      const joined = await f.join("owner");
      await f.rooms.ask({
        ...f.target("owner", joined),
        botId: "bot-a",
        text: question,
        clientNonce: "sample-reused-client-nonce",
      });
      const session = (await f.repos.bots.listByUserId("owner")).find(
        (bot) => bot.parentBotId === "bot-a",
      )!;
      expect(session.name).toBe("Gather");
      expect(session.task).not.toContain(question);
      const run = (await f.repos.runs.findLatestByBot(session.id))!;
      // Recovery can restart without transient caller options; the persisted session identity isolates it.
      executor.start(run.id);
      await executor.wait(run.id);
      await f.rooms.leave(f.target("owner", joined));
    }
    expect(
      (await f.repos.bots.listByUserId("owner")).filter((bot) => bot.parentBotId === "bot-a"),
    ).toHaveLength(1);
    expect(requests).toHaveLength(2);
    expect(requests.map((request) => request.history)).toEqual([[], []]);
    expect(requests[1]?.prompt).toContain("Second room request");
    expect(
      JSON.stringify({
        history: requests[1]?.history,
        system: requests[1]?.system,
        prompt: requests[1]?.prompt,
      }),
    ).not.toContain("First room confidential request");
    expect(f.executor.start.mock.calls.every((call) => call[1]?.freshStart === true)).toBe(true);
  });

  it("scopes join, status and participant operations to current channel membership", async () => {
    const f = await fixture(true);
    const owner = await f.join("owner");
    const member = await f.join("member");
    expect(owner.room.id).toBe(member.room.id);
    for (const userId of ["excluded", "outsider"]) {
      await expect(f.join(userId)).rejects.toMatchObject({ code: "not_found" });
      await expect(f.rooms.status({ userId, channelId: f.channel.id })).rejects.toMatchObject({
        code: "not_found",
      });
    }
    const input = { ...f.target("member", member), participantId: owner.participantId };
    await expect(f.rooms.poll(input)).rejects.toMatchObject({ code: "not_found" });
    await expect(f.rooms.leave(input)).rejects.toMatchObject({ code: "not_found" });
    const wire = JSON.stringify(member.room);
    expect(wire).not.toContain('"userId"');
    expect(wire).not.toContain('"nonce"');
    expect(wire).not.toContain('"signals"');
  });

  it("delivers bounded signaling only to its recipient and acknowledges its cursor", async () => {
    const f = await fixture();
    const owner = await f.join("owner");
    const member = await f.join("member");
    const other = await f.join("excluded");
    await f.rooms.signal({
      ...f.target("owner", owner),
      toParticipantId: member.participantId,
      signal: { kind: "offer", sdp: "sample-local-description" },
    });
    expect((await f.rooms.poll(f.target("excluded", other))).signals).toEqual([]);
    const first = await f.rooms.poll({ ...f.target("member", member), muted: true });
    expect(first.signals).toEqual([
      {
        seq: 1,
        fromParticipantId: owner.participantId,
        signal: { kind: "offer", sdp: "sample-local-description" },
      },
    ]);
    expect(first.room.participants.find((peer) => peer.id === member.participantId)?.muted).toBe(
      true,
    );
    expect(
      (await f.rooms.poll({ ...f.target("member", member), after: first.cursor })).signals,
    ).toEqual([]);
    expect(
      (await f.rooms.status({ userId: "owner", channelId: f.channel.id })).room,
    ).not.toHaveProperty("signals");
    for (let index = 0; index < GATHER_SIGNAL_LIMIT; index++)
      await f.rooms.signal({
        ...f.target("owner", owner),
        toParticipantId: member.participantId,
        signal: { kind: "ice", candidate: "sample-candidate", sdpMid: "0", sdpMLineIndex: 0 },
      });
    await expect(
      f.rooms.signal({
        ...f.target("owner", owner),
        toParticipantId: member.participantId,
        signal: { kind: "offer", sdp: "another" },
      }),
    ).rejects.toMatchObject({ code: "busy" });
    await expect(
      f.rooms.signal({
        ...f.target("owner", owner),
        toParticipantId: member.participantId,
        signal: { kind: "offer", sdp: "x".repeat(32_769) },
      }),
    ).rejects.toMatchObject({ code: "invalid" });
  });

  it("prunes removed memberships immediately and never revives old handles on rejoin", async () => {
    const f = await fixture();
    const owner = await f.join("owner");
    const member = await f.join("member");
    await f.repos.teams.removeMember(f.teamId, "membership-a");
    expect((await f.rooms.poll(f.target("owner", owner))).room.participants).toHaveLength(1);
    await expect(f.rooms.poll(f.target("member", member))).rejects.toMatchObject({
      code: "not_found",
    });
    await f.joinMember("member", "membership-new");
    await expect(f.rooms.poll(f.target("member", member))).rejects.toMatchObject({
      code: "not_found",
    });
    const next = await f.join("member");
    expect(next.participantId).not.toBe(member.participantId);
    expect(next.room.participants.find((peer) => peer.id === next.participantId)?.memberId).toBe(
      "membership-new",
    );
  });

  it("expires abandoned peers and destroys the empty room, with idempotent leave", async () => {
    const f = await fixture();
    const first = await f.join("owner");
    expect(await f.join("owner")).toEqual(first);
    f.advance(GATHER_HEARTBEAT_MS);
    expect(await f.rooms.status({ userId: "owner", channelId: f.channel.id })).toEqual({
      room: null,
    });
    expect(await f.rooms.leave(f.target("owner", first))).toEqual({ ok: true });
    const next = await f.join("owner");
    expect(next.room.id).not.toBe(first.room.id);
    await expect(f.rooms.poll(f.target("owner", first))).rejects.toMatchObject({
      code: "not_found",
    });
    await f.rooms.leave(f.target("owner", next));
    await f.rooms.leave(f.target("owner", next));
    expect(await f.rooms.status({ userId: "owner", channelId: f.channel.id })).toEqual({
      room: null,
    });
  });

  it("caps participants even under concurrent joins", async () => {
    const f = await fixture();
    const results = await Promise.allSettled(
      Array.from({ length: GATHER_PARTICIPANT_LIMIT + 2 }, (_, index) =>
        f.join("owner", `sample-client-${index}`),
      ),
    );
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(
      GATHER_PARTICIPANT_LIMIT,
    );
    expect(results.filter((result) => result.status === "rejected")).toHaveLength(2);
  });

  it("only the owner can ask an invited bot and shares just that fresh final answer", async () => {
    const f = await fixture();
    const owner = await f.join("owner");
    const member = await f.join("member");
    const ask = {
      ...f.target("owner", owner),
      botId: "bot-a",
      text: "Summarize our plan",
      clientNonce: "sample-request",
    };
    await expect(f.rooms.ask({ ...ask, ...f.target("member", member) })).rejects.toMatchObject({
      code: "forbidden",
    });
    await f.repos.messages.append("bot-a", (seq) => ({
      id: "private-old-reply",
      botId: "bot-a",
      seq,
      role: "bot",
      blocks: [{ id: "old", kind: "text", text: "Private parent history" }],
      createdAt: f.chat.now(),
    }));
    await f.rooms.ask(ask);
    await f.rooms.ask(ask);
    expect(f.executor.start).toHaveBeenCalledOnce();
    const session = (await f.repos.bots.listByUserId("owner")).find(
      (bot) => bot.parentBotId === "bot-a",
    )!;
    const run = (await f.repos.runs.findLatestByBot(session.id))!;
    expect(
      (await f.repos.messages.listByBot(session.id)).map((message) => message.blocks),
    ).not.toContainEqual([{ id: "old", kind: "text", text: "Private parent history" }]);
    await f.repos.messages.append(session.id, (seq) => ({
      id: "shared-answer",
      botId: session.id,
      seq,
      role: "bot",
      runId: run.id,
      blocks: [
        { id: "narration", kind: "text", text: "Internal working narration" },
        {
          id: "tool",
          kind: "tool",
          name: "shell",
          status: "complete",
          callId: "private-tool-call",
        },
        { id: "final", kind: "text", text: "Here is the plan." },
      ],
      createdAt: f.chat.now(),
    }));
    expect((await f.rooms.poll(f.target("member", member))).room.replies).toEqual([]);
    await f.repos.runs.update({ ...run, status: "done", finishedAt: f.chat.now() });
    const response = await f.rooms.poll(f.target("member", member));
    expect(response.room.replies).toEqual([
      {
        id: "shared-answer",
        botId: "bot-a",
        question: "Summarize our plan",
        text: "Here is the plan.",
        createdAt: f.chat.now().toISOString(),
      },
    ]);
    expect(JSON.stringify(response)).not.toContain("Private parent history");
    expect(JSON.stringify(response)).not.toContain("private tool");
    expect(JSON.stringify(response)).not.toContain("Internal working narration");
    expect((await f.rooms.poll(f.target("member", member))).room.replies).toHaveLength(1);
    const roster = await f.rooms.status({ userId: "excluded", channelId: f.channel.id });
    expect(roster.room?.participants).toHaveLength(2);
    expect(roster.room?.replies).toEqual([]);
    expect(roster.room?.bots[0]).not.toHaveProperty("question");
    expect(JSON.stringify(roster)).not.toContain("Summarize our plan");
    expect(JSON.stringify(roster)).not.toContain("Here is the plan.");
    await expect(f.rooms.ask({ ...ask, text: "Changed retry" })).rejects.toMatchObject({
      code: "busy",
    });
  });

  it("an archived Gather session refuses asks until restored", async () => {
    const f = await fixture();
    let joined = await f.join("owner");
    const ask = (text: string, request: string) =>
      f.rooms.ask({
        ...f.target("owner", joined),
        botId: "bot-a",
        text,
        clientNonce: `sample-${request}`,
      });
    await ask("First sample question", "first");
    const sessions = async () =>
      (await f.repos.bots.listByUserId("owner")).filter((bot) => bot.parentBotId === "bot-a");
    const [session] = await sessions();
    const run = (await f.repos.runs.findLatestByBot(session!.id))!;
    await f.repos.runs.update({ ...run, status: "done", finishedAt: f.chat.now() });
    await archiveBotSession(f.chat, { userId: "owner", botId: session!.id });
    const messages = await f.repos.messages.listByBot(session!.id);

    // Refused in the room that already holds it, and in a new room that opens it again.
    const inRoom = await ask("Second sample question", "second").catch((error: unknown) => error);
    expect(inRoom).toBeInstanceOf(BotArchivedError);
    expect(JSON.stringify(inRoom)).not.toContain("Second sample question");
    await f.rooms.leave(f.target("owner", joined));
    joined = await f.join("owner", "sample-rejoin");
    await expect(ask("Third sample question", "third")).rejects.toBeInstanceOf(BotArchivedError);
    expect(f.executor.start).toHaveBeenCalledTimes(1);
    expect(await f.repos.messages.listByBot(session!.id)).toEqual(messages);
    expect(await sessions()).toEqual([{ ...session, archivedAt: f.chat.now() }]);

    await restoreBotSession(f.chat, { userId: "owner", botId: session!.id });
    await ask("Third sample question", "third");
    expect(f.executor.start).toHaveBeenCalledTimes(2);
    expect(await f.repos.messages.listByBot(session!.id)).toHaveLength(messages.length + 1);
    expect(await sessions()).toEqual([session]);
  });
});
