import type {
  Bot,
  ChatPreview,
  ComputerAppId,
  ComputerState,
  Me,
  QuestionBlock,
  SendMessageInput,
  SystemStatus,
} from "@hush/contracts";
import { BOT_CHARACTERS, BOT_CONTROL, COMPUTER_APPS } from "@hush/contracts";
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
import { createStore, unwrap } from "solid-js/store";
import { LocalComputerDialog, WorkspaceConnectionDialog } from "../AgentPanel";
import { AgentResources } from "../AgentResources";
import { BotStatusViewer } from "../BotStatusViewer";
import { ChatTopbar } from "../ChatTopbar";
import { CommandPalette } from "../CommandPalette";
import { ComputerAccount } from "../ComputerAccount";
import { ComputerResizeHandle, ComputerSidePanel } from "../ComputerPanel";
import { ConnectApps } from "../ConnectApps";
import { BOT_PINS_STORAGE_KEY, loadPinnedBots, storePinnedBots } from "../lib/bot-pins";
import { createBotStatuses } from "../lib/bot-status";
import type { StoryItem } from "../lib/bot-status-story";
import {
  buildStory,
  loadStatusSeen,
  saveStatusSeen,
  storySignature,
} from "../lib/bot-status-story";
import { isRunActive, OWNER_CONTROL } from "../lib/chat-state";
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
import type { QuestionAnswer } from "../lib/question";
import { answerMessage, messageText, openQuestion } from "../lib/question";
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
import type { NewBot } from "../NewBotChat";
import { NewBotChat } from "../NewBotChat";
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

/** How each view's count is asked. A skill counts only while the bot uses it. */
const COUNT_ASKS: Record<keyof ViewCounts, (botId: string) => Promise<number>> = {
  schedules: (botId) => rpc.schedules.list({ botId }).then(({ schedules }) => schedules.length),
  skills: (botId) =>
    rpc.skills.list({ botId }).then(({ skills }) => skills.filter((skill) => skill.enabled).length),
};

