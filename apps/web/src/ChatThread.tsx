import type {
  AppRequestBlock,
  Bot,
  CodingBlock,
  ComputerAppId,
  MarketingBlock,
  MarketingResponse,
  Message,
  MessageBlock,
  QuestionBlock,
  SeoBlock,
  SiteBlock,
  ToolBlock,
  WorkflowBlock,
} from "@hush/contracts";
import {
  appRequestIsPending,
  COMPUTER_APPS,
  INTRO_TEXT_BLOCK_ID,
  isWorkingTool,
  productSiteHost,
  runOutcomeLabel,
  toolCallTally,
  toolLabel,
} from "@hush/contracts";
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
import type { AppRequestState, OpenRequestedApp, RespondToAppRequest } from "./AppRequestCard";
import { AppRequestCard, createAppRequestState } from "./AppRequestCard";
import { useChatDocumentItems, useChatDocuments } from "./ChatDocuments";
import { ChatImage } from "./ChatImage";
import { CodingWorkflow } from "./CodingWorkflow";
import { botArt } from "./lib/bot-identity";
import type { RunActivity } from "./lib/chat-state";
import { isRunActive } from "./lib/chat-state";
import { Markdown, StableMarkdown } from "./lib/markdown";
import { isSilent, lastSpoken, narrationBoundary, replyLayout } from "./lib/message-content";
import type { QuestionAnswer, QuestionState } from "./lib/question";
import { awaitsAnswer, messageText, pendingCard } from "./lib/question";
import { createEventListener, createMediaQuery, Keyed } from "./lib/solid";
import type { BotChat } from "./lib/workspace-store";
import type { RespondToMarketing } from "./MarketingCard";
import { MarketingCard } from "./MarketingCard";
import { QuestionCard } from "./QuestionCard";
import { SeoWorkflow } from "./SeoWorkflow";
import { Shield } from "./Shield";
import { WorkflowCard } from "./WorkflowCard";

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
  onMarketingResponse?: RespondToMarketing;
  /** Opens an app's private sign-in on this bot's computer, from a confirmed plan's chips. */
  onConnectApp?: ((appId: ComputerAppId) => void) | undefined;
  onOpenApp?: OpenRequestedApp;
  onAppResponse?: RespondToAppRequest;
  /**
   * The bot was created moments ago on this screen: its introduction arrives
   * as a message would, typing first. A later visit shows it at once.
   */
  revealIntro?: boolean;
  /** The introduction has arrived, or had nothing to reveal; the reveal is spent. */
  onIntroRevealed?: () => void;
  /**
   * Hands the bot its owner's website again after a research run failed or
   * stopped; the card's Try again calls it with the site from their message,
   * only on the conversation's last reply while nothing runs. A rejection
   * tells the card the send failed.
   */
  onRetryResearch?: (url: string) => void | Promise<void>;
  onReplyInThread?: (messageId: string) => Promise<void>;
  threadForMessage?: (messageId: string) => Bot | undefined;
  focusMessageId?: string;
};

/** How long a bot just created types before its introduction arrives. */
export const INTRO_TYPING_MS = 1_200;
/** What the live status line says while the bot's words appear. */
export const TYPING = "Typing";
/** What it says while a question or app request stands with the owner. */
export const WAITING = runOutcomeLabel({ status: "done", outcome: "awaiting_input" });

const isSite = (block: MessageBlock): block is SiteBlock => block.kind === "site";
const isWorkflow = (block: MessageBlock): block is WorkflowBlock => block.kind === "workflow";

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

/**
 * What the bot is doing now, in the words the chat shows: queued, the tool
 * at work, or typing. The reply row, the heading under the bot's name and
 * the work card all say the same thing from this one place.
 */
export function activityLabelOf(chat: RunActivity): string {
  if (chat.run?.status === "queued" && chat.live === null) return "Queued";
  const blocks = chat.live?.message.blocks ?? [];
  // An open text block: the bot is writing, and its words arrive whole when
  // it closes, for a tool call or the step's end. Nothing of them shows before.
  // After a working call they may be notes the steps fold, and an answer
  // shows only with the run's end: the bot is still at work, not typing to you.
  const tail = blocks.at(-1);
  if (tail?.kind === "text" && tail.status === "streaming")
    return blocks.some(isWorkingTool) ? "Thinking" : TYPING;
  const running = blocks.findLast(
    (block): block is ToolBlock => block.kind === "tool" && block.status === "running",
  );
  return running ? (ACTIVITY_LABELS[toolLabel(running.name)] ?? "Thinking") : "Thinking";
}

