import type { BotEvent } from "@hush/contracts";
import { DEFAULT_TASK_SESSION_NAME } from "@hush/contracts";
import type {
  Bot,
  BotSkill,
  Message,
  Page,
  Run,
  Schedule,
  Session,
  Space,
  Subscription,
  Team,
  User,
} from "@hush/core";
import { TeamExistsError } from "@hush/core";
import { describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "./generated/client.js";
import { createPrismaRepos } from "./repos.js";

interface UserRow {
  id: string;
  accountHash: string;
  createdAt: Date;
  backupConfirmedAt: Date | null;
}

interface SessionRow {
  tokenHash: string;
  userId: string;
  createdAt: Date;
  expiresAt: Date;
}

interface TeamRow {
  id: string;
  ownerId: string;
  name: string;
  createdAt: Date;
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

interface BotRow {
  id: string;
  userId: string;
  name: string;
  description: string;
  character: Bot["character"];
  parentBotId: string | null;
  task: string | null;
  templateId?: string | null;
  templateSpaceId?: string | null;
  templateSetup?: string | null;
  nextMessageSeq: number;
  nextEventSeq: number;
  createdAt: Date;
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
  inference: "confidential" | "standard" | null;
  contextTokens?: number | null;
  createdAt: Date;
}

interface RunRow {
  id: string;
  botId: string;
  status: string;
  error: string | null;
  steps: number | null;
  tokens: number | null;
  createdAt: Date;
  finishedAt: Date | null;
}

interface EventRow {
  botId: string;
  seq: number;
  type: string;
  runId: string | null;
  payload: unknown;
  createdAt: Date;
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
  slot: string | null;
  model: string | null;
  createdAt: Date;
  updatedAt: Date;
}

interface ScheduleWhere {
  id?: string;
  botId?: string;
  enabled?: boolean;
  nextRunAt?: Date | { lte: Date };
}

/** Prisma's `where` semantics for the filters the schedule repo uses. */
function scheduleMatches(row: ScheduleRow, where: ScheduleWhere): boolean {
  const { nextRunAt } = where;
  return (
    (where.id === undefined || row.id === where.id) &&
    (where.botId === undefined || row.botId === where.botId) &&
    (where.enabled === undefined || row.enabled === where.enabled) &&
    (nextRunAt === undefined ||
      (row.nextRunAt !== null &&
        (nextRunAt instanceof Date
          ? row.nextRunAt.getTime() === nextRunAt.getTime()
          : row.nextRunAt.getTime() <= nextRunAt.lte.getTime())))
  );
}

interface SpaceRow {
  id: string;
  teamId: string;
  name: string;
  createdAt: Date;
  updatedAt: Date;
}

interface SpaceWhere {
  id?: string;
  teamId?: string;
}

function spaceMatches(row: SpaceRow, where: SpaceWhere): boolean {
  return (
    (where.id === undefined || row.id === where.id) &&
    (where.teamId === undefined || row.teamId === where.teamId)
  );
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

interface Contains {
  contains: string;
  mode: "insensitive";
}

interface PageWhere {
  id?: string | { in: string[] };
  teamId?: string;
  spaceId?: string;
  revision?: number;
  OR?: ({ title: Contains } | { body: Contains })[];
}

/** Prisma's `where` semantics for the filters the page repo uses. */
function pageMatches(row: PageRow, where: PageWhere): boolean {
  const { id } = where;
  const contains = (value: string, filter: Contains) =>
    value.toLowerCase().includes(filter.contains.toLowerCase());
  return (
    (id === undefined || (typeof id === "string" ? row.id === id : id.in.includes(row.id))) &&
    (where.teamId === undefined || row.teamId === where.teamId) &&
    (where.spaceId === undefined || row.spaceId === where.spaceId) &&
    (where.revision === undefined || row.revision === where.revision) &&
    (where.OR === undefined ||
      where.OR.some((filter) =>
        "title" in filter ? contains(row.title, filter.title) : contains(row.body, filter.body),
      ))
  );
}

type PageOrder =
  | [{ parentId: { sort: "asc"; nulls: "first" } }, { position: "asc" }, { id: "asc" }]
  | [{ updatedAt: "desc" }, { id: "asc" }];

interface BotSkillRow {
  botId: string;
  skillId: string;
  enabled: boolean;
  createdAt: Date;
  updatedAt: Date;
}

interface BotSkillKey {
  botId_skillId: { botId: string; skillId: string };
}

interface BotSkillWhere {
  botId?: string;
  skillId?: string;
}

function botSkillMatches(row: BotSkillRow, where: BotSkillWhere): boolean {
  return (
    (where.botId === undefined || row.botId === where.botId) &&
    (where.skillId === undefined || row.skillId === where.skillId)
  );
}

interface CounterUpdate {
  nextMessageSeq?: { increment: number };
  nextEventSeq?: { increment: number };
}

type RunQuery = {
  where: { botId: string; status?: string | { in: string[] } };
  orderBy?: Record<string, "asc" | "desc">[];
};

/** Prisma's `where` and `orderBy` semantics for the queries the run repo makes. */
function queryRuns(runs: RunRow[], args: RunQuery): RunRow[] {
  const { status } = args.where;
  const matching = runs.filter(
    (row) =>
      row.botId === args.where.botId &&
      (status === undefined ||
        (typeof status === "string" ? row.status === status : status.in.includes(row.status))),
  );
  const keys = args.orderBy ?? [];
  const value = (row: RunRow, key: string): number | string =>
    key === "createdAt" ? row.createdAt.getTime() : key === "id" ? row.id : row.status;
  matching.sort((a, b) => {
    for (const entry of keys) {
      for (const [key, direction] of Object.entries(entry)) {
        const left = value(a, key);
        const right = value(b, key);
        if (left === right) continue;
        const sign = left < right ? -1 : 1;
        return direction === "asc" ? sign : -sign;
      }
    }
    return 0;
  });
  return matching;
}

/** Prisma's DbNull marker: an object enum value, never a plain JSON object. */
function isDbNull(value: unknown): boolean {
  return (
    typeof value === "object" &&
    value !== null &&
    Object.getOwnPropertySymbols(value).some((symbol) => String(symbol).includes("prisma"))
  );
}

/** Shaped like Prisma's unique-constraint error (only the code matters). */
function uniqueViolation(): Error {
  return Object.assign(new Error("Unique constraint failed"), { code: "P2002" });
}

function createStubPrisma() {
  const users: UserRow[] = [];
  const sessions: SessionRow[] = [];
  const teams: TeamRow[] = [];
  const subscriptions: SubscriptionRow[] = [];
  const bots: BotRow[] = [];
  const messages: MessageRow[] = [];
  const runs: RunRow[] = [];
  const events: EventRow[] = [];
  const schedules: ScheduleRow[] = [];
  const spaces: SpaceRow[] = [];
  const pages: PageRow[] = [];
  const botSkills: BotSkillRow[] = [];
  const messageFindFirstCalls: unknown[] = [];
  const runFindFirstCalls: unknown[] = [];
  const eventDeleteManyCalls: unknown[] = [];
  const scheduleCalls: unknown[] = [];
  const spaceCalls: unknown[] = [];
  const pageCalls: unknown[] = [];
  const skillCalls: unknown[] = [];
  const stub = {
    // Rolls the tables its callers write back when the callback throws, like a real transaction.
    $transaction: async <T>(fn: (tx: unknown) => Promise<T>) => {
      const snapshot = {
        users: [...users],
        sessions: [...sessions],
        spaces: spaces.map((row) => ({ ...row })),
        pages: pages.map((row) => ({ ...row })),
        bots: bots.map((row) => ({ ...row })),
        botSkills: botSkills.map((row) => ({ ...row })),
      };
      try {
        return await fn(stub);
      } catch (error) {
        users.splice(0, users.length, ...snapshot.users);
        sessions.splice(0, sessions.length, ...snapshot.sessions);
        spaces.splice(0, spaces.length, ...snapshot.spaces);
        pages.splice(0, pages.length, ...snapshot.pages);
        bots.splice(0, bots.length, ...snapshot.bots);
        botSkills.splice(0, botSkills.length, ...snapshot.botSkills);
        throw error;
      }
    },
    user: {
      create: async ({ data }: { data: UserRow }) => {
        if (users.some((row) => row.id === data.id || row.accountHash === data.accountHash)) {
          throw uniqueViolation();
        }
        users.push({ ...data });
        return { ...data };
      },
      findUnique: async ({ where }: { where: { id?: string; accountHash?: string } }) =>
        users.find((row) =>
          where.id !== undefined ? row.id === where.id : row.accountHash === where.accountHash,
        ) ?? null,
      updateMany: async ({
        where,
        data,
      }: {
        where: { id: string; backupConfirmedAt: null };
        data: { backupConfirmedAt: Date };
      }) => {
        const matching = users.filter(
          (row) => row.id === where.id && row.backupConfirmedAt === where.backupConfirmedAt,
        );
        for (const row of matching) row.backupConfirmedAt = data.backupConfirmedAt;
        return { count: matching.length };
      },
    },
    session: {
      create: async ({ data }: { data: SessionRow }) => {
        if (sessions.some((row) => row.tokenHash === data.tokenHash)) throw uniqueViolation();
        sessions.push({ ...data });
        return { ...data };
      },
      findUnique: async ({ where }: { where: { tokenHash: string } }) =>
        sessions.find((row) => row.tokenHash === where.tokenHash) ?? null,
      updateMany: async ({
        where,
        data,
      }: {
        where: { tokenHash: string };
        data: { expiresAt: Date };
      }) => {
        const matching = sessions.filter((row) => row.tokenHash === where.tokenHash);
        for (const row of matching) row.expiresAt = data.expiresAt;
        return { count: matching.length };
      },
      deleteMany: async ({
        where,
      }: {
        where: { tokenHash: string } | { expiresAt: { lte: Date } };
      }) => {
        const matches = (row: SessionRow) =>
          "tokenHash" in where
            ? row.tokenHash === where.tokenHash
            : row.expiresAt.getTime() <= where.expiresAt.lte.getTime();
        const remaining = sessions.filter((row) => !matches(row));
        const count = sessions.length - remaining.length;
        sessions.length = 0;
        sessions.push(...remaining);
        return { count };
      },
    },
    team: {
      create: async ({ data }: { data: TeamRow }) => {
        if (teams.some((row) => row.id === data.id || row.ownerId === data.ownerId)) {
          throw uniqueViolation();
        }
        teams.push({ ...data });
        return { ...data };
      },
      findUnique: async ({ where }: { where: { id?: string; ownerId?: string } }) => {
        const row = teams.find((candidate) =>
          where.id !== undefined ? candidate.id === where.id : candidate.ownerId === where.ownerId,
        );
        return row ? { ...row } : null;
      },
    },
    subscription: {
      findUnique: async ({ where }: { where: { teamId: string } }) => {
        const row = subscriptions.find((candidate) => candidate.teamId === where.teamId);
        return row ? { ...row } : null;
      },
      upsert: async ({
        where,
        create,
        update,
      }: {
        where: { teamId: string };
        create: SubscriptionRow;
        update: Omit<SubscriptionRow, "teamId">;
      }) => {
        const row = subscriptions.find((candidate) => candidate.teamId === where.teamId);
        if (row) {
          Object.assign(row, update);
          return { ...row };
        }
        subscriptions.push({ ...create });
        return { ...create };
      },
    },
    bot: {
      create: async ({
        data,
      }: {
        data: Omit<BotRow, "nextMessageSeq" | "nextEventSeq" | "parentBotId" | "task"> &
          Partial<Pick<BotRow, "parentBotId" | "task">>;
      }) => {
        const row: BotRow = {
          parentBotId: null,
          task: null,
          ...data,
          nextMessageSeq: 0,
          nextEventSeq: 0,
        };
        bots.push(row);
        return { ...row };
      },
      upsert: async ({
        where,
        create,
        update,
      }: {
        where: { id: string };
        create: Omit<BotRow, "nextMessageSeq" | "nextEventSeq" | "parentBotId" | "task"> &
          Partial<Pick<BotRow, "parentBotId" | "task">>;
        update: Partial<BotRow>;
      }) => {
        const existing = bots.find((row) => row.id === where.id);
        if (existing) {
          Object.assign(existing, update);
          return { ...existing };
        }
        const row: BotRow = {
          parentBotId: null,
          task: null,
          ...create,
          nextMessageSeq: 0,
          nextEventSeq: 0,
        };
        bots.push(row);
        return { ...row };
      },
      updateMany: async ({
        where,
        data,
      }: {
        where: {
          id: string;
          name?: string;
          userId?: string;
          templateSetup?: string;
          parentBotId?: { not: null };
          OR?: { task: string | null }[];
        };
        data: Partial<BotRow>;
      }) => {
        const matching = bots.filter(
          (row) =>
            row.id === where.id &&
            (where.name === undefined || row.name === where.name) &&
            (where.userId === undefined || row.userId === where.userId) &&
            (where.templateSetup === undefined || row.templateSetup === where.templateSetup) &&
            (where.parentBotId === undefined || row.parentBotId !== where.parentBotId.not) &&
            (where.OR === undefined || where.OR.some((condition) => condition.task === row.task)),
        );
        for (const row of matching) Object.assign(row, data);
        return { count: matching.length };
      },
      findUnique: async ({ where }: { where: { id: string } }) =>
        bots.find((row) => row.id === where.id) ?? null,
      findMany: async ({ where }: { where?: { userId: string } }) =>
        bots.filter((row) => !where || row.userId === where.userId).map((row) => ({ ...row })),
      update: async ({ where, data }: { where: { id: string }; data: CounterUpdate }) => {
        const row = bots.find((candidate) => candidate.id === where.id);
        if (!row) throw new Error(`no bot ${where.id}`);
        if (data.nextMessageSeq) row.nextMessageSeq += data.nextMessageSeq.increment;
        if (data.nextEventSeq) row.nextEventSeq += data.nextEventSeq.increment;
        return { ...row };
      },
    },
    message: {
      create: async ({ data }: { data: MessageRow }) => {
        messages.push({ ...data });
        return { ...data };
      },
      findUnique: async ({
        where,
      }: {
        where: { botId_clientNonce: { botId: string; clientNonce: string } };
      }) =>
        messages.find(
          (row) =>
            row.botId === where.botId_clientNonce.botId &&
            row.clientNonce === where.botId_clientNonce.clientNonce,
        ) ?? null,
      findFirst: async (args: { where: { botId: string }; orderBy: { seq: "asc" | "desc" } }) => {
        messageFindFirstCalls.push(args);
        const matching = messages
          .filter((row) => row.botId === args.where.botId)
          .sort((a, b) => (args.orderBy.seq === "desc" ? b.seq - a.seq : a.seq - b.seq));
        return matching[0] ? structuredClone(matching[0]) : null;
      },
      findMany: async ({ where }: { where: { botId: string } }) =>
        messages
          .filter((row) => row.botId === where.botId)
          .sort((a, b) => a.seq - b.seq)
          .map((row) => ({ ...row })),
      updateMany: async ({
        where,
        data,
      }: {
        where: { id: string; botId: string };
        data: Pick<MessageRow, "blocks" | "inference" | "contextTokens">;
      }) => {
        const matching = messages.filter((row) => row.id === where.id && row.botId === where.botId);
        for (const row of matching) Object.assign(row, structuredClone(data));
        return { count: matching.length };
      },
    },
    run: {
      create: async ({ data }: { data: RunRow & { options?: unknown } }) => {
        // Prisma writes DbNull as SQL NULL and reads it back as null.
        const row = { ...data, options: isDbNull(data.options) ? null : data.options };
        runs.push(row);
        return { ...row };
      },
      findUnique: async ({ where }: { where: { id: string } }) =>
        runs.find((row) => row.id === where.id) ?? null,
      findFirst: async (args: RunQuery) => {
        runFindFirstCalls.push(args);
        return queryRuns(runs, args)[0] ?? null;
      },
      findMany: async (args: RunQuery) => queryRuns(runs, args),
      update: async ({ where, data }: { where: { id: string }; data: Partial<RunRow> }) => {
        const row = runs.find((candidate) => candidate.id === where.id);
        if (!row) throw new Error(`no run ${where.id}`);
        Object.assign(row, data);
        return { ...row };
      },
      count: async (args: { where: { botId: string; createdAt: { gte: Date } } }) => {
        expect(Object.keys(args)).toEqual(["where"]);
        return runs.filter(
          (row) =>
            row.botId === args.where.botId &&
            row.createdAt.getTime() >= args.where.createdAt.gte.getTime(),
        ).length;
      },
    },
    event: {
      create: async ({ data }: { data: EventRow }) => {
        events.push({ ...data });
        return { ...data };
      },
      findMany: async ({ where }: { where: { botId: string; seq: { gt: number } } }) =>
        events
          .filter((row) => row.botId === where.botId && row.seq > where.seq.gt)
          .sort((a, b) => a.seq - b.seq)
          .map((row) => ({ ...row })),
      deleteMany: async ({
        where,
      }: {
        where: { botId: string; runId: string; type: { in: string[] } };
      }) => {
        eventDeleteManyCalls.push({ where });
        const remaining = events.filter(
          (row) =>
            !(
              row.botId === where.botId &&
              row.runId === where.runId &&
              where.type.in.includes(row.type)
            ),
        );
        const count = events.length - remaining.length;
        events.length = 0;
        events.push(...remaining);
        return { count };
      },
    },
    schedule: {
      create: async ({ data }: { data: ScheduleRow }) => {
        if (schedules.some((row) => row.id === data.id)) throw uniqueViolation();
        schedules.push({ ...data });
        return { ...data };
      },
      findFirst: async (args: { where: ScheduleWhere }) => {
        scheduleCalls.push({ findFirst: args });
        const row = schedules.find((candidate) => scheduleMatches(candidate, args.where));
        return row ? { ...row } : null;
      },
      findMany: async (args: {
        where: ScheduleWhere;
        orderBy: [{ createdAt: "asc" } | { nextRunAt: "asc" }, { id: "asc" }];
        take?: number;
      }) => {
        scheduleCalls.push({ findMany: args });
        const key = "nextRunAt" in args.orderBy[0] ? "nextRunAt" : "createdAt";
        return schedules
          .filter((row) => scheduleMatches(row, args.where))
          .sort(
            (a, b) =>
              (a[key]?.getTime() ?? 0) - (b[key]?.getTime() ?? 0) || a.id.localeCompare(b.id),
          )
          .slice(0, args.take)
          .map((row) => ({ ...row }));
      },
      updateMany: async (args: { where: ScheduleWhere; data: Partial<ScheduleRow> }) => {
        scheduleCalls.push({ updateMany: args });
        const matching = schedules.filter((row) => scheduleMatches(row, args.where));
        for (const row of matching) Object.assign(row, args.data);
        return { count: matching.length };
      },
      deleteMany: async (args: { where: ScheduleWhere }) => {
        scheduleCalls.push({ deleteMany: args });
        const remaining = schedules.filter((row) => !scheduleMatches(row, args.where));
        const count = schedules.length - remaining.length;
        schedules.splice(0, schedules.length, ...remaining);
        return { count };
      },
    },
    space: {
      create: async ({ data }: { data: SpaceRow }) => {
        if (spaces.some((row) => row.id === data.id)) throw uniqueViolation();
        spaces.push({ ...data });
        return { ...data };
      },
      findFirst: async (args: { where: SpaceWhere }) => {
        spaceCalls.push({ findFirst: args });
        const row = spaces.find((candidate) => spaceMatches(candidate, args.where));
        return row ? { ...row } : null;
      },
      findMany: async (args: { where: SpaceWhere; orderBy: unknown }) => {
        spaceCalls.push({ findMany: args });
        return spaces
          .filter((row) => spaceMatches(row, args.where))
          .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id))
          .map((row) => ({ ...row }));
      },
      updateMany: async (args: { where: SpaceWhere; data: Partial<SpaceRow> }) => {
        spaceCalls.push({ updateMany: args });
        const matching = spaces.filter((row) => spaceMatches(row, args.where));
        for (const row of matching) Object.assign(row, args.data);
        return { count: matching.length };
      },
      deleteMany: async (args: { where: SpaceWhere }) => {
        spaceCalls.push({ deleteMany: args });
        const remaining = spaces.filter((row) => !spaceMatches(row, args.where));
        const count = spaces.length - remaining.length;
        spaces.splice(0, spaces.length, ...remaining);
        return { count };
      },
    },
    page: {
      create: async ({ data }: { data: PageRow }) => {
        if (pages.some((row) => row.id === data.id)) throw uniqueViolation();
        pages.push({ ...data });
        return { ...data };
      },
      findFirst: async (args: { where: PageWhere }) => {
        pageCalls.push({ findFirst: args });
        const row = pages.find((candidate) => pageMatches(candidate, args.where));
        return row ? { ...row } : null;
      },
      findMany: async (args: { where: PageWhere; orderBy: PageOrder; take?: number }) => {
        pageCalls.push({ findMany: args });
        const order =
          "parentId" in args.orderBy[0]
            ? (a: PageRow, b: PageRow) =>
                Number(a.parentId !== null) - Number(b.parentId !== null) ||
                (a.parentId ?? "").localeCompare(b.parentId ?? "") ||
                a.position - b.position ||
                a.id.localeCompare(b.id)
            : (a: PageRow, b: PageRow) =>
                b.updatedAt.getTime() - a.updatedAt.getTime() || a.id.localeCompare(b.id);
        return pages
          .filter((row) => pageMatches(row, args.where))
          .sort(order)
          .slice(0, args.take)
          .map((row) => ({ ...row }));
      },
      count: async (args: { where: PageWhere }) => {
        pageCalls.push({ count: args });
        return pages.filter((row) => pageMatches(row, args.where)).length;
      },
      updateMany: async (args: { where: PageWhere; data: Partial<PageRow> }) => {
        pageCalls.push({ updateMany: args });
        const matching = pages.filter((row) => pageMatches(row, args.where));
        for (const row of matching) Object.assign(row, args.data);
        return { count: matching.length };
      },
      deleteMany: async (args: { where: PageWhere }) => {
        pageCalls.push({ deleteMany: args });
        const remaining = pages.filter((row) => !pageMatches(row, args.where));
        const count = pages.length - remaining.length;
        pages.splice(0, pages.length, ...remaining);
        return { count };
      },
    },
    botSkill: {
      findMany: async (args: { where: BotSkillWhere; orderBy: unknown }) => {
        skillCalls.push({ findMany: args });
        return botSkills
          .filter((row) => botSkillMatches(row, args.where))
          .sort(
            (a, b) =>
              a.createdAt.getTime() - b.createdAt.getTime() || a.skillId.localeCompare(b.skillId),
          )
          .map((row) => ({ ...row }));
      },
      findUnique: async (args: { where: BotSkillKey }) => {
        skillCalls.push({ findUnique: args });
        const row = botSkills.find((candidate) =>
          botSkillMatches(candidate, args.where.botId_skillId),
        );
        return row ? { ...row } : null;
      },
      upsert: async (args: {
        where: BotSkillKey;
        create: BotSkillRow;
        update: Partial<BotSkillRow>;
      }) => {
        skillCalls.push({ upsert: args });
        const row = botSkills.find((candidate) =>
          botSkillMatches(candidate, args.where.botId_skillId),
        );
        if (row) Object.assign(row, args.update);
        else botSkills.push({ ...args.create });
        return { ...(row ?? args.create) };
      },
      updateMany: async (args: { where: BotSkillWhere; data: Partial<BotSkillRow> }) => {
        skillCalls.push({ updateMany: args });
        const matching = botSkills.filter((row) => botSkillMatches(row, args.where));
        for (const row of matching) Object.assign(row, args.data);
        return { count: matching.length };
      },
      deleteMany: async (args: { where: BotSkillWhere }) => {
        skillCalls.push({ deleteMany: args });
        const remaining = botSkills.filter((row) => !botSkillMatches(row, args.where));
        const count = botSkills.length - remaining.length;
        botSkills.splice(0, botSkills.length, ...remaining);
        return { count };
      },
    },
  };
  return {
    prisma: stub as unknown as PrismaClient,
    users,
    sessions,
    teams,
    subscriptions,
    bots,
    messages,
    runs,
    events,
    schedules,
    spaces,
    pages,
    botSkills,
    messageFindFirstCalls,
    runFindFirstCalls,
    eventDeleteManyCalls,
    scheduleCalls,
    spaceCalls,
    pageCalls,
    skillCalls,
  };
}

const CREATED_AT = new Date("2026-01-02T03:04:05.000Z");

function createUser(overrides: Partial<User> = {}): User {
  return {
    id: "user-1",
    accountHash: "fake-hash-1",
    createdAt: CREATED_AT,
    backupConfirmedAt: null,
    ...overrides,
  };
}

function createSession(overrides: Partial<Session> = {}): Session {
  return {
    tokenHash: "fake-token-hash",
    userId: "user-1",
    createdAt: CREATED_AT,
    expiresAt: new Date(CREATED_AT.getTime() + 1_000),
    ...overrides,
  };
}

function createBot(overrides: Partial<Bot> = {}): Bot {
  return {
    id: "bot-1",
    userId: "user-1",
    name: "Scout",
    description: "",
    character: "scout",
    createdAt: CREATED_AT,
    ...overrides,
  };
}

function createSchedule(overrides: Partial<Schedule> = {}): Schedule {
  return {
    id: "schedule-1",
    botId: "bot-1",
    instruction: "Fake instruction",
    days: ["mon", "wed", "sun"],
    time: "07:30",
    timeZone: "Europe/London",
    enabled: true,
    nextRunAt: new Date(CREATED_AT.getTime() + 60_000),
    lastRunAt: null,
    lastOutcome: null,
    useComputer: true,
    freshStart: false,
    effort: "medium",
    createdAt: CREATED_AT,
    updatedAt: CREATED_AT,
    ...overrides,
  };
}

function createSpace(overrides: Partial<Space> = {}): Space {
  return {
    id: "space-1",
    teamId: "team-1",
    name: "Fake space",
    createdAt: CREATED_AT,
    updatedAt: CREATED_AT,
    ...overrides,
  };
}

function createPage(overrides: Partial<Page> = {}): Page {
  return {
    id: "page-1",
    teamId: "team-1",
    spaceId: "space-1",
    parentId: null,
    title: "Fake title",
    body: "Fake body",
    position: 0,
    revision: 1,
    updatedBy: "owner",
    createdAt: CREATED_AT,
    updatedAt: CREATED_AT,
    ...overrides,
  };
}

function createBotSkill(overrides: Partial<BotSkill> = {}): BotSkill {
  return {
    botId: "bot-1",
    skillId: "researcher",
    enabled: true,
    createdAt: CREATED_AT,
    updatedAt: CREATED_AT,
    ...overrides,
  };
}

describe("createPrismaRepos", () => {
  it("round-trips users by account hash and id", async () => {
    const { prisma } = createStubPrisma();
    const repos = createPrismaRepos(prisma);
    await repos.users.create(createUser());
    expect(await repos.users.findByAccountHash("fake-hash-1")).toMatchObject({ id: "user-1" });
    expect(await repos.users.findById("user-1")).toMatchObject({
      accountHash: "fake-hash-1",
      backupConfirmedAt: null,
    });
    expect(await repos.users.findByAccountHash("fake-hash-2")).toBeNull();
  });

  it("creates a user and its first session together", async () => {
    const { prisma, users, sessions } = createStubPrisma();
    const repos = createPrismaRepos(prisma);
    await repos.users.createWithSession(createUser(), createSession());
    expect(users.map((row) => row.id)).toEqual(["user-1"]);
    expect(await repos.sessions.findByTokenHash("fake-token-hash")).toMatchObject({
      userId: "user-1",
    });
    expect(sessions).toHaveLength(1);
  });

  it("writes neither the user nor the session when one write fails", async () => {
    const { prisma, users, sessions } = createStubPrisma();
    const repos = createPrismaRepos(prisma);
    await repos.sessions.create(createSession({ userId: "user-0" }));
    await expect(
      repos.users.createWithSession(createUser(), createSession()),
    ).rejects.toMatchObject({ code: "P2002" });
    expect(users).toHaveLength(0);
    expect(sessions.map((row) => row.userId)).toEqual(["user-0"]);
  });

  it("marks the backup confirmed once and keeps the first time", async () => {
    const { prisma } = createStubPrisma();
    const repos = createPrismaRepos(prisma);
    await repos.users.create(createUser());
    const first = new Date(CREATED_AT.getTime() + 1_000);
    await repos.users.markBackupConfirmed("user-1", first);
    await repos.users.markBackupConfirmed("user-1", new Date(CREATED_AT.getTime() + 2_000));
    await repos.users.markBackupConfirmed("user-missing", first);
    expect((await repos.users.findById("user-1"))?.backupConfirmedAt).toEqual(first);
  });

  it("stores sessions and deletes them idempotently", async () => {
    const { prisma, sessions } = createStubPrisma();
    const repos = createPrismaRepos(prisma);
    await repos.sessions.create({
      tokenHash: "fake-token-hash",
      userId: "user-1",
      createdAt: CREATED_AT,
      expiresAt: new Date(CREATED_AT.getTime() + 1_000),
    });
    expect(await repos.sessions.findByTokenHash("fake-token-hash")).toMatchObject({
      userId: "user-1",
    });
    await repos.sessions.delete("fake-token-hash");
    await repos.sessions.delete("fake-token-hash");
    expect(sessions).toHaveLength(0);
    expect(await repos.sessions.findByTokenHash("fake-token-hash")).toBeNull();
  });

  it("renews a session's expiry and ignores unknown sessions", async () => {
    const { prisma, sessions } = createStubPrisma();
    const repos = createPrismaRepos(prisma);
    await repos.sessions.create(createSession());
    const renewed = new Date(CREATED_AT.getTime() + 60_000);
    await repos.sessions.touch("fake-token-hash", renewed);
    await repos.sessions.touch("fake-token-hash-missing", renewed);
    expect((await repos.sessions.findByTokenHash("fake-token-hash"))?.expiresAt).toEqual(renewed);
    expect(sessions).toHaveLength(1);
  });

  it("deletes sessions expiring at or before now and counts them", async () => {
    const { prisma, sessions } = createStubPrisma();
    const repos = createPrismaRepos(prisma);
    const now = new Date(CREATED_AT.getTime() + 10_000);
    await repos.sessions.create(createSession({ tokenHash: "fake-past", expiresAt: CREATED_AT }));
    await repos.sessions.create(createSession({ tokenHash: "fake-now", expiresAt: now }));
    await repos.sessions.create(
      createSession({ tokenHash: "fake-future", expiresAt: new Date(now.getTime() + 1) }),
    );
    expect(await repos.sessions.deleteExpired(now)).toBe(2);
    expect(sessions.map((row) => row.tokenHash)).toEqual(["fake-future"]);
    expect(await repos.sessions.deleteExpired(now)).toBe(0);
  });

  it("round-trips teams by id and owner", async () => {
    const { prisma } = createStubPrisma();
    const repos = createPrismaRepos(prisma);
    const team: Team = {
      id: "team-1",
      ownerId: "user-1",
      name: "Fake Team",
      createdAt: CREATED_AT,
    };
    await repos.teams.create(team);
    expect(await repos.teams.findById("team-1")).toEqual(team);
    expect(await repos.teams.findByOwnerId("user-1")).toEqual(team);
    expect(await repos.teams.findById("team-2")).toBeNull();
    expect(await repos.teams.findByOwnerId("user-2")).toBeNull();
  });

  it("maps a second team for the same owner to TeamExistsError", async () => {
    const { prisma, teams } = createStubPrisma();
    const repos = createPrismaRepos(prisma);
    const team: Team = {
      id: "team-1",
      ownerId: "user-1",
      name: "Fake Team",
      createdAt: CREATED_AT,
    };
    await repos.teams.create(team);
    await expect(
      repos.teams.create({ ...team, id: "team-2", name: "Other Team" }),
    ).rejects.toBeInstanceOf(TeamExistsError);
    expect(teams.map((row) => row.id)).toEqual(["team-1"]);
  });

  it("rethrows team write failures that are not unique violations", async () => {
    const { prisma } = createStubPrisma();
    const failure = new Error("fake connection failure");
    (prisma as unknown as { team: { create: () => Promise<never> } }).team.create = async () => {
      throw failure;
    };
    const repos = createPrismaRepos(prisma);
    await expect(
      repos.teams.create({ id: "team-1", ownerId: "user-1", name: "Fake", createdAt: CREATED_AT }),
    ).rejects.toBe(failure);
  });

  it("upserts one subscription per team", async () => {
    const { prisma, subscriptions } = createStubPrisma();
    const repos = createPrismaRepos(prisma);
    const first: Subscription = {
      teamId: "team-1",
      planId: "classified",
      term: "month",
      provider: "local",
      currentPeriodEnd: new Date(CREATED_AT.getTime() + 30 * 86_400_000),
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
    };
    expect(await repos.subscriptions.findByTeamId("team-1")).toBeNull();
    await repos.subscriptions.save(first);
    expect(await repos.subscriptions.findByTeamId("team-1")).toEqual(first);
    const replaced: Subscription = {
      ...first,
      planId: "top_secret",
      term: "year",
      currentPeriodEnd: new Date(CREATED_AT.getTime() + 365 * 86_400_000),
      updatedAt: new Date(CREATED_AT.getTime() + 1_000),
    };
    await repos.subscriptions.save(replaced);
    expect(subscriptions).toHaveLength(1);
    expect(await repos.subscriptions.findByTeamId("team-1")).toEqual(replaced);
  });

  it("round-trips bot settings and scopes listings to the owner", async () => {
    const { prisma } = createStubPrisma();
    const repos = createPrismaRepos(prisma);
    const bot = createBot({ description: "Find useful references." });
    const other = createBot({
      id: "bot-2",
      userId: "user-2",
      name: "Other",
      character: "hush",
    });
    await repos.bots.create(bot);
    await repos.bots.create(other);
    expect(await repos.bots.listByUserId("user-1")).toEqual([bot]);
    expect(await repos.bots.listByUserId("user-2")).toEqual([other]);
    expect(await repos.bots.listAll()).toEqual([bot, other]);
    expect(await repos.bots.findById("bot-1")).toEqual(bot);
    expect(await repos.bots.findById("bot-3")).toBeNull();
  });

  it("persists template identity and creates once without resetting an existing bot", async () => {
    const { prisma, bots } = createStubPrisma();
    const repos = createPrismaRepos(prisma);
    const bot = createBot({
      templateId: "cmo",
      templateSpaceId: "space-1",
      templateSetup: "pending",
    });
    expect(await repos.bots.createOnce(bot)).toEqual(bot);
    await repos.bots.rename(bot.id, "Owner's chosen title");
    const restarted = createPrismaRepos(prisma);
    expect(await restarted.bots.createOnce(bot)).toEqual({ ...bot, name: "Owner's chosen title" });
    expect(await restarted.bots.findById(bot.id)).toEqual({ ...bot, name: "Owner's chosen title" });
    expect(bots).toHaveLength(1);
  });

  it("rolls back a partial template kit and retries without overwriting completed owner work", async () => {
    const { prisma, bots, spaces, pages, botSkills } = createStubPrisma();
    const repos = createPrismaRepos(prisma);
    const bot = createBot({
      templateId: "cmo",
      templateSpaceId: "space-1",
      templateSetup: "pending",
    });
    await repos.teams.create({
      id: "team-1",
      ownerId: bot.userId,
      name: "Fictional workspace",
      createdAt: CREATED_AT,
    });
    await repos.bots.create(bot);
    const kit = {
      botId: bot.id,
      userId: bot.userId,
      space: createSpace(),
      pages: ["Product brief", "Campaign", "Results"].map((title, index) =>
        createPage({ id: `page-${index}`, title, position: index }),
      ),
      skills: [
        createBotSkill({ skillId: "product_marketing" }),
        createBotSkill({ skillId: "seo" }),
      ],
    };
    // A conflicting second insert fails after the space and first page were written.
    const writePage = prisma.page.create.bind(prisma.page);
    const create = vi
      .spyOn(prisma.page, "create")
      .mockImplementationOnce(writePage)
      .mockRejectedValueOnce(new Error("simulated storage failure"));
    await expect(repos.bots.completeTemplateSetup(kit)).rejects.toThrow(
      "simulated storage failure",
    );
    expect(bots[0]?.templateSetup).toBe("pending");
    expect(spaces).toEqual([]);
    expect(pages).toEqual([]);
    expect(botSkills).toEqual([]);
    create.mockRestore();
    const restarted = createPrismaRepos(prisma);
    expect(await restarted.bots.completeTemplateSetup(kit)).toEqual({
      ...bot,
      templateSetup: "ready",
    });
    expect(spaces).toHaveLength(1);
    expect(pages).toHaveLength(3);
    expect(botSkills.map((row) => row.skillId)).toEqual(["product_marketing", "seo"]);
    const edited = { ...kit.pages[0]!, body: "Owner's revised fictional brief", revision: 2 };
    expect(await repos.pages.update(edited, 1)).toBe(true);
    await repos.skills.delete(bot.id, "product_marketing");
    await restarted.bots.completeTemplateSetup(kit);
    expect(await restarted.pages.findById("team-1", edited.id)).toEqual(edited);
    expect(botSkills.map((row) => row.skillId)).toEqual(["seo"]);
    await expect(
      restarted.bots.completeTemplateSetup({
        ...kit,
        skills: [createBotSkill({ botId: "bot-2", skillId: "seo" })],
      }),
    ).rejects.toThrow();
    await expect(
      restarted.bots.completeTemplateSetup({ ...kit, userId: "other-owner" }),
    ).rejects.toThrow();
    expect(spaces).toHaveLength(1);
  });

  it("round-trips task sessions without adding session fields to root bots", async () => {
    const { prisma, bots } = createStubPrisma();
    const repos = createPrismaRepos(prisma);
    const parent = createBot();
    const session = createBot({
      id: "task-session-1",
      parentBotId: parent.id,
      name: "Sample campaign",
      task: "Draft a fictional campaign outline without publishing it.",
    });
    await repos.bots.create(parent);
    await repos.bots.create(session);

    expect(bots[0]).toMatchObject({ parentBotId: null, task: null });
    expect(bots[1]).toMatchObject({ parentBotId: parent.id, task: session.task });
    expect(await repos.bots.findById(parent.id)).toEqual(parent);
    expect(await repos.bots.findById(session.id)).toEqual(session);
    expect(await repos.bots.listByUserId(parent.userId)).toEqual([parent, session]);
  });

  it("atomically initializes only untouched sub tasks and never resets them on open retries", async () => {
    const { prisma } = createStubPrisma();
    const repos = createPrismaRepos(prisma);
    const parent = createBot({ name: DEFAULT_TASK_SESSION_NAME });
    const blank = createBot({
      id: "blank",
      parentBotId: parent.id,
      name: DEFAULT_TASK_SESSION_NAME,
    });
    const custom = createBot({ id: "custom", parentBotId: parent.id, name: "Chosen title" });
    const assigned = createBot({
      id: "assigned",
      parentBotId: parent.id,
      name: DEFAULT_TASK_SESSION_NAME,
      task: "Existing assignment",
    });
    await repos.bots.create(parent);
    await repos.bots.createTaskSession(blank);
    await repos.bots.createTaskSession(custom);
    await repos.bots.createTaskSession(assigned);
    for (const bot of [parent, blank, custom, assigned])
      await repos.bots.initializeTaskSession(bot.id, "First message", "First message task");
    expect(await repos.bots.findById(parent.id)).toEqual(parent);
    expect(await repos.bots.findById(custom.id)).toEqual(custom);
    expect(await repos.bots.findById(assigned.id)).toEqual(assigned);
    expect(await repos.bots.findById(blank.id)).toEqual({
      ...blank,
      name: "First message",
      task: "First message task",
    });
    await repos.bots.initializeTaskSession(blank.id, "Later message", "Later task");
    expect(await repos.bots.createTaskSession(blank)).toEqual({
      ...blank,
      name: "First message",
      task: "First message task",
    });
    expect(await repos.bots.listAll()).toHaveLength(4);
  });

  it("allocates message seqs atomically and round-trips messages", async () => {
    const { prisma } = createStubPrisma();
    const repos = createPrismaRepos(prisma);
    await repos.bots.create(createBot());
    const build =
      (id: string, clientNonce?: string) =>
      (seq: number): Message => ({
        id,
        botId: "bot-1",
        seq,
        role: "user",
        blocks: [{ kind: "text", text: `message ${seq}` }],
        clientNonce,
        createdAt: CREATED_AT,
      });
    const first = await repos.messages.append("bot-1", build("msg-1", "nonce-1"));
    const second = await repos.messages.append("bot-1", build("msg-2"));
    expect(first.seq).toBe(1);
    expect(second.seq).toBe(2);
    expect(await repos.messages.listByBot("bot-1")).toEqual([first, second]);
    expect(await repos.messages.findByClientNonce("bot-1", "nonce-1")).toEqual(first);
    expect(await repos.messages.findByClientNonce("bot-1", "nonce-2")).toBeNull();
  });

  it("round-trips a bot message's recorded inference and leaves it absent when unset", async () => {
    const { prisma, messages } = createStubPrisma();
    const repos = createPrismaRepos(prisma);
    await repos.bots.create(createBot());
    const build =
      (id: string, role: Message["role"], inference?: Message["inference"]) =>
      (seq: number): Message => ({
        id,
        botId: "bot-1",
        seq,
        role,
        blocks: [{ kind: "text", text: `message ${seq}` }],
        runId: "run-1",
        ...(inference ? { inference } : {}),
        createdAt: CREATED_AT,
      });
    const prompt = await repos.messages.append("bot-1", build("msg-1", "user"));
    const confidential = await repos.messages.append(
      "bot-1",
      build("msg-2", "bot", "confidential"),
    );
    const standard = await repos.messages.append("bot-1", build("msg-3", "bot", "standard"));
    expect(messages.map((row) => row.inference)).toEqual([null, "confidential", "standard"]);

    const listed = await repos.messages.listByBot("bot-1");
    expect(listed).toEqual([prompt, confidential, standard]);
    expect(listed.map((message) => message.inference)).toEqual([
      undefined,
      "confidential",
      "standard",
    ]);
    expect(await repos.messages.findLatestByBot("bot-1")).toMatchObject({
      id: "msg-3",
      inference: "standard",
    });
  });

  it("rewrites a reply's blocks and inference in place, scoped to its bot", async () => {
    const { prisma, messages } = createStubPrisma();
    const repos = createPrismaRepos(prisma);
    await repos.bots.create(createBot());
    await repos.bots.create(createBot({ id: "bot-2" }));
    const reply = await repos.messages.append("bot-1", (seq) => ({
      id: "reply-1",
      botId: "bot-1",
      seq,
      role: "bot",
      blocks: [],
      runId: "run-1",
      createdAt: CREATED_AT,
    }));
    await repos.messages.update({
      ...reply,
      blocks: [
        { kind: "text", id: "t1", text: "On it.", status: "done" },
        { kind: "tool", id: "x1", name: "shell", callId: "c1", status: "running" },
      ],
      inference: "confidential",
    });
    expect(await repos.messages.listByBot("bot-1")).toEqual([
      {
        ...reply,
        blocks: [
          { kind: "text", id: "t1", text: "On it.", status: "done" },
          { kind: "tool", id: "x1", name: "shell", callId: "c1", status: "running" },
        ],
        inference: "confidential",
        clientNonce: undefined,
        scheduleId: undefined,
      },
    ]);
    // Another bot's id, or a message that is gone, changes nothing and throws nothing.
    await repos.messages.update({ ...reply, botId: "bot-2", blocks: [] });
    await repos.messages.update({ ...reply, id: "missing", blocks: [] });
    expect(messages).toHaveLength(1);
    expect(messages[0]?.blocks).toHaveLength(2);
  });

  it("stores a reply's context tokens, keeps them across writes without one, and reads none as absent", async () => {
    const { prisma, messages } = createStubPrisma();
    const repos = createPrismaRepos(prisma);
    await repos.bots.create(createBot());
    const prompt = await repos.messages.append("bot-1", (seq) => ({
      id: "prompt-1",
      botId: "bot-1",
      seq,
      role: "user",
      blocks: [{ kind: "text", text: "Plan the launch." }],
      runId: "run-1",
      clientNonce: "nonce-1",
      createdAt: CREATED_AT,
    }));
    const reply = await repos.messages.append("bot-1", (seq) => ({
      id: "reply-1",
      botId: "bot-1",
      seq,
      role: "bot",
      blocks: [],
      runId: "run-1",
      inference: "standard",
      createdAt: CREATED_AT,
    }));
    expect(messages.map((row) => row.contextTokens)).toEqual([null, null]);

    await repos.messages.update({ ...reply, contextTokens: 1200 });
    const blocks: Message["blocks"] = [{ kind: "text", id: "t1", text: "Done.", status: "done" }];
    await repos.messages.update({ ...reply, blocks });
    expect(messages[1]?.contextTokens).toBe(1200);
    await repos.messages.update({ ...reply, blocks, contextTokens: 0 });
    expect(messages[1]?.contextTokens).toBe(0);

    const listed = await repos.messages.listByBot("bot-1");
    expect(listed.map((message) => message.contextTokens)).toEqual([undefined, 0]);
    expect(listed[0]).toEqual(prompt);
    expect(await repos.messages.findLatestByBot("bot-1")).toMatchObject({
      id: "reply-1",
      blocks,
      contextTokens: 0,
    });
    // A message appended with a count keeps it from the start.
    await repos.messages.append("bot-1", (seq) => ({
      ...reply,
      id: "reply-2",
      seq,
      contextTokens: 5,
    }));
    expect(messages[2]?.contextTokens).toBe(5);
  });

  it("finds a bot's latest message by sequence even when the clock moves backwards", async () => {
    const { prisma, messages, messageFindFirstCalls } = createStubPrisma();
    const repos = createPrismaRepos(prisma);
    const latest: MessageRow = {
      id: "msg-2",
      botId: "bot-1",
      seq: 2,
      role: "assistant",
      blocks: [{ kind: "text", text: "Latest reply" }],
      runId: "run-1",
      clientNonce: null,
      scheduleId: null,
      inference: "confidential",
      createdAt: CREATED_AT,
    };
    messages.push(
      {
        ...latest,
        id: "msg-1",
        seq: 1,
        role: "user",
        runId: null,
        clientNonce: "nonce-1",
        inference: null,
        createdAt: new Date(CREATED_AT.getTime() + 1_000),
      },
      latest,
      { ...latest, id: "msg-other", botId: "bot-2", seq: 3 },
    );

    const message = await repos.messages.findLatestByBot("bot-1");
    expect(message).toEqual({ ...latest, clientNonce: undefined, scheduleId: undefined });
    expect(message).not.toBe(latest);
    expect(message?.blocks).not.toBe(latest.blocks);
    expect(message?.createdAt).not.toBe(latest.createdAt);
    expect(messageFindFirstCalls).toEqual([
      { where: { botId: "bot-1" }, orderBy: { seq: "desc" } },
    ]);
  });

  it("returns no latest message for a bot with an empty conversation", async () => {
    const { prisma } = createStubPrisma();
    const repos = createPrismaRepos(prisma);
    await repos.bots.create(createBot());
    expect(await repos.messages.findLatestByBot("bot-1")).toBeNull();
    expect(await repos.messages.findLatestByBot("bot-missing")).toBeNull();
  });

  it("round-trips events through payloads and lists since a seq", async () => {
    const { prisma, events } = createStubPrisma();
    const repos = createPrismaRepos(prisma);
    await repos.bots.create(createBot());
    const created = await repos.events.append("bot-1", (seq) => ({
      type: "message.created",
      seq,
      message: {
        id: "msg-1",
        seq: 1,
        role: "user",
        blocks: [{ kind: "text", text: "hello" }],
        createdAt: CREATED_AT.toISOString(),
      },
    }));
    const started = await repos.events.append("bot-1", (seq) => ({
      type: "run.started",
      seq,
      runId: "run-1",
    }));
    expect(created.seq).toBe(1);
    expect(started.seq).toBe(2);
    expect(events.map((row) => [row.seq, row.type, row.runId])).toEqual([
      [1, "message.created", null],
      [2, "run.started", "run-1"],
    ]);
    expect(await repos.events.listSince("bot-1", 0)).toEqual([created, started]);
    expect(await repos.events.listSince("bot-1", 1)).toEqual([started]);
    expect(await repos.events.latestSeq("bot-1")).toBe(2);
    expect(await repos.events.latestSeq("bot-2")).toBe(0);
  });

  it("prunes only a run's transient events", async () => {
    const { prisma, eventDeleteManyCalls } = createStubPrisma();
    const repos = createPrismaRepos(prisma);
    await repos.bots.create(createBot());
    const append = (event: Omit<BotEvent, "seq">) =>
      repos.events.append("bot-1", (seq) => ({ ...event, seq }) as BotEvent);
    await append({ type: "run.started", runId: "run-1" } as Omit<BotEvent, "seq">);
    await append({ type: "computer.action", runId: "run-1", kind: "move", x: 1, y: 2 } as Omit<
      BotEvent,
      "seq"
    >);
    await append({ type: "computer.action", runId: "run-2", kind: "key" } as Omit<BotEvent, "seq">);
    await repos.events.pruneTransient("bot-1", "run-1");
    expect(eventDeleteManyCalls).toEqual([
      { where: { botId: "bot-1", runId: "run-1", type: { in: ["computer.action"] } } },
    ]);
    const remaining = await repos.events.listSince("bot-1", 0);
    expect(remaining.map((event) => event.type)).toEqual(["run.started", "computer.action"]);
  });

  it("queries runs by active status and latest creation", async () => {
    const { prisma, runFindFirstCalls } = createStubPrisma();
    const repos = createPrismaRepos(prisma);
    const run = (overrides: Partial<Run>): Run => ({
      id: "run-1",
      botId: "bot-1",
      status: "queued",
      createdAt: CREATED_AT,
      ...overrides,
    });
    await repos.runs.create(run({ id: "run-1", status: "done", finishedAt: CREATED_AT }));
    await repos.runs.create(
      run({ id: "run-2", status: "running", createdAt: new Date(CREATED_AT.getTime() + 1_000) }),
    );
    expect(await repos.runs.findById("run-1")).toMatchObject({ status: "done" });
    expect(await repos.runs.findActiveByBot("bot-1")).toMatchObject({ id: "run-2" });
    expect(await repos.runs.findLatestByBot("bot-1")).toMatchObject({ id: "run-2" });
    expect(runFindFirstCalls).toEqual([
      {
        where: { botId: "bot-1", status: { in: ["queued", "running"] } },
        orderBy: [{ status: "desc" }, { createdAt: "asc" }, { id: "asc" }],
      },
      { where: { botId: "bot-1" }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] },
    ]);
    await repos.runs.update(
      run({ id: "run-2", status: "failed", error: "fake error", finishedAt: CREATED_AT }),
    );
    expect(await repos.runs.findById("run-2")).toMatchObject({
      status: "failed",
      error: "fake error",
    });
    expect(await repos.runs.findActiveByBot("bot-1")).toBeNull();
  });

  it("orders a bot's queue: the running run first, then the oldest queued, by creation then id", async () => {
    const { prisma } = createStubPrisma();
    const repos = createPrismaRepos(prisma);
    const at = (offset: number) => new Date(CREATED_AT.getTime() + offset);
    const run = (id: string, status: Run["status"], createdAt: Date, botId = "bot-1"): Run => ({
      id,
      botId,
      status,
      createdAt,
    });
    await repos.runs.create(run("run-c", "queued", at(2)));
    await repos.runs.create(run("run-b2", "queued", at(1)));
    await repos.runs.create(run("run-b1", "queued", at(1)));
    await repos.runs.create(run("run-a", "running", at(3)));
    await repos.runs.create(run("run-z", "done", at(0)));
    await repos.runs.create(run("run-other", "queued", at(0), "bot-2"));
    expect(await repos.runs.findRunningByBot("bot-1")).toMatchObject({ id: "run-a" });
    expect(await repos.runs.findActiveByBot("bot-1")).toMatchObject({ id: "run-a" });
    expect(await repos.runs.findNextQueuedByBot("bot-1")).toMatchObject({ id: "run-b1" });
    expect((await repos.runs.listQueuedByBot("bot-1")).map((item) => item.id)).toEqual([
      "run-b1",
      "run-b2",
      "run-c",
    ]);
    await repos.runs.update({ ...run("run-a", "done", at(3)), finishedAt: at(4) });
    expect(await repos.runs.findRunningByBot("bot-1")).toBeNull();
    expect(await repos.runs.findActiveByBot("bot-1")).toMatchObject({ id: "run-b1" });
    expect(await repos.runs.findRunningByBot("bot-2")).toBeNull();
    expect(await repos.runs.findNextQueuedByBot("bot-2")).toMatchObject({ id: "run-other" });
  });

  it("stores how a run's sender asked for the reply once, and keeps it through updates", async () => {
    const { prisma, runs } = createStubPrisma();
    const repos = createPrismaRepos(prisma);
    const asked: Run = {
      id: "run-1",
      botId: "bot-1",
      status: "queued",
      options: { questions: true, model: "test/model", effort: "low", autoApprove: false },
      createdAt: CREATED_AT,
    };
    await repos.runs.create(asked);
    expect(await repos.runs.findById("run-1")).toEqual(asked);
    await repos.runs.update({ ...asked, status: "running" });
    expect(runs[0]).toMatchObject({ status: "running", options: asked.options });
    expect(await repos.runs.findById("run-1")).toEqual({ ...asked, status: "running" });
    // A run from before the column, or sent with the defaults, reads without options.
    await repos.runs.create({
      id: "run-2",
      botId: "bot-1",
      status: "queued",
      createdAt: CREATED_AT,
    });
    expect(runs[1]).toMatchObject({ options: null });
    expect(await repos.runs.findById("run-2")).not.toHaveProperty("options");
  });

  it("counts a bot's runs created at or after a moment, any status", async () => {
    const { prisma } = createStubPrisma();
    const repos = createPrismaRepos(prisma);
    const at = (offset: number) => new Date(CREATED_AT.getTime() + offset);
    const run = (id: string, createdAt: Date, botId = "bot-1"): Run => ({
      id,
      botId,
      status: "done",
      createdAt,
    });
    await repos.runs.create(run("run-1", at(-1)));
    await repos.runs.create(run("run-2", at(0)));
    await repos.runs.create(run("run-3", at(1)));
    await repos.runs.create(run("run-4", at(1), "bot-2"));
    expect(await repos.runs.countByBotSince("bot-1", at(0))).toBe(2);
    expect(await repos.runs.countByBotSince("bot-1", at(2))).toBe(0);
    expect(await repos.runs.countByBotSince("bot-3", at(-10))).toBe(0);
  });

  it("stores a run's metering when it settles and reads none until then", async () => {
    const { prisma, runs } = createStubPrisma();
    const repos = createPrismaRepos(prisma);
    const run: Run = { id: "run-1", botId: "bot-1", status: "running", createdAt: CREATED_AT };
    await repos.runs.create(run);
    expect(runs[0]).toMatchObject({ steps: null, tokens: null });
    expect(await repos.runs.findById("run-1")).toEqual(run);
    const settled: Run = { ...run, status: "done", steps: 7, tokens: 0, finishedAt: CREATED_AT };
    await repos.runs.update(settled);
    expect(runs[0]).toMatchObject({ steps: 7, tokens: 0 });
    expect(await repos.runs.findById("run-1")).toEqual(settled);
    expect(await repos.runs.findLatestByBot("bot-1")).toEqual(settled);
  });

  it("round-trips the schedule that fired a message and leaves it absent on sends", async () => {
    const { prisma, messages } = createStubPrisma();
    const repos = createPrismaRepos(prisma);
    await repos.bots.create(createBot());
    const build =
      (id: string, scheduleId?: string) =>
      (seq: number): Message => ({
        id,
        botId: "bot-1",
        seq,
        role: "user",
        blocks: [{ kind: "text", text: "Fake instruction" }],
        runId: `run-${seq}`,
        clientNonce: `nonce-${seq}`,
        ...(scheduleId ? { scheduleId } : {}),
        createdAt: CREATED_AT,
      });
    const scheduled = await repos.messages.append("bot-1", build("msg-1", "schedule-1"));
    const sent = await repos.messages.append("bot-1", build("msg-2"));
    expect(messages.map((row) => row.scheduleId)).toEqual(["schedule-1", null]);
    expect(await repos.messages.listByBot("bot-1")).toEqual([scheduled, sent]);
    expect((await repos.messages.findByClientNonce("bot-1", "nonce-1"))?.scheduleId).toBe(
      "schedule-1",
    );
    expect((await repos.messages.findLatestByBot("bot-1"))?.scheduleId).toBeUndefined();
  });

  it("stores schedule days as a bitmask and the time as minutes after midnight", async () => {
    const { prisma, schedules } = createStubPrisma();
    const repos = createPrismaRepos(prisma);
    const schedule = createSchedule();
    const everyDay: Schedule["days"] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
    await repos.schedules.create(schedule);
    await repos.schedules.create(
      createSchedule({
        id: "schedule-2",
        days: ["mon", "tue", "wed", "thu", "fri"],
        time: "00:00",
      }),
    );
    await repos.schedules.create(
      createSchedule({ id: "schedule-3", days: everyDay, time: "23:59" }),
    );
    expect(schedules.map((row) => [row.days, row.minuteOfDay])).toEqual([
      [69, 450],
      [31, 0],
      [127, 1439],
    ]);
    expect(await repos.schedules.findById("bot-1", "schedule-1")).toEqual(schedule);
    expect(await repos.schedules.findById("bot-1", "schedule-2")).toMatchObject({
      days: ["mon", "tue", "wed", "thu", "fri"],
      time: "00:00",
    });
    expect(await repos.schedules.findById("bot-1", "schedule-3")).toMatchObject({
      days: everyDay,
      time: "23:59",
    });
    expect(await repos.schedules.findById("bot-2", "schedule-1")).toBeNull();
    expect(await repos.schedules.findById("bot-1", "schedule-missing")).toBeNull();
  });

  it("stores the run options and reads an unknown effort as the default", async () => {
    const { prisma, schedules } = createStubPrisma();
    const repos = createPrismaRepos(prisma);
    const schedule = createSchedule({ useComputer: false, freshStart: true, effort: "low" });
    await repos.schedules.create(schedule);
    expect(schedules[0]).toMatchObject({ useComputer: false, freshStart: true, effort: "low" });
    expect(await repos.schedules.findById("bot-1", "schedule-1")).toEqual(schedule);
    // A value from a newer build, or a hand edit, never reaches the executor.
    Object.assign(schedules[0] as ScheduleRow, { effort: "extreme" });
    expect((await repos.schedules.findById("bot-1", "schedule-1"))?.effort).toBe("medium");
  });

  it("round-trips a template's slot and the owner's model, absent on plain schedules", async () => {
    const { prisma, schedules } = createStubPrisma();
    const repos = createPrismaRepos(prisma);
    await repos.schedules.create(createSchedule());
    expect(schedules[0]).toMatchObject({ slot: null, model: null });
    expect(await repos.schedules.findById("bot-1", "schedule-1")).toEqual(createSchedule());
    const slotted = createSchedule({ id: "schedule-2", slot: "measure", model: "fake-model" });
    await repos.schedules.create(slotted);
    expect(schedules[1]).toMatchObject({ slot: "measure", model: "fake-model" });
    expect(await repos.schedules.findById("bot-1", "schedule-2")).toEqual(slotted);
    // The owner returns to the default model; the template's slot stays.
    await repos.schedules.update({ ...slotted, model: undefined });
    expect(schedules[1]).toMatchObject({ slot: "measure", model: null });
    expect(await repos.schedules.findById("bot-1", "schedule-2")).toEqual(
      createSchedule({ id: "schedule-2", slot: "measure" }),
    );
  });

  it("lists a bot's schedules by creation, then id", async () => {
    const { prisma, scheduleCalls } = createStubPrisma();
    const repos = createPrismaRepos(prisma);
    const later = new Date(CREATED_AT.getTime() + 1_000);
    await repos.schedules.create(createSchedule({ id: "schedule-c", createdAt: later }));
    await repos.schedules.create(createSchedule({ id: "schedule-b" }));
    await repos.schedules.create(createSchedule({ id: "schedule-a" }));
    await repos.schedules.create(createSchedule({ id: "schedule-other", botId: "bot-2" }));
    const listed = await repos.schedules.listByBot("bot-1");
    expect(listed.map((schedule) => schedule.id)).toEqual([
      "schedule-a",
      "schedule-b",
      "schedule-c",
    ]);
    expect(await repos.schedules.listByBot("bot-3")).toEqual([]);
    expect(scheduleCalls[0]).toEqual({
      findMany: { where: { botId: "bot-1" }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] },
    });
  });

  it("updates and deletes a schedule only through its own bot", async () => {
    const { prisma, schedules, scheduleCalls } = createStubPrisma();
    const repos = createPrismaRepos(prisma);
    const schedule = createSchedule();
    await repos.schedules.create(schedule);
    const later = new Date(CREATED_AT.getTime() + 1_000);
    const edited: Schedule = {
      ...schedule,
      instruction: "Fake edit",
      days: ["sat"],
      time: "18:05",
      enabled: false,
      nextRunAt: null,
      useComputer: false,
      freshStart: true,
      effort: "high",
      updatedAt: later,
    };
    await repos.schedules.update({ ...edited, botId: "bot-2" });
    expect(await repos.schedules.findById("bot-1", "schedule-1")).toEqual(schedule);

    scheduleCalls.splice(0);
    await repos.schedules.update(edited);
    expect(scheduleCalls).toEqual([
      {
        updateMany: {
          where: { id: "schedule-1", botId: "bot-1" },
          data: {
            instruction: "Fake edit",
            days: 32,
            minuteOfDay: 1085,
            timeZone: "Europe/London",
            enabled: false,
            nextRunAt: null,
            lastRunAt: null,
            lastOutcome: null,
            useComputer: false,
            freshStart: true,
            effort: "high",
            slot: null,
            model: null,
            updatedAt: later,
          },
        },
      },
    ]);
    expect(await repos.schedules.findById("bot-1", "schedule-1")).toEqual(edited);

    await repos.schedules.delete("bot-2", "schedule-1");
    expect(schedules).toHaveLength(1);
    await repos.schedules.delete("bot-1", "schedule-1");
    await repos.schedules.delete("bot-1", "schedule-1");
    expect(schedules).toHaveLength(0);
    // Updating a deleted schedule never brings it back.
    await repos.schedules.update(edited);
    expect(schedules).toHaveLength(0);
  });

  it("lists due enabled schedules by next run, then id, up to the limit", async () => {
    const { prisma, scheduleCalls } = createStubPrisma();
    const repos = createPrismaRepos(prisma);
    const now = new Date(CREATED_AT.getTime() + 60_000);
    const at = (ms: number) => new Date(now.getTime() + ms);
    await repos.schedules.create(createSchedule({ id: "schedule-c", nextRunAt: now }));
    await repos.schedules.create(createSchedule({ id: "schedule-a", nextRunAt: now }));
    await repos.schedules.create(createSchedule({ id: "schedule-b", nextRunAt: at(-1_000) }));
    await repos.schedules.create(createSchedule({ id: "schedule-future", nextRunAt: at(1) }));
    await repos.schedules.create(
      createSchedule({ id: "schedule-off", enabled: false, nextRunAt: at(-5_000) }),
    );
    await repos.schedules.create(createSchedule({ id: "schedule-unset", nextRunAt: null }));
    const ids = (list: Schedule[]) => list.map((schedule) => schedule.id);
    expect(ids(await repos.schedules.listDue(now, 10))).toEqual([
      "schedule-b",
      "schedule-a",
      "schedule-c",
    ]);
    scheduleCalls.splice(0);
    expect(ids(await repos.schedules.listDue(now, 2))).toEqual(["schedule-b", "schedule-a"]);
    expect(scheduleCalls).toEqual([
      {
        findMany: {
          where: { enabled: true, nextRunAt: { lte: now } },
          orderBy: [{ nextRunAt: "asc" }, { id: "asc" }],
          take: 2,
        },
      },
    ]);
  });

  it("claims an occurrence once, only while enabled and still due then", async () => {
    const { prisma, scheduleCalls } = createStubPrisma();
    const repos = createPrismaRepos(prisma);
    const dueAt = new Date(CREATED_AT.getTime() + 60_000);
    await repos.schedules.create(createSchedule({ nextRunAt: dueAt }));
    await repos.schedules.create(
      createSchedule({ id: "schedule-off", enabled: false, nextRunAt: dueAt }),
    );
    const patch = {
      nextRunAt: new Date(dueAt.getTime() + 86_400_000),
      lastRunAt: dueAt,
      lastOutcome: null,
      updatedAt: dueAt,
    };
    scheduleCalls.splice(0);
    expect(await repos.schedules.claim("schedule-1", dueAt, patch)).toBe(true);
    expect(scheduleCalls).toEqual([
      { updateMany: { where: { id: "schedule-1", enabled: true, nextRunAt: dueAt }, data: patch } },
    ]);
    expect(await repos.schedules.claim("schedule-1", dueAt, patch)).toBe(false);
    expect(await repos.schedules.claim("schedule-off", dueAt, patch)).toBe(false);
    expect(await repos.schedules.claim("schedule-missing", dueAt, patch)).toBe(false);
    expect(await repos.schedules.findById("bot-1", "schedule-1")).toMatchObject(patch);

    const recordedAt = new Date(dueAt.getTime() + 1_000);
    await repos.schedules.setOutcome("schedule-1", "ran", recordedAt);
    await repos.schedules.setOutcome("schedule-missing", "busy", recordedAt);
    expect(await repos.schedules.findById("bot-1", "schedule-1")).toMatchObject({
      nextRunAt: patch.nextRunAt,
      lastOutcome: "ran",
      updatedAt: recordedAt,
    });
  });
  it("round-trips spaces within their workspace, listed by creation, then id", async () => {
    const { prisma, spaceCalls } = createStubPrisma();
    const repos = createPrismaRepos(prisma);
    const later = new Date(CREATED_AT.getTime() + 1_000);
    const space = createSpace({ id: "space-b" });
    await repos.spaces.create(createSpace({ id: "space-c", createdAt: later }));
    await repos.spaces.create(space);
    await repos.spaces.create(createSpace({ id: "space-a" }));
    await repos.spaces.create(createSpace({ id: "space-other", teamId: "team-2" }));
    expect(await repos.spaces.findById("team-1", "space-b")).toEqual(space);
    expect(await repos.spaces.findById("team-2", "space-b")).toBeNull();
    expect(await repos.spaces.findById("team-1", "space-missing")).toBeNull();
    spaceCalls.splice(0);
    const listed = await repos.spaces.listByTeamId("team-1");
    expect(listed.map((entry) => entry.id)).toEqual(["space-a", "space-b", "space-c"]);
    expect(spaceCalls).toEqual([
      { findMany: { where: { teamId: "team-1" }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] } },
    ]);
  });

  it("renames a space only through its own workspace", async () => {
    const { prisma, spaceCalls } = createStubPrisma();
    const repos = createPrismaRepos(prisma);
    const space = createSpace();
    await repos.spaces.create(space);
    const renamed = {
      ...space,
      name: "Fake rename",
      updatedAt: new Date(CREATED_AT.getTime() + 1),
    };
    await repos.spaces.update({ ...renamed, teamId: "team-2" });
    expect(await repos.spaces.findById("team-1", "space-1")).toEqual(space);
    spaceCalls.splice(0);
    await repos.spaces.update(renamed);
    expect(spaceCalls).toEqual([
      {
        updateMany: {
          where: { id: "space-1", teamId: "team-1" },
          data: { name: "Fake rename", updatedAt: renamed.updatedAt },
        },
      },
    ]);
    expect(await repos.spaces.findById("team-1", "space-1")).toEqual(renamed);
  });

  it("deletes a space with its pages in one transaction, only through its own workspace", async () => {
    const { prisma, spaces, pages } = createStubPrisma();
    const repos = createPrismaRepos(prisma);
    await repos.spaces.create(createSpace());
    await repos.spaces.create(createSpace({ id: "space-2" }));
    await repos.pages.create(createPage());
    await repos.pages.create(createPage({ id: "page-2", parentId: "page-1" }));
    await repos.pages.create(createPage({ id: "page-3", spaceId: "space-2" }));
    await repos.spaces.delete("team-2", "space-1");
    expect(pages).toHaveLength(3);

    // A failure part-way writes nothing.
    const stub = prisma as unknown as {
      space: { deleteMany: (args: unknown) => Promise<unknown> };
    };
    const deleteMany = stub.space.deleteMany;
    stub.space.deleteMany = async () => {
      throw new Error("fake failure");
    };
    await expect(repos.spaces.delete("team-1", "space-1")).rejects.toThrow("fake failure");
    expect(spaces).toHaveLength(2);
    expect(pages).toHaveLength(3);

    stub.space.deleteMany = deleteMany;
    await repos.spaces.delete("team-1", "space-1");
    await repos.spaces.delete("team-1", "space-1");
    expect(spaces.map((row) => row.id)).toEqual(["space-2"]);
    expect(pages.map((row) => row.id)).toEqual(["page-3"]);
  });

  it("round-trips pages within their workspace and lists a space root first, then by position", async () => {
    const { prisma, pageCalls } = createStubPrisma();
    const repos = createPrismaRepos(prisma);
    const page = createPage({ id: "page-root-a", updatedBy: "bot", revision: 3 });
    await repos.pages.create(createPage({ id: "page-child", parentId: "page-root-a" }));
    await repos.pages.create(createPage({ id: "page-root-b", position: 1 }));
    await repos.pages.create(page);
    await repos.pages.create(createPage({ id: "page-other-space", spaceId: "space-2" }));
    await repos.pages.create(createPage({ id: "page-other-workspace", teamId: "team-2" }));
    expect(await repos.pages.findById("team-1", "page-root-a")).toEqual(page);
    expect(await repos.pages.findById("team-2", "page-root-a")).toBeNull();
    pageCalls.splice(0);
    const listed = await repos.pages.listBySpace("team-1", "space-1");
    expect(listed.map((entry) => entry.id)).toEqual(["page-root-a", "page-root-b", "page-child"]);
    expect(await repos.pages.countBySpace("team-1", "space-1")).toBe(3);
    expect(pageCalls).toEqual([
      {
        findMany: {
          where: { teamId: "team-1", spaceId: "space-1" },
          orderBy: [
            { parentId: { sort: "asc", nulls: "first" } },
            { position: "asc" },
            { id: "asc" },
          ],
        },
      },
      { count: { where: { teamId: "team-1", spaceId: "space-1" } } },
    ]);
  });

  it("searches a workspace's titles and bodies ignoring case, newest first, up to the limit", async () => {
    const { prisma, pageCalls } = createStubPrisma();
    const repos = createPrismaRepos(prisma);
    const at = (ms: number) => new Date(CREATED_AT.getTime() + ms);
    await repos.pages.create(
      createPage({ id: "page-title", title: "FAKE match", updatedAt: at(1) }),
    );
    await repos.pages.create(
      createPage({ id: "page-body", body: "a Fake Match", updatedAt: at(2) }),
    );
    await repos.pages.create(createPage({ id: "page-miss", body: "nothing", title: "other" }));
    await repos.pages.create(
      createPage({
        id: "page-other-workspace",
        teamId: "team-2",
        title: "fake match",
        updatedAt: at(9),
      }),
    );
    pageCalls.splice(0);
    const found = await repos.pages.searchByTeamId("team-1", "fake match", 2);
    expect(found.map((entry) => entry.id)).toEqual(["page-body", "page-title"]);
    expect(pageCalls).toEqual([
      {
        findMany: {
          where: {
            teamId: "team-1",
            OR: [
              { title: { contains: "fake match", mode: "insensitive" } },
              { body: { contains: "fake match", mode: "insensitive" } },
            ],
          },
          orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
          take: 2,
        },
      },
    ]);
  });

  it("updates a page only at the expected revision and through its own workspace", async () => {
    const { prisma, pageCalls } = createStubPrisma();
    const repos = createPrismaRepos(prisma);
    const page = createPage();
    await repos.pages.create(page);
    const edited: Page = {
      ...page,
      parentId: "page-0",
      title: "Fake edit",
      body: "Fake edited body",
      position: 2,
      revision: 2,
      updatedBy: "bot",
      updatedAt: new Date(CREATED_AT.getTime() + 1_000),
    };
    expect(await repos.pages.update(edited, 2)).toBe(false);
    expect(await repos.pages.update({ ...edited, teamId: "team-2" }, 1)).toBe(false);
    expect(await repos.pages.findById("team-1", "page-1")).toEqual(page);
    pageCalls.splice(0);
    expect(await repos.pages.update(edited, 1)).toBe(true);
    expect(pageCalls).toEqual([
      {
        updateMany: {
          where: { id: "page-1", teamId: "team-1", revision: 1 },
          data: {
            parentId: "page-0",
            title: "Fake edit",
            body: "Fake edited body",
            position: 2,
            revision: 2,
            updatedBy: "bot",
            updatedAt: edited.updatedAt,
          },
        },
      },
    ]);
    expect(await repos.pages.update(edited, 1)).toBe(false);
    expect(await repos.pages.findById("team-1", "page-1")).toEqual(edited);
  });

  it("deletes only the workspace's pages among the given ids", async () => {
    const { prisma, pages, pageCalls } = createStubPrisma();
    const repos = createPrismaRepos(prisma);
    await repos.pages.create(createPage());
    await repos.pages.create(createPage({ id: "page-2" }));
    await repos.pages.create(createPage({ id: "page-other", teamId: "team-2" }));
    pageCalls.splice(0);
    await repos.pages.deleteMany("team-1", []);
    expect(pageCalls).toEqual([]);
    await repos.pages.deleteMany("team-1", ["page-1", "page-other", "page-missing"]);
    expect(pageCalls).toEqual([
      {
        deleteMany: {
          where: { teamId: "team-1", id: { in: ["page-1", "page-other", "page-missing"] } },
        },
      },
    ]);
    expect(pages.map((row) => row.id)).toEqual(["page-2", "page-other"]);
  });

  it("round-trips a bot's skills, listed by when they were added, then id", async () => {
    const { prisma, skillCalls } = createStubPrisma();
    const repos = createPrismaRepos(prisma);
    const later = new Date(CREATED_AT.getTime() + 1_000);
    const skill = createBotSkill({ skillId: "note_keeper" });
    await repos.skills.upsert(createBotSkill({ skillId: "bug_triage", createdAt: later }));
    await repos.skills.upsert(createBotSkill());
    await repos.skills.upsert(skill);
    await repos.skills.upsert(createBotSkill({ botId: "bot-2", skillId: "paid_media" }));
    skillCalls.splice(0);
    expect(await repos.skills.find("bot-1", "note_keeper")).toEqual(skill);
    expect(await repos.skills.find("bot-2", "note_keeper")).toBeNull();
    const listed = await repos.skills.listByBot("bot-1");
    expect(listed.map((entry) => entry.skillId)).toEqual([
      "note_keeper",
      "researcher",
      "bug_triage",
    ]);
    expect(skillCalls).toEqual([
      { findUnique: { where: { botId_skillId: { botId: "bot-1", skillId: "note_keeper" } } } },
      { findUnique: { where: { botId_skillId: { botId: "bot-2", skillId: "note_keeper" } } } },
      {
        findMany: {
          where: { botId: "bot-1" },
          orderBy: [{ createdAt: "asc" }, { skillId: "asc" }],
        },
      },
    ]);
  });

  it("upserts a skill keeping when it was added, and updates only one the bot has", async () => {
    const { prisma, skillCalls } = createStubPrisma();
    const repos = createPrismaRepos(prisma);
    const later = new Date(CREATED_AT.getTime() + 1_000);
    const skill = createBotSkill();
    const off = createBotSkill({ enabled: false, createdAt: later, updatedAt: later });
    await repos.skills.update(off);
    expect(await repos.skills.find("bot-1", "researcher")).toBeNull();
    await repos.skills.upsert(skill);
    skillCalls.splice(0);
    await repos.skills.upsert(off);
    expect(skillCalls).toEqual([
      {
        upsert: {
          where: { botId_skillId: { botId: "bot-1", skillId: "researcher" } },
          create: off,
          update: { enabled: false, updatedAt: later },
        },
      },
    ]);
    expect(await repos.skills.find("bot-1", "researcher")).toEqual({
      ...skill,
      enabled: false,
      updatedAt: later,
    });
    skillCalls.splice(0);
    await repos.skills.update({ ...off, enabled: true });
    expect(skillCalls).toEqual([
      {
        updateMany: {
          where: { botId: "bot-1", skillId: "researcher" },
          data: { enabled: true, updatedAt: later },
        },
      },
    ]);
    expect(await repos.skills.find("bot-1", "researcher")).toEqual({ ...skill, updatedAt: later });
  });

  it("deletes a skill only from its own bot, idempotently", async () => {
    const { prisma, botSkills, skillCalls } = createStubPrisma();
    const repos = createPrismaRepos(prisma);
    await repos.skills.upsert(createBotSkill());
    await repos.skills.upsert(createBotSkill({ botId: "bot-2" }));
    skillCalls.splice(0);
    await repos.skills.delete("bot-1", "researcher");
    await repos.skills.delete("bot-1", "researcher");
    expect(skillCalls).toEqual([
      { deleteMany: { where: { botId: "bot-1", skillId: "researcher" } } },
      { deleteMany: { where: { botId: "bot-1", skillId: "researcher" } } },
    ]);
    expect(botSkills.map((row) => row.botId)).toEqual(["bot-2"]);
  });
});
