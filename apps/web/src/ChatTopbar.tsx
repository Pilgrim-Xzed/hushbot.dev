import type { Bot, SystemStatus } from "@hush/contracts";
import { Show } from "solid-js";
import { AgentPanel } from "./AgentPanel";
import { BotSessionBreadcrumb, SubTaskButton } from "./BotSessions";
import { botArt, botModelConnected } from "./lib/bot-identity";
import { isRunActive } from "./lib/chat-state";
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
  const status = () =>
    props.chatFailed
      ? "Connection lost"
      : !props.chat
        ? "Connecting…"
        : isRunActive(props.chat)
          ? "Working…"
          : botModelConnected(props.system, props.bot)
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
            <Show when={props.parent} fallback={props.bot.name}>
              {(parent) => (
                <BotSessionBreadcrumb
                  parent={parent()}
                  session={props.bot}
                  onParent={() => props.onParent(parent().id)}
                />
              )}
            </Show>
          </h2>
          <span>{status()}</span>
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
              modelConnected={botModelConnected(props.system, props.bot)}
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