/**
 * Changes each time a bubble lands in the live reply. The status line drops
 * whatever it still had to say then: the words are the news, and a label for
 * a state that ended before them would read as a contradiction under them.
 */
export function bubbleKeyOf(chat: RunActivity): string {
  const blocks = chat.live?.message.blocks ?? [];
  let landed = 0;
  for (const at of replyLayout(blocks, true).said) {
    const block = blocks[at];
    if (block?.kind === "text" && block.status === "done") landed += 1;
  }
  return `${chat.live?.runId ?? chat.run?.id ?? ""}:${landed}`;
}

/** Hidden progress and computer events must not reformat or measure the transcript. */
export function ChatThread(props: ChatThreadProps) {
  let scroller!: HTMLDivElement;
  let transcript!: HTMLDivElement;
  let stuck = true;
  let pinnedAt = Number.NEGATIVE_INFINITY;
  let gestureAt = Number.NEGATIVE_INFINITY;
  const transcriptId = createUniqueId();
  const [awayFromLatest, setAwayFromLatest] = createSignal(false);
  let focusedMessageKey: string | undefined;

  const pin = () => {
    scroller.scrollTop = scroller.scrollHeight;
    pinnedAt = Date.now();
  };

  const botId = createMemo(() => props.bot.id);
  const appStates = new Map<string, AppRequestState>();
  const appState = (id: string) => {
    if (!appStates.has(id)) appStates.set(id, createAppRequestState());
    return appStates.get(id)!;
  };
  createEffect(on(botId, () => appStates.clear(), { defer: true }));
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

  createEffect(() => {
    const messageId = props.focusMessageId;
    if (!messageId) {
      focusedMessageKey = undefined;
      return;
    }
    const key = `${props.bot.id}:${messageId}`;
    if (key === focusedMessageKey || !props.chat.loaded) return;
    // Reading the list also retries a jump after its snapshot arrives.
    if (!props.chat.messages.some((message) => message.id === messageId)) return;
    const row = [...scroller.querySelectorAll<HTMLElement>("[data-message-id]")].find(
      (element) => element.dataset.messageId === messageId,
    );
    if (!row) return;
    focusedMessageKey = key;
    stuck = false;
    gestureAt = Date.now();
    row.scrollIntoView?.({ block: "center" });
    row.focus({ preventScroll: true });
    setAwayFromLatest(true);
  });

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
  const activityLabel = createMemo(() => activityLabelOf(props.chat));
  const bubbleKey = createMemo(() => bubbleKeyOf(props.chat));
  // The run ended on a card that waits for the owner: the card is the state
  // on screen, and this says it once for readers who cannot see it.
  const settledWaiting = createMemo(
    () =>
      !isRunActive(props.chat) &&
      awaitsAnswer({ run: props.chat.run, message: lastSpoken(props.chat.messages) ?? null }),
  );
  // A silent scheduled occurrence since leaves the last reply that spoke the latest.
  const latestId = createMemo(() => lastSpoken(props.chat.messages)?.id);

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
  // The owner's message right before a bot's: the website its research read.
  const siteBefore = (index: number) => {
    const previous = props.chat.messages[index - 1];
    return previous?.role === "user" ? previous.blocks.find(isSite)?.url : undefined;
  };
  // The run's reply carries a workflow card that already says how the run ended: it failed or
  // stopped (one still running after its run is shown stopped), or the run achieved its work or
  // waits on its owner. A card that only ran its phases to the end says nothing of a run that
  // ended short.
  const workflowSays = createMemo(() => {
    const run = props.chat.run;
    if (!run) return false;
    const workflow = props.chat.messages
      .findLast((message) => message.role === "bot" && message.runId === run.id)
      ?.blocks.find(isWorkflow);
    return (
      workflow !== undefined &&
      (workflow.status !== "done" || run.outcome === "achieved" || run.outcome === "awaiting_input")
    );
  });
  // The card the latest reply ended on is the state on screen; the sr-only line says it once.
  const cardOnScreen = createMemo(
    () => settledWaiting() && pendingCard(lastSpoken(props.chat.messages)),
  );
  // How the latest run ended, in one line: nothing while it runs, nothing for a result
  // that speaks for itself, nothing a workflow card or a card on screen already says.
  const settledLine = createMemo(() => {
    const run = props.chat.run;
    if (!run || isRunActive(props.chat) || workflowSays() || cardOnScreen()) return "";
    const reply = props.chat.messages.findLast(
      (message) => message.role === "bot" && message.runId === run.id,
    );
    return runOutcomeLabel(
      run,
      run.outcome === "stopped" ? toolCallTally(reply?.blocks ?? []) : undefined,
    );
  });
  // A settled reply with nothing to show (no blocks, or only the bot's tool calls) says nothing
  // on its own; the settled line says how its run ended. A reply claimed before its run is
  // announced has not settled: it stays, to fill in place.
  const emptySettledReply = (message: Message, index: number) =>
    message.role === "bot" &&
    segmentsOf(message.blocks).every((segment) => segment.kind === "steps") &&
    message.outcome === undefined &&
    shellId() !== message.id &&
    (message.runId === props.chat.run?.id || index < props.chat.messages.length - 1);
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
              <Show
                when={!emptySettledReply(message, index())}
                fallback={
                  <Show when={newDay(index())}>
                    <DayLabel createdAt={message.createdAt} />
                  </Show>
                }
              >
                <Show
                  when={!isSilent(message)}
                  fallback={<QuietRow message={message} newDay={newDay(index())} />}
                >
                  <MessageRow
                    bot={props.bot}
                    chat={props.chat}
                    message={message}
                    newDay={newDay(index())}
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
                    site={siteBefore(index())}
                    onAnswer={props.onAnswer}
                    onMarketingResponse={props.onMarketingResponse}
                    onConnectApp={props.onConnectApp}
                    onOpenApp={props.onOpenApp}
                    onAppResponse={props.onAppResponse}
                    onRetryResearch={props.onRetryResearch}
                    onReplyInThread={props.onReplyInThread}
                    hasThread={props.threadForMessage?.(message.id) !== undefined}
                    appState={appState}
                  />
                </Show>
              </Show>
            )}
          </For>
          <Switch>
            <Match when={liveRow() && activeRunId()} keyed>
              {(_runId) => (
                <article
                  class="msg msg-bot msg-live-row"
                  aria-label={`${props.bot.name}'s response`}
                >
                  <img class="msg-avatar" src={botArt(props.bot)} alt="" />
                  <div class="msg-body">
                    <div class="msg-author">
                      <strong>{props.bot.name}</strong>
                    </div>
                    <ThinkingLine label={activityLabel()} resetKey={bubbleKey()} />
                  </div>
                </article>
              )}
            </Match>
            <Match when={settledLine()}>
              {(line) => (
                <p
                  class={
                    props.chat.run?.outcome === "failed" || props.chat.run?.status === "failed"
                      ? "thread-failed"
                      : "thread-stopped"
                  }
                  data-outcome={props.chat.run?.outcome ?? props.chat.run?.status}
                  role="status"
                >
                  {line()}
                </p>
              )}
            </Match>
          </Switch>
        </div>
      </div>
      <Show when={cardOnScreen()}>
        <span class="sr-only" role="status">
          {WAITING}
        </span>
      </Show>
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

