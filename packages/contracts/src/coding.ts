import * as z from "zod";
import { Id, IsoDate } from "./domain.js";

export const CODING_FILE_BYTES_MAX = 200_000;
export const CODING_SOURCE_BYTES_MAX = 8_000_000;
export const CODING_FILES_MAX = 500;
export const CODING_PATCH_FILES_MAX = 50;
export const CodingPathSchema = z.string().min(1).max(500).refine((value) =>
  !value.startsWith("/") && !value.includes("\\") && !/[\x00-\x1f\x7f]/.test(value) &&
  value.split("/").every((part) => part !== "" && part !== "." && part !== ".." && part !== ".git") &&
  !value.split("/").some((part) => part === ".env" || part.startsWith(".env.") || part === "node_modules"),
  "Use a repository-relative source path.",
);
export const CodingBranchSchema = z.string().min(1).max(200).regex(/^[\w./-]+$/).refine((v) =>
  !v.includes("..") && !v.includes("//") && !v.startsWith("/") && !v.endsWith("/") &&
  v.split("/").every((p) => !p.startsWith(".") && !p.endsWith(".") && !p.endsWith(".lock")),
);
export const CodingShaSchema = z.string().regex(/^[a-f0-9]{40}$/);
export const CodingDigestSchema = z.string().regex(/^[a-f0-9]{64}$/);
export const CodingModeSchema = z.enum(["fix", "implement", "review", "investigate", "refactor", "tests", "docs"]);
export const CodingRepositorySchema = z.object({ id: z.string().min(1).max(64), fullName: z.string().regex(/^[\w.-]+\/[\w.-]+$/), defaultBranch: CodingBranchSchema });
export const CodingPolicySchema = z.object({
  enabled: z.boolean(),
  modes: z.array(CodingModeSchema).min(1).max(7),
  autoDraftPr: z.boolean(),
  dailyRunCap: z.number().int().min(1).max(10),
});
export const CodingConfigSchema = z.object({
  botId: Id, connectionId: Id, repoId: z.string().min(1).max(64),
  fullName: z.string().regex(/^[\w.-]+\/[\w.-]+$/), baseBranch: CodingBranchSchema,
  workingDirectory: z.union([z.literal(""), CodingPathSchema]),
  allowedPaths: z.array(CodingPathSchema).max(50),
  verificationCommands: z.array(z.string().trim().min(1).max(500)).max(5),
  maxDurationMinutes: z.number().int().min(5).max(60),
  maxSteps: z.number().int().min(1).max(100),
  autopilot: CodingPolicySchema,
  version: z.number().int().positive(), createdAt: IsoDate, updatedAt: IsoDate,
});
export const CodingFileSchema = z.object({ path: CodingPathSchema, content: z.string().max(CODING_FILE_BYTES_MAX), mode: z.enum(["100644", "100755"]).default("100644") });
export const CodingFileChangeSchema = z.object({ path: CodingPathSchema, before: z.string().max(CODING_FILE_BYTES_MAX).nullable(), after: z.string().max(CODING_FILE_BYTES_MAX).nullable(), mode: z.enum(["100644", "100755"]) });
export const CodingFindingSchema = z.object({
  id: z.string().min(1).max(100), title: z.string().min(1).max(160), body: z.string().min(1).max(4000),
  severity: z.enum(["critical", "high", "medium", "low"]), path: CodingPathSchema,
  line: z.number().int().positive(), side: z.enum(["base", "head"]),
});
export const CodingCheckSchema = z.object({
  id: z.string().min(1).max(100), command: z.string().max(500),
  status: z.enum(["passed", "failed", "not_run", "timed_out"]), exitCode: z.number().int().nullable(),
  durationMs: z.number().nonnegative(), output: z.string().max(12_000), patchDigest: CodingDigestSchema,
});
export const CodingResultSchema = z.object({
  kind: z.enum(["patch", "review", "investigation"]), summary: z.string().max(8000),
  files: z.array(CodingFileChangeSchema).max(CODING_PATCH_FILES_MAX),
  findings: z.array(CodingFindingSchema).max(100), checks: z.array(CodingCheckSchema).max(10),
  patchDigest: CodingDigestSchema, limitations: z.array(z.string().max(1000)).max(20),
});
export const CodingInputSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("permission"), id: z.string().min(1).max(200), title: z.string().max(300), detail: z.string().max(2000) }),
  z.object({ kind: z.literal("question"), id: z.string().min(1).max(200), questions: z.array(z.object({ question: z.string().max(2000), options: z.array(z.object({ label: z.string().max(200), description: z.string().max(1000) })).max(20), multiple: z.boolean() })).min(1).max(5) }),
]);
export const CodingStateSchema = z.enum(["needs_setup", "queued", "starting", "running", "waiting", "verifying", "ready", "failed", "cancelled"]);
export const CodingTaskSchema = z.object({
  id: Id, botId: Id, title: z.string().min(1).max(160), mode: CodingModeSchema,
  state: CodingStateSchema, version: z.number().int().positive(),
  repository: CodingRepositorySchema.nullable(), sourceSha: CodingShaSchema.nullable(),
  review: z.object({ number: z.number().int().positive(), baseSha: CodingShaSchema, headSha: CodingShaSchema, mergeBaseSha: CodingShaSchema }).nullable(),
  progress: z.string().max(300), pendingInput: CodingInputSchema.nullable(),
  result: CodingResultSchema.nullable(),
  delivery: z.object({ status: z.enum(["none", "awaiting_approval", "delivering", "delivered", "failed"]), pullRequest: z.object({ number: z.number().int().positive(), url: z.url(), headSha: CodingShaSchema }).nullable() }),
  error: z.enum(["connection", "runtime", "source", "scope", "timeout", "verification", "stale", "quota", "paused", "submission_unknown", "delivery"]).nullable(),
  createdAt: IsoDate, updatedAt: IsoDate,
});
export const CodingTaskSummarySchema = CodingTaskSchema.omit({ result: true }).extend({ result: z.object({ kind: z.enum(["patch", "review", "investigation"]), summary: z.string().max(8000), fileCount: z.number().int().nonnegative(), findingCount: z.number().int().nonnegative(), checkStatus: z.enum(["passed", "failed", "not_run"]) }).nullable() });
export const CodingWorkspaceSchema = z.object({ config: CodingConfigSchema.nullable(), tasks: z.array(CodingTaskSummarySchema).max(50), runtimeAvailable: z.boolean() });
export const CodingConfigureInputSchema = CodingConfigSchema.omit({ fullName: true, version: true, createdAt: true, updatedAt: true }).extend({ expectedVersion: z.number().int().positive().nullable(), resumeTaskId: Id.optional() });
export const CodingStartInputSchema = z.object({ botId: Id, requestId: Id, title: z.string().trim().min(1).max(160), instruction: z.string().trim().min(1).max(12_000), mode: CodingModeSchema, pullRequestNumber: z.number().int().positive().optional() }).refine((v) => v.mode === "review" ? Boolean(v.pullRequestNumber) : v.pullRequestNumber === undefined, "Only review accepts a pull request number.");
export const CodingTaskInputSchema = z.object({ botId: Id, taskId: Id });
export const CodingVersionInputSchema = CodingTaskInputSchema.extend({ expectedVersion: z.number().int().positive() });
export const CodingDeliverInputSchema = CodingVersionInputSchema.extend({ patchDigest: CodingDigestSchema });
export type CodingDeliverInput = z.infer<typeof CodingDeliverInputSchema>;
export const CodingRespondInputSchema = CodingVersionInputSchema.extend({ inputId: z.string().min(1).max(200), decision: z.enum(["once", "reject"]).optional(), answers: z.array(z.array(z.string().max(2000)).max(20)).max(5).optional() });
export type CodingMode = z.infer<typeof CodingModeSchema>;
export type CodingConfig = z.infer<typeof CodingConfigSchema>;
export type CodingPolicy = z.infer<typeof CodingPolicySchema>;
export type CodingRepository = z.infer<typeof CodingRepositorySchema>;
export type CodingFile = z.infer<typeof CodingFileSchema>;
export type CodingFileChange = z.infer<typeof CodingFileChangeSchema>;
export type CodingFinding = z.infer<typeof CodingFindingSchema>;
export type CodingCheck = z.infer<typeof CodingCheckSchema>;
export type CodingResult = z.infer<typeof CodingResultSchema>;
export type CodingInput = z.infer<typeof CodingInputSchema>;
export type CodingTask = z.infer<typeof CodingTaskSchema>;
export type CodingTaskSummary = z.infer<typeof CodingTaskSummarySchema>;
export type CodingWorkspace = z.infer<typeof CodingWorkspaceSchema>;
export type CodingConfigureInput = z.infer<typeof CodingConfigureInputSchema>;
export type CodingStartInput = z.infer<typeof CodingStartInputSchema>;
export type CodingTaskInput = z.infer<typeof CodingTaskInputSchema>;
export type CodingVersionInput = z.infer<typeof CodingVersionInputSchema>;
export type CodingRespondInput = z.infer<typeof CodingRespondInputSchema>;
