import {
  archiveBotSession,
  createBotEvents,
  createBotLocks,
  createChannel,
  createMemoryRepos,
  hashSessionToken,
} from "@hush/core";
import { createRouterClient } from "@orpc/server";
import { describe, expect, it, vi } from "vitest";
import { createGatherRouter } from "./gather-router.js";
import type { GatherTurnConfig } from "./gather-turn.js";

/** `bots`: the owner's plan, one of their bots in the channel, and asks that reach its chat. */
async function fixture(turn: GatherTurnConfig | null = null, bots = false) {
  const repos = createMemoryRepos();
  const now = () => new Date("2026-01-02T00:00:00Z");
  for (const userId of ["sample-owner", "sample-member", "sample-outsider"]) {
    await repos.users.create({
      id: userId,
      accountHash: `fictional-hash-${userId}`,
      backupConfirmedAt: null,
      createdAt: now(),
    });
    await repos.sessions.create({
      userId,
      tokenHash: hashSessionToken(`fake-token-${userId}`),
      createdAt: now(),
      expiresAt: new Date("2026-02-01T00:00:00Z"),
    });
  }
  await repos.teams.create({
    id: "sample-team",
    ownerId: "sample-owner",
    name: "Example workspace",
    createdAt: now(),
  });
  await repos.teams.createInvite({
    id: "sample-invite",
    teamId: "sample-team",
    tokenHash: "fake-invite-hash",
    createdAt: now(),
    expiresAt: new Date("2026-02-01T00:00:00Z"),
    usedAt: null,
    revokedAt: null,
  });
  await repos.teams.acceptInvite("fake-invite-hash", "sample-member", "sample-membership", now());
  if (bots) {
    await repos.subscriptions.save({
      teamId: "sample-team",
      planId: "top_secret",
      term: "month",
      provider: "local",
      currentPeriodEnd: new Date("2026-02-01T00:00:00Z"),
      createdAt: now(),
      updatedAt: now(),
    });
    await repos.bots.create({
      id: "sample-bot",
      userId: "sample-owner",
      name: "Sample helper",
      description: "",
      character: "hush",
      createdAt: now(),
    });
  }
  const channel = await createChannel(
    { repos, now },
    {
      userId: "sample-owner",
      teamId: "sample-team",
      name: "sample-gather",
      visibility: "private",
      memberIds: ["sample-membership"],
      ...(bots ? { botIds: ["sample-bot"] } : {}),
    },
  );
  const chat = {
    repos,
    now,
    events: createBotEvents(repos.events, repos.bots),
    locks: createBotLocks(),
  };
  const executor = { start: vi.fn() };
  const router = createGatherRouter({ repos, now, turn, ...(bots ? { chat, executor } : {}) });
  function client(userId?: string) {
    const cookies = {
      token: userId ? `fake-token-${userId}` : undefined,
      set: vi.fn(),
      clear: vi.fn(),
    };
    return {
      cookies,
      api: createRouterClient(router, { context: { cookies, clientAddress: undefined } }),
    };
  }
  return {
    repos,
    chat,
    executor,
    channel,
    owner: client("sample-owner").api,
    member: client("sample-member").api,
    outsider: client("sample-outsider").api,
    anonymous: client().api,
    stale: client("missing"),
  };
}

