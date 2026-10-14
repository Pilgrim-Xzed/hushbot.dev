import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { CodingRunnerRequest } from "@hush/core";
import { codingPatchDigest } from "@hush/core";
import type { CodingRuntime } from "./opencode-coding-runner.js";
import { createOpenCodeCodingRunner, OPENCODE_CODING_VERSION } from "./opencode-coding-runner.js";
import { createFakeCodingRunner } from "./fake-coding-runner.js";

function request(mode: CodingRunnerRequest["mode"] = "fix"): CodingRunnerRequest {
  return { taskId: "task", mode, source: { sourceSha: "a".repeat(40), files: [{ path: "src/sum.ts", content: "export const sum = (a, b) => a - b;", mode: "100644" }], review: null, reviewFiles: [], limitations: [] },
    config: { botId: "bot", connectionId: "connection", repoId: "1", fullName: "example/repo", baseBranch: "main", workingDirectory: "", allowedPaths: ["src"],
      verificationCommands: ["node --test"], maxDurationMinutes: 10, maxSteps: 20, autopilot: { enabled: false, modes: ["fix", "review"], autoDraftPr: false, dailyRunCap: 1 },
      version: 1, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" } };
}
const parentID = `msg_${createHash("sha256").update("submission").digest("hex").slice(0, 26)}`;
function fixture() {
  const calls: { path: string; body: Record<string, unknown> | undefined }[] = [];
  const state = { version: OPENCODE_CODING_VERSION, history: [] as Record<string, unknown>[], status: {} as Record<string, unknown>, permissions: [] as unknown[], questions: [] as unknown[], lostSubmit: false };
  const runtime: CodingRuntime = { open: vi.fn(async () => "workspace"), connect: vi.fn(async () => ({ baseUrl: "https://engine.example.test", headers: { authorization: "Basic fake" } })),
    snapshot: vi.fn(async () => [{ path: "src/sum.ts", content: "export const sum = (a, b) => a + b;", mode: "100644" as const }]), verify: vi.fn(async () => ({ state: "completed" as const, checks: [] })), close: vi.fn(async () => {}) };
  const fetcher = vi.fn<typeof fetch>(async (input, init) => {
    const path = new URL(String(input)).pathname;
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
    calls.push({ path, body });
    expect(init?.headers).toMatchObject({ authorization: "Basic fake" });
    expect(init?.redirect).toBe("error");
    if (path === "/global/health") return Response.json({ healthy: true, version: state.version });
    if (path === "/session") return Response.json(body ? { id: "session" } : []);
    if (path === "/session/session/message") return Response.json(state.history);
    if (path === "/session/status") return Response.json(state.status);
    if (path === "/permission") return Response.json(state.permissions);
    if (path === "/question") return Response.json(state.questions);
    if (path.endsWith("/prompt_async")) {
      state.history.push({ info: { id: body!.messageID, role: "user" }, parts: [] });
      if (state.lostSubmit) throw new Error("transport lost");
      return new Response(null, { status: 204 });
    }
    return Response.json(true);
  });
  return { runner: createOpenCodeCodingRunner({ runtime, fetch: fetcher }), runtime, state, calls, fetcher };
}
const handle = { workspaceId: "workspace", sessionId: "session" };
const submit = { taskId: "task", submissionId: "submission", instruction: "Fix addition" };
function final(report: unknown = { summary: "Fixed addition.", findings: [], limitations: [] }, info: Record<string, unknown> = {}) {
  return { info: { id: "assistant", role: "assistant", parentID, time: { completed: 1 }, finish: "stop", ...info }, parts: [{ type: "reasoning", text: "not user output" }, { type: "text", text: JSON.stringify(report) }] };
}

describe("native OpenCode coding runner", () => {
  it("pins version and refuses an incompatible process", async () => {
    const t = fixture(); t.state.version = "1.0.0";
    await expect(t.runner.open(request())).rejects.toThrow("unavailable");
    expect(t.runtime.close).toHaveBeenCalledWith("workspace");
  });
  it("correlates persisted turns after lost submission without resending or native format", async () => {
    const t = fixture(); t.state.lostSubmit = true;
    await expect(t.runner.submit(handle, submit)).rejects.toThrow();
    await t.runner.submit(handle, submit);
    expect(t.calls.filter((call) => call.path.endsWith("prompt_async"))).toHaveLength(1);
    const prompt = t.calls.find((call) => call.path.endsWith("prompt_async"))!.body!;
    expect(prompt).not.toHaveProperty("format"); expect(prompt).not.toHaveProperty("tools");
  });
  it("does not treat idle, completed tool steps or an unrelated response as completion", async () => {
    const t = fixture(); await t.runner.submit(handle, submit);
    t.state.history.push(final(undefined, { finish: "tool-calls" }), final(undefined, { parentID: "other" }));
    expect((await t.runner.inspect(handle, "submission")).state).toBe("unknown");
    t.state.history.push(final());
    t.state.status.session = { type: "busy" };
    expect((await t.runner.inspect(handle, "submission")).state).toBe("running");
    delete t.state.status.session;
    expect((await t.runner.inspect(handle, "submission")).state).toBe("completed");
  });
  it("rejects truncation and reports native errors", async () => {
    const t = fixture(); await t.runner.submit(handle, submit);
    t.state.history.push(final(undefined, { finish: "length" }));
    expect((await t.runner.inspect(handle, "submission")).state).toBe("failed");
    await expect(t.runner.collect(handle, request())).rejects.toThrow("incomplete");
  });
  it("surfaces questions and replies once only to current session permissions", async () => {
    const t = fixture(); await t.runner.submit(handle, submit);
    t.state.permissions = [{ id: "permission", sessionID: "session", permission: "edit", patterns: ["src/sum.ts"] }];
    expect((await t.runner.inspect(handle, "submission")).pendingInput?.kind).toBe("permission");
    await t.runner.respond(handle, { inputId: "permission", decision: "once" });
    expect(t.calls.at(-1)).toEqual({ path: "/permission/permission/reply", body: { reply: "once" } });
    await expect(t.runner.respond(handle, { inputId: "stale", decision: "once" })).rejects.toThrow("expired");
    t.state.permissions = [];
    t.state.questions = [{ id: "question", sessionID: "session", questions: [{ question: "Which format?", options: [{ label: "JSON", description: "Structured" }] }] }];
    await t.runner.respond(handle, { inputId: "question", answers: [["JSON"]] });
    expect(t.calls.at(-1)?.body).toEqual({ answers: [["JSON"]] });
  });
  it("collects actual files and never accepts model-reported patches or checks", async () => {
    const t = fixture(); await t.runner.submit(handle, submit);
    t.state.history.push(final({ summary: "Fixed.", findings: [], limitations: [], checks: [{ status: "passed" }], files: [] }));
    const result = await t.runner.collect(handle, request());
    expect(result.files).toHaveLength(1); expect(result.files[0]?.after).toContain("a + b");
    expect(result.checks).toEqual([]); expect(result.patchDigest).toBe(codingPatchDigest(result.files));
    expect(JSON.stringify(result)).not.toContain("not user output");
  });
  it("rejects actual out-of-scope changes and mutations from a read-only review", async () => {
    const t = fixture(); await t.runner.submit(handle, submit); t.state.history.push(final());
    await expect(t.runner.collect(handle, request("review"))).rejects.toThrow("Invalid coding result");
    const scoped = request(); scoped.config.allowedPaths = ["docs"];
    await expect(t.runner.collect(handle, scoped)).rejects.toThrow("scope");
  });
  it("supports meaningful findings without write authority", async () => {
    const t = fixture(); const req = request("review");
    vi.mocked(t.runtime.snapshot).mockResolvedValue(req.source.files);
    await t.runner.submit(handle, submit);
    t.state.history.push(final({ summary: "Addition subtracts.", findings: [{ id: "one", title: "Wrong operator", body: "sum(2, 1) returns 1.", severity: "high", path: "src/sum.ts", line: 1, side: "head" }], limitations: [] }));
    const result = await t.runner.collect(handle, req);
    expect(result.kind).toBe("review"); expect(result.files).toEqual([]); expect(result.findings).toHaveLength(1);
  });
  it("explicitly aborts when cancelled", async () => {
    const t = fixture(); await t.runner.cancel(handle);
    expect(t.calls.at(-1)?.path).toBe("/session/session/abort");
  });
});

describe("offline coding runner", () => {
  it("is idempotent and never reports fictional checks as executed", async () => {
    const runner = createFakeCodingRunner(); const req = request();
    const first = await runner.open(req); expect(await runner.open(req)).toEqual(first);
    await runner.submit(first, submit); await runner.submit(first, submit);
    const result = await runner.collect(first, req);
    expect(result.files).toEqual([]); expect(result.summary).toContain("Offline");
    expect((await runner.verify(first, req, result)).checks[0]?.status).toBe("not_run");
  });
});
