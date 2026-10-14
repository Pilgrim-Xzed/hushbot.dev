import type { CodingInput, CodingResult } from "@hush/contracts";
import type { CodingRunner, CodingRunnerRequest, CodingRunnerSnapshot } from "@hush/core";
import { codingPatchDigest } from "@hush/core";

/** Deterministic offline runner. It never claims to execute a model, command or PR. */
export function createFakeCodingRunner(options: {
  result?: (request: CodingRunnerRequest, instruction: string) => CodingResult;
  pendingInput?: CodingInput;
} = {}): CodingRunner {
  const jobs = new Map<string, { request: CodingRunnerRequest; submissionId: string | null; instruction: string;
    state: CodingRunnerSnapshot["state"]; input: CodingInput | null }>();
  const jobFor = (id: string) => { const job = jobs.get(id); if (!job) throw new Error("Coding workspace unavailable"); return job; };
  return {
    async open(request) {
      const existing = jobs.get(request.taskId);
      if (existing && JSON.stringify(existing.request) !== JSON.stringify(request)) throw new Error("Coding workspace mismatch");
      if (!existing) jobs.set(request.taskId, { request: structuredClone(request), submissionId: null, instruction: "", state: "not_submitted", input: options.pendingInput ?? null });
      return { workspaceId: request.taskId, sessionId: `fake-${request.taskId}` };
    },
    async submit(handle, input) {
      const job = jobFor(handle.workspaceId);
      if (job.submissionId && job.submissionId !== input.submissionId) throw new Error("Coding task already submitted");
      if (job.submissionId) return;
      job.submissionId = input.submissionId;
      job.instruction = input.instruction;
      job.state = job.input ? "waiting" : "completed";
    },
    async inspect(handle, submissionId) {
      const job = jobFor(handle.workspaceId);
      if (job.submissionId && job.submissionId !== submissionId) throw new Error("Coding submission mismatch");
      return { state: job.state, progress: job.state === "waiting" ? "Needs your input" : "Offline preview", pendingInput: job.input };
    },
    async respond(handle, input) {
      const job = jobFor(handle.workspaceId);
      if (job.state !== "waiting" || job.input?.id !== input.inputId) throw new Error("Coding request expired");
      job.state = input.decision === "reject" ? "failed" : "completed";
      job.input = null;
    },
    async cancel(handle) { const job = jobFor(handle.workspaceId); job.state = "cancelled"; job.input = null; },
    async collect(handle, request) {
      const job = jobFor(handle.workspaceId);
      if (job.state !== "completed") throw new Error("Coding result incomplete");
      return options.result?.(request, job.instruction) ?? {
        kind: request.mode === "review" ? "review" : request.mode === "investigate" ? "investigation" : "patch",
        summary: "Offline preview completed. Connect a coding runtime to perform this task.", files: [], findings: [], checks: [], patchDigest: codingPatchDigest([]),
        limitations: ["Offline preview: no model or repository commands were executed."],
      };
    },
    async verify(_handle, request, result) {
      return { state: "completed", checks: request.config.verificationCommands.map((command, index) => ({
        id: `check-${index + 1}`, command, status: "not_run", exitCode: null, durationMs: 0,
        output: "Offline preview: command was not executed.", patchDigest: result.patchDigest,
      })) };
    },
    async close(handle) { jobs.delete(handle.workspaceId); },
  };
}
