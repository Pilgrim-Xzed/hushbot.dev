import type { Bot, Message, MessageBlock, QuestionBlock, ToolBlock } from "@hush/contracts";
import { INTRO_TEXT_BLOCK_ID, toolLabel } from "@hush/contracts";
import type { Accessor } from "solid-js";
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
  untrack,
} from "solid-js";
import { ChatImage } from "./ChatImage";
import { botArt } from "./lib/bot-identity";
import { isRunActive } from "./lib/chat-state";
import { Markdown, MarkdownStream } from "./lib/markdown";
import type { MessageReceipt } from "./lib/message-receipt";
import { getMessageReceipts } from "./lib/message-receipt";
import type { QuestionAnswer, QuestionState } from "./lib/question";
import { messageText } from "./lib/question";
import { createEventListener, createMediaQuery, Keyed } from "./lib/solid";
import type { BotChat } from "./lib/workspace-store";
import { QuestionCard } from "./QuestionCard";
import { Shield } from "./Shield";

/** Sends the owner's answer to a question; resolves false when nothing was sent, already explained. */
export type AnswerQuestion = (
  messageId: string,
  blockId: string,
  answer: QuestionAnswer,
) => Promise<boolean>;

type ChatThreadProps = {
  bot: Bot;
  chat: BotChat;
  /** Without it a question shows, but nothing can answer it from the card. */
  onAnswer?: AnswerQuestion;
  /**
   * The bot was created moments ago on this screen: its introduction arrives
   * as a message would, typing first. A later visit shows it at once.
   */
  revealIntro?: boolean;
  /** The introduction has arrived, or had nothing to reveal; the reveal is spent. */
  onIntroRevealed?: () => void;
};

/** How long a bot just created types before its introduction arrives. */
export const INTRO_TYPING_MS = 1_200;
/** What the live status line says while the bot's words appear. */
const TYPING = "Typing";

/** The introduction a new bot is revealing: typing, then arriving. */
type IntroArrival = { messageId: string; typing: boolean };

/** A new bot's chat holds only its introduction until the owner answers it. */
function introductionOf(messages: readonly Message[]): Message | undefined {
  const [first] = messages;
  return messages.length === 1 &&
    first?.role === "bot" &&
    first.blocks.some((block) => block.kind === "text" && block.id === INTRO_TEXT_BLOCK_ID)
    ? first
    : undefined;
}

type TextBlock = Extract<MessageBlock, { kind: "text" }>;
type ImageBlock = Extract<MessageBlock, { kind: "image" }>;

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
    const blocks = props.chat.live?.message.blocks ?? [];
    // Words still arriving: it types until they close, for a tool or the step's end.
    const tail = blocks.at(-1);
    if (tail?.kind === "text" && tail.status === "streaming" && tail.text.trim()) return TYPING;
    const running = blocks.findLast(
      (block): block is ToolBlock => block.kind === "tool" && block.status === "running",
    );
    return running ? (ACTIVITY_LABELS[toolLabel(running.name)] ?? "Thinking") : "Thinking";
  });
  const receipts = createMemo(() => getMessageReceipts(props.chat.messages, props.chat.run));
  const latestId = createMemo(() => props.chat.messages.at(-1)?.id);

  const reducedMotion = createMediaQuery("(prefers-reduced-motion: reduce)");
  const introArrival = (): IntroArrival | undefined => {
    if (!props.revealIntro || reducedMotion()) return undefined;
    const intro = introductionOf(props.chat.messages);
    return intro && { messageId: intro.id, typing: true };
  };
  // Read before the first paint, so the greeting never shows before its typing.
  const [arrival, setArrival] = createSignal(untrack(introArrival));
  let typingTimer: number | undefined;
  createEffect(
    on(
      () => props.revealIntro === true,
      (reveal) => {
        if (!reveal) return;
        const typing = untrack(() => (arrival()?.typing ? arrival() : introArrival()));
        if (!typing) {
          props.onIntroRevealed?.();
          return;
        }
        setArrival(typing);
        window.clearTimeout(typingTimer);
        typingTimer = window.setTimeout(() => {
          typingTimer = undefined;
          setArrival({ ...typing, typing: false });
          props.onIntroRevealed?.();
        }, INTRO_TYPING_MS);
      },
    ),
  );
  // Left mid-reveal, the introduction is simply there next time.
  const leave = () => {
    if (typingTimer === undefined) return;
    window.clearTimeout(typingTimer);
    typingTimer = undefined;
    props.onIntroRevealed?.();
  };
  onCleanup(leave);
  // The thread stays as the owner moves between bots: a reveal belongs to its
  // own bot, and any later visit shows the introduction at once.
  createEffect(
    on(
      botId,
      () => {
        leave();
        setArrival(undefined);
      },
      { defer: true },
    ),
  );
  // The owner's message right after a bot's: what answered any question it asked.
  const replyTo = (index: number) => {
    const next = props.chat.messages[index + 1];
    return next?.role === "user" ? messageText(next) : undefined;
  };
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
                latest={latestId() === message.id}
                arriving={arrival()?.messageId === message.id}
                typing={
                  arrival()?.messageId === message.id &&
                  arrival()?.typing === true &&
                  latestId() === message.id
                }
                activityLabel={activityLabel()}
                reply={replyTo(index())}
                onAnswer={props.onAnswer}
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