/**
 * A block's place in the reply. Tool calls and recorded steps are the bot's
 * own work: never a message, folded into one line of steps once it settles.
 */
type Segment = {
  kind:
    | "text"
    | "image"
    | "question"
    | "marketing"
    | "app"
    | "workflow"
    | "seo"
    | "coding"
    | "steps";
  at: number;
  /** Words that are not a message (notes, narration a card tells): they keep their place, so what follows keeps its own. */
  hidden?: boolean;
  /** For the steps line: the calls and notes it folds. */
  steps?: readonly number[];
};

/**
 * Which of the bot's words show: its messages, with the notes between its
 * tool calls folded into its steps; only its answer after its last working
 * tool call (its narration before it is the card's to tell); or none while
 * the card tells it live.
 */
type Narration = "said" | "final" | "none";

function segmentsOf(
  blocks: readonly MessageBlock[],
  narration: Narration = "said",
  active = false,
): Segment[] {
  const segments: Segment[] = [];
  const boundary = narration === "final" ? narrationBoundary(blocks) : -1;
  // The steps line has its place from the first call on, so the answer that
  // lands below it when the run settles keeps its own.
  const layout = narration === "said" ? replyLayout(blocks, active) : undefined;
  for (let at = 0; at < blocks.length; at += 1) {
    const kind = blocks[at]?.kind;
    if (layout && at === layout.stepsAt) segments.push({ kind: "steps", at, steps: layout.steps });
    if (kind === "text") {
      const hidden = layout ? !layout.said.has(at) : narration === "none" || at <= boundary;
      segments.push(hidden ? { kind, at, hidden } : { kind, at });
      continue;
    }
    if (
      kind === "image" ||
      kind === "question" ||
      kind === "marketing" ||
      kind === "app" ||
      kind === "seo" ||
      kind === "coding" ||
      kind === "workflow"
    )
      segments.push({ kind, at });
  }
  return segments;
}

