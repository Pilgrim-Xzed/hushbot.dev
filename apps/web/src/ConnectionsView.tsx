import type { Bot, Connection, ConnectionProvider, Destination } from "@hush/contracts";
import {
  CONNECTION_PROVIDER_TARGETS,
  CONNECTION_SECRET_MAX_LENGTH,
  CONNECTION_TARGET_MAX_LENGTH,
  connectionFlows,
  connectionProviderLabel,
  deliveryFailureLabel,
  HttpsUrlSchema,
} from "@hush/contracts";
import { ORPCError } from "@orpc/client";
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
  Show,
  Switch,
} from "solid-js";
import type { TokenField, TokenFormValues } from "./lib/connections";
import {
  availableProviders,
  connectionStatusLabel,
  liveConnections,
  openAuthorizeUrl,
  tokenFields,
  tokenInput,
} from "./lib/connections";
import { isDesktop } from "./lib/desktop";
import { rpc } from "./lib/rpc";
import { formatNextRun } from "./lib/schedule-format";
import { createEventListener } from "./lib/solid";
import { effectiveTimeZone } from "./lib/time-zone";

type ConnectionsViewProps = {
  /** The bot whose accounts and sites these are. */
  bot: Bot;
  /** What this server can connect, from system.status. */
  providers: readonly ConnectionProvider[];
  /** A task can bring the owner straight to the provider it needs. */
  provider?: ConnectionProvider | undefined;
  onReturn?: (() => void) | undefined;
};

type Listing = { connections: Connection[]; destinations: Destination[] };

/** A browser flow left open: its page again, and a reload once the owner is back. */
type Browsing = { provider: ConnectionProvider; authorizeUrl: string };

/** Fixed words for a refused call; never the provider's. */
function failureText(error: unknown): string {
  if (error instanceof ORPCError) {
    if (error.code === "PROVIDER_UNAVAILABLE") return "Not available on this server.";
    if (error.code === "CONNECTION_FAILED") {
      const reason = (error.data as { reason?: unknown } | undefined)?.reason;
      if (
        reason === "auth" ||
        reason === "rate_limit" ||
        reason === "provider" ||
        reason === "network"
      ) {
        return `${deliveryFailureLabel(reason)}.`;
      }
    }
    if (error.code === "BAD_REQUEST") return "Check the fields.";
  }
  return "Something went wrong.";
}

/**
 * The owner's verified sign-ins for one bot: what is connected, with its
 * destinations and when it was last found live, and what this server could
 * connect. Tokens never come back here; a Check returns the provider's label
 * once, for this view only.
 */
