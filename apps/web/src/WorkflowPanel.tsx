import type {
  MarketingBlock,
  Run,
  WorkflowBlock,
  WorkflowPhase,
  WorkflowPhaseStatus,
  WorkflowStep,
  WorkflowStepStatus,
} from "@hush/contracts";
import {
  formatDuration,
  RUN_ACTIVE_STATUSES,
  WORKFLOW_SITE_PHASE,
  WORKFLOW_SITEMAP_STEP,
} from "@hush/contracts";
import { createSignal, createUniqueId, Index, Match, Show, Switch } from "solid-js";
import { ActivityMark, TYPING, WAITING } from "./ChatThread";
import { MarketingGlyph } from "./MarketingReview";

/** A document the run produced, as the card in the same reply offers it. */
export type WorkflowDocument = {
  /** The marketing block's id. */
  id: string;
  type: MarketingBlock["card"]["type"];
  title: string;
  version: number;
};

type WorkflowPanelProps = {
  /** The workflow as its card shows it: one still running without its run reads as stopped. */
  block: WorkflowBlock;
  /** The card's clock: ticking while the work runs, the block's own duration once settled. */
  elapsed: string | undefined;
  /** What the run is doing beyond its recorded steps, as the thread's status line says it. */
  activity: string;
  /** The chat's run: its tokens show once it settles, and only for the run this reply belongs to. */
  run: Run | null;
  /** The run the reply belongs to. */
  runId: string | undefined;
  /** What the run produced that its cards still open; none while it works. */
  documents: readonly WorkflowDocument[];
  /** Opens one of them in the pane, in place of the workflow. */
  onOpenDocument: (id: string) => void;
  /** The card's own Try again; absent where nothing can be retried. */
  onRetry?: () => void;
  /** A Try again is out. */
  retrying: boolean;
  /** The last Try again could not send. */
  sendFailed: boolean;
};

/** What the card and the panel say when Try again could not send. */
export const WORKFLOW_SEND_FAILED = "Couldn’t send. Try again.";

/** Where the work stands once its run's conclusion is heard. */
export type WorkflowStatus = WorkflowBlock["status"] | "incomplete";

/**
 * The work's status as its run concluded: phases that ran to their end for a run that ended
 * short (no brief presented, the step limit reached) read incomplete, never done.
 */
export function workflowStatus(
  block: Pick<WorkflowBlock, "status">,
  run: Run | null,
  runId: string | undefined,
): WorkflowStatus {
  return block.status === "done" && run !== null && run.id === runId && run.outcome === "incomplete"
    ? "incomplete"
    : block.status;
}

/** The run in a word, as the panel's first tile says it. */
const STATUS_WORDS = {
  running: "Running",
  done: "Done",
  incomplete: "Incomplete",
  failed: "Failed",
  stopped: "Stopped",
} as const satisfies Record<WorkflowStatus, string>;

/** Why a run produced nothing, as its result says it; there is never a reason more precise. */
const ENDED_WORDS = {
  failed: "Something went wrong before the brief was written.",
  stopped: "The run stopped before the brief was written.",
} as const;

/** A phase's state for assistive tech; on screen its node says it. */
const PHASE_WORDS = {
  pending: "waiting",
  running: "running",
  done: "done",
  failed: "failed",
} as const satisfies Record<WorkflowPhaseStatus, string>;

/** A step's state for assistive tech; on screen its mark says it. */
const STEP_WORDS = {
  pending: "Waiting",
  running: "Running",
  done: "Done",
  error: "Failed",
} as const satisfies Record<WorkflowStepStatus, string>;

const SETTLED_RUN = (status: Run["status"]) =>
  !(RUN_ACTIVE_STATUSES as readonly Run["status"][]).includes(status);

/**
 * What a workflow got through: pages the Site phase read (the sitemap is not
 * a page) and calls every other phase made, a merged step counting each of
 * its calls.
 */