/** The reply ends in a question, however its tool call settles after it: nothing works on below it. */
function asksLast(blocks: readonly MessageBlock[]): boolean {
  const last = blocks.findLast((block) => block.kind !== "tool");
  return (
    last?.kind === "question" ||
    (last?.kind === "marketing" && !last.auto) ||
    last?.kind === "app" ||
    last?.kind === "seo" ||
    last?.kind === "coding"
  );
}

/** Keep durable review content in history and Copy; its receipt is enough in the owner's bubble. */
function marketingReceiptLabel(response: MarketingResponse): string {
  const version = `v${response.version}`;
  switch (response.action) {
    case "confirm": {
      if (response.snapshot.type === "plan") {
        const count = response.snapshot.channels.length;
        return `Confirmed campaign plan · ${count} ${count === 1 ? "channel" : "channels"} · ${version}`;
      }
      return `Confirmed product brief · ${version}`;
    }
    case "approve": {
      const count = response.selectedIds?.length ?? 0;
      return `Approved ${count} ${count === 1 ? "draft" : "drafts"} · ${version}`;
    }
    case "revise":
      return `Requested changes · ${version}`;
    case "experiment":
      return `Selected next experiment · ${version}`;
    case "authorize": {
      const count = response.selectedIds?.length ?? 0;
      return `Authorized ${count} ${count === 1 ? "item" : "items"} · ${version}`;
    }
    case "apply": {
      const count = response.selectedIds?.length ?? 0;
      return `Applied ${count} ${count === 1 ? "fix" : "fixes"} · ${version}`;
    }
  }
}

