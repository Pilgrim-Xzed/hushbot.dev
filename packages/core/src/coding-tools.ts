import type { CodingTask } from "@hush/contracts";
import { CodingModeSchema, Id } from "@hush/contracts";
import * as z from "zod";
import type { AgentToolDef } from "./agent.js";
export const CODE_TASK_TOOL = "code_task";
export const CodeTaskInput = z
  .object({
    title: z.string().trim().min(1).max(160),
    instruction: z.string().trim().min(1).max(12_000),
    mode: CodingModeSchema,
    pullRequestNumber: z.number().int().positive().optional(),
  })
  .strict()
  .refine((input) =>
    input.mode === "review"
      ? input.pullRequestNumber !== undefined
      : input.pullRequestNumber === undefined,
  );
export const CodeStatusInput = z.object({ taskId: Id.optional() }).strict();
export const CodeCancelInput = z.object({ taskId: Id }).strict();
export function codingToolDefs(): AgentToolDef[] {
  return [
    {
      name: CODE_TASK_TOOL,
      endsTurn: true,
      inputSchema: CodeTaskInput,
      description:
        "Delegate a repository task to the durable coding engine: fix, implement, review a PR, investigate, refactor, tests, or docs. Give a precise objective and acceptance criteria. Review requires a pullRequestNumber; other modes use the configured base branch. Say in one line what you are handing off before you call it. This creates the native chat card and ends your reply. Missing GitHub setup is requested in the card and the same task resumes after setup. Work continues after your reply. Never ask for GitHub tokens or run repository code on the signed-in browser computer. This tool does not grant publishing, merging or deployment authority. Existing bounded autopilot policy controls automatic draft PRs.",
    },
    {
      name: "code_status",
      inputSchema: CodeStatusInput,
      description:
        "Read saved coding work and its actual checks or PR receipt. Omit taskId to list work and repository setup. Use before starting duplicate work. A finished conversation does not mean its coding task finished.",
    },
    {
      name: "code_cancel",
      inputSchema: CodeCancelInput,
      description:
        "Stop a saved coding task when the owner asks to stop it. Cancellation prevents future work; an already-created PR remains available.",
    },
  ];
}
export function codingTaskReceipt(task: CodingTask) {
  const { result, ...value } = task;
  return {
    ...value,
    result: result
      ? {
          kind: result.kind,
          summary: result.summary,
          paths: result.files.map((f) => f.path),
          findings: result.findings,
          checks: result.checks.map(({ output, ...check }) => check),
          limitations: result.limitations,
        }
      : null,
  };
}
