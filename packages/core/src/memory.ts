import type { BotEvent } from "@hush/contracts";
import {
  DEFAULT_TASK_SESSION_NAME,
  ITEM_NEEDS,
  isAutopilotScope,
  MARKETING_ITEMS_LIST_MAX,
  PAUSE_REASONS,
  scopeForItem,
  TRANSIENT_EVENT_TYPES,
  X_THREAD_PARTS_MAX,
  xThreadMillicents,
} from "@hush/contracts";
import type { AgentCardAccount, AgentCardRecord } from "./agent-cards.js";
import type { AgentMailBinding } from "./agent-mail-bindings.js";
import type { ChannelMessageRecord, ChannelRecord } from "./channel-repo.js";
import { ChannelMessageConflictError, ChannelNameConflictError } from "./channel-repo.js";
import { createMemoryCodingRepo } from "./coding-repo.js";
import type {
  Bot,
  BotSkill,
  ComputerSignIn,
  Connection,
  EgressGrant,
  LocalComputerGrant,
  MarketingAutopilot,
  MarketingItem,
  Message,
  OwnerRule,
  Page,
  Run,
  Schedule,
  Session,
  Space,
  StandingGrant,
  Subscription,
  Team,
  TeamInvite,
  TeamMember,
  User,
  WorkspaceEgressGrant,
} from "./domain.js";
import { MarketingAutopilotConflictError } from "./errors.js";
import { nextMarketingScanAt } from "./marketing-items.js";
import type { Repos } from "./repos.js";
import {
  ComputerSignInConflictError,
  ConnectionConflictError,
  MarketingItemConflictError,
  TeamExistsError,
} from "./repos.js";
import type { SecretRecord } from "./secret-vault.js";
import { createMemorySeoRepo } from "./seo-repo.js";
import { startOfUtcDay } from "./standing-grants.js";