function MessageRow(props: {
  bot: Bot;
  chat: BotChat;
  message: Message;
  newDay: boolean;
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
  /** The website the owner handed over right before this reply, which its research read. */
  site: string | undefined;
  onAnswer: AnswerQuestion | undefined;
  onMarketingResponse: RespondToMarketing | undefined;
  onConnectApp: ((appId: ComputerAppId) => void) | undefined;
  onOpenApp: OpenRequestedApp | undefined;
  onAppResponse: RespondToAppRequest | undefined;
  onRetryResearch: ((url: string) => void | Promise<void>) | undefined;
  onReplyInThread: ((messageId: string) => Promise<void>) | undefined;
  hasThread: boolean;
  appState: (id: string) => AppRequestState;
}) {
  const [openingThread, setOpeningThread] = createSignal(false);
  const [threadFailed, setThreadFailed] = createSignal(false);
  const openThread = async () => {
    if (openingThread() || !props.onReplyInThread) return;
    setOpeningThread(true);
    setThreadFailed(false);
    try {
      await props.onReplyInThread(props.message.id);
    } catch {
      setThreadFailed(true);
    } finally {
      setOpeningThread(false);
    }
  };
  // The running copy of this message, while its run writes it.
  const live = () => {
    const running = props.chat.live;
    return running !== null && running.message.id === props.message.id ? running.message : null;
  };
  // It stands in for the stored shell. A memo, so a live change elsewhere reaches no stored row.
  const shown = createMemo(() => live() ?? props.message);
  // A reply written while on screen keeps the DOM it has when the stored copy
  // takes over, so its renderer is chosen the moment the live copy appears
  // (the shell has no prose yet) and never swapped back. A memo, read before
  // any bubble mounts in the same update; the shell's `message.created` can
  // precede `run.started`, so the run at mount says nothing.
  const arrivedLive = createMemo<boolean>((was) => was || live() !== null, false);
  const date = () => new Date(props.message.createdAt);
  const text = createMemo(() => messageText(shown()));
  // The owner's bubble shows a review or app decision as its receipt; the saved words stay for Copy.
  const ownerText = createMemo(() =>
    shown()
      .blocks.map((block) =>
        block.kind === "text" && block.marketingReceipt
          ? marketingReceiptLabel(block.marketingReceipt.response)
          : block.kind === "text" && block.appReceipt
            ? `${block.appReceipt.response.action === "continue" ? "Check access to" : "Continue without"} ${COMPUTER_APPS.find((app) => app.id === block.appReceipt?.appId)?.name ?? block.appReceipt.appId}`
            : messageText({ blocks: [block] }),
      )
      .filter(Boolean)
      .join("\n"),
  );
  const scheduled = () => props.message.role === "user" && props.message.scheduleId !== undefined;
  // The owner's website, when that is what their message is.
  const site = () => shown().blocks.find(isSite)?.url;
  // A reply the server worked around: its card tells the work, so the words
  // that narrated it stay out, live and settled alike.
  const workflow = () => shown().blocks.some(isWorkflow);
  // The documents the reply carries: its workflow card offers them once the work is done.
  const documents = createMemo(() =>
    shown().blocks.filter((block): block is MarketingBlock => block.kind === "marketing"),
  );
  const segments = createMemo(() =>
    segmentsOf(
      shown().blocks,
      workflow() ? (props.active ? "none" : "final") : "said",
      props.active,
    ),
  );
  // A question, review or card already here when the row first showed is
  // history and sits still; one asked live, or an introduction's as it
  // arrives, enters.
  const settled = new Set(
    untrack(() =>
      shown().blocks.flatMap((block) =>
        block.kind === "question" || block.kind === "marketing" || block.kind === "workflow"
          ? [block.id]
          : [],
      ),
    ),
  );
  // The status line stays through the reply's words, typing, until the run
  // ends or asks; a reply with a workflow card has the card for that.
  const working = () => props.active && !asksLast(shown().blocks) && !workflow();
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
        <DayLabel createdAt={props.message.createdAt} />
      </Show>
      <article
        class={`msg msg-${props.message.role}`}
        data-message-id={props.message.id}
        tabindex={-1}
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
        <Show when={props.message.role === "user"}>
          <span class="msg-owner-avatar" aria-hidden="true">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <circle cx="12" cy="8.5" r="3" />
              <path d="M5.5 20v-1.5a6.5 6.5 0 0 1 13 0V20" />
            </svg>
          </span>
        </Show>
        <div class="msg-body">
          <div class="msg-author">
            <strong>
              {scheduled() ? "Schedule" : props.message.role === "user" ? "You" : props.bot.name}
            </strong>
            <Show when={!props.typing}>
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
              </div>
            </Show>
          </div>
          <Show when={!props.typing} fallback={<ThinkingLine label={TYPING} />}>
            <Switch>
              <Match when={props.message.role === "user" && text().trim()}>
                <Show
                  when={site()}
                  fallback={
                    <div class="msg-bubble">
                      <p class="msg-text">{ownerText()}</p>
                    </div>
                  }
                >
                  {(url) => <SiteChip url={url()} />}
                </Show>
              </Match>
              <Match when={props.message.role === "bot"}>
                <Index each={segments()}>
                  {(segment) => {
                    const question = () => shown().blocks[segment().at] as QuestionBlock;
                    const marketing = () => shown().blocks[segment().at] as MarketingBlock;
                    const app = () => shown().blocks[segment().at] as AppRequestBlock;
                    const seo = () => shown().blocks[segment().at] as SeoBlock;
                    const coding = () => shown().blocks[segment().at] as CodingBlock;
                    // The workflow this place last held: a card being removed (the
                    // live copy gone before its stored one, another conversation)
                    // still reads the block it stood for.
                    const held = createMemo<WorkflowBlock | undefined>((last) => {
                      const block = shown().blocks[segment().at];
                      return block?.kind === "workflow" ? block : last;
                    });
                    const card = () => held() as WorkflowBlock;
                    return (
                      <Switch>
                        <Match when={segment().kind === "coding"}>
                          <CodingWorkflow
                            botId={props.bot.parentBotId ?? props.bot.id}
                            block={coding()}
                          />
                        </Match>
                        <Match when={segment().kind === "seo"}>
                          <SeoWorkflow
                            botId={props.bot.parentBotId ?? props.bot.id}
                            block={seo()}
                            disabled={props.active || isRunActive(props.chat)}
                          />
                        </Match>
                        <Match when={segment().kind === "workflow"}>
                          <WorkflowCard
                            block={card()}
                            createdAt={props.message.createdAt}
                            active={props.active}
                            activity={props.activityLabel}
                            run={props.chat.run}
                            runId={props.message.runId}
                            documents={documents()}
                            entering={props.arriving || !settled.has(card().id)}
                            onRetry={
                              props.latest &&
                              props.site !== undefined &&
                              props.onRetryResearch &&
                              !isRunActive(props.chat)
                                ? () => props.onRetryResearch?.(props.site as string)
                                : undefined
                            }
                          />
                        </Match>
                        <Match when={segment().kind === "steps" && !props.active}>
                          <ReplySteps blocks={shown().blocks} steps={segment().steps ?? []} />
                        </Match>
                        <Match when={segment().kind === "text" && !segment().hidden}>
                          <TextBubble
                            block={shown().blocks[segment().at] as TextBlock}
                            arrivedLive={arrivedLive()}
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
                        <Match when={segment().kind === "marketing"}>
                          <MarketingCard
                            block={marketing()}
                            entering={props.arriving || !settled.has(marketing().id)}
                            state={
                              marketing().response ? "answered" : props.latest ? "open" : "passed"
                            }
                            disabled={
                              props.active || isRunActive(props.chat) || !props.onMarketingResponse
                            }
                            onRespond={(answer, nonce) =>
                              props.onMarketingResponse
                                ? props.onMarketingResponse(props.message.id, answer, nonce)
                                : Promise.resolve(false)
                            }
                            onConnectApp={props.onConnectApp}
                          />
                        </Match>
                        <Match when={segment().kind === "app"}>
                          <AppRequestCard
                            block={app()}
                            state={
                              app().response
                                ? "answered"
                                : appRequestIsPending(
                                      props.chat.messages,
                                      props.message.id,
                                      app().id,
                                    )
                                  ? "open"
                                  : "passed"
                            }
                            working={props.appState(app().id)}
                            disabled={
                              props.active || isRunActive(props.chat) || !props.onAppResponse
                            }
                            computerAvailable={props.chat.computer !== "unavailable"}
                            signIn={props.chat.control.signIn}
                            onOpen={() =>
                              props.onOpenApp
                                ? props.onOpenApp(props.message.id, app().id)
                                : Promise.resolve(false)
                            }
                            onRespond={(answer, nonce) =>
                              props.onAppResponse
                                ? props.onAppResponse(props.message.id, answer, nonce)
                                : Promise.resolve(false)
                            }
                          />
                        </Match>
                      </Switch>
                    );
                  }}
                </Index>
              </Match>
            </Switch>
            <Show when={working()}>
              <ThinkingLine label={props.activityLabel} resetKey={bubbleKeyOf(props.chat)} />
            </Show>
            <div class="msg-footer">
              <Show
                when={
                  props.onReplyInThread &&
                  props.message.role === "bot" &&
                  !props.active &&
                  !live() &&
                  text().trim()
                }
              >
                <button
                  type="button"
                  class="msg-thread-reply"
                  disabled={openingThread()}
                  onClick={() => void openThread()}
                >
                  <svg viewBox="0 0 20 20" aria-hidden="true">
                    <path d="M4 3h12v9H9l-5 4V3Z" />
                    <path d="M7 6h6M7 9h4" />
                  </svg>
                  {openingThread()
                    ? "Opening…"
                    : props.hasThread
                      ? "Open thread"
                      : "Reply in thread"}
                </button>
                <Show when={threadFailed()}>
                  <span class="msg-thread-error" role="alert">
                    Couldn’t open thread. Try again.
                  </span>
                </Show>
              </Show>
              <Show when={text().trim()}>
                <CopyMessage text={text()} response={props.message.role === "bot"} />
              </Show>
            </div>
          </Show>
        </div>
      </article>
    </>
  );
}

