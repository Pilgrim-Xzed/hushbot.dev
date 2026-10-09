import type { Bot, Message, MessageBlock, ToolBlock } from "@hush/contracts";
import { toolLabel } from "@hush/contracts";
import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  Index,
  Match,
  on,
  onCleanup,
  onMount,
  Show,
  Switch,
} from "solid-js";
import { ChatImage } from "./ChatImage";
import { botArt } from "./lib/bot-identity";
import { isRunActive } from "./lib/chat-state";
import { Markdown, MarkdownStream } from "./lib/markdown";
import type { MessageReceipt } from "./lib/message-receipt";
import { getMessageReceipts } from "./lib/message-receipt";
import { createEventListener, restartAnimation } from "./lib/solid";
import type { BotChat } from "./lib/workspace-store";
import { Shield } from "./Shield";

type ChatThreadProps = {
  bot: Bot;
  chat: BotChat;
};

type TextBlock = Extract<MessageBlock, { kind: "text" }>;
type ImageBlock = Extract<MessageBlock, { kind: "image" }>;
type StepItem = Extract<MessageBlock, { kind: "steps" }>["steps"][number];

/** The reader is following the conversation while this close to its end. */
const STUCK_WITHIN_PX = 48;
/**
 * A scroll event this soon after the transcript moved itself is the browser
 * settling, not the reader leaving; one this soon after the reader's own input
 * is theirs, however recently the transcript moved.
 */
const GESTURE_GATE_MS = 250;
/** Input that scrolls the transcript: wheel and touch, the scrollbar, and keys on the focused log. */
const GESTURE_EVENTS = ["wheel", "touchstart", "pointerdown", "mousedown", "keydown"] as const;

