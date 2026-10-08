import type { Repos } from "@hush/core";
import { createMemoryRepos } from "@hush/core";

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
