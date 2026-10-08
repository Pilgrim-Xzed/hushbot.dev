import type { Bot, Message, Run } from "@hush/contracts";
import {
  Fragment,
  memo,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ChatImage } from "./ChatImage";
import { botArt } from "./lib/bot-identity";
import type { ChatState, LiveStep } from "./lib/chat-store";
import { isRunActive } from "./lib/chat-store";
import { Markdown } from "./lib/markdown";
import type { MessageReceipt } from "./lib/message-receipt";
import { getMessageReceipts } from "./lib/message-receipt";
import { Shield } from "./Shield";

type ChatThreadProps = {
  bot: Bot;
  chat: ChatState;
};

/** Hidden progress and computer events must not reformat or measure the transcript. */
export function ChatThread(props: ChatThreadProps) {
  return <ChatTranscript {...props} />;
}

const ChatTranscript = memo(
  ChatTranscriptContent,
  (previous, next) =>
    previous.bot === next.bot &&
    previous.chat.messages === next.chat.messages &&
    previous.chat.run === next.chat.run &&
    previous.chat.liveRunId === next.chat.liveRunId &&
    previous.chat.liveSteps === next.chat.liveSteps,
);

function ChatTranscriptContent({ bot, chat }: ChatThreadProps) {
  const scroller = useRef<HTMLDivElement>(null);
  const transcript = useRef<HTMLDivElement>(null);
  const stuck = useRef(true);
  const transcriptId = useId();
  const [awayFromLatest, setAwayFromLatest] = useState(false);

  // A different conversation starts at its latest message, even if the last one was scrolled up.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset the scroll preference when the bot changes
  useLayoutEffect(() => {
    stuck.current = true;
    setAwayFromLatest(false);
  }, [bot.id]);

  // Follow new content unless the reader scrolled up.
  // biome-ignore lint/correctness/useExhaustiveDependencies: follow only changes that affect visible conversation content
  useLayoutEffect(() => {
    const node = scroller.current;
    if (node && stuck.current) node.scrollTop = node.scrollHeight;
  }, [chat.messages, chat.run, chat.liveRunId, chat.liveSteps, bot.id]);

  useEffect(() => {
    const node = scroller.current;
    const content = transcript.current;
    if (!node || !content || typeof ResizeObserver === "undefined") return;
    // Opening a pane can rewrap existing messages without changing the chat state.
    const observer = new ResizeObserver(() => {
      const height = node.scrollHeight;
      if (stuck.current) node.scrollTop = height;
      // If a wider pane makes everything fit again, there is no older scroll position to keep.
      if (height - node.scrollTop - node.clientHeight < 48) {
        stuck.current = true;
        setAwayFromLatest(false);
      }
    });
    observer.observe(node);
    observer.observe(content);
    return () => observer.disconnect();
  }, []);

  const activeRunId = chat.liveRunId ?? chat.run?.id;
  const hasDurableReply = useMemo(
    () =>
      activeRunId !== undefined &&
      chat.messages.some((message) => message.role === "bot" && message.runId === activeRunId),
    [chat.messages, activeRunId],
  );
  // The final message can precede the terminal event; don't invent another empty response.
  const live = isRunActive(chat) && !hasDurableReply;
  const waiting = chat.run?.status === "queued" && chat.liveRunId === null;
  const activeStep = chat.liveSteps.findLast((step) => step.status === "running");
  const activityLabel = waiting ? "Queued" : activeActivityLabel(activeStep);

  return (
    <div className="thread-shell">
      <div
        className="thread"
        id={transcriptId}
        role="log"
        aria-label={`Conversation with ${bot.name}`}
        aria-live="polite"
        aria-relevant="additions"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: Keyboard scrolling and focus from Latest need a focusable transcript.
        tabIndex={0}
        ref={scroller}
        onScroll={() => {
          const node = scroller.current;
          if (!node) return;
          stuck.current = node.scrollHeight - node.scrollTop - node.clientHeight < 48;
          setAwayFromLatest(!stuck.current);
        }}
      >
        <div className="thread-content" ref={transcript}>
          <StoredMessages bot={bot} messages={chat.messages} run={chat.run} />
          {live ? (
            <article
              key={activeRunId}
              className="msg msg-bot msg-live-row"
              aria-label={`${bot.name}'s response`}
            >
              <div className="msg-body">
                <ThinkingLine label={activityLabel} />
              </div>
            </article>
          ) : (
            <>
              {!hasDurableReply && chat.liveSteps.length > 0 ? (
                <StepsLine steps={chat.liveSteps} />
              ) : null}
              {chat.run?.status === "failed" ? (
                <p className="thread-failed" role="status">
                  Something went wrong.
                </p>
              ) : chat.run?.status === "cancelled" ? (
                <p className="thread-stopped" role="status">
                  Response stopped.
                </p>
              ) : null}
            </>
          )}
        </div>
      </div>
      {awayFromLatest ? (
        <button
          type="button"
          className="thread-latest"
          aria-label="Return to latest message"
          aria-controls={transcriptId}
          onClick={() => {
            const node = scroller.current;
            if (!node) return;
            stuck.current = true;
            node.scrollTop = node.scrollHeight;
            setAwayFromLatest(false);
            node.focus({ preventScroll: true });
          }}
        >
          <svg viewBox="0 0 20 20" aria-hidden="true">
            <path d="M10 4v12m-5-5 5 5 5-5" />
          </svg>
          Latest
        </button>
      ) : null}
    </div>
  );
}

