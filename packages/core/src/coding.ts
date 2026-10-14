import { randomUUID } from "node:crypto";
import type {
  CodingConfig, CodingConfigureInput, CodingRespondInput, CodingResult, CodingStartInput,
  CodingTask, CodingTaskInput, CodingTaskSummary, CodingVersionInput, CodingWorkspace,
} from "@hush/contracts";
import {
  CodingCheckSchema,
  CodingConfigureInputSchema, CodingRespondInputSchema,
  CodingStartInputSchema,
} from "@hush/contracts";
import { requireBot } from "./chat.js";
import { codingPatchDigest, codingReadOnly, validateCodingResult } from "./coding-evidence.js";
import type { CodingTaskRecord } from "./coding-repo.js";
import { CodingConflictError, parseCodingSource } from "./coding-repo.js";
import type { CodingRunner, CodingRunnerRequest, CodingSource } from "./coding-runner.js";
import type { ConnectionTokenDeps } from "./connections.js";
import { withFreshToken } from "./connections.js";
import { requireEntitlement } from "./entitlements.js";
import { deliveryReasonOf } from "./errors.js";
import type { CodingRepoProvider } from "./integrations/coding-repo-provider.js";
import type { JobQueue } from "./jobs.js";
import type { BotLocks } from "./locks.js";
import type { Repos } from "./repos.js";
import type { SecretRef } from "./secret-vault.js";

export interface CodingDeps {
  repos: Repos;
  now: () => Date;
  locks: BotLocks;
  connections: ConnectionTokenDeps | null;
  runner: CodingRunner | null;
  queue?: JobQueue;
  onChanged?: (botId: string, taskId: string, version: number) => Promise<void> | void;
}
type ReadDeps = Pick<CodingDeps, "repos">;
export class CodingWorkflowError extends Error {
  constructor(readonly reason: NonNullable<CodingTask["error"]> | "missing") {
    super("Coding work needs attention.");
    this.name = "CodingWorkflowError";
  }
}
const POLL_MS = 5_000;
const LEASE_MS = 120_000;
const RETRIES_MAX = 3;
const lockKey = (botId: string) => `coding:${botId}`;
const terminal = (task: CodingTask) => ["ready", "failed", "cancelled"].includes(task.state);
const plus = (deps: Pick<CodingDeps, "now">, ms: number) => new Date(deps.now().getTime() + ms).toISOString();
const midnight = (date: Date) => new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));

function summary(task: CodingTask): CodingTaskSummary {
  const result = task.result;
  return { ...task, result: result ? {
    kind: result.kind, summary: result.summary, fileCount: result.files.length,
    findingCount: result.findings.length,
    checkStatus: result.checks.some((check) => check.status === "failed" || check.status === "timed_out")
      ? "failed" : result.checks.length > 0 && result.checks.every((check) => check.status === "passed") ? "passed" : "not_run",
  } : null };
}
async function ownTask(deps: ReadDeps, userId: string, input: CodingTaskInput): Promise<CodingTaskRecord> {
  await requireBot(deps, userId, input.botId);
  const row = await deps.repos.coding.task(input.botId, input.taskId);
  if (!row || row.userId !== userId) throw new CodingWorkflowError("missing");
  return row;
}
async function notify(deps: CodingDeps, row: CodingTaskRecord): Promise<void> {
  // Durable state is authoritative even if its live notification was lost.
  try { await deps.onChanged?.(row.data.botId, row.data.id, row.data.version); } catch {}
  if (row.nextAttemptAt) {
    try { await deps.queue?.enqueue("coding.advance", { botId: row.data.botId, itemId: row.data.id }, new Date(row.nextAttemptAt)); } catch {}
  }
}
async function save(deps: CodingDeps, row: CodingTaskRecord, patch: Partial<CodingTaskRecord>, data: Partial<CodingTask> = {}): Promise<CodingTaskRecord> {
  const next: CodingTaskRecord = {
    ...row, ...patch, data: { ...row.data, ...data, version: row.data.version + 1, updatedAt: deps.now().toISOString() },
  };
  await deps.repos.coding.updateTask(next, row.data.version);
  await notify(deps, next);
  return next;
}
async function providerCall<T>(deps: CodingDeps, userId: string, botId: string, connectionId: string,
  work: (provider: CodingRepoProvider, secret: SecretRef) => Promise<T>): Promise<T> {
  if (!deps.connections) throw new CodingWorkflowError("connection");
  const row = await deps.repos.connections.findById(botId, connectionId);
  if (!row || row.userId !== userId || !["connected", "expired"].includes(row.status)) throw new CodingWorkflowError("connection");
  const provider = deps.connections.providers.repo[row.provider]?.coding;
  if (!provider) throw new CodingWorkflowError("connection");
  return withFreshToken(deps.connections, row, (_current, secret) => work(provider, secret));
}

