import type { MarketingBlock, Run, WorkflowBlock, WorkflowPhase } from "@hush/contracts";
import { formatDuration, WORKFLOW_SITE_PHASE, workflowSummary } from "@hush/contracts";
import {
  createEffect,
  createMemo,
  createSignal,
  Index,
  onCleanup,
  onMount,
  Show,
  untrack,
} from "solid-js";
import { ActivityTicker } from "./ChatThread";
import { siteIconSrc } from "./lib/serp";
import { MARKETING_TITLES } from "./MarketingCard";
import type { MarketingReviewEntry, MarketingTrayItem } from "./MarketingReview";
import { MarketingGlyph, useMarketingReview } from "./MarketingReview";
import { SiteIcon } from "./SerpPreview";
import type { WorkflowDocument } from "./WorkflowPanel";
import {
  passingActivity,
  WORKFLOW_SEND_FAILED,
  WorkflowChevron,
  WorkflowOpenGlyph,
  WorkflowPanel,
  workflowStatus,
  workflowTally,
} from "./WorkflowPanel";

type WorkflowCardProps = {
  block: WorkflowBlock;
  /** When the reply began: the clock counts from it while the work runs. */
  createdAt: string;
  /** The reply belongs to the active run. A block still running without one was interrupted. */
  active: boolean;
  /**
   * What the run is doing beyond its recorded steps, as the status line says
   * it: Thinking between tool calls, Typing as words arrive, Waiting for you
   * while a question or app request stands.
   */
  activity: string;
  /** The chat's run, and the run this reply belongs to: the panel shows tokens once they match. */
  run: Run | null;
  runId: string | undefined;
  /**
   * The documents the same reply carries (its marketing cards): the card
   * offers each one its own card can open, the brief first among them.
   */
  documents?: readonly MarketingBlock[];
  /**
   * Sends the site again after a failed or stopped run; without it the card
   * stands alone. One send at a time; a rejection reads as a failed send.
   */
  onRetry?: () => void | Promise<void>;
  /**
   * It is arriving now, as the run starts: it rises in, and its workflow opens
   * beside the chat on its own. History sits still.
   */
  entering?: boolean;
};

/** What the card says the run is doing while the server reads the site. */
const READING_PAGES = "Reading pages";

/**
 * The clock while the work runs: whole seconds, as a clock counts. Settled,
 * the block's own duration takes over with the precision `formatDuration` keeps.
 */
export function formatElapsed(ms: number): string {
  const seconds = Number.isFinite(ms) && ms > 0 ? Math.floor(ms / 1000) : 0;
  return seconds < 10 ? `${seconds}s` : formatDuration(seconds * 1000);
}

/** A duration as `formatDuration` writes it, the way it is said: "1 minute 12 seconds". */
export function spokenDuration(duration: string): string {
  return duration
    .split(" ")
    .map((part) => {
      const value = part.slice(0, -1);
      const unit = part.endsWith("m") ? "minute" : "second";
      return `${value} ${unit}${value === "1" ? "" : "s"}`;
    })
    .join(" ");
}

/**
 * A block the server never settled (the run ended without it): shown as
 * stopped, its running phases and steps as interrupted, as reconcile would.
 */
function interrupted(block: WorkflowBlock): WorkflowBlock {
  return {
    ...block,
    status: "stopped",
    phases: block.phases.map((phase) => ({
      ...phase,
      status: phase.status === "running" ? "failed" : phase.status,
      steps: phase.steps.map((step) =>
        step.status === "running" ? { ...step, status: "error" } : step,
      ),
    })),
  };
}

/** A document the card can open, with the open its own card offered. */
type OpenableDocument = WorkflowDocument & { open: MarketingTrayItem["open"] };

/**
 * Work the server did around a reply, as one card: the site it reads, what it
 * is doing and for how long, a bar per phase filling as its steps finish, and
 * once settled what it produced. The whole card opens the workflow in the
 * side pane, which also opens on its own, once, when the work starts while the
 * owner watches; the outcome's document opens in the pane instead, and Try
 * again, after a failed or stopped run, sends the site once more without
 * opening it.
 */