/** A live delta never revisits the durable transcript or its Markdown. */
const StoredMessages = memo(function StoredMessages({
  bot,
  messages,
  run,
}: {
  bot: Bot;
  messages: readonly Message[];
  run: Run | null;
}) {
  const receipts = useMemo(() => getMessageReceipts(messages, run), [messages, run]);
  return messages.map((message, index) => {
    const previous = messages[index - 1];
    const newDay =
      !previous ||
      new Date(previous.createdAt).toDateString() !== new Date(message.createdAt).toDateString();
    return (
      <StoredMessage
        key={message.id}
        bot={bot}
        message={message}
        newDay={newDay}
        receipt={receipts[index] ?? null}
      />
    );
  });
});

const StoredMessage = memo(
  function StoredMessage({
    bot,
    message,
    newDay,
    receipt,
  }: {
    bot: Bot;
    message: Message;
    newDay: boolean;
    receipt: MessageReceipt | null;
  }) {
    const date = new Date(message.createdAt);
    const text = messageText(message);
    const scheduled = message.role === "user" && message.scheduleId !== undefined;
    const activity = message.blocks.filter((block) => block.kind === "steps");
    const steps = activity.flatMap((block) => block.steps);
    // Separate activity blocks may overlap; only a recorded total can claim elapsed time.
    const activityDuration = activity.length === 1 ? activity[0]?.durationMs : undefined;
    return (
      <>
        {newDay ? (
          <div className="thread-day">
            <time className="thread-day-label" dateTime={message.createdAt}>
              {dateFormatter.format(date)}
            </time>
          </div>
        ) : null}
        <article
          className={`msg msg-${message.role}`}
          data-scheduled={scheduled || undefined}
          aria-label={
            scheduled
              ? "Scheduled message"
              : message.role === "user"
                ? "Your message"
                : `${bot.name}'s message`
          }
        >
          {message.role === "bot" ? <img className="msg-avatar" src={botArt(bot)} alt="" /> : null}
          <div className="msg-body">
            {message.role === "bot" ? <span className="msg-author">{bot.name}</span> : null}
            {message.role === "bot" && steps.length > 0 ? (
              <StepsLine steps={steps} durationMs={activityDuration} />
            ) : null}
            {message.role === "user" && text.trim() ? (
              <div className="msg-bubble">
                <p className="msg-text">{text}</p>
              </div>
            ) : message.role === "bot" ? (
              message.blocks.map((block, blockIndex) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: blocks are append-only within a stored message
                <Fragment key={blockIndex}>
                  {block.kind === "text" && block.text.trim() ? (
                    <div className="msg-bubble">
                      <div className="msg-text msg-markdown">
                        <Markdown source={block.text} />
                      </div>
                    </div>
                  ) : block.kind === "image" ? (
                    <ChatImage key={`${bot.id}:${block.imageId}`} botId={bot.id} image={block} />
                  ) : null}
                </Fragment>
              ))
            ) : null}
            <div className="msg-footer">
              <div className="msg-meta">
                {/* Only what was recorded when the reply was written, never today's model. */}
                {message.role === "bot" && message.inference === "confidential" ? (
                  <Shield label="Private inference" />
                ) : null}
                {scheduled ? <span className="msg-scheduled">Scheduled · </span> : null}
                <time
                  className="msg-time"
                  dateTime={message.createdAt}
                  title={`${dateFormatter.format(date)}, ${timeFormatter.format(date)}`}
                >
                  {timeFormatter.format(date)}
                </time>
                {receipt ? <DeliveryReceipt receipt={receipt} /> : null}
              </div>
              {text.trim() ? <CopyMessage text={text} response={message.role === "bot"} /> : null}
            </div>
          </div>
          {message.role === "user" ? (
            <span className="msg-owner-avatar" aria-hidden="true">
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <circle cx="12" cy="8.5" r="3" />
                <path d="M5.5 20v-1.5a6.5 6.5 0 0 1 13 0V20" />
              </svg>
            </span>
          ) : null}
        </article>
      </>
    );
  },
  (previous, next) =>
    previous.bot === next.bot &&
    previous.message === next.message &&
    previous.newDay === next.newDay &&
    previous.receipt?.delivery === next.receipt?.delivery &&
    previous.receipt?.runStatus === next.receipt?.runStatus,
);

