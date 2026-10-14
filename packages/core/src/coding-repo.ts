import type { CodingConfig, CodingTask } from "@hush/contracts";
import { CodingConfigSchema, CodingDigestSchema, CodingFileSchema, CodingPathSchema, CodingShaSchema, CodingTaskSchema, CODING_FILES_MAX, CODING_FILE_BYTES_MAX, CODING_SOURCE_BYTES_MAX, Id, IsoDate } from "@hush/contracts";
import * as z from "zod";
import type { CodingRunnerHandle, CodingSource } from "./coding-runner.js";

export class CodingConflictError extends Error {
  constructor() {
    super("Coding work changed. Refresh and try again.");
    this.name = "CodingConflictError";
  }
}

export interface CodingConfigRecord {
  userId: string;
  data: CodingConfig;
}

/** Private execution state is never returned by the coding RPCs. */
export interface CodingTaskRecord {
  userId: string;
  clientNonce: string;
  data: CodingTask;
  instruction: string;
  pullRequestNumber: number | null;
  authority: "owner" | "agent" | "scheduled";
  config: CodingConfig | null;
  source: CodingSource | null;
  handle: CodingRunnerHandle | null;
  submissionId: string;
  submittedAt: string | null;
  deadlineAt: string | null;
  cancelRequestedAt: string | null;
  cleanupPending: boolean;
  attempts: number;
  deliveryAttempts: number;
  approval: { authority: "owner" | "autopilot"; patchDigest: string; at: string } | null;
  response: { inputId: string; decision?: "once" | "reject"; answers?: string[][] } | null;
  /** A lease guards a single short adapter operation, never the whole task. */
  leaseId: string | null;
  leaseUntil: string | null;
  nextAttemptAt: string | null;
}

export interface CodingRepo {
  config(botId: string): Promise<CodingConfigRecord | null>;
  saveConfig(row: CodingConfigRecord, expectedVersion: number | null): Promise<void>;
  task(botId: string, id: string): Promise<CodingTaskRecord | null>;
  /** Internal broker lookup. Never exposed without a subsequent owner/bot check. */
  findById(id: string): Promise<CodingTaskRecord | null>;
  byNonce(botId: string, clientNonce: string): Promise<CodingTaskRecord | null>;
  tasks(botId: string, limit: number): Promise<CodingTaskRecord[]>;
  createTask(row: CodingTaskRecord): Promise<void>;
  updateTask(row: CodingTaskRecord, expectedVersion: number): Promise<void>;
  /** Includes terminal tasks only while durable cleanup or delivery remains due. */
  due(now: Date, limit: number): Promise<CodingTaskRecord[]>;
  countSince(botId: string, since: Date, authority: "scheduled"): Promise<number>;
  /** Independent atomic counter: does not change the task version or checkpoint. */
  reserveInference(botId: string, taskId: string, limit: number): Promise<boolean>;
}

const nullableDate = IsoDate.nullable();
const sourceSchema = z.object({
  sourceSha: CodingShaSchema,
  files: z.array(CodingFileSchema).min(1).max(CODING_FILES_MAX),
  review: z.object({ number: z.number().int().positive(), baseSha: CodingShaSchema, headSha: CodingShaSchema, mergeBaseSha: CodingShaSchema }).nullable(),
  reviewFiles: z.array(z.object({ path: CodingPathSchema, before: z.string().max(CODING_FILE_BYTES_MAX).nullable(), after: z.string().max(CODING_FILE_BYTES_MAX).nullable() })).max(CODING_FILES_MAX),
  limitations: z.array(z.string().max(1000)).max(20),
}).superRefine((source, ctx) => {
  const paths = new Set<string>();
  let bytes = 0;
  for (const file of source.files) {
    const size = Buffer.byteLength(file.content);
    if (paths.has(file.path) || size > CODING_FILE_BYTES_MAX) ctx.addIssue({ code: "custom", message: "Invalid source files" });
    paths.add(file.path); bytes += size;
  }
  const reviewPaths = new Set<string>();
  for (const file of source.reviewFiles) {
    if (reviewPaths.has(file.path) || (file.before === null && file.after === null)) ctx.addIssue({ code: "custom", message: "Invalid review files" });
    reviewPaths.add(file.path);
    for (const content of [file.before, file.after]) {
      const size = Buffer.byteLength(content ?? "");
      if (size > CODING_FILE_BYTES_MAX) ctx.addIssue({ code: "custom", message: "Invalid review files" });
      bytes += size;
    }
  }
  if (bytes > CODING_SOURCE_BYTES_MAX) ctx.addIssue({ code: "custom", message: "Source is too large" });
  if (source.review && source.review.headSha !== source.sourceSha) ctx.addIssue({ code: "custom", message: "Invalid reviewed head" });
});

