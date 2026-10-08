import { PrismaPg } from "@prisma/adapter-pg";
import { Pool } from "pg";
import { PrismaClient } from "./generated/client.js";

export function createDb(connectionString: string): PrismaClient {
  const pool = new Pool({ connectionString, max: 4, keepAlive: true });
  // An idle-client disconnect is otherwise an unhandled 'error' event that
  // kills the process.
  pool.on("error", () => undefined);
  return new PrismaClient({ adapter: new PrismaPg(pool) });
}
