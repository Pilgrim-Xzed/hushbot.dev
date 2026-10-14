import type { BotLocks, Repos } from "@hush/core";
import { createBotLocks, createMemoryRepos } from "@hush/core";

/** PostgreSQL deployments share token/permission locks with external workers. */
export async function resolveLocks(env: NodeJS.ProcessEnv): Promise<BotLocks> {
  if (env.HUSH_REPOS !== "prisma") return createBotLocks();
  if (!env.DATABASE_URL) throw new Error("HUSH_REPOS=prisma requires DATABASE_URL");
  const { createPostgresLocks } = await import("@hush/db");
  // Bots hold the computer key shared while they work, one connection each.
  return createPostgresLocks(env.DATABASE_URL, { max: 8 });
}

export async function resolveRepos(env: NodeJS.ProcessEnv): Promise<Repos> {
  const mode = env.HUSH_REPOS ?? "memory";
  if (mode === "prisma") {
    const databaseUrl = env.DATABASE_URL;
    if (!databaseUrl) throw new Error("HUSH_REPOS=prisma requires DATABASE_URL");
    // Deferred so memory mode never loads Prisma or the generated client.
    const { createDb, createPrismaRepos } = await import("@hush/db");
    return createPrismaRepos(createDb(databaseUrl));
  }
  if (mode !== "memory" && mode !== "") {
    throw new Error(`Unknown HUSH_REPOS value "${mode}" (expected "memory" or "prisma")`);
  }
  return createMemoryRepos();
}
