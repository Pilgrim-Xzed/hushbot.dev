import type { Bot, SystemStatus } from "@hush/contracts";
import { BOT_NAME_MAX_LENGTH } from "@hush/contracts";
import { createEffect, createMemo, createSignal, on, Show } from "solid-js";
import { AgentPanel } from "./AgentPanel";
import { BotSessionBreadcrumb } from "./BotSessions";
import { ActivityTicker, activityLabelOf, bubbleKeyOf, WAITING } from "./ChatThread";
import { ComputerGlyph } from "./icons";
import { botArt } from "./lib/bot-identity";
import { isRunActive } from "./lib/chat-state";
import { lastSpoken } from "./lib/message-content";
import { awaitsAnswer } from "./lib/question";
import { Keyed } from "./lib/solid";
import type { BotChat } from "./lib/workspace-store";

type ChatTopbarProps = {
  bot: Bot;
  /** The bot's parent for a task session; the bot itself otherwise. */
  parent: Bot | undefined;
  chat: BotChat | null;
  system: SystemStatus | null;
  optionsOpen: boolean;
  optionsId: string;
  computerOpen: boolean;
  computerId: string;
  computerButtonRef?: (element: HTMLButtonElement) => void;
  onToggleComputer: (trigger: HTMLButtonElement) => void;
  hostAvailable: boolean;
  localLabel: string;
  locked: boolean;
  onParent: (parentId: string) => void;
  /** Saves a new name for that bot; rejects when it could not be saved. */
  onRename: (botId: string, name: string) => Promise<void>;
  onToggleOptions: () => void;
  onCloseOptions: () => void;
  onCall: () => void;
  onSlack: () => void;
  onResources: () => void;
  /** Opens the CMO's marketing Space. */
  onTemplateSpace: (spaceId: string) => void;
  /** Runs the CMO's setup again; resolves with the saved bot. */
  onRetryTemplateSetup: (botId: string) => Promise<Bot>;
  /** Opens the CMO's connections; the entry shows only for a CMO. */
  onConnections?: (botId: string) => void;
  onComputer: () => void;
  onOpenLocalComputer: () => void;
  onAllowLocal: () => void;
  onRevokeLocal: () => void;
  onScreenError: () => void;
};

/** The open chat's heading: who it is, and the bot's actions. */
export function ChatTopbar(props: ChatTopbarProps) {
  const [renameFailed, setRenameFailed] = createSignal(false);
  // A task session works in its CMO's Space, and setup belongs to that CMO.
  const root = () => props.parent ?? props.bot;
  // What the bot is doing, under its name while it works: the same words as
  // the reply row, which stay in view when the conversation is scrolled away.
  // Once it has stopped to ask, the word stays until the owner answers.
  const activity = createMemo(() => {
    const chat = props.chat;
    if (!chat) return undefined;
    if (isRunActive(chat)) return activityLabelOf(chat);
    return awaitsAnswer({ run: chat.run, message: lastSpoken(chat.messages) ?? null })
      ? WAITING
      : undefined;
  });
  // A failed rename belongs to the bot it was for.
  createEffect(
    on(
      () => props.bot.id,
      () => setRenameFailed(false),
      { defer: true },
    ),
  );
  return (
    <header class="topbar">
      <div class="agent-heading">
        <img src={botArt(props.bot)} alt="" />
        <span class="agent-heading-copy">
          {/* Names show whole, and the heading cuts them only when the room runs out. */}
          <h2
            aria-label={
              props.bot.parentBotId ? `${props.parent?.name} / ${props.bot.name}` : props.bot.name
            }
          >
            <Show
              when={props.bot.parentBotId ? props.parent : undefined}
              fallback={
                // The workspace assistant is Hush everywhere, so its name stays put.
                <Show
                  when={!props.bot.isWorkspaceAssistant}
                  fallback={<span title={props.bot.name}>{props.bot.name}</span>}
                >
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
          <Show when={renameFailed()}>
            <span role="alert">Couldn’t rename. Try again.</span>
          </Show>
          {/* The reply row announces the same words; the heading only shows them. */}
          <Show when={!renameFailed() && activity()}>
            {(label) => (
              <span class="agent-heading-status">
                <ActivityTicker
                  label={label()}
                  announce={false}
                  resetKey={props.chat ? bubbleKeyOf(props.chat) : undefined}
                />
              </span>
            )}
          </Show>
        </span>
      </div>
      <div class="bot-session-header-actions">
        <fieldset class="workspace-topbar-actions agent-menu-anchor" aria-label="Bot actions">
          <button
            ref={props.computerButtonRef}
            type="button"
            class="chat-computer-button"
            aria-label="Computer"
            title={props.computerOpen ? "Hide computer" : "Open computer"}
            aria-expanded={props.computerOpen}
            aria-controls={props.computerId}
            onClick={(event) => props.onToggleComputer(event.currentTarget)}
          >
            <ComputerGlyph />
            <span>Computer</span>
          </button>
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
              templateSpace={
                root().templateId === "cmo"
                  ? {
                      bot: root(),
                      onOpen: (spaceId) => props.onTemplateSpace(spaceId),
                      onRetry: (botId) => props.onRetryTemplateSetup(botId),
                    }
                  : undefined
              }
              onConnections={
                root().templateId === "cmo" && props.onConnections
                  ? () => props.onConnections?.(root().id)
                  : undefined
              }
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
        <button
          type="button"
          class="bot-title"
          aria-label={props.name}
          title={`Rename ${props.name}`}
          onClick={start}
        >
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