const recordSchema = z.object({
  userId: Id, clientNonce: Id, data: CodingTaskSchema, instruction: z.string().min(1).max(12_000),
  pullRequestNumber: z.number().int().positive().nullable(), authority: z.enum(["owner", "agent", "scheduled"]),
  config: CodingConfigSchema.nullable(), source: sourceSchema.nullable(),
  handle: z.object({ workspaceId: z.string().min(1).max(500), sessionId: z.string().min(1).max(500) }).nullable(),
  submissionId: Id, submittedAt: nullableDate, deadlineAt: nullableDate, cancelRequestedAt: nullableDate,
  cleanupPending: z.boolean(), attempts: z.number().int().nonnegative(), deliveryAttempts: z.number().int().nonnegative(),
  approval: z.object({ authority: z.enum(["owner", "autopilot"]), patchDigest: CodingDigestSchema, at: IsoDate }).nullable(),
  response: z.object({ inputId: z.string().min(1).max(200), decision: z.enum(["once", "reject"]).optional(), answers: z.array(z.array(z.string().max(2000)).max(20)).max(5).optional() }).nullable(),
  leaseId: Id.nullable(), leaseUntil: nullableDate, nextAttemptAt: nullableDate,
}).superRefine((row, ctx) => {
  if (row.config && row.config.botId !== row.data.botId) ctx.addIssue({ code: "custom", message: "Invalid coding owner" });
  if ((row.leaseId === null) !== (row.leaseUntil === null)) ctx.addIssue({ code: "custom", message: "Invalid coding lease" });
  if (row.source && (row.source.sourceSha !== row.data.sourceSha ||
    JSON.stringify(row.source.review) !== JSON.stringify(row.data.review))) ctx.addIssue({ code: "custom", message: "Invalid coding source" });
});

/** Validate the private checkpoint as well as its public projection at both storage boundaries. */
export function parseCodingTaskRecord(value: unknown): CodingTaskRecord {
  return recordSchema.parse(value);
}
export function parseCodingConfigRecord(value: unknown): CodingConfigRecord {
  return z.object({ userId: Id, data: CodingConfigSchema }).parse(value);
}
export function parseCodingSource(value: unknown): CodingSource { return sourceSchema.parse(value); }

export function createMemoryCodingRepo(): CodingRepo {
  const configs = new Map<string, CodingConfigRecord>();
  const tasks = new Map<string, CodingTaskRecord>();
  const inferenceCalls = new Map<string, number>();
  return {
    async config(botId) {
      return structuredClone(configs.get(botId) ?? null);
    },
    async saveConfig(row, expectedVersion) {
      row = parseCodingConfigRecord(row);
      const old = configs.get(row.data.botId);
      if (
        (old?.data.version ?? null) !== expectedVersion ||
        (old && old.userId !== row.userId) ||
        row.data.version !== (expectedVersion ?? 0) + 1
      ) throw new CodingConflictError();
      configs.set(row.data.botId, structuredClone(row));
    },
    async task(botId, id) {
      const row = tasks.get(id);
      return row?.data.botId === botId ? structuredClone(row) : null;
    },
    async findById(id) { return structuredClone(tasks.get(id) ?? null); },
    async byNonce(botId, clientNonce) {
      return structuredClone([...tasks.values()].find((row) =>
        row.data.botId === botId && row.clientNonce === clientNonce
      ) ?? null);
    },
    async tasks(botId, limit) {
      return structuredClone([...tasks.values()]
        .filter((row) => row.data.botId === botId)
        .sort((a, b) => b.data.createdAt.localeCompare(a.data.createdAt) || b.data.id.localeCompare(a.data.id))
        .slice(0, Math.min(100, Math.max(0, limit))));
    },
    async createTask(row) {
      row = parseCodingTaskRecord(row);
      if (
        row.data.version !== 1 || tasks.has(row.data.id) ||
        [...tasks.values()].some((old) => old.data.botId === row.data.botId && old.clientNonce === row.clientNonce)
      ) throw new CodingConflictError();
      tasks.set(row.data.id, structuredClone(row));
    },
    async updateTask(row, expectedVersion) {
      row = parseCodingTaskRecord(row);
      const old = tasks.get(row.data.id);
      if (
        !old || old.userId !== row.userId || old.data.botId !== row.data.botId ||
        old.clientNonce !== row.clientNonce || old.data.version !== expectedVersion ||
        row.data.version !== expectedVersion + 1
      ) throw new CodingConflictError();
      tasks.set(row.data.id, structuredClone(row));
    },
    async due(now, limit) {
      return structuredClone([...tasks.values()]
        .filter((row) => row.nextAttemptAt !== null && new Date(row.nextAttemptAt) <= now &&
          (row.leaseUntil === null || new Date(row.leaseUntil) <= now))
        .sort((a, b) => (a.nextAttemptAt ?? "").localeCompare(b.nextAttemptAt ?? "") || a.data.id.localeCompare(b.data.id))
        .slice(0, Math.min(100, Math.max(0, limit))));
    },
    async countSince(botId, since, authority) {
      return [...tasks.values()].filter((row) => row.data.botId === botId && row.authority === authority && new Date(row.data.createdAt) >= since).length;
    },
    async reserveInference(botId, taskId, limit) {
      const task = tasks.get(taskId);
      const count = inferenceCalls.get(taskId) ?? 0;
      if (!Number.isSafeInteger(limit) || limit < 1 || !task || task.data.botId !== botId ||
        !["starting", "running", "waiting"].includes(task.data.state) || count >= limit || task.cancelRequestedAt) return false;
      inferenceCalls.set(taskId, count + 1);
      return true;
    },
  };
}