/** In-memory repositories for the API's memory mode and unit tests. */
export function createMemoryRepos(): Repos {
  const mailBindings = new Map<string, AgentMailBinding>();
  const cardAccounts = new Map<string, AgentCardAccount>();
  const cardRecords = new Map<string, AgentCardRecord>();
  const users = new Map<string, User>();
  const sessions = new Map<string, Session>();
  const teams = new Map<string, Team>();
  const teamMembers = new Map<string, TeamMember>();
  const teamInvites = new Map<string, TeamInvite>();
  const channels = new Map<string, ChannelRecord>();
  const channelMessages = new Map<string, ChannelMessageRecord[]>();
  const subscriptions = new Map<string, Subscription>();
  const bots = new Map<string, Bot>();
  const messages = new Map<string, Message[]>();
  const runs = new Map<string, Run>();
  const events = new Map<string, { seq: number; runId?: string; event: BotEvent }[]>();
  const localGrants = new Map<string, LocalComputerGrant>();
  const egressGrants = new Map<string, EgressGrant>();
  const workspaceEgressGrants = new Map<string, WorkspaceEgressGrant>();
  const schedules = new Map<string, Schedule>();
  const spaces = new Map<string, Space>();
  const pages = new Map<string, Page>();
  const skills = new Map<string, BotSkill>();
  const rules = new Map<string, OwnerRule>();
  const marketingItems = new Map<string, MarketingItem>();
  const connections = new Map<string, Connection>();
  const secrets = new Map<string, SecretRecord>();
  const standingGrants = new Map<string, StandingGrant>();
  const autopilots = new Map<string, MarketingAutopilot>();
  const signIns = new Map<string, ComputerSignIn>();
  const messageSeqs = new Map<string, number>();
  const eventSeqs = new Map<string, number>();

  const channelMemberId = (teamId: string, userId: string): string | null => {
    const team = teams.get(teamId);
    if (!team) return null;
    if (team.ownerId === userId) return team.id;
    return (
      [...teamMembers.values()].find(
        (member) => member.teamId === teamId && member.userId === userId,
      )?.id ?? null
    );
  };
  const accessibleChannel = (channelId: string, userId: string): ChannelRecord | null => {
    const channel = channels.get(channelId);
    if (!channel) return null;
    const memberId = channelMemberId(channel.teamId, userId);
    return memberId && (channel.visibility === "public" || channel.memberIds.includes(memberId))
      ? channel
      : null;
  };

  const copySchedule = (schedule: Schedule): Schedule => ({
    ...schedule,
    days: [...schedule.days],
  });
  const ownSchedule = (botId: string, id: string): Schedule | undefined => {
    const schedule = schedules.get(id);
    return schedule?.botId === botId ? schedule : undefined;
  };

  const ownSpace = (teamId: string, id: string): Space | undefined => {
    const space = spaces.get(id);
    return space?.teamId === teamId ? space : undefined;
  };
  const ownPage = (teamId: string, id: string): Page | undefined => {
    const page = pages.get(id);
    return page?.teamId === teamId ? page : undefined;
  };
  // Root pages first, then grouped by parent, then by position and id.
  const treeOrder = (a: Page, b: Page): number =>
    Number(a.parentId !== null) - Number(b.parentId !== null) ||
    (a.parentId ?? "").localeCompare(b.parentId ?? "") ||
    a.position - b.position ||
    a.id.localeCompare(b.id);

  const skillKey = (botId: string, skillId: string): string => `${botId}/${skillId}`;

  const nextSeq = (seqs: Map<string, number>, botId: string): number => {
    const seq = (seqs.get(botId) ?? 0) + 1;
    seqs.set(botId, seq);
    return seq;
  };

  return {
    channels: {
      async list(teamId, userId) {
        return [...channels.values()]
          .filter((channel) => channel.teamId === teamId && accessibleChannel(channel.id, userId))
          .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
          .map((channel) => structuredClone(channel));
      },
      async find(channelId, userId) {
        return structuredClone(accessibleChannel(channelId, userId));
      },
      async create(channel, userId) {
        const memberId = channelMemberId(channel.teamId, userId);
        if (!memberId || channel.createdByMemberId !== memberId) return null;
        if (
          [...channels.values()].some(
            (existing) =>
              existing.teamId === channel.teamId &&
              existing.name === channel.name &&
              existing.visibility === channel.visibility &&
              (channel.visibility === "public" ||
                existing.createdByMemberId === channel.createdByMemberId),
          )
        ) {
          throw new ChannelNameConflictError();
        }
        channels.set(channel.id, structuredClone(channel));
        return structuredClone(channel);
      },
      async ensureDefault(channel, userId) {
        if (channel.visibility !== "public" || !channelMemberId(channel.teamId, userId))
          return null;
        const existing = [...channels.values()].find(
          (row) =>
            row.teamId === channel.teamId &&
            row.visibility === "public" &&
            row.name === channel.name,
        );
        if (existing) return structuredClone(existing);
        channels.set(channel.id, structuredClone(channel));
        return structuredClone(channel);
      },
      async messages(channelId, userId, after, limit) {
        if (!accessibleChannel(channelId, userId)) return null;
        return structuredClone(
          (channelMessages.get(channelId) ?? [])
            .filter((message) => message.seq > after)
            .slice(0, limit),
        );
      },
      async append(input) {
        // One synchronous critical section: revocation, nonce and sequence checks cannot interleave.
        const channel = accessibleChannel(input.channelId, input.userId);
        if (!channel) return null;
        const memberId = channelMemberId(channel.teamId, input.userId);
        if (!memberId) return null;
        const messages = channelMessages.get(channel.id) ?? [];
        const existing = messages.find(
          (message) =>
            message.authorMemberId === memberId && message.clientNonce === input.clientNonce,
        );
        if (existing) {
          if (existing.text !== input.text) throw new ChannelMessageConflictError();
          return structuredClone(existing);
        }
        const message: ChannelMessageRecord = {
          id: input.id,
          channelId: channel.id,
          seq: (messages.at(-1)?.seq ?? 0) + 1,
          authorMemberId: memberId,
          clientNonce: input.clientNonce,
          text: input.text,
          createdAt: input.createdAt,
        };
        channelMessages.set(channel.id, [...messages, structuredClone(message)]);
        return structuredClone(message);
      },
    },
    coding: createMemoryCodingRepo(),
    agentMailBindings: {
      async findByWorkspace(workspaceId) {
        const binding = mailBindings.get(workspaceId);
        return binding ? { ...binding } : null;
      },
      async claim(binding, expectedMailboxId) {
        const current = mailBindings.get(binding.workspaceId);
        if ((current?.mailboxId ?? null) !== expectedMailboxId) return false;
        mailBindings.set(binding.workspaceId, { ...binding });
        return true;
      },
    },
    agentCards: {
      async findAccount(id) {
        return structuredClone(cardAccounts.get(id) ?? null);
      },
      async saveAccount(account) {
        if (!cardAccounts.get(account.id)?.providerAccountId)
          cardAccounts.set(account.id, structuredClone(account));
      },
      async connectSandboxAccount(account) {
        if (!account.testMode) throw new Error("Sandbox account unavailable");
        const existing = cardAccounts.get(account.id);
        if (existing && !existing.testMode) throw new Error("Sandbox account unavailable");
        if (!existing?.providerAccountId)
          cardAccounts.set(
            account.id,
            structuredClone({
              ...account,
              createdAt: existing?.createdAt ?? account.createdAt,
            }),
          );
        return structuredClone(cardAccounts.get(account.id)!);
      },
      async updateSetup(id, sessionId, status, providerAccountId, at) {
        const account = cardAccounts.get(id);
        if (
          !account ||
          account.setupSessionId !== sessionId ||
          account.providerAccountId ||
          account.setupStatus === "completed" ||
          account.setupStatus === "expired"
        )
          return;
        if (status === "pending" && account.setupStatus === "verified") return;
        if (status === "completed" && !providerAccountId) return;
        cardAccounts.set(id, {
          ...account,
          setupStatus: status,
          providerAccountId: status === "completed" ? providerAccountId : null,
          updatedAt: new Date(at),
        });
      },
      async findRecord(id) {
        return structuredClone(cardRecords.get(id) ?? null);
      },
      async reserveRecord(record) {
        if (!cardRecords.has(record.id))
          cardRecords.set(
            record.id,
            structuredClone({
              ...record,
              assignedBotIds: [...new Set(record.assignedBotIds)].sort(),
            }),
          );
        return structuredClone(cardRecords.get(record.id)!);
      },
      async finalizeRecord(id, accountId, providerCardId, at) {
        const intent = cardRecords.get(id);
        if (
          !intent ||
          intent.accountId !== accountId ||
          (intent.providerCardId && intent.providerCardId !== providerCardId)
        )
          throw new Error("Card intent unavailable");
        const existing = [...cardRecords.values()].find(
          (record) => record.accountId === accountId && record.providerCardId === providerCardId,
        );
        if (existing?.id === id) return structuredClone(existing);
        if (existing?.requestHash) throw new Error("Card intent unavailable");
        if (existing) cardRecords.delete(existing.id);
        const finalized = {
          ...intent,
          providerCardId,
          assignedBotIds: existing ? existing.assignedBotIds : intent.assignedBotIds,
          updatedAt: new Date(at),
        };
        cardRecords.set(id, finalized);
        return structuredClone(finalized);
      },
      async assignRecord(record) {
        const existing = [...cardRecords.values()].find(
          (candidate) =>
            candidate.accountId === record.accountId &&
            candidate.providerCardId === record.providerCardId,
        );
        const saved = existing
          ? { ...existing, assignedBotIds: record.assignedBotIds, updatedAt: record.updatedAt }
          : { ...record, requestHash: null };
        cardRecords.set(
          saved.id,
          structuredClone({ ...saved, assignedBotIds: [...new Set(saved.assignedBotIds)].sort() }),
        );
      },
      async listRecords(accountId) {
        return [...cardRecords.values()]
          .filter((record) => record.accountId === accountId)
          .map((record) => structuredClone(record));
      },
    },
    users: {
      async create(user) {
        users.set(user.id, { ...user });
      },
      async createWithSession(user, session) {
        // Both writes happen in one synchronous step, so no reader sees one without the other.
        users.set(user.id, { ...user });
        sessions.set(session.tokenHash, { ...session });
      },
      async findById(id) {
        const user = users.get(id);
        return user ? { ...user } : null;
      },
      async markBackupConfirmed(userId, at) {
        const user = users.get(userId);
        if (user && user.backupConfirmedAt === null) {
          users.set(userId, { ...user, backupConfirmedAt: at });
        }
      },
      async findByAccountHash(accountHash) {
        for (const user of users.values()) {
          if (user.accountHash === accountHash) {
            return { ...user };
          }
        }
        return null;
      },
    },
    sessions: {
      async create(session) {
        sessions.set(session.tokenHash, { ...session });
      },
      async findByTokenHash(tokenHash) {
        const session = sessions.get(tokenHash);
        return session ? { ...session } : null;
      },
      async delete(tokenHash) {
        sessions.delete(tokenHash);
      },
      async touch(tokenHash, expiresAt) {
        const session = sessions.get(tokenHash);
        if (session) sessions.set(tokenHash, { ...session, expiresAt });
      },
      async deleteExpired(now) {
        let deleted = 0;
        for (const [tokenHash, session] of sessions) {
          if (session.expiresAt.getTime() <= now.getTime()) {
            sessions.delete(tokenHash);
            deleted += 1;
          }
        }
        return deleted;
      },
    },
    teams: {
      async create(team) {
        for (const existing of teams.values()) {
          if (existing.ownerId === team.ownerId) throw new TeamExistsError();
        }
        teams.set(team.id, { ...team });
      },
      async findByOwnerId(ownerId) {
        for (const team of teams.values()) {
          if (team.ownerId === ownerId) return { ...team };
        }
        return null;
      },
      async findById(id) {
        const team = teams.get(id);
        return team ? { ...team } : null;
      },
      async listForUser(userId) {
        const joined = new Set(
          [...teamMembers.values()]
            .filter((member) => member.userId === userId)
            .map((member) => member.teamId),
        );
        return [...teams.values()]
          .filter((team) => team.ownerId === userId || joined.has(team.id))
          .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id))
          .map((team) => ({ ...team }));
      },
      async rename(id, ownerId, name) {
        const team = teams.get(id);
        if (!team || team.ownerId !== ownerId) return null;
        const renamed = { ...team, name };
        teams.set(id, renamed);
        return { ...renamed };
      },
      async listMembers(teamId) {
        return [...teamMembers.values()]
          .filter((member) => member.teamId === teamId)
          .sort((a, b) => a.joinedAt.getTime() - b.joinedAt.getTime() || a.id.localeCompare(b.id))
          .map((member) => ({ ...member }));
      },
      async findMember(teamId, userId) {
        const member = [...teamMembers.values()].find(
          (entry) => entry.teamId === teamId && entry.userId === userId,
        );
        return member ? { ...member } : null;
      },
      async createInvite(invite) {
        if (
          teamInvites.has(invite.id) ||
          [...teamInvites.values()].some((existing) => existing.tokenHash === invite.tokenHash)
        ) {
          throw new Error("Invitation already exists");
        }
        teamInvites.set(invite.id, { ...invite });
      },
      async listInvites(teamId, now) {
        return [...teamInvites.values()]
          .filter(
            (invite) =>
              invite.teamId === teamId &&
              invite.revokedAt === null &&
              invite.usedAt === null &&
              invite.expiresAt > now,
          )
          .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id))
          .map((invite) => ({ ...invite }));
      },
      async revokeInvite(teamId, inviteId, at) {
        const invite = teamInvites.get(inviteId);
        if (
          !invite ||
          invite.teamId !== teamId ||
          invite.usedAt !== null ||
          invite.revokedAt !== null
        )
          return false;
        teamInvites.set(inviteId, { ...invite, revokedAt: at });
        return true;
      },
      async acceptInvite(tokenHash, userId, memberId, at) {
        // One synchronous critical section: no suspension between validation, consumption and membership.
        const invite = [...teamInvites.values()].find((entry) => entry.tokenHash === tokenHash);
        if (
          !invite ||
          invite.revokedAt !== null ||
          invite.usedAt !== null ||
          invite.expiresAt <= at
        )
          return { status: "unavailable" };
        const team = teams.get(invite.teamId);
        if (!team) return { status: "unavailable" };
        if (
          team.ownerId === userId ||
          teamMembers.has(memberId) ||
          [...teamMembers.values()].some(
            (member) => member.teamId === team.id && member.userId === userId,
          )
        )
          return { status: "already_member" };
        teamInvites.set(invite.id, { ...invite, usedAt: at });
        teamMembers.set(memberId, { id: memberId, teamId: team.id, userId, joinedAt: at });
        return { status: "joined", team: { ...team } };
      },
      async removeMember(teamId, memberId) {
        if (teamMembers.get(memberId)?.teamId !== teamId) return false;
        return teamMembers.delete(memberId);
      },
      async leave(teamId, userId) {
        const member = [...teamMembers.values()].find(
          (entry) => entry.teamId === teamId && entry.userId === userId,
        );
        return member ? teamMembers.delete(member.id) : false;
      },
    },
    subscriptions: {
      async findByTeamId(teamId) {
        const subscription = subscriptions.get(teamId);
        return subscription ? { ...subscription } : null;
      },
      async save(subscription) {
        subscriptions.set(subscription.teamId, { ...subscription });
      },
    },
    bots: {
      async create(bot) {
        bots.set(bot.id, { ...bot });
      },
      async createOnce(bot) {
        if (!bots.has(bot.id)) bots.set(bot.id, { ...bot });
        return { ...bots.get(bot.id)! };
      },
      async completeTemplateSetup(input) {
        const { botId, userId, space, pages: starterPages, skills: starterSkills } = input;
        const bot = bots.get(botId);
        if (
          !bot ||
          bot.userId !== userId ||
          bot.parentBotId ||
          !bot.templateId ||
          bot.templateSpaceId !== space.id ||
          teams.get(space.teamId)?.ownerId !== userId ||
          starterSkills.some((skill) => skill.botId !== botId) ||
          starterPages.some((page) => page.teamId !== space.teamId || page.spaceId !== space.id)
        )
          throw new Error("Template setup unavailable");
        if (bot.templateSetup === "ready") return { ...bot };
        if (
          bot.templateSetup !== "pending" ||
          spaces.has(space.id) ||
          starterPages.some((page) => pages.has(page.id))
        )
          throw new Error("Template setup unavailable");
        // All validation precedes these synchronous writes: the kit is atomic.
        spaces.set(space.id, { ...space });
        for (const page of starterPages) pages.set(page.id, { ...page });
        for (const skill of starterSkills) {
          if (!skills.has(skillKey(botId, skill.skillId)))
            skills.set(skillKey(botId, skill.skillId), { ...skill });
        }
        const ready: Bot = { ...bot, templateSetup: "ready" };
        bots.set(botId, ready);
        return { ...ready };
      },
      async createTaskSession(bot) {
        if (!bots.has(bot.id)) bots.set(bot.id, { ...bot });
        return { ...bots.get(bot.id)! };
      },
      async initializeTaskSession(id, name, task) {
        const bot = bots.get(id);
        if (bot?.parentBotId && bot.name === DEFAULT_TASK_SESSION_NAME && !bot.task)
          bots.set(id, { ...bot, name, task });
      },
      async archive(id, at) {
        const bot = bots.get(id);
        if (bot?.parentBotId && !bot.archivedAt) bots.set(id, { ...bot, archivedAt: at });
      },
      async restore(id) {
        const bot = bots.get(id);
        if (!bot?.parentBotId || !bot.archivedAt) return;
        const restored = { ...bot };
        delete restored.archivedAt;
        bots.set(id, restored);
      },
      async rename(id, name) {
        const bot = bots.get(id);
        if (bot) bots.set(id, { ...bot, name });
      },
      async findById(id) {
        const bot = bots.get(id);
        return bot ? { ...bot } : null;
      },
      async listByUserId(userId) {
        return [...bots.values()]
          .filter((bot) => bot.userId === userId)
          .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id))
          .map((bot) => ({ ...bot }));
      },
      async listAll() {
        return [...bots.values()].map((bot) => ({ ...bot }));
      },
    },
    messages: {
      async append(botId, build) {
        const list = messages.get(botId) ?? [];
        const message = build((messageSeqs.get(botId) ?? 0) + 1);
        // The (botId, clientNonce) unique index: a repeated nonce fails and consumes no seq.
        if (
          message.clientNonce !== undefined &&
          list.some((stored) => stored.clientNonce === message.clientNonce)
        )
          throw new Error("Message already exists");
        nextSeq(messageSeqs, botId);
        list.push({ ...message, blocks: structuredClone(message.blocks) });
        messages.set(botId, list);
        return message;
      },
      async update(message) {
        const list = messages.get(message.botId) ?? [];
        const index = list.findIndex((m) => m.id === message.id);
        if (index < 0) return;
        list[index] = {
          ...list[index]!,
          blocks: structuredClone(message.blocks),
          ...(message.inference ? { inference: message.inference } : {}),
          ...(message.contextTokens !== undefined ? { contextTokens: message.contextTokens } : {}),
          ...(message.outcome ? { outcome: message.outcome } : {}),
        };
      },
      async findByClientNonce(botId, clientNonce) {
        const found = (messages.get(botId) ?? []).find((m) => m.clientNonce === clientNonce);
        return found ? { ...found, blocks: structuredClone(found.blocks) } : null;
      },
      async findLatestByBot(botId, options) {
        const list = messages.get(botId) ?? [];
        const latest = options?.spoken
          ? list.findLast((m) => m.outcome === undefined)
          : list.at(-1);
        return latest ? { ...latest, blocks: structuredClone(latest.blocks) } : null;
      },
      async listByBot(botId) {
        return (messages.get(botId) ?? []).map((m) => ({
          ...m,
          blocks: structuredClone(m.blocks),
        }));
      },
    },
    runs: {
      async create(run) {
        runs.set(run.id, { ...run });
      },
      async findById(id) {
        const run = runs.get(id);
        return run ? { ...run } : null;
      },
      async findActiveByBot(botId) {
        for (const run of runs.values()) {
          if (run.botId === botId && (run.status === "queued" || run.status === "running")) {
            return { ...run };
          }
        }
        return null;
      },
      async listActive() {
        return [...runs.values()]
          .filter((run) => run.status === "queued" || run.status === "running")
          .map((run) => ({ ...run }));
      },
      async findLatestByBot(botId) {
        let latest: Run | null = null;
        for (const run of runs.values()) {
          if (run.botId !== botId) continue;
          if (!latest || run.createdAt.getTime() >= latest.createdAt.getTime()) {
            latest = run;
          }
        }
        return latest ? { ...latest } : null;
      },
      async update(run) {
        runs.set(run.id, { ...run });
      },
      async countByBotSince(botId, since) {
        let count = 0;
        for (const run of runs.values()) {
          if (run.botId === botId && run.createdAt.getTime() >= since.getTime()) count += 1;
        }
        return count;
      },
    },
    events: {
      async append(botId, build) {
        const seq = nextSeq(eventSeqs, botId);
        const event = build(seq);
        const runId = "runId" in event ? event.runId : undefined;
        const list = events.get(botId) ?? [];
        list.push({ seq, runId, event: structuredClone(event) });
        events.set(botId, list);
        return event;
      },
      async listSince(botId, afterSeq) {
        return (events.get(botId) ?? [])
          .filter((entry) => entry.seq > afterSeq)
          .map((entry) => structuredClone(entry.event));
      },
      async latestSeq(botId) {
        return eventSeqs.get(botId) ?? 0;
      },
      async pruneTransient(botId, runId) {
        const list = events.get(botId) ?? [];
        events.set(
          botId,
          list.filter(
            (entry) => !(entry.runId === runId && TRANSIENT_EVENT_TYPES.has(entry.event.type)),
          ),
        );
      },
    },
    localGrants: {
      async findByBot(botId) {
        const grant = localGrants.get(botId);
        return grant ? { ...grant } : null;
      },
      async upsert(grant) {
        localGrants.set(grant.botId, { ...grant });
      },
      async revoke(botId, revokedAt) {
        const grant = localGrants.get(botId);
        if (grant && grant.revokedAt === null) localGrants.set(botId, { ...grant, revokedAt });
      },
    },
    egressGrants: {
      async findByWorkspace(userId) {
        const grant = workspaceEgressGrants.get(userId);
        return grant ? { ...grant } : null;
      },
      async upsertWorkspace(grant) {
        workspaceEgressGrants.set(grant.userId, { ...grant });
      },
      async revokeWorkspace(userId, revokedAt) {
        const grant = workspaceEgressGrants.get(userId);
        if (grant && grant.revokedAt === null) {
          workspaceEgressGrants.set(userId, { ...grant, revokedAt });
        }
      },
      async findByBot(botId) {
        const grant = egressGrants.get(botId);
        return grant ? { ...grant } : null;
      },
      async listActiveByUser(userId) {
        return [...egressGrants.values()]
          .filter((grant) => grant.revokedAt === null && bots.get(grant.botId)?.userId === userId)
          .sort(
            (a, b) =>
              a.createdAt.getTime() - b.createdAt.getTime() || a.botId.localeCompare(b.botId),
          )
          .map((grant) => ({ ...grant }));
      },
      async upsert(grant) {
        egressGrants.set(grant.botId, { ...grant });
      },
      async revoke(botId, revokedAt) {
        const grant = egressGrants.get(botId);
        if (grant && grant.revokedAt === null) egressGrants.set(botId, { ...grant, revokedAt });
      },
    },
    schedules: {
      async create(schedule) {
        schedules.set(schedule.id, copySchedule(schedule));
      },
      async findById(botId, id) {
        const schedule = ownSchedule(botId, id);
        return schedule ? copySchedule(schedule) : null;
      },
      async listByBot(botId) {
        return [...schedules.values()]
          .filter((schedule) => schedule.botId === botId)
          .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id))
          .map(copySchedule);
      },
      async update(schedule) {
        if (ownSchedule(schedule.botId, schedule.id)) {
          schedules.set(schedule.id, copySchedule(schedule));
        }
      },
      async delete(botId, id) {
        if (ownSchedule(botId, id)) schedules.delete(id);
      },
      async listDue(now, limit) {
        const dueAt = (schedule: Schedule) =>
          schedule.nextRunAt?.getTime() ?? Number.POSITIVE_INFINITY;
        return [...schedules.values()]
          .filter((schedule) => schedule.enabled && dueAt(schedule) <= now.getTime())
          .sort((a, b) => dueAt(a) - dueAt(b) || a.id.localeCompare(b.id))
          .slice(0, limit)
          .map(copySchedule);
      },
      async claim(id, expectedNextRunAt, patch) {
        // Check and set in one synchronous step, like the database's conditional update.
        const schedule = schedules.get(id);
        if (!schedule?.enabled || schedule.nextRunAt?.getTime() !== expectedNextRunAt.getTime()) {
          return false;
        }
        schedules.set(id, { ...schedule, ...patch });
        return true;
      },
      async setOutcome(id, outcome, updatedAt) {
        const schedule = schedules.get(id);
        if (schedule) schedules.set(id, { ...schedule, lastOutcome: outcome, updatedAt });
      },
    },
    spaces: {
      async create(space) {
        spaces.set(space.id, { ...space });
      },
      async findById(teamId, id) {
        const space = ownSpace(teamId, id);
        return space ? { ...space } : null;
      },
      async listByTeamId(teamId) {
        return [...spaces.values()]
          .filter((space) => space.teamId === teamId)
          .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id))
          .map((space) => ({ ...space }));
      },
      async update(space) {
        if (ownSpace(space.teamId, space.id)) spaces.set(space.id, { ...space });
      },
      async delete(teamId, id) {
        // The space and its pages go in one synchronous step.
        if (!ownSpace(teamId, id)) return;
        spaces.delete(id);
        for (const page of [...pages.values()]) {
          if (page.spaceId === id) pages.delete(page.id);
        }
      },
    },
    pages: {
      async create(page) {
        pages.set(page.id, { ...page });
      },
      async findById(teamId, id) {
        const page = ownPage(teamId, id);
        return page ? { ...page } : null;
      },
      async listBySpace(teamId, spaceId) {
        return [...pages.values()]
          .filter((page) => page.teamId === teamId && page.spaceId === spaceId)
          .sort(treeOrder)
          .map((page) => ({ ...page }));
      },
      async countBySpace(teamId, spaceId) {
        let count = 0;
        for (const page of pages.values()) {
          if (page.teamId === teamId && page.spaceId === spaceId) count += 1;
        }
        return count;
      },
      async searchByTeamId(teamId, query, limit) {
        const needle = query.toLowerCase();
        return [...pages.values()]
          .filter(
            (page) =>
              page.teamId === teamId &&
              (page.title.toLowerCase().includes(needle) ||
                page.body.toLowerCase().includes(needle)),
          )
          .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime() || a.id.localeCompare(b.id))
          .slice(0, limit)
          .map((page) => ({ ...page }));
      },
      async update(page, expectedRevision) {
        // Check and set in one synchronous step, like the database's conditional update.
        if (ownPage(page.teamId, page.id)?.revision !== expectedRevision) return false;
        pages.set(page.id, { ...page });
        return true;
      },
      async deleteMany(teamId, ids) {
        for (const id of ids) {
          if (ownPage(teamId, id)) pages.delete(id);
        }
      },
    },
    skills: {
      async listByBot(botId) {
        return [...skills.values()]
          .filter((skill) => skill.botId === botId)
          .sort(
            (a, b) =>
              a.createdAt.getTime() - b.createdAt.getTime() || a.skillId.localeCompare(b.skillId),
          )
          .map((skill) => ({ ...skill }));
      },
      async find(botId, skillId) {
        const skill = skills.get(skillKey(botId, skillId));
        return skill ? { ...skill } : null;
      },
      async upsert(skill) {
        const key = skillKey(skill.botId, skill.skillId);
        const current = skills.get(key);
        skills.set(
          key,
          current
            ? { ...current, enabled: skill.enabled, updatedAt: skill.updatedAt }
            : { ...skill },
        );
      },
      async update(skill) {
        const key = skillKey(skill.botId, skill.skillId);
        const current = skills.get(key);
        if (current) {
          skills.set(key, { ...current, enabled: skill.enabled, updatedAt: skill.updatedAt });
        }
      },
      async delete(botId, skillId) {
        skills.delete(skillKey(botId, skillId));
      },
    },
    rules: {
      async create(rule) {
        rules.set(rule.id, { ...rule });
      },
      async listByUser(userId) {
        return [...rules.values()]
          .filter((rule) => rule.userId === userId)
          .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id))
          .map((rule) => ({ ...rule }));
      },
      async countByUser(userId) {
        let count = 0;
        for (const rule of rules.values()) {
          if (rule.userId === userId) count += 1;
        }
        return count;
      },
      async delete(userId, id) {
        if (rules.get(id)?.userId === userId) rules.delete(id);
      },
    },
    marketingItems: {
      async create(item) {
        if (marketingItems.has(item.id)) throw new Error("Item already exists");
        // Lenient on create, unlike the database: tests seed rows it would refuse to prove a
        // reader drops them. Every write after that is checked as Postgres checks it.
        marketingItems.set(item.id, copyItem(item));
      },
      async findById(id) {
        const item = marketingItems.get(id);
        return item ? copyItem(item) : null;
      },
      async listByBot(botId, filter = {}, limit = MARKETING_ITEMS_LIST_MAX) {
        const statuses = filter.status ? new Set(filter.status) : null;
        const since = filter.createdSince?.getTime();
        return [...marketingItems.values()]
          .filter(
            (item) =>
              item.botId === botId &&
              (!statuses || statuses.has(item.status)) &&
              (!filter.channel || item.channel === filter.channel) &&
              (!filter.destinationId || item.destinationId === filter.destinationId) &&
              (since === undefined || item.createdAt.getTime() >= since),
          )
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id))
          .slice(0, limit)
          .map(copyItem);
      },
      async update(item) {
        // Check and set in one synchronous step, like the database's conditional update.
        const current = marketingItems.get(item.id);
        // An item never moves between bots: a wrong botId is as stale as a wrong version.
        if (!current || current.botId !== item.botId || current.version !== item.version)
          throw new MarketingItemConflictError();
        checkItemColumns(item);
        const next = copyItem({ ...item, version: item.version + 1 });
        marketingItems.set(item.id, next);
        return copyItem(next);
      },
      async listDue(now, limit = MARKETING_ITEMS_LIST_MAX) {
        // Checks and forgotten deliveries alike, by when each fell due.
        const due = (item: MarketingItem) =>
          nextMarketingScanAt(item)?.getTime() ?? Number.POSITIVE_INFINITY;
        return [...marketingItems.values()]
          .filter((item) => due(item) <= now.getTime())
          .sort((a, b) => due(a) - due(b) || a.id.localeCompare(b.id))
          .slice(0, limit)
          .map(copyItem);
      },
      async hasOwnerPublished(botId, channel) {
        return [...marketingItems.values()].some(
          (item) => item.botId === botId && item.channel === channel && isOwnerPublished(item),
        );
      },
      async autopilotSpentMillicents(botId, channel, since) {
        let spent = 0;
        for (const item of marketingItems.values()) {
          if (item.botId === botId && item.channel === channel)
            spent += autopilotSpendOf(item, since);
        }
        return spent;
      },
    },
    connections: {
      async create(connection) {
        if (connections.has(connection.id)) throw new Error("Connection already exists");
        connections.set(connection.id, copyConnection(connection));
      },
      async findById(botId, id) {
        const connection = connections.get(id);
        return connection?.botId === botId ? copyConnection(connection) : null;
      },
      async findByStateHash(stateHash) {
        for (const connection of connections.values()) {
          if (connection.status === "pending" && connection.stateHash === stateHash)
            return copyConnection(connection);
        }
        return null;
      },
      async listByBot(botId) {
        return [...connections.values()]
          .filter((connection) => connection.botId === botId)
          .sort(byCreatedAsc)
          .map(copyConnection);
      },
      async listByUser(userId) {
        return [...connections.values()]
          .filter((connection) => connection.userId === userId)
          .sort(byCreatedAsc)
          .map(copyConnection);
      },
      async update(connection) {
        // Check and set in one synchronous step, like the database's conditional update.
        const current = connections.get(connection.id);
        if (
          !current ||
          current.botId !== connection.botId ||
          current.version !== connection.version
        )
          throw new ConnectionConflictError();
        // Owner and createdAt never change, whatever the caller passed.
        const next = copyConnection({
          ...connection,
          userId: current.userId,
          createdAt: current.createdAt,
          version: connection.version + 1,
        });
        connections.set(connection.id, next);
        return copyConnection(next);
      },
    },
    secrets: {
      async create(secret) {
        if (secrets.has(secret.id)) throw new Error("Secret already exists");
        secrets.set(secret.id, copySecret(secret));
      },
      async findById(id) {
        const secret = secrets.get(id);
        return secret ? copySecret(secret) : null;
      },
      async update(secret) {
        if (secrets.has(secret.id)) secrets.set(secret.id, copySecret(secret));
      },
      async delete(id) {
        secrets.delete(id);
      },
    },
    standingGrants: {
      async create(grant) {
        if (standingGrants.has(grant.id)) throw new Error("Grant already exists");
        checkGrantColumns(grant);
        standingGrants.set(grant.id, { ...grant });
      },
      async findById(botId, id) {
        const grant = standingGrants.get(id);
        return grant?.botId === botId ? { ...grant } : null;
      },
      async listByBot(botId) {
        return [...standingGrants.values()]
          .filter((grant) => grant.botId === botId)
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id))
          .map((grant) => ({ ...grant }));
      },
      async update(grant) {
        if (standingGrants.get(grant.id)?.botId !== grant.botId) return;
        checkGrantColumns(grant);
        standingGrants.set(grant.id, { ...grant });
      },
      async pause(botId, id, at, reason) {
        // Check and set in one synchronous step, like the database's conditional update.
        const current = standingGrants.get(id);
        if (current?.botId !== botId || current.revokedAt !== null) return false;
        // A cleared column reads absent, as every nullable grant column does.
        const { pausedAt: _pausedAt, pauseReason: _pauseReason, ...rest } = current;
        const next: StandingGrant = {
          ...rest,
          ...(at ? { pausedAt: at } : {}),
          ...(reason ? { pauseReason: reason } : {}),
        };
        checkGrantColumns(next);
        standingGrants.set(id, next);
        return true;
      },
      async revoke(botId, id, at, reason) {
        const current = standingGrants.get(id);
        if (current?.botId !== botId || current.revokedAt !== null) return false;
        const next: StandingGrant = {
          ...current,
          revokedAt: at,
          ...(reason ? { pauseReason: reason } : {}),
        };
        checkGrantColumns(next);
        standingGrants.set(id, next);
        return true;
      },
      async countUsedToday(grant, now) {
        const since = startOfUtcDay(now).getTime();
        let used = 0;
        for (const item of marketingItems.values()) {
          // The same rule as the database count: the items made under this grant.
          if (
            item.botId === grant.botId &&
            item.grantId === grant.id &&
            item.createdAt.getTime() >= since
          )
            used += 1;
        }
        return used;
      },
    },
    seo: createMemorySeoRepo(),
    marketingAutopilot: {
      async find(botId) {
        const row = autopilots.get(botId);
        return row ? { ...row } : null;
      },
      async save(row, expectedVersion) {
        // Check and set in one synchronous step, like the database's conditional update.
        const current = autopilots.get(row.botId);
        const stale =
          expectedVersion === null ? current !== undefined : current?.version !== expectedVersion;
        if (stale) throw new MarketingAutopilotConflictError();
        const next: MarketingAutopilot = {
          ...row,
          version: (expectedVersion ?? 0) + 1,
          createdAt: current?.createdAt ?? row.createdAt,
        };
        autopilots.set(row.botId, next);
        return { ...next };
      },
    },
    computerSignIns: {
      async findByUserId(userId) {
        const row = signIns.get(userId);
        return row ? structuredClone(row) : null;
      },
      async create(row) {
        if (signIns.has(row.userId) || [...signIns.values()].some((entry) => entry.id === row.id))
          throw new ComputerSignInConflictError();
        signIns.set(row.userId, structuredClone(row));
      },
      async delete(userId, expectedId) {
        if (signIns.get(userId)?.id !== expectedId) return false;
        return signIns.delete(userId);
      },
      async listIdle(remindSince, releaseSince) {
        return [...signIns.values()]
          .filter(
            (row) =>
              (row.remindedAt === null && row.lastInputAt <= remindSince) ||
              row.lastInputAt <= releaseSince,
          )
          .sort((a, b) => a.lastInputAt.getTime() - b.lastInputAt.getTime())
          .map((row) => structuredClone(row));
      },
      async touch(userId, expectedId, at, unlessAfter) {
        const row = signIns.get(userId);
        if (row?.id !== expectedId) return false;
        if (row.lastInputAt > unlessAfter && row.remindedAt === null) return false;
        row.lastInputAt = new Date(at);
        row.remindedAt = null;
        return true;
      },
      async remind(userId, expectedId, at) {
        const row = signIns.get(userId);
        if (row?.id !== expectedId || row.remindedAt !== null) return false;
        row.remindedAt = new Date(at);
        return true;
      },
    },
  };
}

