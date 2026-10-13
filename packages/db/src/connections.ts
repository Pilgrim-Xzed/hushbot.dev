import type {
  ConnectionKind,
  ConnectionProvider,
  ConnectionStatus,
  Destination,
  PauseReason,
  StandingGrantScope,
} from "@hush/contracts";
import type { Connection, ConnectionRepos, SecretRecord, StandingGrant } from "@hush/core";
import { ConnectionConflictError, startOfUtcDay } from "@hush/core";
import type { PrismaClient } from "./generated/client.js";

/*
 * The Prisma repositories of the connections hub. The rows, the repository
 * interfaces and ConnectionConflictError are @hush/core's: one class, so a
 * conflict thrown here is the one core and the API catch.
 */

interface ConnectionRow {
  id: string;
  botId: string;
  userId: string;
  provider: string;
  kind: string;
  status: string;
  scopes: unknown;
  secretId: string | null;
  destinations: unknown;
  pkceVerifierSecretId: string | null;
  stateHash: string | null;
  expiresAt: Date | null;
  lastVerifiedAt: Date | null;
  revokedAt: Date | null;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

interface StandingGrantRow {
  id: string;
  botId: string;
  scope: string;
  destinationId: string;
  cap: number;
  expiresAt: Date;
  createdAt: Date;
  revokedAt: Date | null;
  holdMinutes: number | null;
  minGapMinutes: number | null;
  feeCapMillicents: number | null;
  pausedAt: Date | null;
  pauseReason: string | null;
  consentVersion: number | null;
}

function toConnection(row: ConnectionRow): Connection {
  return {
    id: row.id,
    botId: row.botId,
    userId: row.userId,
    provider: row.provider as ConnectionProvider,
    kind: row.kind as ConnectionKind,
    status: row.status as ConnectionStatus,
    scopes: row.scopes as string[],
    ...(row.secretId !== null ? { secretId: row.secretId } : {}),
    destinations: row.destinations as Destination[],
    ...(row.pkceVerifierSecretId !== null
      ? { pkceVerifierSecretId: row.pkceVerifierSecretId }
      : {}),
    ...(row.stateHash !== null ? { stateHash: row.stateHash } : {}),
    ...(row.expiresAt !== null ? { expiresAt: row.expiresAt } : {}),
    lastVerifiedAt: row.lastVerifiedAt,
    revokedAt: row.revokedAt,
    version: row.version,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** Every column a connection write sets at `version`; id, botId, userId and createdAt never change. */
function connectionFields(connection: Connection, version: number) {
  return {
    provider: connection.provider,
    kind: connection.kind,
    status: connection.status,
    scopes: [...connection.scopes],
    secretId: connection.secretId ?? null,
    destinations: connection.destinations.map((destination) => ({ ...destination })),
    pkceVerifierSecretId: connection.pkceVerifierSecretId ?? null,
    stateHash: connection.stateHash ?? null,
    expiresAt: connection.expiresAt ?? null,
    lastVerifiedAt: connection.lastVerifiedAt,
    revokedAt: connection.revokedAt,
    version,
    updatedAt: connection.updatedAt,
  };
}

/**
 * Null columns read absent: a card grant carries none of the autopilot ones, and a cleared
 * pause (a resume) reads exactly like the grant as created.
 */
function toStandingGrant(row: StandingGrantRow): StandingGrant {
  return {
    id: row.id,
    botId: row.botId,
    scope: row.scope as StandingGrantScope,
    destinationId: row.destinationId,
    cap: row.cap,
    expiresAt: row.expiresAt,
    createdAt: row.createdAt,
    revokedAt: row.revokedAt,
    ...(row.holdMinutes !== null ? { holdMinutes: row.holdMinutes } : {}),
    ...(row.minGapMinutes !== null ? { minGapMinutes: row.minGapMinutes } : {}),
    ...(row.feeCapMillicents !== null ? { feeCapMillicents: row.feeCapMillicents } : {}),
    ...(row.pausedAt !== null ? { pausedAt: row.pausedAt } : {}),
    ...(row.pauseReason !== null ? { pauseReason: row.pauseReason as PauseReason } : {}),
    ...(row.consentVersion !== null ? { consentVersion: row.consentVersion } : {}),
  };
}

/** Prisma's Bytes is a Uint8Array over its own buffer; a copy also detaches the caller's. */
function bytes(value: Uint8Array): Uint8Array<ArrayBuffer> {
  return new Uint8Array(value);
}

export function createPrismaConnectionRepos(prisma: PrismaClient): ConnectionRepos {
  return {
    connections: {
      async create(connection: Connection): Promise<void> {
        await prisma.connection.create({
          data: {
            id: connection.id,
            botId: connection.botId,
            userId: connection.userId,
            ...connectionFields(connection, connection.version),
            createdAt: connection.createdAt,
          },
        });
      },
      async findById(botId: string, id: string): Promise<Connection | null> {
        const row = await prisma.connection.findFirst({ where: { id, botId } });
        return row ? toConnection(row) : null;
      },
      async findByStateHash(stateHash: string): Promise<Connection | null> {
        const row = await prisma.connection.findUnique({ where: { stateHash } });
        return row ? toConnection(row) : null;
      },
      async listByBot(botId: string): Promise<Connection[]> {
        const rows = await prisma.connection.findMany({
          where: { botId },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        });
        return rows.map(toConnection);
      },
      async listByUser(userId: string): Promise<Connection[]> {
        const rows = await prisma.connection.findMany({
          where: { userId },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        });
        return rows.map(toConnection);
      },
      async update(connection: Connection): Promise<Connection> {
        // The conditional update is the compare-and-set: a moved-on version writes nothing.
        const version = connection.version + 1;
        const fields = connectionFields(connection, version);
        const { count } = await prisma.connection.updateMany({
          where: { id: connection.id, botId: connection.botId, version: connection.version },
          data: fields,
        });
        if (count !== 1) throw new ConnectionConflictError();
        // The matched version proves the caller read this row; owner and createdAt never change.
        return toConnection({
          id: connection.id,
          botId: connection.botId,
          userId: connection.userId,
          ...fields,
          createdAt: connection.createdAt,
        });
      },
    },
    secrets: {
      async create(secret: SecretRecord): Promise<void> {
        await prisma.secret.create({
          data: {
            id: secret.id,
            keyId: secret.keyId,
            ciphertext: bytes(secret.ciphertext),
            nonce: bytes(secret.nonce),
            createdAt: secret.createdAt,
          },
        });
      },
      async findById(id: string): Promise<SecretRecord | null> {
        const row = await prisma.secret.findUnique({ where: { id } });
        if (!row) return null;
        return {
          id: row.id,
          keyId: row.keyId,
          ciphertext: row.ciphertext,
          nonce: row.nonce,
          createdAt: row.createdAt,
        };
      },
      async update(secret: SecretRecord): Promise<void> {
        // updateMany keeps a rotation of a deleted record a no-op.
        await prisma.secret.updateMany({
          where: { id: secret.id },
          data: {
            keyId: secret.keyId,
            ciphertext: bytes(secret.ciphertext),
            nonce: bytes(secret.nonce),
          },
        });
      },
      async delete(id: string): Promise<void> {
        await prisma.secret.deleteMany({ where: { id } });
      },
    },
    standingGrants: {
      async create(grant: StandingGrant): Promise<void> {
        await prisma.standingGrant.create({
          data: {
            id: grant.id,
            botId: grant.botId,
            scope: grant.scope,
            destinationId: grant.destinationId,
            cap: grant.cap,
            expiresAt: grant.expiresAt,
            createdAt: grant.createdAt,
            revokedAt: grant.revokedAt,
            holdMinutes: grant.holdMinutes ?? null,
            minGapMinutes: grant.minGapMinutes ?? null,
            feeCapMillicents: grant.feeCapMillicents ?? null,
            pausedAt: grant.pausedAt ?? null,
            pauseReason: grant.pauseReason ?? null,
            consentVersion: grant.consentVersion ?? null,
          },
        });
      },
      async findById(botId: string, id: string): Promise<StandingGrant | null> {
        const row = await prisma.standingGrant.findFirst({ where: { id, botId } });
        return row ? toStandingGrant(row) : null;
      },
      async listByBot(botId: string): Promise<StandingGrant[]> {
        const rows = await prisma.standingGrant.findMany({
          where: { botId },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        });
        return rows.map(toStandingGrant);
      },
      async update(grant: StandingGrant): Promise<void> {
        // updateMany keeps an update of a removed or another bot's grant a no-op. A card grant's
        // columns only: a mandate changes through the targeted pause and revoke below.
        await prisma.standingGrant.updateMany({
          where: { id: grant.id, botId: grant.botId },
          data: {
            scope: grant.scope,
            destinationId: grant.destinationId,
            cap: grant.cap,
            expiresAt: grant.expiresAt,
            revokedAt: grant.revokedAt,
          },
        });
      },
      async pause(botId, id, at, reason) {
        // The revokedAt filter is the guard: a stale pause or resume never brings back a revoked
        // grant, since the conditional update re-checks it under the row lock.
        const { count } = await prisma.standingGrant.updateMany({
          where: { id, botId, revokedAt: null },
          data: { pausedAt: at, pauseReason: reason },
        });
        return count === 1;
      },
      async revoke(botId, id, at, reason) {
        const { count } = await prisma.standingGrant.updateMany({
          where: { id, botId, revokedAt: null },
          data: { revokedAt: at, ...(reason ? { pauseReason: reason } : {}) },
        });
        return count === 1;
      },
      async countUsedToday(grant: Pick<StandingGrant, "id" | "botId">, now: Date): Promise<number> {
        // The items that went out under this grant; an owner's Feed approval names none.
        return prisma.marketingItem.count({
          where: { botId: grant.botId, grantId: grant.id, createdAt: { gte: startOfUtcDay(now) } },
        });
      },
    },
  };
}
