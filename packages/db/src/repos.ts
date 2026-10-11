import type {
  BotEvent,
  Inference,
  MessageBlock,
  PageAuthor,
  PlanId,
  PlanTerm,
  RulePolicy,
  ScheduleDay,
  ScheduleEffort,
  ScheduleOutcome,
  SkillId,
} from "@hush/contracts";
import {
  DEFAULT_TASK_SESSION_NAME,
  RUN_ACTIVE_STATUSES,
  SCHEDULE_DAYS,
  SCHEDULE_OPTION_DEFAULTS,
  ScheduleEffortSchema,
  TRANSIENT_EVENT_TYPES,
} from "@hush/contracts";
import type {
  AgentCardAccount,
  AgentCardRecord,
  Bot,
  BotSkill,
  EgressGrant,
  LocalComputerGrant,
  Message,
  OwnerRule,
  Page,
  Repos,
  Run,
  Schedule,
  ScheduleClaimPatch,
  Session,
  Space,
  Subscription,
  Team,
  TeamInvite,
  TeamMember,
  User,
  WorkspaceEgressGrant,
} from "@hush/core";
import { TeamExistsError } from "@hush/core";
import type { Inference as DbInference, Prisma, PrismaClient } from "./generated/client.js";

type AgentCardRecordRow = Omit<AgentCardRecord, "assignedBotIds" | "cardType"> & {
  cardType: string | null;
  assignments: { botId: string }[];
};

const cardAssignments = { assignments: { select: { botId: true } } } as const;

function toAgentCardRecord(row: AgentCardRecordRow): AgentCardRecord {
  const { assignments, ...record } = row;
  return {
    ...record,
    cardType: row.cardType as AgentCardRecord["cardType"],
    assignedBotIds: assignments.map(({ botId }) => botId).sort(),
  };
}

function cardRecordData(record: AgentCardRecord) {
  const { assignedBotIds, ...data } = record;
  return {
    ...data,
    assignments: { create: [...new Set(assignedBotIds)].sort().map((botId) => ({ botId })) },
  };
}

interface MessageRow {
  id: string;
  botId: string;
  seq: number;
  role: string;
  blocks: unknown;
  runId: string | null;
  clientNonce: string | null;
  scheduleId: string | null;
  inference: DbInference | null;
  createdAt: Date;
}

interface BotRow {
  id: string;
  userId: string;
  name: string;
  description: string;
  character: Bot["character"];
  parentBotId: string | null;
  task: string | null;
  createdAt: Date;
}

interface RunRow {
  id: string;
  botId: string;
  status: string;
  error: string | null;
  createdAt: Date;
  finishedAt: Date | null;
}

function toMessage(row: MessageRow): Message {
  return {
    id: row.id,
    botId: row.botId,
    seq: row.seq,
    role: row.role as Message["role"],
    blocks: row.blocks as MessageBlock[],
    runId: row.runId ?? undefined,
    clientNonce: row.clientNonce ?? undefined,
    scheduleId: row.scheduleId ?? undefined,
    inference: row.inference ? INFERENCES[row.inference] : undefined,
    createdAt: row.createdAt,
  };
}

// Wire and db values coincide; exhaustive tables in both directions keep the generated
// enums and the @hush/contracts unions from silently drifting apart.
const DB_INFERENCES: Record<Inference, DbInference> = {
  confidential: "confidential",
  standard: "standard",
};

const INFERENCES: Record<DbInference, Inference> = {
  confidential: "confidential",
  standard: "standard",
};

function toBot(row: BotRow): Bot {
  return {
    id: row.id,
    userId: row.userId,
    name: row.name,
    description: row.description,
    character: row.character,
    ...(row.parentBotId ? { parentBotId: row.parentBotId } : {}),
    ...(row.task !== null ? { task: row.task } : {}),
    createdAt: row.createdAt,
  };
}

function toRun(row: RunRow): Run {
  return {
    id: row.id,
    botId: row.botId,
    status: row.status as Run["status"],
    error: row.error ?? undefined,
    createdAt: row.createdAt,
    finishedAt: row.finishedAt ?? undefined,
  };
}

interface LocalGrantRow {
  botId: string;
  deviceId: string;
  createdAt: Date;
  revokedAt: Date | null;
}

function toLocalGrant(row: LocalGrantRow): LocalComputerGrant {
  return {
    botId: row.botId,
    deviceId: row.deviceId,
    createdAt: row.createdAt,
    revokedAt: row.revokedAt ?? null,
  };
}

interface EgressGrantRow {
  botId: string;
  linkId: string;
  deviceId: string;
  createdAt: Date;
  revokedAt: Date | null;
}