/** Thrown where the database would refuse a row by one of its CHECKs; names the check, never a value. */
export class MemoryCheckViolationError extends Error {
  constructor(readonly check: string) {
    super(`Check ${check} refused the row`);
    this.name = "MemoryCheckViolationError";
  }
}

const ITEM_NEED_SET: ReadonlySet<string> = new Set(ITEM_NEEDS);
const PAUSE_REASON_SET: ReadonlySet<string> = new Set(PAUSE_REASONS);
/** A mandate's hold and gap, in minutes: the database's bounds. */
const MANDATE_MINUTES_MAX = 10_080;

const inMinutes = (minutes: number | undefined) =>
  minutes !== undefined &&
  Number.isInteger(minutes) &&
  minutes >= 0 &&
  minutes <= MANDATE_MINUTES_MAX;

/**
 * The database's CHECKs on an item's autopilot columns, so the in-memory store
 * refuses what Postgres refuses (`MarketingItem_needs_check`,
 * `MarketingItem_autopilot_check`): a hold code only while proposed and only
 * one of ITEM_NEEDS, a charge never negative, thread reply ids on X only and
 * at most a thread's worth.
 */
function checkItemColumns(item: MarketingItem): void {
  if (item.needs !== undefined && (item.status !== "proposed" || !ITEM_NEED_SET.has(item.needs)))
    throw new MemoryCheckViolationError("MarketingItem_needs_check");
  if (
    (item.chargedMillicents !== undefined && item.chargedMillicents < 0) ||
    (item.remoteParts !== undefined &&
      (item.channel !== "x" || item.remoteParts.length > X_THREAD_PARTS_MAX - 1))
  )
    throw new MemoryCheckViolationError("MarketingItem_autopilot_check");
}

