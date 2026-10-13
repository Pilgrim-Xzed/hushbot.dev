import type { Bot, ComputerAppId } from "@hush/contracts";
import { COMPUTER_APPS } from "@hush/contracts";
import { createMemo, createSignal, createUniqueId, For, mergeProps, Show } from "solid-js";
import { createModalDialog } from "./lib/solid";
import type { AgentResourceTab } from "./resource-ui";
import { ResourceIcon } from "./resource-ui";

type ConnectAppsProps = {
  bots: readonly Bot[];
  selectedBotId?: string;
  onConnect: (botId: string, appId: ComputerAppId) => void;
  onCreateBot: () => void;
  onResources?: (botId: string, tab: AgentResourceTab) => void;
  onClose: () => void;
};

const STACK_APPS = ["gmail", "google-calendar", "slack"] as const;

export function ConnectAppsButton(rawProps: { onClick: () => void; busy?: boolean }) {
  const props = mergeProps({ busy: false }, rawProps);
  return (
    <button
      type="button"
      class="side-connect-apps"
      onClick={() => props.onClick()}
      disabled={props.busy}
      aria-busy={props.busy}
    >
      <span>Connect apps</span>
      <span class="connect-app-stack" aria-hidden="true">
        <For each={STACK_APPS}>
          {(appId) => (
            <span data-app={appId}>
              <AppGlyph appId={appId} />
            </span>
          )}
        </For>
      </span>
    </button>
  );
}

type Resource = { tab: AgentResourceTab; name: string; description: string };

const RESOURCES: readonly Resource[] = [
  { tab: "mailbox", name: "Agent email", description: "A shared inbox for your workspace." },
  { tab: "cards", name: "Agent cards", description: "Agentcard cards with a spending limit." },
];

