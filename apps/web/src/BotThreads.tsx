import type { Bot, ChatPreview } from "@hush/contracts";
import { runOutcomeLabel } from "@hush/contracts";
import { createMemo, For, Match, Show, Switch } from "solid-js";
import { botArt } from "./lib/bot-identity";
import { formatUnread, unreadCount } from "./lib/chat-seen";
import { isStopping } from "./lib/chat-state";
import { awaitsAnswer, messageSummary } from "./lib/question";

type BotThreadsProps = {
  bots: readonly Bot[];
  threads: readonly Bot[];
  previews: Readonly<Record<string, ChatPreview>>;
  seen: Readonly<Record<string, number>>;
  loading: boolean;
  failed: boolean;
  onOpen: (botId: string) => void;
  onBack: () => void;
  onRetry?: () => void;
};

const dateFormatter = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });

function activityAt(thread: Bot, preview: ChatPreview | undefined): string {
  return [thread.createdAt, preview?.message?.createdAt, preview?.run?.createdAt]
    .filter((value): value is string => value !== undefined)
    .sort()
    .at(-1)!;
}

function previewText(preview: ChatPreview | undefined): string {
  if (!preview) return "Loading…";
  if (preview.run?.status === "queued") return "Queued";
  if (preview.run?.status === "running")
    return isStopping({ run: preview.run, live: null }) ? "Stopping…" : "Working…";
  if (preview.control?.request || awaitsAnswer(preview)) return "Needs you";
  const settled = preview.run ? runOutcomeLabel(preview.run) : "";
  if (settled) return settled;
  if (!preview.message) return "Continue the conversation";
  const summary = messageSummary(preview.message).replace(/\s+/g, " ").trim();
  if (!summary) return "Computer activity";
  return `${preview.message.role === "user" ? "You: " : ""}${summary}`;
}

/** Follow-ups keep the bot's identity and open in the same quiet chat surface. */
export function BotThreads(props: BotThreadsProps) {
  const botsById = createMemo(() => new Map(props.bots.map((bot) => [bot.id, bot])));
  const ordered = createMemo(() =>
    [...props.threads].sort((a, b) =>
      activityAt(b, props.previews[b.id]).localeCompare(activityAt(a, props.previews[a.id])),
    ),
  );
  return (
    <section class="bot-threads" aria-label="Threads">
      <header class="bot-threads-heading">
        <button type="button" class="icon-btn" aria-label="Back to chat" onClick={props.onBack}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="m14 6-6 6 6 6M8 12h12" />
          </svg>
        </button>
        <h1>Threads</h1>
      </header>
      <div class="bot-threads-content">
        <Switch>
          <Match when={props.failed}>
            <p class="bot-threads-state" role="alert">
              Couldn’t load threads.
              <Show when={props.onRetry}>
                <button type="button" class="text-btn" onClick={() => props.onRetry?.()}>
                  Try again
                </button>
              </Show>
            </p>
          </Match>
          <Match when={props.loading && ordered().length === 0}>
            <p class="bot-threads-state" role="status">
              Loading threads…
            </p>
          </Match>
          <Match when={ordered().length === 0}>
            <div class="bot-threads-empty">
              <svg viewBox="0 0 32 32" aria-hidden="true">
                <path d="M6 6h20v14H14l-8 6ZM11 11h10m-10 5h6" />
              </svg>
              <h2>Keep a thought going</h2>
              <p>Reply to a bot’s message to start a thread.</p>
              <button type="button" class="btn quiet" onClick={props.onBack}>
                Back to chat
              </button>
            </div>
          </Match>
        </Switch>
        <Show when={ordered().length > 0}>
          <ul class="bot-thread-list" aria-label="Bot threads">
            <For each={ordered()}>
              {(thread) => {
                const source = () =>
                  botsById().get(thread.threadSourceBotId ?? thread.parentBotId ?? "") ?? thread;
                const preview = () => props.previews[thread.id];
                const unread = () => unreadCount(props.seen[thread.id], preview()?.message?.seq);
                const date = () => activityAt(thread, preview());
                return (
                  <li>
                    <button
                      type="button"
                      class="bot-thread-row"
                      aria-label={`Open thread: ${thread.name}`}
                      aria-description={`${source().name}. ${previewText(preview())}${unread() > 0 ? `. ${unread()} unread` : ""}`}
                      data-unread={unread() > 0 || undefined}
                      onClick={() => props.onOpen(thread.id)}
                    >
                      <img class="bot-thread-avatar" src={botArt(source())} alt="" />
                      <span class="bot-thread-copy">
                        <span class="bot-thread-source">{source().name}</span>
                        <strong class="bot-thread-title">{thread.name}</strong>
                        <span class="bot-thread-preview">{previewText(preview())}</span>
                      </span>
                      <span class="bot-thread-meta" aria-hidden="true">
                        <time datetime={date()}>{dateFormatter.format(new Date(date()))}</time>
                        <Show when={unread() > 0}>
                          <span class="bot-thread-unread">{formatUnread(unread())}</span>
                        </Show>
                      </span>
                    </button>
                  </li>
                );
              }}
            </For>
          </ul>
        </Show>
      </div>
    </section>
  );
}
