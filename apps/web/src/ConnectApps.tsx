import type { Bot, ComputerAppId } from "@hush/contracts";
import { COMPUTER_APPS } from "@hush/contracts";
import { useEffect, useId, useRef, useState } from "react";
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

export function ConnectAppsButton({
  onClick,
  busy = false,
}: {
  onClick: () => void;
  busy?: boolean;
}) {
  return (
    <button
      type="button"
      className="side-connect-apps"
      onClick={onClick}
      disabled={busy}
      aria-busy={busy}
    >
      <span>Connect apps</span>
      <span className="connect-app-stack" aria-hidden="true">
        {(["gmail", "google-calendar", "slack"] as const).map((appId) => (
          <span key={appId} data-app={appId}>
            <AppGlyph appId={appId} />
          </span>
        ))}
      </span>
    </button>
  );
}

/** Opens a browser session on an owned computer; no account data is collected here. */
export function ConnectApps({
  bots,
  selectedBotId,
  onConnect,
  onCreateBot,
  onResources,
  onClose,
}: ConnectAppsProps) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const create = useRef<HTMLButtonElement>(null);
  const [botId, setBotId] = useState(selectedBotId ?? bots[0]?.id ?? "");
  const [query, setQuery] = useState("");
  const chosen = bots.find((bot) => bot.id === botId) ?? bots[0];
  const terms = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const apps = COMPUTER_APPS.filter((app) => {
    const text = `${app.name} ${app.description} ${app.category}`.toLocaleLowerCase();
    return terms.every((term) => text.includes(term));
  });

  const resources = onResources
    ? [
        {
          tab: "mailbox" as const,
          name: "Agent email",
          description: "A shared inbox for your workspace.",
        },
        {
          tab: "cards" as const,
          name: "Agent cards",
          description: "Agentcard cards with a spending limit.",
        },
      ].filter((resource) =>
        terms.every((term) =>
          `${resource.name} ${resource.description}`.toLocaleLowerCase().includes(term),
        ),
      )
    : [];

  useEffect(() => {
    const node = dialog.current;
    if (!node) return;
    const previous = document.activeElement;
    if (typeof node.showModal === "function") node.showModal();
    else node.setAttribute("open", "");
    (search.current ?? create.current)?.focus();
    return () => {
      if (typeof node.close === "function") node.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);

  return (
    <dialog
      ref={dialog}
      className="connect-apps-dialog"
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-description`}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }
        if (event.key !== "Tab") return;
        const controls = [
          ...(dialog.current?.querySelectorAll<HTMLElement>(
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
      <div className="connect-apps-heading">
        <h2 id={`${id}-title`}>Connect apps</h2>
        <button type="button" className="icon-btn" aria-label="Close apps" onClick={onClose}>
          <svg viewBox="0 0 20 20" aria-hidden="true">
            <path d="m5 5 10 10M15 5 5 15" />
          </svg>
        </button>
      </div>
      <p id={`${id}-description`} className="connect-apps-description">
        {onResources
          ? "Connect your apps. Manage your workspace inbox and cards."
          : "Connect through your computer. Sign in, then return control to your bot."}
      </p>
      {chosen ? (
        <>
          <div className="connect-apps-toolbar">
            <label className="connect-apps-bot">
              <span>Bot</span>
              <select
                value={chosen.id}
                onChange={(event) => setBotId(event.target.value)}
                aria-label="Connect apps for bot"
              >
                {bots.map((bot) => (
                  <option key={bot.id} value={bot.id}>
                    {bot.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="connect-apps-search">
              <svg viewBox="0 0 20 20" aria-hidden="true">
                <circle cx="8.5" cy="8.5" r="5.5" />
                <path d="m13 13 4 4" />
              </svg>
              <input
                ref={search}
                type="search"
                aria-label="Search apps"
                placeholder="Search apps"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                autoComplete="off"
                spellCheck={false}
              />
            </label>
          </div>
          <ul className="connect-apps-list" aria-label="Available apps">
            {resources.map((resource) => (
              <li key={resource.tab}>
                <span className="connect-app-icon connect-resource-icon">
                  <ResourceIcon kind={resource.tab} />
                </span>
                <span className="connect-app-copy">
                  <strong>{resource.name}</strong>
                  <span>{resource.description}</span>
                </span>
                <button
                  type="button"
                  className="connect-app-action"
                  aria-label={`Manage ${resource.name}`}
                  onClick={() => onResources?.(chosen.parentBotId ?? chosen.id, resource.tab)}
                >
                  Manage
                </button>
              </li>
            ))}
            {apps.map((app) => (
              <li key={app.id}>
                <span className="connect-app-icon" data-app={app.id}>
                  <AppGlyph appId={app.id} />
                </span>
                <span className="connect-app-copy">
                  <strong>{app.name}</strong>
                  <span>{app.description}</span>
                </span>
                <button
                  type="button"
                  className="connect-app-action"
                  aria-label={`Connect ${app.name}`}
                  onClick={() => onConnect(chosen.id, app.id)}
                >
                  Connect
                </button>
              </li>
            ))}
          </ul>
          {!apps.length && !resources.length ? (
            <p className="connect-apps-empty" role="status">
              No apps found.
            </p>
          ) : null}
        </>
      ) : (
        <div className="connect-apps-empty">
          <p>Create a bot to connect your apps.</p>
          <button ref={create} type="button" className="btn" onClick={onCreateBot}>
            Create bot
          </button>
        </div>
      )}
    </dialog>
  );
}

const APP_LOGOS = {
  gmail: "/assets/apps/gmail.svg",
  "google-calendar": "/assets/apps/google-calendar.svg",
  "google-drive": "/assets/apps/google-drive.svg",
  slack: "/assets/apps/slack.svg",
  notion: "/assets/apps/notion.svg",
  github: "/assets/apps/github-light.svg",
} satisfies Record<ComputerAppId, string>;

export function AppGlyph({ appId }: { appId: ComputerAppId }) {
  return (
    <span className="app-logo" aria-hidden="true">
      <img
        className={appId === "github" ? "app-logo-light" : undefined}
        src={APP_LOGOS[appId]}
        width="24"
        height="24"
        alt=""
        draggable={false}
      />
      {appId === "github" ? (
        <img
          className="app-logo-dark"
          src="/assets/apps/github-dark.svg"
          width="24"
          height="24"
          alt=""
          draggable={false}
        />
      ) : null}
    </span>
  );
}
