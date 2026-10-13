import type { Bot, ChatPreview, LiveRun } from "@hush/contracts";
import { For, Show } from "solid-js";
import { BotChatItem } from "./BotChatItem";
import { BotSessionList, taskIsRunning } from "./BotSessions";
import { BotViewTabs } from "./BotViewTabs";
import { ConnectAppsButton } from "./ConnectApps";
import type { StoryItem } from "./lib/bot-status-story";
import { storySignature } from "./lib/bot-status-story";
import { unreadCount } from "./lib/chat-seen";
import type { StageView } from "./lib/types";
import { SidebarResizeHandle } from "./SidebarResizeHandle";
import { WorkspaceAssistant } from "./WorkspaceAssistant";
import type { WorkspaceArea } from "./WorkspaceRail";
import { WorkspaceRail } from "./WorkspaceRail";
import type { SelectionCounts } from "./WorkspaceStage";

type WorkspaceSidebarProps = {
  area: WorkspaceArea;
  selectedId: string | undefined;
  selected: Bot | undefined;
  /** The selected bot (or its parent) is a CMO, which has a Feed view. */
  feed: boolean;
  /** The workspace assistant (or one of its tasks) is the open chat. */
  assistantSelected: boolean;
  assistant: Bot | undefined;
  /** Companion bots, pinned first. */
  orderedBots: readonly Bot[];
  pins: ReadonlySet<string>;
  sessionsByParent: Readonly<Record<string, readonly Bot[]>>;
  previews: Readonly<Record<string, ChatPreview>>;
  /** The reply streaming for a bot right now, if any. */
  liveOf: (botId: string) => LiveRun | null;
  draftOf: (botId: string) => string | undefined;
  stories: Readonly<Record<string, readonly StoryItem[]>>;
  statusSeen: Readonly<Record<string, string>>;
  seen: Readonly<Record<string, number>>;
  stageView: StageView;
  counts: SelectionCounts | null;
  assistantOpening: boolean;
  assistantFailed: boolean;
  navigationOpen: boolean;
  listFailed: boolean;
  appBusy: boolean;
  /** The seam shows when the panel is on screen at full width. */
  resizable: boolean;
  sidebarWidth: number;
  onAssistant: () => void;
  onHome: () => void;
  onArea: (area: WorkspaceArea) => void;
  onNewBot: () => void;
  onSearch: () => void;
  onOpenConversation: (botId: string) => void;
  onSelectBot: (botId: string) => void;
  onOpenComputer: (botId: string) => void;
  onTogglePin: (botId: string) => void;
  onOpenStatus: (botId: string) => void;
  dpRef: (botId: string, element: HTMLButtonElement | null) => void;
  onView: (view: StageView) => void;
  onConnectApps: () => void;
  onWidth: (width: number) => void;
  onWidthCommit: (width: number) => void;
};

