import type { Bot } from "@hush/contracts";
import { toolLabel } from "@hush/contracts";
import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  Index,
  mergeProps,
  on,
  onCleanup,
  onMount,
  Show,
} from "solid-js";
import type { CmoSpaceEntryProps } from "./CmoSpaceEntry";
import { CmoSpaceEntry } from "./CmoSpaceEntry";
import { ComputerGlyph } from "./icons";
import { botArt } from "./lib/bot-identity";
import { isRunActive } from "./lib/chat-state";
import { computerStateLabel } from "./lib/computer-labels";
import { createEventListener, createModalDialog } from "./lib/solid";
import type { BotChat } from "./lib/workspace-store";
import { ResourceIcon } from "./resource-ui";

type AgentPanelProps = {
  id?: string;
  bot: Bot;
  chat: BotChat | null;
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
  /** A template bot's own Space; only the CMO has one. */
  templateSpace?: CmoSpaceEntryProps;
  /** Opens the bot's connections: the accounts and sites it publishes to. */
  onConnections?: () => void;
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

/** One line of the activity list: a tool call, a stored step or a message. */
type ActivityStep = {
  key: string;
  label: string;
  count: number;
  status?: string;
  durationMs?: number;
};

export function AgentPanel(rawProps: AgentPanelProps) {
  const props = mergeProps(
    {
      voiceConnected: false,
      slackConnected: false,
      hostAvailable: false,
      localLabel: "This computer",
    },
    rawProps,
  );
  let panel!: HTMLElement;
  let close!: HTMLButtonElement;
  // Null is a state not known yet: it reads as connecting, never "Not connected".
  const computer = () => props.chat?.computer ?? null;
  const local = () => props.chat?.local ?? null;
  const localConnected = () => local()?.grant?.connected ?? false;
  const localSubtext = () =>
    !localConnected()
      ? "Your computer"
      : local()?.computer === "running"
        ? "Connected"
        : local()?.computer === "error"
          ? "Something went wrong."
          : "Connecting…";
  // A preview that failed to load falls back to the glyph until the state moves on.
  const [previewFailed, setPreviewFailed] = createSignal(false);
  createEffect(
    on(computer, (state) => {
      if (state !== "running") setPreviewFailed(false);
    }),
  );
  const active = () => props.chat !== null && isRunActive(props.chat);

  onMount(() => {
    const previous = document.activeElement;
    close.focus();
    onCleanup(() => {
      if (
        previous instanceof HTMLElement &&
        previous.isConnected &&
        (document.activeElement === document.body || panel.contains(document.activeElement))
      ) {
        previous.focus();
      }
    });
  });
  createEventListener(document, "keydown", (event) => {
    if (event.key === "Escape" && !document.querySelector("dialog[open]")) props.onClose();
  });
  createEventListener(document, "pointerdown", (event) => {
    const anchor = panel.closest(".agent-menu-anchor") ?? panel;
    if (event.target instanceof Node && !anchor.contains(event.target)) {
      // Modal dialogs own their pointer interactions while above the popover.
      if (!document.querySelector("dialog[open]")) props.onClose();
    }
  });

  const storedSteps = createMemo<ActivityStep[]>(
    () =>
      props.chat?.messages.flatMap((message) =>
        message.blocks.flatMap((block, blockIndex) =>
          block.kind === "steps"
            ? block.steps.map((step, stepIndex) => ({
                ...step,
                key: `${message.id}-${blockIndex}-${stepIndex}`,
              }))
            : [],
        ),
      ) ?? [],
  );
  // The running reply's tool calls in order; a tool called again straight away
  // folds into one row with a count, the shape stored `steps` blocks already have.
  const liveSteps = createMemo<ActivityStep[]>(() => {
    const steps: ActivityStep[] = [];
    for (const block of props.chat?.live?.message.blocks ?? []) {
      if (block.kind !== "tool") continue;
      const label = toolLabel(block.name);
      const last = steps[steps.length - 1];
      if (last && last.label === label) {
        last.count += 1;
        last.status = block.status;
        last.durationMs = block.durationMs;
      } else {
        steps.push({
          key: `live-${block.id}`,
          label,
          count: 1,
          status: block.status,
          durationMs: block.durationMs,
        });
      }
    }
    return steps;
  });
  const hasLiveSteps = () => active() && liveSteps().length > 0;
  const steps = () => (hasLiveSteps() ? liveSteps() : storedSteps());
  const activity = createMemo<ActivityStep[]>(() =>
    steps().length > 0
      ? steps().slice(-3)
      : (props.chat?.messages.slice(-3).map((message) => ({
          key: message.id,
          // A schedule posts its instruction on the owner's behalf; the owner sent nothing.
          label:
            message.role === "bot"
              ? "Reply received"
              : message.scheduleId !== undefined
                ? "Scheduled"
                : "Message sent",
          count: 1,
        })) ?? []),
  );

  return (
    <aside id={props.id} ref={panel} class="agent-panel" aria-label="Chat options">
      <div class="agent-profile">
        <div class="agent-profile-avatar">
          <img src={botArt(props.bot)} alt="" />
        </div>
        <div class="agent-profile-copy">
          <h2>{props.bot.name}</h2>
          <span class="agent-model-state" data-connected={props.modelConnected}>
            <span aria-hidden="true" />
            {active() ? "Working" : props.modelConnected ? "Ready" : "No model connected"}
          </span>
        </div>
        <button
          ref={close}
          type="button"
          class="icon-btn agent-profile-close"
          aria-label="Close chat options"
          onClick={() => props.onClose()}
        >
          <CloseGlyph />
        </button>
      </div>
      <Show when={props.bot.description}>
        <p class="agent-description">{props.bot.description}</p>
      </Show>

      <section class="agent-computers" aria-label="Computers">
        <div class="agent-section-heading">
          <h3>Computers</h3>
        </div>
        <button
          type="button"
          class="agent-computer-preview"
          onClick={() => props.onComputer()}
          aria-label="Open computer"
        >
          <span class="agent-computer-thumbnail">
            <Show when={computer() === "running" && !previewFailed()} fallback={<ComputerGlyph />}>
              <img
                src={`/computers/${props.bot.id}/screen.png`}
                alt="Computer preview"
                onError={() => {
                  setPreviewFailed(true);
                  props.onScreenError?.();
                }}
              />
            </Show>
          </span>
          <span class="agent-computer-copy">
            <strong>Computer</strong>
            <span class="agent-section-state" data-state={computer() ?? undefined}>
              {props.chat ? computerStateLabel(computer()) : "Loading…"}
            </span>
          </span>
          <span class="agent-computer-expand" aria-hidden="true">
            <ExpandGlyph />
          </span>
        </button>
        <Show when={props.hostAvailable}>
          <div class="agent-computer-row">
            <button
              type="button"
              class="agent-computer-preview"
              onClick={() =>
                localConnected() ? props.onOpenLocalComputer?.() : props.onAllowLocal?.()
              }
              aria-label={
                localConnected() ? `Open ${props.localLabel}` : `Allow ${props.localLabel}`
              }
            >
              <span class="agent-computer-thumbnail">
                <LaptopGlyph />
              </span>
              <span class="agent-computer-copy">
                <strong>{props.localLabel}</strong>
                <span
                  class="agent-section-state"
                  data-state={localConnected() ? (local()?.computer ?? undefined) : undefined}
                >
                  {localSubtext()}
                </span>
              </span>
              <Show when={localConnected()}>
                <span class="agent-computer-expand" aria-hidden="true">
                  <ExpandGlyph />
                </span>
              </Show>
            </button>
            <button
              type="button"
              class="agent-computer-allow"
              onClick={() => (localConnected() ? props.onRevokeLocal?.() : props.onAllowLocal?.())}
            >
              {localConnected() ? "Disconnect" : "Allow"}
            </button>
          </div>
        </Show>
      </section>

      <div class="agent-contact-actions">
        <button
          type="button"
          onClick={() => props.onCall()}
          aria-label="Call"
          aria-description={props.voiceConnected ? "Connected" : "Not connected"}
        >
          <CallGlyph />
          <span class="agent-contact-copy">
            <strong>Call</strong>
            <small>{props.voiceConnected ? "Connected" : "Not connected"}</small>
          </span>
        </button>
        <button
          type="button"
          onClick={() => props.onSlack()}
          aria-label="Slack"
          aria-description={props.slackConnected ? "Connected" : "Not connected"}
        >
          <SlackGlyph />
          <span class="agent-contact-copy">
            <strong>Slack</strong>
            <small>{props.slackConnected ? "Connected" : "Not connected"}</small>
          </span>
        </button>
      </div>

      <Show when={props.templateSpace}>
        {(space) => (
          <CmoSpaceEntry
            bot={space().bot}
            onOpen={(spaceId) => space().onOpen(spaceId)}
            onRetry={(botId) => space().onRetry(botId)}
          />
        )}
      </Show>
      <Show when={props.onConnections}>
        <button
          type="button"
          class="agent-resources-entry"
          aria-label="Open connections"
          aria-description="Accounts and sites"
          onClick={() => props.onConnections?.()}
        >
          <LinkGlyph />
          <span>
            Connections<small>Accounts and sites</small>
          </span>
          <ResourceIcon kind="arrow" />
        </button>
      </Show>
      <Show when={props.onResources}>
        <button
          type="button"
          class="agent-resources-entry"
          aria-label="Open workspace mailbox"
          aria-description="Shared workspace inbox"
          onClick={() => props.onResources?.()}
        >
          <ResourceIcon kind="mailbox" />
          <span>
            Mailbox<small>Shared workspace inbox</small>
          </span>
          <ResourceIcon kind="arrow" />
        </button>
      </Show>
      <details class="agent-activity">
        <summary>
          <span>Recent activity</span>
          <Show when={hasLiveSteps()}>
            <span class="agent-section-state">Live</span>
          </Show>
          <svg class="agent-activity-chevron" viewBox="0 0 24 24" aria-hidden="true">
            <path d="m9 5 7 7-7 7" />
          </svg>
        </summary>
        <Show
          when={activity().length > 0}
          fallback={
            <p class="agent-activity-empty">{props.chat ? "No activity yet." : "Loading…"}</p>
          }
        >
          <ul>
            <Index each={activity()}>
              {(step) => (
                <li>
                  <span class="agent-activity-mark" aria-hidden="true" />
                  <span>{step().label}</span>
                  <Show when={step().count > 1}>
                    <small>×{step().count}</small>
                  </Show>
                </li>
              )}
            </Index>
          </ul>
        </Show>
      </details>
    </aside>
  );
}

type WorkspaceConnectionDialogProps = {
  kind: "call" | "slack" | null;
  bot: Bot;
  onClose: () => void;
};

export function WorkspaceConnectionDialog(props: WorkspaceConnectionDialogProps) {
  // A signal, not a plain ref: the <dialog> mounts after `kind` is set, so the
  // modal effect must re-run once the node exists.
  const [dialog, setDialog] = createSignal<HTMLDialogElement>();
  const titleId = createUniqueId();
  const descriptionId = createUniqueId();
  const call = () => props.kind === "call";

  // Native modal dialogs contain focus and make the workspace behind them inert.
  createModalDialog(dialog, {
    open: () => props.kind !== null,
    onRequestClose: () => props.onClose(),
  });

  return (
    <Show when={props.kind}>
      <dialog
        ref={setDialog}
        class="workspace-connection-dialog"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
      >
        <button
          type="button"
          class="icon-btn connection-dialog-close"
          aria-label="Close connection details"
          onClick={() => props.onClose()}
        >
          <CloseGlyph />
        </button>
        <div class="connection-dialog-icon">
          <Show when={call()} fallback={<SlackGlyph />}>
            <CallGlyph />
          </Show>
        </div>
        <h2 id={titleId}>{call() ? `Call ${props.bot.name}` : "Slack"}</h2>
        <span class="connection-dialog-state">Not connected</span>
        <p id={descriptionId}>
          {call()
            ? "Voice calling isn’t connected to this workspace yet."
            : "Slack isn’t connected to this workspace yet."}
        </p>
        <button type="button" class="btn connection-dialog-done" onClick={() => props.onClose()}>
          Done
        </button>
      </dialog>
    </Show>
  );
}

type LocalComputerDialogProps = {
  open: boolean;
  bot: Bot;
  label: string;
  onAllow: () => void;
  onClose: () => void;
};

export function LocalComputerDialog(props: LocalComputerDialogProps) {
  const [dialog, setDialog] = createSignal<HTMLDialogElement>();
  const titleId = createUniqueId();
  const descriptionId = createUniqueId();

  createModalDialog(dialog, {
    open: () => props.open,
    onRequestClose: () => props.onClose(),
  });

  return (
    <Show when={props.open}>
      <dialog
        ref={setDialog}
        class="workspace-connection-dialog"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
      >
        <button
          type="button"
          class="icon-btn connection-dialog-close"
          aria-label="Close"
          onClick={() => props.onClose()}
        >
          <CloseGlyph />
        </button>
        <div class="connection-dialog-icon">
          <LaptopGlyph />
        </div>
        <h2 id={titleId}>Allow {props.label}</h2>
        <p id={descriptionId}>
          {props.bot.name} can see and control this computer while you work together. You hold it by
          default; hand it over when you want, take back control anytime, and disconnect whenever.
        </p>
        <button type="button" class="btn connection-dialog-done" onClick={() => props.onAllow()}>
          Allow
        </button>
      </dialog>
    </Show>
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

function LaptopGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <rect x="5" y="5" width="14" height="10" rx="1.5" />
      <path d="M3 19h18l-1.5-2H4.5L3 19Z" />
    </svg>
  );
}

function LinkGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1.5 1.5M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1.5-1.5" />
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
