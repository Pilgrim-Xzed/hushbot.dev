import type { CodingConfigureInput, CodingResult, CodingStartInput } from "@hush/contracts";
import { describe, expect, it, vi } from "vitest";
import { codingPatchDigest } from "./coding-evidence.js";
import { CodingConflictError } from "./coding-repo.js";
import type { CodingRunner, CodingSource } from "./coding-runner.js";
import type { CodingDeps } from "./coding.js";
import {
  advanceCodingTask, cancelCodingTask, configureCoding, getCodingTask, getCodingWorkspace,
  openCodingPullRequest, respondCodingTask, startCodingTask,
} from "./coding.js";
import { DeliveryError } from "./errors.js";
import type { CodingRepoProvider } from "./integrations/coding-repo-provider.js";
import { createProviderRegistry } from "./integrations/registry.js";
import { createTestRepoProvider } from "./integrations/test-support.js";
import { encodeConnectionToken } from "./integrations/token-blob.js";
import { dueCodingJobs } from "./jobs.js";
import { createBotLocks } from "./locks.js";
import { createMemoryRepos } from "./memory.js";
import { createMemoryVault } from "./secret-vault.js";

const source: CodingSource = {
  sourceSha: "a".repeat(40), files: [{ path: "src/sum.ts", content: "export const sum = (a, b) => a - b;", mode: "100644" }],
  review: null, reviewFiles: [], limitations: [],
};
const files: CodingResult["files"] = [{ path: "src/sum.ts", before: source.files[0]!.content, after: "export const sum = (a, b) => a + b;", mode: "100644" }];
const patch: CodingResult = { kind: "patch", summary: "Correct addition.", files, checks: [], findings: [], patchDigest: codingPatchDigest(files), limitations: [] };
async function fixture(configured = true) {
  const repos = createMemoryRepos(), vault = createMemoryVault(), locks = createBotLocks();
  let at = new Date("2026-10-13T12:00:00.000Z");
  const now = () => at;
  await repos.bots.create({ id: "bot", userId: "owner", name: "Coder", description: "", character: "hush", createdAt: now() });
  await repos.teams.create({ id: "team", ownerId: "owner", name: "Example", createdAt: now() });
  await repos.subscriptions.save({ teamId: "team", planId: "restricted", term: "month", provider: "fake", currentPeriodEnd: new Date("2027-01-01T00:00:00Z"), createdAt: now(), updatedAt: now() });
  const secret = await vault.put(encodeConnectionToken({ accessToken: "fictional-token" }), "connection");
  await repos.connections.create({ id: "connection", botId: "bot", userId: "owner", provider: "fake", kind: "token", status: "connected", scopes: [], secretId: secret.id, destinations: [], lastVerifiedAt: now(), revokedAt: null, version: 1, createdAt: now(), updatedAt: now() });
  const provider = {
    listRepositories: vi.fn<CodingRepoProvider["listRepositories"]>(async () => [{ id: "1", fullName: "example/project", defaultBranch: "main" }]),
    source: vi.fn<CodingRepoProvider["source"]>(async ({ pullRequestNumber }) => ({ ...source, ...(pullRequestNumber ? { review: { number: pullRequestNumber, baseSha: "b".repeat(40), headSha: source.sourceSha, mergeBaseSha: "c".repeat(40) }, reviewFiles: [{ path: source.files[0]!.path, before: "old", after: source.files[0]!.content }] } : {}) })),
    assertCurrent: vi.fn<CodingRepoProvider["assertCurrent"]>(async () => {}),
    deliver: vi.fn<CodingRepoProvider["deliver"]>(async () => ({ number: 1, url: "https://github.com/example/project/pull/1", headSha: "d".repeat(40) })),
  };
  let submitted = false;
  const runner = {
    open: vi.fn<CodingRunner["open"]>(async () => ({ workspaceId: "workspace", sessionId: "session" })),
    submit: vi.fn<CodingRunner["submit"]>(async () => { submitted = true; }),
    inspect: vi.fn<CodingRunner["inspect"]>(async () => ({ state: submitted ? "completed" : "not_submitted", progress: "", pendingInput: null })),
    respond: vi.fn<CodingRunner["respond"]>(async () => {}), cancel: vi.fn<CodingRunner["cancel"]>(async () => {}), close: vi.fn<CodingRunner["close"]>(async () => {}),
    collect: vi.fn<CodingRunner["collect"]>(async (_handle, request) => request.mode === "review" ? { ...patch, kind: "review", files: [], patchDigest: codingPatchDigest([]), findings: [{ id: "finding", severity: "high", path: "src/sum.ts", line: 1, side: "head", title: "Subtracts instead of adding", body: "sum(2, 1) returns 1, expected 3." }] } : patch),
    verify: vi.fn<CodingRunner["verify"]>(async (_handle, request, result) => ({ state: "completed", checks: request.config.verificationCommands.map((command, index) => ({ id: String(index), command, status: "passed", exitCode: 0, durationMs: 12, output: "1 check passed", patchDigest: result.patchDigest })) })),
  };
  const legacy = createTestRepoProvider({ vault, now });
  const queue = { enqueue: vi.fn(async () => {}) };
  const deps: CodingDeps = { repos, now, locks, runner, queue, onChanged: vi.fn(), connections: { repos, now, locks, vault, providers: createProviderRegistry({ repo: { fake: { ...legacy, coding: provider } } }) } };
  const setup: CodingConfigureInput = { botId: "bot", connectionId: "connection", repoId: "1", baseBranch: "main", workingDirectory: "", allowedPaths: ["src"], verificationCommands: ["pnpm test"], maxDurationMinutes: 10, maxSteps: 20, autopilot: { enabled: false, modes: ["review", "fix"], autoDraftPr: false, dailyRunCap: 1 }, expectedVersion: null };
  if (configured) await configureCoding(deps, "owner", setup);
  const start = (over: Partial<CodingStartInput> = {}, authority: "owner" | "agent" | "scheduled" = "owner") => startCodingTask(deps, "owner", { botId: "bot", requestId: "request", title: "Fix addition", instruction: "Correct the failing sum test.", mode: "fix", ...over }, { authority });
  const read = (id: string) => getCodingTask(deps, "owner", { botId: "bot", taskId: id });
  const tick = async (id: string, count = 1) => { for (let step = 0; step < count; step++) { at = new Date(at.getTime() + 5_000); await advanceCodingTask(deps, { botId: "bot", taskId: id }); } return read(id); };
  const clock = (ms: number) => { at = new Date(at.getTime() + ms); };
  return { repos, deps, runner, provider, setup, start, read, tick, clock, queue, now };
}