export function ConnectionsView(props: ConnectionsViewProps) {
  const id = createUniqueId();
  const [listing, setListing] = createSignal<Listing | null>(null);
  const [loadFailed, setLoadFailed] = createSignal(false);
  const [attempt, setAttempt] = createSignal(0);
  const [busy, setBusy] = createSignal<ReadonlySet<string>>(new Set());
  const [errors, setErrors] = createSignal<Readonly<Record<string, string>>>({});
  /** Labels a Check returned, held in memory for this view only. */
  const [labels, setLabels] = createSignal<Readonly<Record<string, string | null>>>({});
  /** The provider whose form is open; one at a time. */
  const [flow, setFlow] = createSignal<ConnectionProvider>();
  const [browsing, setBrowsing] = createSignal<Browsing>();

  createEffect(
    on([() => props.bot.id, attempt], ([botId]) => {
      let cancelled = false;
      setLoadFailed(false);
      rpc.connections
        .list({ botId })
        .then((loaded) => {
          if (!cancelled) setListing(loaded);
        })
        .catch(() => {
          if (!cancelled) setLoadFailed(true);
        });
      onCleanup(() => {
        cancelled = true;
      });
    }),
  );
  // Back from the provider's page: the callback may have finished the connection.
  const back = () => {
    if (browsing()) setAttempt((count) => count + 1);
  };
  createEventListener(window, "focus", back);
  createEventListener(document, "visibilitychange", () => {
    if (document.visibilityState === "visible") back();
  });
  createEffect(
    on(listing, (current) => {
      const open = browsing();
      if (!open || !current) return;
      const done = current.connections.some(
        (connection) => connection.provider === open.provider && connection.status === "connected",
      );
      if (done) {
        setBrowsing(undefined);
        setFlow(undefined);
      }
    }),
  );

  const now = createMemo(on(listing, () => new Date()));
  const connections = () =>
    liveConnections(listing()?.connections ?? []).filter(
      (connection) => !props.provider || connection.provider === props.provider,
    );
  const available = () =>
    availableProviders(props.providers, listing()?.connections ?? []).filter(
      (provider) => !props.provider || provider === props.provider,
    );
  const requestedConnected = () =>
    !loadFailed() && connections().some((connection) => connection.status === "connected");
  const destinationsOf = (connectionId: string) =>
    (listing()?.destinations ?? []).filter(
      (destination) => destination.connectionId === connectionId,
    );

  const mark = (key: string, on: boolean) =>
    setBusy((current) => {
      const next = new Set(current);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });
  const fail = (key: string, message: string | null) =>
    setErrors((current) => {
      const { [key]: _, ...rest } = current;
      return message ? { ...rest, [key]: message } : rest;
    });
  /** Puts a changed connection in the listing; with `destinations`, replaces its destinations too. */
  const replace = (connection: Connection, destinations?: Destination[]) =>
    setListing((current) =>
      current
        ? {
            connections: [
              ...current.connections.filter((entry) => entry.id !== connection.id),
              connection,
            ],
            destinations: destinations
              ? [
                  ...current.destinations.filter((entry) => entry.connectionId !== connection.id),
                  ...destinations,
                ]
              : current.destinations,
          }
        : current,
    );

  /** One call on a row or a provider, with its own busy flag and message; true when it landed. */
  const run = async (key: string, action: () => Promise<void>): Promise<boolean> => {
    mark(key, true);
    fail(key, null);
    try {
      await action();
      return true;
    } catch (error) {
      // A row the server no longer knows: the listing moved on, so read it again.
      if (error instanceof ORPCError && error.code === "NOT_FOUND") {
        setAttempt((count) => count + 1);
      } else fail(key, failureText(error));
      return false;
    } finally {
      mark(key, false);
    }
  };

  const begin = (provider: ConnectionProvider, target?: string) =>
    run(provider, async () => {
      const { authorizeUrl } = await rpc.connections.begin({
        botId: props.bot.id,
        provider,
        ...(target ? { target } : {}),
      });
      // Only a web address is opened or offered again; anything else is a fixed failure.
      if (!openAuthorizeUrl(authorizeUrl)) throw new Error("Not a web address");
      setBrowsing({ provider, authorizeUrl });
    });
  /** "Done" after the browser: the flow closes either way, and the listing says whether it landed. */
  const finish = () => {
    setBrowsing(undefined);
    setFlow(undefined);
    setAttempt((count) => count + 1);
  };
  const connectToken = (provider: ConnectionProvider, values: TokenFormValues) => {
    const result = tokenInput(props.bot.id, provider, values);
    if ("issue" in result) {
      fail(provider, result.issue);
      return Promise.resolve(false);
    }
    return run(provider, async () => {
      const { connection, destinations } = await rpc.connections.connectToken(result.input);
      replace(connection, destinations);
      setFlow(undefined);
    });
  };
  const check = (connection: Connection) =>
    run(connection.id, async () => {
      const result = await rpc.connections.check({ botId: props.bot.id, id: connection.id });
      replace(result.connection);
      setLabels((current) => ({ ...current, [connection.id]: result.label }));
    });
  const revoke = (connection: Connection) =>
    run(connection.id, async () => {
      const result = await rpc.connections.revoke({ botId: props.bot.id, id: connection.id });
      replace(result.connection, []);
    });
  const relist = (connection: Connection) =>
    run(connection.id, async () => {
      const result = await rpc.connections.destinations({
        botId: props.bot.id,
        id: connection.id,
      });
      replace(connection, result.destinations);
    });

  /** One provider's flow props; getters keep each one its own reactive read. */
  const flowFor = (provider: ConnectionProvider, verb: FlowProps["verb"]): FlowProps => ({
    provider,
    verb,
    get open() {
      return flow() === provider;
    },
    get busy() {
      return busy().has(provider);
    },
    get error() {
      return errors()[provider] ?? null;
    },
    get browsing() {
      const current = browsing();
      return current?.provider === provider ? current : undefined;
    },
    onOpen: () => {
      fail(provider, null);
      setFlow(provider);
    },
    onCancel: () => {
      fail(provider, null);
      setFlow(undefined);
    },
    onBegin: (target) => void begin(provider, target),
    onToken: (values) => connectToken(provider, values),
    onDone: finish,
  });

  return (
    <div class="connections-view">
      <Show when={props.onReturn}>
        <div class="settings-row">
          <div class="settings-row-copy">
            <h3>
              {props.provider ? connectionProviderLabel(props.provider) : "Connect a channel"}
            </h3>
            <p class="settings-note">
              {props.provider === "github"
                ? requestedConnected()
                  ? "Connected. Choose the product repository next."
                  : "Install the GitHub App on selected repositories."
                : requestedConnected()
                  ? "Connected. Choose your publishing limits next."
                  : "Connect the account you want your bot to use."}
            </p>
          </div>
          <div class="settings-row-control">
            <button type="button" class="settings-action" onClick={() => props.onReturn?.()}>
              {requestedConnected() ? "Continue setup" : "Back to setup"}
            </button>
          </div>
        </div>
      </Show>
      <Switch>
        <Match when={loadFailed()}>
          <div class="settings-error-retry" role="alert">
            <span class="settings-error">Couldn’t load connections.</span>
            <button
              type="button"
              class="settings-action"
              onClick={() => setAttempt((count) => count + 1)}
            >
              Try again
            </button>
          </div>
        </Match>
        <Match when={listing() === null}>
          <p class="settings-note" role="status">
            Loading…
          </p>
        </Match>
        <Match when={listing()}>
          <Show when={connections().length > 0}>
            <section class="settings-group" aria-labelledby={`${id}-connected`}>
              <h3 id={`${id}-connected`} class="settings-group-label">
                Connected
              </h3>
              <ul class="settings-card connections-list">
                {/* Rows update in place, so a Check or Revoke keeps its row and focus. */}
                <Index each={connections()}>
                  {(connection) => (
                    <ConnectionRow
                      connection={connection()}
                      destinations={destinationsOf(connection().id)}
                      label={labels()[connection().id]}
                      now={now()}
                      busy={busy().has(connection().id)}
                      error={errors()[connection().id] ?? null}
                      flow={
                        connection().status === "expired"
                          ? flowFor(connection().provider, "Reconnect")
                          : undefined
                      }
                      onCheck={() => void check(connection())}
                      onRevoke={() => void revoke(connection())}
                      onRelist={() => void relist(connection())}
                    />
                  )}
                </Index>
              </ul>
            </section>
          </Show>
          <Show
            when={available().length > 0}
            fallback={
              <Show when={connections().length === 0}>
                <p class="settings-note">
                  {props.provider && !props.providers.includes(props.provider)
                    ? "This provider is not available on this server."
                    : props.providers.length === 0
                      ? "This server has no providers set up."
                      : "Everything offered is connected."}
                </p>
              </Show>
            }
          >
            <section class="settings-group" aria-labelledby={`${id}-available`}>
              <h3 id={`${id}-available`} class="settings-group-label">
                Available
              </h3>
              <ul class="settings-card connections-list">
                <For each={available()}>
                  {(provider) => (
                    <li class="connections-row" aria-label={connectionProviderLabel(provider)}>
                      <div class="settings-row">
                        <div class="settings-row-copy">
                          <h3>{connectionProviderLabel(provider)}</h3>
                        </div>
                        <div class="settings-row-control">
                          <FlowTrigger {...flowFor(provider, "Connect")} />
                        </div>
                      </div>
                      <FlowForm {...flowFor(provider, "Connect")} />
                    </li>
                  )}
                </For>
              </ul>
            </section>
          </Show>
        </Match>
      </Switch>
    </div>
  );
}