/**
 * The database's CHECKs on a grant's autopilot columns
 * (`StandingGrant_autopilot_check`, `StandingGrant_pauseReason_check`): a
 * card grant carries none of them; a mandate carries its hold, gap and
 * consent version, and a fee limit exactly when it covers X.
 */
function checkGrantColumns(grant: StandingGrant): void {
  if (grant.pauseReason !== undefined && !PAUSE_REASON_SET.has(grant.pauseReason))
    throw new MemoryCheckViolationError("StandingGrant_pauseReason_check");
  const fits = isAutopilotScope(grant.scope)
    ? inMinutes(grant.holdMinutes) &&
      inMinutes(grant.minGapMinutes) &&
      grant.consentVersion !== undefined &&
      grant.consentVersion >= 1 &&
      (grant.scope === "x_posts") === (grant.feeCapMillicents !== undefined) &&
      (grant.feeCapMillicents === undefined || grant.feeCapMillicents >= 0)
    : grant.holdMinutes === undefined &&
      grant.minGapMinutes === undefined &&
      grant.feeCapMillicents === undefined &&
      grant.consentVersion === undefined &&
      !grant.pausedAt &&
      grant.pauseReason === undefined;
  if (!fits) throw new MemoryCheckViolationError("StandingGrant_autopilot_check");
}