/** Hidden progress and computer events must not reformat or measure the transcript. */
export function ChatThread(props: ChatThreadProps) {
  let scroller!: HTMLDivElement;
  let transcript!: HTMLDivElement;
  let stuck = true;
  let pinnedAt = Number.NEGATIVE_INFINITY;
  let gestureAt = Number.NEGATIVE_INFINITY;
  const transcriptId = createUniqueId();
  const [awayFromLatest, setAwayFromLatest] = createSignal(false);

  const pin = () => {
    scroller.scrollTop = scroller.scrollHeight;
    pinnedAt = Date.now();
  };

  const botId = createMemo(() => props.bot.id);
  // What can move the end of the conversation, as one value: a replaced chat
  // object with the same conversation changes nothing, and the computer
  // fields are never read. Text growing inside a block is re-pinned by the
  // resize observer below.
  const contentKey = createMemo(() => {
    const chat = props.chat;
    return [
      chat.messages.length,
      chat.messages[chat.messages.length - 1]?.id,
      chat.run?.id,
      chat.run?.status,
      chat.live?.runId,
      chat.live?.message.blocks.length,
    ].join("\u001f");
  });
  // Follow new content unless the reader scrolled up.
  createEffect(
    on([botId, contentKey], ([id], previous) => {
      // A different conversation starts at its latest message, even if the last one was scrolled up.
      if (previous !== undefined && previous[0] !== id) {
        stuck = true;
        setAwayFromLatest(false);
      }
      if (stuck) pin();
    }),
  );

  onMount(() => {
    // Streaming re-pins faster than the gate; only the reader's own input tells their scroll apart.
    const gesture = () => {
      gestureAt = Date.now();
    };
    for (const type of GESTURE_EVENTS) {
      createEventListener(scroller, type, gesture, { passive: true });
    }
    if (typeof ResizeObserver === "undefined") return;
    // Opening a pane can rewrap existing messages without changing the chat state.
    const observer = new ResizeObserver(() => {
      const height = scroller.scrollHeight;
      if (stuck) {
        scroller.scrollTop = height;
        pinnedAt = Date.now();
      }
      // If a wider pane makes everything fit again, there is no older scroll position to keep.
      if (height - scroller.scrollTop - scroller.clientHeight < STUCK_WITHIN_PX) {
        stuck = true;
        setAwayFromLatest(false);
      }
    });
    observer.observe(scroller);
    observer.observe(transcript);
    onCleanup(() => observer.disconnect());
  });

  const activeRunId = () => props.chat.live?.runId ?? props.chat.run?.id;
  /** The reply the active run claimed, once `message.created` delivered it. */
  const shellId = createMemo(() => {
    if (!isRunActive(props.chat)) return undefined;
    const runId = activeRunId();
    return props.chat.messages.findLast(
      (message) => message.role === "bot" && message.runId === runId,
    )?.id;
  });
  // The reply row carries the working indicator once it exists; before that a row of its own does.
  const liveRow = () => isRunActive(props.chat) && shellId() === undefined;
  const activityLabel = createMemo(() => {
    if (props.chat.run?.status === "queued" && props.chat.live === null) return "Queued";
    const running = props.chat.live?.message.blocks.findLast(
      (block): block is ToolBlock => block.kind === "tool" && block.status === "running",
    );
    return running ? (ACTIVITY_LABELS[toolLabel(running.name)]?.active ?? "Thinking") : "Thinking";
  });
  const receipts = createMemo(() => getMessageReceipts(props.chat.messages, props.chat.run));
  const newDay = (index: number) => {
    const previous = props.chat.messages[index - 1];
    const message = props.chat.messages[index];
    return (
      !previous ||
      message === undefined ||
      new Date(previous.createdAt).toDateString() !== new Date(message.createdAt).toDateString()
    );
  };

  return (
    <div class="thread-shell">
      <div
        class="thread"
        id={transcriptId}
        role="log"
        aria-label={`Conversation with ${props.bot.name}`}
        aria-live="polite"
        aria-relevant="additions"
        // Keyboard scrolling and focus from Latest need a focusable transcript.
        tabindex={0}
        ref={scroller}
        onScroll={() => {
          const atEnd =
            scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < STUCK_WITHIN_PX;
          const now = Date.now();
          const settling = now - pinnedAt < GESTURE_GATE_MS && now - gestureAt >= GESTURE_GATE_MS;
          if (!atEnd && settling) return;
          stuck = atEnd;
          setAwayFromLatest(!atEnd);
        }}
      >
        <div class="thread-content" ref={transcript}>
          <For each={props.chat.messages}>
            {(message, index) => (
              <MessageRow
                bot={props.bot}
                chat={props.chat}
                message={message}
                newDay={newDay(index())}
                receipt={receipts()[index()] ?? null}
                active={shellId() === message.id}
                activityLabel={activityLabel()}
              />
            )}
          </For>
          <Switch>
            <Match when={liveRow() && activeRunId()} keyed>
              {(_runId) => (
                <article
                  class="msg msg-bot msg-live-row"
                  aria-label={`${props.bot.name}'s response`}
                >
                  <div class="msg-body">
                    <ThinkingLine label={activityLabel()} />
                  </div>
                </article>
              )}
            </Match>
            <Match when={props.chat.run?.status === "failed"}>
              <p class="thread-failed" role="status">
                Something went wrong.
              </p>
            </Match>
            <Match when={props.chat.run?.status === "cancelled"}>
              <p class="thread-stopped" role="status">
                Response stopped.
              </p>
            </Match>
          </Switch>
        </div>
      </div>
      <Show when={awayFromLatest()}>
        <button
          type="button"
          class="thread-latest"
          aria-label="Return to latest message"
          aria-controls={transcriptId}
          onClick={() => {
            stuck = true;
            pin();
            setAwayFromLatest(false);
            scroller.focus({ preventScroll: true });
          }}
        >
          <svg viewBox="0 0 20 20" aria-hidden="true">
            <path d="M10 4v12m-5-5 5 5 5-5" />
          </svg>
          Latest
        </button>
      </Show>
    </div>
  );
}

/** A block's place in the reply; consecutive tool calls fold into one activity disclosure. */
type Segment =
  | { kind: "text"; at: number }
  | { kind: "image"; at: number }
  | { kind: "tools"; from: number; to: number };

function segmentsOf(blocks: readonly MessageBlock[]): Segment[] {
  const segments: Segment[] = [];
  for (let at = 0; at < blocks.length; at += 1) {
    const kind = blocks[at]?.kind;
    if (kind === "tool") {
      const last = segments[segments.length - 1];
      if (last?.kind === "tools" && last.to === at) last.to = at + 1;
      else segments.push({ kind: "tools", from: at, to: at + 1 });
    } else if (kind === "text" || kind === "image") {
      segments.push({ kind, at });
    }
  }
  return segments;
}

/** The reply has shown its answer: it ends in prose with content, or in the screenshots that close it. */
function hasVisibleTail(blocks: readonly MessageBlock[]): boolean {
  const last = blocks[blocks.length - 1];
  return last?.kind === "image" || (last?.kind === "text" && last.text.trim().length > 0);
}