/** Opens a browser session on an owned computer; no account data is collected here. */
export function ConnectApps(props: ConnectAppsProps) {
  const id = createUniqueId();
  let dialog: HTMLDialogElement | undefined;
  let search: HTMLInputElement | undefined;
  let create: HTMLButtonElement | undefined;
  const [botId, setBotId] = createSignal(props.selectedBotId ?? props.bots[0]?.id ?? "");
  const [query, setQuery] = createSignal("");
  const chosen = createMemo(() => props.bots.find((bot) => bot.id === botId()) ?? props.bots[0]);
  const terms = createMemo(() => query().trim().toLocaleLowerCase().split(/\s+/).filter(Boolean));
  const apps = createMemo(() =>
    COMPUTER_APPS.filter((app) => {
      const text = `${app.name} ${app.description} ${app.category}`.toLocaleLowerCase();
      return terms().every((term) => text.includes(term));
    }),
  );

  const resources = createMemo(() =>
    props.onResources
      ? RESOURCES.filter((resource) =>
          terms().every((term) =>
            `${resource.name} ${resource.description}`.toLocaleLowerCase().includes(term),
          ),
        )
      : [],
  );

  createModalDialog(() => dialog, {
    open: () => true,
    onRequestClose: () => props.onClose(),
    initialFocus: () => search ?? create,
  });

  return (
    <dialog
      ref={dialog}
      class="connect-apps-dialog"
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-description`}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          props.onClose();
        }
        if (event.key !== "Tab") return;
        const controls = [
          ...(dialog?.querySelectorAll<HTMLElement>(
            "button:not(:disabled), input:not(:disabled), select:not(:disabled)",
          ) ?? []),
        ];
        const index = controls.indexOf(document.activeElement as HTMLElement);
        if ((event.shiftKey && index <= 0) || (!event.shiftKey && index === controls.length - 1)) {
          event.preventDefault();
          controls[event.shiftKey ? controls.length - 1 : 0]?.focus();
        }
      }}
    >
      <div class="connect-apps-heading">
        <h2 id={`${id}-title`}>Connect apps</h2>
        <button
          type="button"
          class="icon-btn"
          aria-label="Close apps"
          onClick={() => props.onClose()}
        >
          <svg viewBox="0 0 20 20" aria-hidden="true">
            <path d="m5 5 10 10M15 5 5 15" />
          </svg>
        </button>
      </div>
      <p id={`${id}-description`} class="connect-apps-description">
        {props.onResources
          ? "Connect your apps. Manage your workspace inbox and cards."
          : "Connect through your computer. Sign in, then return control to your bot."}
      </p>
      <Show
        when={chosen()}
        fallback={
          <div class="connect-apps-empty">
            <p>Create a bot to connect your apps.</p>
            <button ref={create} type="button" class="btn" onClick={() => props.onCreateBot()}>
              Create bot
            </button>
          </div>
        }
      >
        {(bot) => (
          <>
            <div class="connect-apps-toolbar">
              <label class="connect-apps-bot">
                <span>Bot</span>
                <select
                  value={bot().id}
                  onChange={(event) => setBotId(event.currentTarget.value)}
                  aria-label="Connect apps for bot"
                >
                  <For each={props.bots}>
                    {(option) => <option value={option.id}>{option.name}</option>}
                  </For>
                </select>
              </label>
              <label class="connect-apps-search">
                <svg viewBox="0 0 20 20" aria-hidden="true">
                  <circle cx="8.5" cy="8.5" r="5.5" />
                  <path d="m13 13 4 4" />
                </svg>
                <input
                  ref={search}
                  type="search"
                  aria-label="Search apps"
                  placeholder="Search apps"
                  value={query()}
                  onInput={(event) => setQuery(event.currentTarget.value)}
                  autocomplete="off"
                  spellcheck={false}
                />
              </label>
            </div>
            <ul class="connect-apps-list" aria-label="Available apps">
              <For each={resources()}>
                {(resource) => (
                  <li>
                    <span class="connect-app-icon connect-resource-icon">
                      <ResourceIcon kind={resource.tab} />
                    </span>
                    <span class="connect-app-copy">
                      <strong>{resource.name}</strong>
                      <span>{resource.description}</span>
                    </span>
                    <button
                      type="button"
                      class="connect-app-action"
                      aria-label={`Manage ${resource.name}`}
                      onClick={() =>
                        props.onResources?.(bot().parentBotId ?? bot().id, resource.tab)
                      }
                    >
                      Manage
                    </button>
                  </li>
                )}
              </For>
              <For each={apps()}>
                {(app) => (
                  <li>
                    <span class="connect-app-icon" data-app={app.id}>
                      <AppGlyph appId={app.id} />
                    </span>
                    <span class="connect-app-copy">
                      <strong>{app.name}</strong>
                      <span>{app.description}</span>
                    </span>
                    <button
                      type="button"
                      class="connect-app-action"
                      aria-label={`Connect ${app.name}`}
                      onClick={() => props.onConnect(bot().id, app.id)}
                    >
                      Connect
                    </button>
                  </li>
                )}
              </For>
            </ul>
            <Show when={!apps().length && !resources().length}>
              <p class="connect-apps-empty" role="status">
                No apps found.
              </p>
            </Show>
          </>
        )}
      </Show>
    </dialog>
  );
}

const APP_LOGOS: Partial<Record<ComputerAppId, string>> = {
  gmail: "/assets/apps/gmail.svg",
  "google-calendar": "/assets/apps/google-calendar.svg",
  "google-drive": "/assets/apps/google-drive.svg",
  slack: "/assets/apps/slack.svg",
  notion: "/assets/apps/notion.svg",
  github: "/assets/apps/github-light.svg",
  linkedin: "/assets/apps/linkedin.png",
};
const APP_MONOGRAMS: Partial<Record<ComputerAppId, string>> = { x: "X" };

export function AppGlyph(props: { appId: ComputerAppId }) {
  return (
    <span class="app-logo" aria-hidden="true">
      <Show
        when={APP_LOGOS[props.appId]}
        fallback={
          <span class="app-logo-fallback">
            <Show
              when={APP_MONOGRAMS[props.appId]}
              fallback={
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <rect x="3" y="4" width="18" height="16" rx="3" />
                  <path d="M3 9h18M7 6.5h1m3 0h1M7 13h10M7 16h6" />
                </svg>
              }
            >
              {(monogram) => <span class="app-logo-monogram">{monogram()}</span>}
            </Show>
          </span>
        }
      >
        {(logo) => (
          <img
            class={props.appId === "github" ? "app-logo-light" : undefined}
            src={logo()}
            width="24"
            height="24"
            alt=""
            draggable={false}
          />
        )}
      </Show>
      <Show when={props.appId === "github"}>
        <img
          class="app-logo-dark"
          src="/assets/apps/github-dark.svg"
          width="24"
          height="24"
          alt=""
          draggable={false}
        />
      </Show>
    </span>
  );
}
