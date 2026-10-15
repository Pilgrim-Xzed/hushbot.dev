import type { appContract } from "@hush/contracts";
import { createMemoryRepos } from "@hush/core";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { ContractRouterClient } from "@orpc/contract";
import type { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { createApp } from "./app.js";

function connect(app: Hono) {
  let cookie: string | undefined;
  const link = new RPCLink({
    url: "http://hush.test/rpc",
    fetch: async (input, init) => {
      const request = new Request(input, init);
      if (cookie) request.headers.set("cookie", cookie);
      const response = await app.request(request);
      const setCookie = response.headers.getSetCookie().at(-1);
      if (setCookie !== undefined) cookie = setCookie.split(";", 1)[0];
      return response;
    },
  });
  const client: ContractRouterClient<typeof appContract> = createORPCClient(link);
  return client;
}

async function setup() {
  const now = () => new Date("2026-10-15T08:00:00.000Z");
  const repos = createMemoryRepos();
  const app = createApp({
    repos,
    now,
    secureCookies: false,
    scheduleTickMs: 0,
    runtime: null,
    computers: null,
    localComputers: null,
    model: null,
  });
  const owner = connect(app);
  const member = connect(app);
  const excluded = connect(app);
  const outsider = connect(app);
  const anonymous = connect(app);
  for (const client of [owner, member, excluded, outsider]) await client.auth.onboard();
  const { team } = await owner.teams.create({ name: "Example workspace" });
  for (const client of [member, excluded]) {
    const { token } = await owner.teams.createInvite({ teamId: team.id });
    await client.teams.join({ token });
  }
  const memberId = (await member.teams.get({ teamId: team.id })).members.find(
    (row) => row.isYou,
  )!.id;
  const excludedId = (await excluded.teams.get({ teamId: team.id })).members.find(
    (row) => row.isYou,
  )!.id;
  return { repos, now, owner, member, excluded, outsider, anonymous, team, memberId, excludedId };
}

function unavailable(error: unknown) {
  expect(error).toMatchObject({ code: "NOT_FOUND", status: 404 });
  return JSON.stringify(error);
}

describe("channel API", () => {
  it("requires a live authenticated session for every procedure", async () => {
    const { anonymous, owner, team } = await setup();
    const { channels } = await owner.channels.list({ teamId: team.id });
    const channelId = channels[0]!.id;
    const calls = [
      () => anonymous.channels.list({ teamId: team.id }),
      () => anonymous.channels.create({ teamId: team.id, name: "launch", visibility: "public" }),
      () => anonymous.channels.get({ channelId }),
      () => anonymous.channels.messages({ channelId }),
      () =>
        anonymous.channels.send({ channelId, text: "Example message", clientNonce: "sample-auth" }),
    ];
    for (const call of calls) await expect(call()).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await owner.auth.logout();
    await expect(owner.channels.messages({ channelId })).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
  });

  it("creates defaults once and shares public channels with every current team member", async () => {
    const { owner, member, excluded, outsider, team } = await setup();
    const [first, second] = await Promise.all([
      owner.channels.list({ teamId: team.id }),
      member.channels.list({ teamId: team.id }),
    ]);
    expect(first.channels.map((channel) => channel.name).sort()).toEqual([
      "announcements",
      "general",
    ]);
    expect(second.channels).toEqual(first.channels);
    expect((await excluded.channels.list({ teamId: team.id })).channels).toEqual(first.channels);
    expect(new Set(first.channels.map((channel) => channel.id)).size).toBe(2);
    expect((await owner.channels.list({})).team?.id).toBe(team.id);
    expect(await outsider.channels.list({})).toEqual({
      team: null,
      channels: [],
      members: [],
      bots: [],
    });
    const { channel } = await member.channels.create({
      teamId: team.id,
      name: "launch",
      visibility: "public",
    });
    expect((await excluded.channels.get({ channelId: channel.id })).channel).toEqual(channel);
    const message = await member.channels.send({
      channelId: channel.id,
      text: "Ready for review.",
      clientNonce: "sample-review",
    });
    expect((await owner.channels.messages({ channelId: channel.id })).messages).toEqual([
      message.message,
    ]);
    await expect(outsider.channels.list({ teamId: team.id })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(
      outsider.channels.create({ teamId: team.id, name: "outsider", visibility: "public" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("keeps a private channel invisible and returns the same refusal for guessed or absent ids", async () => {
    const { owner, member, excluded, outsider, team, memberId } = await setup();
    const { channel } = await owner.channels.create({
      teamId: team.id,
      name: "private-launch",
      visibility: "private",
      memberIds: [memberId],
    });
    await owner.channels.send({
      channelId: channel.id,
      text: "Fictional private launch notes.",
      clientNonce: "sample-private",
    });
    expect((await member.channels.get({ channelId: channel.id })).channel).toEqual(channel);
    for (const client of [excluded, outsider]) {
      for (const call of [
        (channelId: string) => client.channels.get({ channelId }),
        (channelId: string) => client.channels.messages({ channelId }),
        (channelId: string) =>
          client.channels.send({
            channelId,
            text: "Example request",
            clientNonce: "sample-unavailable",
          }),
      ]) {
        const denied = await call(channel.id).catch((error: unknown) => error);
        const absent = await call("missing-channel").catch((error: unknown) => error);
        expect(unavailable(denied)).toBe(unavailable(absent));
        expect(JSON.stringify(denied)).not.toContain(channel.id);
        expect(JSON.stringify(denied)).not.toContain(channel.name);
        expect(JSON.stringify(denied)).not.toContain("Fictional private launch notes");
      }
    }
    expect((await excluded.channels.list({ teamId: team.id })).channels).not.toContainEqual(
      channel,
    );
  });

  it("does not grant workspace owners a bypass into another member's private channel", async () => {
    const { owner, member, excluded, team, excludedId } = await setup();
    const { channel } = await member.channels.create({
      teamId: team.id,
      name: "draft-review",
      visibility: "private",
      memberIds: [excludedId],
    });
    expect((await excluded.channels.get({ channelId: channel.id })).channel).toEqual(channel);
    expect((await member.channels.get({ channelId: channel.id })).channel).toEqual(channel);
    expect((await owner.channels.list({ teamId: team.id })).channels).not.toContainEqual(channel);
    await expect(owner.channels.get({ channelId: channel.id })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("derives message authors from the session and exposes only team-scoped identities", async () => {
    const { owner, member, team, memberId } = await setup();
    const { channel } = await owner.channels.create({
      teamId: team.id,
      name: "decisions",
      visibility: "public",
    });
    const ownerId = (await owner.auth.me()).userId;
    const input = {
      channelId: channel.id,
      text: "A sample decision.",
      clientNonce: "sample-author",
      userId: ownerId,
      authorMemberId: team.id,
      authorBotId: "fake-bot",
    };
    const sent = await member.channels.send(input);
    expect(sent.message.authorMemberId).toBe(memberId);
    expect(sent.message.seq).toBe(1);
    expect(sent.message.text).toBe(input.text);
    const next = await owner.channels.send({
      channelId: channel.id,
      text: "Acknowledged.",
      clientNonce: "sample-acknowledged",
    });
    expect(next.message.authorMemberId).toBe(team.id);
    expect(next.message.seq).toBe(2);
    expect((await member.channels.messages({ channelId: channel.id, after: 1 })).messages).toEqual([
      next.message,
    ]);
    const detail = await member.channels.get({ channelId: channel.id });
    const serialized = JSON.stringify({ detail, sent });
    expect(serialized).not.toContain(ownerId);
    expect(serialized).not.toContain((await member.auth.me()).userId);
    expect(serialized).not.toContain("accountHash");
    expect(serialized).not.toContain("authorBotId");
    expect(Object.keys(sent.message).sort()).toEqual([
      "authorMemberId",
      "channelId",
      "createdAt",
      "id",
      "seq",
      "text",
    ]);
  });

  it("revokes read and send access immediately on removal and never revives stale private membership", async () => {
    const { owner, member, team, memberId } = await setup();
    const { channel } = await owner.channels.create({
      teamId: team.id,
      name: "private-review",
      visibility: "private",
      memberIds: [memberId],
    });
    await member.channels.send({
      channelId: channel.id,
      text: "Before removal.",
      clientNonce: "sample-before-removal",
    });
    const { channels } = await owner.channels.list({ teamId: team.id });
    const publicId = channels.find((row) => row.name === "general")!.id;
    await owner.teams.removeMember({ teamId: team.id, memberId });
    await expect(member.channels.list({ teamId: team.id })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    for (const channelId of [channel.id, publicId]) {
      await expect(member.channels.get({ channelId })).rejects.toMatchObject({ code: "NOT_FOUND" });
      await expect(member.channels.messages({ channelId })).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
      await expect(
        member.channels.send({
          channelId,
          text: "After removal.",
          clientNonce: "sample-after-removal",
        }),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
    }
    const { token } = await owner.teams.createInvite({ teamId: team.id });
    await member.teams.join({ token });
    expect((await member.channels.get({ channelId: publicId })).channel.id).toBe(publicId);
    await expect(member.channels.get({ channelId: channel.id })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    const current = await owner.channels.get({ channelId: channel.id });
    expect(current.members.some((row) => row.id === memberId)).toBe(false);
    expect((await owner.channels.messages({ channelId: channel.id })).messages).toHaveLength(1);
  });

  it("validates channel names and messages without reflecting submitted content in errors", async () => {
    const { owner, team } = await setup();
    const { channel } = await owner.channels.create({
      teamId: team.id,
      name: "launch",
      visibility: "public",
    });
    await expect(
      owner.channels.create({ teamId: team.id, name: "launch", visibility: "public" }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    const invalidName = "private-invalid-name-".repeat(100);
    const badName = await owner.channels
      .create({ teamId: team.id, name: invalidName, visibility: "public" })
      .catch((error: unknown) => error);
    expect(badName).toMatchObject({ code: "BAD_REQUEST" });
    expect(JSON.stringify(badName)).not.toContain(invalidName);
    for (const text of ["   ", "fictional-private-message-".repeat(2000)]) {
      const invalid = await owner.channels
        .send({ channelId: channel.id, text, clientNonce: "sample-validation" })
        .catch((error: unknown) => error);
      expect(invalid).toMatchObject({ code: "BAD_REQUEST" });
      expect(JSON.stringify(invalid)).not.toContain(text);
    }
    await expect(
      owner.channels.messages({ channelId: channel.id, after: -1 }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect((await owner.channels.messages({ channelId: channel.id })).messages).toEqual([]);
  });

  it("does not reveal hidden private names through another creator's name collisions", async () => {
    const { owner, excluded, team } = await setup();
    const first = await owner.channels.create({
      teamId: team.id,
      name: "launch-review",
      visibility: "private",
    });
    const other = await excluded.channels.create({
      teamId: team.id,
      name: "launch-review",
      visibility: "private",
    });
    const publicChannel = await excluded.channels.create({
      teamId: team.id,
      name: "launch-review",
      visibility: "public",
    });
    expect(new Set([first.channel.id, other.channel.id, publicChannel.channel.id]).size).toBe(3);
    expect((await excluded.channels.list({ teamId: team.id })).channels).not.toContainEqual(
      first.channel,
    );
    await expect(
      owner.channels.create({ teamId: team.id, name: "launch-review", visibility: "private" }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(
      owner.channels.create({ teamId: team.id, name: "launch-review", visibility: "public" }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("deduplicates concurrent retries without reusing another author's nonce or changing content", async () => {
    const { owner, member, team } = await setup();
    const { channel } = await owner.channels.create({
      teamId: team.id,
      name: "retry-review",
      visibility: "public",
    });
    const input = {
      channelId: channel.id,
      text: "One sample decision.",
      clientNonce: "sample-deduplicate",
    };
    const [first, retry] = await Promise.all([
      owner.channels.send(input),
      owner.channels.send(input),
    ]);
    expect(first).toEqual(retry);
    expect((await owner.channels.messages({ channelId: channel.id })).messages).toEqual([
      first.message,
    ]);
    const changed = await owner.channels
      .send({ ...input, text: "Changed private text." })
      .catch((error: unknown) => error);
    expect(changed).toMatchObject({ code: "CONFLICT" });
    expect(JSON.stringify(changed)).not.toContain("Changed private text");
    const otherAuthor = await member.channels.send(input);
    expect(otherAuthor.message.id).not.toBe(first.message.id);
    expect(otherAuthor.message.authorMemberId).not.toBe(first.message.authorMemberId);
    expect((await owner.channels.messages({ channelId: channel.id })).messages).toHaveLength(2);
  });

  it("pages messages in sequence order with a bounded response", async () => {
    const { owner, team } = await setup();
    const { channel } = await owner.channels.create({
      teamId: team.id,
      name: "sample-history",
      visibility: "public",
    });
    await Promise.all(
      Array.from({ length: 201 }, (_, index) =>
        owner.channels.send({
          channelId: channel.id,
          text: `Sample message ${index + 1}`,
          clientNonce: `sample-history-${index + 1}`,
        }),
      ),
    );
    const first = await owner.channels.messages({ channelId: channel.id });
    expect(first.messages).toHaveLength(200);
    expect(first.messages.map((message) => message.seq)).toEqual(
      Array.from({ length: 200 }, (_, index) => index + 1),
    );
    const next = await owner.channels.messages({ channelId: channel.id, after: 200 });
    expect(next.messages.map((message) => message.seq)).toEqual([201]);
    expect((await owner.channels.messages({ channelId: channel.id, after: 201 })).messages).toEqual(
      [],
    );
  });

  it("validates selected participants without giving channel members access to private bot chats", async () => {
    const { repos, now, owner, member, outsider, team, memberId } = await setup();
    const ownerId = (await owner.auth.me()).userId;
    const outsiderId = (await outsider.auth.me()).userId;
    for (const [id, userId] of [
      ["sample-owner-bot", ownerId],
      ["sample-outsider-bot", outsiderId],
    ]) {
      await repos.bots.create({
        id: id!,
        userId: userId!,
        name: "Example helper",
        description: "Fictional bot for offline tests",
        character: "hush",
        createdAt: now(),
      });
    }
    const { channel } = await owner.channels.create({
      teamId: team.id,
      name: "with-helper",
      visibility: "private",
      memberIds: [memberId],
      botIds: ["sample-owner-bot"],
    });
    const detail = await member.channels.get({ channelId: channel.id });
    expect(detail.bots.map((bot) => bot.id)).toEqual(["sample-owner-bot"]);
    expect(JSON.stringify(detail)).not.toContain(ownerId);
    expect(await member.bots.list()).toEqual({ bots: [] });
    await expect(member.chat.get({ botId: "sample-owner-bot" })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(member.computer.status({ botId: "sample-owner-bot" })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    for (const participants of [
      { memberIds: ["unrelated-membership"] },
      { memberIds: [outsiderId] },
      { botIds: ["sample-outsider-bot"] },
    ]) {
      const error = await owner.channels
        .create({ teamId: team.id, name: "unavailable", visibility: "private", ...participants })
        .catch((error: unknown) => error);
      expect(error).toMatchObject({ code: "BAD_REQUEST" });
      expect(JSON.stringify(error)).not.toContain("sample-outsider-bot");
      expect(JSON.stringify(error)).not.toContain(outsiderId);
    }
  });
});