export async function getCodingWorkspace(deps: Pick<CodingDeps, "repos" | "runner">, userId: string, botId: string): Promise<CodingWorkspace> {
  await requireBot(deps, userId, botId);
  const config = await deps.repos.coding.config(botId);
  return { config: config?.userId === userId ? config.data : null,
    tasks: (await deps.repos.coding.tasks(botId, 50)).filter((row) => row.userId === userId).map((row) => summary(row.data)),
    runtimeAvailable: deps.runner !== null };
}
export async function getCodingTask(deps: ReadDeps, userId: string, input: CodingTaskInput): Promise<CodingTask> {
  return (await ownTask(deps, userId, input)).data;
}
export async function listCodingRepositories(deps: CodingDeps, userId: string, input: { botId: string; connectionId: string; access?: "read" | "write" }) {
  await requireBot(deps, userId, input.botId);
  return providerCall(deps, userId, input.botId, input.connectionId, (provider, secret) => provider.listRepositories(secret, input.access ?? "read"));
}
export async function configureCoding(deps: CodingDeps, userId: string, raw: CodingConfigureInput): Promise<CodingWorkspace> {
  const input = CodingConfigureInputSchema.parse(raw);
  await requireBot(deps, userId, input.botId);
  await deps.locks.withLock(lockKey(input.botId), async () => {
    const old = await deps.repos.coding.config(input.botId);
    if ((old?.data.version ?? null) !== input.expectedVersion || (old && old.userId !== userId)) throw new CodingConflictError();
    // Resolve the exact original request before changing configuration or requesting access.
    const resumed = input.resumeTaskId ? await ownTask(deps, userId, { botId: input.botId, taskId: input.resumeTaskId }) : null;
    if (resumed && resumed.data.state !== "needs_setup") throw new CodingConflictError();
    const access = (resumed && !codingReadOnly(resumed.data.mode)) ||
      (input.autopilot.enabled && input.autopilot.modes.some((mode) => !codingReadOnly(mode))) ? "write" : "read";
    const repository = await providerCall(deps, userId, input.botId, input.connectionId, async (provider, secret) =>
      (await provider.listRepositories(secret, access)).find((repo) => repo.id === input.repoId));
    if (!repository) throw new CodingWorkflowError("connection");
    const { expectedVersion, resumeTaskId, ...values } = input;
    const config: CodingConfig = { ...values, fullName: repository.fullName, version: (expectedVersion ?? 0) + 1,
      createdAt: old?.data.createdAt ?? deps.now().toISOString(), updatedAt: deps.now().toISOString() };
    await deps.repos.coding.saveConfig({ userId, data: config }, expectedVersion);
    if (resumed) await save(deps, resumed, { config, nextAttemptAt: deps.now().toISOString() }, {
      state: "queued", error: null, progress: "Queued", repository: { id: config.repoId, fullName: config.fullName, defaultBranch: config.baseBranch },
    });
  });
  return getCodingWorkspace(deps, userId, input.botId);
}
export async function startCodingTask(deps: CodingDeps, userId: string, raw: CodingStartInput,
  options: { authority?: "owner" | "agent" | "scheduled" } = {}): Promise<CodingTask> {
  const input = CodingStartInputSchema.parse(raw);
  await requireBot(deps, userId, input.botId);
  await requireEntitlement(deps, userId, { kind: "send" });
  return deps.locks.withLock(lockKey(input.botId), async () => {
    const existing = await deps.repos.coding.byNonce(input.botId, input.requestId);
    if (existing) {
      if (existing.userId !== userId || existing.instruction !== input.instruction || existing.data.title !== input.title || existing.data.mode !== input.mode ||
        existing.pullRequestNumber !== (input.pullRequestNumber ?? null)) throw new CodingConflictError();
      return existing.data;
    }
    if (input.mode !== "review" && input.pullRequestNumber !== undefined) throw new CodingWorkflowError("scope");
    const authority = options.authority ?? "owner";
    const configured = await deps.repos.coding.config(input.botId);
    const config = configured?.userId === userId ? configured.data : null;
    const policy = await deps.repos.marketingAutopilot.find(input.botId);
    if (policy?.workPausedAt) throw new CodingWorkflowError("paused");
    if (authority === "scheduled") {
      if (!config?.autopilot.enabled || !config.autopilot.modes.includes(input.mode)) throw new CodingWorkflowError("paused");
      if (await deps.repos.coding.countSince(input.botId, midnight(deps.now()), "scheduled") >= config.autopilot.dailyRunCap) throw new CodingWorkflowError("quota");
    }
    if ((await deps.repos.coding.tasks(input.botId, 100)).filter((row) => !terminal(row.data)).length >= 3) throw new CodingWorkflowError("quota");
    const at = deps.now().toISOString();
    const ready = Boolean(config && deps.connections && deps.runner);
    const row: CodingTaskRecord = {
      userId, clientNonce: input.requestId, instruction: input.instruction, authority, config,
      source: null, handle: null, submissionId: randomUUID(), submittedAt: null,
      pullRequestNumber: input.pullRequestNumber ?? null, deadlineAt: null, cancelRequestedAt: null,
      cleanupPending: false, attempts: 0, deliveryAttempts: 0, approval: null, response: null,
      leaseId: null, leaseUntil: null, nextAttemptAt: ready ? at : null,
      data: { id: randomUUID(), botId: input.botId, title: input.title, mode: input.mode,
        state: ready ? "queued" : "needs_setup", version: 1,
        repository: config ? { id: config.repoId, fullName: config.fullName, defaultBranch: config.baseBranch } : null,
        sourceSha: null, review: null, progress: ready ? "Queued" : "Set up repository access",
        pendingInput: null, result: null, delivery: { status: "none", pullRequest: null },
        error: null, createdAt: at, updatedAt: at },
    };
    await deps.repos.coding.createTask(row);
    await notify(deps, row);
    return row.data;
  });
}
export async function cancelCodingTask(deps: CodingDeps, userId: string, input: CodingVersionInput): Promise<CodingTask> {
  return deps.locks.withLock(lockKey(input.botId), async () => {
    const row = await ownTask(deps, userId, input);
    if (row.data.version !== input.expectedVersion) throw new CodingConflictError();
    if (row.data.state === "cancelled") return row.data;
    return (await save(deps, row, { cancelRequestedAt: deps.now().toISOString(), response: null, approval: null,
      cleanupPending: Boolean(row.handle), nextAttemptAt: deps.now().toISOString() },
      { state: "cancelled", pendingInput: null, progress: "Stopped", delivery: row.data.delivery.status === "delivered" ? row.data.delivery : { status: "none", pullRequest: null } })).data;
  });
}
export async function respondCodingTask(deps: CodingDeps, userId: string, raw: CodingRespondInput): Promise<CodingTask> {
  const input = CodingRespondInputSchema.parse(raw);
  return deps.locks.withLock(lockKey(input.botId), async () => {
    const row = await ownTask(deps, userId, input);
    const pending = row.data.pendingInput;
    if (row.data.version !== input.expectedVersion || row.data.state !== "waiting" || pending?.id !== input.inputId) throw new CodingConflictError();
    if (pending.kind === "permission" ? (!input.decision || input.answers !== undefined) : (!input.answers || input.decision !== undefined || input.answers.length !== pending.questions.length ||
      input.answers.some((answers, index) => answers.length === 0 || (!pending.questions[index]!.multiple && answers.length !== 1)))) throw new CodingWorkflowError("scope");
    return (await save(deps, row, { response: { inputId: input.inputId, ...(input.decision ? { decision: input.decision } : {}), ...(input.answers ? { answers: input.answers } : {}) },
      nextAttemptAt: deps.now().toISOString() }, { progress: "Continuing" })).data;
  });
}
function checksAllowDelivery(result: CodingResult, automatic: boolean): boolean {
  return result.files.length > 0 && !result.checks.some((check) => ["failed", "timed_out"].includes(check.status)) &&
    (!automatic || (result.checks.length > 0 && result.checks.every((check) => check.status === "passed")));
}
export async function openCodingPullRequest(deps: CodingDeps, userId: string, input: CodingVersionInput): Promise<CodingTask> {
  return deps.locks.withLock(lockKey(input.botId), async () => {
    const row = await ownTask(deps, userId, input);
    if (row.data.version !== input.expectedVersion) throw new CodingConflictError();
    if (row.data.delivery.status === "delivered") return row.data;
    if (row.data.state !== "ready" || !row.data.result || row.data.result.kind !== "patch" || !checksAllowDelivery(row.data.result, false)) throw new CodingWorkflowError("verification");
    await authority(deps, row);
    return (await save(deps, row, { approval: { authority: "owner", patchDigest: row.data.result.patchDigest, at: deps.now().toISOString() },
      deliveryAttempts: 0, nextAttemptAt: deps.now().toISOString() }, { delivery: { status: "delivering", pullRequest: null }, error: null })).data;
  });
}