function MessageRow(props: {
  bot: Bot;
  chat: BotChat;
  message: Message;
  newDay: boolean;
  receipt: MessageReceipt | null;
  /** The active run's reply: its tools are in progress and it works until its answer is visible. */
  active: boolean;
  activityLabel: string;
}) {
  // The running copy of this message, while it streams.
  const live = () => {
    const running = props.chat.live;
    return running !== null && running.message.id === props.message.id ? running.message : null;
  };
  // It stands in for the stored shell. A memo, so a live change elsewhere reaches no stored row.
  const shown = createMemo(() => live() ?? props.message);
  // A reply that streams keeps the DOM it has as text arrives and when the
  // stored copy takes over, so its renderer is chosen the moment the live copy
  // appears (the shell has no prose yet) and never swapped back. A memo, read
  // before any bubble mounts in the same update; the shell's `message.created`
  // can precede `run.started`, so the run at mount says nothing.
  const streamed = createMemo<boolean>((was) => was || live() !== null, false);
  const date = () => new Date(props.message.createdAt);
  const text = createMemo(() => messageText(shown()));
  const scheduled = () => props.message.role === "user" && props.message.scheduleId !== undefined;
  const legacy = createMemo(() => {
    const activity = shown().blocks.filter((block) => block.kind === "steps");
    return {
      steps: activity.flatMap((block) => block.steps),
      // Separate activity blocks may overlap; only a recorded total can claim elapsed time.
      durationMs: activity.length === 1 ? activity[0]?.durationMs : undefined,
    };
  });
  const segments = createMemo(() => segmentsOf(shown().blocks));
  const working = () => props.active && !hasVisibleTail(shown().blocks);
  return (
    <>
      <Show when={props.newDay}>
        <div class="thread-day">
          <time class="thread-day-label" datetime={props.message.createdAt}>
            {dateFormatter.format(date())}
          </time>
        </div>
      </Show>
      <article
        class={`msg msg-${props.message.role}`}
        data-scheduled={scheduled() || undefined}
        aria-label={
          scheduled()
            ? "Scheduled message"
            : props.message.role === "user"
              ? "Your message"
              : `${props.bot.name}'s message`
        }
      >
        <Show when={props.message.role === "bot"}>
          <img class="msg-avatar" src={botArt(props.bot)} alt="" />
        </Show>
        <div class="msg-body">
          <Show when={props.message.role === "bot"}>
            <span class="msg-author">{props.bot.name}</span>
          </Show>
          <Show when={props.message.role === "bot" && legacy().steps.length > 0}>
            <StepsLine steps={legacy().steps} durationMs={legacy().durationMs} />
          </Show>
          <Switch>
            <Match when={props.message.role === "user" && text().trim()}>
              <div class="msg-bubble">
                <p class="msg-text">{text()}</p>
              </div>
            </Match>
            <Match when={props.message.role === "bot"}>
              <Index each={segments()}>
                {(segment) => (
                  <Switch>
                    <Match when={segment().kind === "text"}>
                      <TextBubble
                        block={shown().blocks[(segment() as { at: number }).at] as TextBlock}
                        streamed={streamed()}
                      />
                    </Match>
                    <Match when={segment().kind === "tools"}>
                      <ToolSteps
                        blocks={
                          shown().blocks.slice(
                            (segment() as { from: number }).from,
                            (segment() as { to: number }).to,
                          ) as ToolBlock[]
                        }
                        live={props.active}
                      />
                    </Match>
                    <Match when={segment().kind === "image"}>
                      <ChatImage
                        botId={props.bot.id}
                        image={shown().blocks[(segment() as { at: number }).at] as ImageBlock}
                      />
                    </Match>
                  </Switch>
                )}
              </Index>
            </Match>
          </Switch>
          <Show when={working()}>
            <ThinkingLine label={props.activityLabel} />
          </Show>
          <div class="msg-footer">
            <div class="msg-meta">
              {/* Only what was recorded when the reply was written, never today's model. */}
              <Show
                when={props.message.role === "bot" && props.message.inference === "confidential"}
              >
                <Shield label="Private inference" />
              </Show>
              <Show when={scheduled()}>
                <span class="msg-scheduled">Scheduled · </span>
              </Show>
              <time
                class="msg-time"
                datetime={props.message.createdAt}
                title={`${dateFormatter.format(date())}, ${timeFormatter.format(date())}`}
              >
                {timeFormatter.format(date())}
              </time>
              <Show when={props.receipt}>
                {(receipt) => <DeliveryReceipt receipt={receipt()} />}
              </Show>
            </div>
            <Show when={text().trim()}>
              <CopyMessage text={text()} response={props.message.role === "bot"} />
            </Show>
          </div>
        </div>
        <Show when={props.message.role === "user"}>
          <span class="msg-owner-avatar" aria-hidden="true">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <circle cx="12" cy="8.5" r="3" />
              <path d="M5.5 20v-1.5a6.5 6.5 0 0 1 13 0V20" />
            </svg>
          </span>
        </Show>
      </article>
    </>
  );
}

