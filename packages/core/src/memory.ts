import type { BotEvent } from "@hush/contracts";
import { DEFAULT_TASK_SESSION_NAME, TRANSIENT_EVENT_TYPES } from "@hush/contracts";
import type { AgentCardAccount, AgentCardRecord } from "./agent-cards.js";
import type { AgentMailBinding } from "./agent-mail-bindings.js";
import type {
  Bot,
  BotSkill,
  EgressGrant,
  LocalComputerGrant,
  Message,
  OwnerRule,
  Page,
  Run,
  Schedule,
  Session,
  Space,
  Subscription,
  Team,
  TeamInvite,
  TeamMember,
  User,
  WorkspaceEgressGrant,
} from "./domain.js";
import type { Repos } from "./repos.js";
import { TeamExistsError } from "./repos.js";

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
  const messageSeqs = new Map<string, number>();
  const eventSeqs = new Map<string, number>();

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
      async createTaskSession(bot) {
        if (!bots.has(bot.id)) bots.set(bot.id, { ...bot });
        return { ...bots.get(bot.id)! };
      },
      async initializeTaskSession(id, name, task) {
        const bot = bots.get(id);
        if (bot?.parentBotId && bot.name === DEFAULT_TASK_SESSION_NAME && !bot.task)
          bots.set(id, { ...bot, name, task });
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
        const message = build(nextSeq(messageSeqs, botId));
        const list = messages.get(botId) ?? [];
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
        };
      },
      async findByClientNonce(botId, clientNonce) {
        const found = (messages.get(botId) ?? []).find((m) => m.clientNonce === clientNonce);
        return found ? { ...found, blocks: structuredClone(found.blocks) } : null;
      },
      async findLatestByBot(botId) {
        const latest = messages.get(botId)?.at(-1);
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
  };
}
