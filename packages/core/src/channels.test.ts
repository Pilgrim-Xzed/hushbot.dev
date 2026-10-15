import { CHANNEL_MESSAGES_PAGE_SIZE } from "@hush/contracts";
import { describe, expect, it, vi } from "vitest";
import { ChannelMessageConflictError, ChannelNameConflictError } from "./channel-repo.js";
import {
  ChannelInputError,
  ChannelNotFoundError,
  createChannel,
  getChannel,
  listChannelMessages,
  listChannels,
  sendChannelMessage,
} from "./channels.js";
import { createMemoryRepos } from "./memory.js";

const at = new Date("2026-01-01T00:00:00.000Z");
const now = () => new Date(at);

async function fixture() {
  const repos = createMemoryRepos();
  await repos.teams.create({
    id: "team-a",
    ownerId: "owner-a",
    name: "Example workspace",
    createdAt: at,
  });
  await repos.teams.create({
    id: "team-b",
    ownerId: "owner-b",
    name: "Other workspace",
    createdAt: at,
  });
  async function join(userId: string, memberId: string, teamId = "team-a") {
    await repos.teams.createInvite({
      id: `invite-${memberId}`,
      teamId,
      tokenHash: `hash-${memberId}`,
      createdAt: at,
      expiresAt: new Date(at.getTime() + 60_000),
      revokedAt: null,
      usedAt: null,
    });
    await repos.teams.acceptInvite(`hash-${memberId}`, userId, memberId, at);
  }
  await join("account-a", "member-a");
  await join("account-b", "member-b");
  await join("account-c", "member-c", "team-b");
  for (const [id, userId, parentBotId] of [
    ["bot-a", "owner-a", undefined],
    ["task-a", "owner-a", "bot-a"],
    ["bot-b", "owner-b", undefined],
    ["member-bot", "account-a", undefined],
  ] as const) {
    await repos.bots.create({
      id,
      userId,
      parentBotId,
      name: "Example bot",
      description: "",
      character: "hush",
      createdAt: at,
    });
  }
  return { repos, now, join };
}

const create = (
  deps: Awaited<ReturnType<typeof fixture>>,
  extra: Partial<Parameters<typeof createChannel>[1]> = {},
) =>
  createChannel(deps, {
    userId: "owner-a",
    teamId: "team-a",
    name: "notes",
    visibility: "public",
    ...extra,
  });

async function denied(
  deps: Awaited<ReturnType<typeof fixture>>,
  userId: string,
  channelId: string,
) {
  for (const action of [
    () => getChannel(deps, { userId, channelId }),
    () => listChannelMessages(deps, { userId, channelId }),
    () => sendChannelMessage(deps, { userId, channelId, text: "A note", clientNonce: "retry_001" }),
  ]) {
    await expect(action()).rejects.toMatchObject({
      name: "ChannelNotFoundError",
      message: "Channel unavailable",
    });
  }
}

