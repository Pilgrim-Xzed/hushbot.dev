import { run } from "graphile-worker";

import { taskRegistry } from "./tasks.js";

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error("DATABASE_URL is not set. The worker needs Postgres; see .env.example.");
    process.exit(1);
  }
  const runner = await run({
    connectionString: databaseUrl,
    concurrency: 4,
    pollInterval: 1000,
    taskList: taskRegistry,
  });
  console.log("worker ready");
  await runner.promise;
}

main().catch((error: unknown) => {
  // Message only: a connection failure must never echo DATABASE_URL.
  console.error("worker startup failed:", error instanceof Error ? error.message : error);
  process.exit(1);
});
