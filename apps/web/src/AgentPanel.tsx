import type { Bot } from "@hush/contracts";
import { useEffect, useId, useRef, useState } from "react";
import { botArt } from "./lib/bot-identity";
import type { ChatState } from "./lib/chat-store";
import { isRunActive } from "./lib/chat-store";
import { computerStateLabel } from "./lib/computer-labels";
import { ResourceIcon } from "./resource-ui";

type AgentPanelProps = {
  id?: string;
  bot: Bot;
  chat: ChatState | null;
  modelConnected: boolean;
  voiceConnected?: boolean;
  slackConnected?: boolean;
  /** Whether the owner's own machine ("your computer") is available to grant at all. */
  hostAvailable?: boolean;
  /** This device's human label, rendered on-device only; never sent to the API. */
  localLabel?: string;
  onCall: () => void;
  onSlack: () => void;
  onComputer: () => void;
  onResources?: () => void;
  /** Open the pane on the owner's own machine (local surface). */
  onOpenLocalComputer?: () => void;
  /** Ask to grant this bot access to the owner's own machine. */
  onAllowLocal?: () => void;
  /** Revoke this bot's access to the owner's own machine. */
  onRevokeLocal?: () => void;
  /** The preview failed to load: the computer may have stopped, so re-check its status. */
  onScreenError?: () => void;
  onClose: () => void;
};