async function authority(deps: CodingDeps, row: CodingTaskRecord): Promise<void> {
  await requireBot(deps, row.userId, row.data.botId);
  await requireEntitlement(deps, row.userId, { kind: "send" });
  const current = await deps.repos.coding.config(row.data.botId);
  if (!row.config || current?.userId !== row.userId || current.data.version !== row.config.version) throw new CodingWorkflowError("stale");
  if ((await deps.repos.marketingAutopilot.find(row.data.botId))?.workPausedAt) throw new CodingWorkflowError("paused");
  if (row.authority === "scheduled" && (!current.data.autopilot.enabled || !current.data.autopilot.modes.includes(row.data.mode))) throw new CodingWorkflowError("paused");
  const connection = await deps.repos.connections.findById(row.data.botId, row.config.connectionId);
  if (!connection || connection.userId !== row.userId || !["connected", "expired"].includes(connection.status) || connection.revokedAt) throw new CodingWorkflowError("connection");
}
function request(row: CodingTaskRecord): CodingRunnerRequest {
  if (!row.source || !row.config) throw new CodingWorkflowError("source");
  return { taskId: row.data.id, mode: row.data.mode, source: row.source, config: row.config };
}
function validateSource(source: CodingSource, row: CodingTaskRecord): CodingSource {
  try { source = parseCodingSource(source); } catch { throw new CodingWorkflowError("source"); }
  if (row.data.mode === "review") {
    if (!source.review || source.review.number !== row.pullRequestNumber || source.sourceSha !== source.review.headSha) throw new CodingWorkflowError("source");
  } else if (source.review) throw new CodingWorkflowError("source");
  return source;
}
const reason = (error: unknown): NonNullable<CodingTask["error"]> => error instanceof CodingWorkflowError ? (error.reason === "missing" ? "scope" : error.reason)
  : deliveryReasonOf(error) === "auth" ? "connection" : "runtime";

