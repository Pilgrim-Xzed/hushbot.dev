import type { CodingRepo, CodingTaskRecord } from "@hush/core";
import { CodingConflictError, parseCodingConfigRecord, parseCodingTaskRecord } from "@hush/core";
import type { PrismaClient } from "./generated/client.js";
import { Prisma } from "./generated/client.js";

function conflict(error: unknown): never {
  if (error && typeof error === "object" && "code" in error &&
    (error.code === "P2002" || error.code === "P2025")) throw new CodingConflictError();
  throw error;
}

export function createPrismaCodingRepo(prisma: PrismaClient): CodingRepo {
  const config = (row: { userId: string; botId: string; version: number; data: unknown }) => {
    const stored = parseCodingConfigRecord({ userId: row.userId, data: row.data });
    if (stored.data.botId !== row.botId || stored.data.version !== row.version) throw new CodingConflictError();
    return stored;
  };
  const task = (row: { id: string; botId: string; userId: string; clientNonce: string; status: string; version: number; data: unknown }): CodingTaskRecord => {
    const stored = parseCodingTaskRecord(row.data);
    if (stored.data.id !== row.id || stored.data.botId !== row.botId || stored.userId !== row.userId ||
      stored.clientNonce !== row.clientNonce || stored.data.state !== row.status || stored.data.version !== row.version) throw new CodingConflictError();
    return stored;
  };
  const taskFields = (row: CodingTaskRecord) => ({
    status: row.data.state,
    version: row.data.version,
    data: row as unknown as Prisma.InputJsonValue,
    nextAttemptAt: row.nextAttemptAt ? new Date(row.nextAttemptAt) : null,
    leaseUntil: row.leaseUntil ? new Date(row.leaseUntil) : null,
    updatedAt: new Date(row.data.updatedAt),
  });
  return {
    async config(botId) {
      const row = await prisma.codingConfig.findUnique({ where: { botId } });
      return row ? config(row) : null;
    },
    async saveConfig(row, expectedVersion) {
      row = parseCodingConfigRecord(row);
      if (row.data.version !== (expectedVersion ?? 0) + 1) throw new CodingConflictError();
      const fields = {
        userId: row.userId,
        version: row.data.version,
        data: row.data as Prisma.InputJsonValue,
        updatedAt: new Date(row.data.updatedAt),
      };
      try {
        if (expectedVersion === null) await prisma.codingConfig.create({
          data: { botId: row.data.botId, ...fields, createdAt: new Date(row.data.createdAt) },
        });
        else await prisma.codingConfig.update({
          where: { botId: row.data.botId, userId: row.userId, version: expectedVersion },
          data: fields,
        });
      } catch (error) { conflict(error); }
    },
    async task(botId, id) {
      const row = await prisma.codingTask.findFirst({ where: { botId, id } });
      return row ? task(row) : null;
    },
    async findById(id) {
      const row = await prisma.codingTask.findUnique({ where: { id } });
      return row ? task(row) : null;
    },
    async byNonce(botId, clientNonce) {
      const row = await prisma.codingTask.findUnique({ where: { botId_clientNonce: { botId, clientNonce } } });
      return row ? task(row) : null;
    },
    async tasks(botId, limit) {
      return (await prisma.codingTask.findMany({
        where: { botId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: Math.min(100, Math.max(0, limit)),
      })).map(task);
    },
    async createTask(row) {
      row = parseCodingTaskRecord(row);
      if (row.data.version !== 1) throw new CodingConflictError();
      try {
        await prisma.codingTask.create({ data: {
          id: row.data.id, botId: row.data.botId, userId: row.userId,
          clientNonce: row.clientNonce, ...taskFields(row), createdAt: new Date(row.data.createdAt),
        } });
      } catch (error) { conflict(error); }
    },
    async updateTask(row, expectedVersion) {
      row = parseCodingTaskRecord(row);
      if (row.data.version !== expectedVersion + 1) throw new CodingConflictError();
      try {
        await prisma.codingTask.update({
          where: { id: row.data.id, botId: row.data.botId, userId: row.userId, clientNonce: row.clientNonce, version: expectedVersion },
          data: taskFields(row),
        });
      } catch (error) { conflict(error); }
    },
    async due(now, limit) {
      return (await prisma.codingTask.findMany({
        where: { nextAttemptAt: { lte: now }, OR: [{ leaseUntil: null }, { leaseUntil: { lte: now } }] },
        orderBy: [{ nextAttemptAt: "asc" }, { id: "asc" }], take: Math.min(100, Math.max(0, limit)),
      })).map(task);
    },
    async countSince(botId, since, authority) {
      return prisma.codingTask.count({ where: { botId, createdAt: { gte: since }, data: { path: ["authority"], equals: authority } } });
    },
    async reserveInference(botId, taskId, limit) {
      if (!Number.isSafeInteger(limit) || limit < 1) return false;
      const updated = await prisma.codingTask.updateMany({
        where: { id: taskId, botId, status: { in: ["starting", "running", "waiting"] }, inferenceCalls: { lt: limit }, data: { path: ["cancelRequestedAt"], equals: Prisma.JsonNull } },
        data: { inferenceCalls: { increment: 1 } },
      });
      return updated.count === 1;
    },
  };
}
