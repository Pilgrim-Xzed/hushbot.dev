import type { Bot, ChatPreview, ComputerState, LiveRun } from "@hush/contracts";
import type { JSX } from "solid-js";
import { children, For, Show } from "solid-js";
import { BotChatItem } from "./BotChatItem";
import { ArchivedSessions, BotSessionList, taskIsRunning } from "./BotSessions";
import { ConnectAppsButton } from "./ConnectApps";
import { formatUnread, unreadCount } from "./lib/chat-seen";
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
  /** Each parent's archived tasks, reply threads included, behind its Archived toggle. */
  archivedByParent: Readonly<Record<string, readonly Bot[]>>;
  onArchiveTask: (botId: string) => Promise<void>;
  onRestoreTask: (botId: string) => Promise<void>;
  /** Reply threads have their own workspace destination. */
  threads?: readonly Bot[];
  previews: Readonly<Record<string, ChatPreview>>;
  /** The reply streaming for a bot right now, if any. */
  liveOf: (botId: string) => LiveRun | null;
  draftOf: (botId: string) => string | undefined;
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
  channels?: JSX.Element;
  onAssistant: () => void;
  onHome: () => void;
  onArea: (area: WorkspaceArea) => void;
  onNewBot: () => void;
  onSearch: () => void;
  onOpenConversation: (botId: string) => void;
  onSelectBot: (botId: string) => void;
  onOpenComputer: (botId: string) => void;
  /** The open chat's computer, shown on its bot's dp. */
  computer: { botId: string; state: ComputerState | null; open: boolean } | null;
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
  const channelContent = children(() => props.channels);
  const activeTasks = (botId: string) =>
    (props.sessionsByParent[botId] ?? []).filter((session) =>
      taskIsRunning(props.previews[session.id]),
    ).length;
  // The open chat is read by definition; the seen effect persists the mark
  // after paint, so never flash its badge.
  const unread = (botId: string) =>
    props.area === "bots" && botId === props.selectedId
      ? 0
      : unreadCount(props.seen[botId], props.previews[botId]?.message?.seq);
  const sessionsSelectedId = () => (props.area === "bots" ? props.selectedId : undefined);
  const unreadThreads = () =>
    (props.threads ?? []).filter((thread) => unread(thread.id) > 0).length;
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
  let sidebar!: HTMLElement;
  /** The element of a kind whose data attribute names this id. */
  const marked = (selector: string, key: string, id: string) =>
    [...sidebar.querySelectorAll<HTMLElement>(selector)].find(
      (element) => element.dataset[key] === id,
    );
  // Archive and Restore move the task out from under the pressed button, which drops focus to
  // the page: it lands on the restored row, else on the parent's Archived toggle.
  const shelveTask = async (parentId: string, botId: string, restore: boolean) => {
    const pressed = document.activeElement;
    await (restore ? props.onRestoreTask(botId) : props.onArchiveTask(botId));
    const active = document.activeElement;
    if (!(pressed instanceof HTMLElement) || pressed === document.body || pressed.isConnected)
      return;
    if (active && active !== document.body) return;
    const row = restore
      ? marked(".bot-session-item", "task", botId)?.querySelector<HTMLElement>(".bot-session-row")
      : undefined;
    (row ?? marked(".bot-session-archived-toggle", "parent", parentId))?.focus({
      preventScroll: true,
    });
  };
  return (
    <aside ref={sidebar} class="sidebar" data-open={props.navigationOpen || undefined}>
      <WorkspaceRail
        area={props.area}
        view={props.selected ? props.stageView : undefined}
        feed={props.feed}
        schedules={
          props.selected && props.counts?.botId === props.selected.id
            ? props.counts.schedules
            : undefined
        }
        assistantSelected={props.assistantSelected}
        assistantOpening={props.assistantOpening}
        onAssistant={() => props.onAssistant()}
        onHome={() => props.onHome()}
        onArea={(next) => props.onArea(next)}
        onView={(view) => props.onView(view)}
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
            <>
              <BotSessionList
                parent={assistant()}
                sessions={props.sessionsByParent[assistant().id] ?? []}
                selectedId={sessionsSelectedId()}
                previews={props.previews}
                onSelect={(botId) => props.onOpenConversation(botId)}
                onArchive={(botId) => void shelveTask(assistant().id, botId, false)}
              />
              <ArchivedSessions
                parent={assistant()}
                sessions={props.archivedByParent[assistant().id] ?? []}
                selectedId={sessionsSelectedId()}
                previews={props.previews}
                onSelect={(botId) => props.onOpenConversation(botId)}
                onRestore={(botId) => void shelveTask(assistant().id, botId, true)}
              />
            </>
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
        <button
          type="button"
          class="side-threads"
          aria-label="Threads"
          aria-description={unreadThreads() > 0 ? `${unreadThreads()} unread threads` : undefined}
          aria-current={props.area === "threads" ? "page" : undefined}
          onClick={() => props.onArea("threads")}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M4 4h16v12H10l-6 4ZM8 8h8m-8 4h5" />
          </svg>
          <span class="side-threads-label">Threads</span>
          <Show when={unreadThreads() > 0}>
            <span class="side-threads-count" aria-hidden="true">
              {formatUnread(unreadThreads())}
            </span>
          </Show>
        </button>
        <button
          type="button"
          class="side-threads"
          aria-label="Gather"
          aria-current={props.area === "gather" ? "page" : undefined}
          onClick={() => props.onArea("gather")}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M5 13v-1a7 7 0 0 1 14 0v1M5 12H4a1 1 0 0 0-1 1v4a1 1 0 0 0 1 1h2v-6Zm14 0h1a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1h-2v-6ZM12 18v3m-3-2v2m6-2v2" />
          </svg>
          <span class="side-threads-label">Gather</span>
        </button>
        <div class="side-conversations">
          {channelContent()}
          <nav class="nav" aria-label="Bots">
            <Show when={channelContent() && props.orderedBots.length > 0}>
              <h2 class="side-bot-group-title">Bots</h2>
            </Show>
            <Show when={props.orderedBots.length > 0}>
              <div class="nav-group">
                <For each={props.orderedBots}>
                  {(bot, index) => (
                    <>
                      <Show when={props.pins.has(bot.id) && index() === 0}>
                        <h2 class="side-bot-group-title">Pinned</h2>
                      </Show>
                      <BotChatItem
                        bot={bot}
                        pinned={props.pins.has(bot.id)}
                        onTogglePin={() => togglePin(bot.id)}
                        onOpenComputer={() => props.onOpenComputer(bot.id)}
                        computer={
                          props.computer?.botId === bot.id
                            ? { state: props.computer.state, open: props.computer.open }
                            : undefined
                        }
                        selected={props.area === "bots" && bot.id === props.selectedId}
                        preview={props.previews[bot.id]}
                        live={props.liveOf(bot.id)}
                        activeTasks={activeTasks(bot.id)}
                        draft={props.draftOf(bot.id)}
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
                        onArchive={(botId) => void shelveTask(bot.id, botId, false)}
                      />
                      <ArchivedSessions
                        parent={bot}
                        sessions={props.archivedByParent[bot.id] ?? []}
                        selectedId={sessionsSelectedId()}
                        previews={props.previews}
                        onSelect={(botId) => props.onOpenConversation(botId)}
                        onRestore={(botId) => void shelveTask(bot.id, botId, true)}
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
              <span>New bot</span>
            </button>
          </nav>
        </div>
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