type ConnectionRowProps = {
  connection: Connection;
  destinations: readonly Destination[];
  /** What the last Check returned; undefined before one, null for a provider without a label. */
  label: string | null | undefined;
  now: Date;
  busy: boolean;
  error: string | null;
  /** The flow to connect again; only an expired connection has one. */
  flow: FlowProps | undefined;
  onCheck: () => void;
  onRevoke: () => void;
  onRelist: () => void;
};

/** One connection: the provider, its state, when it was last found live, where it can publish. */
function ConnectionRow(props: ConnectionRowProps) {
  const id = createUniqueId();
  const when = (iso: string) =>
    formatNextRun(new Date(iso), { timeZone: effectiveTimeZone(), now: props.now });
  const verified = () =>
    props.connection.lastVerifiedAt
      ? `Verified ${when(props.connection.lastVerifiedAt)}`
      : "Not checked yet";
  const expires = () =>
    props.connection.expiresAt && props.connection.status === "connected"
      ? `Until ${when(props.connection.expiresAt)}`
      : null;
  return (
    <li
      class="connections-row"
      aria-labelledby={`${id}-name`}
      data-status={props.connection.status}
      aria-busy={props.busy}
    >
      <div class="settings-row">
        <div class="settings-row-copy">
          <div class="settings-row-heading">
            <h3 id={`${id}-name`}>{connectionProviderLabel(props.connection.provider)}</h3>
            <span class="marketing-badge" data-status={props.connection.status}>
              {connectionStatusLabel(props.connection.status)}
            </span>
          </div>
          <p class="connections-meta">
            <span>{verified()}</span>
            <Show when={expires()}>{(text) => <span>{text()}</span>}</Show>
            <Show when={props.label}>{(text) => <span>{text()}</span>}</Show>
          </p>
          <Show when={props.connection.status === "connected"}>
            <ul class="connections-destinations" aria-label="Destinations">
              <Show
                when={props.destinations.length > 0}
                fallback={<li class="connections-none">No destinations yet</li>}
              >
                <For each={props.destinations}>
                  {(destination) => <li class="marketing-badge">{destination.name}</li>}
                </For>
              </Show>
              <li>
                <button
                  type="button"
                  class="text-btn connections-relist"
                  disabled={props.busy}
                  onClick={() => props.onRelist()}
                >
                  Refresh
                </button>
              </li>
            </ul>
          </Show>
        </div>
        <div class="settings-row-control">
          <Show when={props.connection.status === "connected"}>
            <button
              type="button"
              class="settings-action"
              disabled={props.busy}
              onClick={() => props.onCheck()}
            >
              Check
            </button>
          </Show>
          <Show when={props.flow}>{(flow) => <FlowTrigger {...flow()} />}</Show>
          <button
            type="button"
            class="settings-action"
            disabled={props.busy}
            onClick={() => props.onRevoke()}
          >
            Revoke
          </button>
        </div>
      </div>
      <Show when={props.error}>
        {(message) => (
          <p class="settings-error" role="alert">
            {message()}
          </p>
        )}
      </Show>
      <Show when={props.flow}>{(flow) => <FlowForm {...flow()} />}</Show>
    </li>
  );
}