/** The day a stretch of the conversation happened on, before its first message. */
function DayLabel(props: { createdAt: string }) {
  return (
    <div class="thread-day">
      <time class="thread-day-label" datetime={props.createdAt}>
        {dateFormatter.format(new Date(props.createdAt))}
      </time>
    </div>
  );
}

/**
 * A scheduled occurrence that had nothing to say: its instruction shows
 * nothing, its reply one muted line with the time, so the owner can see the
 * schedule fired without being spoken to. The Schedule panel says why.
 */
function QuietRow(props: { message: Message; newDay: boolean }) {
  return (
    <>
      <Show when={props.newDay}>
        <DayLabel createdAt={props.message.createdAt} />
      </Show>
      <Show when={props.message.role === "bot"}>
        <div class="thread-quiet" data-outcome={props.message.outcome}>
          <span class="thread-quiet-label">
            Checked ·{" "}
            <time datetime={props.message.createdAt}>
              {timeFormatter.format(new Date(props.message.createdAt))}
            </time>
          </span>
        </div>
      </Show>
    </>
  );
}

/**
 * The owner's website as their message: a globe and the host, a link that
 * opens outside when the address is secure, and otherwise the address on
 * hover. A long address ends in an ellipsis; the link and its title keep it
 * whole. Nothing is fetched from the site.
 */