export function AgentPanel({
  id,
  bot,
  chat,
  modelConnected,
  voiceConnected = false,
  slackConnected = false,
  hostAvailable = false,
  localLabel = "This computer",
  onCall,
  onSlack,
  onComputer,
  onResources,
  onOpenLocalComputer,
  onAllowLocal,
  onRevokeLocal,
  onScreenError,
  onClose,
}: AgentPanelProps) {
  const panel = useRef<HTMLElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  // Null is a state not known yet: it reads as connecting, never "Not connected".
  const computer = chat?.computer ?? null;
  const local = chat?.local ?? null;
  const localConnected = local?.grant?.connected ?? false;
  const localSubtext = !localConnected
    ? "Your computer"
    : local?.computer === "running"
      ? "Connected"
      : local?.computer === "error"
        ? "Something went wrong."
        : "Connecting…";
  // A preview that failed to load falls back to the glyph until the state moves on.
  const [previewFailed, setPreviewFailed] = useState(false);
  useEffect(() => {
    if (computer !== "running") setPreviewFailed(false);
  }, [computer]);
  const active = chat !== null && isRunActive(chat);
  const currentOnClose = useRef(onClose);
  currentOnClose.current = onClose;

  useEffect(() => {
    const previous = document.activeElement;
    const node = panel.current;
    close.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !document.querySelector("dialog[open]")) {
        currentOnClose.current();
      }
    };
    const onPointerDown = (event: PointerEvent) => {
      const anchor = node?.closest(".agent-menu-anchor") ?? node;
      if (event.target instanceof Node && !anchor?.contains(event.target)) {
        // Modal dialogs own their pointer interactions while above the popover.
        if (!document.querySelector("dialog[open]")) currentOnClose.current();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown);
      if (
        previous instanceof HTMLElement &&
        previous.isConnected &&
        (document.activeElement === document.body || node?.contains(document.activeElement))
      ) {
        previous.focus();
      }
    };
  }, []);

  const storedSteps =
    chat?.messages.flatMap((message) =>
      message.blocks.flatMap((block, blockIndex) =>
        block.kind === "steps"
          ? block.steps.map((step, stepIndex) => ({
              ...step,
              key: `${message.id}-${blockIndex}-${stepIndex}`,
            }))
          : [],
      ),
    ) ?? [];
  const hasLiveSteps = active && chat !== null && chat.liveSteps.length > 0;
  const steps = hasLiveSteps
    ? chat.liveSteps.map((step, index) => ({ ...step, key: `live-${index}` }))
    : storedSteps;
  const activity =
    steps.length > 0
      ? steps.slice(-3)
      : (chat?.messages.slice(-3).map((message) => ({
          key: message.id,
          // A schedule posts its instruction on the owner's behalf; the owner sent nothing.
          label:
            message.role === "bot"
              ? "Reply received"
              : message.scheduleId !== undefined
                ? "Scheduled"
                : "Message sent",
          count: 1,
        })) ?? []);

  return (
    <aside id={id} ref={panel} className="agent-panel" aria-label="Chat options">
      <div className="agent-profile">
        <div className="agent-profile-avatar">
          <img src={botArt(bot)} alt="" />
        </div>
        <div className="agent-profile-copy">
          <h2>{bot.name}</h2>
          <span className="agent-model-state" data-connected={modelConnected}>
            <span aria-hidden="true" />
            {active ? "Working" : modelConnected ? "Ready" : "No model connected"}
          </span>
        </div>
        <button
          ref={close}
          type="button"
          className="icon-btn agent-profile-close"
          aria-label="Close chat options"
          onClick={onClose}
        >
          <CloseGlyph />
        </button>
      </div>
      {bot.description ? <p className="agent-description">{bot.description}</p> : null}

      <section className="agent-computers" aria-label="Computers">
        <div className="agent-section-heading">
          <h3>Computers</h3>
        </div>
        <button
          type="button"
          className="agent-computer-preview"
          onClick={onComputer}
          aria-label="Open computer"
        >
          <span className="agent-computer-thumbnail">
            {computer === "running" && !previewFailed ? (
              <img
                src={`/computers/${bot.id}/screen.png`}
                alt="Computer preview"
                onError={() => {
                  setPreviewFailed(true);
                  onScreenError?.();
                }}
              />
            ) : (
              <ComputerGlyph />
            )}
          </span>
          <span className="agent-computer-copy">
            <strong>Computer</strong>
            <span className="agent-section-state" data-state={computer ?? undefined}>
              {chat ? computerStateLabel(computer) : "Loading…"}
            </span>
          </span>
          <span className="agent-computer-expand" aria-hidden="true">
            <ExpandGlyph />
          </span>
        </button>
        {hostAvailable ? (
          <div className="agent-computer-row">
            <button
              type="button"
              className="agent-computer-preview"
              onClick={localConnected ? onOpenLocalComputer : onAllowLocal}
              aria-label={localConnected ? `Open ${localLabel}` : `Allow ${localLabel}`}
            >
              <span className="agent-computer-thumbnail">
                <LaptopGlyph />
              </span>
              <span className="agent-computer-copy">
                <strong>{localLabel}</strong>
                <span
                  className="agent-section-state"
                  data-state={localConnected ? (local?.computer ?? undefined) : undefined}
                >
                  {localSubtext}
                </span>
              </span>
              {localConnected ? (
                <span className="agent-computer-expand" aria-hidden="true">
                  <ExpandGlyph />
                </span>
              ) : null}
            </button>
            <button
              type="button"
              className="agent-computer-allow"
              onClick={localConnected ? onRevokeLocal : onAllowLocal}
            >
              {localConnected ? "Disconnect" : "Allow"}
            </button>
          </div>
        ) : null}
      </section>

      <div className="agent-contact-actions">
        <button
          type="button"
          onClick={onCall}
          aria-label="Call"
          aria-description={voiceConnected ? "Connected" : "Not connected"}
        >
          <CallGlyph />
          <span className="agent-contact-copy">
            <strong>Call</strong>
            <small>{voiceConnected ? "Connected" : "Not connected"}</small>
          </span>
        </button>
        <button
          type="button"
          onClick={onSlack}
          aria-label="Slack"
          aria-description={slackConnected ? "Connected" : "Not connected"}
        >
          <SlackGlyph />
          <span className="agent-contact-copy">
            <strong>Slack</strong>
            <small>{slackConnected ? "Connected" : "Not connected"}</small>
          </span>
        </button>
      </div>

      {onResources ? (
        <button
          type="button"
          className="agent-resources-entry"
          aria-label="Open workspace mailbox"
          aria-description="Shared workspace inbox"
          onClick={onResources}
        >
          <ResourceIcon kind="mailbox" />
          <span>
            Mailbox<small>Shared workspace inbox</small>
          </span>
          <ResourceIcon kind="arrow" />
        </button>
      ) : null}
      <details className="agent-activity">
        <summary>
          <span>Recent activity</span>
          {hasLiveSteps ? <span className="agent-section-state">Live</span> : null}
          <svg className="agent-activity-chevron" viewBox="0 0 24 24" aria-hidden="true">
            <path d="m9 5 7 7-7 7" />
          </svg>
        </summary>
        {activity.length > 0 ? (
          <ul>
            {activity.map((step) => (
              <li key={step.key}>
                <span className="agent-activity-mark" aria-hidden="true" />
                <span>{step.label}</span>
                {step.count > 1 ? <small>×{step.count}</small> : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="agent-activity-empty">{chat ? "No activity yet." : "Loading…"}</p>
        )}
      </details>
    </aside>
  );
}

type WorkspaceConnectionDialogProps = {
  kind: "call" | "slack" | null;
  bot: Bot;
  onClose: () => void;
};

export function WorkspaceConnectionDialog({ kind, bot, onClose }: WorkspaceConnectionDialogProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const descriptionId = useId();

  useEffect(() => {
    if (!kind) return;
    const node = dialog.current;
    if (!node) return;
    const previous = document.activeElement;
    // Native modal dialogs contain focus and make the workspace behind them inert.
    if (typeof node.showModal === "function") node.showModal();
    else node.setAttribute("open", "");
    return () => {
      if (typeof node.close === "function") node.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, [kind]);

  if (!kind) return null;
  const call = kind === "call";

  return (
    <dialog
      ref={dialog}
      className="workspace-connection-dialog"
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <button
        type="button"
        className="icon-btn connection-dialog-close"
        aria-label="Close connection details"
        onClick={onClose}
      >
        <CloseGlyph />
      </button>
      <div className="connection-dialog-icon">{call ? <CallGlyph /> : <SlackGlyph />}</div>
      <h2 id={titleId}>{call ? `Call ${bot.name}` : "Slack"}</h2>
      <span className="connection-dialog-state">Not connected</span>
      <p id={descriptionId}>
        {call
          ? "Voice calling isn’t connected to this workspace yet."
          : "Slack isn’t connected to this workspace yet."}
      </p>
      <button type="button" className="btn connection-dialog-done" onClick={onClose}>
        Done
      </button>
    </dialog>
  );
}

type LocalComputerDialogProps = {
  open: boolean;
  bot: Bot;
  label: string;
  onAllow: () => void;
  onClose: () => void;
};

export function LocalComputerDialog({
  open,
  bot,
  label,
  onAllow,
  onClose,
}: LocalComputerDialogProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const descriptionId = useId();

  useEffect(() => {
    if (!open) return;
    const node = dialog.current;
    if (!node) return;
    const previous = document.activeElement;
    if (typeof node.showModal === "function") node.showModal();
    else node.setAttribute("open", "");
    return () => {
      if (typeof node.close === "function") node.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, [open]);

  if (!open) return null;

  return (
    <dialog
      ref={dialog}
      className="workspace-connection-dialog"
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <button
        type="button"
        className="icon-btn connection-dialog-close"
        aria-label="Close"
        onClick={onClose}
      >
        <CloseGlyph />
      </button>
      <div className="connection-dialog-icon">
        <LaptopGlyph />
      </div>
      <h2 id={titleId}>Allow {label}</h2>
      <p id={descriptionId}>
        {bot.name} can see and control this computer while you work together. You hold it by
        default; hand it over when you want, take back control anytime, and disconnect whenever.
      </p>
      <button type="button" className="btn connection-dialog-done" onClick={onAllow}>
        Allow
      </button>
    </dialog>
  );
}

function CallGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="m7 3 3 5-3 2c1.5 3.1 3.1 4.7 6 6l2-3 5 3-1 4C10 22 2 14 3 5l4-2Z" />
    </svg>
  );
}

function SlackGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M9 3v11m0 4v3M15 3v3m0 4v11M3 9h3m4 0h11M3 15h11m4 0h3" />
    </svg>
  );
}

function ComputerGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <rect x="3" y="4" width="18" height="13" rx="2" />
      <path d="M9 21h6m-3-4v4" />
    </svg>
  );
}

function LaptopGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <rect x="5" y="5" width="14" height="10" rx="1.5" />
      <path d="M3 19h18l-1.5-2H4.5L3 19Z" />
    </svg>
  );
}

function ExpandGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M14 4h6v6m0-6-7 7M10 20H4v-6m0 6 7-7" />
    </svg>
  );
}

function CloseGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="m6 6 12 12M6 18 18 6" />
    </svg>
  );
}
