import type {
  AppAnswer,
  Bot,
  Channel,
  ChatPreview,
  ComputerAppId,
  ComputerSignInState,
  ComputerState,
  ConnectionProvider,
  MarketingAnswer,
  MarketingItem,
  Me,
  QuestionBlock,
  SendMessageInput,
  SystemStatus,
} from "@hush/contracts";
import { appRequestIsPending, BOT_CHARACTERS, BOT_CONTROL, COMPUTER_APPS } from "@hush/contracts";
import { ORPCError } from "@orpc/client";
import {
  batch,
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  mergeProps,
  on,
  onCleanup,
  onMount,
  Show,
} from "solid-js";
import { createStore, produce, unwrap } from "solid-js/store";
import { LocalComputerDialog, WorkspaceConnectionDialog } from "../AgentPanel";
import { AgentResources } from "../AgentResources";
import { BotStatusViewer } from "../BotStatusViewer";
import { BotThreads } from "../BotThreads";
import { ChannelSidebar } from "../ChannelSidebar";
import { ChannelView } from "../ChannelView";
import { ChatTopbar } from "../ChatTopbar";
import { cmoReady } from "../CmoSpaceEntry";
import { CommandPalette } from "../CommandPalette";
import { SENDING } from "../ComposerVoiceDialog";
import { ComputerResizeHandle, ComputerSidePanel } from "../ComputerPanel";
import { ConnectApps } from "../ConnectApps";
import { Gather } from "../Gather";
import { BOT_PINS_STORAGE_KEY, loadPinnedBots, storePinnedBots } from "../lib/bot-pins";
import { createBotStatuses } from "../lib/bot-status";
import type { StoryItem } from "../lib/bot-status-story";
import { buildStory } from "../lib/bot-status-story";
import { isRunActive, isStopping, OWNER_CONTROL } from "../lib/chat-state";
import type { CmoView } from "../lib/cmo-space-view";
import { createComposerSettings, replyOptions } from "../lib/composer-settings";
import { COMPUTER_SHARE_DEFAULT, storedShare, storeShare } from "../lib/computer-share";
import type { WhatsNew } from "../lib/desktop";
import {
  createEgressLink,
  createUpdater,
  desktopBridge,
  isDesktop,
  reportTheme,
  whatsNew,
} from "../lib/desktop";
import { createTranslator } from "../lib/i18n";
import { localComputerAllowed, subscribeLocalComputer } from "../lib/local-computer";
import { localDeviceId, localDeviceLabel } from "../lib/local-device";
import {
  canNotifyNow,
  checkCmoNotices,
  notifyEnabled,
  showBotNeedsYou,
  showSignInIdle,
} from "../lib/notify";
import type { PendingSend } from "../lib/pending-sends";
import {
  classifySendError,
  loadPendingSends,
  matchesPendingSend,
  SEND_ATTEMPT_TIMEOUT_MS,
  SendUnsettledError,
  storePendingSends,
} from "../lib/pending-sends";
import type { QuestionAnswer } from "../lib/question";
import { answerMessage, awaitsAnswer, messageText, openQuestion } from "../lib/question";
import { rpc } from "../lib/rpc";
import { SIDEBAR_WIDTH_DEFAULT, storedSidebarWidth, storeSidebarWidth } from "../lib/sidebar-width";
import {
  createDocumentVisibility,
  createEventListener,
  createExternalStore,
  createMediaQuery,
  Keyed,
} from "../lib/solid";
import { delay } from "../lib/stream";
import { activePlan, subscriptionRefusal } from "../lib/subscription";
import { currentTheme, subscribeTheme } from "../lib/theme";
import type { StageView, ViewCounts } from "../lib/types";
import { createAccountStream } from "../lib/workspace/account-stream";
import type { ComputerSurface } from "../lib/workspace/chat-session";
import {
  createBootPoll,
  createChatSession,
  createComputerSeqs,
  createLocalPoll,
  freshAnswer,
} from "../lib/workspace/chat-session";
import { workspaceCommands } from "../lib/workspace/commands";
import { createEgressInitializer } from "../lib/workspace/egress-initializer";
import { createNavigation } from "../lib/workspace/navigation";
import { derivePreviews, seedPreviews } from "../lib/workspace/previews";
import { createSeenMarks } from "../lib/workspace/seen";
import { createWorkspaceCards } from "../lib/workspace-cards";
import { createWorkspaceStore } from "../lib/workspace-store";
import type { StopPhase } from "../MessageComposer";
import type { NewBot } from "../NewBotChat";
import { NewBotChat } from "../NewBotChat";
import { QuestionAnswerError, siteAddress } from "../QuestionCard";
import type { SettingsSection } from "../SettingsView";
import { SettingsView } from "../SettingsView";
import { SpacesView } from "../SpacesView";
import { TeamView } from "../TeamView";
import { UpdateToast } from "../UpdateToast";
import { releaseNotesEnabled, storeReleaseNotes, WhatsNewDialog } from "../WhatsNewDialog";
import { WorkspaceBar } from "../WorkspaceBar";
import { WorkspaceMailbox } from "../WorkspaceMailbox";
import type { WorkspaceArea } from "../WorkspaceRail";
import { WorkspaceSidebar } from "../WorkspaceSidebar";
import type { SelectionCounts } from "../WorkspaceStage";
import { WorkspaceStage } from "../WorkspaceStage";

/** Wait before each system.status attempt: once immediately, then three short retries. */
const SYSTEM_STATUS_DELAYS_MS = [0, 500, 1_000, 2_000] as const;

/** An open library re-reads its pages on this tick, for changes from other windows. */
const SPACES_REFRESH_MS = 20_000;

/** The server waits 5 s per run and per sub task it stops; past this the client reports the lost reply and keeps Stop pressable. */
const STOP_TIMEOUT_MS = 20_000;

/** How each view's count is asked. A skill counts only while the bot uses it. */
const COUNT_ASKS: Record<keyof ViewCounts, (botId: string) => Promise<number>> = {
  schedules: (botId) => rpc.schedules.list({ botId }).then(({ schedules }) => schedules.length),
  skills: (botId) =>
    rpc.skills.list({ botId }).then(({ skills }) => skills.filter((skill) => skill.enabled).length),
};

type AppConnection = {
  botId: string;
  appId: ComputerAppId;
  blockId?: string;
  phase: "opening" | "ready" | "failed";
};

/** What the composer invites while the bot waits for the product's website, or its description. */
const DESCRIBE_PRODUCT_PLACEHOLDER = "Describe your product…";

const SESSION_LIMIT_COPY = "This bot has reached its sub task limit. Archive a task first.";

/** Task sessions under each parent: open ones (reply threads live in Threads) or shelved ones (threads included, so they stay reachable). */
function groupSessions(bots: readonly Bot[], archived: boolean): Record<string, Bot[]> {
  const groups: Record<string, Bot[]> = {};
  for (const bot of bots) {
    if (!bot.parentBotId || (bot.archivedAt !== undefined) !== archived) continue;
    if (!archived && bot.threadSourceMessageId) continue;
    groups[bot.parentBotId] ??= [];
    groups[bot.parentBotId]?.push(bot);
  }
  return groups;
}

type HomeProps = {
  /** The signed-in account: its team names the sidebar, its plan gates creating and sending. */
  me: Me;
  onSignOut: () => void;
  /** Opens the plans page. */
  onPlans: () => void;
  /** Re-reads `me` after the server refused an action the plan no longer covers. */
  onRefreshMe: () => void;
  initialCreating?: boolean;
  /** Open the bot prepared during setup once it appears in the saved list. */
  initialBotId?: string;
  /** Legacy setup hint; computer visibility is now always chosen by the owner. */
  initialComputerOpen?: boolean;
  initialArea?: WorkspaceArea;
  active?: boolean;
};

