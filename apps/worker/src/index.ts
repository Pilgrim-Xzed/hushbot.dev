import { createSafeFetch } from "@hush/adapters";
import { createDb, createPrismaRepos } from "@hush/db";
import { run } from "graphile-worker";

import { createJobTasks, createScanTask, LEDGER_SCAN_TASK, taskRegistry } from "./tasks.js";

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error("DATABASE_URL is not set. The worker needs Postgres; see .env.example.");
    process.exit(1);
  }
  // The same ledger handlers the API runs in-process, over Postgres: HUSH_WORKER=external.
  const deps = {
    repos: createPrismaRepos(createDb(databaseUrl)),
    now: () => new Date(),
    fetch: createSafeFetch(),
  };
  const runner = await run({
    connectionString: databaseUrl,
    concurrency: 4,
    pollInterval: 1000,
    taskList: {
      ...taskRegistry,
      ...createJobTasks(deps),
      [LEDGER_SCAN_TASK]: createScanTask(deps),
    },
    crontab: `*/10 * * * * ${LEDGER_SCAN_TASK}`,
  });
  console.log("worker ready");
  await runner.promise;
}

main().catch((error: unknown) => {
  // Message only: a connection failure must never echo DATABASE_URL.
  console.error("worker startup failed:", error instanceof Error ? error.message : error);
  process.exit(1);
});