export function workflowTally(block: Pick<WorkflowBlock, "phases">): {
  pages: number;
  steps: number;
} {
  let pages = 0;
  let steps = 0;
  for (const phase of block.phases) {
    if (phase.id === WORKFLOW_SITE_PHASE.id) {
      pages += phase.steps.filter(
        (step) => step.id !== WORKFLOW_SITEMAP_STEP.id && step.status === "done",
      ).length;
    } else {
      // Rows, as the timeline counts them: a merged step (×3) is one step.
      steps += phase.steps.length;
    }
  }
  return { pages, steps };
}

/**
 * What the run is doing that no recorded step says, as a passing last row of
 * the phase at work: words arriving or a question standing always show;
 * between tool calls the thinking does. The Site phase is the server's own
 * work, with nothing to think about. Never stored.
 */
export function passingActivity(block: WorkflowBlock, activity: string): string | undefined {
  if (block.status !== "running") return undefined;
  const phase = block.phases.find((candidate) => candidate.status === "running");
  if (!phase || phase.id === WORKFLOW_SITE_PHASE.id) return undefined;
  if (activity === TYPING || activity === WAITING) return activity;
  return phase.steps.some((step) => step.status === "running") ? undefined : activity;
}

/** A token count as the panel says it: "940", "12.4k", "2.3M". */
export function formatTokens(count: number): string {
  if (count < 1_000) return String(count);
  const [value, unit] = count < 999_950 ? [count / 1_000, "k"] : [count / 1_000_000, "M"];
  return `${Number(value.toFixed(1))}${unit}`;
}

export function WorkflowChevron() {
  return (
    <svg class="workflow-chevron" viewBox="0 0 16 16" aria-hidden="true">
      <path d="m6 4 4 4-4 4" />
    </svg>
  );
}

/** A document's way out of the chat: an arrow up and to the right. */
export function WorkflowOpenGlyph() {
  return (
    <svg class="workflow-open-glyph" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M5.5 10.5 10.5 5.5M6.5 5.5h4v4" />
    </svg>
  );
}

/**
 * A workflow in the side pane: how it stands in tiles, what it does, each
 * phase on a timeline with its steps, and what it produced. Every phase opens
 * with the pane; the owner's closing one holds while it stays open. Live while
 * the run works; only the status word reaches a live region.
 */