function SiteChip(props: { url: string }) {
  const host = () => productSiteHost(props.url);
  const contents = () => (
    <>
      <GlobeGlyph />
      <span class="msg-site-host">{host()}</span>
    </>
  );
  return (
    <Show
      when={props.url.startsWith("https:")}
      fallback={
        <span class="msg-bubble msg-site" title={props.url}>
          {contents()}
        </span>
      }
    >
      <a
        class="msg-bubble msg-site"
        href={props.url}
        title={props.url}
        target="_blank"
        rel="noopener noreferrer"
      >
        {contents()}
      </a>
    </Show>
  );
}

/** A website: the owner's chip and the workflow that read it carry the same globe. */
export function GlobeGlyph() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="6" />
      <path d="M2 8h12M8 2c2 2 2 10 0 12M8 2c-2 2-2 10 0 12" />
    </svg>
  );
}

/**
 * Prose at a fixed position in the reply, shown whole once its block has
 * closed: a block still open is the bot typing, and the status line says so.
 * Empty text leaves no bubble.
 */
function TextBubble(props: { block: TextBlock; arrivedLive: boolean }) {
  const renderInline = useChatDocuments();
  const renderListItem = useChatDocumentItems();
  // Only the text itself reaches the renderer: a block swapped for its stored copy parses nothing.
  const source = createMemo(() => (props.block.status === "streaming" ? "" : props.block.text));
  return (
    <Show when={source().trim()}>
      <div class="msg-bubble">
        <div class="msg-text msg-markdown">
          <Show
            when={props.arrivedLive}
            fallback={
              <Markdown
                source={source()}
                renderInline={renderInline}
                renderListItem={renderListItem}
              />
            }
          >
            <StableMarkdown
              source={source()}
              renderInline={renderInline}
              renderListItem={renderListItem}
            />
          </Show>
        </div>
      </div>
    </Show>
  );
}

/** One line of the folded steps: a call (repeats of it in a row counted), or a note the bot wrote between calls. */
type StepEntry =
  | { kind: "call"; label: string; count: number; status: ToolBlock["status"] }
  | { kind: "note"; text: string };

function stepEntries(blocks: readonly MessageBlock[], steps: readonly number[]): StepEntry[] {
  const entries: StepEntry[] = [];
  for (const at of steps) {
    const block = blocks[at];
    if (block?.kind === "text") {
      if (block.text.trim()) entries.push({ kind: "note", text: block.text });
      continue;
    }
    if (block?.kind !== "tool") continue;
    const label = toolLabel(block.name);
    const previous = entries.at(-1);
    if (previous?.kind === "call" && previous.label === label && previous.status === block.status)
      previous.count += 1;
    else entries.push({ kind: "call", label, count: 1, status: block.status });
  }
  return entries;
}

