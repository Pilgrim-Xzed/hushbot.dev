import type { SeoChange } from "@hush/contracts";
import { SeoBindingSchema, SeoChangeSchema } from "@hush/contracts";
import type { SeoRepo } from "@hush/core";
import { SeoConflictError } from "@hush/core";
import type { Prisma, PrismaClient } from "./generated/client.js";

const deliveryFields = (data: SeoChange) => ({
  deliveryPending:
    data.approval !== null &&
    data.pullRequest === null &&
    data.deliveryAttempts < 3 &&
    ["prepared", "blocked"].includes(data.status),
  nextAttemptAt: data.nextAttemptAt ? new Date(data.nextAttemptAt) : null,
});
function conflict(error: unknown): never {
  if (
    error &&
    typeof error === "object" &&
    "code" in error &&
    (error.code === "P2002" || error.code === "P2025")
  )
    throw new SeoConflictError();
  throw error;
}
export function createPrismaSeoRepo(prisma: PrismaClient): SeoRepo {
  const binding = (row: { userId: string; data: unknown }) => ({
    userId: row.userId,
    data: SeoBindingSchema.parse(row.data),
  });
  const change = (row: { userId: string; data: unknown }) => ({
    userId: row.userId,
    data: SeoChangeSchema.parse(row.data),
  });
  return {
    async binding(botId) {
      const row = await prisma.seoBinding.findUnique({ where: { botId } });
      return row ? binding(row) : null;
    },
    async saveBinding(row, expectedVersion) {
      const fields = {
        userId: row.userId,
        version: row.data.version,
        data: row.data as Prisma.InputJsonValue,
        updatedAt: new Date(row.data.updatedAt),
      };
      try {
        if (expectedVersion === null)
          await prisma.seoBinding.create({
            data: { botId: row.data.botId, ...fields, createdAt: new Date(row.data.createdAt) },
          });
        else
          await prisma.seoBinding.update({
            where: { botId: row.data.botId, userId: row.userId, version: expectedVersion },
            data: fields,
          });
      } catch (error) {
        conflict(error);
      }
    },
    async change(botId, id) {
      const row = await prisma.seoChange.findFirst({ where: { botId, id } });
      return row ? change(row) : null;
    },
    async changes(botId, limit) {
      return (
        await prisma.seoChange.findMany({
          where: { botId },
          orderBy: { createdAt: "desc" },
          take: Math.min(50, limit),
        })
      ).map(change);
    },
    async createChange(row) {
      try {
        await prisma.seoChange.create({
          data: {
            ...deliveryFields(row.data),
            id: row.data.id,
            botId: row.data.botId,
            userId: row.userId,
            status: row.data.status,
            version: row.data.version,
            data: row.data as Prisma.InputJsonValue,
            autopilotReservedAt: row.data.autopilotReservedAt
              ? new Date(row.data.autopilotReservedAt)
              : null,
            lastCheckedAt: row.data.lastCheckedAt ? new Date(row.data.lastCheckedAt) : null,
            createdAt: new Date(row.data.createdAt),
            updatedAt: new Date(row.data.updatedAt),
          },
        });
      } catch (error) {
        conflict(error);
      }
    },
    async updateChange(row, expectedVersion) {
      try {
        await prisma.seoChange.update({
          where: {
            id: row.data.id,
            botId: row.data.botId,
            userId: row.userId,
            version: expectedVersion,
          },
          data: {
            ...deliveryFields(row.data),
            status: row.data.status,
            version: row.data.version,
            data: row.data as Prisma.InputJsonValue,
            autopilotReservedAt: row.data.autopilotReservedAt
              ? new Date(row.data.autopilotReservedAt)
              : null,
            lastCheckedAt: row.data.lastCheckedAt ? new Date(row.data.lastCheckedAt) : null,
            updatedAt: new Date(row.data.updatedAt),
          },
        });
      } catch (error) {
        conflict(error);
      }
    },
    async autopilotReservations(botId, since) {
      return prisma.seoChange.count({ where: { botId, autopilotReservedAt: { gte: since } } });
    },
    async pending(before, limit) {
      return (
        await prisma.seoChange.findMany({
          where: {
            OR: [
              {
                status: { in: ["pr_open", "merged", "deployed"] },
                OR: [{ lastCheckedAt: null }, { lastCheckedAt: { lte: before } }],
              },
              {
                deliveryPending: true,
                OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: before } }],
              },
            ],
          },
          orderBy: [{ lastCheckedAt: { sort: "asc", nulls: "first" } }, { createdAt: "asc" }],
          take: Math.min(20, limit),
        })
      ).map(change);
    },
  };
}