export function WorkflowPanel(props: WorkflowPanelProps) {
  const id = createUniqueId();
  // Phases the owner closed (or opened again), held while the panel stays open.
  const [toggled, setToggled] = createSignal<Readonly<Record<string, boolean>>>({});
  // A run that never reached the model spent nothing worth a word.
  const tokens = () => {
    const run = props.run;
    if (!run || run.id !== props.runId || props.block.status === "running") return undefined;
    return SETTLED_RUN(run.status) && run.tokens ? run.tokens : undefined;
  };
  const tally = () => workflowTally(props.block);
  const has = (site: boolean) =>
    props.block.phases.some((phase) => (phase.id === WORKFLOW_SITE_PHASE.id) === site);
  const passing = () => passingActivity(props.block, props.activity);
  const ended = () =>
    props.block.status === "failed" || props.block.status === "stopped"
      ? props.block.status
      : undefined;
  const retry = () => (ended() ? props.onRetry : undefined);
  const result = () => props.documents.length > 0 || ended() !== undefined;
  return (
    // The pane's own content padding, narrow layouts included.
    <div class="marketing-review-content workflow-panel" data-status={props.block.status}>
      <div class="workflow-overview">
        <dl class="workflow-stats">
          <div class="workflow-stat" data-stat="status">
            <dt>Status</dt>
            <dd>
              <span role="status">
                {STATUS_WORDS[workflowStatus(props.block, props.run, props.runId)]}
              </span>
            </dd>
          </div>
          <Show when={props.elapsed}>
            {(time) => (
              <div class="workflow-stat" data-stat="time">
                <dt>Time</dt>
                <dd>{time()}</dd>
              </div>
            )}
          </Show>
          <Show when={has(true)}>
            <div class="workflow-stat" data-stat="pages">
              <dt>Pages</dt>
              <dd>{tally().pages}</dd>
            </div>
          </Show>
          <Show when={has(false)}>
            <div class="workflow-stat" data-stat="steps">
              <dt>Steps</dt>
              <dd>{tally().steps}</dd>
            </div>
          </Show>
          <Show when={tokens()}>
            {(spent) => (
              <div class="workflow-stat" data-stat="tokens">
                <dt>Tokens</dt>
                <dd>{formatTokens(spent())}</dd>
              </div>
            )}
          </Show>
        </dl>
        <p class="workflow-panel-about">
          Reads {props.block.title}’s public pages, writes the Product brief, and brings it to you
          for review.
        </p>
      </div>
      <Show when={props.block.phases.length > 0}>
        <section class="workflow-timeline" aria-labelledby={`${id}-phases`}>
          <h3 class="sr-only" id={`${id}-phases`}>
            Phases
          </h3>
          {/* biome-ignore lint/a11y/noRedundantRoles: WebKit drops a list's role once its markers are gone; the phases must still read as a list. */}
          <ol class="workflow-phases" role="list">
            <Index each={props.block.phases}>
              {(phase) => {
                const open = () => toggled()[phase().id] ?? true;
                return (
                  <PhaseItem
                    phase={phase()}
                    listId={`${id}-${phase().id}`}
                    open={open()}
                    passing={phase().status === "running" ? passing() : undefined}
                    onToggle={() => setToggled((all) => ({ ...all, [phase().id]: !open() }))}
                  />
                );
              }}
            </Index>
          </ol>
        </section>
      </Show>
      <Show when={result()}>
        <section class="workflow-result" aria-labelledby={`${id}-result`}>
          <h3 class="workflow-section-title" id={`${id}-result`}>
            Result
          </h3>
          {/* By place, so a live update keeps a focused row. */}
          <Index each={props.documents}>
            {(document) => (
              <button
                type="button"
                class="workflow-document"
                onClick={() => props.onOpenDocument(document().id)}
              >
                <span class="workflow-document-icon">
                  <MarketingGlyph type={document().type} />
                </span>
                <span class="workflow-document-title">{document().title}</span>{" "}
                <span class="workflow-document-version">v{document().version}</span>
                <span class="workflow-document-open" aria-hidden="true">
                  Open
                  <WorkflowOpenGlyph />
                </span>
              </button>
            )}
          </Index>
          <Show when={props.documents.length === 0 ? ended() : undefined}>
            {(status) => <p class="workflow-result-reason">{ENDED_WORDS[status()]}</p>}
          </Show>
          <Show when={retry()}>
            {(again) => (
              <div class="workflow-panel-footer">
                <button
                  type="button"
                  class="btn quiet workflow-panel-retry"
                  disabled={props.retrying}
                  onClick={() => again()()}
                >
                  Try again
                </button>
                <Show when={props.sendFailed}>
                  <p class="workflow-error" role="alert">
                    {WORKFLOW_SEND_FAILED}
                  </p>
                </Show>
              </div>
            )}
          </Show>
        </section>
      </Show>
    </div>
  );
}

