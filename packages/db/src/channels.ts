import type { ChannelMessageRecord, ChannelRecord, ChannelRepo } from "@hush/core";
import { ChannelMessageConflictError, ChannelNameConflictError } from "@hush/core";
import type { PrismaClient } from "./generated/client.js";
import { Prisma } from "./generated/client.js";

type Tx = Prisma.TransactionClient;

/** Keep team/member deletion behind the current authorized operation. */
async function actor(tx: Tx, teamId: string, userId: string): Promise<string | null> {
  const [team] = await tx.$queryRaw<{ id: string; ownerId: string }[]>(Prisma.sql`
    SELECT "id", "ownerId" FROM "Team" WHERE "id" = ${teamId} FOR SHARE
  `);
  if (!team) return null;
  if (team.ownerId === userId) return team.id;
  const [member] = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
    SELECT "id" FROM "TeamMember"
    WHERE "teamId" = ${teamId} AND "userId" = ${userId} FOR SHARE
  `);
  return member?.id ?? null;
}

function visible(channel: ChannelRecord, memberId: string): boolean {
  return channel.visibility === "public" || channel.memberIds.includes(memberId);
}

function record(row: ChannelRecord): ChannelRecord {
  return {
    id: row.id,
    teamId: row.teamId,
    name: row.name,
    visibility: row.visibility,
    createdByMemberId: row.createdByMemberId,
    memberIds: [...row.memberIds],
    botIds: [...row.botIds],
    createdAt: row.createdAt,
  };
}

async function channelAccess(tx: Tx, channelId: string, userId: string, lock = false) {
  const [initial] = await tx.$queryRaw<ChannelRecord[]>(Prisma.sql`
    SELECT * FROM "Channel" WHERE "id" = ${channelId}
  `);
  if (!initial) return null;
  const memberId = await actor(tx, initial.teamId, userId);
  if (!memberId) return null;
  const [channel] = lock
    ? await tx.$queryRaw<ChannelRecord[]>(Prisma.sql`
        SELECT * FROM "Channel" WHERE "id" = ${channelId} FOR UPDATE
      `)
    : [initial];
  return channel && visible(channel, memberId) ? { channel: record(channel), memberId } : null;
}

function ids(values: readonly string[]) {
  return values.length
    ? Prisma.sql`ARRAY[${Prisma.join(values)}]::TEXT[]`
    : Prisma.sql`ARRAY[]::TEXT[]`;
}

/** Raw, parameterized queries keep membership and the append sequence in one transaction. */
export function createPrismaChannelRepo(db: PrismaClient): ChannelRepo {
  async function insert(channel: ChannelRecord, userId: string, ensure: boolean) {
    return db.$transaction(async (tx) => {
      const memberId = await actor(tx, channel.teamId, userId);
      if (!memberId || (!ensure && memberId !== channel.createdByMemberId)) return null;
      if (ensure && channel.visibility !== "public") return null;
      const nameKey =
        channel.visibility === "public"
          ? `public:${channel.name}`
          : `private:${channel.createdByMemberId}:${channel.name}`;
      const [created] = await tx.$queryRaw<ChannelRecord[]>(Prisma.sql`
        INSERT INTO "Channel" ("id", "teamId", "name", "nameKey", "visibility", "createdByMemberId", "memberIds", "botIds", "createdAt")
        VALUES (${channel.id}, ${channel.teamId}, ${channel.name}, ${nameKey}, ${channel.visibility},
          ${channel.createdByMemberId}, ${ids(channel.memberIds)}, ${ids(channel.botIds)}, ${channel.createdAt})
        ON CONFLICT ("teamId", "nameKey") DO NOTHING RETURNING *
      `);
      if (created) return record(created);
      if (!ensure) throw new ChannelNameConflictError();
      const [existing] = await tx.$queryRaw<ChannelRecord[]>(Prisma.sql`
        SELECT * FROM "Channel" WHERE "teamId" = ${channel.teamId} AND "nameKey" = ${nameKey}
      `);
      return existing && visible(existing, memberId) ? record(existing) : null;
    });
  }

  return {
    async list(teamId, userId) {
      return db.$transaction(async (tx) => {
        const memberId = await actor(tx, teamId, userId);
        if (!memberId) return [];
        const rows = await tx.$queryRaw<ChannelRecord[]>(Prisma.sql`
          SELECT * FROM "Channel" WHERE "teamId" = ${teamId}
            AND ("visibility" = 'public' OR ${memberId} = ANY("memberIds"))
          ORDER BY "name", "id"
        `);
        return rows.map(record);
      });
    },
    async find(channelId, userId) {
      return db.$transaction(
        async (tx) => (await channelAccess(tx, channelId, userId))?.channel ?? null,
      );
    },
    create: (channel, userId) => insert(channel, userId, false),
    ensureDefault: (channel, userId) => insert(channel, userId, true),
    async messages(channelId, userId, after, limit) {
      return db.$transaction(async (tx) => {
        if (!(await channelAccess(tx, channelId, userId))) return null;
        return tx.$queryRaw<ChannelMessageRecord[]>(Prisma.sql`
          SELECT * FROM "ChannelMessage" WHERE "channelId" = ${channelId} AND "seq" > ${after}
          ORDER BY "seq" LIMIT ${limit}
        `);
      });
    },
    async append(input) {
      return db.$transaction(async (tx) => {
        const access = await channelAccess(tx, input.channelId, input.userId, true);
        if (!access) return null;
        const [existing] = await tx.$queryRaw<ChannelMessageRecord[]>(Prisma.sql`
          SELECT * FROM "ChannelMessage" WHERE "channelId" = ${input.channelId}
            AND "authorMemberId" = ${access.memberId} AND "clientNonce" = ${input.clientNonce}
        `);
        if (existing) {
          if (existing.text !== input.text) throw new ChannelMessageConflictError();
          return existing;
        }
        const [counter] = await tx.$queryRaw<{ nextMessageSeq: number }[]>(Prisma.sql`
          UPDATE "Channel" SET "nextMessageSeq" = "nextMessageSeq" + 1
          WHERE "id" = ${input.channelId} RETURNING "nextMessageSeq"
        `);
        const [message] = await tx.$queryRaw<ChannelMessageRecord[]>(Prisma.sql`
          INSERT INTO "ChannelMessage" ("id", "channelId", "seq", "authorMemberId", "clientNonce", "text", "createdAt")
          VALUES (${input.id}, ${input.channelId}, ${counter!.nextMessageSeq}, ${access.memberId},
            ${input.clientNonce}, ${input.text}, ${input.createdAt}) RETURNING *
        `);
        return message ?? null;
      });
    },
  };
}
