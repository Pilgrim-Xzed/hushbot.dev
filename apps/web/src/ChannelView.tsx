import type { Bot, Channel, ChannelMessage, TeamMember } from "@hush/contracts";
import { CHANNEL_MESSAGE_MAX_LENGTH, CHANNEL_MESSAGES_PAGE_SIZE } from "@hush/contracts";
import { ORPCError } from "@orpc/client";
import { createEffect, createSignal, For, on, onCleanup, Show } from "solid-js";
import { rpc } from "./lib/rpc";
import { createDocumentVisibility } from "./lib/solid";

type ChannelViewProps = {
  channel: Channel;
  onBack?: () => void;
  onUnavailable?: () => void;
};
type ChannelDetails = { channel: Channel; members: TeamMember[]; bots: Bot[] };
const timeFormat = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });
const dateFormat = new Intl.DateTimeFormat(undefined, {
  day: "numeric",
  month: "long",
  year: "numeric",
});

function accessLost(error: unknown): boolean {
  return (
    error instanceof ORPCError &&
    (error.code === "FORBIDDEN" || error.code === "NOT_FOUND" || error.code === "UNAUTHORIZED")
  );
}

/** Shared text messages only: adding a bot never starts its private task runner. */
export function ChannelView(props: ChannelViewProps) {
  const [details, setDetails] = createSignal<ChannelDetails | null>(null);
  const [messages, setMessages] = createSignal<ChannelMessage[]>([]);
  const [loading, setLoading] = createSignal(true);
  const [failed, setFailed] = createSignal(false);
  const [unavailable, setUnavailable] = createSignal(false);
  const [refreshFailed, setRefreshFailed] = createSignal(false);
  const [attempt, setAttempt] = createSignal(0);
  const [draft, setDraft] = createSignal("");
  const [sending, setSending] = createSignal(false);
  const [sendFailed, setSendFailed] = createSignal(false);
  const [showMembers, setShowMembers] = createSignal(false);
  const visible = createDocumentVisibility();
  let transcript: HTMLDivElement | undefined;
  let input: HTMLTextAreaElement | undefined;
  let generation = 0;
  let disposed = false;
  let stickToBottom = true;
  let fetchedThrough = 0;
  let pending: { channelId: string; text: string; clientNonce: string } | null = null;
  onCleanup(() => {
    disposed = true;
    generation += 1;
  });

  const clearAccess = () => {
    // In-flight sends and page reads must not restore content after revocation.
    generation += 1;
    setDetails(null);
    setMessages([]);
    setDraft("");
    setSending(false);
    setSendFailed(false);
    setRefreshFailed(false);
    pending = null;
    setUnavailable(true);
    setLoading(false);
    props.onUnavailable?.();
  };
  const mergeMessages = (incoming: ChannelMessage[]) => {
    setMessages((current) =>
      [...new Map([...current, ...incoming].map((message) => [message.id, message])).values()].sort(
        (a, b) => a.seq - b.seq,
      ),
    );
  };
  const readMessages = async (channelId: string, after: number, current: () => boolean) => {
    let cursor = after;
    while (current()) {
      const page = await rpc.channels.messages({ channelId, after: cursor });
      if (!current()) return;
      mergeMessages(page.messages);
      const next = page.messages.at(-1)?.seq ?? cursor;
      fetchedThrough = next;
      if (page.messages.length < CHANNEL_MESSAGES_PAGE_SIZE || next <= cursor) return;
      cursor = next;
    }
  };

  createEffect(
    on(
      () => props.channel.id,
      () => {
        setDraft("");
        pending = null;
        setSendFailed(false);
        setSending(false);
        setShowMembers(false);
        stickToBottom = true;
      },
    ),
  );

  createEffect(
    on([() => props.channel.id, attempt], ([channelId]) => {
      const currentGeneration = ++generation;
      let cancelled = false;
      const current = () => !cancelled && !disposed && generation === currentGeneration;
      setDetails(null);
      setMessages([]);
      setLoading(true);
      setFailed(false);
      setUnavailable(false);
      setRefreshFailed(false);
      fetchedThrough = 0;
      void (async () => {
        try {
          const loaded = await rpc.channels.get({ channelId });
          if (!current()) return;
          setDetails(loaded);
          await readMessages(channelId, 0, current);
          if (current()) setLoading(false);
        } catch (error) {
          if (!current()) return;
          if (accessLost(error)) clearAccess();
          else {
            setFailed(true);
            setLoading(false);
          }
        }
      })();
      onCleanup(() => {
        cancelled = true;
      });
    }),
  );

  createEffect(
    on(
      [() => props.channel.id, visible, loading, failed, unavailable],
      ([channelId, isVisible, isLoading, didFail, lostAccess]) => {
        if (!isVisible || isLoading || didFail || lostAccess) return;
        const currentGeneration = generation;
        let cancelled = false;
        let inFlight = false;
        const current = () => !cancelled && !disposed && generation === currentGeneration;
        const refresh = async () => {
          if (inFlight) return;
          inFlight = true;
          try {
            // Revalidate membership as well as messages so revocation removes the open history.
            const loaded = await rpc.channels.get({ channelId });
            if (!current()) return;
            setDetails(loaded);
            await readMessages(channelId, fetchedThrough, current);
            if (current()) setRefreshFailed(false);
          } catch (error) {
            if (!current()) return;
            if (accessLost(error)) clearAccess();
            else setRefreshFailed(true);
          } finally {
            inFlight = false;
          }
        };
        const timer = window.setInterval(() => {
          void refresh();
        }, 5000);
        onCleanup(() => {
          cancelled = true;
          window.clearInterval(timer);
        });
      },
    ),
  );

  createEffect(() => {
    messages();
    if (!stickToBottom) return;
    queueMicrotask(() => {
      if (!disposed && transcript && stickToBottom) transcript.scrollTop = transcript.scrollHeight;
    });
  });

  const memberLabel = (member: TeamMember, index: number) =>
    member.isYou ? "You" : member.role === "owner" ? "Owner" : `Member ${index + 1}`;
  const author = (message: ChannelMessage) => {
    const members = details()?.members ?? [];
    const index = members.findIndex((member) => member.id === message.authorMemberId);
    return index < 0 ? "Former member" : memberLabel(members[index]!, index);
  };
  const send = async () => {
    const text = draft().trim();
    if (
      sending() ||
      loading() ||
      failed() ||
      unavailable() ||
      !text ||
      text.length > CHANNEL_MESSAGE_MAX_LENGTH
    )
      return;
    const channelId = props.channel.id;
    const currentGeneration = generation;
    if (!pending || pending.channelId !== channelId || pending.text !== text)
      pending = { channelId, text, clientNonce: crypto.randomUUID() };
    const request = pending;
    setSending(true);
    setSendFailed(false);
    try {
      const { message } = await rpc.channels.send(request);
      if (disposed || generation !== currentGeneration) return;
      stickToBottom = true;
      mergeMessages([message]);
      pending = null;
      setDraft("");
    } catch (error) {
      if (disposed || generation !== currentGeneration) return;
      if (accessLost(error)) clearAccess();
      else setSendFailed(true);
    } finally {
      if (!disposed && generation === currentGeneration) {
        setSending(false);
        input?.focus();
      }
    }
  };
  const day = (message: ChannelMessage) => dateFormat.format(new Date(message.createdAt));
  const reload = () => {
    if (!sending()) setAttempt((value) => value + 1);
  };

  return (
    <section class="channel-view" aria-label={`${props.channel.name} channel`}>
      <header class="channel-topbar">
        <Show when={props.onBack}>
          <button
            type="button"
            class="channel-icon-button channel-back"
            aria-label="Open navigation"
            onClick={() => props.onBack?.()}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M4 6h16M4 12h16M4 18h16" />
            </svg>
          </button>
        </Show>
        <Show
          when={props.channel.visibility === "private"}
          fallback={
            <span class="channel-hash" aria-hidden="true">
              #
            </span>
          }
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <rect x="6" y="10" width="12" height="10" rx="2" />
            <path d="M8 10V7a4 4 0 0 1 8 0v3" />
          </svg>
        </Show>
        <h2>{props.channel.name}</h2>
        <span class="channel-visibility-label">
          {props.channel.visibility === "private" ? "Private" : "Public"}
        </span>
        <Show when={details()}>
          <button
            type="button"
            class="channel-members-toggle"
            aria-expanded={showMembers()}
            onClick={() => setShowMembers((value) => !value)}
          >
            {details()!.members.length + details()!.bots.length} members
          </button>
        </Show>
        <button
          type="button"
          class="channel-icon-button"
          aria-label="Refresh channel"
          disabled={loading() || sending()}
          onClick={reload}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M20 7v5h-5M4 17v-5h5M6 7a7 7 0 0 1 12-1l2 3M4 15l2 3a7 7 0 0 0 12-1" />
          </svg>
        </button>
      </header>
      <Show when={showMembers() && details()}>
        <section class="channel-members" aria-label="Channel members">
          <For each={details()!.members}>
            {(member, index) => <span>{memberLabel(member, index())}</span>}
          </For>
          <For each={details()!.bots}>
            {(bot) => (
              <span>
                {bot.name} <small>Bot</small>
              </span>
            )}
          </For>
          <Show when={details()!.bots.length > 0}>
            <p>Bot tasks stay in direct chats.</p>
          </Show>
        </section>
      </Show>
      <div
        ref={transcript}
        class="channel-transcript"
        role="log"
        aria-label={`Messages in ${props.channel.name}`}
        aria-live="polite"
        aria-busy={loading()}
        tabindex="0"
        onScroll={() => {
          if (transcript)
            stickToBottom =
              transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight < 80;
        }}
      >
        <Show when={loading()}>
          <p class="channel-state" role="status">
            Loading messages…
          </p>
        </Show>
        <Show when={unavailable()}>
          <p class="channel-state" role="alert">
            This channel is no longer available.
          </p>
        </Show>
        <Show when={failed()}>
          <p class="channel-state" role="alert">
            Couldn’t load messages.{" "}
            <button type="button" disabled={sending()} onClick={reload}>
              Try again
            </button>
          </p>
        </Show>
        <Show when={!loading() && !failed() && !unavailable() && messages().length === 0}>
          <div class="channel-empty">
            <h3>
              {props.channel.visibility === "private"
                ? "Private channel"
                : `# ${props.channel.name}`}
            </h3>
            <p>
              {props.channel.visibility === "private"
                ? "Only selected members can read and send messages here."
                : "Everyone in this workspace can read and send messages here."}
            </p>
          </div>
        </Show>
        <For each={messages()}>
          {(message, index) => (
            <>
              <Show when={index() === 0 || day(messages()[index() - 1]!) !== day(message)}>
                <div class="thread-day">
                  <span>{day(message)}</span>
                </div>
              </Show>
              <article
                class="channel-message"
                aria-label={
                  author(message) === "You" ? "Your message" : `${author(message)}'s message`
                }
              >
                <span class="channel-member-avatar" aria-hidden="true">
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <circle cx="12" cy="8.5" r="3" />
                    <path d="M5.5 20v-1.5a6.5 6.5 0 0 1 13 0V20" />
                  </svg>
                </span>
                <div>
                  <header>
                    <strong>{author(message)}</strong>
                    <time
                      datetime={message.createdAt}
                      title={`${day(message)}, ${timeFormat.format(new Date(message.createdAt))}`}
                    >
                      {timeFormat.format(new Date(message.createdAt))}
                    </time>
                  </header>
                  <p>{message.text}</p>
                </div>
              </article>
            </>
          )}
        </For>
      </div>
      <Show when={refreshFailed()}>
        <p class="channel-refresh-error" role="status">
          Couldn’t refresh messages.{" "}
          <button type="button" disabled={sending()} onClick={reload}>
            Try again
          </button>
        </p>
      </Show>
      <form
        class="channel-compose"
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
      >
        <div class="channel-compose-field">
          <textarea
            ref={input}
            rows="2"
            value={draft()}
            maxLength={CHANNEL_MESSAGE_MAX_LENGTH}
            aria-label={`Message ${props.channel.name}`}
            placeholder={`Message ${props.channel.visibility === "public" ? "#" : ""}${props.channel.name}`}
            disabled={loading() || failed() || unavailable() || sending()}
            onInput={(event) => {
              setDraft(event.currentTarget.value);
              pending = null;
              setSendFailed(false);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
                event.preventDefault();
                void send();
              }
            }}
          />
          <div class="channel-compose-tools">
            <span>Shift + Enter for a new line</span>
            <button
              type="submit"
              class="channel-send"
              aria-label={sending() ? "Sending message" : "Send message"}
              disabled={loading() || failed() || unavailable() || sending() || !draft().trim()}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="m4 4 17 8-17 8 4-8-4-8ZM8 12h13" />
              </svg>
            </button>
          </div>
        </div>
        <Show when={sendFailed()}>
          <p class="channel-error" role="alert">
            Message couldn’t be sent. Try sending it again.
          </p>
        </Show>
      </form>
    </section>
  );
}