/** Prose at a fixed position in the reply; empty text leaves no bubble. */
function TextBubble(props: { block: TextBlock; streamed: boolean }) {
  // Only the text itself reaches the renderer: a block swapped for its stored copy parses nothing.
  const source = createMemo(() => props.block.text);
  return (
    <Show when={source().trim()}>
      <div class="msg-bubble">
        <div class="msg-text msg-markdown">
          <Show when={props.streamed} fallback={<Markdown source={source()} />}>
            <MarkdownStream source={source()} live={props.block.status === "streaming"} />
          </Show>
        </div>
      </div>
    </Show>
  );
}

/** Consecutive tool calls, shown as one activity. */
function ToolSteps(props: { blocks: readonly ToolBlock[]; live: boolean }) {
  const steps = createMemo<StepItem[]>(() =>
    props.blocks.map((block) => ({
      label: toolLabel(block.name),
      count: 1,
      callId: block.callId,
      status: block.status,
      durationMs: block.durationMs,
    })),
  );
  return <StepsLine steps={steps()} live={props.live} />;
}

function CopyMessage(props: { text: string; response: boolean }) {
  const [state, setState] = createSignal<"idle" | "copying" | "copied" | "failed">("idle");
  let pending = false;
  const label = () => (props.response ? "Copy response" : "Copy message");

  createEffect(
    on(state, (current) => {
      if (current !== "copied") return;
      const timeout = window.setTimeout(() => setState("idle"), 2_000);
      onCleanup(() => window.clearTimeout(timeout));
    }),
  );

  return (
    <div class="msg-actions">
      <button
        type="button"
        class="msg-copy"
        aria-label={label()}
        aria-disabled={state() === "copying" || undefined}
        title={label()}
        data-copied={state() === "copied" || undefined}
        onClick={async () => {
          if (pending) return;
          pending = true;
          setState("copying");
          try {
            if (!navigator.clipboard?.writeText) {
              setState("failed");
              return;
            }
            // The clipboard is written only on an explicit action. Never retain or log its content.
            await navigator.clipboard.writeText(props.text);
            setState("copied");
          } catch {
            setState("failed");
          } finally {
            pending = false;
          }
        }}
      >
        <svg viewBox="0 0 20 20" aria-hidden="true">
          <Show
            when={state() === "copied"}
            fallback={
              <>
                <rect x="7" y="7" width="9" height="10" rx="2" />
                <path d="M12 7V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h2" />
              </>
            }
          >
            <path d="m4 10 4 4 8-8" />
          </Show>
        </svg>
      </button>
      <Show when={state() === "copied" || state() === "failed"}>
        <span
          class="msg-copy-feedback"
          role="status"
          data-error={state() === "failed" || undefined}
        >
          {state() === "copied" ? "Copied" : "Couldn’t copy. Select the text to copy it."}
        </span>
      </Show>
    </div>
  );
}

const dateFormatter = new Intl.DateTimeFormat(undefined, {
  day: "numeric",
  month: "short",
  year: "numeric",
});
const timeFormatter = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });

const RUN_LABELS = {
  queued: "Queued",
  running: "Replying",
  cancelled: "Stopped",
  failed: "Reply failed",
} as const;

function DeliveryReceipt(props: { receipt: MessageReceipt }) {
  return (
    <>
      <span class="msg-receipt" data-delivery={props.receipt.delivery}>
        <svg class="msg-receipt-icon" viewBox="0 0 16 12" aria-hidden="true">
          <path d="m1 6.5 3.5 3.5L10.5 2.5" />
          <Show when={props.receipt.delivery === "read"}>
            <path d="m6 6.5 3.5 3.5L15 2.5" />
          </Show>
        </svg>
        <span>{props.receipt.delivery === "read" ? "Read" : "Sent"}</span>
      </span>
      <Show when={props.receipt.runStatus}>
        {(status) => (
          <span class="msg-run-status" data-status={status()}>
            {RUN_LABELS[status()]}
          </span>
        )}
      </Show>
    </>
  );
}

