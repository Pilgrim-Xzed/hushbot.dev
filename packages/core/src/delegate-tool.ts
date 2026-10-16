import { randomUUID } from "node:crypto";
import type { RunOutcome } from "@hush/contracts";
import {
  BOT_NAME_MAX_LENGTH,
  BOT_TASK_MAX_LENGTH,
  DEFAULT_TASK_SESSION_NAME,
} from "@hush/contracts";
import * as z from "zod";
import type { AgentToolDef, AgentToolResult } from "./agent.js";
import type { ChatDeps } from "./chat.js";
import { enqueueUserMessage, messageText, RunActiveError } from "./chat.js";
import type { Bot } from "./domain.js";
import { SubscriptionRequiredError } from "./entitlements.js";
import { LimitReachedError } from "./errors.js";
import type { RunExecutor, ScheduledRunScope } from "./executor.js";
import { createBotSession } from "./services.js";

export const DELEGATE_TOOL = "delegate";

const DelegateInput = z.object({
  task: z
    .string()
    .trim()
    .min(1)
    .max(BOT_TASK_MAX_LENGTH)
    .describe("Everything the sub task needs to know, as a self-contained brief"),
  name: z
    .string()
    .trim()
    .min(1)
    .max(BOT_NAME_MAX_LENGTH)
    .optional()
    .describe("A short name for the sub task; its first words are used otherwise"),
});

export function isDelegateToolName(name: string): name is typeof DELEGATE_TOOL {
  return name === DELEGATE_TOOL;
}

/** Sub tasks one scheduled run may start: it and they stay within twice its step budget. */
export const SCHEDULED_DELEGATES_MAX = 2;

/**
 * A scheduled child's share of its parent's budget: half of what the parent
 * has left, at least one step.
 */
export function scheduledChildBudget(budget: number, used: number): number {
  return Math.max(1, Math.floor(Math.max(0, budget - used) / 2));
}

/**
 * The tool that hands work to a sub task, offered only to a root bot: a sub
 * task of a sub task is refused when created, so the tool is not even shown.
 */
export function delegateToolDefs(bot: Pick<Bot, "parentBotId">): AgentToolDef[] {
  if (bot.parentBotId) return [];
  return [
    {
      name: DELEGATE_TOOL,
      description:
        "Hand a self-contained task to a sub task that works in its own conversation with your tools, and wait for its result. Give it everything it needs: it sees none of this chat.",
      inputSchema: DelegateInput,
    },
  ];
}

export interface DelegateDeps extends ChatDeps {
  executor: Pick<RunExecutor, "start" | "stop" | "wait">;
}

/** The parent run the tool is called from. */
export interface DelegateRun {
  bot: Bot;
  signal: AbortSignal;
  /**
   * Set when a schedule fired the parent: the child inherits the schedule
   * (so it runs unattended, with the schedule's options and no owner-facing
   * tools) and this many steps of the parent's budget.
   */
  scheduled?: { scheduleId: string; maxSteps: number; scope?: ScheduledRunScope };
  /** Set when the owner chose Auto approve for the parent: nobody reviews the child either. */
  autoApprove?: boolean;
  /** Called with the child's id before its run starts, so the parent can stop it. */
  onChild(childBotId: string): void;
  /** Called once the child has settled, however it did. */
  onChildDone(childBotId: string): void;
  /** Called with the child's conclusion once it settled on its own; a stop of the parent's never calls it. */
  onChildOutcome(outcome: RunOutcome): void;
}

function failure(text: string): AgentToolResult {
  return { parts: [{ type: "text", text }], isError: true };
}

function creationFailure(error: unknown): string {
  if (error instanceof LimitReachedError)
    return "Too many open sub tasks. The owner can archive finished ones to make room.";
  if (error instanceof SubscriptionRequiredError) return "Subscription required";
  if (error instanceof RunActiveError) return "That sub task is still busy.";
  return "The sub task could not be started.";
}

