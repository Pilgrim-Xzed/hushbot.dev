import { createDb, createPostgresLocks, createPrismaRepos } from "@hush/db";
import { run } from "graphile-worker";

import { resolveWorkerRuntime } from "./runtime.js";
import {
  createJobTasks,
  createScanTask,
  LEDGER_SCAN_TASK,
  taskRegistry,
  workerLogger,
} from "./tasks.js";

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error("DATABASE_URL is not set. The worker needs Postgres; see .env.example.");
    process.exit(1);
  }
  // The same ledger handlers the API runs in-process, over Postgres: HUSH_WORKER=external.
  const locks = createPostgresLocks(databaseUrl);
  const deps = resolveWorkerRuntime(process.env, {
    repos: createPrismaRepos(createDb(databaseUrl)),
    now: () => new Date(),
    locks,
  });
  const runner = await run({
    connectionString: databaseUrl,
    concurrency: 4,
    pollInterval: 1000,
    logger: workerLogger,
    taskList: {
      ...taskRegistry,
      ...createJobTasks(deps, locks),
      [LEDGER_SCAN_TASK]: createScanTask(deps),
    },
    crontab: `*/10 * * * * ${LEDGER_SCAN_TASK}`,
  });
  console.log("worker ready");
  await runner.promise;
}

main().catch(() => {
  // Driver/provider errors may contain credentials or URLs, even in message.
  console.error("worker startup failed");
  process.exit(1);
});