it("resumes the original setup request once, with mode-appropriate repository access", async () => {
  const t = await fixture(false);
  const task = await t.start();
  expect(task.state).toBe("needs_setup");
  expect(t.runner.open).not.toHaveBeenCalled();
  await configureCoding(t.deps, "owner", { ...t.setup, resumeTaskId: task.id });
  expect(t.provider.listRepositories).toHaveBeenLastCalledWith(expect.anything(), "write");
  expect((await t.read(task.id)).state).toBe("queued");
  expect((await getCodingWorkspace(t.deps, "owner", "bot")).tasks).toHaveLength(1);
  await expect(configureCoding(t.deps, "owner", { ...t.setup, expectedVersion: 1, resumeTaskId: task.id })).rejects.toThrow(CodingConflictError);
  await t.tick(task.id, 3);
  expect(t.runner.submit).toHaveBeenCalledTimes(1);
});

it("uses read access for a review and never delivers its findings as a patch", async () => {
  const t = await fixture(false);
  const task = await t.start({ mode: "review", pullRequestNumber: 42 });
  await configureCoding(t.deps, "owner", { ...t.setup, resumeTaskId: task.id });
  expect(t.provider.listRepositories).toHaveBeenLastCalledWith(expect.anything(), "read");
  const result = await t.tick(task.id, 7);
  expect(result.state).toBe("ready");
  expect(result.review).toMatchObject({ number: 42, headSha: source.sourceSha });
  expect(result.result?.findings).toHaveLength(1);
  expect(result.delivery.status).toBe("none");
  expect(t.provider.deliver).not.toHaveBeenCalled();
  expect(t.runner.close).toHaveBeenCalledTimes(1);
});

