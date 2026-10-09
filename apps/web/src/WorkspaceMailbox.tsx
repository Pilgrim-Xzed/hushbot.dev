import type {
  AgentMailbox,
  AgentMailThreadMessages,
  AgentMailThreads,
  AvailableAgentMailbox,
} from "@hush/contracts";
import {
  createEffect,
  createMemo,
  createSignal,
  For,
  Match,
  on,
  onCleanup,
  onMount,
  Show,
  Switch,
  untrack,
} from "solid-js";
import { rpc } from "./lib/rpc";
import { Keyed } from "./lib/solid";
import { ResourceIcon } from "./resource-ui";

type MailThread = AgentMailThreads["threads"][number];
const dateLabel = (value: string, full = false) =>
  new Date(value).toLocaleString(
    undefined,
    full
      ? { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }
      : { month: "short", day: "numeric" },
  );
const senderLabel = (value: string) => value.split("<")[0]?.trim() || value;
const initials = (value: string) =>
  senderLabel(value)
    .replace(/[^\p{L}\p{N} ]/gu, " ")
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0])
    .join("")
    .toUpperCase() || "M";

export function WorkspaceMailbox() {
  let request = false;
  const [state, setState] = createSignal<{
    available: boolean;
    mailbox: AgentMailbox | null;
  } | null>(null);
  const [error, setError] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const [attempt, setAttempt] = createSignal(0);
  const [choosing, setChoosing] = createSignal(false);
  const [inboxes, setInboxes] = createSignal<AvailableAgentMailbox[] | null>(null);
  // attempt is an explicit retry.
  createEffect(
    on(attempt, () => {
      let cancelled = false;
      setError("");
      void rpc.agentMail.get().then(
        (result) => {
          if (!cancelled) setState(result);
        },
        () => {
          if (!cancelled) setError("Couldn’t load your mailbox.");
        },
      );
      onCleanup(() => {
        cancelled = true;
      });
    }),
  );
  const connect = async (inboxId?: string) => {
    if (request) return;
    request = true;
    setBusy(true);
    setError("");
    try {
      const result = inboxId
        ? await rpc.agentMail.assign({ inboxId })
        : await rpc.agentMail.create();
      setState({ available: true, mailbox: result.mailbox });
      setChoosing(false);
    } catch {
      setError("Couldn’t connect the mailbox. Try again.");
    } finally {
      request = false;
      setBusy(false);
    }
  };
  const choose = async () => {
    setChoosing(true);
    setInboxes(null);
    setError("");
    try {
      const result = await rpc.agentMail.availableInboxes();
      setInboxes(result.inboxes);
    } catch {
      setChoosing(false);
      setError("Couldn’t load available mailboxes.");
    }
  };
  const mailbox = () => state()?.mailbox;
  return (
    <section class="workspace-mailbox" aria-label="Workspace mailbox">
      <header class="mailbox-heading">
        <span class="mailbox-brand">
          <ResourceIcon kind="mailbox" />
        </span>
        <div>
          <h1>Mailbox</h1>
          <p>Shared with every bot in your workspace.</p>
        </div>
        <Show when={mailbox()}>
          {(mailbox) => (
            <button
              type="button"
              class="mailbox-switch"
              onClick={() => void choose()}
              disabled={busy() || choosing()}
              title="Switch workspace inbox"
            >
              {mailbox().address}
              <span aria-hidden="true">⌄</span>
            </button>
          )}
        </Show>
      </header>
      <Show when={error()}>
        <p class="mailbox-error" role="alert">
          {error()}
          <Show when={!state()}>
            <button type="button" class="text-btn" onClick={() => setAttempt((value) => value + 1)}>
              Try again
            </button>
          </Show>
        </p>
      </Show>
      <Show when={choosing()}>
        <section class="mailbox-connect" aria-label="Available mailboxes">
          <div class="mailbox-connect-heading">
            <h2>Workspace inbox</h2>
            <button
              type="button"
              class="text-btn"
              disabled={busy()}
              onClick={() => setChoosing(false)}
            >
              Cancel
            </button>
          </div>
          <p>All bots share the inbox you choose.</p>
          <Switch fallback={<p>No mailboxes available.</p>}>
            <Match when={inboxes() === null}>
              <p role="status">Loading mailboxes…</p>
            </Match>
            <Match when={inboxes()?.length}>
              <ul>
                <For each={inboxes()}>
                  {(inbox) => (
                    <li>
                      <button
                        type="button"
                        disabled={busy() || inbox.active}
                        onClick={() => void connect(inbox.id)}
                      >
                        <ResourceIcon kind="mailbox" />
                        <span>{inbox.address}</span>
                        <small>{inbox.active ? "Current" : "Connect"}</small>
                      </button>
                    </li>
                  )}
                </For>
              </ul>
            </Match>
          </Switch>
        </section>
      </Show>
      <Switch>
        <Match when={!state()}>
          <Show when={!error()}>
            <div class="mailbox-empty" role="status">
              Loading mailbox…
            </div>
          </Show>
        </Match>
        <Match when={!state()?.available}>
          <div class="mailbox-empty">
            <span class="mailbox-empty-icon">
              <ResourceIcon kind="mailbox" />
            </span>
            <h2>A quiet home for your mail</h2>
            <p>AgentMail needs to be configured for this workspace.</p>
            <button type="button" class="btn quiet" disabled>
              Not connected
            </button>
          </div>
        </Match>
        <Match when={!mailbox()}>
          <div class="mailbox-empty">
            <span class="mailbox-empty-icon">
              <ResourceIcon kind="mailbox" />
            </span>
            <h2>One inbox. Every bot.</h2>
            <p>Create a workspace address or connect an existing inbox.</p>
            <div class="resource-actions">
              <button
                type="button"
                class="btn primary"
                disabled={busy()}
                onClick={() => void connect()}
              >
                {busy() ? "Connecting…" : "Create mailbox"}
              </button>
              <button
                type="button"
                class="btn quiet"
                disabled={busy() || choosing()}
                onClick={() => void choose()}
              >
                Use existing
              </button>
            </div>
          </div>
        </Match>
        <Match when={mailbox()}>
          {(mailbox) => (
            <Keyed by={() => mailbox().id}>{() => <MailboxInbox mailbox={mailbox()} />}</Keyed>
          )}
        </Match>
      </Switch>
    </section>
  );
}

