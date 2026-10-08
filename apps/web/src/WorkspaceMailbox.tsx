import type {
  AgentMailbox,
  AgentMailThreadMessages,
  AgentMailThreads,
  AvailableAgentMailbox,
} from "@hush/contracts";
import { useEffect, useRef, useState } from "react";
import { rpc } from "./lib/rpc";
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
  const alive = useRef(true);
  const request = useRef(false);
  const [state, setState] = useState<{ available: boolean; mailbox: AgentMailbox | null } | null>(
    null,
  );
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [choosing, setChoosing] = useState(false);
  const [inboxes, setInboxes] = useState<AvailableAgentMailbox[] | null>(null);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: attempt is an explicit retry.
  useEffect(() => {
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
    return () => {
      cancelled = true;
    };
  }, [attempt]);
  const connect = async (inboxId?: string) => {
    if (request.current) return;
    request.current = true;
    setBusy(true);
    setError("");
    try {
      const result = inboxId
        ? await rpc.agentMail.assign({ inboxId })
        : await rpc.agentMail.create();
      if (!alive.current) return;
      setState({ available: true, mailbox: result.mailbox });
      setChoosing(false);
    } catch {
      if (alive.current) setError("Couldn’t connect the mailbox. Try again.");
    } finally {
      request.current = false;
      if (alive.current) setBusy(false);
    }
  };
  const choose = async () => {
    setChoosing(true);
    setInboxes(null);
    setError("");
    try {
      const result = await rpc.agentMail.availableInboxes();
      if (alive.current) setInboxes(result.inboxes);
    } catch {
      if (alive.current) {
        setChoosing(false);
        setError("Couldn’t load available mailboxes.");
      }
    }
  };
  return (
    <section className="workspace-mailbox" aria-label="Workspace mailbox">
      <header className="mailbox-heading">
        <span className="mailbox-brand">
          <ResourceIcon kind="mailbox" />
        </span>
        <div>
          <h1>Mailbox</h1>
          <p>Shared with every bot in your workspace.</p>
        </div>
        {state?.mailbox ? (
          <button
            type="button"
            className="mailbox-switch"
            onClick={() => void choose()}
            disabled={busy || choosing}
            title="Switch workspace inbox"
          >
            {state.mailbox.address}
            <span aria-hidden="true">⌄</span>
          </button>
        ) : null}
      </header>
      {error ? (
        <p className="mailbox-error" role="alert">
          {error}
          {!state ? (
            <button
              type="button"
              className="text-btn"
              onClick={() => setAttempt((value) => value + 1)}
            >
              Try again
            </button>
          ) : null}
        </p>
      ) : null}
      {choosing ? (
        <section className="mailbox-connect" aria-label="Available mailboxes">
          <div className="mailbox-connect-heading">
            <h2>Workspace inbox</h2>
            <button
              type="button"
              className="text-btn"
              disabled={busy}
              onClick={() => setChoosing(false)}
            >
              Cancel
            </button>
          </div>
          <p>All bots share the inbox you choose.</p>
          {inboxes === null ? (
            <p role="status">Loading mailboxes…</p>
          ) : inboxes.length ? (
            <ul>
              {inboxes.map((inbox) => (
                <li key={inbox.id}>
                  <button
                    type="button"
                    disabled={busy || inbox.active}
                    onClick={() => void connect(inbox.id)}
                  >
                    <ResourceIcon kind="mailbox" />
                    <span>{inbox.address}</span>
                    <small>{inbox.active ? "Current" : "Connect"}</small>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p>No mailboxes available.</p>
          )}
        </section>
      ) : null}
      {!state ? (
        !error && (
          <div className="mailbox-empty" role="status">
            Loading mailbox…
          </div>
        )
      ) : !state.available ? (
        <div className="mailbox-empty">
          <span className="mailbox-empty-icon">
            <ResourceIcon kind="mailbox" />
          </span>
          <h2>A quiet home for your mail</h2>
          <p>AgentMail needs to be configured for this workspace.</p>
          <button type="button" className="btn quiet" disabled>
            Not connected
          </button>
        </div>
      ) : !state.mailbox ? (
        <div className="mailbox-empty">
          <span className="mailbox-empty-icon">
            <ResourceIcon kind="mailbox" />
          </span>
          <h2>One inbox. Every bot.</h2>
          <p>Create a workspace address or connect an existing inbox.</p>
          <div className="resource-actions">
            <button
              type="button"
              className="btn primary"
              disabled={busy}
              onClick={() => void connect()}
            >
              {busy ? "Connecting…" : "Create mailbox"}
            </button>
            <button
              type="button"
              className="btn quiet"
              disabled={busy || choosing}
              onClick={() => void choose()}
            >
              Use existing
            </button>
          </div>
        </div>
      ) : (
        <MailboxInbox key={state.mailbox.id} mailbox={state.mailbox} />
      )}
    </section>
  );
}

function MailboxInbox({ mailbox }: { mailbox: AgentMailbox }) {
  const alive = useRef(true);
  const request = useRef(false);
  const [threads, setThreads] = useState<AgentMailThreads | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [readerOpen, setReaderOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const load = async (more = false) => {
    if (request.current) return;
    request.current = true;
    setLoading(true);
    setError("");
    try {
      const result = await rpc.agentMail.threads(
        more && threads?.nextCursor ? { cursor: threads.nextCursor } : {},
      );
      if (!alive.current) return;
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
      if (alive.current) setError("Couldn’t load mail. Try refreshing.");
    } finally {
      request.current = false;
      if (alive.current) setLoading(false);
    }
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: remounted when the workspace inbox changes.
  useEffect(() => {
    alive.current = true;
    void load();
    return () => {
      alive.current = false;
    };
  }, []);
  const all = threads?.threads ?? [];
  const supportsUnread = all.some((thread) => typeof thread.unread === "boolean");
  const filtered = all.filter(
    (thread) =>
      (!unreadOnly || thread.unread) &&
      `${thread.subject} ${thread.preview} ${thread.participants.join(" ")}`
        .toLocaleLowerCase()
        .includes(query.trim().toLocaleLowerCase()),
  );
  const selected = all.find((thread) => thread.id === selectedId);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(mailbox.address);
      if (alive.current) setCopied(true);
    } catch {
      if (alive.current) setError("Couldn’t copy the address. Select it in the header instead.");
    }
  };
  return (
    <div className="mailbox-client" data-reader-open={readerOpen || undefined}>
      <aside className="mailbox-inbox" aria-label="Inbox">
        <div className="mailbox-inbox-top">
          <div>
            <h2>Inbox</h2>
            {threads ? (
              <span>
                {all.length}
                {threads.nextCursor ? "+" : ""}
              </span>
            ) : null}
          </div>
          <button
            type="button"
            className="icon-btn"
            aria-label="Refresh inbox"
            title="Refresh inbox"
            disabled={loading}
            onClick={() => void load()}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M20 11a8 8 0 1 0-2 6M20 4v7h-7" />
            </svg>
          </button>
        </div>
        <label className="mailbox-search">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="10.5" cy="10.5" r="6.5" />
            <path d="m16 16 5 5" />
          </svg>
          <input
            type="search"
            aria-label="Search loaded mail"
            placeholder="Search mail"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        {supportsUnread ? (
          <fieldset className="mailbox-filters" aria-label="Filter mail">
            <button type="button" aria-pressed={!unreadOnly} onClick={() => setUnreadOnly(false)}>
              All mail
            </button>
            <button type="button" aria-pressed={unreadOnly} onClick={() => setUnreadOnly(true)}>
              Unread
            </button>
          </fieldset>
        ) : null}
        {error ? (
          <p className="mailbox-error" role="alert">
            {error}
          </p>
        ) : null}
        <div className="mailbox-list-scroll">
          <ul className="mailbox-list">
            {filtered.map((thread) => {
              const sender =
                thread.participants.find((participant) => participant !== mailbox.address) ??
                thread.participants[0] ??
                "Mail";
              return (
                <li key={thread.id}>
                  <button
                    type="button"
                    className="mailbox-row"
                    aria-current={selectedId === thread.id ? "true" : undefined}
                    onClick={() => {
                      setSelectedId(thread.id);
                      setReaderOpen(true);
                    }}
                  >
                    <span className="mailbox-avatar" aria-hidden="true">
                      {initials(sender)}
                    </span>
                    <span className="mailbox-row-copy">
                      <span className="mailbox-row-meta">
                        <strong>{senderLabel(sender)}</strong>
                        <time dateTime={thread.updatedAt}>{dateLabel(thread.updatedAt)}</time>
                      </span>
                      <span className="mailbox-row-subject">
                        {thread.subject || "No subject"}
                        {thread.unread ? (
                          <span className="mailbox-unread" role="img" aria-label="Unread" />
                        ) : null}
                      </span>
                      <span className="mailbox-row-preview">{thread.preview || "No preview"}</span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
          {loading ? (
            <p className="mailbox-list-status" role="status">
              Loading mail…
            </p>
          ) : !filtered.length ? (
            <p className="mailbox-list-status">
              {query || unreadOnly ? "No matching messages." : "Your inbox is quiet."}
            </p>
          ) : null}
          {threads?.nextCursor ? (
            <button
              type="button"
              className="mailbox-load"
              disabled={loading}
              onClick={() => void load(true)}
            >
              Load more mail
            </button>
          ) : null}
        </div>
        <footer className="mailbox-inbox-footer">
          <span>Workspace inbox</span>
          <button type="button" className="text-btn" onClick={() => void copy()}>
            {copied ? "Copied" : "Copy address"}
          </button>
        </footer>
      </aside>
      <section className="mailbox-reader" aria-label="Message reader">
        <button
          type="button"
          className="mailbox-back text-btn"
          onClick={() => setReaderOpen(false)}
        >
          ← Back to inbox
        </button>
        {selected ? (
          <MailReader key={`${mailbox.id}:${selected.id}`} thread={selected} />
        ) : (
          <div className="mailbox-empty">
            <ResourceIcon kind="mailbox" />
            <h2>A little room to read</h2>
            <p>
              {all.length
                ? "Choose a conversation from your inbox."
                : "New messages will appear here."}
            </p>
          </div>
        )}
      </section>
    </div>
  );
}

function MailReader({ thread }: { thread: MailThread }) {
  const alive = useRef(true);
  const request = useRef(false);
  const [messages, setMessages] = useState<AgentMailThreadMessages | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const load = async (more = false) => {
    if (request.current) return;
    request.current = true;
    setLoading(true);
    setError(false);
    try {
      const result = await rpc.agentMail.thread({
        threadId: thread.id,
        ...(more && messages?.nextCursor ? { cursor: messages.nextCursor } : {}),
      });
      if (!alive.current) return;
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
      if (alive.current) setError(true);
    } finally {
      request.current = false;
      if (alive.current) setLoading(false);
    }
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: reader is keyed to its inbox and thread.
  useEffect(() => {
    alive.current = true;
    void load();
    return () => {
      alive.current = false;
    };
  }, []);
  return (
    <>
      <header className="mailbox-letter-heading">
        <span>Conversation</span>
        <h2>{thread.subject || "No subject"}</h2>
      </header>
      <div className="mailbox-letter-scroll">
        {messages?.messages.map((message) => (
          <article className="mailbox-letter" key={message.id}>
            <header>
              <span className="mailbox-avatar" aria-hidden="true">
                {initials(message.from)}
              </span>
              <div>
                <strong>{message.from}</strong>
                <p>To {message.to.join(", ")}</p>
              </div>
              <time dateTime={message.createdAt}>{dateLabel(message.createdAt, true)}</time>
            </header>
            <div className="mailbox-letter-body">
              {message.text || "This message has no plain-text content."}
            </div>
          </article>
        ))}
        {loading ? (
          <p className="mailbox-list-status" role="status">
            Loading conversation…
          </p>
        ) : null}
        {error ? (
          <div className="mailbox-error" role="alert">
            Couldn’t load this conversation.
            <button
              type="button"
              className="text-btn"
              onClick={() => void load(Boolean(messages?.nextCursor))}
            >
              Try again
            </button>
          </div>
        ) : null}
        {messages && !messages.messages.length && !loading && !error ? (
          <p className="mailbox-list-status">No readable messages.</p>
        ) : null}
        {messages?.nextCursor ? (
          <button
            type="button"
            className="mailbox-load"
            disabled={loading}
            onClick={() => void load(true)}
          >
            Load earlier messages
          </button>
        ) : null}
      </div>
    </>
  );
}
