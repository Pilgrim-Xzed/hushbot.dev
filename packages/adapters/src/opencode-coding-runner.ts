import { createHash } from "node:crypto";
import * as z from "zod";
import type { CodingFile, CodingFileChange, CodingResult } from "@hush/contracts";
import { CodingFileSchema, CodingFindingSchema, CodingInputSchema, CodingResultSchema, CODING_SOURCE_BYTES_MAX } from "@hush/contracts";
import type { CodingRunner, CodingRunnerRequest, CodingRunnerSnapshot, CodingVerification } from "@hush/core";
import { codingPatchDigest, codingReadOnly, validateCodingResult } from "@hush/core";

export const OPENCODE_CODING_VERSION = "1.19.0";
/** Runtime credentials never leave the adapter. Each workspace owns one session. */
export interface CodingRuntimeConnection { baseUrl: string; headers: Record<string, string> }
export interface CodingRuntime {
  open(request: CodingRunnerRequest): Promise<string>;
  connect(workspaceId: string): Promise<CodingRuntimeConnection>;
  snapshot(workspaceId: string): Promise<CodingFile[]>;
  verify(workspaceId: string, request: CodingRunnerRequest, result: CodingResult): Promise<CodingVerification>;
  close(workspaceId: string): Promise<void>;
}

const Message = z.object({
  info: z.object({ id: z.string(), role: z.string(), parentID: z.string().optional(),
    error: z.unknown().optional(), finish: z.string().optional(), time: z.object({ completed: z.number().optional() }).passthrough().optional(),
  }).passthrough(),
  parts: z.array(z.object({ type: z.string(), text: z.string().optional() }).passthrough()),
});
const Messages = z.array(Message);
type NativeMessage = z.infer<typeof Message>;
const Permission = z.object({ id: z.string(), sessionID: z.string(), permission: z.string(), patterns: z.array(z.string()).default([]) });
const Question = z.object({ id: z.string(), sessionID: z.string(), questions: z.array(z.object({
  question: z.string(), options: z.array(z.object({ label: z.string(), description: z.string() })), multiple: z.boolean().optional(),
})) });
const Report = z.object({ summary: z.string().min(1).max(8000), findings: z.array(CodingFindingSchema).max(100).default([]), limitations: z.array(z.string().max(1000)).max(20).default([]) });
const nativeMessageId = (id: string) => `msg_${createHash("sha256").update(id).digest("hex").slice(0, 26)}`;
const idPath = (id: string) => encodeURIComponent(id);

async function boundedJson(response: Response): Promise<unknown> {
  if (!response.ok) throw new Error("Coding engine request failed");
  if (response.status === 204) return null;
  if (!response.body) throw new Error("Coding engine response missing");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > CODING_SOURCE_BYTES_MAX * 3) throw new Error("Coding engine response too large");
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } finally { await reader.cancel().catch(() => {}); }
}

function finalMessage(messages: NativeMessage[], parentId: string): NativeMessage | undefined {
  return messages.findLast(({ info }) => info.role === "assistant" && info.parentID === parentId &&
    info.time?.completed !== undefined && info.finish !== undefined && !["tool-calls", "unknown"].includes(info.finish));
}