function MailboxInbox(props: { mailbox: AgentMailbox }) {
  let request = false;
  const [threads, setThreads] = createSignal<AgentMailThreads | null>(null);
  const [selectedId, setSelectedId] = createSignal<string | null>(null);
  const [readerOpen, setReaderOpen] = createSignal(false);
  const [query, setQuery] = createSignal("");
  const [unreadOnly, setUnreadOnly] = createSignal(false);
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal("");
  const [copied, setCopied] = createSignal(false);
  const load = async (more = false) => {
    if (request) return;
    request = true;
    setLoading(true);
    setError("");
    try {
      const cursor = untrack(threads)?.nextCursor;
      const result = await rpc.agentMail.threads(more && cursor ? { cursor } : {});
      setThreads((current) =>
        more && current
          ? {
              ...result,
              threads: [
                ...current.threads,
                ...result.threads.filter(
                  (thread) => !current.threads.some((known) => known.id === thread.id),
                ),
              ],
            }
          : result,
      );
      if (!more)
        setSelectedId((current) =>
          result.threads.some((thread) => thread.id === current)
            ? current
            : (result.threads[0]?.id ?? null),
        );
    } catch {
      setError("Couldn’t load mail. Try refreshing.");
    } finally {
      request = false;
      setLoading(false);
    }
  };
  // Remounted when the workspace inbox changes.
  onMount(() => void load());
  const all = () => threads()?.threads ?? [];
  const supportsUnread = createMemo(() =>
    all().some((thread) => typeof thread.unread === "boolean"),
  );
  const filtered = createMemo(() =>
    all().filter(
      (thread) =>
        (!unreadOnly() || thread.unread) &&
        `${thread.subject} ${thread.preview} ${thread.participants.join(" ")}`
          .toLocaleLowerCase()
          .includes(query().trim().toLocaleLowerCase()),
    ),
  );
  const selected = createMemo(() => all().find((thread) => thread.id === selectedId()));
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(props.mailbox.address);
      setCopied(true);
    } catch {
      setError("Couldn’t copy the address. Select it in the header instead.");
    }
  };
  return (
    <div class="mailbox-client" data-reader-open={readerOpen() || undefined}>
      <aside class="mailbox-inbox" aria-label="Inbox">
        <div class="mailbox-inbox-top">
          <div>
            <h2>Inbox</h2>
            <Show when={threads()}>
              {(threads) => (
                <span>
                  {all().length}
                  {threads().nextCursor ? "+" : ""}
                </span>
              )}
            </Show>
          </div>
          <button
            type="button"
            class="icon-btn"
            aria-label="Refresh inbox"
            title="Refresh inbox"
            disabled={loading()}
            onClick={() => void load()}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M20 11a8 8 0 1 0-2 6M20 4v7h-7" />
            </svg>
          </button>
        </div>
        <label class="mailbox-search">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="10.5" cy="10.5" r="6.5" />
            <path d="m16 16 5 5" />
          </svg>
          <input
            type="search"
            aria-label="Search loaded mail"
            placeholder="Search mail"
            value={query()}
            onInput={(event) => setQuery(event.currentTarget.value)}
          />
        </label>
        <Show when={supportsUnread()}>
          <fieldset class="mailbox-filters" aria-label="Filter mail">
            <button type="button" aria-pressed={!unreadOnly()} onClick={() => setUnreadOnly(false)}>
              All mail
            </button>
            <button type="button" aria-pressed={unreadOnly()} onClick={() => setUnreadOnly(true)}>
              Unread
            </button>
          </fieldset>
        </Show>
        <Show when={error()}>
          <p class="mailbox-error" role="alert">
            {error()}
          </p>
        </Show>
        <div class="mailbox-list-scroll">
          <ul class="mailbox-list">
            <For each={filtered()}>
              {(thread) => {
                const sender = () =>
                  thread.participants.find(
                    (participant) => participant !== props.mailbox.address,
                  ) ??
                  thread.participants[0] ??
                  "Mail";
                return (
                  <li>
                    <button
                      type="button"
                      class="mailbox-row"
                      aria-current={selectedId() === thread.id ? "true" : undefined}
                      onClick={() => {
                        setSelectedId(thread.id);
                        setReaderOpen(true);
                      }}
                    >
                      <span class="mailbox-avatar" aria-hidden="true">
                        {initials(sender())}
                      </span>
                      <span class="mailbox-row-copy">
                        <span class="mailbox-row-meta">
                          <strong>{senderLabel(sender())}</strong>
                          <time datetime={thread.updatedAt}>{dateLabel(thread.updatedAt)}</time>
                        </span>
                        <span class="mailbox-row-subject">
                          {thread.subject || "No subject"}
                          <Show when={thread.unread}>
                            <span class="mailbox-unread" role="img" aria-label="Unread" />
                          </Show>
                        </span>
                        <span class="mailbox-row-preview">{thread.preview || "No preview"}</span>
                      </span>
                    </button>
                  </li>
                );
              }}
            </For>
          </ul>
          <Switch>
            <Match when={loading()}>
              <p class="mailbox-list-status" role="status">
                Loading mail…
              </p>
            </Match>
            <Match when={!filtered().length}>
              <p class="mailbox-list-status">
                {query() || unreadOnly() ? "No matching messages." : "Your inbox is quiet."}
              </p>
            </Match>
          </Switch>
          <Show when={threads()?.nextCursor}>
            <button
              type="button"
              class="mailbox-load"
              disabled={loading()}
              onClick={() => void load(true)}
            >
              Load more mail
            </button>
          </Show>
        </div>
        <footer class="mailbox-inbox-footer">
          <span>Workspace inbox</span>
          <button type="button" class="text-btn" onClick={() => void copy()}>
            {copied() ? "Copied" : "Copy address"}
          </button>
        </footer>
      </aside>
      <section class="mailbox-reader" aria-label="Message reader">
        <button type="button" class="mailbox-back text-btn" onClick={() => setReaderOpen(false)}>
          ← Back to inbox
        </button>
        <Show
          when={selected()}
          fallback={
            <div class="mailbox-empty">
              <ResourceIcon kind="mailbox" />
              <h2>A little room to read</h2>
              <p>
                {all().length
                  ? "Choose a conversation from your inbox."
                  : "New messages will appear here."}
              </p>
            </div>
          }
        >
          {(selected) => (
            <Keyed by={() => selected().id}>{() => <MailReader thread={selected()} />}</Keyed>
          )}
        </Show>
      </section>
    </div>
  );
}