function messageText(message: Message): string {
  return message.blocks
    .filter((block) => block.kind === "text")
    .map((block) => block.text)
    .join("\n");
}

const ACTIVITY_LABELS: Record<string, { active: string; recorded: string }> = {
  Shell: { active: "Running a command", recorded: "Command" },
  "Look at screen": { active: "Looking at the screen", recorded: "Screen capture" },
  "Use desktop": { active: "Using the computer", recorded: "Computer interaction" },
  "Read file": { active: "Reading a file", recorded: "Read file" },
  "Write file": { active: "Writing a file", recorded: "Write file" },
  "List files": { active: "Browsing files", recorded: "Browse files" },
  "Ask owner": { active: "Waiting for you", recorded: "Request input" },
  "List spaces": { active: "Reviewing spaces", recorded: "Review spaces" },
  "Search pages": { active: "Searching pages", recorded: "Search pages" },
  "Read page": { active: "Reading a page", recorded: "Read page" },
  "Write page": { active: "Updating a page", recorded: "Update page" },
  "Create space": { active: "Creating a space", recorded: "Create space" },
  "Read skill": { active: "Reading instructions", recorded: "Read instructions" },
  "Check mailbox": { active: "Checking the mailbox", recorded: "Check mailbox" },
  "Browse mail": { active: "Browsing mail", recorded: "Browse mail" },
  "Read mail": { active: "Reading a conversation", recorded: "Read mail" },
};

/**
 * Activity sits outside the reply and never assumes a legacy call succeeded. A
 * stored call still "running" was interrupted; only while the reply is live
 * is it in progress.
 */
function StepsLine(props: { steps: readonly StepItem[]; durationMs?: number; live?: boolean }) {
  const statusOf = (step: StepItem) =>
    step.status === "running" && !props.live ? "stopped" : step.status;
  const failed = () => props.steps.some((step) => step.status === "error");
  const stopped = () => props.steps.some((step) => statusOf(step) === "stopped");
  return (
    <details class="steps">
      <summary>
        <svg class="steps-chevron" viewBox="0 0 16 16" aria-hidden="true">
          <path d="m6 4 4 4-4 4" />
        </svg>
        <span>Activity</span>
        <Switch>
          <Match when={failed()}>
            <span class="steps-outcome" data-status="error">
              Failed
            </span>
          </Match>
          <Match when={stopped()}>
            <span class="steps-outcome">Stopped</span>
          </Match>
        </Switch>
        <Show when={props.durationMs !== undefined}>
          <span class="steps-duration">{formatDuration(props.durationMs as number)}</span>
        </Show>
      </summary>
      <ol class="steps-list">
        <Index each={props.steps}>
          {(step) => {
            const status = () => statusOf(step());
            return (
              <li class="step" data-status={status()}>
                <span class="step-label">
                  {ACTIVITY_LABELS[step().label]?.recorded ?? step().label}
                  {step().count > 1 ? ` ×${step().count}` : ""}
                </span>
                <span class="step-status">
                  {status() === "complete"
                    ? "Complete"
                    : status() === "error"
                      ? "Failed"
                      : status() === "stopped"
                        ? "Stopped"
                        : status() === "running"
                          ? "Running"
                          : "Recorded"}
                </span>
                <Show when={step().durationMs !== undefined}>
                  <span class="step-duration">{formatDuration(step().durationMs as number)}</span>
                </Show>
              </li>
            );
          }}
        </Index>
      </ol>
    </details>
  );
}

function ThinkingLine(props: { label: string }) {
  let label!: HTMLSpanElement;
  // Remounting under a new React key restarted the label's appear animation.
  createEffect(
    on(
      () => props.label,
      () => restartAnimation(label),
      { defer: true },
    ),
  );
  return (
    <div class="chat-activity" role="status" aria-live="polite">
      <ActivityMark />
      <span class="activity-label" ref={label}>
        {props.label}
      </span>
    </div>
  );
}

/** CSS animates only this small mark; no timers or transcript renders for the loader. */
function ActivityMark() {
  return (
    <span class="activity-mark" aria-hidden="true">
      <i />
      <i />
      <i />
      <i />
    </span>
  );
}

function formatDuration(ms: number): string {
  if (ms < 1000) return "<1s";
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}