type FlowProps = {
  provider: ConnectionProvider;
  verb: "Connect" | "Reconnect";
  /** The form is showing under the row. */
  open: boolean;
  busy: boolean;
  error: string | null;
  browsing: Browsing | undefined;
  onOpen: () => void;
  onCancel: () => void;
  /** Starts the browser flow; `target` is the site URL WordPress needs. */
  onBegin: (target?: string) => void;
  /** Sends the pasted key; resolves true once it is connected. */
  onToken: (values: TokenFormValues) => Promise<boolean>;
  /** Back from the browser: closes the flow and reads the listing again. */
  onDone: () => void;
};

/** Whether the browser flow is offered here: WordPress only where hush:// can bring the password back. */
function browserFlow(provider: ConnectionProvider): boolean {
  return connectionFlows(provider).includes("browser") && (provider !== "wordpress" || isDesktop());
}

/** Browser providers without a property start straight away; the rest open a form. */
function FlowTrigger(props: FlowProps) {
  const direct = () =>
    browserFlow(props.provider) &&
    !connectionFlows(props.provider).includes("token") &&
    !CONNECTION_PROVIDER_TARGETS[props.provider];
  return (
    <Show when={!props.open && !props.browsing}>
      <button
        type="button"
        class="settings-action"
        disabled={props.busy}
        onClick={() => (direct() ? props.onBegin() : props.onOpen())}
      >
        {props.verb}
      </button>
    </Show>
  );
}