/** The rail, the assistant, the bot list with its task sessions, and the seam. */
export function WorkspaceSidebar(props: WorkspaceSidebarProps) {
  const activeTasks = (botId: string) =>
    (props.sessionsByParent[botId] ?? []).filter((session) =>
      taskIsRunning(props.previews[session.id]),
    ).length;
  // The open chat is read by definition; the seen effect persists the mark
  // after paint, so never flash its badge.
  const unread = (botId: string) =>
    botId === props.selectedId
      ? 0
      : unreadCount(props.seen[botId], props.previews[botId]?.message?.seq);
  const story = (botId: string) => props.stories[botId] ?? [];
  const sessionsSelectedId = () => (props.area === "bots" ? props.selectedId : undefined);
  // Pinning regroups the list, which moves the row under the focused control
  // and blurs it; keyboard focus stays where the owner left it.
  const togglePin = (botId: string) => {
    const focused = document.activeElement;
    props.onTogglePin(botId);
    if (
      focused instanceof HTMLElement &&
      focused.isConnected &&
      document.activeElement !== focused
    ) {
      focused.focus();
    }
  };
  return (
    <aside class="sidebar" data-open={props.navigationOpen || undefined}>
      <WorkspaceRail
        area={props.area}
        assistantSelected={props.assistantSelected}
        assistantOpening={props.assistantOpening}
        onAssistant={() => props.onAssistant()}
        onHome={() => props.onHome()}
        onArea={(next) => props.onArea(next)}
      />
      <div class="side-panel">
        <WorkspaceAssistant
          selected={props.assistantSelected}
          opening={props.assistantOpening}
          failed={props.assistantFailed}
          onOpen={() => props.onAssistant()}
        />
        <Show when={props.assistant}>
          {(assistant) => (
            <BotSessionList
              parent={assistant()}
              sessions={props.sessionsByParent[assistant().id] ?? []}
              selectedId={sessionsSelectedId()}
              previews={props.previews}
              onSelect={(botId) => props.onOpenConversation(botId)}
            />
          )}
        </Show>
        <button
          type="button"
          class="side-search"
          aria-label="Search workspace"
          aria-keyshortcuts="Meta+K Control+K"
          data-motion="seek"
          onClick={() => props.onSearch()}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="10.5" cy="10.5" r="6.5" />
            <path d="m16 16 4 4" />
          </svg>
          <span>Search</span>
          <kbd>{navigator.platform.startsWith("Mac") ? "⌘" : "Ctrl"}</kbd>
          <kbd>K</kbd>
        </button>
        <BotViewTabs
          view={props.area === "bots" && props.selected ? props.stageView : undefined}
          counts={
            props.selected && props.counts?.botId === props.selected.id ? props.counts : undefined
          }
          botName={props.selected?.name}
          feed={props.feed}
          spacesActive={props.area === "spaces"}
          onMailbox={() => props.onArea("mailbox")}
          mailboxActive={props.area === "mailbox"}
          onSpaces={() => props.onArea("spaces")}
          disabled={!props.selected}
          onView={(view) => props.onView(view)}
        />
        <nav class="nav" aria-label="Bots">
          <Show when={props.orderedBots.length > 0}>
            <div class="nav-group">
              <For each={props.orderedBots}>
                {(bot, index) => (
                  <>
                    <Show
                      when={
                        index() === 0 ||
                        props.pins.has(bot.id) !==
                          props.pins.has(props.orderedBots[index() - 1]?.id ?? "")
                      }
                    >
                      <h2 class="side-bot-group-title">
                        {props.pins.has(bot.id) ? "Pinned" : "Bots"}
                      </h2>
                    </Show>
                    <BotChatItem
                      bot={bot}
                      pinned={props.pins.has(bot.id)}
                      onTogglePin={() => togglePin(bot.id)}
                      onOpenComputer={() => props.onOpenComputer(bot.id)}
                      selected={props.area === "bots" && bot.id === props.selectedId}
                      preview={props.previews[bot.id]}
                      live={props.liveOf(bot.id)}
                      activeTasks={activeTasks(bot.id)}
                      draft={props.draftOf(bot.id)}
                      story={story(bot.id)}
                      statusUnseen={storySignature(story(bot.id)) !== props.statusSeen[bot.id]}
                      unread={unread(bot.id)}
                      onSelect={() => props.onSelectBot(bot.id)}
                      onOpenStatus={() => props.onOpenStatus(bot.id)}
                      dpRef={(element) => props.dpRef(bot.id, element)}
                    />
                    <BotSessionList
                      parent={bot}
                      sessions={props.sessionsByParent[bot.id] ?? []}
                      selectedId={sessionsSelectedId()}
                      previews={props.previews}
                      onSelect={(botId) => props.onOpenConversation(botId)}
                    />
                  </>
                )}
              </For>
            </div>
          </Show>
          <Show when={props.listFailed}>
            <p class="mt-2 text-sm text-danger">Something went wrong.</p>
          </Show>
          <button
            type="button"
            class="side-fab"
            aria-label="New bot"
            title="New bot"
            data-motion="turn"
            onClick={() => props.onNewBot()}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M12 5v14M5 12h14" />
            </svg>
          </button>
        </nav>
        <div class="side-private">
          <ConnectAppsButton busy={props.appBusy} onClick={() => props.onConnectApps()} />
        </div>
      </div>
      <Show when={props.resizable}>
        <SidebarResizeHandle
          width={props.sidebarWidth}
          onWidth={(width) => props.onWidth(width)}
          onWidthCommit={(width) => props.onWidthCommit(width)}
        />
      </Show>
    </aside>
  );
}