/**
 * The bot's own work in a settled reply, kept out of the conversation: one
 * quiet line counting its calls, opened on demand to the calls and the notes
 * it wrote between them. Nothing inside renders until it is opened.
 */
function ReplySteps(props: { blocks: readonly MessageBlock[]; steps: readonly number[] }) {
  const [open, setOpen] = createSignal(false);
  const calls = () => props.steps.filter((at) => props.blocks[at]?.kind === "tool").length;
  const entries = createMemo(() => (open() ? stepEntries(props.blocks, props.steps) : []));
  return (
    <details class="msg-steps" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>
        <svg class="msg-steps-chevron" viewBox="0 0 24 24" aria-hidden="true">
          <path d="m9 5 7 7-7 7" />
        </svg>
        <span>{calls() === 1 ? "1 step" : `${calls()} steps`}</span>
      </summary>
      <Show when={open()}>
        <ol>
          <For each={entries()}>
            {(entry) =>
              entry.kind === "note" ? (
                <li class="msg-steps-note">
                  <Markdown source={entry.text} />
                </li>
              ) : (
                <li>
                  <span class="msg-steps-mark" aria-hidden="true" />
                  <span>{entry.label}</span>
                  <Show when={entry.count > 1}>
                    <small>×{entry.count}</small>
                  </Show>
                  <Show when={entry.status === "error" || entry.status === "stopped"}>
                    <small>{entry.status === "error" ? "failed" : "stopped"}</small>
                  </Show>
                </li>
              )
            }
          </For>
        </ol>
      </Show>
    </details>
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

/** What the live status line says while a tool runs. */
const ACTIVITY_LABELS: Record<string, string> = {
  Shell: "Running a command",
  "Look at screen": "Looking at the screen",
  "Use desktop": "Using the computer",
  "Read file": "Reading a file",
  "Write file": "Writing a file",
  "List files": "Browsing files",
  Ask: WAITING,
  "Ask owner": WAITING,
  "Open app": WAITING,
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
 * between two of them is a breath, not a state worth holding. A change of
 * `resetKey` (a bubble landed) drops the queue and shows the source at once.
 */
function createPacedLabel(source: Accessor<string>, resetKey?: Accessor<string>): Accessor<string> {
  const [shown, setShown] = createSignal(untrack(source));
  let since = Date.now();
  let pending: string[] = [];
  let timer: number | undefined;

  if (resetKey) {
    // A memo, so a reply's blocks changing without a bubble landing resets nothing.
    const landed = createMemo(resetKey);
    createEffect(
      on(
        landed,
        () => {
          pending = [];
          window.clearTimeout(timer);
          timer = undefined;
          setShown(untrack(source));
          since = Date.now();
        },
        { defer: true },
      ),
    );
  }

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

/** What the bot is doing now: a small mark and the paced label beside it. */
export function ThinkingLine(props: { label: string; resetKey?: string }) {
  return (
    <div class="chat-activity">
      <ActivityMark />
      <ActivityTicker label={props.label} resetKey={props.resetKey} />
    </div>
  );
}

/**
 * The label alone, paced and rolling: each new state rolls up into place as
 * the last one rolls away, and the one now showing is announced, unless
 * another ticker on the page already announces the same words.
 */
export function ActivityTicker(props: { label: string; announce?: boolean; resetKey?: string }) {
  const label = createPacedLabel(
    () => props.label,
    () => props.resetKey ?? "",
  );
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
    <span class="activity-ticker">
      <Show when={leaving()} keyed>
        {(gone) => (
          <span class="activity-label" data-leaving aria-hidden="true">
            {gone.text}
          </span>
        )}
      </Show>
      <span
        class="activity-now"
        role={props.announce === false ? undefined : "status"}
        aria-live={props.announce === false ? undefined : "polite"}
        aria-hidden={props.announce === false || undefined}
      >
        <Keyed by={label}>{(text) => <span class="activity-label">{text}</span>}</Keyed>
      </span>
    </span>
  );
}

/** CSS animates only this small mark; no timers or transcript renders for the loader. */
export function ActivityMark() {
  return (
    <span class="activity-mark" aria-hidden="true">
      <i />
      <i />
      <i />
      <i />
    </span>
  );
}