type AppConnection = {
  botId: string;
  appId: ComputerAppId;
  phase: "opening" | "ready" | "failed";
};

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
  const sessionsByParent = createMemo(() => {
    const groups: Record<string, Bot[]> = {};
    for (const bot of bots()) {
      if (!bot.parentBotId) continue;
      groups[bot.parentBotId] ??= [];
      groups[bot.parentBotId]?.push(bot);
    }
    return groups;
  });

  // The bot whose status story is open full screen, if any.
  const [statusViewer, setStatusViewer] = createSignal<string | null>(null);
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
  createEffect(
    on(
      () => props.initialArea,
      (initial) => {
        if (initial) setArea(initial);
      },
      { defer: true },
    ),
  );

  const [sessionCreating, setSessionCreating] = createSignal(false);
  const [sessionError, setSessionError] = createSignal<{
    parentId: string;
    message: string;
  } | null>(null);
  let sessionRequest = false;
  const sessionNonces = new Map<string, string>();
  let focusNewSession: string | null = null;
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
  // The one previews answer, for bots whose chats the store has not seen yet.
  const [seeded, setSeeded] = createSignal<Record<string, ChatPreview>>({});
  const [system, setSystem] = createSignal<SystemStatus | null>(null);
  const [egressInitializationFailed, setEgressInitializationFailed] = createSignal(false);
  let egressInitialized = false;
  // Bumped by reselecting a failed bot; re-runs the snapshot and revives the stream.
  const [chatAttempt, setChatAttempt] = createSignal(0);
  // Starting a computer never opens it. Only an explicit viewer action does.
  const [panelOpen, setPanelOpen] = createSignal(false);
  let computerFocus: { botId: string; attempted: boolean } | null = null;
  const [computerExpanded, setComputerExpanded] = createSignal(false);
  // How much of the workspace the open computer takes; remembered per device.
  const [computerShare, setComputerShare] = createSignal(storedShare() ?? COMPUTER_SHARE_DEFAULT);
  const [computerResizing, setComputerResizing] = createSignal(false);
  const [agentPanelOpen, setAgentPanelOpen] = createSignal(false);
  const chatOptionsId = createUniqueId();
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
  // Closing the panel lands keyboard focus back on the chip.
  let computerChip: HTMLButtonElement | undefined;
  let focusComputerChip = false;
  createEffect(
    on([panelOpen, area], ([open, current]) => {
      if (current !== "bots" || open || !focusComputerChip) return;
      focusComputerChip = false;
      computerChip?.focus();
    }),
  );

  const session = createChatSession({
    store,
    seqs,
    selectedId,
    attempt: chatAttempt,
    onSnapshot: (botId, snapshot) => {
      // A fresh sub task opens on its task, ready to send.
      const task = store.state.bots[botId]?.task;
      if (task && snapshot.messages.length === 0 && !snapshot.run && drafts[botId] === undefined) {
        setDrafts(botId, task);
      }
    },
    onRefused: () => {
      setSendRefused(true);
      props.onRefreshMe();
    },
  });
  const chat = session.chat;
  // One stream for every bot the account owns; the store applies it per bot.
  const account = createAccountStream({
    store,
    onFrame: (frame) => {
      seqs.note(frame);
      if (frame.kind === "event" && frame.event.type === "space.changed") {
        setSpaceChanges((current) => current + 1);
      }
      // Switched on or off anywhere, perhaps for another Mac: this Mac re-reads its links.
      if (frame.kind === "event" && frame.event.type === "computer.egress") {
        void egressLink?.sync(frame.botId);
      }
    },
    onReconnected: () => session.resnapshot(),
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
  // The story signature each bot's ring was last viewed at, per device.
  const [statusSeen, setStatusSeen] = createSignal<Record<string, string>>(loadStatusSeen());
  // Closing the viewer lands keyboard focus back on the dp that opened it.
  const statusDp: Record<string, HTMLButtonElement | null> = {};
  // Viewing marks the story seen at once and follows it while it is open, so
  // a quip swapped inside the viewer never re-arms its own ring.
  createEffect(() => {
    const viewer = statusViewer();
    if (!viewer) return;
    const story = stories()[viewer];
    if (!story) return;
    const signature = storySignature(story);
    setStatusSeen((current) => {
      if (current[viewer] === signature) return current;
      const next = { ...current, [viewer]: signature };
      saveStatusSeen(next);
      return next;
    });
  });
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

  onMount(() => {
    let cancelled = false;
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
          nav.setListed(true);
          const linked = nav.preferredBotId();
          const preferred = result.bots.some((bot) => bot.id === linked) ? linked : undefined;
          setSelectedId(
            (current) => current ?? preferred ?? result.bots.find((bot) => !bot.parentBotId)?.id,
          );
        });
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
  });

  // One previews answer seeds the rows the stream has not spoken about yet.
  onMount(() => {
    rpc.chat
      .previews()
      .then(({ previews: loaded }) => setSeeded(seedPreviews(loaded)))
      .catch(() => {
        // Each chat still fills its own entry when opened or when its events arrive.
      });
  });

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

  // Prepare the focused bot in the background, once per visit. A later idle
  // shutdown or failed boot waits for a new visit or an explicit retry.
  createEffect(() => {
    const current = selected();
    if (
      !props.active ||
      !visible() ||
      area() !== "bots" ||
      creating() ||
      !current ||
      chatFailed()
    ) {
      computerFocus = null;
      return;
    }
    if (computerFocus?.botId !== current.id) {
      computerFocus = { botId: current.id, attempted: false };
    }
    const focus = computerFocus;
    const state = computerState();
    if (focus.attempted || locked() || state === null) return;
    focus.attempted = true;
    // Connecting an app already owns the boot and takeover sequence.
    const connection = appConnection();
    if (connection?.botId === current.id && connection.phase === "opening") return;
    if (state !== "off" && state !== "error") return;
    void startComputer(current.id).catch(() => {
      // The computer's real status remains available from its manual viewer.
    });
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
  const closeComputer = () => {
    setComputerExpanded(false);
    // Restore focus after the chat becomes visible again from expanded mode.
    focusComputerChip = panelOpen();
    setPanelOpen(false);
  };
  const showComputer = () => {
    batch(() => {
      setCreating(false);
      setArea("bots");
      setPanelOpen(true);
      setAgentPanelOpen(false);
    });
  };
  // Reselecting the failed bot asks for its chat again.
  const retryIfFailed = (botId: string) => {
    if (botId === selectedId() && chatFailed()) setChatAttempt((count) => count + 1);
  };
  const openConversation = (botId: string) => {
    batch(() => {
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
  const selectBot = (botId: string) => {
    batch(() => {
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
        focusNewSession = bot.id;
        openConversation(bot.id);
      }
    } catch (error) {
      if (subscriptionRefusal(error)) props.onRefreshMe();
      setSessionError({
        parentId,
        message:
          error instanceof ORPCError && error.code === "LIMIT_REACHED"
            ? "This bot has reached its sub task limit. Continue an existing chat."
            : "Couldn’t open a sub task. Try again.",
      });
    } finally {
      sessionRequest = false;
      setSessionCreating(false);
    }
  };
  createEffect(() => {
    if (!chat() || creating() || focusNewSession !== selectedId() || area() !== "bots") return;
    focusNewSession = null;
    document.querySelector<HTMLTextAreaElement>(".message-composer-input")?.focus();
  });

  const connectApp = async (botId: string, appId: ComputerAppId) => {
    if (appRequest()) return;
    const bot = store.state.bots[botId];
    if (!bot) return;
    setAppsOpen(false);
    if (locked()) {
      props.onPlans();
      return;
    }
    batch(() => {
      setAppRequest(true);
      setAppConnection({ botId, appId, phase: "opening" });
      setSelectedId(botId);
      setComputerSurface("own");
      setViews({ botId, stageView: "chat" });
      setNavigationOpen(false);
      showComputer();
    });
    try {
      if (egressLink) await initializeEgress();
      const result = await rpc.computer.openApp({ botId, appId });
      // The server owns startup and takeover; only mirror its confirmed result.
      store.applyComputerStatus(botId, result.status, result.control);
      session.refreshComputer();
      setAppConnection({ botId, appId, phase: "ready" });
    } catch (error) {
      // Launch may have partly succeeded. Keep the owner's control until they
      // explicitly return it, and reconcile the authoritative state for retry.
      session.refreshComputer();
      if (subscriptionRefusal(error)) {
        setSendRefused(true);
        props.onRefreshMe();
        props.onPlans();
      }
      setAppConnection({ botId, appId, phase: "failed" });
    } finally {
      setAppRequest(false);
    }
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
    const { bot } = await rpc.bots
      .create({ name: identity.name, character: identity.character, introduce: true })
      .catch((error: unknown) => {
        // The plan may have changed underneath this screen; ask again.
        if (subscriptionRefusal(error)) props.onRefreshMe();
        throw error;
      });
    batch(() => {
      store.apply([{ kind: "bot", bot }]);
      // A slow save must not pull the owner away from wherever they went meanwhile.
      if (props.active && creating() && draftGeneration() === generation) {
        focusNewSession = bot.id;
        closeComputer();
        setSelectedId(bot.id);
        setViews({ botId: bot.id, stageView: "chat" });
        setCreating(false);
        setRevealIntro(bot.id);
      }
    });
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

  /**
   * Sends the composer's draft, or words given directly: a voice reply, or an
   * answer from a question's card. Anything else the owner says answers the
   * open question in their own words.
   */
  const send = async (given?: { text: string; answering?: SendMessageInput["answering"] }) => {
    const bot = selected();
    const current = chat();
    if (
      given !== undefined &&
      (!bot ||
        locked() ||
        !current ||
        chatFailed() ||
        isRunActive(current) ||
        !system()?.modelConnected)
    ) {
      throw new Error("Chat is not ready.");
    }
    if (!bot || locked()) return;
    const botId = bot.id;
    const sent = given?.text ?? drafts[botId] ?? "";
    const text = sent.trim();
    if (!text) return;
    const open = current ? openQuestion(current) : undefined;
    const answering = given?.answering ?? (open && { blockId: open.id, selected: [] });
    // Clear before awaiting so a draft typed while the send is in flight is never wiped.
    if (given === undefined && (drafts[botId] ?? "") === sent) setDrafts(botId, "");
    try {
      if (egressLink) await initializeEgress();
      const result = await rpc.chat.send({
        botId,
        text,
        clientNonce: crypto.randomUUID(),
        answering,
        questions: true,
      });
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
      // Restore the sent text unless a newer draft was typed meanwhile.
      if (given === undefined && (drafts[botId] ?? "") === "") setDrafts(botId, sent);
      if (subscriptionRefusal(error)) {
        setSendRefused(true);
        props.onRefreshMe();
      }
      throw error;
    }
  };

  /**
   * Answers a question from its card: the labels picked, then any words of the
   * owner's own, are their message.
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
    await send({
      text: answerMessage(block, answer),
      answering: { blockId, selected: answer.selected },
    });
    return true;
  };

  const stop = () => {
    const bot = selected();
    if (bot) void rpc.chat.stop({ botId: bot.id }).catch(() => {});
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
      if (takeOver && (generation !== session.generation() || !panelShown())) {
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
          area() === "settings"
            ? t("area.settings")
            : area() === "team"
              ? t("area.teams")
              : area() === "spaces"
                ? t("area.spaces")
                : area() === "mailbox"
                  ? t("area.mailbox")
                  : undefined
        }
        computerState={creating() ? null : computerState()}
        computerButtonRef={(element) => {
          computerChip = element;
        }}
        computerOpen={area() === "bots" && panelOpen()}
        computerExpanded={computerExpanded()}
        onToggleExpanded={() => setComputerExpanded((expanded) => !expanded)}
        sidebarCollapsed={compact() ? !navigationOpen() : sidebarCollapsed()}
        onToggleSidebar={() =>
          compact()
            ? setNavigationOpen((open) => !open)
            : setSidebarCollapsed((collapsed) => !collapsed)
        }
        onShowComputer={showComputer}
        onCloseComputer={closeComputer}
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
        area={area()}
        selectedId={creating() ? undefined : selectedId()}
        selected={creating() ? undefined : selected()}
        assistantSelected={
          area() === "bots" && !creating() && selectedParent()?.isWorkspaceAssistant === true
        }
        assistant={assistant()}
        orderedBots={orderedBots()}
        pins={pins()}
        sessionsByParent={sessionsByParent()}
        previews={previews()}
        liveOf={(botId) => store.state.chats[botId]?.live ?? null}
        draftOf={(botId) => drafts[botId]}
        stories={stories()}
        statusSeen={statusSeen()}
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
        onOpenComputer={(botId) => {
          batch(() => {
            setCreating(false);
            setSelectedId(botId);
            setViews({ botId, stageView: "chat" });
            setComputerSurface("own");
            setNavigationOpen(false);
            showComputer();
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
      <Show when={resources()}>
        <AgentResources bots={bots()} cards={workspaceCards} onClose={() => setResources(false)} />
      </Show>
      <Show when={props.active ? appConnection() : null}>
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
                    ? "Sign in, then return control to your bot."
                    : "Couldn’t open the app. Your computer may still be starting."}
              </span>
              <Show when={connection().phase === "failed"}>
                <button
                  type="button"
                  class="text-btn"
                  onClick={() => void connectApp(connection().botId, connection().appId)}
                >
                  Try again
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
              <Show when={selected()}>
                {(bot) => (
                  <ChatTopbar
                    bot={bot()}
                    parent={selectedParent()}
                    chat={chat()}
                    system={system()}
                    stageView={stageView()}
                    sessionCreating={sessionCreating()}
                    optionsOpen={agentPanelOpen()}
                    optionsId={chatOptionsId}
                    hostAvailable={hostAvailable()}
                    localLabel={localDeviceLabel()}
                    locked={locked()}
                    onParent={openConversation}
                    onRename={renameBot}
                    onCreateTask={() => void createTask()}
                    onToggleOptions={() => setAgentPanelOpen((open) => !open)}
                    onCloseOptions={() => setAgentPanelOpen(false)}
                    onCall={() => setConnectionDialog("call")}
                    onSlack={() => setConnectionDialog("slack")}
                    onResources={() => {
                      setAgentPanelOpen(false);
                      setArea("mailbox");
                    }}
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
                      onClick={() => void createTask()}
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
              <WorkspaceStage
                me={props.me}
                bot={selected()}
                parent={selectedParent()}
                stageView={stageView()}
                chat={chat()}
                chatFailed={chatFailed()}
                system={system()}
                locked={locked()}
                counts={counts()}
                draftOf={(botId) => drafts[botId]}
                onDraft={(botId, value) => setDrafts(botId, value)}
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
                onRetryChat={() => setChatAttempt((attempt) => attempt + 1)}
                onSend={() => send()}
                onVoiceSend={(text) => send({ text })}
                onAnswer={answerQuestion}
                revealIntro={revealIntro()}
                onIntroRevealed={() => setRevealIntro(undefined)}
                onStop={stop}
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
          <Show when={spacesVisited()}>
            <section
              class="workspace-spaces"
              aria-label="Workspace spaces"
              hidden={area() !== "spaces"}
              inert={area() !== "spaces" || undefined}
            >
              <SpacesView changes={spaceChanges()} />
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
            <TeamView me={props.me} onChanged={() => props.onRefreshMe()} />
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
                    botId={botId}
                    botName={bot().name}
                    account={
                      <ComputerAccount
                        bot={selectedParent() ?? bot()}
                        bots={bots()}
                        model={workspaceCards}
                        onCards={() => setResources(true)}
                        onMailbox={() => setArea("mailbox")}
                      />
                    }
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
                    onClose={closeComputer}
                    onStop={stop}
                    locked={locked()}
                    onPlans={() => props.onPlans()}
                    onStart={() => (locked() ? Promise.resolve() : startComputer(botId))}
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