export function Home(rawProps: HomeProps) {
  const props = mergeProps({ initialCreating: false, active: true }, rawProps);
  const store = createWorkspaceStore();
  const seqs = createComputerSeqs();
  const plan = createMemo(() => activePlan(props.me));
  const workspaceCards = createWorkspaceCards(() => props.me.userId);
  const updater = createUpdater();
  const t = createTranslator();
  // "Through your Mac": only the macOS desktop can carry a bot's browser.
  const egressLink = createEgressLink();

  // Bots in list order: the saved list first, then those that appeared since.
  const bots = createMemo(() => Object.values(store.state.bots));
  const assistant = createMemo(() => bots().find((bot) => bot.isWorkspaceAssistant));
  const companionBots = createMemo(() =>
    bots().filter((bot) => !bot.isWorkspaceAssistant && !bot.parentBotId),
  );
  const sessionsByParent = createMemo(() => groupSessions(bots(), false));
  const archivedByParent = createMemo(() => groupSessions(bots(), true));
  const replyThreads = createMemo(() =>
    bots().filter((bot) => bot.threadSourceMessageId && !bot.archivedAt),
  );
  const [sourceTarget, setSourceTarget] = createSignal<{ botId: string; messageId: string }>();
  const pendingThreads = new Map<string, Promise<Bot>>();

  // The bot whose status story is open full screen, if any.
  const [statusViewer, setStatusViewer] = createSignal<string | null>(null);
  const [selectedChannel, setSelectedChannel] = createSignal<Channel | null>(null);
  const [channelRefresh, setChannelRefresh] = createSignal(0);
  // Chat options open Settings on a section; leaving Settings forgets the request.
  const [settingsRequest, setSettingsRequest] = createSignal<{ section: SettingsSection }>();
  const [connectionsBotId, setConnectionsBotId] = createSignal<string>();
  let connectionRequestId = 0;
  const [connectionTask, setConnectionTask] = createSignal<{
    id: number;
    botId: string;
    provider?: ConnectionProvider | undefined;
    returnTo: "chat" | "feed";
  }>();
  const [workControlsRequest, setWorkControlsRequest] = createSignal(0);
  const [feedControlsRequest, setFeedControlsRequest] = createSignal(0);
  const [controlsReturnBot, setControlsReturnBot] = createSignal<string>();
  const nav = createNavigation({
    initialArea: props.initialArea,
    initialCreating: props.initialCreating,
    initialBotId: props.initialBotId,
    hasBot: (botId) => store.state.bots[botId] !== undefined,
    onSelectIntent: () => setStatusViewer(null),
  });
  const {
    area,
    setArea,
    selectedId,
    setSelectedId,
    creating,
    setCreating,
    setViews,
    stageView,
    navigationOpen,
    setNavigationOpen,
    listed,
  } = nav;
  // A source jump belongs only to that visit, not a later return through ordinary navigation.
  createEffect(() => {
    const target = sourceTarget();
    if (
      target &&
      (area() !== "bots" || selectedId() !== target.botId || creating() || stageView() !== "chat")
    )
      setSourceTarget(undefined);
  });
  createEffect(
    on(
      () => props.initialArea,
      (initial) => {
        if (initial) setArea(initial);
      },
      { defer: true },
    ),
  );
  createEffect(
    on(area, (current) => {
      if (current !== "settings") {
        setSettingsRequest(undefined);
      }
    }),
  );
  const openConnections = (
    botId: string,
    provider?: ConnectionProvider,
    returnTo?: "chat" | "feed",
  ) => {
    batch(() => {
      setAgentPanelOpen(false);
      if (returnTo) {
        setCreating(false);
        setSelectedId(botId);
        setViews({ botId, stageView: "chat" });
        setArea("bots");
        closeComputer();
        setConnectionTask({ id: ++connectionRequestId, botId, provider, returnTo });
      } else {
        setConnectionTask(undefined);
        setConnectionsBotId(botId);
        setSettingsRequest({ section: "connections" });
        setArea("settings");
      }
    });
  };
  createEffect(() => {
    const task = connectionTask();
    if (task && (area() !== "bots" || selectedId() !== task.botId || stageView() !== "chat"))
      setConnectionTask(undefined);
  });
  const returnFromConnections = () => {
    const task = connectionTask();
    if (!task || !store.state.bots[task.botId]) return;
    batch(() => {
      setCreating(false);
      setSelectedId(task.botId);
      setViews({ botId: task.botId, stageView: task.returnTo });
      setArea("bots");
      setConnectionTask(undefined);
      setControlsReturnBot(task.botId);
      if (task.returnTo === "chat") setWorkControlsRequest((value) => value + 1);
      else setFeedControlsRequest((value) => value + 1);
    });
  };

  const [sessionCreating, setSessionCreating] = createSignal(false);
  const [sessionError, setSessionError] = createSignal<{
    parentId: string;
    message: string;
    retry: () => void;
  } | null>(null);
  let sessionRequest = false;
  const sessionNonces = new Map<string, string>();
  type StopRequest = { phase: "requested" | "failed"; runId: string | undefined };
  /** Stop presses per bot, tied to the run they were for: waiting, or refused. Cleared when that run moves on. */
  const [stopRequests, setStopRequests] = createSignal<Readonly<Record<string, StopRequest>>>({});
  const dropStopRequest = (botId: string, runId: string | undefined) =>
    setStopRequests((current) => {
      const record = current[botId];
      if (!record || record.runId !== runId) return current;
      const next = { ...current };
      delete next[botId];
      return next;
    });
  // A chat opened by this screen's own creation takes focus once it loads: its
  // transcript when the bot spoke first (a question is then one Tab away), else the composer.
  let focusNewSession: { botId: string; transcript: boolean } | null = null;
  /**
   * Counts new-bot chats opened: each New bot is a fresh, empty one, and a slow
   * save only lands in the chat it came from.
   */
  const [draftGeneration, setDraftGeneration] = createSignal(0);
  /**
   * The bot just created here, until its introduction has arrived on screen.
   * Only this session's own creation plays it; any other visit shows it at once.
   */
  const [revealIntro, setRevealIntro] = createSignal<string>();
  // Leaving the new bot before its introduction arrived spends the reveal.
  createEffect(() => {
    const botId = revealIntro();
    if (botId !== undefined && (creating() || selectedId() !== botId)) setRevealIntro(undefined);
  });
  const [assistantOpening, setAssistantOpening] = createSignal(false);
  const [assistantFailed, setAssistantFailed] = createSignal(false);
  let assistantRequest = false;
  let overviewHeading: HTMLHeadingElement | undefined;
  let focusOverview = false;
  // The server refused a send for the plan; a fresh `me` decides again.
  const [sendRefused, setSendRefused] = createSignal(false);
  createEffect(
    on(
      () => props.me,
      () => setSendRefused(false),
      { defer: true },
    ),
  );
  const [failed, setFailed] = createSignal(false);
  const [listAttempt, setListAttempt] = createSignal(0);
  const [pinnedBots, setPinnedBots] = createSignal(loadPinnedBots());
  createEventListener(window, "storage", (event) => {
    if (event.key === BOT_PINS_STORAGE_KEY || event.key === null) setPinnedBots(loadPinnedBots());
  });
  const togglePinnedBot = (botId: string) => {
    const current = pinnedBots();
    const next = current.includes(botId)
      ? current.filter((id) => id !== botId)
      : [...current, botId];
    setPinnedBots(next);
    storePinnedBots(next);
  };
  const [commandOpen, setCommandOpen] = createSignal(false);
  const [appsOpen, setAppsOpen] = createSignal(false);
  const [resources, setResources] = createSignal(false);
  const [appConnection, setAppConnection] = createSignal<AppConnection | null>(null);
  const [appRequest, setAppRequest] = createSignal(false);
  // Drafts stay local to this signed-in screen and are isolated by bot.
  const [drafts, setDrafts] = createStore<Record<string, string>>({});
  // How each bot's replies run, chosen under its composer and remembered per device.
  const composerSettings = createComposerSettings();
  // The one previews answer, for bots whose chats the store has not seen yet.
  const [seeded, setSeeded] = createSignal<Record<string, ChatPreview>>({});
  const [system, setSystem] = createSignal<SystemStatus | null>(null);
  const [egressInitializationFailed, setEgressInitializationFailed] = createSignal(false);
  let egressInitialized = false;
  // Bumped by reselecting a failed bot; re-runs the snapshot and revives the stream.
  const [chatAttempt, setChatAttempt] = createSignal(0);
  // Starting a computer never opens it. Only an explicit viewer action does.
  const [panelOpen, setPanelOpen] = createSignal(false);
  const [computerExpanded, setComputerExpanded] = createSignal(false);
  // How much of the workspace the open computer takes; remembered per device.
  const [computerShare, setComputerShare] = createSignal(storedShare() ?? COMPUTER_SHARE_DEFAULT);
  const [computerResizing, setComputerResizing] = createSignal(false);
  const [agentPanelOpen, setAgentPanelOpen] = createSignal(false);
  const chatOptionsId = createUniqueId();
  const computerPanelId = createUniqueId();
  let computerButton: HTMLButtonElement | undefined;
  let computerOpener: HTMLButtonElement | undefined;
  let computerOpenerBotId: string | undefined;
  // Which computer the pane shows: the bot's own, or the owner's own machine.
  const [computerSurface, setComputerSurface] = createSignal<ComputerSurface>("own");
  // The selected bot's schedule and skill counts, beside its views. Asked once
  // per selection, then reported by the open view; an answer asked before the view's
  // latest report is stale and dropped. Null while unknown.
  const [counts, setCounts] = createSignal<SelectionCounts | null>(null);
  const countReports = { schedules: 0, skills: 0 };
  // Whether the selection the counts belong to is still open.
  let countsLive: () => boolean = () => false;
  // The shared library stays mounted after opening so unsaved edits survive navigation.
  const [spacesVisited, setSpacesVisited] = createSignal(props.initialArea === "spaces");
  const [spaceChanges, setSpaceChanges] = createSignal(0);
  /** How many times each Space changed this session: a CMO's Library reads its Space again. */
  const [spaceEpochs, setSpaceEpochs] = createSignal<Readonly<Record<string, number>>>({});
  const spaceEpoch = (spaceId: string) => spaceEpochs()[spaceId] ?? 0;
  const [spaceRequest, setSpaceRequest] = createSignal<{
    spaceId: string;
    pageId?: string;
    view?: CmoView;
  }>();
  createEffect(() => {
    if (area() === "spaces") setSpacesVisited(true);
  });
  // The "allow your computer" consent dialog.
  const [localDialogOpen, setLocalDialogOpen] = createSignal(false);
  const [sidebarCollapsed, setSidebarCollapsed] = createSignal(false);
  // The sidebar's inline size; remembered per device.
  const [sidebarWidth, setSidebarWidth] = createSignal(
    storedSidebarWidth() ?? SIDEBAR_WIDTH_DEFAULT,
  );
  const compact = createMediaQuery("(max-width: 760px)");
  createEffect(on(compact, () => setNavigationOpen(false), { defer: true }));
  // At this width the computer covers the chat instead of sharing the row.
  const overlay = createMediaQuery("(max-width: 1100px)");
  const [connectionDialog, setConnectionDialog] = createSignal<"call" | "slack" | null>(null);
  // A hidden or minimized window reads nothing: replies that land there stay unread.
  const visible = createDocumentVisibility();
  // Restore the opener once the chat is visible again, unless closing navigated away.
  let computerReturnFocus:
    | { botId: string | undefined; trigger: HTMLButtonElement | undefined }
    | undefined;
  createEffect(
    on([panelOpen, area, selectedId], ([open, current, botId]) => {
      if (open) return;
      const restore = computerReturnFocus;
      computerReturnFocus = undefined;
      if (!restore || current !== "bots" || botId !== restore.botId) return;
      const trigger = restore.trigger;
      const sidebarHidden =
        trigger?.closest(".side-panel") && (compact() ? !navigationOpen() : sidebarCollapsed());
      const target =
        trigger?.isConnected && !sidebarHidden && !trigger.closest("[hidden], [inert]")
          ? trigger
          : computerButton;
      target?.focus({ preventScroll: true });
    }),
  );

  const session = createChatSession({
    store,
    seqs,
    selectedId,
    attempt: chatAttempt,
    onSnapshot: (botId, snapshot) => {
      // A fresh sub task opens on its task, ready to send, unless a send of this tab's is
      // already on its way there (kept across a reload): its words are not offered twice.
      const task = store.state.bots[botId]?.task;
      if (
        task &&
        snapshot.messages.length === 0 &&
        !snapshot.run &&
        drafts[botId] === undefined &&
        pendingSends[botId] === undefined
      ) {
        setDrafts(botId, task);
      }
    },
    onRefused: () => {
      setSendRefused(true);
      props.onRefreshMe();
    },
  });
  const chat = session.chat;
  /**
   * How many times each root CMO's runs, its task sessions' included,
   * completed this session: its ledger reads again on every bump.
   */
  const [ledgerEpochs, setLedgerEpochs] = createSignal<Readonly<Record<string, number>>>({});
  const ledgerEpoch = (botId: string) => ledgerEpochs()[botId] ?? 0;
  /** Root CMOs whose Space is ready: Spaces offers their marketing views. */
  const cmoBots = createMemo(() =>
    bots().filter((bot) => bot.templateId === "cmo" && !bot.parentBotId && cmoReady(bot)),
  );
  /** A run completed: a CMO's notices are checked, then its ledger reads again. */
  const runCompleted = (botId: string) => {
    void checkCmoNotices(botId, { bot: (id) => store.state.bots[id], openFeed });
    const bot = store.state.bots[botId];
    const root = bot?.parentBotId ? store.state.bots[bot.parentBotId] : bot;
    if (root?.templateId === "cmo")
      setLedgerEpochs((current) => ({ ...current, [root.id]: (current[root.id] ?? 0) + 1 }));
  };
  // One stream for every bot the account owns; the store applies it per bot.
  const account = createAccountStream({
    store,
    onFrame: (frame) => {
      seqs.note(frame);
      if (frame.kind === "event")
        durableSeqSeen.set(
          frame.botId,
          Math.max(durableSeqSeen.get(frame.botId) ?? 0, frame.event.seq),
        );
      // The stream is (back) up: an attempt the bound should have ended is cut short and
      // repeated; every other unsettled send tries once more.
      if (frame.kind === "connected") {
        for (const botId of Object.keys(pendingSends)) {
          const attempt = attempts.get(botId);
          if (attempt && Date.now() - attempt.at >= SEND_ATTEMPT_TIMEOUT_MS)
            attempt.controller.abort("reconnected");
          else if (!attempt) retryPendingSend(botId);
        }
      }
      // The server's own copy of a pending send arrived: it was accepted. A copy of a send this
      // tab already saw accepted by its answer belongs to that send, never to a later identical one.
      if (frame.kind === "event" && frame.event.type === "message.created") {
        const record = pendingSends[frame.botId];
        if (
          record &&
          record.phase !== "refused" &&
          frame.event.seq > record.afterSeq &&
          !acceptedMessageIds.has(frame.event.message.id) &&
          matchesPendingSend(record, frame.event.message)
        )
          settlePendingSend(frame.botId, record.nonce);
      }
      if (frame.kind === "event" && frame.event.type === "space.changed") {
        const { spaceId } = frame.event;
        setSpaceChanges((current) => current + 1);
        setSpaceEpochs((current) => ({ ...current, [spaceId]: (current[spaceId] ?? 0) + 1 }));
      }
      // Switched on or off anywhere, perhaps for another Mac: this Mac re-reads its links.
      if (frame.kind === "event" && frame.event.type === "computer.egress") {
        void egressLink?.sync(frame.botId);
      }
      if (frame.kind === "event" && frame.event.type === "run.completed") {
        runCompleted(frame.botId);
      }
      if (
        frame.kind === "event" &&
        (frame.event.type === "run.started" ||
          frame.event.type === "run.completed" ||
          frame.event.type === "run.failed" ||
          frame.event.type === "run.cancelled")
      ) {
        const { botId } = frame;
        const { type, runId } = frame.event;
        setStopRequests((current) => {
          const record = current[botId];
          if (!record) return current;
          // A new run supersedes the record; a terminal event clears only the run it was for.
          // The asked run's own run.started (a snapshot can show it running first) is no new run.
          const asked = record.runId !== undefined && record.runId === runId;
          if (type === "run.started" ? asked : record.runId !== undefined && !asked) return current;
          const next = { ...current };
          delete next[botId];
          return next;
        });
      }
      // The owner's private sign-in has waited a quarter hour: one notice from the hold's
      // bot while Hush is in the background; its click opens that bot's computer.
      if (
        frame.kind === "event" &&
        frame.event.type === "computer.control" &&
        frame.event.surface === "own" &&
        frame.event.control.notice === "sign-in-idle" &&
        frame.event.control.signIn?.botId === frame.botId &&
        notifyEnabled() &&
        !document.hasFocus()
      ) {
        const { botId } = frame;
        showSignInIdle(() => {
          openConversation(botId);
          showComputer();
        });
      }
    },
    onReconnected: () => {
      session.resnapshot();
      // Bot frames are live-only: an archive or restore made elsewhere meanwhile is only in the list.
      setListAttempt((value) => value + 1);
    },
  });
  // The selected bot's chat is unusable: the snapshot failed or the stream died for good.
  const chatFailed = () => session.snapshotFailed() || account.failed();
  onMount(() => account.start());
  // Reselecting a failed bot, or Try again, also brings a dead stream back.
  createEffect(on([selectedId, chatAttempt], () => account.retry(), { defer: true }));

  // A reply that asks is read out question and all, or voice would wait on it forever.
  const voiceReply = createMemo(() => {
    const message = chat()?.messages.findLast((entry) => entry.role === "bot");
    if (!message) return undefined;
    return { id: message.id, text: messageText(message) };
  });

  // Sidebar previews by bot id: the store's where it knows the chat, the seed otherwise.
  const previews = createMemo(() => derivePreviews(bots(), seeded(), store.state.chats));
  // A bot that stopped to ask while Hush was in the background: one quiet
  // notice per question, read from the store once the reply has settled, never
  // from a frame still on its way in. What was already waiting when Hush
  // opened is not news.
  const needsYouNoticed = new Set<string>();
  let needsYouSeeded = false;
  createEffect(
    on(previews, (current) => {
      for (const [botId, preview] of Object.entries(current)) {
        const messageId = preview.message?.id;
        if (messageId === undefined || !awaitsAnswer(preview)) continue;
        const key = `${botId}:${messageId}`;
        if (needsYouNoticed.has(key)) continue;
        needsYouNoticed.add(key);
        // A card a later run left on screen (a silent occurrence since) is not news: its own run
        // settled earlier, waiting on the owner or not.
        const writer = preview.message?.runId;
        const later = writer !== undefined && preview.run !== null && preview.run.id !== writer;
        if (!needsYouSeeded || later || !canNotifyNow()) continue;
        const name = store.state.bots[botId]?.name ?? "A bot";
        showBotNeedsYou(name, botId, () => openConversation(botId));
      }
      needsYouSeeded = true;
    }),
  );

  const botIds = createMemo(() => bots().map((bot) => bot.id));
  const { statuses, refresh: refreshStatus } = createBotStatuses(botIds);
  // Each bot's status story, derived from state already on screen. Only the
  // open chat knows its computer; other bots' stories simply omit that item.
  const stories = createMemo(() => {
    const map: Record<string, StoryItem[]> = {};
    const openId = selectedId();
    const computer = chat()?.computer ?? undefined;
    for (const bot of bots()) {
      map[bot.id] = buildStory({
        bot,
        quip: statuses()[bot.id] ?? "",
        preview: previews()[bot.id],
        computer: bot.id === openId ? computer : undefined,
      });
    }
    return map;
  });
  // Closing the viewer lands keyboard focus back on the dp that opened it.
  const statusDp: Record<string, HTMLButtonElement | null> = {};
  const statusBot = createMemo(() => {
    const id = statusViewer();
    return id ? bots().find((bot) => bot.id === id) : undefined;
  });

  // The selected bot's computer as last reported; null until its status answers.
  const reported = () => chat()?.computer ?? null;
  // Each bot's last reported computer, remembered across switches.
  const [lastComputers, setLastComputers] = createSignal<Record<string, ComputerState>>({});
  createEffect(() => {
    const botId = selectedId();
    const state = reported();
    if (!botId || !state) return;
    setLastComputers((current) =>
      current[botId] === state ? current : { ...current, [botId]: state },
    );
  });
  // The computer as shown: still unknown while the chat loads, but a chat that
  // failed to load will not learn it, so it reads as not connected.
  const computerState = (): ComputerState | null =>
    egressInitializationFailed() ? "error" : (reported() ?? (chatFailed() ? "unavailable" : null));
  // An open panel connects the screen of a computer last seen running at once,
  // alongside the status call; one that stopped just answers 404. Only the
  // screen guesses: the chip and the panel wait for the answer.
  const screenHint = () => {
    const botId = selectedId();
    return (
      computerState() === null &&
      panelOpen() &&
      botId !== undefined &&
      lastComputers()[botId] === "running"
    );
  };
  // The owner's own machine ("your computer"), additive to the bot's computer.
  // The server must have a host adapter, and this device's switch must be on.
  const hostOffered = () => system()?.computers.host === "macos";
  /** The workspace has a bot computer in the cloud: the Feed can open a composer on it. */
  const cloudComputer = () => (system()?.computers.cloud ?? "none") !== "none";
  const localAllowed = createExternalStore(subscribeLocalComputer, localComputerAllowed);
  const hostAvailable = () => hostOffered() && localAllowed();
  const localConnected = () => chat()?.local.grant?.connected ?? false;
  // The pane sits on local only while that surface is granted; otherwise own.
  const localActive = () => computerSurface() === "local" && localConnected();

  const selectedIndex = createMemo(() => bots().findIndex((bot) => bot.id === selectedId()));
  const selected = createMemo(() => bots()[selectedIndex()]);
  const selectedParent = createMemo(() => {
    const current = selected();
    return current?.parentBotId
      ? (bots().find((bot) => bot.id === current.parentBotId) ?? current)
      : current;
  });
  // Every bot needs active coverage, including the workspace assistant.
  // A server refusal holds until a fresh account response confirms coverage again.
  const locked = () => sendRefused() || plan() === null;

  // Switching bots resets the pane to the bot's own computer and its chat with
  // the views listed, and closes what the previous chat had open. A link's
  // view applies in the same pass, after those resets.
  createEffect(
    on([selectedId, chatAttempt, nav.intent], ([botId, attempt, intent], previous) => {
      if (previous !== undefined && previous[0] !== botId) {
        setComputerSurface("own");
        setComputerExpanded(false);
        setViews(null);
      }
      if (previous !== undefined && (previous[0] !== botId || previous[1] !== attempt)) {
        setAgentPanelOpen(false);
        setConnectionDialog(null);
      }
      if (intent?.phase !== "apply") return;
      nav.setIntent(null);
      if (intent.botId === undefined || botId !== intent.botId) return;
      // A link lands on the chat, even when the bot was already open on another view.
      setViews(null);
      if (intent.view === "call") setConnectionDialog("call");
    }),
  );

  const allowLocal = (botId: string) => {
    const bot = store.state.bots[botId];
    if (!bot || locked()) {
      props.onPlans();
      return;
    }
    void rpc.computer.allowLocal({ botId, deviceId: localDeviceId() }).then(
      ({ grant }) => {
        store.applyLocalComputer(botId, { grant });
        void session.refreshLocal(botId);
      },
      () => {},
    );
  };
  const revokeLocal = (botId: string) => {
    void rpc.computer.revokeLocal({ botId }).then(
      ({ grant }) => {
        // Reclaiming the machine also resets its control to the owner.
        store.applyLocalComputer(botId, { grant, control: OWNER_CONTROL });
        setComputerSurface("own");
      },
      () => {},
    );
  };
  // Switching this computer off takes it back from every bot of the account,
  // not only the ones opened this session: a grant given on another day holds
  // server-side until it is revoked. A bot whose loaded chat already says it
  // holds none is skipped; the server answers a bot without one with a no-op.
  createEffect(
    on(
      localAllowed,
      (allowed) => {
        if (allowed) return;
        setComputerSurface("own");
        for (const bot of bots()) {
          const grant = store.state.chats[bot.id]?.local.grant;
          if (grant && !grant.connected) continue;
          revokeLocal(bot.id);
        }
      },
      { defer: true },
    ),
  );
  // One explicit choice covers this workspace's existing and future bots.
  const egressOffered = () => egressLink !== null && system()?.computers.egress === true;
  // One first-run decision per signed-in Home. The server preserves an
  // existing off, other-Mac, or per-bot choice; this is never a forced toggle.
  // Every action that could start a bot waits for the same promise, including
  // a first bot created before system.status has finished loading.
  const initializeEgress = createEgressInitializer({
    link: egressLink,
    status: system,
    onStatus: setSystem,
    onReady: () => {
      egressInitialized = true;
      setEgressInitializationFailed(false);
      session.refreshComputer();
    },
    onError: () => setEgressInitializationFailed(true),
  });
  createEffect(
    on(egressOffered, (offered) => {
      if (offered) void initializeEgress().catch(() => {});
    }),
  );
  const startComputer = async (botId: string): Promise<void> => {
    if (egressLink) await initializeEgress();
    await session.startComputer(botId);
  };
  const setEgress = async (botId: string, on: boolean) => {
    if (!egressLink) return;
    if (on && locked()) {
      props.onPlans();
      return;
    }
    const asked = seqs.of(botId);
    let result: Awaited<ReturnType<typeof rpc.computer.allowEgress>>;
    try {
      const options = { signal: AbortSignal.timeout(20_000) };
      result = on
        ? await rpc.computer.allowEgress(
            { botId, deviceId: egressLink.deviceId, scope: "workspace" },
            options,
          )
        : await rpc.computer.revokeEgress({ botId, scope: "workspace" }, options);
    } catch (error) {
      // Consent can persist even if updating a running computer times out.
      // Re-read it and the shell's link; never present a silent refusal.
      void session.refreshComputer();
      void egressLink.sync(botId);
      throw error;
    }
    const { egress } = result;
    // A switch from another Mac may have overtaken this answer on the stream.
    const fresh = freshAnswer(asked, seqs.of(botId), { egress });
    batch(() => {
      if (fresh.egress) store.applyEgress(botId, fresh.egress);
      // The shell fetches or drops this Mac's links itself.
      void egressLink.sync(botId);
    });
  };
  // Settings uses the same saved workspace grant as the selected conversation.
  const workspaceEgress = () => {
    const bot = selected();
    const egress = bot ? store.state.chats[bot.id]?.egress : null;
    if (!bot || !egress || !egressLink || !egressOffered()) return null;
    return {
      on: egress.on && egress.scope === "workspace",
      link: egressLink.linkOf(bot.parentBotId ?? bot.id, egress.scope === "workspace"),
    };
  };
  // A sign-in since launch: the shell re-reads this Mac's links with the new session.
  onMount(() => void egressLink?.sync());
  // New bots inherit the workspace grant on the server. Refresh the single
  // shared link's display mapping when selecting one without reconnecting it.
  createEffect(
    on(selectedId, (botId, previous) => {
      if (egressInitialized && botId && botId !== previous) void egressLink?.sync(botId);
    }),
  );
  // The snapshot must exist before applying a local grant; the details panel re-reads it.
  const loadedBotId = () => (chat() ? selectedId() : undefined);
  createEffect(
    on([hostAvailable, selectedId, loadedBotId, agentPanelOpen], ([host, botId, loaded]) => {
      if (!host || !botId || loaded !== botId) return;
      void session.refreshLocal(botId);
    }),
  );
  createLocalPoll({
    enabled: () =>
      props.active && area() === "bots" && hostAvailable() && panelOpen() && localActive(),
    selectedId,
    refresh: session.refreshLocal,
  });
  createEffect(() => {
    if (!props.active || !panelOpen() || area() !== "bots") session.returnHeldControl();
  });

  createEffect(
    on(listAttempt, () => {
      let cancelled = false;
      setFailed(false);
      onCleanup(() => {
        cancelled = true;
      });
      rpc.bots
        .list()
        .then((result) => {
          if (cancelled) return;
          batch(() => {
            // Creation can finish while the initial list request is still in flight.
            const current = Object.values(unwrap(store.state.bots));
            store.setBots([
              ...result.bots,
              ...current.filter((bot) => !result.bots.some((saved) => saved.id === bot.id)),
            ]);
            // Only the first answer picks a chat: a list read again (a reconnect, an archive met
            // by a send) reconciles the bots and leaves the owner where they are, the overview too.
            if (listed()) return;
            nav.setListed(true);
            const linked = nav.preferredBotId();
            const preferred = result.bots.some((bot) => bot.id === linked) ? linked : undefined;
            setSelectedId(
              (current) => current ?? preferred ?? result.bots.find((bot) => !bot.parentBotId)?.id,
            );
          });
        })
        .catch(() => {
          // A list read again failed: the bots on screen stand, and the next reconnect reads it.
          if (!cancelled && !listed()) setFailed(true);
        });
    }),
  );

  // One previews answer seeds the rows the stream has not spoken about yet.
  onMount(() => {
    rpc.chat
      .previews()
      .then(({ previews: loaded }) => setSeeded(seedPreviews(loaded)))
      .catch(() => {
        // Each chat still fills its own entry when opened or when its events arrive.
      });
  });
  /** Restored tasks' rows: previews leave archived tasks out, so theirs are read again. */
  const seedRestored = (botIds: readonly string[]) => {
    rpc.chat
      .previews()
      .then(({ previews: loaded }) => {
        const fresh = seedPreviews(loaded);
        setSeeded((current) => {
          const next = { ...current };
          for (const botId of botIds) {
            const preview = fresh[botId];
            if (preview) next[botId] = preview;
          }
          return next;
        });
      })
      .catch(() => {
        // The row fills in when the task is opened or its events arrive.
      });
  };

  onMount(() => {
    const controller = new AbortController();
    const { signal } = controller;
    onCleanup(() => controller.abort());
    void (async () => {
      // A transient failure must not disable sending forever: back off, retry, then give up.
      for (const waitMs of SYSTEM_STATUS_DELAYS_MS) {
        if (waitMs > 0 && !(await delay(waitMs, signal))) return;
        if (signal.aborted) return;
        try {
          const status = await rpc.system.status();
          if (!signal.aborted) setSystem(status);
          return;
        } catch {
          // Retry after the next backoff step; the composer stays disabled while unknown.
        }
      }
    })();
  });

  const reportCount = (botId: string, kind: keyof ViewCounts, count: number) => {
    countReports[kind] += 1;
    setCounts((current) => (current?.botId === botId ? { ...current, [kind]: count } : current));
  };
  const askCount = (botId: string, kind: keyof ViewCounts, live: () => boolean) => {
    const asked = countReports[kind];
    COUNT_ASKS[kind](botId).then(
      (count) => {
        if (!live() || countReports[kind] !== asked) return;
        setCounts((current) =>
          current?.botId === botId ? { ...current, [kind]: count } : current,
        );
      },
      () => {
        // The count stays unknown; the view itself says so when it is opened.
      },
    );
  };
  // Skills belong to the root bot; a task session counts its parent's.
  const skillBotId = createMemo(() => selected()?.parentBotId ?? selectedId());
  createEffect(
    on([selectedId, skillBotId], ([botId, skillBot]) => {
      if (!botId) return;
      let cancelled = false;
      const live = () => !cancelled;
      countsLive = live;
      setCounts({ botId, schedules: null, skills: null });
      askCount(botId, "schedules", live);
      const asked = countReports.skills;
      void COUNT_ASKS.skills(skillBot ?? botId)
        .then((count) => {
          if (!live() || countReports.skills !== asked) return;
          setCounts((current) =>
            current?.botId === botId ? { ...current, skills: count } : current,
          );
        })
        .catch(() => {});
      onCleanup(() => {
        cancelled = true;
      });
    }),
  );
  /** Starter kits can change both the bot's tasks and the shared library. */
  const refreshKitCounts = (botId: string) => {
    askCount(botId, "schedules", countsLive);
    setLedgerEpochs((current) => ({ ...current, [botId]: (current[botId] ?? 0) + 1 }));
    setSpaceChanges((current) => current + 1);
  };

  createBootPoll({
    booting: () => reported() === "starting",
    selectedId,
    read: (botId, live) => session.readComputer(botId, () => rpc.computer.status({ botId }), live),
  });

  // The last message seq this device saw per bot; drives the unread badges.
  const seen = createSeenMarks({
    bots,
    previews,
    selectedId,
    reading: () => props.active && visible() && area() === "bots",
  });

  // Changes from other bots or windows are picked up while the library is visible.
  createEffect(() => {
    if (!props.active || !visible() || area() !== "spaces") return;
    setSpaceChanges((current) => current + 1);
    const timer = window.setInterval(
      () => setSpaceChanges((current) => current + 1),
      SPACES_REFRESH_MS,
    );
    onCleanup(() => window.clearInterval(timer));
  });

  // Cmd/Ctrl+K opens the workspace search while the screen is in front.
  createEffect(() => {
    if (!props.active) {
      setCommandOpen(false);
      setAppsOpen(false);
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.repeat ||
        event.isComposing ||
        event.altKey ||
        !(event.metaKey || event.ctrlKey) ||
        event.key.toLowerCase() !== "k"
      )
        return;
      // An open task, consent, or edit dialog keeps ownership of the keyboard.
      if (!commandOpen() && document.querySelector("dialog[open]")) return;
      event.preventDefault();
      setCommandOpen((open) => !open);
    };
    window.addEventListener("keydown", onKeyDown);
    onCleanup(() => window.removeEventListener("keydown", onKeyDown));
  });

  /** A send's approval, effort and model: only a model the server offers. */
  const replySettings = (botId: string) =>
    replyOptions(composerSettings.of(botId), system()?.models ?? []);

  /**
   * A new bot starts as an empty chat, saved by its first message: an
   * explored but unsent one costs no room on the plan.
   */
  const newBot = () => {
    setDraftGeneration((generation) => generation + 1);
    // A focus still waiting for an earlier chat would land in this one's composer.
    focusNewSession = null;
    batch(() => {
      setArea("bots");
      setNavigationOpen(false);
      setAgentPanelOpen(false);
      closeComputer();
      setCreating(true);
    });
  };
  /** Looks rotate through the crew, so a new bot rarely matches the last one. */
  const newBotCharacter = () =>
    BOT_CHARACTERS[companionBots().length % BOT_CHARACTERS.length] ?? "hush";
  const showView = (view: StageView) => {
    batch(() => {
      setCreating(false);
      setArea("bots");
      setComputerExpanded(false);
      const botId = selectedId();
      if (botId) setViews({ botId, stageView: view });
    });
  };
  const closeComputer = (trigger?: HTMLButtonElement) => {
    setComputerExpanded(false);
    // Restore focus after the chat becomes visible again from expanded mode.
    computerReturnFocus = panelOpen()
      ? { botId: trigger ? selectedId() : computerOpenerBotId, trigger: trigger ?? computerOpener }
      : undefined;
    setPanelOpen(false);
  };
  const showComputer = (trigger?: HTMLButtonElement) => {
    computerOpener = trigger ?? computerButton;
    computerOpenerBotId = selectedId();
    batch(() => {
      setCreating(false);
      setArea("bots");
      setPanelOpen(true);
      setAgentPanelOpen(false);
    });
  };
  const toggleComputer = (trigger: HTMLButtonElement) => {
    if (panelOpen()) closeComputer(trigger);
    else showComputer(trigger);
  };
  // Reselecting the failed bot asks for its chat again.
  const retryIfFailed = (botId: string) => {
    if (botId === selectedId() && chatFailed()) setChatAttempt((count) => count + 1);
  };
  const openConversation = (botId: string) => {
    batch(() => {
      setSourceTarget(undefined);
      setCreating(false);
      setArea("bots");
      retryIfFailed(botId);
      setSelectedId(botId);
      setViews({ botId, stageView: "chat" });
      setAgentPanelOpen(false);
      setNavigationOpen(false);
      closeComputer();
    });
  };
  const openThreadSource = (botId: string, messageId: string) => {
    openConversation(botId);
    setSourceTarget({ botId, messageId });
  };
  // Archived threads included: the reply's thread opens read-only instead of a second one.
  const threadForMessage = (messageId: string) =>
    bots().find(
      (thread) =>
        thread.threadSourceBotId === selectedId() && thread.threadSourceMessageId === messageId,
    );
  const openReplyThread = async (messageId: string) => {
    const source = selected();
    if (!source) return;
    const existing = threadForMessage(messageId);
    if (existing) {
      openConversation(existing.id);
      return;
    }
    if (locked()) {
      props.onPlans();
      return;
    }
    const key = `${source.id}:${messageId}`;
    let request = pendingThreads.get(key);
    if (!request) {
      request = rpc.bots
        .createSession({ botId: source.id, sourceMessageId: messageId })
        .then(({ bot }) => bot);
      pendingThreads.set(key, request);
    }
    try {
      const bot = await request;
      store.apply([{ kind: "bot", bot }]);
      if (props.active && !creating() && area() === "bots" && selectedId() === source.id) {
        focusNewSession = { botId: bot.id, transcript: false };
        openConversation(bot.id);
      }
    } catch (error) {
      if (subscriptionRefusal(error)) props.onRefreshMe();
      throw error;
    } finally {
      pendingThreads.delete(key);
    }
  };
  /** A CMO's Feed, from its notification. */
  const openFeed = (botId: string) => {
    batch(() => {
      setCreating(false);
      setArea("bots");
      retryIfFailed(botId);
      setSelectedId(botId);
      setAgentPanelOpen(false);
      setNavigationOpen(false);
      closeComputer();
    });
    // After the switch: switching bots resets the views to the chat.
    setViews({ botId, stageView: "feed" });
  };
  const selectBot = (botId: string) => {
    batch(() => {
      setSourceTarget(undefined);
      setCreating(false);
      setArea("bots");
      retryIfFailed(botId);
      setSelectedId(botId);
      setViews({ botId, stageView: "chat" });
      setAgentPanelOpen(false);
      setNavigationOpen(false);
      if (overlay() && panelOpen()) closeComputer();
    });
  };
  const openArea = (next: WorkspaceArea) => {
    batch(() => {
      setCreating(false);
      setArea(next);
      setAgentPanelOpen(false);
      setNavigationOpen(false);
    });
  };
  const openChannel = (channel: Channel) => {
    batch(() => {
      setSelectedChannel(channel);
      setCreating(false);
      setArea("channels");
      setAgentPanelOpen(false);
      setStatusViewer(null);
      setPanelOpen(false);
      setNavigationOpen(false);
    });
  };
  const openOverview = () => {
    batch(() => {
      setCreating(false);
      setArea("bots");
      setPanelOpen(false);
      focusOverview = compact();
      setSelectedId(undefined);
      setAgentPanelOpen(false);
      setNavigationOpen(false);
    });
  };
  createEffect(() => {
    if (selectedId() !== undefined || navigationOpen() || !focusOverview) return;
    focusOverview = false;
    overviewHeading?.focus();
  });
  const connectAppsOrPlans = () => {
    if (plan() === null || sendRefused()) props.onPlans();
    else setAppsOpen(true);
  };

  const createTask = async () => {
    const parent = selectedParent();
    if (!parent || sessionRequest) return;
    if (locked()) {
      props.onPlans();
      return;
    }
    const parentId = parent.id;
    const selectedBefore = selectedId();
    const nonce = sessionNonces.get(parentId) ?? crypto.randomUUID();
    sessionNonces.set(parentId, nonce);
    sessionRequest = true;
    setSessionCreating(true);
    setSessionError(null);
    try {
      if (egressLink) await initializeEgress();
      const { bot } = await rpc.bots.createSession({ botId: parentId, clientNonce: nonce });
      sessionNonces.delete(parentId);
      store.apply([{ kind: "bot", bot }]);
      if (props.active && !creating() && area() === "bots" && selectedId() === selectedBefore) {
        focusNewSession = { botId: bot.id, transcript: false };
        openConversation(bot.id);
      }
    } catch (error) {
      if (subscriptionRefusal(error)) props.onRefreshMe();
      setSessionError({
        parentId,
        message:
          error instanceof ORPCError && error.code === "LIMIT_REACHED"
            ? SESSION_LIMIT_COPY
            : "Couldn’t open a sub task. Try again.",
        retry: () => void createTask(),
      });
    } finally {
      sessionRequest = false;
      setSessionCreating(false);
    }
  };
  /**
   * A row's Archive or Restore was refused. The bar sits over the open chat of that parent, so a
   * row under any other parent (or the overview, or another area) opens the task it acted on.
   */
  const refuseTaskAction = (
    botId: string,
    parentId: string,
    message: string,
    retry: () => void,
  ) => {
    if (area() !== "bots" || selectedParent()?.id !== parentId) openConversation(botId);
    setSessionError({ parentId, message, retry });
  };
  /** A new Archive or Restore ends the earlier word about the same parent's tasks only. */
  const clearTaskError = (parentId: string) =>
    setSessionError((current) => (current?.parentId === parentId ? null : current));
  /** Shelves an idle task: it leaves the open list, keeps its history, and frees a slot. */
  const archiveTask = async (botId: string) => {
    const parentId = store.state.bots[botId]?.parentBotId;
    if (!parentId) return;
    clearTaskError(parentId);
    try {
      const { bot } = await rpc.bots.archive({ botId });
      store.apply([{ kind: "bot", bot }]);
    } catch (error) {
      refuseTaskAction(
        botId,
        parentId,
        error instanceof ORPCError && error.code === "RUN_ACTIVE"
          ? "Stop this task before archiving it."
          : "Couldn’t archive. Try again.",
        () => void archiveTask(botId),
      );
    }
  };
  /** Reinstates an archived task, checked like a new one; a send it deferred then goes out. */
  const restoreTask = async (botId: string) => {
    const parentId = store.state.bots[botId]?.parentBotId;
    if (!parentId) return;
    if (locked()) {
      props.onPlans();
      return;
    }
    clearTaskError(parentId);
    try {
      const { bot } = await rpc.bots.restore({ botId });
      store.apply([{ kind: "bot", bot }]);
      // A send refused while the task was archived goes out now, unchanged (unless the restore
      // effect below already sent it when this answer cleared archivedAt).
      retryPendingSend(botId);
    } catch (error) {
      if (subscriptionRefusal(error)) props.onRefreshMe();
      refuseTaskAction(
        botId,
        parentId,
        error instanceof ORPCError && error.code === "LIMIT_REACHED"
          ? SESSION_LIMIT_COPY
          : "Couldn’t restore. Try again.",
        () => void restoreTask(botId),
      );
    }
  };
  createEffect(() => {
    const focus = focusNewSession;
    if (!chat() || creating() || !focus || focus.botId !== selectedId() || area() !== "bots")
      return;
    focusNewSession = null;
    const transcript = focus.transcript ? document.querySelector<HTMLElement>(".thread") : null;
    // Focus moves for the keyboard, but the ring is for the owner tabbing in.
    if (transcript) transcript.focus({ focusVisible: false });
    else document.querySelector<HTMLTextAreaElement>(".message-composer-input")?.focus();
  });

  const connectApp = async (botId: string, appId: ComputerAppId, blockId?: string) => {
    if (appRequest()) return false;
    const bot = store.state.bots[botId];
    if (!bot) return false;
    setAppsOpen(false);
    if (locked()) {
      props.onPlans();
      return false;
    }
    batch(() => {
      setAppRequest(true);
      setAppConnection({ botId, appId, ...(blockId ? { blockId } : {}), phase: "opening" });
      setSelectedId(botId);
      setComputerSurface("own");
      setViews({ botId, stageView: "chat" });
      setNavigationOpen(false);
      showComputer();
    });
    try {
      if (egressLink) await initializeEgress();
      const result = blockId
        ? await rpc.computer.openRequestedApp({ botId, blockId })
        : await rpc.computer.openApp({ botId, appId });
      // The server owns startup and takeover; only mirror its confirmed result.
      store.applyComputerStatus(botId, result.status, result.control);
      session.refreshComputer();
      setAppConnection({ botId, appId, ...(blockId ? { blockId } : {}), phase: "ready" });
      return true;
    } catch (error) {
      // Launch may have partly succeeded. Keep the owner's control until they
      // explicitly return it, and reconcile the authoritative state for retry.
      session.refreshComputer();
      if (subscriptionRefusal(error)) {
        setSendRefused(true);
        props.onRefreshMe();
        props.onPlans();
      }
      setAppConnection({ botId, appId, ...(blockId ? { blockId } : {}), phase: "failed" });
      return false;
    } finally {
      setAppRequest(false);
    }
  };
  /** The Feed's "Open on the bot computer": the item's own bot is selected and its screen shown, as Connect apps does. */
  const openPost = async (item: MarketingItem) => {
    const botId = item.botId;
    if (!store.state.bots[botId]) throw new Error("Bot not found");
    if (locked()) {
      props.onPlans();
      throw new ORPCError("FORBIDDEN");
    }
    openFeed(botId);
    batch(() => {
      setComputerSurface("own");
      showComputer();
    });
    try {
      if (egressLink) await initializeEgress();
      const result = await rpc.computer.openPost({ botId, id: item.id, version: item.version });
      store.applyComputerStatus(botId, result.status, result.control);
    } catch (error) {
      if (subscriptionRefusal(error)) {
        setSendRefused(true);
        props.onRefreshMe();
        props.onPlans();
      }
      throw error;
    } finally {
      session.refreshComputer();
    }
  };

  type CmoSetupRequest = { input: SendMessageInput; phase: "sending" | "failed" };
  const [cmoSetupRequests, setCmoSetupRequests] = createSignal<Record<string, CmoSetupRequest>>({});
  const sendCmoSetup = async (input: SendMessageInput) => {
    const botId = input.botId;
    if (cmoSetupRequests()[botId]?.phase === "sending") return;
    setCmoSetupRequests((current) => ({ ...current, [botId]: { input, phase: "sending" } }));
    try {
      if (egressLink) await initializeEgress();
      await rpc.chat.send(input);
      setCmoSetupRequests((current) => {
        const next = { ...current };
        delete next[botId];
        return next;
      });
      if (selectedId() === botId) setChatAttempt((attempt) => attempt + 1);
    } catch {
      // Creation succeeded. Keep this exact request independently of any composer draft.
      setCmoSetupRequests((current) => ({ ...current, [botId]: { input, phase: "failed" } }));
    }
  };
  const cmoSetupRequest = () => {
    const botId = selectedId();
    const request = botId ? cmoSetupRequests()[botId] : undefined;
    return request
      ? { phase: request.phase, retry: () => void sendCmoSetup(request.input) }
      : undefined;
  };

  /**
   * Saves a new bot and opens its chat, where its introduction arrives as a
   * message would. The owner's first message answers it.
   */
  const createBot = async (identity: NewBot) => {
    if (plan() === null) {
      throw new ORPCError("SUBSCRIPTION_REQUIRED", {
        status: 402,
        data: { reason: "no_subscription" },
      });
    }
    setFailed(false);
    const generation = draftGeneration();
    if (egressLink) await initializeEgress();
    const { cmoSetup, ...botIdentity } = identity;
    const setup = identity.templateId === "cmo" ? cmoSetup : undefined;
    const { bot } = await rpc.bots
      .create({ ...botIdentity, introduce: !setup })
      .catch((error: unknown) => {
        // The plan may have changed underneath this screen; ask again.
        if (subscriptionRefusal(error)) props.onRefreshMe();
        throw error;
      });
    batch(() => {
      store.apply([{ kind: "bot", bot }]);
      // A slow save must not pull the owner away from wherever they went meanwhile.
      if (props.active && creating() && draftGeneration() === generation) {
        focusNewSession = { botId: bot.id, transcript: true };
        closeComputer();
        setSelectedId(bot.id);
        setViews({ botId: bot.id, stageView: "chat" });
        setCreating(false);
        setRevealIntro(setup ? undefined : bot.id);
      }
    });
    if (setup) {
      await sendCmoSetup({
        botId: bot.id,
        text: setup.product,
        ...(setup.source === "website" ? { site: setup.product } : {}),
        setupIntent: setup.mode,
        clientNonce: `cmo-setup:${identity.clientNonce ?? bot.id}`.slice(0, 64),
        questions: true,
        marketingCards: true,
        appRequests: true,
        ...replySettings(bot.id),
        autoApprove: false,
      });
    }
  };

  /** Opens a template bot's Space in Spaces: a page of it, or one of a CMO's marketing views. */
  const openTemplateSpace = (spaceId: string, pageId?: string, view?: CmoView) => {
    batch(() => {
      setAgentPanelOpen(false);
      setSpaceRequest({ spaceId, ...(pageId ? { pageId } : {}), ...(view ? { view } : {}) });
      setSpaceChanges((value) => value + 1);
      setArea("spaces");
    });
  };

  const retryTemplateSetup = async (botId: string) => {
    const { bot } = await rpc.bots.retryTemplateSetup({ botId });
    store.apply([{ kind: "bot", bot }]);
    setSpaceChanges((value) => value + 1);
    return bot;
  };

  const renameBot = async (botId: string, name: string) => {
    const { bot } = await rpc.bots.rename({ botId, name });
    store.apply([{ kind: "bot", bot }]);
  };

  const openAssistant = async () => {
    if (assistantRequest) return;
    setAssistantFailed(false);
    const open = (bot: Bot) => {
      batch(() => {
        setCreating(false);
        setArea("bots");
        retryIfFailed(bot.id);
        setSelectedId(bot.id);
        setViews({ botId: bot.id, stageView: "chat" });
        setAgentPanelOpen(false);
        setNavigationOpen(false);
        closeComputer();
      });
    };
    const known = assistant();
    if (known) {
      open(known);
      return;
    }
    assistantRequest = true;
    setAssistantOpening(true);
    const selectedBefore = selectedId();
    const areaBefore = area();
    const creatingBefore = creating();
    try {
      if (egressLink) await initializeEgress();
      const { bot } = await rpc.bots.workspaceAssistant();
      store.apply([{ kind: "bot", bot }]);
      // A slow first open must not pull the owner away from a newer destination.
      if (
        props.active &&
        creating() === creatingBefore &&
        area() === areaBefore &&
        selectedId() === selectedBefore
      ) {
        open(store.state.bots[bot.id] ?? bot);
      }
    } catch (error) {
      setAssistantFailed(true);
      if (subscriptionRefusal(error)) props.onRefreshMe();
    } finally {
      assistantRequest = false;
      setAssistantOpening(false);
    }
  };

  type PendingSendState = PendingSend & {
    /** sending: an attempt is out. unsent: waiting for the next try. refused: refused for good; the words are back in the field. */
    phase: "sending" | "unsent" | "refused";
    refusal?: "busy" | "failed";
  };
  // Each bot's one send on its way, kept with its nonce until the server accepts or refuses it.
  const [pendingSends, setPendingSends] = createStore<Record<string, PendingSendState>>(
    Object.fromEntries(
      Object.entries(loadPendingSends(props.me.userId)).map(([botId, record]) => [
        botId,
        { ...record, phase: "unsent" as const },
      ]),
    ),
  );
  const attempts = new Map<string, { controller: AbortController; at: number }>();
  // Bots restored while an attempt of theirs was out; that attempt's end tries once more.
  const restoredMidAttempt = new Set<string>();
  const durableSeqSeen = new Map<string, number>();
  // Messages this tab saw accepted by an answer: their stream copy, arriving late, never settles a later send.
  const acceptedMessageIds = new Set<string>();
  // Home has gone (signed out, or the session ended): nothing settles into storage after this,
  // and the stored records stay for the same owner's next sign-in.
  let disposed = false;
  onCleanup(() => {
    disposed = true;
    for (const attempt of attempts.values()) attempt.controller.abort("disposed");
  });
  const mirrorPendingSends = () => {
    if (disposed) return;
    storePendingSends(
      props.me.userId,
      Object.fromEntries(
        Object.entries(unwrap(pendingSends)).filter(([, record]) => record.phase !== "refused"),
      ),
    );
  };
  // A record is replaced whole, never merged: a newer one keeps nothing of an older one.
  const putPendingSend = (botId: string, record: PendingSendState | undefined) =>
    setPendingSends(
      produce((records) => {
        if (record) records[botId] = record;
        else delete records[botId];
      }),
    );
  const commitPendingSend = (
    botId: string,
    fields: { text: string; site?: string | undefined; answering?: PendingSend["answering"] },
  ): PendingSend => {
    const record: PendingSendState = {
      nonce: crypto.randomUUID(),
      text: fields.text,
      ...(fields.site ? { site: fields.site } : {}),
      ...(fields.answering ? { answering: fields.answering } : {}),
      options: replySettings(botId),
      startedAt: Date.now(),
      afterSeq: Math.max(store.state.chats[botId]?.cursor ?? 0, durableSeqSeen.get(botId) ?? 0),
      phase: "sending",
    };
    putPendingSend(botId, record);
    mirrorPendingSends();
    return record;
  };
  const settlePendingSend = (botId: string, nonce: string) => {
    if (pendingSends[botId]?.nonce !== nonce) return;
    putPendingSend(botId, undefined);
    mirrorPendingSends();
  };
  const clearRefusedSend = (botId: string) => {
    if (pendingSends[botId]?.phase !== "refused") return;
    putPendingSend(botId, undefined);
  };
  /**
   * One attempt at a pending send. Like every action that could start a bot, it first waits for
   * the first-run connection decision; the request itself is bounded in time. Any answer accepts
   * it; a refusal settles it and rethrows; anything else keeps it, unsent, and throws
   * SendUnsettledError. `fresh`: no attempt has carried its nonce yet, so a connection decision
   * that fails gives the words back, as a refusal does.
   */
  const deliverPendingSend = async (
    botId: string,
    record: PendingSend,
    fresh = false,
  ): Promise<Awaited<ReturnType<typeof rpc.chat.send>>> => {
    const controller = new AbortController();
    const attempt = { controller, at: Date.now() };
    let timer: ReturnType<typeof setTimeout> | undefined;
    let requested = false;
    attempts.set(botId, attempt);
    if (pendingSends[botId]?.nonce === record.nonce) setPendingSends(botId, "phase", "sending");
    try {
      if (egressLink) await initializeEgress();
      // Home went, or the stream's return cut the wait short: nothing goes out from here.
      controller.signal.throwIfAborted();
      // The bound counts from the request; the connection decision bounds its own calls.
      attempt.at = Date.now();
      timer = setTimeout(() => controller.abort("timeout"), SEND_ATTEMPT_TIMEOUT_MS);
      requested = true;
      const result = await rpc.chat.send(
        {
          botId,
          text: record.text,
          clientNonce: record.nonce,
          ...(record.site ? { site: record.site } : {}),
          ...(record.answering ? { answering: record.answering } : {}),
          questions: true,
          marketingCards: true,
          appRequests: true,
          ...record.options,
        },
        { signal: controller.signal },
      );
      if (result.messageId) acceptedMessageIds.add(result.messageId);
      settlePendingSend(botId, record.nonce);
      return result;
    } catch (error) {
      // The stream came back while this attempt hung past its bound: the same send goes again.
      if (!disposed && controller.signal.aborted && controller.signal.reason === "reconnected")
        return deliverPendingSend(botId, record);
      // Before its request, this attempt sent nothing: a fresh send gives its words back, while
      // a retry keeps them, since an earlier attempt may have reached the server. A retry is
      // refused only by the API itself.
      const outcome = requested ? classifySendError(error, !fresh) : fresh ? "refused" : "unknown";
      if (outcome === "refused") {
        // The stream's copy settled it meanwhile: the server has it, so nothing comes back.
        if (pendingSends[botId]?.nonce !== record.nonce) throw new SendUnsettledError();
        settlePendingSend(botId, record.nonce);
        throw error;
      }
      if (pendingSends[botId]?.nonce === record.nonce) setPendingSends(botId, "phase", "unsent");
      if (!disposed && outcome === "deferred" && subscriptionRefusal(error)) {
        setSendRefused(true);
        props.onRefreshMe();
      } else if (
        !disposed &&
        outcome === "deferred" &&
        error instanceof ORPCError &&
        error.code === "ARCHIVED"
      ) {
        // Archived elsewhere: the list says so, and the composer offers Restore, which sends it.
        setListAttempt((value) => value + 1);
      }
      throw new SendUnsettledError();
    } finally {
      clearTimeout(timer);
      if (attempts.get(botId) === attempt) {
        attempts.delete(botId);
        // Restored while this attempt was out: it may have met the archive, so the send goes again.
        if (restoredMidAttempt.delete(botId)) retryPendingSend(botId);
      }
    }
  };
  /** A task was restored: a send it deferred as archived goes out now, or after the attempt still out. */
  const retryRestoredSend = (botId: string) => {
    if (attempts.has(botId)) restoredMidAttempt.add(botId);
    else retryPendingSend(botId);
  };
  const retryPendingSend = (botId: string) => {
    const stored = pendingSends[botId];
    if (disposed || locked() || !stored || stored.phase !== "unsent" || attempts.has(botId)) return;
    const record: PendingSendState = { ...unwrap(stored) };
    void deliverPendingSend(botId, record).catch((error: unknown) => {
      if (error instanceof SendUnsettledError || disposed || pendingSends[botId] !== undefined)
        return;
      // Refused for good: the words return to the field, ahead of anything typed meanwhile.
      const draft = drafts[botId] ?? "";
      setDrafts(botId, draft === "" ? record.text : `${record.text}\n\n${draft}`);
      putPendingSend(botId, {
        ...record,
        phase: "refused",
        refusal:
          error instanceof ORPCError && (error.code === "CONFLICT" || error.code === "RUN_ACTIVE")
            ? "busy"
            : "failed",
      });
    });
  };
  // The plan is back: every deferred send goes out unchanged.
  createEffect(
    on(
      createMemo(locked),
      (isLocked) => {
        if (!isLocked) for (const botId of Object.keys(pendingSends)) retryPendingSend(botId);
      },
      { defer: true },
    ),
  );
  // A restore made anywhere (here, another window's bot frame, the list read again) sends what
  // waited for it, and reads the task's preview: the one answer at mount left archived tasks
  // out, so its row would say nothing of how it ended until opened. Not deferred: `on` hands a
  // deferred first change no earlier ids.
  createEffect(
    on(
      createMemo(() => bots().flatMap((bot) => (bot.archivedAt === undefined ? [] : [bot.id]))),
      (archived, before) => {
        const restored = (before ?? []).filter(
          (botId) => !archived.includes(botId) && store.state.bots[botId],
        );
        for (const botId of restored) retryRestoredSend(botId);
        if (restored.length > 0) seedRestored(restored);
      },
    ),
  );
  /** The open chat's send on its way, waiting to retry, or refused: what its composer says. */
  const pendingSend = () => {
    const botId = selectedId();
    const record = botId ? pendingSends[botId] : undefined;
    return botId && record
      ? {
          phase: record.phase,
          ...(record.refusal ? { refusal: record.refusal } : {}),
          retry: () => retryPendingSend(botId),
        }
      : undefined;
  };

  /**
   * Sends the composer's draft, or words given directly: a voice reply, or an
   * answer from a question's card. Anything else the owner says answers the
   * open question in their own words; a website, where the bot asked for one,
   * goes out as a site message and never as prose.
   */
  const send = async (given?: {
    text: string;
    /** The website the message hands over; `text` is the same address. */
    site?: string;
    /** The question it answers; left out, the open one; null, none at all. */
    answering?: SendMessageInput["answering"] | null;
    marketingAnswer?: MarketingAnswer;
    appAnswer?: AppAnswer;
    clientNonce?: string;
  }) => {
    const bot = selected();
    const current = chat();
    if (
      given !== undefined &&
      (!bot ||
        locked() ||
        !current ||
        chatFailed() ||
        (isRunActive(current) && !given.marketingAnswer && !given.appAnswer) ||
        (!system()?.modelConnected && !given.appAnswer))
    ) {
      throw new Error("Chat is not ready.");
    }
    // A send without a nonce of its own waits for the bot's pending send, and so does one that
    // answers the question that send answers, or hands over a website while one is on its way:
    // one answer, one message. A card says the composer's word.
    const waiting = bot ? pendingSends[bot.id] : undefined;
    if (
      given !== undefined &&
      waiting !== undefined &&
      waiting.phase !== "refused" &&
      (given.clientNonce === undefined ||
        given.site !== undefined ||
        (given.answering?.blockId !== undefined &&
          waiting.answering?.blockId === given.answering.blockId))
    )
      throw new QuestionAnswerError(SENDING);
    if (!bot || locked()) return;
    const botId = bot.id;
    // The composer sends nothing else while its pending send is on its way or waits to retry.
    if (
      given === undefined &&
      pendingSends[botId] !== undefined &&
      pendingSends[botId]?.phase !== "refused"
    )
      return;
    const sent = given?.text ?? drafts[botId] ?? "";
    const typed = sent.trim();
    if (!typed) return;
    const open = current ? openQuestion(current) : undefined;
    // An address typed into the composer while the bot asks for one is handed over as such.
    const site =
      given?.site ??
      (given === undefined && open?.field?.kind === "url"
        ? (siteAddress(typed) ?? undefined)
        : undefined);
    // A website goes out only where a model can read it, from the composer as from the card.
    if (site && !system()?.modelConnected) throw new Error("Chat is not ready.");
    const text = site ?? typed;
    const answering =
      given?.marketingAnswer || given?.appAnswer || given?.answering === null
        ? undefined
        : (given?.answering ?? (open && { blockId: open.id, selected: [] }));
    // Clear before awaiting so a draft typed while the send is in flight is never wiped.
    if (given === undefined && (drafts[botId] ?? "") === sent) setDrafts(botId, "");
    try {
      let result: Awaited<ReturnType<typeof rpc.chat.send>>;
      if (given?.clientNonce === undefined) {
        // The composer's, the voice dialog's and the owner's own words go out as the bot's
        // pending send, committed before anything is awaited so nothing else sends meanwhile.
        result = await deliverPendingSend(
          botId,
          commitPendingSend(botId, { text, site, answering }),
          true,
        );
      } else {
        // A card, sign-in or setup send keeps the nonce it brought.
        if (egressLink) await initializeEgress();
        result = await rpc.chat.send({
          botId,
          text,
          clientNonce: given.clientNonce,
          ...(site ? { site } : {}),
          answering,
          questions: true,
          marketingCards: true,
          appRequests: true,
          ...(given.marketingAnswer ? { marketingAnswer: given.marketingAnswer } : {}),
          ...(given.appAnswer ? { appAnswer: given.appAnswer } : {}),
          ...replySettings(botId),
        });
      }
      // The accepted first message can name its sub task without another model call.
      if (result.bot) {
        store.apply([{ kind: "bot", bot: result.bot }]);
      } else if (bot.parentBotId && !bot.task) {
        // Compatibility with an older API: update only this record, not newer sessions.
        void rpc.bots
          .list()
          .then(({ bots: updated }) => {
            const renamed = updated.find((candidate) => candidate.id === botId);
            if (renamed) store.apply([{ kind: "bot", bot: renamed }]);
          })
          .catch(() => {});
      }
    } catch (error) {
      // The words wait in the pending send, which retries them; the field stays as it is.
      if (error instanceof SendUnsettledError) throw error;
      // Refused for good: the sent words return to the field, ahead of anything typed meanwhile.
      if (given === undefined) {
        const draft = drafts[botId] ?? "";
        if (!draft.startsWith(sent)) setDrafts(botId, draft === "" ? sent : `${sent}\n\n${draft}`);
      }
      if (subscriptionRefusal(error)) {
        setSendRefused(true);
        props.onRefreshMe();
      }
      // A send with its own nonce met a task archived elsewhere: the list says so.
      if (error instanceof ORPCError && error.code === "ARCHIVED")
        setListAttempt((value) => value + 1);
      throw error;
    }
  };

  const requestSeo = async (botId: string, clientNonce: string) => {
    const text =
      "Inspect the bound product repository and prepare a focused SEO improvement. Read the current files with seo_read, preserve existing behavior, and save the exact proposed changes with seo_prepare. Show the repository review with present_seo. This request does not authorize merging or deployment; use only separately saved SEO autopilot permission for opening a pull request.";
    if (selectedId() === botId) return send({ text, clientNonce, answering: null });
    const root = store.state.bots[botId];
    if (
      !root ||
      root.parentBotId ||
      root.templateId !== "cmo" ||
      locked() ||
      !system()?.modelConnected
    ) {
      throw new Error("Chat is not ready.");
    }
    const origin = selectedId();
    if (egressLink) await initializeEgress();
    await rpc.chat.send({
      botId,
      text,
      clientNonce,
      questions: true,
      marketingCards: true,
      appRequests: true,
      ...replySettings(botId),
    });
    // A task session uses its root CMO's repository. Return to that conversation
    // only if the owner has not navigated elsewhere while the request was saved.
    if (selectedId() === origin && area() === "bots") {
      batch(() => {
        setSelectedId(botId);
        setViews({ botId, stageView: "chat" });
      });
    }
  };

  /**
   * Answers a question from its card: the labels picked, then any words of the
   * owner's own, are their message. Words given to a website field are the
   * site itself, sent as such.
   */
  const answerQuestion = async (messageId: string, blockId: string, answer: QuestionAnswer) => {
    if (locked()) {
      props.onPlans();
      return false;
    }
    const block = chat()
      ?.messages.find((message) => message.id === messageId)
      ?.blocks.find(
        (item): item is QuestionBlock => item.kind === "question" && item.id === blockId,
      );
    if (!block) throw new Error("The question is gone.");
    if (block.field?.kind === "url" && answer.selected.length === 0) {
      const url = siteAddress(answer.text ?? "");
      if (url === null) throw new QuestionAnswerError();
      const botId = selectedId();
      await send({
        text: url,
        site: url,
        answering: { blockId, selected: [] },
        // The same for every try, so a lost response replays the one send and settles the card.
        clientNonce: `cmo-site:${messageId}`.slice(0, 64),
      }).catch((error: unknown) => {
        // The server refuses an address the bot may not read without naming
        // it: the card asks for another rather than the same one again.
        if (error instanceof ORPCError && error.code === "BAD_REQUEST")
          throw new QuestionAnswerError();
        // The server already holds an earlier address for this card: the chat is read again,
        // so the card shows what was stored; its usual failure words stand until then.
        if (error instanceof ORPCError && error.code === "SEND_MISMATCH" && selectedId() === botId)
          session.resnapshot();
        throw error;
      });
      // The card is answered; the conversation goes on from the composer,
      // unless the owner went elsewhere while it was on its way.
      const focused = document.activeElement;
      if (
        selectedId() === botId &&
        (!focused || focused === document.body || focused.closest(".thread"))
      ) {
        document.querySelector<HTMLTextAreaElement>(".message-composer-input")?.focus();
      }
      return true;
    }
    await send({
      text: answerMessage(block, answer),
      answering: { blockId, selected: answer.selected },
    });
    return true;
  };

  /**
   * Hands the bot its owner's website once more, as a fresh send that answers
   * no question. Like the card's site answer, it goes out only while a model
   * is connected (`send` refuses it otherwise, and the card says so).
   */
  const retryResearch = async (url: string) => {
    if (locked()) {
      props.onPlans();
      return;
    }
    // Kept as the bot's pending send, the site goes again on its own and the composer says so:
    // the card has no failure to tell.
    await send({ text: url, site: url, answering: null }).catch((error: unknown) => {
      if (!(error instanceof SendUnsettledError)) throw error;
    });
  };

  /**
   * The bot asked for the product's website: the composer offers the other way
   * to answer while that question waits, and after the owner said they would
   * describe it instead, until they have.
   */
  const composerPlaceholder = () => {
    const messages = chat()?.messages ?? [];
    let sent = 0;
    for (let at = messages.length - 1; at >= 0 && sent <= 1; at -= 1) {
      const message = messages[at]!;
      if (message.role === "user") {
        sent += 1;
        continue;
      }
      const question = message.blocks.find(
        (block): block is QuestionBlock => block.kind === "question" && block.field !== undefined,
      );
      if (!question) continue;
      // Open with nothing sent since; or passed over for a description, and
      // the pick is all the owner has sent since (the loop stops after two).
      const waiting = question.answer ? question.answer.selected.length > 0 : sent === 0;
      return waiting ? DESCRIBE_PRODUCT_PLACEHOLDER : undefined;
    }
    return undefined;
  };

  const stop = async () => {
    const bot = selected();
    if (!bot) return;
    const botId = bot.id;
    if (stopPhase() === "requested") return;
    const runId = chat()?.run?.id;
    setStopRequests((current) => ({ ...current, [botId]: { phase: "requested", runId } }));
    try {
      const result = await rpc.chat.stop(
        { botId },
        { signal: AbortSignal.timeout(STOP_TIMEOUT_MS) },
      );
      if (result.state !== "stopping") {
        // Nothing left to wait for on the server: this press is over, and the chat is read
        // again in case this window's stream lags.
        dropStopRequest(botId, runId);
        if (selectedId() === botId) session.resnapshot();
      }
    } catch {
      // The abort is idempotent: Stop stays pressable, and the line says so, under the run that was asked only.
      setStopRequests((current) => {
        const record = current[botId];
        if (!record || record.runId !== runId) return current;
        const latest = store.state.chats[botId];
        if (!latest || latest.run?.id !== runId || !isRunActive(latest)) {
          const next = { ...current };
          delete next[botId];
          return next;
        }
        return { ...current, [botId]: { phase: "failed", runId } };
      });
    }
  };
  /** Where Stop stands for the open chat: this window's live press, then the server's mark, then a refused press. */
  const stopPhase = (): StopPhase | undefined => {
    const botId = selectedId();
    const current = chat();
    if (!botId || !current || !isRunActive(current)) return undefined;
    const record = stopRequests()[botId];
    const own = record && record.runId === current.run?.id ? record.phase : undefined;
    if (own === "requested") return "requested";
    // The server's mark outranks a press this window lost, and leaves Stop pressable.
    if (isStopping(current)) return "stopping";
    return own;
  };

  const respondToMarketing = async (
    messageId: string,
    answer: MarketingAnswer,
    clientNonce: string,
  ) => {
    if (locked()) {
      props.onPlans();
      return false;
    }
    const message = chat()?.messages.find((item) => item.id === messageId);
    const block = message?.blocks.find(
      (item) => item.kind === "marketing" && item.id === answer.blockId,
    );
    if (
      message?.role !== "bot" ||
      block?.kind !== "marketing" ||
      block.version !== answer.version
    ) {
      throw new Error("This review is no longer current.");
    }
    await send({ text: "Respond to this marketing review.", marketingAnswer: answer, clientNonce });
    return true;
  };

  const openRequestedApp = async (messageId: string, blockId: string) => {
    const bot = selected();
    if (!bot || locked()) {
      if (locked()) props.onPlans();
      return false;
    }
    const message = chat()?.messages.find((item) => item.id === messageId);
    const block = message?.blocks.find((item) => item.kind === "app" && item.id === blockId);
    if (message?.role !== "bot" || block?.kind !== "app" || block.response)
      throw new Error("This app request is no longer current.");
    const privateSignIn = chat()?.control.signIn;
    if (privateSignIn?.requestBlockId === block.id && privateSignIn.botId === bot.id) {
      resumeSignIn(privateSignIn);
      return true;
    }
    const opened = await connectApp(bot.id, block.appId, block.id);
    if (!opened) throw new Error("Couldn’t open the requested app.");
    return true;
  };

  const signInContinuationRefused = (error: unknown) =>
    error instanceof ORPCError &&
    ["CONFLICT", "RUN_ACTIVE", "SUBSCRIPTION_REQUIRED", "LIMIT_REACHED"].includes(error.code);
  const appAnswerHolds = new Map<string, ComputerSignInState | undefined>();
  const respondToAppRequest = async (messageId: string, answer: AppAnswer, clientNonce: string) => {
    const message = chat()?.messages.find((item) => item.id === messageId);
    const block = message?.blocks.find((item) => item.kind === "app" && item.id === answer.blockId);
    if (message?.role !== "bot" || block?.kind !== "app")
      throw new Error("This app request is no longer current.");
    if (!appAnswerHolds.has(clientNonce)) appAnswerHolds.set(clientNonce, chat()?.control.signIn);
    const signIn = appAnswerHolds.get(clientNonce);
    if (locked()) {
      if (answer.action === "continue" && signIn?.requestBlockId === answer.blockId) {
        await releaseSignIn(signIn);
      } else props.onPlans();
      return false;
    }
    try {
      await send({ text: "Respond to this app request.", appAnswer: answer, clientNonce });
    } catch (error) {
      if (
        answer.action !== "continue" ||
        signIn?.requestBlockId !== answer.blockId ||
        !signInContinuationRefused(error)
      )
        throw error;
      await releaseSignIn(signIn);
      return false; // The privacy hold ended; no task response was accepted.
    }
    setAppConnection((current) => (current?.blockId === answer.blockId ? null : current));
    return true;
  };

  const releaseSignIn = async (signIn: ComputerSignInState) => {
    const result = await rpc.computer.finishSignIn({ botId: signIn.botId, signInId: signIn.id });
    // A stale completion must never replace a newer private session.
    for (const [botId, snapshot] of Object.entries(store.state.chats)) {
      if (snapshot?.control.signIn?.id === signIn.id)
        store.applyComputerStatus(botId, undefined, result.control);
    }
    setAppConnection((value) => (value?.botId === signIn.botId ? null : value));
  };

  // A Done retry keeps the exact task and nonce, even after an uncertain response.
  const signInAttempts = new Map<string, { messageId: string; answer: AppAnswer; nonce: string }>();
  const finishSignIn = async (signIn: ComputerSignInState) => {
    const current = store.state.chats[signIn.botId];
    const message = current?.messages.find(
      (item) =>
        item.role === "bot" &&
        item.blocks.some(
          (block) =>
            block.kind === "app" &&
            block.id === signIn.requestBlockId &&
            appRequestIsPending(current.messages, item.id, block.id),
        ),
    );
    const pending = signInAttempts.get(signIn.id);
    if ((message || pending) && signIn.requestBlockId) {
      const attempt = pending ?? {
        messageId: message!.id,
        answer: { blockId: signIn.requestBlockId, action: "continue" as const },
        nonce: crypto.randomUUID(),
      };
      signInAttempts.set(signIn.id, attempt);
      try {
        await rpc.chat.send({
          botId: signIn.botId,
          text: "Respond to this app request.",
          appAnswer: attempt.answer,
          clientNonce: attempt.nonce,
          questions: true,
          marketingCards: true,
          appRequests: true,
          ...replySettings(signIn.botId),
        });
        setAppConnection((value) => (value?.blockId === attempt.answer.blockId ? null : value));
        return;
      } catch (error) {
        // A task or plan can expire while sign-in stays private. Done releases that exact
        // hold; an uncertain send instead retains its nonce and never falls through.
        if (!signInContinuationRefused(error)) throw error;
      }
    }
    await releaseSignIn(signIn);
  };
  const resumeSignIn = (signIn: ComputerSignInState) => {
    batch(() => {
      setCreating(false);
      setSelectedId(signIn.botId);
      setArea("bots");
      setViews({ botId: signIn.botId, stageView: "chat" });
      setComputerSurface("own");
      showComputer();
    });
  };

  const pins = createMemo(() => new Set(pinnedBots()));
  const orderedBots = createMemo(() =>
    [...companionBots()].sort((a, b) => Number(pins().has(b.id)) - Number(pins().has(a.id))),
  );
  const commands = createMemo(() =>
    workspaceCommands(bots(), creating() ? undefined : selected(), {
      openOverview,
      openAssistant: () => void openAssistant(),
      openBot: selectBot,
      openArea,
      newBot,
      showView: (view) => {
        showView(view);
        setNavigationOpen(false);
        setAgentPanelOpen(false);
        if (view === "chat" || (overlay() && panelOpen())) closeComputer();
      },
      showComputer: () => {
        showComputer();
        setNavigationOpen(false);
      },
    }),
  );

  // Desktop only: the shell learns the theme for its first paint, and shows
  // what changed once after an update.
  const [notes, setNotes] = createSignal<WhatsNew | null>(null);
  const [notesOpen, setNotesOpen] = createSignal(false);
  const [releaseNotes, setReleaseNotes] = createSignal(releaseNotesEnabled());
  onMount(() => {
    if (!isDesktop()) return;
    reportTheme(currentTheme());
    onCleanup(subscribeTheme(() => reportTheme(currentTheme())));
    // Asked whether or not they show: the shell marks them seen when answering.
    void whatsNew().then((result) => {
      if (!result) return;
      setNotes(result);
      if (releaseNotes()) setNotesOpen(true);
    });
  });

  const chatHidden = () => area() !== "bots" || (panelOpen() && (computerExpanded() || overlay()));
  const subTaskError = () => {
    const parent = selectedParent();
    const error = sessionError();
    return parent && error?.parentId === parent.id ? error : null;
  };
  const panelShown = () => props.active && panelOpen() && area() === "bots";
  // An overlay hides the chat header too; never leave focus in that hidden column.
  createEffect(() => {
    if (!panelShown() || !chatHidden()) return;
    if (document.activeElement?.closest(".workspace-chat")) {
      document
        .getElementById(computerPanelId)
        ?.querySelector<HTMLButtonElement>(".computer-side-close")
        ?.focus({ preventScroll: true });
    }
  });
  const handoffTarget = (botId: string, surface: ComputerSurface) =>
    surface === "local" ? { botId, surface } : { botId };
  let handoffSequence = 0;
  const handoffs = new Map<string, number>();
  const changeControl = (botId: string, surface: ComputerSurface, takeOver: boolean) => {
    const generation = session.generation();
    const sequence = ++handoffSequence;
    const key = `${botId}:${surface}`;
    handoffs.set(key, sequence);
    const isCurrent = () => handoffs.get(key) === sequence;
    const controlSeq = seqs.of(botId).control;
    const target = handoffTarget(botId, surface);
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error("Control confirmation timed out"));
      }, 15_000);
    });
    const request = (takeOver ? rpc.computer.takeOver : rpc.computer.returnControl)(target, {
      signal: controller.signal,
    }).then((result) => {
      if (!isCurrent()) return;
      // Keep the existing cleanup for a takeover that lands after navigation.
      if (
        takeOver &&
        !result.control.signIn &&
        (generation !== session.generation() || !panelShown())
      ) {
        void rpc.computer
          .returnControl(target)
          .then(session.applyHandoff(botId, generation, surface))
          .catch(() => {});
        return;
      }
      if (controller.signal.aborted || seqs.of(botId).control > controlSeq) return;
      session.applyHandoff(botId, generation, surface)(result);
    });
    return Promise.race([request, deadline])
      .catch((error: unknown) => {
        // A timeout is uncertain: reconcile from the server without inventing a holder.
        if (isCurrent() && generation === session.generation() && panelShown()) {
          if (surface === "local") session.refreshLocal(botId);
          else void session.refreshComputer();
        }
        throw error;
      })
      .finally(() => clearTimeout(timer));
  };

  return (
    <div
      class="hush-workspace"
      data-sidebar-collapsed={sidebarCollapsed() || undefined}
      style={{ "--sidebar": `${sidebarWidth()}px` }}
    >
      <WorkspaceBar
        botName={
          creating()
            ? undefined
            : selected()?.parentBotId
              ? `${selectedParent()?.name} · ${selected()?.name}`
              : selected()?.name
        }
        contextLabel={
          area() === "threads"
            ? "Threads"
            : area() === "gather"
              ? "Gather"
              : area() === "channels"
                ? `${selectedChannel()?.visibility === "public" ? "# " : ""}${selectedChannel()?.name ?? "Channels"}`
                : area() === "settings"
                  ? t("area.settings")
                  : area() === "team"
                    ? t("area.teams")
                    : area() === "spaces"
                      ? t("area.spaces")
                      : area() === "mailbox"
                        ? t("area.mailbox")
                        : undefined
        }
        computerOpen={area() === "bots" && panelOpen()}
        computerExpanded={computerExpanded()}
        onToggleExpanded={() => setComputerExpanded((expanded) => !expanded)}
        sidebarCollapsed={compact() ? !navigationOpen() : sidebarCollapsed()}
        onToggleSidebar={() =>
          compact()
            ? setNavigationOpen((open) => !open)
            : setSidebarCollapsed((collapsed) => !collapsed)
        }
        onPreviousBot={
          selectedIndex() > 0
            ? () => {
                batch(() => {
                  setCreating(false);
                  setArea("bots");
                  setSelectedId(bots()[selectedIndex() - 1]?.id);
                });
              }
            : undefined
        }
        onNextBot={
          selectedIndex() >= 0 && selectedIndex() < bots().length - 1
            ? () => {
                batch(() => {
                  setCreating(false);
                  setArea("bots");
                  setSelectedId(bots()[selectedIndex() + 1]?.id);
                });
              }
            : undefined
        }
        update={updater.state()}
        onInstallUpdate={() => void updater.install()}
      />
      <UpdateToast update={updater.state()} onInstall={() => void updater.install()} />
      <WorkspaceSidebar
        channels={
          <ChannelSidebar
            me={props.me}
            selectedChannelId={area() === "channels" ? selectedChannel()?.id : undefined}
            refreshKey={channelRefresh()}
            onSelect={openChannel}
            onTeams={() => openArea("team")}
            onWorkspaceChange={(teamId) => {
              if (selectedChannel()?.teamId === teamId) return;
              setSelectedChannel(null);
              if (area() === "channels") openOverview();
            }}
          />
        }
        area={area()}
        selectedId={creating() ? undefined : selectedId()}
        selected={creating() ? undefined : selected()}
        feed={!creating() && (selectedParent() ?? selected())?.templateId === "cmo"}
        assistantSelected={
          area() === "bots" && !creating() && selectedParent()?.isWorkspaceAssistant === true
        }
        assistant={assistant()}
        orderedBots={orderedBots()}
        pins={pins()}
        sessionsByParent={sessionsByParent()}
        archivedByParent={archivedByParent()}
        onArchiveTask={archiveTask}
        onRestoreTask={restoreTask}
        threads={replyThreads()}
        previews={previews()}
        liveOf={(botId) => store.state.chats[botId]?.live ?? null}
        draftOf={(botId) => drafts[botId]}
        seen={seen()}
        stageView={stageView()}
        counts={counts()}
        assistantOpening={assistantOpening()}
        assistantFailed={assistantFailed()}
        navigationOpen={navigationOpen()}
        listFailed={failed()}
        appBusy={appRequest()}
        resizable={!compact() && !sidebarCollapsed()}
        sidebarWidth={sidebarWidth()}
        onAssistant={() => void openAssistant()}
        onHome={openOverview}
        onArea={openArea}
        onNewBot={newBot}
        onSearch={() => setCommandOpen(true)}
        onOpenConversation={openConversation}
        onSelectBot={selectBot}
        computer={
          !creating() && selectedParent()
            ? {
                botId: selectedParent()?.id ?? "",
                state: computerState(),
                open: area() === "bots" && panelOpen(),
              }
            : null
        }
        onOpenComputer={(botId) => {
          // The open chat (or its task) already shows this bot's computer: the dp toggles it.
          const current = !creating() && area() === "bots" && selectedParent()?.id === botId;
          if (current && panelOpen()) {
            closeComputer();
            return;
          }
          const chatId = current ? (selectedId() ?? botId) : botId;
          batch(() => {
            setCreating(false);
            setSelectedId(chatId);
            setViews({ botId: chatId, stageView: "chat" });
            setComputerSurface("own");
            setNavigationOpen(false);
            showComputer(statusDp[botId] ?? undefined);
          });
        }}
        onTogglePin={togglePinnedBot}
        onOpenStatus={(botId) => setStatusViewer(botId)}
        dpRef={(botId, element) => {
          statusDp[botId] = element;
        }}
        onView={(view) => {
          showView(view);
          setAgentPanelOpen(false);
          setNavigationOpen(false);
          if (overlay() && panelOpen()) closeComputer();
        }}
        onConnectApps={connectAppsOrPlans}
        onWidth={setSidebarWidth}
        onWidthCommit={storeSidebarWidth}
      />
      <Show when={appsOpen()}>
        <ConnectApps
          bots={bots()}
          selectedBotId={selectedId()}
          onClose={() => setAppsOpen(false)}
          onCreateBot={() => {
            setAppsOpen(false);
            newBot();
          }}
          onConnect={(botId, appId) => void connectApp(botId, appId)}
          onResources={(_botId, tab) => {
            setAppsOpen(false);
            if (tab === "mailbox") setArea("mailbox");
            else setResources(true);
          }}
        />
      </Show>
      <Show
        when={
          props.active &&
          chat()?.control.signIn &&
          (!panelShown() || selectedId() !== chat()?.control.signIn?.botId)
            ? chat()?.control.signIn
            : undefined
        }
      >
        {(signIn) => (
          <aside class="connect-app-notice" aria-label="Private sign-in">
            <div class="connect-app-notice-copy">
              <strong>Private sign-in</strong>
              <span>{COMPUTER_APPS.find((app) => app.id === signIn().appId)?.name}</span>
            </div>
            <button type="button" class="btn quiet" onClick={() => resumeSignIn(signIn())}>
              Resume sign-in
            </button>
          </aside>
        )}
      </Show>
      <Show when={resources()}>
        <AgentResources bots={bots()} cards={workspaceCards} onClose={() => setResources(false)} />
      </Show>
      <Show when={props.active && appConnection()?.phase !== "ready" ? appConnection() : null}>
        {(connection) => (
          <aside class="connect-app-notice" aria-label="App connection">
            <div
              class="connect-app-notice-copy"
              role={connection().phase === "failed" ? "alert" : "status"}
            >
              <strong>{COMPUTER_APPS.find((app) => app.id === connection().appId)?.name}</strong>
              <span>
                {connection().phase === "opening"
                  ? "Opening on your computer…"
                  : connection().phase === "ready"
                    ? connection().blockId
                      ? "Choose Done on the computer when you’re ready."
                      : "Choose Done on the computer when you’re ready."
                    : "Couldn’t open the app. Your computer may still be starting."}
              </span>
              <Show when={connection().phase === "failed"}>
                <button
                  type="button"
                  class="text-btn"
                  onClick={() =>
                    void connectApp(connection().botId, connection().appId, connection().blockId)
                  }
                >
                  Try again
                </button>
              </Show>
              <Show when={connection().blockId && connection().phase !== "opening"}>
                <button
                  type="button"
                  class="text-btn"
                  onClick={() => {
                    batch(() => {
                      setCreating(false);
                      setSelectedId(connection().botId);
                      setArea("bots");
                      setViews({ botId: connection().botId, stageView: "chat" });
                      setComputerSurface("own");
                      showComputer();
                    });
                  }}
                >
                  Open sign-in
                </button>
              </Show>
              <Show
                when={
                  connection().phase !== "opening" &&
                  (selectedId() !== connection().botId || !panelOpen() || area() !== "bots")
                }
              >
                <button
                  type="button"
                  class="text-btn"
                  onClick={() => {
                    batch(() => {
                      setCreating(false);
                      setSelectedId(connection().botId);
                      setComputerSurface("own");
                      showComputer();
                    });
                  }}
                >
                  Open computer
                </button>
              </Show>
            </div>
            <button
              type="button"
              class="icon-btn"
              aria-label="Dismiss app connection"
              onClick={() => setAppConnection(null)}
            >
              <svg viewBox="0 0 20 20" aria-hidden="true">
                <path d="m5 5 10 10M15 5 5 15" />
              </svg>
            </button>
          </aside>
        )}
      </Show>
      <Show when={navigationOpen()}>
        <button
          type="button"
          class="workspace-nav-backdrop"
          aria-label="Close bot list"
          onClick={() => setNavigationOpen(false)}
        />
      </Show>
      <div class="shell">
        <div
          class="workspace"
          data-computer-open={(area() === "bots" && panelOpen()) || undefined}
          data-computer-expanded={
            (area() === "bots" && panelOpen() && computerExpanded()) || undefined
          }
          data-resizing={computerResizing() || undefined}
          style={{ "--computer-share": `${computerShare()}%` }}
        >
          <section
            class="workspace-chat"
            aria-label="Agent chat"
            hidden={chatHidden()}
            inert={chatHidden() || undefined}
          >
            <Show
              when={!creating()}
              fallback={
                <Keyed by={draftGeneration}>
                  {() => (
                    <NewBotChat
                      plan={plan()}
                      character={newBotCharacter()}
                      onCreate={createBot}
                      onPlans={() => props.onPlans()}
                    />
                  )}
                </Keyed>
              }
            >
              <WorkspaceStage
                me={props.me}
                bot={selected()}
                parent={selectedParent()}
                header={
                  <>
                    <Show when={selected()}>
                      {(bot) => (
                        <ChatTopbar
                          bot={bot()}
                          parent={selectedParent()}
                          chat={chat()}
                          system={system()}
                          optionsOpen={agentPanelOpen()}
                          optionsId={chatOptionsId}
                          computerOpen={panelShown()}
                          computerId={computerPanelId}
                          computerButtonRef={(element) => {
                            computerButton = element;
                          }}
                          onToggleComputer={toggleComputer}
                          hostAvailable={hostAvailable()}
                          localLabel={localDeviceLabel()}
                          locked={locked()}
                          onParent={openConversation}
                          onRename={renameBot}
                          onToggleOptions={() => setAgentPanelOpen((open) => !open)}
                          onCloseOptions={() => setAgentPanelOpen(false)}
                          onCall={() => setConnectionDialog("call")}
                          onSlack={() => setConnectionDialog("slack")}
                          onResources={() => {
                            setAgentPanelOpen(false);
                            setArea("mailbox");
                          }}
                          onTemplateSpace={openTemplateSpace}
                          onRetryTemplateSetup={retryTemplateSetup}
                          onConnections={openConnections}
                          onComputer={showComputer}
                          onOpenLocalComputer={() => {
                            batch(() => {
                              setComputerSurface("local");
                              setAgentPanelOpen(false);
                              showComputer();
                            });
                          }}
                          onAllowLocal={() => {
                            if (locked()) props.onPlans();
                            else setLocalDialogOpen(true);
                          }}
                          onRevokeLocal={() => revokeLocal(bot().id)}
                          onScreenError={() => session.refreshComputer()}
                        />
                      )}
                    </Show>
                    <Show when={subTaskError()}>
                      {(error) => (
                        <div class="sub-task-error" role="alert">
                          <span>{error().message}</span>
                          <button
                            type="button"
                            class="text-btn"
                            disabled={sessionCreating()}
                            onClick={() => error().retry()}
                          >
                            Try again
                          </button>
                          <button
                            type="button"
                            class="text-btn"
                            aria-label="Dismiss sub task error"
                            onClick={() => setSessionError(null)}
                          >
                            ×
                          </button>
                        </div>
                      )}
                    </Show>
                  </>
                }
                stageView={stageView()}
                chat={chat()}
                chatFailed={chatFailed()}
                system={system()}
                locked={locked()}
                counts={counts()}
                draftOf={(botId) => drafts[botId]}
                onDraft={(botId, value) => {
                  // Editing the field ends a refusal's line; the words are the owner's again.
                  clearRefusedSend(botId);
                  setDrafts(botId, value);
                }}
                composerPlaceholder={composerPlaceholder()}
                composerSettingsOf={composerSettings.of}
                onComposerSettings={composerSettings.update}
                voiceReply={voiceReply()}
                companionBots={companionBots()}
                previews={previews()}
                listed={listed()}
                listFailed={failed()}
                headingRef={(element) => {
                  overviewHeading = element;
                }}
                onPlans={() => props.onPlans()}
                onReportCount={reportCount}
                onRefreshKitCounts={refreshKitCounts}
                onShowView={showView}
                onSpaces={() => setArea("spaces")}
                onOpenPage={openTemplateSpace}
                spaceChanges={spaceChanges()}
                ledgerEpoch={ledgerEpoch}
                onOpenConnections={openConnections}
                workControlsRequest={
                  selectedId() === controlsReturnBot() ? workControlsRequest() : 0
                }
                feedControlsRequest={
                  selectedId() === controlsReturnBot() ? feedControlsRequest() : 0
                }
                onWorkControlsShown={() => setWorkControlsRequest(0)}
                onFeedControlsShown={() => setFeedControlsRequest(0)}
                onOpenComputer={() => {
                  batch(() => {
                    setComputerSurface("own");
                    showComputer();
                  });
                }}
                onOpenPost={cloudComputer() ? openPost : undefined}
                connectionRequest={connectionTask()}
                onConnectionReturn={returnFromConnections}
                setupRequest={cmoSetupRequest()}
                pendingSend={pendingSend()}
                onRetryTemplateSetup={retryTemplateSetup}
                onOpenReview={closeComputer}
                reviewActive={props.active && area() === "bots" && !panelOpen()}
                onRetryChat={() => setChatAttempt((attempt) => attempt + 1)}
                onSend={() => send()}
                onVoiceSend={(text) => send({ text })}
                onRequestSeo={requestSeo}
                onAnswer={answerQuestion}
                onMarketingResponse={respondToMarketing}
                onConnectApp={(botId, appId) => void connectApp(botId, appId)}
                onOpenApp={openRequestedApp}
                onAppResponse={respondToAppRequest}
                onRetryResearch={retryResearch}
                revealIntro={revealIntro()}
                onIntroRevealed={() => setRevealIntro(undefined)}
                onStop={() => void stop()}
                stopPhase={stopPhase()}
                onRestore={restoreTask}
                onSubTask={selectedParent() ? () => void createTask() : undefined}
                subTaskBusy={sessionCreating()}
                onReplyInThread={openReplyThread}
                threadForMessage={threadForMessage}
                focusMessageId={
                  sourceTarget()?.botId === selectedId() ? sourceTarget()?.messageId : undefined
                }
                threadSource={
                  selected()?.threadSourceBotId
                    ? {
                        name: selectedParent()?.name ?? "Bot",
                        message: store.state.chats[selected()!.threadSourceBotId!]?.messages.find(
                          (message) => message.id === selected()?.threadSourceMessageId,
                        ),
                      }
                    : undefined
                }
                onThreadSource={openThreadSource}
                onSkills={() => {
                  showView("skills");
                  setAgentPanelOpen(false);
                  if (overlay() && panelOpen()) closeComputer();
                }}
                onConnectApps={connectAppsOrPlans}
                onOpenBot={(id) => {
                  batch(() => {
                    setCreating(false);
                    setSelectedId(id);
                    setNavigationOpen(false);
                  });
                }}
                onCreateBot={newBot}
              />
            </Show>
          </section>
          <Show when={area() === "threads"}>
            <BotThreads
              bots={bots()}
              threads={replyThreads()}
              previews={previews()}
              seen={seen()}
              loading={!listed()}
              failed={failed()}
              onRetry={() => setListAttempt((value) => value + 1)}
              onOpen={openConversation}
              onBack={() => (selectedId() ? openConversation(selectedId()!) : openOverview())}
            />
          </Show>
          <Show when={area() === "gather" && props.active}>
            <Gather me={props.me} bots={bots()} onTeams={() => openArea("team")} />
          </Show>
          <Show when={area() === "channels" ? selectedChannel() : null}>
            {(channel) => (
              <ChannelView
                channel={channel()}
                onBack={() => setNavigationOpen(true)}
                onUnavailable={() => {
                  setSelectedChannel(null);
                  setChannelRefresh((value) => value + 1);
                  openOverview();
                }}
              />
            )}
          </Show>
          <Show when={spacesVisited()}>
            <section
              class="workspace-spaces"
              aria-label="Workspace spaces"
              hidden={area() !== "spaces"}
              inert={area() !== "spaces" || undefined}
            >
              <SpacesView
                changes={spaceChanges()}
                openSpace={spaceRequest()}
                cmoBots={cmoBots()}
                modelConnected={system()?.modelConnected ?? true}
                ledgerEpoch={ledgerEpoch}
                spaceEpoch={spaceEpoch}
                onOpenPost={cloudComputer() ? openPost : undefined}
              />
            </section>
          </Show>
          <Show when={area() === "mailbox"}>
            <WorkspaceMailbox />
          </Show>
          <Show when={area() === "settings"}>
            <SettingsView
              me={props.me}
              onPlans={() => props.onPlans()}
              onSignOut={() => props.onSignOut()}
              hostAvailable={hostOffered()}
              cloudComputer={cloudComputer()}
              egress={egressLink && egressOffered() ? egressLink.state() : null}
              egressDefault={workspaceEgress()}
              onEgressChange={
                workspaceEgress()
                  ? (on: boolean) => {
                      const bot = selected();
                      if (!bot) return Promise.reject(new Error("No computer selected"));
                      return setEgress(bot.id, on);
                    }
                  : undefined
              }
              version={desktopBridge()?.version}
              botCount={companionBots().length}
              connections={{
                bots: companionBots(),
                botId: connectionsBotId() ?? (selectedParent() ?? selected())?.id,
                providers: system()?.connections?.providers ?? [],
              }}
              sectionRequest={settingsRequest()}
              update={updater.state()}
              onCheckForUpdates={() => void updater.check()}
              onInstallUpdate={() => void updater.install()}
              whatsNew={notes()}
              releaseNotesEnabled={releaseNotes()}
              onToggleReleaseNotes={(enabled) => {
                storeReleaseNotes(enabled);
                setReleaseNotes(enabled);
              }}
            />
          </Show>
          <Show when={area() === "team"}>
            <TeamView
              me={props.me}
              onChanged={() => {
                setChannelRefresh((value) => value + 1);
                props.onRefreshMe();
              }}
            />
          </Show>
          <Show when={area() === "bots" && selected() && panelOpen() && !computerExpanded()}>
            <ComputerResizeHandle
              share={computerShare()}
              onShare={setComputerShare}
              onShareCommit={storeShare}
              onResizing={setComputerResizing}
            />
          </Show>
          <Show when={selected()}>
            {(bot) => (
              <Keyed by={() => bot().id}>
                {(botId) => (
                  <ComputerSidePanel
                    id={computerPanelId}
                    botId={botId}
                    botName={bot().name}
                    surface={localActive() ? "local" : "own"}
                    localAvailable={hostAvailable() && localConnected()}
                    localLabel={localDeviceLabel()}
                    onSurfaceChange={setComputerSurface}
                    state={localActive() ? (chat()?.local.computer ?? null) : computerState()}
                    screenHint={localActive() ? false : screenHint()}
                    progress={localActive() ? null : (chat()?.progress ?? null)}
                    control={
                      localActive()
                        ? (chat()?.local.control ?? OWNER_CONTROL)
                        : (chat()?.control ?? BOT_CONTROL)
                    }
                    pointer={
                      localActive() ? (chat()?.local.pointer ?? null) : (chat()?.pointer ?? null)
                    }
                    open={panelShown()}
                    expanded={computerExpanded()}
                    onExpandedChange={setComputerExpanded}
                    runActive={(() => {
                      const current = chat();
                      return current ? isRunActive(current) : false;
                    })()}
                    onClose={() =>
                      closeComputer(
                        computerOpenerBotId === selectedId()
                          ? (computerOpener ?? computerButton)
                          : computerButton,
                      )
                    }
                    onStop={() => void stop()}
                    stopPhase={stopPhase()}
                    locked={locked()}
                    onPlans={() => props.onPlans()}
                    onStart={() => {
                      // Connecting an app already owns the boot and takeover sequence (openApp pre-boots).
                      const connection = appConnection();
                      if (
                        locked() ||
                        (connection?.botId === botId && connection.phase === "opening")
                      )
                        return Promise.resolve();
                      return startComputer(botId);
                    }}
                    connectionError={
                      egressInitializationFailed()
                        ? "Couldn’t prepare your Mac connection. Try starting again."
                        : undefined
                    }
                    onTakeOver={() =>
                      locked()
                        ? Promise.resolve()
                        : changeControl(botId, localActive() ? "local" : "own", true)
                    }
                    onFinishSignIn={finishSignIn}
                    onReturnControl={() =>
                      changeControl(botId, localActive() ? "local" : "own", false)
                    }
                    onInput={(actions) =>
                      locked()
                        ? Promise.resolve()
                        : rpc.computer
                            .input(
                              localActive()
                                ? { botId, surface: "local", actions }
                                : { botId, actions },
                            )
                            .then(() => undefined)
                    }
                    onScreenError={() => session.refreshComputer()}
                  />
                )}
              </Keyed>
            )}
          </Show>
        </div>
      </div>
      <Show when={selected()}>
        {(bot) => (
          <WorkspaceConnectionDialog
            kind={connectionDialog()}
            bot={bot()}
            onClose={() => setConnectionDialog(null)}
          />
        )}
      </Show>
      <Show when={selected()}>
        {(bot) => (
          <LocalComputerDialog
            open={localDialogOpen()}
            bot={bot()}
            label={localDeviceLabel()}
            onAllow={() => {
              allowLocal(bot().id);
              setLocalDialogOpen(false);
            }}
            onClose={() => setLocalDialogOpen(false)}
          />
        )}
      </Show>
      {/* Keyed: the viewer reads its bot while being disposed (to return focus), when a Show accessor is already stale. */}
      <Show when={statusBot()} keyed>
        {(bot) => (
          <BotStatusViewer
            bot={bot}
            items={stories()[bot.id] ?? []}
            onStatus={() => refreshStatus(bot.id)}
            onClose={() => setStatusViewer(null)}
            returnFocus={() => statusDp[bot.id]?.focus()}
          />
        )}
      </Show>
      <Show when={commandOpen() && props.active}>
        <CommandPalette commands={commands()} onClose={() => setCommandOpen(false)} />
      </Show>
      <WhatsNewDialog notes={notesOpen() ? notes() : null} onClose={() => setNotesOpen(false)} />
    </div>
  );
}