function MailReader(props: { thread: MailThread }) {
  let request = false;
  const [messages, setMessages] = createSignal<AgentMailThreadMessages | null>(null);
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal(false);
  const load = async (more = false) => {
    if (request) return;
    request = true;
    setLoading(true);
    setError(false);
    try {
      const cursor = untrack(messages)?.nextCursor;
      const result = await rpc.agentMail.thread({
        threadId: props.thread.id,
        ...(more && cursor ? { cursor } : {}),
      });
      setMessages((current) =>
        more && current
          ? {
              ...result,
              messages: [
                ...current.messages,
                ...result.messages.filter(
                  (message) => !current.messages.some((known) => known.id === message.id),
                ),
              ],
            }
          : result,
      );
    } catch {
      setError(true);
    } finally {
      request = false;
      setLoading(false);
    }
  };
  // The reader is keyed to its inbox and thread.
  onMount(() => void load());
  return (
    <>
      <header class="mailbox-letter-heading">
        <span>Conversation</span>
        <h2>{props.thread.subject || "No subject"}</h2>
      </header>
      <div class="mailbox-letter-scroll">
        <For each={messages()?.messages}>
          {(message) => (
            <article class="mailbox-letter">
              <header>
                <span class="mailbox-avatar" aria-hidden="true">
                  {initials(message.from)}
                </span>
                <div>
                  <strong>{message.from}</strong>
                  <p>To {message.to.join(", ")}</p>
                </div>
                <time datetime={message.createdAt}>{dateLabel(message.createdAt, true)}</time>
              </header>
              <div class="mailbox-letter-body">
                {message.text || "This message has no plain-text content."}
              </div>
            </article>
          )}
        </For>
        <Show when={loading()}>
          <p class="mailbox-list-status" role="status">
            Loading conversation…
          </p>
        </Show>
        <Show when={error()}>
          <div class="mailbox-error" role="alert">
            Couldn’t load this conversation.
            <button
              type="button"
              class="text-btn"
              onClick={() => void load(Boolean(untrack(messages)?.nextCursor))}
            >
              Try again
            </button>
          </div>
        </Show>
        <Show when={messages() && !messages()?.messages.length && !loading() && !error()}>
          <p class="mailbox-list-status">No readable messages.</p>
        </Show>
        <Show when={messages()?.nextCursor}>
          <button
            type="button"
            class="mailbox-load"
            disabled={loading()}
            onClick={() => void load(true)}
          >
            Load earlier messages
          </button>
        </Show>
      </div>
    </>
  );
}