it("persists collected bytes before teardown and delivers the saved exact patch without recoding", async () => {
  const t = await fixture();
  const task = await t.start();
  const ready = await t.tick(task.id, 6);
  expect(ready.state).toBe("ready");
  expect(ready.result?.checks[0]).toMatchObject({ status: "passed", exitCode: 0, patchDigest: patch.patchDigest });
  expect(t.runner.close).not.toHaveBeenCalled();
  t.runner.close.mockImplementationOnce(async () => { expect((await t.read(task.id)).result?.files).toEqual(files); });
  await t.tick(task.id);
  const current = await t.read(task.id);
  await openCodingPullRequest(t.deps, "owner", { botId: "bot", taskId: task.id, expectedVersion: current.version });
  const delivered = await t.tick(task.id);
  expect(delivered.delivery.status).toBe("delivered");
  expect(t.provider.deliver).toHaveBeenCalledWith(expect.objectContaining({ files, patchDigest: patch.patchDigest, taskId: task.id, sourceSha: source.sourceSha }));
  expect(t.runner.submit).toHaveBeenCalledTimes(1);
  expect(t.runner.collect).toHaveBeenCalledTimes(1);
  expect((await t.repos.coding.task("bot", task.id))?.nextAttemptAt).toBeNull();
});

it("reconciles a lost submit response against the saved session without submitting twice", async () => {
  const t = await fixture();
  t.runner.submit.mockImplementationOnce(async () => {
    t.runner.inspect.mockResolvedValue({ state: "completed", progress: "", pendingInput: null });
    throw new Error("response dropped");
  });
  const task = await t.start();
  await t.tick(task.id, 3);
  t.clock(30_000);
  await t.tick(task.id, 5);
  expect((await t.read(task.id)).state).toBe("ready");
  expect(t.runner.submit).toHaveBeenCalledTimes(1);
  expect(t.runner.open).toHaveBeenCalledTimes(1);
});

it("stops rather than blindly resubmitting an unknown acceptance", async () => {
  const t = await fixture();
  t.runner.inspect.mockResolvedValue({ state: "unknown", progress: "", pendingInput: null });
  const task = await t.start();
  const failed = await t.tick(task.id, 4);
  expect(failed).toMatchObject({ state: "failed", error: "submission_unknown" });
  expect(t.runner.submit).not.toHaveBeenCalled();
  expect(t.runner.cancel).toHaveBeenCalledTimes(1);
});

it("uses a persisted lease to suppress concurrent advances and recover after its expiry", async () => {
  const t = await fixture();
  const task = await t.start();
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => { release = resolve; });
  t.provider.source.mockImplementationOnce(async () => { await blocked; return source; });
  const first = advanceCodingTask(t.deps, { botId: "bot", taskId: task.id });
  await vi.waitFor(() => expect(t.provider.source).toHaveBeenCalledTimes(1));
  await advanceCodingTask({ ...t.deps, locks: createBotLocks() }, { botId: "bot", taskId: task.id });
  expect(t.provider.source).toHaveBeenCalledTimes(1);
  release(); await first;
  const row = (await t.repos.coding.task("bot", task.id))!;
  await t.repos.coding.updateTask({ ...row, leaseId: "dead-worker", leaseUntil: new Date(t.now().getTime() + 120_000).toISOString(), data: { ...row.data, version: row.data.version + 1 } }, row.data.version);
  expect(await dueCodingJobs({ ...t.deps, coding: t.deps })).toEqual([]);
  t.clock(120_001);
  expect(await dueCodingJobs({ ...t.deps, coding: t.deps })).toEqual([{ name: "coding.advance", payload: { botId: "bot", itemId: task.id } }]);
  await t.tick(task.id);
  expect(t.runner.open).toHaveBeenCalledTimes(1);
});

