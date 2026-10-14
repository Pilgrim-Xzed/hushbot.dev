import * as z from "zod";
import { Id, IsoDate } from "./domain.js";

export const SEO_FILES_MAX = 12;
export const SEO_FILE_BYTES_MAX = 100_000;
export const SEO_PATCH_BYTES_MAX = 400_000;
export const SeoPathSchema = z
  .string()
  .min(1)
  .max(300)
  .refine(
    (path) =>
      !path.startsWith("/") &&
      !path.includes("\\") &&
      ![...path].some((character) => character.charCodeAt(0) < 32) &&
      path.split("/").every((part) => part !== "" && part !== "." && part !== ".."),
    "Use a relative repository path.",
  );
export const SeoBranchSchema = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[\w./-]+$/)
  .refine(
    (value) =>
      !value.includes("..") &&
      !value.includes("//") &&
      !value.endsWith("/") &&
      !value.endsWith(".") &&
      !value.endsWith(".lock") &&
      !value.startsWith("/"),
  );
export const SeoSiteUrlSchema = z
  .url()
  .max(2_000)
  .refine((value) => {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && !url.hash && !url.search;
  }, "Use the public HTTPS website URL.");
export const SeoSourceShaSchema = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
export const SeoRepositorySchema = z.object({
  id: z.string().min(1).max(64),
  fullName: z.string().min(1).max(200),
  defaultBranch: SeoBranchSchema,
});
export const SeoRepositoryBindingSchema = z.object({
  connectionId: Id,
  repoId: z.string().min(1).max(64),
  fullName: z.string().min(1).max(200),
  baseBranch: SeoBranchSchema,
  siteRoot: z.union([z.literal(""), SeoPathSchema]),
  siteUrl: SeoSiteUrlSchema,
});
export const SeoBindingSchema = z.object({
  botId: Id,
  connectionId: Id,
  repoId: z.string().min(1).max(64),
  fullName: z.string().min(1).max(200),
  baseBranch: SeoBranchSchema,
  siteRoot: z.union([z.literal(""), SeoPathSchema]),
  siteUrl: SeoSiteUrlSchema,
  autopilot: z.object({ enabled: z.boolean(), weeklyPrCap: z.number().int().min(1).max(5) }),
  version: z.number().int().min(1),
  createdAt: IsoDate,
  updatedAt: IsoDate,
});
export const SeoCheckSchema = z.object({
  id: z.enum(["scope", "size", "json", "html", "xml", "ci", "build", "live"]),
  status: z.enum(["passed", "failed", "pending", "not_run"]),
  label: z.string().min(1).max(160),
});
export const SeoFileChangeSchema = z.object({
  path: SeoPathSchema,
  before: z.string().max(SEO_FILE_BYTES_MAX).nullable(),
  after: z.string().max(SEO_FILE_BYTES_MAX),
});
export const SeoLiveExpectationSchema = z.object({
  path: z
    .string()
    .min(1)
    .max(1_000)
    .refine(
      (value) =>
        value.startsWith("/") &&
        !value.startsWith("//") &&
        !value.includes("\\") &&
        ![...value].some((character) => character.charCodeAt(0) <= 32),
    ),
  kind: z.enum(["title", "description", "canonical", "robots", "contains"]),
  value: z.string().min(1).max(2_000),
});
export const SeoChangeStatusSchema = z.enum([
  "prepared",
  "pr_open",
  "merged",
  "deployed",
  "verified",
  "stale",
  "blocked",
]);
export const SeoChangeSchema = z.object({
  id: Id,
  botId: Id,
  repository: SeoRepositoryBindingSchema,
  risk: z.enum(["routine", "review_required"]),
  bindingVersion: z.number().int().min(1),
  title: z.string().min(1).max(160),
  summary: z.string().min(1).max(4_000),
  sourceSha: SeoSourceShaSchema,
  branch: SeoBranchSchema,
  files: z.array(SeoFileChangeSchema).min(1).max(SEO_FILES_MAX),
  checks: z.array(SeoCheckSchema).max(20),
  expectations: z.array(SeoLiveExpectationSchema).max(12),
  liveBaseline: z.enum(["different", "already_matches", "unavailable"]),
  status: SeoChangeStatusSchema,
  blockedReason: z
    .enum(["connection", "checks", "closed", "policy", "provider", "quota", "paused"])
    .nullable(),
  pullRequest: z
    .object({
      number: z.number().int().min(1),
      url: z.url().max(2_000),
      headSha: SeoSourceShaSchema,
    })
    .nullable(),
  mergeSha: SeoSourceShaSchema.nullable(),
  deploymentUrl: z.url().max(2_000).nullable(),
  autopilotReservedAt: IsoDate.nullable(),
  approval: z.object({ authority: z.enum(["owner", "autopilot"]), at: IsoDate }).nullable(),
  deliveryAttempts: z.number().int().min(0).max(3),
  nextAttemptAt: IsoDate.nullable(),
  lastCheckedAt: IsoDate.nullable(),
  createdAt: IsoDate,
  updatedAt: IsoDate,
  version: z.number().int().min(1),
});
export const SeoSourceSchema = z.object({
  sourceSha: SeoSourceShaSchema,
  paths: z.array(SeoPathSchema).max(2_000),
  truncated: z.boolean(),
  files: z
    .array(z.object({ path: SeoPathSchema, content: z.string().max(SEO_FILE_BYTES_MAX) }))
    .max(SEO_FILES_MAX),
});
/** Lists carry file paths; the selected change loads its bounded diff separately. */
export const SeoChangeSummarySchema = SeoChangeSchema.omit({ files: true }).extend({
  files: z
    .array(z.object({ path: SeoPathSchema }))
    .min(1)
    .max(SEO_FILES_MAX),
});
export const SeoWorkspaceSchema = z.object({
  binding: SeoBindingSchema.nullable(),
  changes: z.array(SeoChangeSummarySchema).max(50),
  weeklyPrsUsed: z.number().int().min(0),
  defaultTimeZone: z.string(),
  autopilotPaused: z.boolean(),
  schedule: z
    .object({
      id: Id,
      enabled: z.boolean(),
      timeZone: z.string(),
      days: z.array(z.enum(["mon", "tue", "wed", "thu", "fri", "sat", "sun"])),
      time: z.string(),
      nextRunAt: IsoDate.nullable(),
    })
    .nullable(),
});
export const SeoBindInputSchema = z.object({
  expectedVersion: z.number().int().min(1).nullable(),
  botId: Id,
  connectionId: Id,
  repoId: z.string().min(1).max(64),
  baseBranch: SeoBranchSchema,
  siteRoot: z.union([z.literal(""), SeoPathSchema]),
  siteUrl: SeoSiteUrlSchema,
});
export const SeoPrepareInputSchema = z.object({
  botId: Id,
  sourceSha: SeoSourceShaSchema,
  title: z.string().min(1).max(160),
  summary: z.string().min(1).max(4_000),
  files: z
    .array(z.object({ path: SeoPathSchema, content: z.string().max(SEO_FILE_BYTES_MAX) }))
    .min(1)
    .max(SEO_FILES_MAX),
  expectations: z.array(SeoLiveExpectationSchema).max(12).default([]),
});
export type SeoBinding = z.infer<typeof SeoBindingSchema>;
export type SeoChange = z.infer<typeof SeoChangeSchema>;
export type SeoChangeSummary = z.infer<typeof SeoChangeSummarySchema>;
export type SeoCheck = z.infer<typeof SeoCheckSchema>;
export type SeoSource = z.infer<typeof SeoSourceSchema>;
export type SeoWorkspace = z.infer<typeof SeoWorkspaceSchema>;
export type SeoBindInput = z.infer<typeof SeoBindInputSchema>;
export type SeoPrepareInput = z.infer<typeof SeoPrepareInputSchema>;
export type SeoLiveExpectation = z.infer<typeof SeoLiveExpectationSchema>;