/** A block's place in the reply. Tool calls and recorded steps are the bot's own work, never shown. */
type Segment = { kind: "text" | "image" | "question"; at: number };

function segmentsOf(blocks: readonly MessageBlock[]): Segment[] {
  const segments: Segment[] = [];
  for (let at = 0; at < blocks.length; at += 1) {
    const kind = blocks[at]?.kind;
    if (kind === "text" || kind === "image" || kind === "question") segments.push({ kind, at });
  }
  return segments;
}

/** The reply ends in a question, however its tool call settles after it: nothing works on below it. */
function asksLast(blocks: readonly MessageBlock[]): boolean {
  return blocks.findLast((block) => block.kind !== "tool")?.kind === "question";
}

function MessageRow(props: {
  bot: Bot;
  chat: BotChat;
  message: Message;
  newDay: boolean;
  receipt: MessageReceipt | null;
  /** The active run's reply: its tools are in progress and it works until its answer is visible. */
  active: boolean;
  /** The conversation's last message: only its question is still the owner's to answer. */
  latest: boolean;
  /** A new bot's introduction, entering as it is revealed. */
  arriving: boolean;
  /** The introduction is still being typed: only the status line shows. */
  typing: boolean;
  activityLabel: string;
  /** The owner's message that came next, kept in a question answered in their own words. */
  reply: string | undefined;
  onAnswer: AnswerQuestion | undefined;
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
  const segments = createMemo(() => segmentsOf(shown().blocks));
  // A question already here when the row first showed is history and sits
  // still; one asked live, or an introduction's as it arrives, enters.
  const settled = new Set(
    untrack(() => shown().blocks.flatMap((block) => (block.kind === "question" ? [block.id] : []))),
  );
  // The status line stays through the reply's words, typing, until the run ends or asks.
  const working = () => props.active && !asksLast(shown().blocks);
  // Open while it ends the conversation and nothing runs, or while the reply
  // asking it settles: shown open then, though it waits to be answerable.
  const questionState = (block: QuestionBlock): QuestionState =>
    block.answer
      ? "answered"
      : props.latest && (props.active || !isRunActive(props.chat))
        ? "open"
        : "passed";
  const answer = (blockId: string, given: QuestionAnswer) =>
    props.onAnswer ? props.onAnswer(props.message.id, blockId, given) : Promise.resolve(false);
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
        data-arriving={props.arriving || undefined}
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
          <Show when={!props.typing} fallback={<ThinkingLine label={TYPING} />}>
            <Switch>
              <Match when={props.message.role === "user" && text().trim()}>
                <div class="msg-bubble">
                  <p class="msg-text">{text()}</p>
                </div>
              </Match>
              <Match when={props.message.role === "bot"}>
                <Index each={segments()}>
                  {(segment) => {
                    const question = () => shown().blocks[segment().at] as QuestionBlock;
                    return (
                      <Switch>
                        <Match when={segment().kind === "text"}>
                          <TextBubble
                            block={shown().blocks[segment().at] as TextBlock}
                            streamed={streamed()}
                          />
                        </Match>
                        <Match when={segment().kind === "image"}>
                          <ChatImage
                            botId={props.bot.id}
                            image={shown().blocks[segment().at] as ImageBlock}
                          />
                        </Match>
                        <Match when={segment().kind === "question"}>
                          <QuestionCard
                            block={question()}
                            state={questionState(question())}
                            entering={props.arriving || !settled.has(question().id)}
                            reply={props.reply}
                            disabled={props.active || !props.onAnswer}
                            onAnswer={(given) => answer(question().id, given)}
                          />
                        </Match>
                      </Switch>
                    );
                  }}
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
          </Show>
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

/** What the live status line says while a tool runs. */
const ACTIVITY_LABELS: Record<string, string> = {
  Shell: "Running a command",
  "Look at screen": "Looking at the screen",
  "Use desktop": "Using the computer",
  "Read file": "Reading a file",
  "Write file": "Writing a file",
  "List files": "Browsing files",
  "Ask owner": "Waiting for you",
  "List spaces": "Reviewing spaces",
  "Search pages": "Searching pages",
  "Read page": "Reading a page",
  "Write page": "Updating a page",
  "Create space": "Creating a space",
  "Read skill": "Reading instructions",
  "Check mailbox": "Checking the mailbox",
  "Browse mail": "Browsing mail",
  "Read mail": "Reading a conversation",
};

/** Each activity stays up at least this long, so a quick tool still reads before the line moves on. */
export const ACTIVITY_DWELL_MS = 800;
/** How long a finished state takes to roll away. */
const ROLL_OUT_MS = 220;
/** States the line rests in between activities; they hold no one up. */
const RESTING = new Set(["Thinking", "Queued"]);
/** Activities waiting their turn; older ones give way, so the line never lags far behind. */
const PENDING_MAX = 3;

/**
 * The label to show: the source, paced so every activity is seen for its
 * dwell. Activities that finished meanwhile queue up in order; a "Thinking"
 * between two of them is a breath, not a state worth holding.
 */
function createPacedLabel(source: Accessor<string>): Accessor<string> {
  const [shown, setShown] = createSignal(untrack(source));
  let since = Date.now();
  let pending: string[] = [];
  let timer: number | undefined;

  const drain = () => {
    timer = undefined;
    const next = pending.shift();
    if (next === undefined) return;
    setShown(next);
    since = Date.now();
    if (pending.length > 0) timer = window.setTimeout(drain, ACTIVITY_DWELL_MS);
  };

  createEffect(
    on(
      source,
      (label) => {
        if (pending.at(-1) !== undefined && RESTING.has(pending.at(-1) as string)) pending.pop();
        if (label === (pending.at(-1) ?? shown())) return;
        pending = [...pending, label].slice(-PENDING_MAX);
        if (timer !== undefined) return;
        const held = RESTING.has(shown()) ? 0 : since + ACTIVITY_DWELL_MS - Date.now();
        if (held <= 0) drain();
        else timer = window.setTimeout(drain, held);
      },
      { defer: true },
    ),
  );
  onCleanup(() => window.clearTimeout(timer));
  return shown;
}

/** What the bot is doing now; each new state rolls up into place as the last one rolls away. */
function ThinkingLine(props: { label: string }) {
  const label = createPacedLabel(() => props.label);
  const [leaving, setLeaving] = createSignal<{ text: string }>();
  // Not deferred: the first run must record the label the next one replaces.
  createEffect(
    on(label, (_next, previous) => {
      if (previous === undefined) return;
      setLeaving({ text: previous });
      const timer = window.setTimeout(() => setLeaving(undefined), ROLL_OUT_MS);
      onCleanup(() => window.clearTimeout(timer));
    }),
  );
  return (
    <div class="chat-activity">
      <ActivityMark />
      <span class="activity-ticker">
        <Show when={leaving()} keyed>
          {(gone) => (
            <span class="activity-label" data-leaving aria-hidden="true">
              {gone.text}
            </span>
          )}
        </Show>
        <span class="activity-now" role="status" aria-live="polite">
          <Keyed by={label}>{(text) => <span class="activity-label">{text}</span>}</Keyed>
        </span>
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