it("keeps a late-opened handle after cancellation until cleanup succeeds", async () => {
  const t = await fixture();
  const task = await t.start();
  await t.tick(task.id);
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => { release = resolve; });
  t.runner.open.mockImplementationOnce(async () => { await blocked; return { workspaceId: "late-workspace", sessionId: "late-session" }; });
  const work = t.tick(task.id);
  await vi.waitFor(() => expect(t.runner.open).toHaveBeenCalledTimes(1));
  const active = await t.read(task.id);
  await cancelCodingTask(t.deps, "owner", { botId: "bot", taskId: task.id, expectedVersion: active.version });
  release(); await work;
  expect((await t.repos.coding.task("bot", task.id))?.handle?.workspaceId).toBe("late-workspace");
  t.runner.cancel.mockRejectedValueOnce(new Error("agent endpoint unavailable"));
  await t.tick(task.id);
  expect(t.runner.close).toHaveBeenCalledWith({ workspaceId: "late-workspace", sessionId: "late-session" });
  expect((await t.repos.coding.task("bot", task.id))?.cleanupPending).toBe(false);
  expect(t.runner.submit).not.toHaveBeenCalled();
});

it("bounds teardown retries and retains a handle for recovery", async () => {
  const t = await fixture();
  const task = await t.start();
  await t.tick(task.id, 2);
  t.runner.close.mockRejectedValue(new Error("unavailable"));
  const row = await t.read(task.id);
  await cancelCodingTask(t.deps, "owner", { botId: "bot", taskId: task.id, expectedVersion: row.version });
  for (let retry = 0; retry < 5; retry++) { t.clock(300_000); await t.tick(task.id); }
  expect(t.runner.close).toHaveBeenCalledTimes(3);
  expect(await t.repos.coding.task("bot", task.id)).toMatchObject({ cleanupPending: true, nextAttemptAt: null, handle: { workspaceId: "workspace" } });
});

it.each(["wrong-before", "wrong-digest", "outside-scope", "invalid-finding"])("rejects %s evidence before any delivery", async (failure) => {
  const t = await fixture();
  const result = structuredClone(patch);
  if (failure === "wrong-before") result.files[0]!.before = "invented source";
  if (failure === "wrong-digest") result.patchDigest = "0".repeat(64);
  if (failure === "outside-scope") result.files[0]!.path = "other/sum.ts";
  if (failure === "invalid-finding") result.findings = [{ id: "bad", title: "Bad", body: "Bad", severity: "high", path: "src/sum.ts", line: 100, side: "head" }];
  t.runner.collect.mockResolvedValue(result);
  const task = await t.start();
  expect(await t.tick(task.id, 6)).toMatchObject({ state: "failed", error: "verification" });
  expect(t.runner.verify).not.toHaveBeenCalled();
  expect(t.provider.deliver).not.toHaveBeenCalled();
});

it("discards model-supplied check claims and refuses a mismatched independent verification digest", async () => {
  const t = await fixture();
  t.runner.collect.mockResolvedValue({ ...patch, checks: [{ id: "invented", command: "pnpm test", status: "passed", exitCode: 0, durationMs: 0, output: "", patchDigest: patch.patchDigest }] });
  t.runner.verify.mockImplementation(async (_handle, _request, result) => {
    expect(result.checks).toEqual([]);
    return { state: "completed", checks: [{ id: "actual", command: "pnpm test", status: "passed", exitCode: 0, durationMs: 1, output: "", patchDigest: "0".repeat(64) }] };
  });
  const task = await t.start();
  expect(await t.tick(task.id, 7)).toMatchObject({ state: "failed", error: "verification" });
  expect(t.provider.deliver).not.toHaveBeenCalled();
});