function CopyMessage({ text, response }: { text: string; response: boolean }) {
  const [state, setState] = useState<"idle" | "copying" | "copied" | "failed">("idle");
  const pending = useRef(false);
  const label = response ? "Copy response" : "Copy message";

  useEffect(() => {
    if (state !== "copied") return;
    const timeout = window.setTimeout(() => setState("idle"), 2_000);
    return () => window.clearTimeout(timeout);
  }, [state]);

  return (
    <div className="msg-actions">
      <button
        type="button"
        className="msg-copy"
        aria-label={label}
        aria-disabled={state === "copying" || undefined}
        title={label}
        data-copied={state === "copied" || undefined}
        onClick={async () => {
          if (pending.current) return;
          pending.current = true;
          setState("copying");
          try {
            if (!navigator.clipboard?.writeText) {
              setState("failed");
              return;
            }
            // The clipboard is written only on an explicit action. Never retain or log its content.
            await navigator.clipboard.writeText(text);
            setState("copied");
          } catch {
            setState("failed");
          } finally {
            pending.current = false;
          }
        }}
      >
        <svg viewBox="0 0 20 20" aria-hidden="true">
          {state === "copied" ? (
            <path d="m4 10 4 4 8-8" />
          ) : (
            <>
              <rect x="7" y="7" width="9" height="10" rx="2" />
              <path d="M12 7V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h2" />
            </>
          )}
        </svg>
      </button>
      {state === "copied" || state === "failed" ? (
        <span
          className="msg-copy-feedback"
          role="status"
          data-error={state === "failed" || undefined}
        >
          {state === "copied" ? "Copied" : "Couldn’t copy. Select the text to copy it."}
        </span>
      ) : null}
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

function DeliveryReceipt({ receipt }: { receipt: MessageReceipt }) {
  return (
    <>
      <span className="msg-receipt" data-delivery={receipt.delivery}>
        <svg className="msg-receipt-icon" viewBox="0 0 16 12" aria-hidden="true">
          <path d="m1 6.5 3.5 3.5L10.5 2.5" />
          {receipt.delivery === "read" ? <path d="m6 6.5 3.5 3.5L15 2.5" /> : null}
        </svg>
        <span>{receipt.delivery === "read" ? "Read" : "Sent"}</span>
      </span>
      {receipt.runStatus ? (
        <span className="msg-run-status" data-status={receipt.runStatus}>
          {RUN_LABELS[receipt.runStatus]}
        </span>
      ) : null}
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

function activeActivityLabel(step: LiveStep | undefined): string {
  return step ? (ACTIVITY_LABELS[step.label]?.active ?? "Thinking") : "Thinking";
}

/** Recorded activity sits outside the reply and never assumes a legacy call succeeded. */
const StepsLine = memo(function StepsLine({
  steps,
  durationMs,
}: {
  steps: readonly LiveStep[];
  durationMs?: number;
}) {
  const failed = steps.some((step) => step.status === "error");
  const stopped = steps.some((step) => step.status === "stopped" || step.status === "running");
  return (
    <details className="steps">
      <summary>
        <svg className="steps-chevron" viewBox="0 0 16 16" aria-hidden="true">
          <path d="m6 4 4 4-4 4" />
        </svg>
        <span>Activity</span>
        {failed ? (
          <span className="steps-outcome" data-status="error">
            Failed
          </span>
        ) : stopped ? (
          <span className="steps-outcome">Stopped</span>
        ) : null}
        {durationMs !== undefined ? (
          <span className="steps-duration">{formatDuration(durationMs)}</span>
        ) : null}
      </summary>
      <ol className="steps-list">
        {steps.map((step, index) => {
          const status = step.status === "running" ? "stopped" : step.status;
          return (
            <li key={step.callId ?? index} className="step" data-status={status}>
              <span className="step-label">
                {ACTIVITY_LABELS[step.label]?.recorded ?? step.label}
                {step.count > 1 ? ` ×${step.count}` : ""}
              </span>
              <span className="step-status">
                {status === "complete"
                  ? "Complete"
                  : status === "error"
                    ? "Failed"
                    : status === "stopped"
                      ? "Stopped"
                      : "Recorded"}
              </span>
              {step.durationMs !== undefined ? (
                <span className="step-duration">{formatDuration(step.durationMs)}</span>
              ) : null}
            </li>
          );
        })}
      </ol>
    </details>
  );
});

const ThinkingLine = memo(function ThinkingLine({ label }: { label: string }) {
  return (
    <div className="chat-activity" role="status" aria-live="polite">
      <ActivityMark />
      <span className="activity-label" key={label}>
        {label}
      </span>
    </div>
  );
});

/** CSS animates only this small mark; no timers or transcript renders for the loader. */
function ActivityMark() {
  return (
    <span className="activity-mark" aria-hidden="true">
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