describe("Gather API", () => {
  it("gives only authorized joins short-lived relay credentials and never the relay secret", async () => {
    const secret = "fictional-test-relay-secret-of-sufficient-length";
    const f = await fixture({ url: "turns:relay.example.test:5349", secret });
    const joined = await f.owner.join({ channelId: f.channel.id, clientNonce: "sample-join" });
    expect(joined.iceServers).toHaveLength(1);
    expect(joined.iceServers[0]?.username).toContain(joined.participantId);
    expect(JSON.stringify(joined)).not.toContain(secret);
    expect(JSON.stringify(joined)).not.toContain("sample-owner");
    await expect(
      f.outsider.join({ channelId: f.channel.id, clientNonce: "sample-outsider" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    const target = {
      channelId: f.channel.id,
      roomId: joined.room.id,
      participantId: joined.participantId,
    };
    expect((await f.owner.poll(target)).iceServers).toEqual(joined.iceServers);
    await f.owner.leave(target);
  });

  it("authenticates every room operation without returning private session details", async () => {
    const f = await fixture();
    const target = {
      channelId: f.channel.id,
      roomId: "missing-room",
      participantId: "missing-participant",
    };
    const calls = [
      () => f.anonymous.status({ channelId: f.channel.id }),
      () => f.anonymous.join({ channelId: f.channel.id, clientNonce: "sample-join" }),
      () => f.anonymous.poll(target),
      () =>
        f.anonymous.signal({
          ...target,
          toParticipantId: "another-participant",
          signal: { kind: "offer", sdp: "sample-description" },
        }),
      () => f.anonymous.leave(target),
      () =>
        f.anonymous.ask({
          ...target,
          botId: "sample-bot",
          text: "Sample question",
          clientNonce: "sample-question",
        }),
    ];
    for (const call of calls) await expect(call()).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(f.stale.api.status({ channelId: f.channel.id })).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
    expect(f.stale.cookies.clear).toHaveBeenCalledOnce();
  });

  it("protects channel scope and recipient ownership across authenticated callers", async () => {
    const f = await fixture();
    const owner = await f.owner.join({ channelId: f.channel.id, clientNonce: "sample-owner-join" });
    const member = await f.member.join({
      channelId: f.channel.id,
      clientNonce: "sample-member-join",
    });
    const target = {
      channelId: f.channel.id,
      roomId: owner.room.id,
      participantId: owner.participantId,
    };
    await expect(f.outsider.status({ channelId: f.channel.id })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(f.member.poll(target)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await f.owner.signal({
      ...target,
      toParticipantId: member.participantId,
      signal: { kind: "answer", sdp: "sample-description" },
    });
    const received = await f.member.poll({ ...target, participantId: member.participantId });
    expect(received.signals).toHaveLength(1);
    expect(JSON.stringify(received)).not.toContain("sample-owner");
    expect(JSON.stringify(received)).not.toContain("fake-token");
    await f.member.leave({ ...target, participantId: member.participantId });
    await f.owner.leave(target);
  });

  it("revokes a removed member on the next request and prunes their room presence", async () => {
    const f = await fixture();
    const owner = await f.owner.join({ channelId: f.channel.id, clientNonce: "sample-owner-join" });
    const member = await f.member.join({
      channelId: f.channel.id,
      clientNonce: "sample-member-join",
    });
    await f.repos.teams.removeMember("sample-team", "sample-membership");
    await expect(
      f.member.poll({
        channelId: f.channel.id,
        roomId: member.room.id,
        participantId: member.participantId,
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(
      (
        await f.owner.poll({
          channelId: f.channel.id,
          roomId: owner.room.id,
          participantId: owner.participantId,
        })
      ).room.participants,
    ).toHaveLength(1);
    await f.owner.leave({
      channelId: f.channel.id,
      roomId: owner.room.id,
      participantId: owner.participantId,
    });
  });

  it("sanitizes unexpected storage failures", async () => {
    const f = await fixture();
    vi.spyOn(f.repos.channels, "find").mockRejectedValueOnce(
      new Error("private transport and storage details"),
    );
    const error: unknown = await f.owner
      .status({ channelId: f.channel.id })
      .catch((error: unknown) => error);
    expect(error).toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(JSON.stringify(error)).not.toContain("private transport");
  });

  it("maps an archived session to PRECONDITION_FAILED without details", async () => {
    const f = await fixture(null, true);
    const joined = await f.owner.join({ channelId: f.channel.id, clientNonce: "sample-join" });
    const target = {
      channelId: f.channel.id,
      roomId: joined.room.id,
      participantId: joined.participantId,
      botId: "sample-bot",
    };
    await f.owner.ask({ ...target, text: "First sample question", clientNonce: "sample-first" });
    const session = (await f.repos.bots.listByUserId("sample-owner")).find(
      (bot) => bot.parentBotId === "sample-bot",
    )!;
    const run = (await f.repos.runs.findLatestByBot(session.id))!;
    await f.repos.runs.update({ ...run, status: "done", finishedAt: f.chat.now() });
    await archiveBotSession(f.chat, { userId: "sample-owner", botId: session.id });

    const error: unknown = await f.owner
      .ask({ ...target, text: "Private sample question", clientNonce: "sample-second" })
      .catch((caught: unknown) => caught);
    expect(error).toMatchObject({
      code: "PRECONDITION_FAILED",
      message: "The bot is unavailable.",
    });
    const wire = JSON.stringify(error);
    for (const detail of ["Private sample question", session.id, "sample-owner", "archived"])
      expect(wire).not.toContain(detail);
    expect(f.executor.start).toHaveBeenCalledOnce();
    await f.owner.leave(target);
  });
});
