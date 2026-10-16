import type { MessageBlock, RunOutcome, RunReason } from "@hush/contracts";
import { narrationBoundary } from "@hush/contracts";
import type { DoneReason } from "./agent.js";

/** The one card a reply may end on, as the executor names it. */
export type RunInteraction =
  | "ask"
  | "present_marketing"
  | "request_app"
  | "present_seo"
  | "code_task";
/**
 * Who ended a run that did not finish on its own; a restart is reconcile's to
 * record, never a stop's. "paused" and "runtime_outdated" are the harness's own.
 */
export type StopCause = Extract<
  RunReason,
  "owner_stop" | "parent_stop" | "paused" | "runtime_outdated"
>;
export type FailureClass = Extract<RunReason, "provider" | "tool" | "entitlement" | "internal">;

/** What the server holds when a run settles; nothing here comes from the model's words. */
export interface RunConclusionEvidence {
  status: "done" | "cancelled" | "failed";
  /** A scheduled occurrence that had nothing to say (the reply carries a silent outcome). */
  silent: boolean;
  interaction: RunInteraction | null;
  /** What the card the run ended on vouches for: a presented SEO change whose structural checks all passed. */
  verdict: "check" | null;
  /**
   * A scheduled run settled facing what only its owner can clear on the
   * computer: a human check still on screen, or a sign-in (one the site
   * requires, or the owner's private one in progress) that refused its
   * computer calls and let none through since. A plain ask_owner refusal, an
   * app request or an SEO connect card never sets it.
   */
  ownerBlocked: boolean;
  /** The run's bot is a task session; a scheduled one is a delegated sub task nobody returns to, so its parent carries any blocker. */
  subTask: boolean;
  /** A sub task this run delegated settled short of achieved: the run's own words cannot vouch for it. */
  delegateShort: boolean;
  /** Why the runtime ended its loop; null when it never said it was done. */
  doneReason: DoneReason | null;
  /** The settled reply's blocks, images and review ordering applied. */
  blocks: readonly MessageBlock[];
  cancel: StopCause;
  failure: FailureClass;
}

export interface RunConclusion {
  outcome: RunOutcome;
  reason: RunReason;
}

/** Words, or a picture: something the reply showed its owner. */
const shows = (blocks: readonly MessageBlock[]) =>
  blocks.some(
    (block) => (block.kind === "text" && block.text.trim().length > 0) || block.kind === "image",
  );
/**
 * Something shown after the reply's last working tool call, where previews and copies read its
 * answer. Words only before that call may be a lead-in to the work, not an answer: the server
 * cannot tell which, so they never vouch for the run.
 */
const answers = (blocks: readonly MessageBlock[]) =>
  shows(blocks.slice(narrationBoundary(blocks) + 1));
const stepFailed = (blocks: readonly MessageBlock[]) =>
  blocks.some(
    (block) => block.kind === "tool" && (block.status === "error" || block.status === "stopped"),
  );

/**
 * What a run concluded, from evidence only, first rule that holds:
 *  1. failed -> failed/<error class>       2. cancelled -> stopped/<cause>
 *  3. silent -> achieved/silent; on a sub task incomplete/unverified (it ran nothing its parent can count on)
 *  4. a card the owner must answer: question, marketing review, app request -> awaiting_input;
 *     a coding card -> incomplete/unverified (its verdict lives on the task);
 *     an SEO card -> achieved/check when its saved change passed every structural check, else incomplete/unverified
 *  5. a scheduled run met an owner blocker on the computer -> awaiting_input/human_check,
 *     or incomplete/unverified on a sub task (its parent carries it)
 *  6. budget -> incomplete/budget_exhausted
 *  7. nothing shown at all -> incomplete/empty_answer
 *  8. words only before the last working tool call (a lead-in, maybe), a tool call ended error
 *     or stopped, a delegated sub task fell short, or the runtime did not end its own turn
 *     (length, other, or no done at all) -> incomplete/unverified
 *  9. a setup page the server saved (an auto marketing block) -> achieved/check
 * 10. a research run that presented no brief -> incomplete/unverified
 * 11. otherwise -> achieved/reply
 */
export function deriveOutcome(evidence: RunConclusionEvidence): RunConclusion {
  const { blocks } = evidence;
  if (evidence.status === "failed") return { outcome: "failed", reason: evidence.failure };
  if (evidence.status === "cancelled") return { outcome: "stopped", reason: evidence.cancel };
  if (evidence.silent)
    return evidence.subTask
      ? { outcome: "incomplete", reason: "unverified" }
      : { outcome: "achieved", reason: "silent" };
  switch (evidence.interaction) {
    case "ask":
      return { outcome: "awaiting_input", reason: "question" };
    case "request_app":
      return { outcome: "awaiting_input", reason: "app_request" };
    case "present_marketing":
      return { outcome: "awaiting_input", reason: "review" };
    case "code_task":
      return { outcome: "incomplete", reason: "unverified" };
    case "present_seo":
      return evidence.verdict === "check"
        ? { outcome: "achieved", reason: "check" }
        : { outcome: "incomplete", reason: "unverified" };
    case null:
      break;
  }
  if (evidence.ownerBlocked)
    return evidence.subTask
      ? { outcome: "incomplete", reason: "unverified" }
      : { outcome: "awaiting_input", reason: "human_check" };
  if (evidence.doneReason === "budget")
    return { outcome: "incomplete", reason: "budget_exhausted" };
  if (!shows(blocks)) return { outcome: "incomplete", reason: "empty_answer" };
  // Only the runtime ending its own turn vouches for the loop: length, other, or no done at all
  // does not; nor do words that only led into the last tool call.
  if (
    !answers(blocks) ||
    stepFailed(blocks) ||
    evidence.delegateShort ||
    evidence.doneReason !== "end_turn"
  )
    return { outcome: "incomplete", reason: "unverified" };
  if (blocks.some((block) => block.kind === "marketing" && block.auto !== undefined))
    return { outcome: "achieved", reason: "check" };
  if (blocks.some((block) => block.kind === "workflow"))
    return { outcome: "incomplete", reason: "unverified" };
  return { outcome: "achieved", reason: "reply" };
}