export function WorkflowCard(props: WorkflowCardProps) {
  const review = useMarketingReview();
  // Running without a run is a crash the server has not reconciled yet.
  const block = createMemo(() =>
    props.block.status === "running" && !props.active ? interrupted(props.block) : props.block,
  );
  const running = () => block().status === "running";
  const settled = () => !running();
  const ended = () => block().status === "failed" || block().status === "stopped";
  const title = () =>
    running() ? `Reading ${block().title}` : (workflowSummary(block()).split(" · ")[0] as string);
  /** The step at work, or what the run does between steps; the site's pages as one activity. */
  const activity = () => {
    const current = block();
    const phase = current.phases.find((candidate) => candidate.status === "running");
    if (!phase) return props.activity;
    if (phase.id === WORKFLOW_SITE_PHASE.id) return READING_PAGES;
    return (
      passingActivity(current, props.activity) ??
      phase.steps.findLast((step) => step.status === "running")?.label ??
      props.activity
    );
  };
  // The site's own icon, from the app's origin under this conversation's bot.
  const icon = () => {
    const botId = review?.botId();
    return botId ? siteIconSrc(botId, block().title) : undefined;
  };
  const pages = () => workflowTally(block()).pages;
  // The reply's documents its cards still open: none while the work runs.
  const documents = createMemo((): OpenableDocument[] =>
    settled()
      ? (props.documents ?? []).flatMap((document) => {
          const open = review?.opener(document.id);
          if (!open) return [];
          const type = document.card.type;
          return [
            {
              id: document.id,
              type,
              title: MARKETING_TITLES[type],
              version: document.version,
              open,
            },
          ];
        })
      : [],
  );

  // The clock ticks once a second while the work runs; settled, it is the block's own.
  const [now, setNow] = createSignal(Date.now());
  createEffect(() => {
    if (!running()) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    onCleanup(() => window.clearInterval(timer));
  });
  const elapsed = () => {
    if (running()) return formatElapsed(now() - Date.parse(props.createdAt));
    const duration = block().durationMs;
    return duration === undefined ? undefined : formatDuration(duration);
  };

  // Try again: one send out at a time, and a word when it could not go.
  const [retrying, setRetrying] = createSignal(false);
  const [sendFailed, setSendFailed] = createSignal(false);
  let mounted = true;
  onCleanup(() => {
    mounted = false;
  });
  const retry = async () => {
    if (retrying() || !props.onRetry) return;
    setSendFailed(false);
    setRetrying(true);
    try {
      await props.onRetry();
    } catch {
      if (mounted) setSendFailed(true);
    } finally {
      if (mounted) setRetrying(false);
    }
  };
  const retryable = () => ended() && props.onRetry !== undefined;

  // A card stands for one workflow: its pane's id is fixed when it mounts, so
  // closing it on the way out reads nothing the reply may have dropped by then.
  const paneId = `workflow:${untrack(() => props.block.id)}`;
  const panelOpen = () => review?.activeId() === paneId;
  let opener: HTMLButtonElement | undefined;
  /** A document opens in the pane; closed, focus comes back to the card. */
  const openDocument = (id: string, trigger: HTMLElement | undefined = opener) => {
    const document = documents().find((candidate) => candidate.id === id);
    if (document && trigger) document.open(trigger);
  };
  const entry = (trigger: HTMLElement, auto: boolean): MarketingReviewEntry => ({
    id: paneId,
    eyebrow: "Workflow",
    // A sidebar beside the chat, not a document over it.
    size: "panel",
    // Read by the pane as it renders, so the heading follows the work.
    get title() {
      return title();
    },
    content: () => (
      <WorkflowPanel
        block={block()}
        elapsed={elapsed()}
        activity={props.activity}
        run={props.run}
        runId={props.runId}
        documents={documents()}
        onOpenDocument={(id) => openDocument(id)}
        onRetry={
          retryable()
            ? () => {
                // The work starts over in a new card: this pane has said its
                // piece, and focus goes back to its card.
                review?.close(paneId);
                void retry();
              }
            : undefined
        }
        retrying={retrying()}
        sendFailed={sendFailed()}
      />
    ),
    trigger,
    auto,
  });
  const openPanel = (trigger: HTMLElement) => {
    if (!review) return;
    if (panelOpen()) {
      review.close(paneId);
      return;
    }
    review.open(entry(trigger, false));
  };
  // Work that starts while the owner watches opens beside the chat, once; the
  // pane decides whether there is room for it and never takes focus.
  onMount(() => {
    if (props.entering && running() && opener) review?.open(entry(opener, true));
  });
  onCleanup(() => review?.close(paneId));

  // The card's name says how long the work took once it is over. While it runs
  // the clock stays out of it: a focused control whose name changed every
  // second would be read out again every second.
  const label = () => {
    const time = running() ? undefined : elapsed();
    const status = workflowStatus(block(), props.run, props.runId);
    return [title(), "workflow", status, ...(time ? [spokenDuration(time)] : [])].join(", ");
  };
  const outcome = () => settled() && (pages() > 0 || documents().length > 0 || retryable());

  return (
    <div
      class="workflow-card"
      data-status={block().status}
      data-open={panelOpen() || undefined}
      data-entering={props.entering || undefined}
    >
      <span class="workflow-avatar">
        <SiteIcon src={icon()} name={block().title} />
      </span>
      <button
        ref={opener}
        type="button"
        class="workflow-open"
        aria-haspopup="dialog"
        aria-expanded={panelOpen()}
        aria-label={label()}
        onClick={(event) => openPanel(event.currentTarget)}
      >
        <span class="workflow-title">{title()}</span>
      </button>
      <WorkflowChevron />
      <div class="workflow-caption">
        <span aria-hidden="true">Research</span>
        <Show when={running()}>
          <span class="workflow-sep" aria-hidden="true">
            {" · "}
          </span>
          <ActivityTicker label={activity()} />
        </Show>
        <Show when={elapsed()}>
          {(time) => (
            <>
              <span class="workflow-sep" aria-hidden="true">
                {" · "}
              </span>
              <span class="workflow-elapsed" aria-hidden="true">
                {time()}
              </span>
            </>
          )}
        </Show>
      </div>
      <PhaseBar phases={block().phases} />
      <Show when={outcome()}>
        <div class="workflow-outcome">
          <Show when={pages() > 0}>
            <span class="workflow-chip">
              {pages()} {pages() === 1 ? "page" : "pages"} read
            </span>
          </Show>
          {/* By place, so a live update keeps a focused chip. */}
          <Index each={documents()}>
            {(document) => (
              <button
                type="button"
                class="workflow-chip workflow-chip-document"
                onClick={(event) => openDocument(document().id, event.currentTarget)}
              >
                <MarketingGlyph type={document().type} />
                <span class="workflow-chip-title">{document().title}</span>{" "}
                <span class="workflow-chip-version">v{document().version}</span>
                <WorkflowOpenGlyph />
              </button>
            )}
          </Index>
          <Show when={retryable()}>
            <button
              type="button"
              class="workflow-chip workflow-retry"
              disabled={retrying()}
              onClick={() => void retry()}
            >
              Try again
            </button>
          </Show>
        </div>
      </Show>
      {/* With the panel open, its own footer says so. */}
      <Show when={sendFailed() && !panelOpen()}>
        <p class="workflow-error" role="alert">
          {WORKFLOW_SEND_FAILED}
        </p>
      </Show>
    </div>
  );
}

/**
 * A segment per phase, as wide as its steps (a floor keeps a short phase
 * readable), filling as they finish: done in ink, the step at work breathing
 * in the primary color, an error in red. Its words are the card's own.
 */
function PhaseBar(props: { phases: readonly WorkflowPhase[] }) {
  return (
    <Show when={props.phases.length > 0}>
      <div class="workflow-bar" aria-hidden="true">
        <Index each={props.phases}>
          {(phase) => (
            <span
              class="workflow-bar-phase"
              data-status={phase().status}
              style={{ "--workflow-steps": String(Math.max(phase().steps.length, 1)) }}
            >
              <span class="workflow-bar-track">
                <Index each={phase().steps}>{(step) => <i data-status={step().status} />}</Index>
              </span>
              <span class="workflow-bar-label">{phase().title}</span>
            </span>
          )}
        </Index>
      </div>
    </Show>
  );
}