describe("workspace channels", () => {
  it("creates defaults once under concurrent listing and keeps them unchanged", async () => {
    const deps = await fixture();
    const results = await Promise.all(
      Array.from({ length: 4 }, () => listChannels(deps, { userId: "owner-a" })),
    );
    const first = results[0]!;
    expect(first.channels.map((channel) => channel.name)).toEqual(["announcements", "general"]);
    expect(first.channels.every((channel) => channel.visibility === "public")).toBe(true);
    for (const result of results) expect(result.channels).toEqual(first.channels);
    const later = await listChannels(
      { ...deps, now: () => new Date("2026-02-01T00:00:00Z") },
      { userId: "owner-a" },
    );
    expect(later.channels).toEqual(first.channels);
    expect(first.team).toMatchObject({ id: "team-a", role: "owner", memberCount: 3 });
    expect(first.members.map((member) => member.id)).toEqual(["team-a", "member-a", "member-b"]);
    expect(first.bots.map((bot) => bot.id)).toEqual(["bot-a"]);
    expect(first.bots[0]).not.toHaveProperty("userId");
  });

  it("defaults only to the owned team and denies an unrelated requested workspace", async () => {
    const deps = await fixture();
    expect(await listChannels(deps, { userId: "account-a" })).toEqual({
      team: null,
      channels: [],
      members: [],
      bots: [],
    });
    const joined = await listChannels(deps, { userId: "account-a", teamId: "team-a" });
    expect(joined.channels).toHaveLength(2);
    expect(joined.bots).toEqual([]);
    expect(joined.members.find((member) => member.isYou)?.id).toBe("member-a");
    await expect(
      listChannels(deps, { userId: "owner-b", teamId: "team-a" }),
    ).rejects.toBeInstanceOf(ChannelNotFoundError);
  });

  it("lets current members read and post publicly with only anonymous author identities", async () => {
    const deps = await fixture();
    const channel = await create(deps, { userId: "account-a" });
    const ownerMessage = await sendChannelMessage(deps, {
      userId: "owner-a",
      channelId: channel.id,
      text: "  Hello workspace  ",
      clientNonce: "owner_001",
    });
    const memberMessage = await sendChannelMessage(deps, {
      userId: "account-b",
      channelId: channel.id,
      text: "Hello back",
      clientNonce: "member_001",
    });
    expect(ownerMessage).toMatchObject({
      seq: 1,
      authorMemberId: "team-a",
      text: "Hello workspace",
    });
    expect(memberMessage).toMatchObject({ seq: 2, authorMemberId: "member-b" });
    expect(ownerMessage).not.toHaveProperty("clientNonce");
    const details = await getChannel(deps, { userId: "account-a", channelId: channel.id });
    expect(details.members).toHaveLength(3);
    expect(details.members.every((member) => !Object.hasOwn(member, "userId"))).toBe(true);
    expect(await listChannelMessages(deps, { userId: "account-b", channelId: channel.id })).toEqual(
      [ownerMessage, memberMessage],
    );
    await denied(deps, "owner-b", channel.id);
    await denied(deps, "owner-a", "missing-channel");
  });

  it("keeps private channels hidden even from the owner unless that membership is selected", async () => {
    const deps = await fixture();
    const channel = await create(deps, {
      userId: "account-a",
      visibility: "private",
      memberIds: ["member-b", "member-b"],
    });
    expect(
      (await getChannel(deps, { userId: "account-a", channelId: channel.id })).members.map(
        (member) => member.id,
      ),
    ).toEqual(["member-a", "member-b"]);
    expect(
      (await listChannels(deps, { userId: "owner-a" })).channels.some(
        (row) => row.id === channel.id,
      ),
    ).toBe(false);
    expect(
      (await listChannels(deps, { userId: "account-b", teamId: "team-a" })).channels.some(
        (row) => row.id === channel.id,
      ),
    ).toBe(true);
    await denied(deps, "owner-a", channel.id);
    await denied(deps, "account-c", channel.id);
  });

  it("includes a private channel's creator and selected owned root bots without sharing bot access", async () => {
    const deps = await fixture();
    const channel = await create(deps, {
      visibility: "private",
      memberIds: ["member-a"],
      botIds: ["bot-a", "bot-a"],
    });
    const details = await getChannel(deps, { userId: "account-a", channelId: channel.id });
    expect(details.members.map((member) => member.id)).toEqual(["team-a", "member-a"]);
    expect(details.bots.map((bot) => bot.id)).toEqual(["bot-a"]);
    expect(details.bots[0]).not.toHaveProperty("userId");
    expect(await deps.repos.bots.listByUserId("account-a")).toHaveLength(1);
    await denied(deps, "account-b", channel.id);
  });

  it("rejects foreign members, account ids, foreign bots, task bots and bots in joined workspaces", async () => {
    const deps = await fixture();
    for (const extra of [
      { memberIds: ["member-c"] },
      { memberIds: ["account-a"] },
      { memberIds: ["owner-a"] },
      { botIds: ["bot-b"] },
      { botIds: ["task-a"] },
      { botIds: ["missing-bot"] },
      { userId: "account-a", botIds: ["member-bot"] },
      { userId: "account-a", botIds: ["bot-a"] },
    ]) {
      await expect(create(deps, extra)).rejects.toBeInstanceOf(ChannelInputError);
    }
  });

  it("revokes all reads and writes immediately after leave or removal, including nonce retries", async () => {
    for (const removal of ["leave", "remove"] as const) {
      const deps = await fixture();
      const channel = await create(deps, { visibility: "private", memberIds: ["member-a"] });
      const publicChannel = await create(deps, { name: "open-notes" });
      await sendChannelMessage(deps, {
        userId: "account-a",
        channelId: channel.id,
        text: "A note",
        clientNonce: "retry_001",
      });
      if (removal === "leave") await deps.repos.teams.leave("team-a", "account-a");
      else await deps.repos.teams.removeMember("team-a", "member-a");
      await denied(deps, "account-a", channel.id);
      await denied(deps, "account-a", publicChannel.id);
      expect(
        (await getChannel(deps, { userId: "owner-a", channelId: channel.id })).members.map(
          (member) => member.id,
        ),
      ).toEqual(["team-a"]);
      await deps.join("account-a", "member-a-rejoined");
      await denied(deps, "account-a", channel.id);
      expect(
        (await getChannel(deps, { userId: "account-a", channelId: publicChannel.id })).channel.id,
      ).toBe(publicChannel.id);
    }
  });

  it("guards creation and writes at the repository boundary after prior validation", async () => {
    const deps = await fixture();
    const channel = await create(deps, { userId: "account-a", visibility: "private" });
    const append = deps.repos.channels.append.bind(deps.repos.channels);
    vi.spyOn(deps.repos.channels, "append").mockImplementationOnce(async (input) => {
      await deps.repos.teams.leave("team-a", input.userId);
      return append(input);
    });
    await expect(
      sendChannelMessage(deps, {
        userId: "account-a",
        channelId: channel.id,
        text: "A note",
        clientNonce: "retry_001",
      }),
    ).rejects.toBeInstanceOf(ChannelNotFoundError);
    await deps.join("account-a", "member-a-returned");
    const insert = deps.repos.channels.create.bind(deps.repos.channels);
    vi.spyOn(deps.repos.channels, "create").mockImplementationOnce(async (record, userId) => {
      await deps.repos.teams.leave(record.teamId, userId);
      return insert(record, userId);
    });
    await expect(create(deps, { userId: "account-a", name: "too-late" })).rejects.toBeInstanceOf(
      ChannelNotFoundError,
    );
  });

  it("scopes name conflicts so excluded private channel names cannot be probed by creation", async () => {
    const deps = await fixture();
    const privateChannel = await create(deps, { visibility: "private", name: "sensitive-notes" });
    const otherPrivate = await create(deps, {
      userId: "account-a",
      visibility: "private",
      name: "sensitive-notes",
    });
    const publicChannel = await create(deps, { userId: "account-b", name: "sensitive-notes" });
    expect(new Set([privateChannel.id, otherPrivate.id, publicChannel.id]).size).toBe(3);
    await expect(create(deps, { name: "Sensitive-Notes" })).rejects.toBeInstanceOf(
      ChannelNameConflictError,
    );
    await expect(
      create(deps, { visibility: "private", name: "Sensitive-Notes" }),
    ).rejects.toBeInstanceOf(ChannelNameConflictError);
    const races = await Promise.allSettled([
      create(deps, { name: "one-name" }),
      create(deps, { name: "one-name" }),
    ]);
    expect(races.filter((result) => result.status === "fulfilled")).toHaveLength(1);
  });

  it("keeps messages ordered and exact retries idempotent per member under concurrency", async () => {
    const deps = await fixture();
    const channel = await create(deps);
    const input = {
      userId: "owner-a",
      channelId: channel.id,
      text: "A note",
      clientNonce: "retry_001",
    };
    const messages = await Promise.all(
      Array.from({ length: 5 }, () => sendChannelMessage(deps, input)),
    );
    expect(new Set(messages.map((message) => message.id)).size).toBe(1);
    await expect(
      sendChannelMessage(deps, { ...input, text: "Changed note" }),
    ).rejects.toBeInstanceOf(ChannelMessageConflictError);
    const fromMember = await sendChannelMessage(deps, { ...input, userId: "account-a" });
    expect(fromMember.seq).toBe(2);
    expect(fromMember.id).not.toBe(messages[0]?.id);
    expect(
      await listChannelMessages(deps, { userId: "owner-a", channelId: channel.id, after: 1 }),
    ).toEqual([fromMember]);
  });

  it("bounds message pages without gaps and validates cursors and text", async () => {
    const deps = await fixture();
    const channel = await create(deps);
    for (let index = 0; index <= CHANNEL_MESSAGES_PAGE_SIZE; index++) {
      await sendChannelMessage(deps, {
        userId: "owner-a",
        channelId: channel.id,
        text: `Note ${index}`,
        clientNonce: `retry_${index.toString().padStart(3, "0")}`,
      });
    }
    const first = await listChannelMessages(deps, { userId: "owner-a", channelId: channel.id });
    const next = await listChannelMessages(deps, {
      userId: "owner-a",
      channelId: channel.id,
      after: first.at(-1)?.seq,
    });
    expect(first).toHaveLength(CHANNEL_MESSAGES_PAGE_SIZE);
    expect(next.map((message) => message.seq)).toEqual([CHANNEL_MESSAGES_PAGE_SIZE + 1]);
    for (const after of [-1, 1.5, Number.POSITIVE_INFINITY]) {
      await expect(
        listChannelMessages(deps, { userId: "owner-a", channelId: channel.id, after }),
      ).rejects.toBeInstanceOf(ChannelInputError);
    }
    await expect(
      sendChannelMessage(deps, {
        userId: "owner-a",
        channelId: channel.id,
        text: " \n ",
        clientNonce: "retry_999",
      }),
    ).rejects.toBeInstanceOf(ChannelInputError);
    await expect(create(deps, { name: "not a channel" })).rejects.toMatchObject({
      message: "Invalid channel request",
    });
  });
});
