import { randomUUID } from "node:crypto";
import type {
  Bot,
  Channel,
  ChannelMessage,
  ChannelVisibility,
  TeamMember,
  TeamSummary,
} from "@hush/contracts";
import {
  CHANNEL_MESSAGES_PAGE_SIZE,
  CreateChannelInput,
  SendChannelMessageInput,
} from "@hush/contracts";
import type { ChannelMessageRecord, ChannelRecord } from "./channel-repo.js";
import { wireBot } from "./chat.js";
import type { TeamMember as MemberRecord, Team } from "./domain.js";
import type { Repos } from "./repos.js";

export interface ChannelDeps {
  repos: Repos;
  now: () => Date;
}

/** Missing and inaccessible channels intentionally share one error. */
export class ChannelNotFoundError extends Error {
  constructor() {
    super("Channel unavailable");
    this.name = "ChannelNotFoundError";
  }
}

export class ChannelInputError extends Error {
  constructor() {
    super("Invalid channel request");
    this.name = "ChannelInputError";
  }
}

function wireChannel(channel: ChannelRecord): Channel {
  return {
    id: channel.id,
    teamId: channel.teamId,
    name: channel.name,
    visibility: channel.visibility,
    createdAt: channel.createdAt.toISOString(),
  };
}

function wireMessage(message: ChannelMessageRecord): ChannelMessage {
  return {
    id: message.id,
    channelId: message.channelId,
    seq: message.seq,
    authorMemberId: message.authorMemberId,
    text: message.text,
    createdAt: message.createdAt.toISOString(),
  };
}

async function requireTeam(deps: ChannelDeps, userId: string, teamId: string) {
  const team = await deps.repos.teams.findById(teamId);
  if (!team) throw new ChannelNotFoundError();
  const members = await deps.repos.teams.listMembers(team.id);
  const memberId =
    team.ownerId === userId ? team.id : members.find((member) => member.userId === userId)?.id;
  if (!memberId) throw new ChannelNotFoundError();
  return { team, members, memberId };
}

function wireMembers(team: Team, members: readonly MemberRecord[], userId: string): TeamMember[] {
  return [
    {
      id: team.id,
      role: "owner",
      joinedAt: team.createdAt.toISOString(),
      isYou: team.ownerId === userId,
    },
    ...members.map(
      (member): TeamMember => ({
        id: member.id,
        role: "member",
        joinedAt: member.joinedAt.toISOString(),
        isYou: member.userId === userId,
      }),
    ),
  ];
}

async function ensureDefaults(deps: ChannelDeps, team: Team, userId: string) {
  for (const name of ["general", "announcements"]) {
    const created = await deps.repos.channels.ensureDefault(
      {
        id: randomUUID(),
        teamId: team.id,
        name,
        visibility: "public",
        createdByMemberId: team.id,
        memberIds: [],
        botIds: [],
        createdAt: deps.now(),
      },
      userId,
    );
    if (!created) throw new ChannelNotFoundError();
  }
}

/** Bots are selected metadata only; this grants no execution, conversation or computer access. */
export async function listChannels(
  deps: ChannelDeps,
  input: { userId: string; teamId?: string },
): Promise<{ team: TeamSummary | null; channels: Channel[]; members: TeamMember[]; bots: Bot[] }> {
  const teamId = input.teamId ?? (await deps.repos.teams.findByOwnerId(input.userId))?.id;
  if (!teamId) return { team: null, channels: [], members: [], bots: [] };
  const { team, members } = await requireTeam(deps, input.userId, teamId);
  await ensureDefaults(deps, team, input.userId);
  const channels = await deps.repos.channels.list(team.id, input.userId);
  const bots =
    team.ownerId === input.userId
      ? (await deps.repos.bots.listByUserId(input.userId))
          .filter((bot) => !bot.parentBotId)
          .map(wireBot)
      : [];
  return {
    team: {
      id: team.id,
      name: team.name,
      createdAt: team.createdAt.toISOString(),
      role: team.ownerId === input.userId ? "owner" : "member",
      memberCount: members.length + 1,
    },
    channels: channels.map(wireChannel),
    members: wireMembers(team, members, input.userId),
    bots,
  };
}

export async function createChannel(
  deps: ChannelDeps,
  input: {
    userId: string;
    teamId: string;
    name: string;
    visibility: ChannelVisibility;
    memberIds?: string[];
    botIds?: string[];
  },
): Promise<Channel> {
  const parsed = CreateChannelInput.safeParse(input);
  if (!parsed.success) throw new ChannelInputError();
  const { team, members, memberId } = await requireTeam(deps, input.userId, parsed.data.teamId);
  const allowedMembers = new Set([team.id, ...members.map((member) => member.id)]);
  if (parsed.data.memberIds.some((id) => !allowedMembers.has(id))) throw new ChannelInputError();
  const botIds = [...new Set(parsed.data.botIds)].sort();
  if (botIds.length) {
    if (team.ownerId !== input.userId) throw new ChannelInputError();
    const allowedBots = new Set(
      (await deps.repos.bots.listByUserId(input.userId))
        .filter((bot) => !bot.parentBotId)
        .map((bot) => bot.id),
    );
    if (botIds.some((id) => !allowedBots.has(id))) throw new ChannelInputError();
  }
  await ensureDefaults(deps, team, input.userId);
  const channel = await deps.repos.channels.create(
    {
      id: randomUUID(),
      teamId: team.id,
      name: parsed.data.name,
      visibility: parsed.data.visibility,
      createdByMemberId: memberId,
      memberIds:
        parsed.data.visibility === "private"
          ? [...new Set([memberId, ...parsed.data.memberIds])].sort()
          : [],
      botIds,
      createdAt: deps.now(),
    },
    input.userId,
  );
  if (!channel) throw new ChannelNotFoundError();
  return wireChannel(channel);
}

export async function getChannel(deps: ChannelDeps, input: { userId: string; channelId: string }) {
  const channel = await deps.repos.channels.find(input.channelId, input.userId);
  if (!channel) throw new ChannelNotFoundError();
  const { team, members } = await requireTeam(deps, input.userId, channel.teamId);
  const selectedBots = new Set(channel.botIds);
  return {
    channel: wireChannel(channel),
    members: wireMembers(team, members, input.userId).filter(
      (member) => channel.visibility === "public" || channel.memberIds.includes(member.id),
    ),
    bots: (await deps.repos.bots.listByUserId(team.ownerId))
      .filter((bot) => !bot.parentBotId && selectedBots.has(bot.id))
      .map(wireBot),
  };
}

export async function listChannelMessages(
  deps: ChannelDeps,
  input: { userId: string; channelId: string; after?: number },
): Promise<ChannelMessage[]> {
  const after = input.after ?? 0;
  if (!Number.isSafeInteger(after) || after < 0) throw new ChannelInputError();
  const messages = await deps.repos.channels.messages(
    input.channelId,
    input.userId,
    after,
    CHANNEL_MESSAGES_PAGE_SIZE,
  );
  if (!messages) throw new ChannelNotFoundError();
  return messages.map(wireMessage);
}

export async function sendChannelMessage(
  deps: ChannelDeps,
  input: { userId: string; channelId: string; text: string; clientNonce: string },
): Promise<ChannelMessage> {
  const parsed = SendChannelMessageInput.safeParse(input);
  if (!parsed.success) throw new ChannelInputError();
  const message = await deps.repos.channels.append({
    ...parsed.data,
    id: randomUUID(),
    userId: input.userId,
    createdAt: deps.now(),
  });
  if (!message) throw new ChannelNotFoundError();
  return wireMessage(message);
}
