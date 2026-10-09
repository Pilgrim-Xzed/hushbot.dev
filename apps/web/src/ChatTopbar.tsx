import type { Bot, SystemStatus } from "@hush/contracts";
import { BOT_NAME_MAX_LENGTH } from "@hush/contracts";
import { createEffect, createSignal, on, Show } from "solid-js";
import { AgentPanel } from "./AgentPanel";
import { BotSessionBreadcrumb, SubTaskButton } from "./BotSessions";
import { botArt } from "./lib/bot-identity";
import { isRunActive } from "./lib/chat-state";
import { Keyed } from "./lib/solid";
import type { StageView } from "./lib/types";
import type { BotChat } from "./lib/workspace-store";

type ChatTopbarProps = {
  bot: Bot;
  /** The bot's parent for a task session; the bot itself otherwise. */
  parent: Bot | undefined;
  chat: BotChat | null;
  chatFailed: boolean;
  system: SystemStatus | null;
  stageView: StageView;
  sessionCreating: boolean;
  optionsOpen: boolean;
  optionsId: string;
  hostAvailable: boolean;
  localLabel: string;
  locked: boolean;
  onParent: (parentId: string) => void;
  /** Saves a new name for that bot; rejects when it could not be saved. */
  onRename: (botId: string, name: string) => Promise<void>;
  onCreateTask: () => void;
  onToggleOptions: () => void;
  onCloseOptions: () => void;
  onCall: () => void;
  onSlack: () => void;
  onResources: () => void;
  onComputer: () => void;
  onOpenLocalComputer: () => void;
  onAllowLocal: () => void;
  onRevokeLocal: () => void;
  onScreenError: () => void;
};

/** The open chat's heading: who, how it is doing, and the bot's actions. */
export function ChatTopbar(props: ChatTopbarProps) {
  const [renameFailed, setRenameFailed] = createSignal(false);
  // A failed rename belongs to the bot it was for.
  createEffect(
    on(
      () => props.bot.id,
      () => setRenameFailed(false),
      { defer: true },
    ),
  );
  const status = () =>
    props.chatFailed
      ? "Connection lost"
      : !props.chat
        ? "Connecting…"
        : isRunActive(props.chat)
          ? "Working…"
          : props.system?.modelConnected
            ? "Ready"
            : "Not connected";
  return (
    <header class="topbar">
      <div class="agent-heading">
        <img src={botArt(props.bot)} alt="" />
        <span class="agent-heading-copy">
          <h2
            aria-label={
              props.bot.parentBotId ? `${props.parent?.name} / ${props.bot.name}` : undefined
            }
          >
            <Show
              when={props.bot.parentBotId ? props.parent : undefined}
              fallback={
                // The workspace assistant is Hush everywhere, so its name stays put.
                <Show when={!props.bot.isWorkspaceAssistant} fallback={props.bot.name}>
                  <Keyed by={() => props.bot.id}>
                    {(botId) => (
                      <BotTitle
                        name={props.bot.name}
                        failed={renameFailed()}
                        onRename={async (name) => {
                          setRenameFailed(false);
                          try {
                            await props.onRename(botId, name);
                          } catch (error) {
                            if (props.bot.id === botId) setRenameFailed(true);
                            throw error;
                          }
                        }}
                        onCancel={() => setRenameFailed(false)}
                      />
                    )}
                  </Keyed>
                </Show>
              }
            >
              {(parent) => (
                <BotSessionBreadcrumb
                  parent={parent()}
                  session={props.bot}
                  onParent={() => props.onParent(parent().id)}
                />
              )}
            </Show>
          </h2>
          <Show when={renameFailed()} fallback={<span>{status()}</span>}>
            <span role="alert">Couldn’t rename. Try again.</span>
          </Show>
        </span>
      </div>
      <div class="bot-session-header-actions">
        <Show when={props.parent && props.stageView === "chat"}>
          <SubTaskButton busy={props.sessionCreating} onCreate={() => props.onCreateTask()} />
        </Show>
        <fieldset class="workspace-topbar-actions agent-menu-anchor" aria-label="Bot actions">
          <button
            type="button"
            class="icon-btn chat-options-button"
            aria-label="Chat options"
            title="Chat options"
            aria-expanded={props.optionsOpen}
            aria-controls={props.optionsId}
            onClick={() => props.onToggleOptions()}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <circle cx="12" cy="5" r="1.5" />
              <circle cx="12" cy="12" r="1.5" />
              <circle cx="12" cy="19" r="1.5" />
            </svg>
          </button>
          <Show when={props.optionsOpen}>
            <AgentPanel
              id={props.optionsId}
              bot={props.bot}
              chat={props.chat}
              modelConnected={props.system?.modelConnected ?? false}
              hostAvailable={props.hostAvailable}
              localLabel={props.localLabel}
              onCall={() => props.onCall()}
              onSlack={() => props.onSlack()}
              onResources={() => props.onResources()}
              onComputer={() => props.onComputer()}
              onOpenLocalComputer={() => props.onOpenLocalComputer()}
              onAllowLocal={() => props.onAllowLocal()}
              onRevokeLocal={() => props.onRevokeLocal()}
              onScreenError={() => props.onScreenError()}
              onClose={() => props.onCloseOptions()}
            />
          </Show>
        </fieldset>
      </div>
    </header>
  );
}

/** The bot's name, renamed in place: Enter or leaving the field saves, Escape keeps the old one. */
function BotTitle(props: {
  name: string;
  /** The last save failed; the field stays open for another try. */
  failed: boolean;
  onRename: (name: string) => Promise<void>;
  onCancel: () => void;
}) {
  const [editing, setEditing] = createSignal(false);
  const [value, setValue] = createSignal("");
  let saving = false;
  let input: HTMLInputElement | undefined;

  const start = () => {
    setValue(props.name);
    setEditing(true);
    input?.focus();
    input?.select();
  };
  const cancel = () => {
    setEditing(false);
    props.onCancel();
  };
  const commit = async () => {
    if (!editing() || saving) return;
    const next = value().trim();
    if (!next || next === props.name) {
      cancel();
      return;
    }
    saving = true;
    try {
      await props.onRename(next);
      setEditing(false);
    } catch {
      // The field stays open with the typed name, so a retry is one Enter away;
      // focus returns to it only if the owner hasn't moved on.
      const focused = document.activeElement;
      if (focused === input || focused === document.body || focused === null) input?.focus();
    } finally {
      saving = false;
    }
  };

  return (
    <Show
      when={editing()}
      fallback={
        <button type="button" class="bot-title" title="Rename" onClick={start}>
          {props.name}
        </button>
      }
    >
      <input
        ref={(element) => {
          input = element;
          queueMicrotask(() => {
            element.focus();
            element.select();
          });
        }}
        class="bot-title-input"
        aria-label="Bot name"
        aria-invalid={props.failed || undefined}
        maxlength={BOT_NAME_MAX_LENGTH}
        autocomplete="off"
        value={value()}
        onInput={(event) => setValue(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.isComposing) return;
          if (event.key === "Enter") {
            event.preventDefault();
            void commit();
          } else if (event.key === "Escape") {
            event.preventDefault();
            cancel();
          }
        }}
        onBlur={() => void commit()}
      />
    </Show>
  );
}
