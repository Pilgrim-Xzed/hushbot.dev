import * as z from "zod";
import { COMPUTER_APPS, ComputerAppIdSchema } from "./computer-apps.js";
import { Id } from "./domain.js";

export const APP_REQUEST_REASON_MAX_LENGTH = 200;
export const AppRequestInputSchema = z.strictObject({
  appId: ComputerAppIdSchema,
  reason: z.string().trim().min(1).max(APP_REQUEST_REASON_MAX_LENGTH),
});
export const AppResponseSchema = z.strictObject({ action: z.enum(["continue", "skip"]) });
export type AppResponse = z.infer<typeof AppResponseSchema>;

/** A request to use a browser session, never a claim of a verified connection. */
export const AppRequestBlockSchema = z.object({
  kind: z.literal("app"),
  id: z.string().min(1).max(64),
  ...AppRequestInputSchema.shape,
  response: AppResponseSchema.optional(),
  /** Server-only binding to the interrupted scheduled task. */
  task: z
    .strictObject({
      scheduleId: Id,
      runId: Id,
      fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    })
    .optional(),
});
export type AppRequestBlock = z.infer<typeof AppRequestBlockSchema>;

export const AppAnswerSchema = z.strictObject({
  blockId: z.string().min(1).max(64),
  ...AppResponseSchema.shape,
});
export type AppAnswer = z.infer<typeof AppAnswerSchema>;

/** Server-only receipt binds recovery to the exact requested app and owner decision. */
export const AppReceiptSchema = z.strictObject({
  blockId: z.string().min(1).max(64),
  appId: ComputerAppIdSchema,
  response: AppResponseSchema,
  /** Exact private hold captured when the owner accepted this request. */
  signInId: Id.optional(),
});
export type AppReceipt = z.infer<typeof AppReceiptSchema>;

/** The server resolves the destination from an owned, unanswered request. */
export const OpenRequestedAppInput = z.strictObject({
  botId: Id,
  blockId: z.string().min(1).max(64),
});

export function appRequestSummary(block: AppRequestBlock): string {
  const name = COMPUTER_APPS.find((app) => app.id === block.appId)?.name ?? block.appId;
  return `Open ${name}: ${block.reason}`;
}

export function appAnswerText(block: AppRequestBlock, response: AppResponse): string {
  const name = COMPUTER_APPS.find((app) => app.id === block.appId)?.name ?? block.appId;
  return response.action === "continue"
    ? `I’m ready to continue with ${name}. Observe this bot’s computer and verify access to the intended workspace before resuming the task. This does not confirm sign-in or authorize publishing, sending, scheduling or spending.`
    : `Continue without ${name}. Use available facts and manual drafts; explain any blocked step. This does not authorize access, publishing, sending, scheduling or spending.`;
}

export function appRequestText(block: AppRequestBlock): string {
  return [
    appRequestSummary(block),
    "Browser sessions are shared by this owner’s bots. Opening an app does not confirm sign-in or grant execution permission.",
    block.response
      ? appAnswerText(block, block.response)
      : "Waiting for the owner to continue or skip.",
  ].join("\n");
}

/** Minimal shared history shape; no browser or credential state is exposed. */
export interface AppRequestMessage {
  id: string;
  seq: number;
  role: string;
  runId?: string;
  scheduleId?: string;
  blocks: readonly ({ kind: string; id?: string; appReceipt?: AppReceipt } | AppRequestBlock)[];
}

/** Scheduled requests survive other work; ordinary requests remain latest-only. */
export function appRequestIsPending(
  messages: readonly AppRequestMessage[],
  messageId: string,
  blockId: string,
): boolean {
  const message = messages.find((candidate) => candidate.id === messageId);
  const block = message?.blocks.find(
    (candidate): candidate is AppRequestBlock =>
      candidate.kind === "app" && candidate.id === blockId,
  );
  if (message?.role !== "bot" || !block || block.response) return false;
  if (
    messages.some(
      (candidate) =>
        candidate.role === "user" &&
        candidate.blocks.some(
          (part) => "appReceipt" in part && part.appReceipt?.blockId === blockId,
        ),
    )
  )
    return false;
  const task = block.task;
  if (!task) return messages.at(-1)?.id === message.id;
  return (
    message.runId === task.runId &&
    messages.some(
      (candidate) =>
        candidate.role === "user" &&
        candidate.seq < message.seq &&
        candidate.runId === task.runId &&
        candidate.scheduleId === task.scheduleId,
    )
  );
}