/** Native snapshots are the recovery protocol. A live SSE connection is never a job lease. */
export function createOpenCodeCodingRunner(options: { runtime: CodingRuntime; fetch?: typeof fetch }): CodingRunner {
  const fetcher = options.fetch ?? globalThis.fetch;
  async function api(workspaceId: string, path: string, body?: unknown) {
    const connection = await options.runtime.connect(workspaceId);
    const url = new URL(path, connection.baseUrl);
    return boundedJson(await fetcher(url, { method: body === undefined ? "GET" : "POST", redirect: "error",
      headers: { ...connection.headers, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(20_000),
    }));
  }
  async function messages(workspaceId: string, sessionId: string) {
    return Messages.parse(await api(workspaceId, `/session/${idPath(sessionId)}/message`));
  }
  async function pending(workspaceId: string, sessionId: string) {
    const [permissions, questions] = await Promise.all([
      api(workspaceId, "/permission").then((v) => z.array(Permission).parse(v)),
      api(workspaceId, "/question").then((v) => z.array(Question).parse(v)),
    ]);
    const permission = permissions.find((v) => v.sessionID === sessionId);
    if (permission) return CodingInputSchema.parse({ kind: "permission", id: permission.id,
      title: permission.permission.slice(0, 300), detail: permission.patterns.join("\n").slice(0, 2000) });
    const question = questions.find((v) => v.sessionID === sessionId);
    return question ? CodingInputSchema.parse({ kind: "question", id: question.id, questions: question.questions.map((v) => ({ ...v, multiple: v.multiple ?? false })) }) : null;
  }

  return {
    async open(request) {
      const workspaceId = await options.runtime.open(request);
      try {
        const health = z.object({ healthy: z.literal(true), version: z.literal(OPENCODE_CODING_VERSION) }).parse(await api(workspaceId, "/global/health"));
        if (!health.healthy) throw new Error("Coding engine unavailable");
        // Recover an open whose response was lost. Native session titles contain opaque IDs only.
        const title = `hush:${request.taskId}`;
        const sessions = z.array(z.object({ id: z.string(), title: z.string() })).parse(await api(workspaceId, "/session"));
        const existing = sessions.find((session) => session.title === title);
        const session = existing ?? z.object({ id: z.string() }).parse(await api(workspaceId, "/session", { title }));
        return { workspaceId, sessionId: session.id };
      } catch { await options.runtime.close(workspaceId).catch(() => {}); throw new Error("Coding engine unavailable"); }
    },
    async submit(handle, input) {
      const messageID = nativeMessageId(input.submissionId);
      // Never resubmit a persisted turn after a transport failure.
      if ((await messages(handle.workspaceId, handle.sessionId)).some((v) => v.info.id === messageID)) return;
      await api(handle.workspaceId, `/session/${idPath(handle.sessionId)}/prompt_async`, {
        messageID, agent: "hush", parts: [{ type: "text", text: input.instruction }],
        // Native `format` breaks persisted history in the pinned release; validate text ourselves.
      });
    },
    async inspect(handle, submissionId): Promise<CodingRunnerSnapshot> {
      const [history, status, input] = await Promise.all([
        messages(handle.workspaceId, handle.sessionId),
        api(handle.workspaceId, "/session/status").then((v) => z.record(z.string(), z.object({ type: z.string() }).passthrough()).parse(v)),
        pending(handle.workspaceId, handle.sessionId),
      ]);
      const parentId = nativeMessageId(submissionId);
      if (!history.some((v) => v.info.id === parentId && v.info.role === "user")) return { state: "not_submitted", progress: "Preparing task", pendingInput: null };
      if (input) return { state: "waiting", progress: "Needs your input", pendingInput: input };
      if (history.some((v) => v.info.parentID === parentId && v.info.error)) return { state: "failed", progress: "Coding stopped", pendingInput: null };
      if (status[handle.sessionId]?.type && status[handle.sessionId]?.type !== "idle") return { state: "running", progress: "Working on the repository", pendingInput: null };
      const final = finalMessage(history, parentId);
      if (final?.info.finish === "stop") return { state: "completed", progress: "Preparing results", pendingInput: null };
      if (final) return { state: "failed", progress: "Coding stopped before completion", pendingInput: null };
      return { state: "unknown", progress: "Recovering task state", pendingInput: null };
    },
    async respond(handle, input) {
      const request = await pending(handle.workspaceId, handle.sessionId);
      if (!request || request.id !== input.inputId) throw new Error("Coding request expired");
      if (request.kind === "permission") {
        if (!input.decision || input.answers) throw new Error("Invalid coding response");
        await api(handle.workspaceId, `/permission/${idPath(request.id)}/reply`, { reply: input.decision });
      } else {
        if (!input.answers || input.decision || input.answers.length !== request.questions.length) throw new Error("Invalid coding response");
        await api(handle.workspaceId, `/question/${idPath(request.id)}/reply`, { answers: input.answers });
      }
    },
    async cancel(handle) { await api(handle.workspaceId, `/session/${idPath(handle.sessionId)}/abort`, {}); },
    async collect(handle, request) {
      const history = await messages(handle.workspaceId, handle.sessionId);
      const user = history.findLast((v) => v.info.role === "user");
      const final = user && finalMessage(history, user.info.id);
      if (!final || final.info.finish !== "stop" || final.info.error || await pending(handle.workspaceId, handle.sessionId)) throw new Error("Coding result is incomplete");
      // Abort confirms the tool loop is stopped before filesystem evidence is collected.
      await api(handle.workspaceId, `/session/${idPath(handle.sessionId)}/abort`, {});
      const actual = z.array(CodingFileSchema).parse(await options.runtime.snapshot(handle.workspaceId));
      if (new Set(actual.map((v) => v.path)).size !== actual.length) throw new Error("Invalid coding snapshot");
      const before = new Map(request.source.files.map((file) => [file.path, file]));
      const after = new Map(actual.map((file) => [file.path, file]));
      const files: CodingFileChange[] = [];
      for (const path of new Set([...before.keys(), ...after.keys()])) {
        const left = before.get(path), right = after.get(path);
        if (left?.content === right?.content && left?.mode === right?.mode) continue;
        files.push({ path, before: left?.content ?? null, after: right?.content ?? null, mode: right?.mode ?? left!.mode });
      }
      const text = final.parts.filter((part) => part.type === "text").map((part) => part.text ?? "").join("\n").trim();
      const unfenced = text.replace(/^```(?:json)?\s*\n/, "").replace(/\n```$/, "");
      let report: z.infer<typeof Report>;
      try { report = Report.parse(JSON.parse(unfenced)); }
      catch { if (codingReadOnly(request.mode)) throw new Error("Coding findings are invalid"); report = { summary: text.slice(0, 8000), findings: [], limitations: ["The engine returned an unstructured summary."] }; }
      const result = CodingResultSchema.parse({ ...report, kind: request.mode === "review" ? "review" : request.mode === "investigate" ? "investigation" : "patch",
        files, checks: [], patchDigest: codingPatchDigest(files), limitations: [...request.source.limitations, ...report.limitations].slice(0, 20) });
      return validateCodingResult(result, request.source, request.config, request.mode);
    },
    async verify(handle, request, result) { return options.runtime.verify(handle.workspaceId, request, validateCodingResult(result, request.source, request.config, request.mode)); },
    async close(handle) { await options.runtime.close(handle.workspaceId); },
  };
}