function toEgressGrant(row: EgressGrantRow): EgressGrant {
  return {
    botId: row.botId,
    linkId: row.linkId,
    deviceId: row.deviceId,
    createdAt: row.createdAt,
    revokedAt: row.revokedAt ?? null,
  };
}

interface SubscriptionRow {
  teamId: string;
  planId: string;
  term: string;
  provider: string;
  currentPeriodEnd: Date;
  createdAt: Date;
  updatedAt: Date;
}

function toSubscription(row: SubscriptionRow): Subscription {
  return {
    teamId: row.teamId,
    planId: row.planId as PlanId,
    term: row.term as PlanTerm,
    provider: row.provider,
    currentPeriodEnd: row.currentPeriodEnd,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

interface ScheduleRow {
  id: string;
  botId: string;
  instruction: string;
  days: number;
  minuteOfDay: number;
  timeZone: string;
  enabled: boolean;
  nextRunAt: Date | null;
  lastRunAt: Date | null;
  lastOutcome: string | null;
  useComputer: boolean;
  freshStart: boolean;
  effort: string;
  createdAt: Date;
  updatedAt: Date;
}

/** A stored effort the code no longer knows reads as the default. */
function toEffort(value: string): ScheduleEffort {
  const parsed = ScheduleEffortSchema.safeParse(value);
  return parsed.success ? parsed.data : SCHEDULE_OPTION_DEFAULTS.effort;
}

/** Days as a bitmask in SCHEDULE_DAYS order: Mon=1, Tue=2 … Sun=64. */
function daysToMask(days: readonly ScheduleDay[]): number {
  return SCHEDULE_DAYS.reduce(
    (mask, day, index) => (days.includes(day) ? mask | (1 << index) : mask),
    0,
  );
}

function maskToDays(mask: number): ScheduleDay[] {
  return SCHEDULE_DAYS.filter((_, index) => (mask & (1 << index)) !== 0);
}

/** "HH:MM" as minutes after midnight, and back. */
function toMinuteOfDay(time: string): number {
  return Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
}

function toTimeOfDay(minuteOfDay: number): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(Math.floor(minuteOfDay / 60))}:${pad(minuteOfDay % 60)}`;
}

function toSchedule(row: ScheduleRow): Schedule {
  return {
    id: row.id,
    botId: row.botId,
    instruction: row.instruction,
    days: maskToDays(row.days),
    time: toTimeOfDay(row.minuteOfDay),
    timeZone: row.timeZone,
    enabled: row.enabled,
    nextRunAt: row.nextRunAt,
    lastRunAt: row.lastRunAt,
    lastOutcome: row.lastOutcome as ScheduleOutcome | null,
    useComputer: row.useComputer,
    freshStart: row.freshStart,
    effort: toEffort(row.effort),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** Every column a schedule update writes; id, botId and createdAt never change. */
function scheduleFields(schedule: Schedule) {
  return {
    instruction: schedule.instruction,
    days: daysToMask(schedule.days),
    minuteOfDay: toMinuteOfDay(schedule.time),
    timeZone: schedule.timeZone,
    enabled: schedule.enabled,
    nextRunAt: schedule.nextRunAt,
    lastRunAt: schedule.lastRunAt,
    lastOutcome: schedule.lastOutcome,
    useComputer: schedule.useComputer,
    freshStart: schedule.freshStart,
    effort: schedule.effort,
    updatedAt: schedule.updatedAt,
  };
}

interface PageRow {
  id: string;
  teamId: string;
  spaceId: string;
  parentId: string | null;
  title: string;
  body: string;
  position: number;
  revision: number;
  updatedBy: string;
  createdAt: Date;
  updatedAt: Date;
}

function toPage(row: PageRow): Page {
  return { ...row, updatedBy: row.updatedBy as PageAuthor };
}

interface BotSkillRow {
  botId: string;
  skillId: string;
  enabled: boolean;
  createdAt: Date;
  updatedAt: Date;
}

function toBotSkill(row: BotSkillRow): BotSkill {
  // Callers look a stored id up in the library, which skips any it no longer has.
  return { ...row, skillId: row.skillId as SkillId };
}

interface OwnerRuleRow {
  id: string;
  userId: string;
  action: string;
  policy: string;
  createdAt: Date;
}

function toOwnerRule(row: OwnerRuleRow): OwnerRule {
  return { ...row, policy: row.policy as RulePolicy };
}

/** Prisma's unique-constraint violation, matched by code so no runtime import is needed. */
function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code: unknown }).code === "P2002"
  );
}

export function createPrismaRepos(prisma: PrismaClient): Repos {
  return {
    agentMailBindings: {
      findByWorkspace(workspaceId) {
        return prisma.agentMailBinding.findUnique({ where: { workspaceId } });
      },
      async claim(binding, expectedMailboxId) {
        try {
          if (expectedMailboxId === null) {
            await prisma.agentMailBinding.create({ data: binding });
            return true;
          }
          const { count } = await prisma.agentMailBinding.updateMany({
            where: { workspaceId: binding.workspaceId, mailboxId: expectedMailboxId },
            data: { mailboxId: binding.mailboxId },
          });
          return count === 1;
        } catch (error) {
          if (isUniqueViolation(error)) return false;
          throw error;
        }
      },
    },
    agentCards: {
      async findAccount(id) {
        const row = await prisma.agentCardAccount.findUnique({ where: { id } });
        return row
          ? { ...row, setupStatus: row.setupStatus as AgentCardAccount["setupStatus"] }
          : null;
      },
      async saveAccount(account) {
        await prisma.agentCardAccount.upsert({
          where: { id: account.id },
          create: account,
          update: {},
        });
        await prisma.agentCardAccount.updateMany({
          where: { id: account.id, providerAccountId: null },
          data: {
            setupSessionId: account.setupSessionId,
            setupStatus: account.setupStatus,
            updatedAt: account.updatedAt,
          },
        });
      },
      async connectSandboxAccount(account) {
        if (!account.testMode) throw new Error("Sandbox account unavailable");
        return prisma.$transaction(async (tx) => {
          await tx.agentCardAccount.upsert({
            where: { id: account.id },
            create: account,
            update: {},
          });
          await tx.agentCardAccount.updateMany({
            where: { id: account.id, testMode: true, providerAccountId: null },
            data: {
              providerAccountId: account.providerAccountId,
              setupSessionId: null,
              setupStatus: "completed",
              updatedAt: account.updatedAt,
            },
          });
          const row = await tx.agentCardAccount.findUnique({ where: { id: account.id } });
          if (!row?.testMode) throw new Error("Sandbox account unavailable");
          return { ...row, setupStatus: row.setupStatus as AgentCardAccount["setupStatus"] };
        });
      },
      async updateSetup(id, sessionId, status, providerAccountId, at) {
        if (status === "completed" && !providerAccountId) return;
        await prisma.agentCardAccount.updateMany({
          where: {
            id,
            setupSessionId: sessionId,
            providerAccountId: null,
            setupStatus: { in: status === "pending" ? ["pending"] : ["pending", "verified"] },
          },
          data: {
            setupStatus: status,
            providerAccountId: status === "completed" ? providerAccountId : null,
            updatedAt: at,
          },
        });
      },
      async findRecord(id) {
        const row = await prisma.agentCardRecord.findUnique({
          where: { id },
          include: cardAssignments,
        });
        return row ? toAgentCardRecord(row) : null;
      },
      async reserveRecord(record) {
        return prisma.$transaction(async (tx) => {
          // Nested assignment writes need the same account lock as finalization/assignment.
          await tx.agentCardAccount.update({
            where: { id: record.accountId },
            data: { updatedAt: record.updatedAt },
          });
          const existing = await tx.agentCardRecord.findUnique({
            where: { id: record.id },
            include: cardAssignments,
          });
          if (existing) return toAgentCardRecord(existing);
          const row = await tx.agentCardRecord.create({
            data: cardRecordData(record),
            include: cardAssignments,
          });
          return toAgentCardRecord(row);
        });
      },
      async finalizeRecord(id, accountId, providerCardId, at) {
        return prisma.$transaction(async (tx) => {
          // A row lock serializes assignment and finalization across API instances.
          await tx.agentCardAccount.update({ where: { id: accountId }, data: { updatedAt: at } });
          const intent = await tx.agentCardRecord.findUnique({
            where: { id },
            include: cardAssignments,
          });
          if (
            !intent ||
            intent.accountId !== accountId ||
            (intent.providerCardId && intent.providerCardId !== providerCardId)
          )
            throw new Error("Card intent unavailable");
          const existing = await tx.agentCardRecord.findUnique({
            where: { accountId_providerCardId: { accountId, providerCardId } },
            include: cardAssignments,
          });
          if (existing?.id === id) return toAgentCardRecord(existing);
          if (existing?.requestHash) throw new Error("Card intent unavailable");
          if (existing) await tx.agentCardRecord.delete({ where: { id: existing.id } });
          const row = await tx.agentCardRecord.update({
            where: { id },
            data: {
              providerCardId,
              ...(existing
                ? {
                    assignments: {
                      deleteMany: {},
                      create: existing.assignments.map(({ botId }) => ({ botId })),
                    },
                  }
                : {}),
              updatedAt: at,
            },
            include: cardAssignments,
          });
          return toAgentCardRecord(row);
        });
      },
      async assignRecord(record) {
        await prisma.$transaction(async (tx) => {
          await tx.agentCardAccount.update({
            where: { id: record.accountId },
            data: { updatedAt: record.updatedAt },
          });
          const existing = await tx.agentCardRecord.findUnique({
            where: {
              accountId_providerCardId: {
                accountId: record.accountId,
                providerCardId: record.providerCardId,
              },
            },
          });
          if (existing) {
            await tx.agentCardRecord.update({
              where: { id: existing.id },
              data: {
                assignments: { deleteMany: {}, ...cardRecordData(record).assignments },
                updatedAt: record.updatedAt,
              },
            });
          } else {
            await tx.agentCardRecord.create({
              data: cardRecordData({ ...record, requestHash: null }),
            });
          }
        });
      },
      async listRecords(accountId) {
        const rows = await prisma.agentCardRecord.findMany({
          where: { accountId },
          orderBy: { createdAt: "asc" },
          include: cardAssignments,
        });
        return rows.map(toAgentCardRecord);
      },
    },
    users: {
      async create(user: User): Promise<void> {
        await prisma.user.create({ data: user });
      },
      async createWithSession(user: User, session: Session): Promise<void> {
        await prisma.$transaction(async (tx) => {
          await tx.user.create({ data: user });
          await tx.session.create({ data: session });
        });
      },
      async markBackupConfirmed(userId: string, at: Date): Promise<void> {
        // The null filter keeps the first confirmation time; a no-op afterwards.
        await prisma.user.updateMany({
          where: { id: userId, backupConfirmedAt: null },
          data: { backupConfirmedAt: at },
        });
      },
      async findById(id: string): Promise<User | null> {
        return prisma.user.findUnique({ where: { id } });
      },
      async findByAccountHash(accountHash: string): Promise<User | null> {
        return prisma.user.findUnique({ where: { accountHash } });
      },
    },
    sessions: {
      async create(session: Session): Promise<void> {
        await prisma.session.create({ data: session });
      },
      async findByTokenHash(tokenHash: string): Promise<Session | null> {
        return prisma.session.findUnique({ where: { tokenHash } });
      },
      async delete(tokenHash: string): Promise<void> {
        // deleteMany keeps logout idempotent when the session is already gone.
        await prisma.session.deleteMany({ where: { tokenHash } });
      },
      async touch(tokenHash: string, expiresAt: Date): Promise<void> {
        // updateMany keeps renewal a no-op when the session is already gone.
        await prisma.session.updateMany({ where: { tokenHash }, data: { expiresAt } });
      },
      async deleteExpired(now: Date): Promise<number> {
        const { count } = await prisma.session.deleteMany({ where: { expiresAt: { lte: now } } });
        return count;
      },
    },
    teams: {
      async create(team: Team): Promise<void> {
        try {
          await prisma.team.create({ data: team });
        } catch (error) {
          // ownerId is unique: a second team for the same owner.
          if (isUniqueViolation(error)) throw new TeamExistsError();
          throw error;
        }
      },
      async findByOwnerId(ownerId: string): Promise<Team | null> {
        return prisma.team.findUnique({ where: { ownerId } });
      },
      async findById(id: string): Promise<Team | null> {
        return prisma.team.findUnique({ where: { id } });
      },
      async listForUser(userId: string): Promise<Team[]> {
        return prisma.team.findMany({
          where: { OR: [{ ownerId: userId }, { members: { some: { userId } } }] },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        });
      },
      async rename(id: string, ownerId: string, name: string): Promise<Team | null> {
        const { count } = await prisma.team.updateMany({ where: { id, ownerId }, data: { name } });
        return count === 0 ? null : prisma.team.findUnique({ where: { id } });
      },
      async listMembers(teamId: string): Promise<TeamMember[]> {
        return prisma.teamMember.findMany({
          where: { teamId },
          orderBy: [{ joinedAt: "asc" }, { id: "asc" }],
        });
      },
      async findMember(teamId: string, userId: string): Promise<TeamMember | null> {
        return prisma.teamMember.findUnique({ where: { teamId_userId: { teamId, userId } } });
      },
      async createInvite(invite: TeamInvite): Promise<void> {
        await prisma.teamInvite.create({ data: invite });
      },
      async listInvites(teamId: string, now: Date): Promise<TeamInvite[]> {
        return prisma.teamInvite.findMany({
          where: { teamId, revokedAt: null, usedAt: null, expiresAt: { gt: now } },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        });
      },
      async revokeInvite(teamId: string, id: string, at: Date): Promise<boolean> {
        const { count } = await prisma.teamInvite.updateMany({
          where: { id, teamId, revokedAt: null, usedAt: null },
          data: { revokedAt: at },
        });
        return count === 1;
      },
      async acceptInvite(tokenHash, userId, memberId, at) {
        try {
          return await prisma.$transaction(async (tx) => {
            const invite = await tx.teamInvite.findUnique({ where: { tokenHash } });
            if (
              !invite ||
              invite.revokedAt !== null ||
              invite.usedAt !== null ||
              invite.expiresAt <= at
            )
              return { status: "unavailable" as const };
            const team = await tx.team.findUnique({ where: { id: invite.teamId } });
            if (!team) return { status: "unavailable" as const };
            if (
              team.ownerId === userId ||
              (await tx.teamMember.findUnique({
                where: { teamId_userId: { teamId: team.id, userId } },
              }))
            )
              return { status: "already_member" as const };
            // Conditional UPDATE takes the row lock: concurrent joins/revocation cannot both win.
            const { count } = await tx.teamInvite.updateMany({
              where: {
                id: invite.id,
                tokenHash,
                revokedAt: null,
                usedAt: null,
                expiresAt: { gt: at },
              },
              data: { usedAt: at },
            });
            if (count !== 1) return { status: "unavailable" as const };
            await tx.teamMember.create({
              data: { id: memberId, teamId: team.id, userId, joinedAt: at },
            });
            return { status: "joined" as const, team };
          });
        } catch (error) {
          // Simultaneous invitations for one account: the membership constraint wins,
          // rolling back this invitation's consumption together with the failed insert.
          if (isUniqueViolation(error)) return { status: "already_member" };
          throw error;
        }
      },
      async removeMember(teamId: string, id: string): Promise<boolean> {
        const { count } = await prisma.teamMember.deleteMany({ where: { teamId, id } });
        return count === 1;
      },
      async leave(teamId: string, userId: string): Promise<boolean> {
        const { count } = await prisma.teamMember.deleteMany({ where: { teamId, userId } });
        return count === 1;
      },
    },
    subscriptions: {
      async findByTeamId(teamId: string): Promise<Subscription | null> {
        const row = await prisma.subscription.findUnique({ where: { teamId } });
        return row ? toSubscription(row) : null;
      },
      async save(subscription: Subscription): Promise<void> {
        const { teamId, ...fields } = subscription;
        await prisma.subscription.upsert({
          where: { teamId },
          create: subscription,
          update: fields,
        });
      },
    },
    bots: {
      async create(bot: Bot): Promise<void> {
        await prisma.bot.create({ data: bot });
      },
      async createTaskSession(bot) {
        const saved = await prisma.bot.upsert({
          where: { id: bot.id },
          create: bot,
          update: {},
        });
        return toBot(saved);
      },
      async initializeTaskSession(id, name, task) {
        await prisma.bot.updateMany({
          where: {
            id,
            name: DEFAULT_TASK_SESSION_NAME,
            parentBotId: { not: null },
            OR: [{ task: null }, { task: "" }],
          },
          data: { name, task },
        });
      },
      async rename(id, name) {
        await prisma.bot.updateMany({ where: { id }, data: { name } });
      },
      async findById(id: string): Promise<Bot | null> {
        const bot = await prisma.bot.findUnique({ where: { id } });
        return bot ? toBot(bot) : null;
      },
      async listByUserId(userId: string): Promise<Bot[]> {
        const bots = await prisma.bot.findMany({
          where: { userId },
          orderBy: { createdAt: "asc" },
        });
        return bots.map(toBot);
      },
      async listAll(): Promise<Bot[]> {
        return (await prisma.bot.findMany({ orderBy: { createdAt: "asc" } })).map(toBot);
      },
    },
    messages: {
      async append(botId: string, build: (seq: number) => Message): Promise<Message> {
        return prisma.$transaction(async (tx) => {
          const bot = await tx.bot.update({
            where: { id: botId },
            data: { nextMessageSeq: { increment: 1 } },
            select: { nextMessageSeq: true },
          });
          const message = build(bot.nextMessageSeq);
          await tx.message.create({
            data: {
              id: message.id,
              botId: message.botId,
              seq: message.seq,
              role: message.role,
              blocks: message.blocks,
              runId: message.runId ?? null,
              clientNonce: message.clientNonce ?? null,
              scheduleId: message.scheduleId ?? null,
              inference: message.inference ? DB_INFERENCES[message.inference] : null,
              createdAt: message.createdAt,
            },
          });
          return message;
        });
      },
      async update(message: Message): Promise<void> {
        // Scoped to its bot and quiet when gone, unlike `update`, which throws.
        await prisma.message.updateMany({
          where: { id: message.id, botId: message.botId },
          data: {
            blocks: message.blocks,
            inference: message.inference ? DB_INFERENCES[message.inference] : null,
          },
        });
      },
      async findByClientNonce(botId: string, clientNonce: string): Promise<Message | null> {
        const row = await prisma.message.findUnique({
          where: { botId_clientNonce: { botId, clientNonce } },
        });
        return row ? toMessage(row) : null;
      },
      async findLatestByBot(botId: string): Promise<Message | null> {
        const row = await prisma.message.findFirst({
          where: { botId },
          orderBy: { seq: "desc" },
        });
        return row ? toMessage(row) : null;
      },
      async listByBot(botId: string): Promise<Message[]> {
        const rows = await prisma.message.findMany({
          where: { botId },
          orderBy: { seq: "asc" },
        });
        return rows.map(toMessage);
      },
    },
    runs: {
      async create(run: Run): Promise<void> {
        await prisma.run.create({
          data: {
            id: run.id,
            botId: run.botId,
            status: run.status,
            error: run.error ?? null,
            createdAt: run.createdAt,
            finishedAt: run.finishedAt ?? null,
          },
        });
      },
      async findById(id: string): Promise<Run | null> {
        const row = await prisma.run.findUnique({ where: { id } });
        return row ? toRun(row) : null;
      },
      async findActiveByBot(botId: string): Promise<Run | null> {
        const row = await prisma.run.findFirst({
          where: { botId, status: { in: [...RUN_ACTIVE_STATUSES] } },
        });
        return row ? toRun(row) : null;
      },
      async findLatestByBot(botId: string): Promise<Run | null> {
        const row = await prisma.run.findFirst({
          where: { botId },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        });
        return row ? toRun(row) : null;
      },
      async listActive(): Promise<Run[]> {
        const rows = await prisma.run.findMany({
          where: { status: { in: [...RUN_ACTIVE_STATUSES] } },
        });
        return rows.map(toRun);
      },
      async update(run: Run): Promise<void> {
        await prisma.run.update({
          where: { id: run.id },
          data: {
            status: run.status,
            error: run.error ?? null,
            finishedAt: run.finishedAt ?? null,
          },
        });
      },
    },
    events: {
      async append(botId: string, build: (seq: number) => BotEvent): Promise<BotEvent> {
        return prisma.$transaction(async (tx) => {
          const bot = await tx.bot.update({
            where: { id: botId },
            data: { nextEventSeq: { increment: 1 } },
            select: { nextEventSeq: true },
          });
          const event = build(bot.nextEventSeq);
          await tx.event.create({
            data: {
              botId,
              seq: event.seq,
              type: event.type,
              runId: "runId" in event ? event.runId : null,
              payload: event as Prisma.InputJsonValue,
              createdAt: new Date(),
            },
          });
          return event;
        });
      },
      async listSince(botId: string, afterSeq: number): Promise<BotEvent[]> {
        const rows = await prisma.event.findMany({
          where: { botId, seq: { gt: afterSeq } },
          orderBy: { seq: "asc" },
        });
        return rows.map((row) => row.payload as BotEvent);
      },
      async latestSeq(botId: string): Promise<number> {
        // The per-bot counter is the single source of truth for allocated seqs.
        const bot = await prisma.bot.findUnique({
          where: { id: botId },
          select: { nextEventSeq: true },
        });
        return bot?.nextEventSeq ?? 0;
      },
      async pruneTransient(botId: string, runId: string): Promise<void> {
        await prisma.event.deleteMany({
          where: { botId, runId, type: { in: [...TRANSIENT_EVENT_TYPES] } },
        });
      },
    },
    localGrants: {
      async findByBot(botId: string): Promise<LocalComputerGrant | null> {
        const row = await prisma.localComputerGrant.findUnique({ where: { botId } });
        return row ? toLocalGrant(row) : null;
      },
      async upsert(grant: LocalComputerGrant): Promise<void> {
        await prisma.localComputerGrant.upsert({
          where: { botId: grant.botId },
          create: {
            botId: grant.botId,
            deviceId: grant.deviceId,
            createdAt: grant.createdAt,
            revokedAt: grant.revokedAt,
          },
          // Re-allow clears any prior revocation and rebinds the device.
          update: {
            deviceId: grant.deviceId,
            createdAt: grant.createdAt,
            revokedAt: grant.revokedAt,
          },
        });
      },
      async revoke(botId: string, revokedAt: Date): Promise<void> {
        // updateMany keeps revoke idempotent when there is no active grant.
        await prisma.localComputerGrant.updateMany({
          where: { botId, revokedAt: null },
          data: { revokedAt },
        });
      },
    },
    egressGrants: {
      async findByWorkspace(userId: string): Promise<WorkspaceEgressGrant | null> {
        return prisma.workspaceEgressGrant.findUnique({ where: { userId } });
      },
      async upsertWorkspace(grant: WorkspaceEgressGrant): Promise<void> {
        const { userId, ...fields } = grant;
        await prisma.workspaceEgressGrant.upsert({
          where: { userId },
          create: { userId, ...fields },
          update: fields,
        });
      },
      async revokeWorkspace(userId: string, revokedAt: Date): Promise<void> {
        await prisma.workspaceEgressGrant.updateMany({
          where: { userId, revokedAt: null },
          data: { revokedAt },
        });
      },
      async findByBot(botId: string): Promise<EgressGrant | null> {
        const row = await prisma.egressGrant.findUnique({ where: { botId } });
        return row ? toEgressGrant(row) : null;
      },
      async listActiveByUser(userId: string): Promise<EgressGrant[]> {
        const rows = await prisma.egressGrant.findMany({
          where: { revokedAt: null, bot: { userId } },
          orderBy: [{ createdAt: "asc" }, { botId: "asc" }],
        });
        return rows.map(toEgressGrant);
      },
      async upsert(grant: EgressGrant): Promise<void> {
        const fields = {
          linkId: grant.linkId,
          deviceId: grant.deviceId,
          createdAt: grant.createdAt,
          revokedAt: grant.revokedAt,
        };
        // Re-allow rebinds the link and device and clears any prior revocation.
        await prisma.egressGrant.upsert({
          where: { botId: grant.botId },
          create: { botId: grant.botId, ...fields },
          update: fields,
        });
      },
      async revoke(botId: string, revokedAt: Date): Promise<void> {
        // updateMany keeps revoke idempotent when there is no active grant.
        await prisma.egressGrant.updateMany({
          where: { botId, revokedAt: null },
          data: { revokedAt },
        });
      },
    },
    schedules: {
      async create(schedule: Schedule): Promise<void> {
        await prisma.schedule.create({
          data: {
            id: schedule.id,
            botId: schedule.botId,
            ...scheduleFields(schedule),
            createdAt: schedule.createdAt,
          },
        });
      },
      async findById(botId: string, id: string): Promise<Schedule | null> {
        const row = await prisma.schedule.findFirst({ where: { id, botId } });
        return row ? toSchedule(row) : null;
      },
      async listByBot(botId: string): Promise<Schedule[]> {
        const rows = await prisma.schedule.findMany({
          where: { botId },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        });
        return rows.map(toSchedule);
      },
      async update(schedule: Schedule): Promise<void> {
        // Scoped by bot; updateMany keeps an update of a deleted schedule a no-op.
        await prisma.schedule.updateMany({
          where: { id: schedule.id, botId: schedule.botId },
          data: scheduleFields(schedule),
        });
      },
      async delete(botId: string, id: string): Promise<void> {
        await prisma.schedule.deleteMany({ where: { id, botId } });
      },
      async listDue(now: Date, limit: number): Promise<Schedule[]> {
        const rows = await prisma.schedule.findMany({
          where: { enabled: true, nextRunAt: { lte: now } },
          orderBy: [{ nextRunAt: "asc" }, { id: "asc" }],
          take: limit,
        });
        return rows.map(toSchedule);
      },
      async claim(
        id: string,
        expectedNextRunAt: Date,
        patch: ScheduleClaimPatch,
      ): Promise<boolean> {
        // The conditional update is the compare-and-set: one writer wins per occurrence.
        const { count } = await prisma.schedule.updateMany({
          where: { id, enabled: true, nextRunAt: expectedNextRunAt },
          data: patch,
        });
        return count === 1;
      },
      async setOutcome(id: string, outcome: ScheduleOutcome, updatedAt: Date): Promise<void> {
        await prisma.schedule.updateMany({
          where: { id },
          data: { lastOutcome: outcome, updatedAt },
        });
      },
    },
    spaces: {
      async create(space: Space): Promise<void> {
        await prisma.space.create({ data: space });
      },
      async findById(teamId: string, id: string): Promise<Space | null> {
        return prisma.space.findFirst({ where: { id, teamId } });
      },
      async listByTeamId(teamId: string): Promise<Space[]> {
        return prisma.space.findMany({
          where: { teamId },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        });
      },
      async update(space: Space): Promise<void> {
        // Scoped by workspace; updateMany keeps an update of a deleted space a no-op.
        await prisma.space.updateMany({
          where: { id: space.id, teamId: space.teamId },
          data: { name: space.name, updatedAt: space.updatedAt },
        });
      },
      async delete(teamId: string, id: string): Promise<void> {
        // Its pages go explicitly in the same transaction; the cascade is only a backstop.
        await prisma.$transaction(async (tx) => {
          await tx.page.deleteMany({ where: { teamId, spaceId: id } });
          await tx.space.deleteMany({ where: { id, teamId } });
        });
      },
    },
    pages: {
      async create(page: Page): Promise<void> {
        await prisma.page.create({ data: page });
      },
      async findById(teamId: string, id: string): Promise<Page | null> {
        const row = await prisma.page.findFirst({ where: { id, teamId } });
        return row ? toPage(row) : null;
      },
      async listBySpace(teamId: string, spaceId: string): Promise<Page[]> {
        const rows = await prisma.page.findMany({
          where: { teamId, spaceId },
          orderBy: [
            { parentId: { sort: "asc", nulls: "first" } },
            { position: "asc" },
            { id: "asc" },
          ],
        });
        return rows.map(toPage);
      },
      async countBySpace(teamId: string, spaceId: string): Promise<number> {
        return prisma.page.count({ where: { teamId, spaceId } });
      },
      async searchByTeamId(teamId: string, query: string, limit: number): Promise<Page[]> {
        const rows = await prisma.page.findMany({
          where: {
            teamId,
            OR: [
              { title: { contains: query, mode: "insensitive" } },
              { body: { contains: query, mode: "insensitive" } },
            ],
          },
          orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
          take: limit,
        });
        return rows.map(toPage);
      },
      async update(page: Page, expectedRevision: number): Promise<boolean> {
        // The conditional update is the compare-and-set: a stale revision writes nothing.
        const { count } = await prisma.page.updateMany({
          where: { id: page.id, teamId: page.teamId, revision: expectedRevision },
          data: {
            parentId: page.parentId,
            title: page.title,
            body: page.body,
            position: page.position,
            revision: page.revision,
            updatedBy: page.updatedBy,
            updatedAt: page.updatedAt,
          },
        });
        return count === 1;
      },
      async deleteMany(teamId: string, ids: readonly string[]): Promise<void> {
        if (ids.length === 0) return;
        await prisma.page.deleteMany({ where: { teamId, id: { in: [...ids] } } });
      },
    },
    skills: {
      async listByBot(botId: string): Promise<BotSkill[]> {
        const rows = await prisma.botSkill.findMany({
          where: { botId },
          orderBy: [{ createdAt: "asc" }, { skillId: "asc" }],
        });
        return rows.map(toBotSkill);
      },
      async find(botId: string, skillId: SkillId): Promise<BotSkill | null> {
        const row = await prisma.botSkill.findUnique({
          where: { botId_skillId: { botId, skillId } },
        });
        return row ? toBotSkill(row) : null;
      },
      async upsert(skill: BotSkill): Promise<void> {
        await prisma.botSkill.upsert({
          where: { botId_skillId: { botId: skill.botId, skillId: skill.skillId } },
          create: {
            botId: skill.botId,
            skillId: skill.skillId,
            enabled: skill.enabled,
            createdAt: skill.createdAt,
            updatedAt: skill.updatedAt,
          },
          // Already on the bot: it keeps its place in the order it was added.
          update: { enabled: skill.enabled, updatedAt: skill.updatedAt },
        });
      },
      async update(skill: BotSkill): Promise<void> {
        // updateMany keeps an update of a removed skill a no-op.
        await prisma.botSkill.updateMany({
          where: { botId: skill.botId, skillId: skill.skillId },
          data: { enabled: skill.enabled, updatedAt: skill.updatedAt },
        });
      },
      async delete(botId: string, skillId: SkillId): Promise<void> {
        await prisma.botSkill.deleteMany({ where: { botId, skillId } });
      },
    },
    rules: {
      async create(rule: OwnerRule): Promise<void> {
        await prisma.ownerRule.create({ data: rule });
      },
      async listByUser(userId: string): Promise<OwnerRule[]> {
        const rows = await prisma.ownerRule.findMany({
          where: { userId },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        });
        return rows.map(toOwnerRule);
      },
      async countByUser(userId: string): Promise<number> {
        return prisma.ownerRule.count({ where: { userId } });
      },
      async delete(userId: string, id: string): Promise<void> {
        // deleteMany keeps a delete of a missing or another account's rule a no-op.
        await prisma.ownerRule.deleteMany({ where: { id, userId } });
      },
    },
  };
}
