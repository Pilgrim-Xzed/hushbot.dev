import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import type { AgentMailBinding, AgentMailBindingRepo } from "@hush/core";
import { createMemoryRepos } from "@hush/core";
import { afterEach, describe, expect, it } from "vitest";
import type { PrismaClient } from "./generated/client.js";
import { createPrismaRepos } from "./repos.js";

const databases: PGlite[] = [];
const sql = readFileSync(
  new URL("../prisma/upgrades/agent-mail-bindings.sql", import.meta.url),
  "utf8",
);
const first = { workspaceId: "workspace-a", mailboxId: "a".repeat(64) };
const second = { workspaceId: "workspace-a", mailboxId: "b".repeat(64) };

async function databaseRepo(): Promise<AgentMailBindingRepo> {
  const db = new PGlite();
  databases.push(db);
  await db.exec(
    `CREATE TABLE "User" ("id" TEXT PRIMARY KEY); CREATE TABLE "Bot" ("id" TEXT PRIMARY KEY, "userId" TEXT NOT NULL, "parentBotId" TEXT); INSERT INTO "User" VALUES ('workspace-a'), ('workspace-b'); INSERT INTO "Bot" VALUES ('bot-a', 'workspace-a', NULL), ('bot-b', 'workspace-a', NULL), ('bot-c', 'workspace-b', NULL);`,
  );
  await db.exec(sql);
  await db.exec(
    readFileSync(new URL("../prisma/upgrades/agent-mail-workspace.sql", import.meta.url), "utf8"),
  );
  const write = async (text: string, parameters: unknown[]) => {
    try {
      return await db.query<AgentMailBinding>(text, parameters);
    } catch (error) {
      if (typeof error === "object" && error && "code" in error && error.code === "23505")
        throw Object.assign(new Error("Unique constraint"), { code: "P2002" });
      throw error;
    }
  };
  // Exercise the real repository's Prisma predicates against an offline PostgreSQL engine.
  const client = {
    agentMailBinding: {
      async create({ data }: { data: AgentMailBinding }) {
        return (
          await write(
            'INSERT INTO "AgentMailBinding" ("workspaceId", "mailboxId") VALUES ($1, $2) RETURNING *',
            [data.workspaceId, data.mailboxId],
          )
        ).rows[0];
      },
      async updateMany({ where, data }: { where: AgentMailBinding; data: { mailboxId: string } }) {
        const result = await write(
          'UPDATE "AgentMailBinding" SET "mailboxId" = $3 WHERE "workspaceId" = $1 AND "mailboxId" = $2 RETURNING *',
          [where.workspaceId, where.mailboxId, data.mailboxId],
        );
        return { count: result.rows.length };
      },
      async findUnique({ where }: { where: { workspaceId: string } }) {
        return (
          (
            await db.query<AgentMailBinding>(
              'SELECT * FROM "AgentMailBinding" WHERE "workspaceId" = $1',
              [where.workspaceId],
            )
          ).rows[0] ?? null
        );
      },
    },
  };
  return createPrismaRepos(client as unknown as PrismaClient).agentMailBindings;
}

afterEach(async () => {
  await Promise.all(databases.splice(0).map((db) => db.close()));
});

for (const [name, make] of [
  ["memory", async () => createMemoryRepos().agentMailBindings],
  ["Prisma/PostgreSQL", databaseRepo],
] as const) {
  describe(`${name} mailbox claims`, () => {
    it("allows one active mailbox per workspace under simultaneous claims", async () => {
      const repo = await make();
      const results = await Promise.all([repo.claim(first, null), repo.claim(second, null)]);
      expect(results.filter(Boolean)).toHaveLength(1);
      expect(await repo.findByWorkspace(first.workspaceId)).toEqual(first);
      expect(await repo.findByWorkspace("workspace-b")).toBeNull();
    });
    it("preserves selection on stale writes while keeping workspaces independent", async () => {
      const repo = await make();
      await repo.claim(first, null);
      const another = { workspaceId: "workspace-b", mailboxId: "d".repeat(64) };
      await repo.claim(another, null);
      expect(await repo.claim(second, null)).toBe(false);
      expect(await repo.claim(second, first.mailboxId)).toBe(true);
      expect(await repo.claim({ ...first, mailboxId: "c".repeat(64) }, first.mailboxId)).toBe(
        false,
      );
      expect(await repo.findByWorkspace(first.workspaceId)).toEqual(second);
      expect(await repo.findByWorkspace(another.workspaceId)).toEqual(another);
      expect(await repo.claim({ ...another, mailboxId: first.mailboxId }, second.mailboxId)).toBe(
        false,
      );
    });
  });
}