/** A phase on the timeline: its node, title, how far it got and how long; open, a row per step. */
function PhaseItem(props: {
  phase: WorkflowPhase;
  listId: string;
  open: boolean;
  passing: string | undefined;
  onToggle: () => void;
}) {
  const done = () => props.phase.steps.filter((step) => step.status === "done").length;
  const total = () => props.phase.steps.length;
  const time = () =>
    props.phase.status !== "running" && props.phase.durationMs !== undefined
      ? formatDuration(props.phase.durationMs)
      : undefined;
  const meta = () =>
    [...(total() > 0 ? [`${done()}/${total()}`] : []), ...(time() ? [time()] : [])].join(" · ");
  const spoken = () =>
    [
      "",
      PHASE_WORDS[props.phase.status],
      ...(total() > 0 ? [`${done()} of ${total()} done`] : []),
    ].join(", ");
  // Nothing to show yet: a phase waiting its turn.
  const empty = () => total() === 0 && !props.passing;
  return (
    <li class="workflow-phase" data-status={props.phase.status} data-empty={empty() || undefined}>
      {/* Waiting with nothing to show, it has nothing to open or close yet: a
          click then would leave it shut once its steps arrive. */}
      <button
        type="button"
        class="workflow-phase-head"
        aria-expanded={empty() ? undefined : props.open}
        aria-controls={empty() ? undefined : props.listId}
        aria-disabled={empty() || undefined}
        onClick={() => {
          if (!empty()) props.onToggle();
        }}
      >
        <PhaseNode status={props.phase.status} />
        <span class="workflow-phase-title">{props.phase.title}</span>
        <span class="workflow-phase-meta" aria-hidden="true">
          {meta()}
        </span>
        <span class="sr-only">{spoken()}</span>
        <WorkflowChevron />
      </button>
      {/* biome-ignore lint/a11y/noRedundantRoles: WebKit drops a list's role once its markers are gone; the rows must still read as a list. */}
      <ul class="workflow-steps" id={props.listId} role="list" hidden={!props.open || empty()}>
        <Index each={props.phase.steps}>{(step) => <StepRow step={step()} />}</Index>
        <Show when={props.passing}>
          {(label) => (
            <li class="workflow-step" data-status="running" data-live>
              <span class="workflow-mark" data-status="running">
                <ActivityMark />
              </span>
              <span class="workflow-step-label">
                <span class="workflow-step-text">{label()}</span>
              </span>
              <span class="workflow-step-time" />
            </li>
          )}
        </Show>
      </ul>
    </li>
  );
}

/** A phase's node on the rail: filled with a check done, the turning mark at work, red failed, hollow waiting. */
function PhaseNode(props: { status: WorkflowPhaseStatus }) {
  return (
    <span class="workflow-node" data-status={props.status} aria-hidden="true">
      <Switch>
        <Match when={props.status === "done"}>
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="m4 8.5 2.5 2.5 5.5-6" />
          </svg>
        </Match>
        <Match when={props.status === "running"}>
          <ActivityMark />
        </Match>
        <Match when={props.status === "failed"}>
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="m5 5 6 6m0-6-6 6" />
          </svg>
        </Match>
      </Switch>
    </span>
  );
}

/** One step: its mark, its label (with how many calls it merged), its detail, its time. */
function StepRow(props: { step: WorkflowStep }) {
  const time = () =>
    props.step.status !== "running" && props.step.durationMs !== undefined
      ? formatDuration(props.step.durationMs)
      : "";
  return (
    <li
      class="workflow-step"
      data-status={props.step.status}
      data-detail={props.step.detail ? "" : undefined}
    >
      <StepMark status={props.step.status} />
      <span class="workflow-step-label">
        <span class="workflow-step-text" title={props.step.label}>
          {props.step.label}
        </span>
        <Show when={props.step.count}>
          {(count) => (
            <>
              <span class="workflow-step-count" aria-hidden="true">
                ×{count()}
              </span>
              <span class="sr-only">{`, ${count()} times`}</span>
            </>
          )}
        </Show>
      </span>
      <Show when={props.step.detail}>
        {(detail) => (
          <span class="workflow-step-detail" title={detail()}>
            {detail()}
          </span>
        )}
      </Show>
      <span class="workflow-step-time">{time()}</span>
    </li>
  );
}

/** Done a quiet check, at work the turning mark, an error a red cross, waiting a hollow dot. */
function StepMark(props: { status: WorkflowStepStatus }) {
  return (
    <span class="workflow-mark" data-status={props.status}>
      <Switch fallback={<i />}>
        <Match when={props.status === "done"}>
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="m3.5 8.5 3 3 6-7" />
          </svg>
        </Match>
        <Match when={props.status === "running"}>
          <ActivityMark />
        </Match>
        <Match when={props.status === "error"}>
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="m4.5 4.5 7 7m0-7-7 7" />
          </svg>
        </Match>
      </Switch>
      <span class="sr-only">{STEP_WORDS[props.status]}</span>
    </span>
  );
}