/**
 * The first-post rule's test for one item (`MarketingItemRepo.hasOwnerPublished`):
 * an X post or CMS article the owner sent, by an approval in the Feed or on a
 * card, that went out. One rule for every in-memory repository.
 */
export function isOwnerPublished(item: MarketingItem): boolean {
  return (
    scopeForItem(item) !== null &&
    (item.status === "published" || item.status === "removed") &&
    (item.approvedAt !== undefined || item.blockId !== undefined)
  );
}

/**
 * One item's share of `MarketingItemRepo.autopilotSpentMillicents` for the
 * window from `since`, in millicents: what it was charged when it went out in
 * the window, plus, on X, its price while it is reserved (scheduled), being
 * sent (delivering: no receipt yet, so no charge either) or may have posted
 * (failed with "network" in the window). Zero for anything the owner approved
 * or that no grant covers. One rule for every in-memory repository.
 */
export function autopilotSpendOf(item: MarketingItem, since: Date): number {
  if (item.grantId === undefined || item.approvedAt !== undefined) return 0;
  const from = since.getTime();
  const charged =
    (item.publishedAt?.getTime() ?? Number.NEGATIVE_INFINITY) >= from
      ? (item.chargedMillicents ?? 0)
      : 0;
  const reserved =
    item.channel === "x" &&
    (item.status === "scheduled" ||
      item.status === "delivering" ||
      (item.status === "failed" && item.failure === "network" && item.updatedAt.getTime() >= from));
  return charged + (reserved ? xThreadMillicents(item.body) : 0);
}

const byCreatedAsc = (a: Connection, b: Connection): number =>
  a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id);

function copyConnection(connection: Connection): Connection {
  return {
    ...connection,
    scopes: [...connection.scopes],
    destinations: structuredClone(connection.destinations),
  };
}

function copySecret(secret: SecretRecord): SecretRecord {
  return {
    ...secret,
    ciphertext: new Uint8Array(secret.ciphertext),
    nonce: new Uint8Array(secret.nonce),
  };
}

function copyItem(item: MarketingItem): MarketingItem {
  return {
    ...item,
    checks: item.checks.map((check) => ({ ...check })),
    metrics: item.metrics.map((entry) => ({ ...entry, values: { ...entry.values } })),
    ...(item.remoteParts ? { remoteParts: [...item.remoteParts] } : {}),
  };
}
