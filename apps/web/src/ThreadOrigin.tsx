import type { Bot, Message } from "@hush/contracts";
import { createEffect, createSignal, on, onCleanup, Show } from "solid-js";
import { messageText } from "./lib/question";
import { rpc } from "./lib/rpc";

/** Read-only context: a thread never duplicates the source reply's interactive cards. */
export function ThreadOrigin(props: {
  thread: Bot;
  sourceName: string;
  sourceMessage?: Message;
  onSource: (botId: string, messageId: string) => void;
}) {
  const [message, setMessage] = createSignal<Message>();
  const [failed, setFailed] = createSignal(false);
  const [attempt, setAttempt] = createSignal(0);
  createEffect(
    on([() => props.thread.id, () => props.sourceMessage, attempt], () => {
      let cancelled = false;
      setMessage(props.sourceMessage);
      setFailed(false);
      const botId = props.thread.threadSourceBotId;
      const messageId = props.thread.threadSourceMessageId;
      if (!props.sourceMessage && botId && messageId) {
        void rpc.chat.get({ botId }).then(
          (snapshot) => {
            if (cancelled) return;
            const source = snapshot.messages.find((item) => item.id === messageId);
            setMessage(source);
            setFailed(!source);
          },
          () => {
            if (!cancelled) setFailed(true);
          },
        );
      }
      onCleanup(() => {
        cancelled = true;
      });
    }),
  );
  return (
    <aside class="thread-origin" aria-label="Original reply">
      <div class="thread-origin-heading">
        <span>Thread with {props.sourceName}</span>
        <button
          type="button"
          class="text-btn"
          onClick={() => {
            const botId = props.thread.threadSourceBotId;
            const messageId = props.thread.threadSourceMessageId;
            if (botId && messageId) props.onSource(botId, messageId);
          }}
        >
          Original reply <span aria-hidden="true">↗</span>
        </button>
      </div>
      <Show
        when={message()}
        fallback={
          <p role="status">
            {failed() ? "Couldn’t load the original reply. " : "Loading reply…"}
            <Show when={failed()}>
              <button class="text-btn" type="button" onClick={() => setAttempt((n) => n + 1)}>
                Try again
              </button>
            </Show>
          </p>
        }
      >
        {(source) => <blockquote>{messageText(source())}</blockquote>}
      </Show>
    </aside>
  );
}