/**
 * The form under a row: a browser flow asks for the property, opens the
 * provider's page and waits for the owner to come back; a token flow asks
 * for the key the provider issued. Unmounting forgets what was typed.
 */
function FlowForm(props: FlowProps) {
  return (
    <Switch fallback={<FlowError error={props.error} />}>
      <Match when={props.browsing}>
        {(open) => (
          <div class="connections-browsing" role="status">
            <span>Finish in your browser, then come back.</span>
            <a class="text-btn" href={open().authorizeUrl} target="_blank" rel="noreferrer">
              Open again
            </a>
            <button
              type="button"
              class="settings-action"
              disabled={props.busy}
              onClick={() => props.onDone()}
            >
              Done
            </button>
          </div>
        )}
      </Match>
      <Match when={props.open}>
        <TokenForm {...props} />
      </Match>
    </Switch>
  );
}

/** A refused call's fixed words under the row, where no form is open to carry them. */
function FlowError(props: { error: string | null }) {
  return (
    <Show when={props.error}>
      {(message) => (
        <p class="settings-error" role="alert">
          {message()}
        </p>
      )}
    </Show>
  );
}

function TokenForm(props: FlowProps) {
  const id = createUniqueId();
  const name = () => connectionProviderLabel(props.provider);
  const target = () => CONNECTION_PROVIDER_TARGETS[props.provider];
  const fields = createMemo(() => tokenFields(props.provider));
  const [values, setValues] = createSignal<TokenFormValues>({});
  // Where the browser flow is offered, the key fields wait behind "Paste instead".
  const [pasting, setPasting] = createSignal(false);
  const inBrowser = () => browserFlow(props.provider) && !pasting();
  const shown = () => (inBrowser() ? fields().filter((field) => field.id === "target") : fields());
  const set = (key: TokenField["id"], value: string) =>
    setValues((current) => ({ ...current, [key]: value }));
  const filled = () => fields().every((field) => (values()[field.id] ?? "").trim().length > 0);
  const siteReady = () =>
    !target() || HttpsUrlSchema.safeParse(values().target?.trim() ?? "").success;
  const submit = async () => {
    if (props.busy) return;
    if (inBrowser()) {
      if (siteReady()) props.onBegin(values().target?.trim());
    } else if (filled() && (await props.onToken(values()))) setValues({});
  };
  return (
    <form
      class="connections-form"
      aria-label={`${props.verb} ${name()}`}
      aria-busy={props.busy}
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <For each={shown()}>
        {(field) => (
          <label class="connections-field" for={`${id}-${field.id}`}>
            <span>{field.label}</span>
            <input
              id={`${id}-${field.id}`}
              class="settings-field"
              type={
                field.secret
                  ? "password"
                  : field.id === "target" && target() === "site_url"
                    ? "url"
                    : "text"
              }
              autocomplete="off"
              spellcheck={false}
              maxlength={
                field.id === "target" ? CONNECTION_TARGET_MAX_LENGTH : CONNECTION_SECRET_MAX_LENGTH
              }
              placeholder={
                field.id === "target" && target() === "site_url" ? "https://" : undefined
              }
              value={values()[field.id] ?? ""}
              readonly={props.busy}
              onInput={(event) => set(field.id, event.currentTarget.value)}
            />
          </label>
        )}
      </For>
      <div class="connections-form-actions">
        <Show
          when={inBrowser()}
          fallback={
            <button
              type="submit"
              class="settings-action settings-action-primary"
              disabled={props.busy || !filled()}
            >
              {props.busy ? "Connecting…" : props.verb}
            </button>
          }
        >
          <button
            type="submit"
            class="settings-action settings-action-primary"
            disabled={props.busy || !siteReady()}
          >
            {props.busy ? "Opening…" : "Approve in browser"}
          </button>
          <Show when={connectionFlows(props.provider).includes("token")}>
            <button
              type="button"
              class="text-btn"
              disabled={props.busy}
              onClick={() => setPasting(true)}
            >
              Paste instead
            </button>
          </Show>
        </Show>
        <button
          type="button"
          class="text-btn"
          disabled={props.busy}
          onClick={() => props.onCancel()}
        >
          Cancel
        </button>
      </div>
      <FlowError error={props.error} />
    </form>
  );
}