/**
 * Creates a sub task of the run's bot, posts the brief as its first message,
 * runs it through the same executor as any send and waits for it, racing the
 * parent's abort. The result carries the child's outcome and reason; a child
 * that failed or was stopped is a tool error carrying its run error; one that
 * fell short or waits on its owner is returned as such with whatever it said,
 * and the parent's own conclusion counts it as short. Everything the child
 * says lives in its own chat; nothing of it is logged here.
 */
export async function executeDelegateTool(
  deps: DelegateDeps,
  run: DelegateRun,
  input: unknown,
): Promise<AgentToolResult> {
  const parsed = DelegateInput.safeParse(input ?? {});
  if (!parsed.success) {
    return failure(
      `Invalid ${DELEGATE_TOOL} input: ${parsed.error.issues[0]?.message ?? "bad shape"}`,
    );
  }
  if (run.signal.aborted) return failure("Run stopped.");
  const { bot } = run;
  let child: Bot;
  let childRunId: string;
  try {
    child = await createBotSession(deps, {
      userId: bot.userId,
      botId: bot.id,
      // Unnamed, the child takes its title and task from the brief itself.
      ...(parsed.data.name
        ? { name: parsed.data.name, task: parsed.data.task }
        : { name: DEFAULT_TASK_SESSION_NAME }),
    });
    deps.events.publishBot(child);
    const enqueued = await enqueueUserMessage(deps, {
      bot: child,
      text: parsed.data.task,
      clientNonce: `delegate:${randomUUID()}`,
      ...(run.scheduled ? { scheduleId: run.scheduled.scheduleId } : {}),
    });
    childRunId = enqueued.runId;
    const named = await deps.repos.bots.findById(child.id);
    if (named && named.name !== child.name) deps.events.publishBot(named);
  } catch (error) {
    return failure(creationFailure(error));
  }
  run.onChild(child.id);
  try {
    deps.executor.start(
      childRunId,
      run.scheduled
        ? {
            maxSteps: run.scheduled.maxSteps,
            ...(run.scheduled.scope ? { scheduleScope: { ...run.scheduled.scope } } : {}),
          }
        : run.autoApprove
          ? { autoApprove: true }
          : {},
    );
    await Promise.race([deps.executor.wait(childRunId), aborted(run.signal)]);
    if (run.signal.aborted) {
      // A stop that failed (a repository error) is tried once more, so a child claimed meanwhile
      // is aborted rather than left working unattended.
      await deps.executor
        .stop(child.id, "parent_stop")
        .catch(() => deps.executor.stop(child.id, "parent_stop"))
        .catch(() => {});
      // The parent settles only once its sub task has, even when both stops failed: a call the
      // child still settles keeps the parent's run settling too, so the parent's Stop never
      // reads stopped while work goes on.
      await deps.executor.wait(childRunId);
      return failure("Run stopped.");
    }
  } finally {
    run.onChildDone(child.id);
  }
  // The child's own conclusion, as its run recorded it; a run with no outcome
  // reads by its status, and never as achieved.
  const childRun = await deps.repos.runs.findById(childRunId);
  const outcome =
    childRun?.outcome ??
    (childRun?.status === "cancelled"
      ? "stopped"
      : childRun?.status === "done"
        ? "incomplete"
        : "failed");
  const reason =
    childRun?.reason ??
    (outcome === "stopped" ? "owner_stop" : outcome === "incomplete" ? "unverified" : "internal");
  // The parent's conclusion hears it too: a sub task short of achieved never lets the parent claim it.
  run.onChildOutcome(outcome);
  const open = `<task id="${child.id}" state="${outcome}" reason="${reason}">`;
  if (outcome === "failed" || outcome === "stopped") {
    const error =
      childRun?.error ??
      (outcome === "stopped" ? "The sub task was stopped." : "The sub task failed.");
    return failure(`${open}\n${error}\n</task>`);
  }
  const reply = (await deps.repos.messages.listByBot(child.id)).findLast(
    (message) => message.role === "bot" && message.runId === childRunId,
  );
  const text = reply ? messageText(reply) : "";
  return { parts: [{ type: "text", text: `${open}\n${text}\n</task>` }] };
}

function aborted(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    signal.addEventListener("abort", () => resolve(), { once: true });
  });
}