it("waits for a specific owner answer during autopilot and resumes without expanding authority", async () => {
  const t = await fixture(false);
  await configureCoding(t.deps, "owner", { ...t.setup, autopilot: { ...t.setup.autopilot, enabled: true } });
  const task = await t.start({}, "scheduled");
  await t.tick(task.id, 3);
  t.runner.inspect.mockResolvedValue({ state: "waiting", progress: "", pendingInput: { kind: "question", id: "question", questions: [{ question: "Which format?", options: [{ label: "JSON", description: "Structured" }], multiple: false }] } });
  const waiting = await t.tick(task.id);
  expect(waiting.state).toBe("waiting");
  await expect(respondCodingTask(t.deps, "owner", { botId: "bot", taskId: task.id, expectedVersion: waiting.version, inputId: "wrong", answers: [["JSON"]] })).rejects.toThrow(CodingConflictError);
  await respondCodingTask(t.deps, "owner", { botId: "bot", taskId: task.id, expectedVersion: waiting.version, inputId: "question", answers: [["JSON"]] });
  expect((await t.tick(task.id)).state).toBe("running");
  expect(t.runner.respond).toHaveBeenCalledWith(expect.anything(), { inputId: "question", answers: [["JSON"]] });
  expect((await t.repos.coding.task("bot", task.id))?.authority).toBe("scheduled");
});

it("rechecks scope changes and revoked access before continued execution", async () => {
  const t = await fixture();
  const task = await t.start();
  await t.tick(task.id, 2);
  await configureCoding(t.deps, "owner", { ...t.setup, expectedVersion: 1, allowedPaths: ["docs"] });
  expect(await t.tick(task.id)).toMatchObject({ state: "failed", error: "stale" });
  expect(t.runner.submit).not.toHaveBeenCalled();
});

it("automatically delivers verified patches only within enabled mode and daily cap", async () => {
  const t = await fixture(false);
  await configureCoding(t.deps, "owner", { ...t.setup, autopilot: { ...t.setup.autopilot, enabled: true, modes: ["fix"], autoDraftPr: true } });
  const task = await t.start({}, "scheduled");
  await expect(t.start({ requestId: "another" }, "scheduled")).rejects.toMatchObject({ reason: "quota" });
  await expect(t.start({ requestId: "review", mode: "review", pullRequestNumber: 1 }, "scheduled")).rejects.toMatchObject({ reason: "paused" });
  expect((await t.tick(task.id, 8)).delivery.status).toBe("delivered");
  expect(t.provider.deliver).toHaveBeenCalledTimes(1);
});

it("retains a saved result through a delivery outage and retries without recoding", async () => {
  const t = await fixture(false);
  await configureCoding(t.deps, "owner", { ...t.setup, autopilot: { ...t.setup.autopilot, enabled: true, autoDraftPr: true } });
  t.provider.deliver.mockRejectedValueOnce(new DeliveryError("network"));
  const task = await t.start({}, "scheduled");
  expect((await t.tick(task.id, 8)).delivery.status).toBe("failed");
  t.clock(30_000);
  expect((await t.tick(task.id)).delivery.status).toBe("delivered");
  expect(t.runner.submit).toHaveBeenCalledTimes(1);
  expect(t.runner.collect).toHaveBeenCalledTimes(1);
});

it("enforces owner boundaries and nonce identity while notifications contain only identifiers", async () => {
  const t = await fixture();
  const task = await t.start();
  expect((await t.start()).id).toBe(task.id);
  await expect(t.start({ instruction: "Different work" })).rejects.toThrow(CodingConflictError);
  await expect(getCodingTask(t.deps, "other", { botId: "bot", taskId: task.id })).rejects.toThrow();
  expect(t.queue.enqueue).toHaveBeenCalledWith("coding.advance", { botId: "bot", itemId: task.id }, expect.any(Date));
  expect(t.deps.onChanged).toHaveBeenCalledWith("bot", task.id, 1);
});