/** One bounded operation. Its persisted lease and checkpoints survive either queue restarting. */
export async function advanceCodingTask(deps: CodingDeps, input: CodingTaskInput): Promise<void> {
  const claimed = await deps.locks.withLock(lockKey(input.botId), async () => {
    const row = await deps.repos.coding.task(input.botId, input.taskId);
    if (!row || !row.nextAttemptAt || new Date(row.nextAttemptAt) > deps.now() || (row.leaseUntil && new Date(row.leaseUntil) > deps.now())) return null;
    return save(deps, row, { leaseId: randomUUID(), leaseUntil: plus(deps, LEASE_MS) });
  });
  if (!claimed) return;
  let patch: Partial<CodingTaskRecord> = {};
  let data: Partial<CodingTask> = {};
  try {
    const row = claimed;
    if (row.cancelRequestedAt || (terminal(row.data) && row.cleanupPending)) {
      if (row.handle) {
        if (!deps.runner) throw new CodingWorkflowError("runtime");
        // A broken agent endpoint must not prevent supervisor teardown.
        try { if (row.data.state !== "ready") await deps.runner.cancel(row.handle); } catch {}
        await deps.runner.close(row.handle);
      }
      patch = { handle: null, cleanupPending: false, nextAttemptAt: row.approval && row.data.state === "ready" ? deps.now().toISOString() : null };
    } else {
      await authority(deps, row);
      if (row.deadlineAt && new Date(row.deadlineAt) <= deps.now() && !terminal(row.data)) throw new CodingWorkflowError("timeout");
      if (!deps.runner) throw new CodingWorkflowError("runtime");
      const config = row.config!;
      if (row.data.state === "queued") {
        const source = validateSource(await providerCall(deps, row.userId, row.data.botId, config.connectionId,
          (provider, connection) => provider.source({ connection, repoId: config.repoId, baseBranch: config.baseBranch,
            ...(row.pullRequestNumber ? { pullRequestNumber: row.pullRequestNumber } : {}) })), row);
        patch = { source, deadlineAt: plus(deps, config.maxDurationMinutes * 60_000) };
        data = { state: "starting", sourceSha: source.sourceSha, review: source.review, progress: "Preparing workspace" };
      } else if (row.data.state === "starting" && !row.handle) {
        patch = { handle: await deps.runner.open(request(row)), cleanupPending: true };
      } else if (["starting", "running", "waiting"].includes(row.data.state) && row.handle) {
        const snapshot = await deps.runner.inspect(row.handle, row.submissionId);
        if (snapshot.state === "unknown") throw new CodingWorkflowError("submission_unknown");
        if (snapshot.state === "not_submitted") {
          // Save intent before sending. Recovery inspects this same session and submission id.
          await deps.locks.withLock(lockKey(input.botId), async () => {
            const current = await deps.repos.coding.task(input.botId, input.taskId);
            if (!current || current.leaseId !== row.leaseId || current.cancelRequestedAt) throw new CodingWorkflowError("paused");
            await save(deps, current, { submittedAt: current.submittedAt ?? deps.now().toISOString() });
          });
          await authority(deps, row);
          await deps.runner.submit(row.handle, { taskId: row.data.id, submissionId: row.submissionId, instruction: row.instruction });
          data = { state: "running", progress: "Working", pendingInput: null };
        } else if (snapshot.state === "completed") {
          data = { state: "verifying", pendingInput: null, progress: "Collecting changes" };
        } else if (snapshot.state === "cancelled" || snapshot.state === "failed") {
          throw new CodingWorkflowError("runtime");
        } else if (snapshot.state === "waiting") {
          if (!snapshot.pendingInput) throw new CodingWorkflowError("scope");
          if (row.response?.inputId === snapshot.pendingInput.id) {
            await deps.runner.respond(row.handle, row.response);
            patch = { response: null };
            data = { state: "running", pendingInput: null, progress: "Working" };
          } else data = { state: "waiting", pendingInput: snapshot.pendingInput, progress: "Needs your response" };
        } else { patch = { response: null }; data = { state: "running", pendingInput: null, progress: "Working" }; }
      } else if (row.data.state === "verifying" && row.handle) {
        if (!row.data.result) {
          const collected = await deps.runner.collect(row.handle, request(row));
          let result: CodingResult;
          try { result = validateCodingResult(collected, row.source!, config, row.data.mode); }
          catch { throw new CodingWorkflowError("verification"); }
          data = { result: { ...result, checks: [] }, progress: "Running checks" };
        } else {
          const verification = await deps.runner.verify(row.handle, request(row), row.data.result);
          if (verification.state === "completed") {
            let checks: CodingResult["checks"];
            try { checks = verification.checks.map((check) => CodingCheckSchema.parse(check)); }
            catch { throw new CodingWorkflowError("verification"); }
            if (checks.some((check) => check.patchDigest !== row.data.result!.patchDigest ||
              (check.status === "passed" && check.exitCode !== 0) ||
              (check.status === "failed" && (check.exitCode === null || check.exitCode === 0))) ||
              (config.verificationCommands.length > 0 && (checks.length !== config.verificationCommands.length ||
                checks.some((check, index) => check.command !== config.verificationCommands[index])))) throw new CodingWorkflowError("verification");
            const result: CodingResult = { ...row.data.result, checks: config.verificationCommands.length === 0 ? [{
              id: "not-configured", command: "", status: "not_run", exitCode: null, durationMs: 0, output: "", patchDigest: row.data.result.patchDigest,
            }] : checks };
            await providerCall(deps, row.userId, row.data.botId, config.connectionId, (provider, connection) =>
              provider.assertCurrent({ connection, repoId: config.repoId, baseBranch: config.baseBranch, source: row.source! }));
            const auto = row.authority !== "owner" && config.autopilot.enabled && config.autopilot.autoDraftPr &&
              config.autopilot.modes.includes(row.data.mode) && result.kind === "patch" && checksAllowDelivery(result, true);
            patch = { approval: auto ? { authority: "autopilot", patchDigest: result.patchDigest, at: deps.now().toISOString() } : null };
            data = { state: "ready", result, progress: "Ready", error: result.checks.some((check) => ["failed", "timed_out"].includes(check.status)) ? "verification" : null,
              delivery: { status: result.kind === "patch" && result.files.length > 0 ? auto ? "delivering" : "awaiting_approval" : "none", pullRequest: null } };
          }
        }
      } else if (row.data.state === "ready" && row.approval && row.data.delivery.status !== "delivered") {
        if (!row.data.result || !row.source || row.data.result.patchDigest !== row.approval.patchDigest || row.data.result.patchDigest !== codingPatchDigest(row.data.result.files)) throw new CodingWorkflowError("verification");
        if (row.approval.authority === "autopilot" && (!config.autopilot.enabled || !config.autopilot.autoDraftPr || !config.autopilot.modes.includes(row.data.mode) || !checksAllowDelivery(row.data.result, true))) throw new CodingWorkflowError("paused");
        if (row.deliveryAttempts >= RETRIES_MAX) throw new CodingWorkflowError("delivery");
        // Reserve a delivery attempt before its external write; the adapter reconciles exact bytes.
        await deps.locks.withLock(lockKey(input.botId), async () => {
          const current = await deps.repos.coding.task(input.botId, input.taskId);
          if (!current || current.leaseId !== row.leaseId || current.cancelRequestedAt) throw new CodingWorkflowError("paused");
          await save(deps, current, { deliveryAttempts: current.deliveryAttempts + 1 });
        });
        const receipt = await providerCall(deps, row.userId, row.data.botId, config.connectionId, async (provider, connection) => {
          // Token refresh may have waited behind another request. Check authority again at delivery.
          const current = await deps.repos.coding.task(input.botId, input.taskId);
          if (!current || current.leaseId !== row.leaseId || current.cancelRequestedAt) throw new CodingWorkflowError("paused");
          await authority(deps, current);
          return provider.deliver({
            connection, repoId: config.repoId, baseBranch: config.baseBranch, sourceSha: row.source!.sourceSha,
            taskId: row.data.id, title: row.data.title, summary: row.data.result!.summary, files: row.data.result!.files, patchDigest: row.approval!.patchDigest,
          });
        });
        data = { delivery: { status: "delivered", pullRequest: receipt }, error: null };
        patch = { nextAttemptAt: null };
      } else patch = { nextAttemptAt: null };
    }
    await finish(deps, claimed, { ...patch, attempts: 0 }, data);
  } catch (error) {
    if (error instanceof CodingConflictError) return;
    const why = reason(error);
    const permanent = ["connection", "source", "scope", "stale", "paused", "timeout", "verification", "submission_unknown"].includes(why);
    const attempts = claimed.attempts + 1;
    const failing = permanent || attempts >= RETRIES_MAX;
    if (terminal(claimed.data) && claimed.cleanupPending) {
      // Keep the handle for operator recovery, but do not spin indefinitely after teardown fails.
      await finish(deps, claimed, { attempts, nextAttemptAt: attempts >= RETRIES_MAX ? null : plus(deps, 30_000 * attempts) },
        attempts >= RETRIES_MAX ? { error: claimed.data.error ?? "runtime", progress: "Workspace cleanup needs attention" } : {});
    } else if (claimed.data.state === "ready") {
      await finish(deps, claimed, { attempts, ...(failing ? { approval: null, nextAttemptAt: null } : { nextAttemptAt: plus(deps, 30_000 * attempts) }) },
        { delivery: { status: "failed", pullRequest: null }, error: why });
    } else {
      await finish(deps, claimed, { ...patch, attempts: failing ? 0 : attempts, ...(failing ? { cleanupPending: Boolean(patch.handle ?? claimed.handle), nextAttemptAt: (patch.handle ?? claimed.handle) ? deps.now().toISOString() : null } : { nextAttemptAt: plus(deps, 30_000 * attempts) }) },
        failing ? { state: "failed", pendingInput: null, error: why, progress: "Needs attention" } : {});
    }
  }
}

async function finish(deps: CodingDeps, claimed: CodingTaskRecord, patch: Partial<CodingTaskRecord>, data: Partial<CodingTask>): Promise<void> {
  await deps.locks.withLock(lockKey(claimed.data.botId), async () => {
    const current = await deps.repos.coding.task(claimed.data.botId, claimed.data.id);
    if (!current || current.leaseId !== claimed.leaseId) return;
    const cancelled = current.cancelRequestedAt !== null;
    const next = { ...patch, leaseId: null, leaseUntil: null };
    if (cancelled && !claimed.cancelRequestedAt) {
      // An open call may return after cancellation; keep its handle until cleanup succeeds.
      next.cleanupPending = Boolean(patch.handle ?? current.handle);
      next.nextAttemptAt = next.cleanupPending ? deps.now().toISOString() : null;
      next.approval = null;
    } else if (!("nextAttemptAt" in next)) next.nextAttemptAt = plus(deps, POLL_MS);
    await save(deps, current, next, cancelled ? {
      state: "cancelled", pendingInput: null, progress: "Stopped",
      // A stop cannot undo a provider write already accepted. Keep its receipt visible.
      ...(data.delivery?.status === "delivered" ? { delivery: data.delivery } : {}),
    } : data);
  });
}
