import type {
  ChatPreview,
  ComputerAppId,
  ComputerControl,
  ComputerState,
  ComputerStatus,
  CreateBotInput,
  Me,
  SystemStatus,
} from "@hush/contracts";
import {
  BOT_CONTROL,
  COMPUTER_APPS,
  computerAllowed,
  DEFAULT_BOT_COMPUTER_TYPE,
} from "@hush/contracts";
import { ORPCError } from "@orpc/client";
import { Fragment, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { AgentPanel, LocalComputerDialog, WorkspaceConnectionDialog } from "../AgentPanel";
import { AgentResources } from "../AgentResources";
import type { StageView, ViewCounts } from "../BotChatItem";
import { BotChatItem } from "../BotChatItem";
import { BotSessionBreadcrumb, BotSessionList, SubTaskButton, taskIsRunning } from "../BotSessions";
import { BotStatusViewer } from "../BotStatusViewer";
import { BotViewTabs } from "../BotViewTabs";
import { ChatThread } from "../ChatThread";
import { ChatWallpaper } from "../ChatWallpaper";
import type { WorkspaceCommand } from "../CommandPalette";
import { CommandPalette } from "../CommandPalette";
import { ComputerAccount } from "../ComputerAccount";
import { ComputerResizeHandle, ComputerSidePanel } from "../ComputerPanel";
import { ConnectApps, ConnectAppsButton } from "../ConnectApps";
import { Dashboard } from "../Dashboard";
import { botArt, botIdentityLabel, botModelConnected } from "../lib/bot-identity";
import { BOT_PINS_STORAGE_KEY, loadPinnedBots, storePinnedBots } from "../lib/bot-pins";
import { useBotStatuses } from "../lib/bot-status";
import type { StoryItem } from "../lib/bot-status-story";
import {
  buildStory,
  loadStatusSeen,
  saveStatusSeen,
  storySignature,
} from "../lib/bot-status-story";
import { loadSeen, mergeSeen, SEEN_STORAGE_KEY, saveSeen, unreadCount } from "../lib/chat-seen";
import type { ChatState } from "../lib/chat-store";
import {
  applyComputerStatus,
  applyLocalComputer,
  hasConversation,
  initialChatState,
  isRunActive,
  OWNER_CONTROL,
  reduceChatEvent,
} from "../lib/chat-store";
import { delay, subscribeToBot } from "../lib/chat-subscription";
import { COMPUTER_SHARE_DEFAULT, storedShare, storeShare } from "../lib/computer-share";
import type { DeepLink } from "../lib/deep-link";
import { clearDeepLink, parseDeepLink } from "../lib/deep-link";
import { useLocalDevice } from "../lib/local-device";
import { rpc } from "../lib/rpc";
import {
  clampSidebarWidth,
  SIDEBAR_WIDTH_DEFAULT,
  SIDEBAR_WIDTH_MAX,
  SIDEBAR_WIDTH_MIN,
  SIDEBAR_WIDTH_STEP,
  storedSidebarWidth,
  storeSidebarWidth,
  widthFromPointer,
} from "../lib/sidebar-width";
import { activePlan, subscriptionRefusal } from "../lib/subscription";
import { useWorkspaceCards } from "../lib/workspace-cards";
import { MessageComposer } from "../MessageComposer";
import { ScheduleView } from "../ScheduleView";
import { SettingsView } from "../SettingsView";
import { SkillsView } from "../SkillsView";
import { SpacesView } from "../SpacesView";
import { TeamView } from "../TeamView";
import { WorkspaceAssistant } from "../WorkspaceAssistant";
import { WorkspaceBar } from "../WorkspaceBar";
import { WorkspaceMailbox } from "../WorkspaceMailbox";
import type { WorkspaceArea } from "../WorkspaceRail";
import { WorkspaceRail } from "../WorkspaceRail";
import { CreateBot } from "./CreateBot";

type Bot = Awaited<ReturnType<typeof rpc.bots.list>>["bots"][number];

/** Wait before each system.status attempt: once immediately, then three short retries. */
const SYSTEM_STATUS_DELAYS_MS = [0, 500, 1_000, 2_000] as const;

/** Only the open chat streams events; everyone else's row refreshes on this tick. */
const PREVIEWS_REFRESH_MS = 20_000;
const ACTIVE_PREVIEWS_REFRESH_MS = 3_000;

/** Wait before each baseline computer.status attempt; the last step repeats until one answers. */
const COMPUTER_STATUS_DELAYS_MS = [0, 500, 1_000, 2_000, 5_000] as const;

/** A starting computer's status is re-read this often, in case its events stop. */
const COMPUTER_BOOT_POLL_MS = 3_000;

/** How each view's count is asked. A skill counts only while the bot uses it. */
const COUNT_ASKS: Record<keyof ViewCounts, (botId: string) => Promise<number>> = {
  schedules: (botId) => rpc.schedules.list({ botId }).then(({ schedules }) => schedules.length),
  skills: (botId) =>
    rpc.skills.list({ botId }).then(({ skills }) => skills.filter((skill) => skill.enabled).length),
};

/**
 * The open chat owns its run state. Background polls may refresh equal-message
 * states only if no selection changed while the request was in flight.
 */
function mergePreviews(
  current: Record<string, ChatPreview>,
  loaded: readonly ChatPreview[],
  selectedId: string | undefined,
  selectionUnchanged: boolean,
): Record<string, ChatPreview> {
  let next = current;
  for (const preview of loaded) {
    const known = next[preview.botId];
    const knownSeq = known?.message?.seq ?? 0;
    const nextSeq = preview.message?.seq ?? 0;
    if (
      !known ||
      knownSeq < nextSeq ||
      (knownSeq === nextSeq && selectionUnchanged && preview.botId !== selectedId)
    ) {
      if (next === current) next = { ...current };
      next[preview.botId] = preview;
    }
  }
  return next;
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

export function Home({
  me,
  onSignOut,
  onPlans,
  onRefreshMe,
  initialCreating = false,
  initialBotId,
  initialArea,
  active = true,
}: HomeProps) {
  const [area, setArea] = useState<WorkspaceArea>(initialArea ?? "bots");
  useEffect(() => {
    if (initialArea) setArea(initialArea);
  }, [initialArea]);
  const plan = activePlan(me);
  const workspaceCards = useWorkspaceCards(me.userId);
  const [bots, setBots] = useState<readonly Bot[]>([]);
  const assistant = bots.find((bot) => bot.isWorkspaceAssistant);
  const companionBots = bots.filter((bot) => !bot.isWorkspaceAssistant && !bot.parentBotId);
  const sessionsByParent = useMemo(() => {
    const groups: Record<string, Bot[]> = {};
    for (const bot of bots) {
      if (!bot.parentBotId) continue;
      groups[bot.parentBotId] ??= [];
      groups[bot.parentBotId]!.push(bot);
    }
    return groups;
  }, [bots]);
  const [sessionCreating, setSessionCreating] = useState(false);
  const [sessionError, setSessionError] = useState<{ parentId: string; message: string } | null>(
    null,
  );
  const sessionRequest = useRef(false);
  const sessionNonces = useRef(new Map<string, string>());
  const focusNewSession = useRef<string | null>(null);
  const [assistantOpening, setAssistantOpening] = useState(false);
  const [assistantFailed, setAssistantFailed] = useState(false);
  const assistantRequest = useRef(false);
  const [selectedId, setSelectedId] = useState<string | undefined>(undefined);
  const setupBotId = useRef(initialBotId);
  const selectedIdRef = useRef(selectedId);
  selectedIdRef.current = selectedId;
  const overviewHeading = useRef<HTMLHeadingElement>(null);
  const focusOverview = useRef(false);
  const [creating, setCreating] = useState(initialCreating);
  const navigationRef = useRef({ area, active, creating });
  navigationRef.current = { area, active, creating };
  // The server refused a send for the plan; a fresh `me` decides again.
  const [sendRefused, setSendRefused] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new answer for the account resets the refusal
  useEffect(() => {
    setSendRefused(false);
  }, [me]);
  /** Creation can be explored without a plan; submitting requires a subscription. */
  const newBot = () => {
    setArea("bots");
    setNavigationOpen(false);
    setCreating(true);
  };
  const [failed, setFailed] = useState(false);
  const [pinnedBots, setPinnedBots] = useState(loadPinnedBots);
  useEffect(() => {
    const syncPins = (event: StorageEvent) => {
      if (event.key === BOT_PINS_STORAGE_KEY || event.key === null) setPinnedBots(loadPinnedBots());
    };
    window.addEventListener("storage", syncPins);
    return () => window.removeEventListener("storage", syncPins);
  }, []);
  const togglePinnedBot = (botId: string) => {
    const next = pinnedBots.includes(botId)
      ? pinnedBots.filter((id) => id !== botId)
      : [...pinnedBots, botId];
    setPinnedBots(next);
    storePinnedBots(next);
  };
  const [commandOpen, setCommandOpen] = useState(false);
  const [appsOpen, setAppsOpen] = useState(false);
  const [resources, setResources] = useState(false);
  const [appConnection, setAppConnection] = useState<{
    botId: string;
    appId: ComputerAppId;
    phase: "opening" | "ready" | "failed";
  } | null>(null);
  const appRequest = useRef(false);
  const appMounted = useRef(true);
  useEffect(() => {
    appMounted.current = true;
    return () => {
      appMounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (!active || creating) {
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
      if (!commandOpen && document.querySelector("dialog[open]")) return;
      event.preventDefault();
      setCommandOpen((open) => !open);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [active, creating, commandOpen]);
  // Drafts stay local to this signed-in screen and are isolated by bot.
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  // Sidebar previews by bot id; the open chat keeps its own entry fresh.
  const [previews, setPreviews] = useState<Record<string, ChatPreview>>({});
  const backgroundWorking = Object.values(previews).some(
    (preview) => preview.botId !== selectedId && taskIsRunning(preview),
  );
  const previewPollDelay = useRef(PREVIEWS_REFRESH_MS);
  const reschedulePreviews = useRef<() => void>(() => {});
  useEffect(() => {
    previewPollDelay.current = backgroundWorking ? ACTIVE_PREVIEWS_REFRESH_MS : PREVIEWS_REFRESH_MS;
    reschedulePreviews.current();
  }, [backgroundWorking]);
  const [system, setSystem] = useState<SystemStatus | null>(null);
  // Chat state belongs to the bot it was loaded for; another bot never sees it.
  const [loaded, setLoaded] = useState<{ botId: string; chat: ChatState } | null>(null);
  const chat = loaded && loaded.botId === selectedId ? loaded.chat : null;
  const voiceReply = useMemo(() => {
    const message = chat?.messages.findLast((entry) => entry.role === "bot");
    if (!message) return undefined;
    return {
      id: message.id,
      text: message.blocks
        .filter((block) => block.kind === "text")
        .map((block) => block.text)
        .join("\n\n"),
    };
  }, [chat?.messages]);
  /** Every answer names its bot: one that lands after a switch changes nothing. */
  const updateChat = useCallback((botId: string, update: (chat: ChatState) => ChatState) => {
    setLoaded((current) => {
      if (current?.botId !== botId) return current;
      const next = update(current.chat);
      return next === current.chat ? current : { botId, chat: next };
    });
  }, []);
  // The selected bot's chat is unusable: the snapshot failed or the stream died for good.
  const [chatFailed, setChatFailed] = useState(false);
  // Bumped by reselecting a failed bot; re-runs the snapshot + subscription effect.
  const [chatAttempt, setChatAttempt] = useState(0);
  // Starting a computer never opens it. Only an explicit viewer action does.
  const [panelOpen, setPanelOpen] = useState(false);
  const computerStarts = useRef(new Map<string, Promise<void>>());
  const computerFocus = useRef<{ botId: string; attempted: boolean } | null>(null);
  const [computerExpanded, setComputerExpanded] = useState(false);
  // How much of the workspace the open computer takes; remembered per device.
  const [computerShare, setComputerShare] = useState(() => storedShare() ?? COMPUTER_SHARE_DEFAULT);
  const [computerResizing, setComputerResizing] = useState(false);
  const [agentPanelOpen, setAgentPanelOpen] = useState(false);
  const chatOptionsId = useId();
  // Which computer the pane shows: the bot's own, or the owner's own machine.
  const [computerSurface, setComputerSurface] = useState<"own" | "local">("own");
  // A view belongs to the bot it was chosen for; another bot starts on Chat.
  const [views, setViews] = useState<{
    botId: string;
    stageView: StageView;
  } | null>(null);
  const chosen = views !== null && views.botId === selectedId ? views : null;
  const stageView: StageView = chosen?.stageView ?? "chat";
  const showView = (view: StageView) => {
    setArea("bots");
    setComputerExpanded(false);
    if (selectedId) setViews({ botId: selectedId, stageView: view });
  };
  // The selected bot's schedule and skill counts, beside its views. Asked once
  // per selection, then reported by the open view; an answer asked before the view's
  // latest report is stale and dropped. Null while unknown.
  const [counts, setCounts] = useState<({ botId: string } & ViewCounts) | null>(null);
  const countReports = useRef({ schedules: 0, skills: 0 });
  // Whether the selection the counts belong to is still open.
  const countsLive = useRef<() => boolean>(() => false);
  // The shared library stays mounted after opening so unsaved edits survive navigation.
  const [spacesVisited, setSpacesVisited] = useState(initialArea === "spaces");
  const [spaceChanges, setSpaceChanges] = useState(0);
  useEffect(() => {
    if (area === "spaces") setSpacesVisited(true);
  }, [area]);
  // The "allow your computer" consent dialog.
  const [localDialogOpen, setLocalDialogOpen] = useState(false);
  // Opaque device id + on-device label; the label never reaches the API.
  const device = useLocalDevice();
  const [navigationOpen, setNavigationOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  // The sidebar's inline size; remembered per device.
  const [sidebarWidth, setSidebarWidth] = useState(
    () => storedSidebarWidth() ?? SIDEBAR_WIDTH_DEFAULT,
  );
  // The last message seq this device saw per bot; drives the unread badges.
  const [seen, setSeen] = useState<Record<string, number>>(() => loadSeen());
  const [compact, setCompact] = useState(() =>
    typeof matchMedia === "function" ? matchMedia("(max-width: 760px)").matches : false,
  );
  useEffect(() => {
    if (typeof matchMedia !== "function") return;
    const media = matchMedia("(max-width: 760px)");
    const update = () => {
      setCompact(media.matches);
      setNavigationOpen(false);
    };
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  // At this width the computer covers the chat instead of sharing the row.
  const [overlay, setOverlay] = useState(() =>
    typeof matchMedia === "function" ? matchMedia("(max-width: 1100px)").matches : false,
  );
  useEffect(() => {
    if (typeof matchMedia !== "function") return;
    const media = matchMedia("(max-width: 1100px)");
    const update = () => setOverlay(media.matches);
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  const [connectionDialog, setConnectionDialog] = useState<"call" | "slack" | null>(null);
  // A link from the desktop pet: its bot is selected once the list has it,
  // then its view applies after the selection effect has reset the workspace.
  const [intent, setIntent] = useState<(DeepLink & { phase: "select" | "apply" }) | null>(null);
  // The linked bot, readable by the first list load so it wins over the first bot.
  const linkedBotId = useRef<string | undefined>(undefined);
  const [listed, setListed] = useState(false);
  // A takeover resolving after the panel closed needs to know it has no UI.
  const panelOpenRef = useRef(panelOpen);
  useEffect(() => {
    panelOpenRef.current = active && panelOpen && area === "bots";
  }, [active, panelOpen, area]);
  // Closing the panel lands keyboard focus back on the chip.
  const computerChip = useRef<HTMLButtonElement>(null);
  const focusComputerChip = useRef(false);
  useEffect(() => {
    if (area !== "bots" || panelOpen || !focusComputerChip.current) return;
    focusComputerChip.current = false;
    computerChip.current?.focus();
  }, [panelOpen, area]);
  // Set while a chat is loaded; a failed screen frame re-checks the computer status.
  const refreshComputer = useRef<() => void>(() => {});
  const chatGeneration = useRef(0);
  // The seqs of the newest computer.status and computer.control events the
  // open chat applied; each selection starts over.
  const computerSeq = useRef({ status: 0, control: 0 });
  // Which bot's desktop the owner holds, so leaving it hands the desktop back.
  const heldBotId = useRef<string | null>(null);

  /**
   * Merge a computer answer, minus whatever a newer event reported after the
   * question left: the stream replays every transition, so it stays ahead of
   * any answer that predates it. Resolves false when the question failed.
   */
  const readComputer = useCallback(
    (
      botId: string,
      ask: () => Promise<{ status: ComputerStatus; control?: ComputerControl }>,
      live: () => boolean,
    ): Promise<boolean> => {
      const asked = { ...computerSeq.current };
      return ask().then(
        ({ status, control }) => {
          if (!live()) return true;
          const seen = computerSeq.current;
          updateChat(botId, (chat) =>
            applyComputerStatus(
              chat,
              seen.status > asked.status ? undefined : status,
              seen.control > asked.control ? undefined : control,
            ),
          );
          return true;
        },
        () => false,
      );
    },
    [updateChat],
  );

  const botIds = useMemo(() => bots.map((bot) => bot.id), [bots]);
  const { statuses, refreshStatus } = useBotStatuses(botIds);

  // Each bot's status story, derived from state already on screen. Only the
  // open chat knows its computer; other bots' stories simply omit that item.
  const stories = useMemo(() => {
    const map: Record<string, StoryItem[]> = {};
    for (const bot of bots) {
      map[bot.id] = buildStory({
        bot,
        quip: statuses[bot.id] ?? "",
        preview: previews[bot.id],
        computer: bot.id === selectedId ? (chat?.computer ?? undefined) : undefined,
      });
    }
    return map;
  }, [bots, statuses, previews, selectedId, chat?.computer]);
  // The story signature each bot's ring was last viewed at, per device.
  const [statusSeen, setStatusSeen] = useState<Record<string, string>>(() => loadStatusSeen());
  // The bot whose status story is open full screen, if any.
  const [statusViewer, setStatusViewer] = useState<string | null>(null);
  // Closing the viewer lands keyboard focus back on the dp that opened it.
  const statusDp = useRef<Record<string, HTMLButtonElement | null>>({});
  // Viewing marks the story seen at once and follows it while it is open, so
  // a quip swapped inside the viewer never re-arms its own ring.
  useEffect(() => {
    if (!statusViewer) return;
    const story = stories[statusViewer];
    if (!story) return;
    const signature = storySignature(story);
    setStatusSeen((current) => {
      if (current[statusViewer] === signature) return current;
      const next = { ...current, [statusViewer]: signature };
      saveStatusSeen(next);
      return next;
    });
  }, [statusViewer, stories]);
  const statusBot = statusViewer ? bots.find((bot) => bot.id === statusViewer) : undefined;

  // The selected bot's computer as last reported; null until its status answers.
  const reported = chat?.computer ?? null;
  // Each bot's last reported computer, remembered across switches.
  const [lastComputers, setLastComputers] = useState<Record<string, ComputerState>>({});
  useEffect(() => {
    if (!selectedId || !reported) return;
    setLastComputers((current) =>
      current[selectedId] === reported ? current : { ...current, [selectedId]: reported },
    );
  }, [selectedId, reported]);
  // The computer as shown: still unknown while the chat loads, but a chat that
  // failed to load will not learn it, so it reads as not connected.
  const computerState: ComputerState | null = reported ?? (chatFailed ? "unavailable" : null);
  // An open panel connects the screen of a computer last seen running at once,
  // alongside the status call; one that stopped just answers 404. Only the
  // screen guesses: the chip and the panel wait for the answer.
  const screenHint =
    computerState === null &&
    panelOpen &&
    selectedId !== undefined &&
    lastComputers[selectedId] === "running";
  // The owner's own machine ("your computer"), additive to the bot's computer.
  const hostAvailable = system?.computers.host === "macos";
  const localConnected = chat?.local.grant?.connected ?? false;
  // The pane sits on local only while that surface is granted; otherwise own.
  const localActive = computerSurface === "local" && localConnected;
  // Reset to the bot's own computer, and to its chat with the views listed, when switching bots.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset on bot switch only
  useEffect(() => {
    setComputerSurface("own");
    setComputerExpanded(false);
    setViews(null);
  }, [selectedId]);

  useEffect(() => {
    heldBotId.current = loaded?.chat.control.holder === "owner" ? loaded.botId : null;
  }, [loaded]);
  // A handoff result resyncs control like the event stream would, unless the chat has moved on.
  const applyHandoff = useCallback(
    (botId: string, generation: number, surface: "own" | "local" = "own") =>
      ({ control }: { control: ComputerControl }) => {
        if (generation !== chatGeneration.current) return;
        updateChat(botId, (current) =>
          surface === "local"
            ? applyLocalComputer(current, { control })
            : applyComputerStatus(current, undefined, control),
        );
      },
    [updateChat],
  );
  // Merge a local ("your computer") status answer, unless the chat has moved on.
  const refreshLocal = useCallback(
    (botId: string) => {
      const generation = chatGeneration.current;
      return rpc.computer.status({ botId, surface: "local" }).then(
        ({ status, control, grant }) => {
          if (generation !== chatGeneration.current) return;
          updateChat(botId, (current) => applyLocalComputer(current, { status, control, grant }));
        },
        () => {},
      );
    },
    [updateChat],
  );
  const allowLocal = useCallback(
    (botId: string) => {
      const bot = bots.find((candidate) => candidate.id === botId);
      if (!bot || sendRefused || !computerAllowed(plan, bot.computerType)) {
        onPlans();
        return;
      }
      void rpc.computer.allowLocal({ botId, deviceId: device.ensureDeviceId() }).then(
        ({ grant }) => {
          updateChat(botId, (current) => applyLocalComputer(current, { grant }));
          refreshLocal(botId);
        },
        () => {},
      );
    },
    [updateChat, refreshLocal, device.ensureDeviceId, bots, plan, sendRefused, onPlans],
  );
  const revokeLocal = useCallback(
    (botId: string) => {
      void rpc.computer.revokeLocal({ botId }).then(
        ({ grant }) => {
          // Reclaiming the machine also resets its control to the owner.
          updateChat(botId, (current) =>
            applyLocalComputer(current, { grant, control: OWNER_CONTROL }),
          );
          setComputerSurface("own");
        },
        () => {},
      );
    },
    [updateChat],
  );
  // The snapshot must exist before applying a local grant. A fast local answer
  // before chat.get would otherwise be discarded by updateChat's bot guard.
  // biome-ignore lint/correctness/useExhaustiveDependencies: agentPanelOpen re-reads the grant when the details open
  useEffect(() => {
    if (!hostAvailable || !selectedId || loaded?.botId !== selectedId) return;
    refreshLocal(selectedId);
  }, [hostAvailable, selectedId, loaded?.botId, agentPanelOpen, refreshLocal]);
  // The host emits no status of its own, so poll reachability while it is shown.
  useEffect(() => {
    if (!active || area !== "bots" || !hostAvailable || !selectedId || !panelOpen || !localActive)
      return;
    let cancelled = false;
    let inFlight = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      if (cancelled || inFlight || timer !== undefined || document.hidden) return;
      timer = setTimeout(check, 5_000);
    };
    const check = () => {
      timer = undefined;
      if (cancelled || document.hidden) return;
      inFlight = true;
      void refreshLocal(selectedId).finally(() => {
        inFlight = false;
        schedule();
      });
    };
    const onVisibility = () => {
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
      if (!document.hidden && !inFlight) check();
    };
    schedule();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      cancelled = true;
      if (timer !== undefined) clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [active, area, hostAvailable, selectedId, panelOpen, localActive, refreshLocal]);
  // The bot resumes as soon as its owner stops looking; fire-and-forget.
  const returnHeldControl = useCallback(() => {
    const botId = heldBotId.current;
    if (!botId) return;
    heldBotId.current = null;
    void rpc.computer
      .returnControl({ botId })
      .then(applyHandoff(botId, chatGeneration.current))
      .catch(() => {});
  }, [applyHandoff]);
  useEffect(() => {
    if (!active || !panelOpen || area !== "bots") returnHeldControl();
  }, [active, panelOpen, area, returnHeldControl]);

  useEffect(() => {
    let cancelled = false;
    rpc.bots
      .list()
      .then((result) => {
        if (cancelled) return;
        // Creation can finish while the initial list request is still in flight.
        setBots((current) => [
          ...result.bots,
          ...current.filter((bot) => !result.bots.some((saved) => saved.id === bot.id)),
        ]);
        setListed(true);
        const linked = setupBotId.current ?? linkedBotId.current;
        const preferred = result.bots.some((bot) => bot.id === linked) ? linked : undefined;
        setSelectedId(
          (current) => current ?? preferred ?? result.bots.find((bot) => !bot.parentBotId)?.id,
        );
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // The link is read once and cleared, so the same link fired again still lands.
  useEffect(() => {
    const take = () => {
      if (new URLSearchParams(window.location.hash.slice(1)).has("invite")) return;
      const link = parseDeepLink(window.location.hash);
      if (window.location.hash) clearDeepLink();
      if (!link) return;
      linkedBotId.current = link.botId;
      setIntent({ ...link, phase: "select" });
    };
    take();
    window.addEventListener("hashchange", take);
    return () => window.removeEventListener("hashchange", take);
  }, []);

  useEffect(() => {
    if (intent?.phase !== "select") return;
    const { botId } = intent;
    if (botId === undefined) {
      // Nothing to select: bringing the window forward was the whole link.
      setIntent(null);
      return;
    }
    if (!listed) return;
    if (!bots.some((bot) => bot.id === botId)) {
      // Only bots in this account's own list are ever selected.
      setIntent(null);
      return;
    }
    setCreating(false);
    setStatusViewer(null);
    setNavigationOpen(false);
    setSelectedId(botId);
    setIntent({ ...intent, phase: "apply" });
  }, [intent, listed, bots]);

  // Background bots never stream: their rows (and status rings) stay fresh
  // through this poll, paused while the tab is hidden.
  useEffect(() => {
    let cancelled = false;
    let requestCount = 0;
    let lastResponse = 0;
    let inFlight = false;
    const refresh = () => {
      if (cancelled || inFlight || document.hidden) return;
      stop();
      inFlight = true;
      const request = ++requestCount;
      const generation = chatGeneration.current;
      rpc.chat
        .previews()
        .then(({ previews: loaded }) => {
          if (cancelled || request < lastResponse) return;
          lastResponse = request;
          setPreviews((current) =>
            mergePreviews(
              current,
              loaded,
              selectedIdRef.current,
              generation === chatGeneration.current,
            ),
          );
        })
        .catch(() => {
          // Each chat still fills its own entry when opened; the next tick retries.
        })
        .finally(() => {
          inFlight = false;
          if (!cancelled && !document.hidden) start();
        });
    };
    let timer: number | undefined;
    const stop = () => {
      if (timer !== undefined) {
        window.clearTimeout(timer);
        timer = undefined;
      }
    };
    const start = () => {
      if (timer === undefined && !inFlight && !cancelled) {
        timer = window.setTimeout(refresh, previewPollDelay.current);
      }
    };
    reschedulePreviews.current = () => {
      stop();
      if (!document.hidden) start();
    };
    refresh();
    if (!document.hidden) start();
    const onVisibility = () => {
      stop();
      if (!document.hidden) {
        refresh();
        start();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      cancelled = true;
      reschedulePreviews.current = () => {};
      stop();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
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
    return () => controller.abort();
  }, []);

  const reportCount = useCallback((botId: string, kind: keyof ViewCounts, count: number) => {
    countReports.current[kind] += 1;
    setCounts((current) => (current?.botId === botId ? { ...current, [kind]: count } : current));
  }, []);
  const askCount = useCallback((botId: string, kind: keyof ViewCounts, live: () => boolean) => {
    const asked = countReports.current[kind];
    COUNT_ASKS[kind](botId).then(
      (count) => {
        if (!live() || countReports.current[kind] !== asked) return;
        setCounts((current) =>
          current?.botId === botId ? { ...current, [kind]: count } : current,
        );
      },
      () => {
        // The count stays unknown; the view itself says so when it is opened.
      },
    );
  }, []);
  useEffect(() => {
    if (!selectedId) return;
    const botId = selectedId;
    let cancelled = false;
    const live = () => !cancelled;
    countsLive.current = live;
    setCounts({ botId, schedules: null, skills: null });
    askCount(botId, "schedules", live);
    const skillBotId = bots.find((bot) => bot.id === botId)?.parentBotId ?? botId;
    const asked = countReports.current.skills;
    void COUNT_ASKS.skills(skillBotId)
      .then((count) => {
        if (!live() || countReports.current.skills !== asked) return;
        setCounts((current) =>
          current?.botId === botId ? { ...current, skills: count } : current,
        );
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [selectedId, askCount, bots]);
  /** Starter kits can change both the bot's tasks and the shared library. */
  const refreshKitCounts = (botId: string) => {
    askCount(botId, "schedules", countsLive.current);
    setSpaceChanges((current) => current + 1);
  };

  // Exactly one live subscription: the controller dies with the selection.
  // biome-ignore lint/correctness/useExhaustiveDependencies: chatAttempt re-runs the effect to retry a failed chat
  useEffect(() => {
    if (!selectedId) return;
    const botId = selectedId;
    const controller = new AbortController();
    const { signal } = controller;
    const live = () => !signal.aborted;
    chatGeneration.current += 1;
    computerSeq.current = { status: 0, control: 0 };
    setLoaded(null);
    setChatFailed(false);
    setAgentPanelOpen(false);
    setConnectionDialog(null);
    void (async () => {
      const snapshot = await rpc.chat.get({ botId }).catch(() => null);
      if (signal.aborted) return;
      if (!snapshot) {
        setChatFailed(true);
        return;
      }
      // The chat renders and streams at once; the computer's answer follows.
      setLoaded({ botId, chat: initialChatState(snapshot) });
      const task = bots.find((bot) => bot.id === botId)?.task;
      if (task && snapshot.messages.length === 0 && !snapshot.run) {
        setDrafts((current) =>
          current[botId] === undefined ? { ...current, [botId]: task } : current,
        );
      }
      const readStatus = () => readComputer(botId, () => rpc.computer.status({ botId }), live);
      refreshComputer.current = () => void readStatus();
      // The baseline is read after the snapshot's cursor, so the stream
      // replays every transition it could have missed. A failed read would
      // leave the computer unknown, so it backs off and asks again.
      void (async () => {
        for (let attempt = 0; ; attempt += 1) {
          const waitMs =
            COMPUTER_STATUS_DELAYS_MS[Math.min(attempt, COMPUTER_STATUS_DELAYS_MS.length - 1)] ?? 0;
          if (waitMs > 0 && !(await delay(waitMs, signal))) return;
          if (!live() || (await readStatus())) return;
        }
      })();
      await subscribeToBot(
        botId,
        snapshot.cursor,
        (event) => {
          if (signal.aborted) return;
          const seq = computerSeq.current;
          if (event.type === "computer.status") seq.status = Math.max(seq.status, event.seq);
          if (event.type === "computer.control") seq.control = Math.max(seq.control, event.seq);
          if (event.type === "space.changed") {
            setSpaceChanges((current) => current + 1);
          }
          updateChat(botId, (current) => reduceChatEvent(current, event));
        },
        signal,
        (input, options) => rpc.chat.subscribe(input, options),
        () => {
          if (!signal.aborted) setChatFailed(true);
        },
      );
    })();
    return () => {
      chatGeneration.current += 1;
      refreshComputer.current = () => {};
      controller.abort();
      returnHeldControl();
    };
  }, [selectedId, chatAttempt]);

  // Mirror the loaded chat into its own bot's sidebar preview.
  useEffect(() => {
    if (!loaded) return;
    const { botId, chat: open } = loaded;
    const message = open.messages[open.messages.length - 1] ?? null;
    setPreviews((current) => {
      const known = current[botId];
      if (
        known &&
        known.message === message &&
        known.run === open.run &&
        known.control === open.control
      ) {
        return current;
      }
      return { ...current, [botId]: { botId, message, run: open.run, control: open.control } };
    });
  }, [loaded]);

  // A boot's events can stop without an end (the API restarted mid-boot), so
  // while one shows on a visible tab, its status is re-read on a slow tick.
  const booting = reported === "starting";
  useEffect(() => {
    if (!booting || !selectedId) return;
    const botId = selectedId;
    let cancelled = false;
    let inFlight = false;
    let timer: number | undefined;
    const schedule = () => {
      if (cancelled || inFlight || timer !== undefined || document.hidden) return;
      timer = window.setTimeout(check, COMPUTER_BOOT_POLL_MS);
    };
    const check = () => {
      timer = undefined;
      inFlight = true;
      void readComputer(
        botId,
        () => rpc.computer.status({ botId }),
        () => !cancelled,
      ).finally(() => {
        inFlight = false;
        schedule();
      });
    };
    const onVisibility = () => {
      if (!document.hidden) schedule();
      else if (timer !== undefined) {
        window.clearTimeout(timer);
        timer = undefined;
      }
    };
    schedule();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [booting, selectedId, readComputer]);

  // A bot first seen on this device adopts its current seq silently: only
  // messages that arrive afterwards count as unread.
  useEffect(() => {
    let adopted: Record<string, number> | null = null;
    for (const bot of bots) {
      if (seen[bot.id] !== undefined) continue;
      const preview = previews[bot.id];
      if (!preview) continue;
      adopted = adopted ?? { ...seen };
      adopted[bot.id] = preview.message?.seq ?? 0;
    }
    if (!adopted) return;
    setSeen(saveSeen(adopted));
  }, [bots, previews, seen]);

  // Other windows (the desktop pet) move marks too; theirs merge in.
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== SEEN_STORAGE_KEY && event.key !== null) return;
      setSeen((current) => {
        const merged = mergeSeen(current, loadSeen());
        return Object.entries(merged).every(([botId, seq]) => current[botId] === seq)
          ? current
          : merged;
      });
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  // A hidden or minimized window reads nothing: replies that land there stay unread.
  const [visible, setVisible] = useState(() => document.visibilityState === "visible");
  useEffect(() => {
    const update = () => setVisible(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, []);

  // Changes from other bots or windows are picked up while the library is visible.
  useEffect(() => {
    if (!active || !visible || area !== "spaces") return;
    setSpaceChanges((current) => current + 1);
    const timer = window.setInterval(
      () => setSpaceChanges((current) => current + 1),
      PREVIEWS_REFRESH_MS,
    );
    return () => window.clearInterval(timer);
  }, [active, visible, area]);

  // The open chat is read as it renders: selection and every advance of the
  // selected bot's preview move its seen mark to the latest message.
  useEffect(() => {
    if (!active || !selectedId || !visible || area !== "bots") return;
    const latest = previews[selectedId]?.message?.seq;
    if (latest === undefined) return;
    const known = seen[selectedId];
    if (known !== undefined && known >= latest) return;
    setSeen(saveSeen({ ...seen, [selectedId]: latest }));
  }, [active, selectedId, previews, seen, visible, area]);

  const selectedIndex = bots.findIndex((bot) => bot.id === selectedId);
  const selected = bots[selectedIndex];
  const selectedParent = selected?.parentBotId
    ? (bots.find((bot) => bot.id === selected.parentBotId) ?? selected)
    : selected;
  // Every bot needs active coverage, including the workspace assistant and local containers.
  // A server refusal holds until a fresh account response confirms coverage again.
  const planMismatch =
    plan !== null && selected !== undefined && !computerAllowed(plan, selected.computerType);
  const locked = sendRefused || plan === null || planMismatch;
  const startComputer = useCallback(
    (botId: string): Promise<void> => {
      const pending = computerStarts.current.get(botId);
      if (pending) return pending;
      const generation = chatGeneration.current;
      const request = (async () => {
        let refusal: unknown = null;
        const started = await readComputer(
          botId,
          () =>
            rpc.computer.start({ botId }).catch((error: unknown) => {
              refusal = error;
              throw error;
            }),
          () => generation === chatGeneration.current,
        );
        if (subscriptionRefusal(refusal)) {
          setSendRefused(true);
          onRefreshMe();
        }
        if (!started) throw refusal ?? new Error("Computer start failed");
      })().finally(() => computerStarts.current.delete(botId));
      computerStarts.current.set(botId, request);
      return request;
    },
    [readComputer, onRefreshMe],
  );

  // Prepare the focused bot in the background, once per visit. A later idle
  // shutdown or failed boot waits for a new visit or an explicit retry.
  useEffect(() => {
    if (!active || !visible || area !== "bots" || creating || !selected || chatFailed) {
      computerFocus.current = null;
      return;
    }
    if (computerFocus.current?.botId !== selected.id) {
      computerFocus.current = { botId: selected.id, attempted: false };
    }
    const focus = computerFocus.current;
    if (focus.attempted || locked || computerState === null) return;
    focus.attempted = true;
    // Connecting an app already owns the boot and takeover sequence.
    if (appConnection?.botId === selected.id && appConnection.phase === "opening") return;
    if (computerState !== "off" && computerState !== "error") return;
    void startComputer(selected.id).catch(() => {
      // The computer's real status remains available from its manual viewer.
    });
  }, [
    active,
    visible,
    area,
    creating,
    selected,
    chatFailed,
    locked,
    computerState,
    appConnection,
    startComputer,
  ]);

  const closeComputer = () => {
    setComputerExpanded(false);
    // Restore focus after the chat becomes visible again from expanded mode.
    focusComputerChip.current = panelOpen;
    setPanelOpen(false);
  };
  const openConversation = (botId: string) => {
    setArea("bots");
    if (botId === selectedId && chatFailed) setChatAttempt((count) => count + 1);
    setSelectedId(botId);
    setViews({ botId, stageView: "chat" });
    setAgentPanelOpen(false);
    setNavigationOpen(false);
    closeComputer();
  };
  const createTask = async () => {
    if (!selectedParent || sessionRequest.current) return;
    if (locked) {
      onPlans();
      return;
    }
    const parentId = selectedParent.id;
    const selectedBefore = selectedIdRef.current;
    const nonce = sessionNonces.current.get(parentId) ?? crypto.randomUUID();
    sessionNonces.current.set(parentId, nonce);
    sessionRequest.current = true;
    setSessionCreating(true);
    setSessionError(null);
    try {
      const { bot } = await rpc.bots.createSession({ botId: parentId, clientNonce: nonce });
      if (!appMounted.current) return;
      sessionNonces.current.delete(parentId);
      setBots((current) =>
        current.some((saved) => saved.id === bot.id) ? current : [...current, bot],
      );
      const navigation = navigationRef.current;
      if (
        navigation.active &&
        !navigation.creating &&
        navigation.area === "bots" &&
        selectedIdRef.current === selectedBefore
      ) {
        focusNewSession.current = bot.id;
        openConversation(bot.id);
      }
    } catch (error) {
      if (!appMounted.current) return;
      if (subscriptionRefusal(error)) onRefreshMe();
      setSessionError({
        parentId,
        message:
          error instanceof ORPCError && error.code === "LIMIT_REACHED"
            ? "This bot has reached its sub task limit. Continue an existing chat."
            : "Couldn’t open a sub task. Try again.",
      });
    } finally {
      sessionRequest.current = false;
      if (appMounted.current) setSessionCreating(false);
    }
  };
  useEffect(() => {
    if (!chat || focusNewSession.current !== selectedId || area !== "bots") return;
    focusNewSession.current = null;
    document.querySelector<HTMLTextAreaElement>(".message-composer-input")?.focus();
  }, [chat, selectedId, area]);
  const showComputer = useCallback(() => {
    setArea("bots");
    setPanelOpen(true);
    setAgentPanelOpen(false);
  }, []);

  const connectApp = async (botId: string, appId: ComputerAppId) => {
    if (appRequest.current) return;
    const bot = bots.find((candidate) => candidate.id === botId);
    if (!bot) return;
    setAppsOpen(false);
    if (sendRefused || !computerAllowed(plan, bot.computerType)) {
      onPlans();
      return;
    }
    appRequest.current = true;
    setAppConnection({ botId, appId, phase: "opening" });
    setSelectedId(botId);
    setComputerSurface("own");
    setViews({ botId, stageView: "chat" });
    setNavigationOpen(false);
    showComputer();
    try {
      const result = await rpc.computer.openApp({ botId, appId });
      if (!appMounted.current) return;
      // The server owns startup and takeover; only mirror its confirmed result.
      updateChat(botId, (current) => applyComputerStatus(current, result.status, result.control));
      refreshComputer.current();
      setAppConnection({ botId, appId, phase: "ready" });
    } catch (error) {
      if (!appMounted.current) return;
      // Launch may have partly succeeded. Keep the owner's control until they
      // explicitly return it, and reconcile the authoritative state for retry.
      refreshComputer.current();
      if (subscriptionRefusal(error)) {
        setSendRefused(true);
        onRefreshMe();
        onPlans();
      }
      setAppConnection({ botId, appId, phase: "failed" });
    } finally {
      appRequest.current = false;
    }
  };

  // A link's view, declared after the selection effect so its resets land first.
  useEffect(() => {
    if (intent?.phase !== "apply") return;
    setIntent(null);
    const { botId, view } = intent;
    if (botId === undefined || selectedId !== botId) return;
    // A link lands on the chat, even when the bot was already open on another view.
    setViews(null);
    if (view === "call") {
      setConnectionDialog("call");
      return;
    }
  }, [intent, selectedId]);

  const createBot = async (input: CreateBotInput) => {
    if (!computerAllowed(plan, input.computerType ?? DEFAULT_BOT_COMPUTER_TYPE)) {
      throw new ORPCError("SUBSCRIPTION_REQUIRED", {
        status: 402,
        data: { reason: plan ? "computer_type" : "no_subscription" },
      });
    }
    setFailed(false);
    const { bot } = await rpc.bots.create(input).catch((error: unknown) => {
      // The plan may have changed underneath this screen; ask again.
      if (subscriptionRefusal(error)) onRefreshMe();
      throw error;
    });
    setBots((previous) => [...previous, bot]);
    closeComputer();
    setSelectedId(bot.id);
    setCreating(false);
  };

  const openAssistant = async () => {
    if (assistantRequest.current) return;
    setAssistantFailed(false);
    const open = (bot: Bot) => {
      setArea("bots");
      if (bot.id === selectedIdRef.current && chatFailed) {
        setChatAttempt((count) => count + 1);
      }
      setSelectedId(bot.id);
      setViews({ botId: bot.id, stageView: "chat" });
      setAgentPanelOpen(false);
      setNavigationOpen(false);
      closeComputer();
    };
    if (assistant) {
      open(assistant);
      return;
    }
    assistantRequest.current = true;
    setAssistantOpening(true);
    const selectedBefore = selectedIdRef.current;
    const areaBefore = navigationRef.current.area;
    try {
      const { bot } = await rpc.bots.workspaceAssistant();
      setBots((current) =>
        current.some((saved) => saved.id === bot.id) ? current : [...current, bot],
      );
      // A slow first open must not pull the owner away from a newer destination.
      const current = navigationRef.current;
      if (
        current.active &&
        !current.creating &&
        current.area === areaBefore &&
        selectedIdRef.current === selectedBefore
      ) {
        open(bot);
      }
    } catch (error) {
      setAssistantFailed(true);
      if (subscriptionRefusal(error)) onRefreshMe();
    } finally {
      assistantRequest.current = false;
      setAssistantOpening(false);
    }
  };

  const send = async (voiceText?: string) => {
    if (
      voiceText !== undefined &&
      (!selected ||
        locked ||
        !chat ||
        chatFailed ||
        isRunActive(chat) ||
        !botModelConnected(system, selected))
    ) {
      throw new Error("Chat is not ready.");
    }
    if (!selected || locked) return;
    const botId = selected.id;
    const sent = voiceText ?? drafts[botId] ?? "";
    const text = sent.trim();
    if (!text) return;
    // Clear before awaiting so a draft typed while the send is in flight is never wiped.
    if (voiceText === undefined) {
      setDrafts((current) =>
        (current[botId] ?? "") === sent ? { ...current, [botId]: "" } : current,
      );
    }
    try {
      const result = await rpc.chat.send({ botId, text, clientNonce: crypto.randomUUID() });
      // The accepted first message can name its sub task without another model call.
      if (result.bot) {
        const updated = result.bot;
        setBots((current) => current.map((bot) => (bot.id === botId ? updated : bot)));
      } else if (selected.parentBotId && !selected.task) {
        // Compatibility with an older API: update only this record, not newer sessions.
        void rpc.bots
          .list()
          .then(({ bots: updated }) => {
            if (!appMounted.current) return;
            const renamed = updated.find((bot) => bot.id === botId);
            if (renamed)
              setBots((current) => current.map((bot) => (bot.id === botId ? renamed : bot)));
          })
          .catch(() => {});
      }
    } catch (error) {
      // Restore the sent text unless a newer draft was typed meanwhile.
      if (voiceText === undefined) {
        setDrafts((current) =>
          (current[botId] ?? "") === "" ? { ...current, [botId]: sent } : current,
        );
      }
      if (subscriptionRefusal(error)) {
        setSendRefused(true);
        onRefreshMe();
      }
      throw error;
    }
  };

  const stop = () => {
    if (selected) void rpc.chat.stop({ botId: selected.id }).catch(() => {});
  };

  const openOverview = () => {
    setArea("bots");
    setPanelOpen(false);
    focusOverview.current = compact;
    setSelectedId(undefined);
    setAgentPanelOpen(false);
    setNavigationOpen(false);
  };
  useEffect(() => {
    if (selectedId !== undefined || navigationOpen || !focusOverview.current) return;
    focusOverview.current = false;
    overviewHeading.current?.focus();
  }, [selectedId, navigationOpen]);
  const pins = new Set(pinnedBots);
  const orderedBots = [...companionBots].sort(
    (a, b) => Number(pins.has(b.id)) - Number(pins.has(a.id)),
  );
  const workspaceCommands: WorkspaceCommand[] = [
    {
      id: "home",
      label: "Home",
      detail: "Workspace overview",
      keywords: "dashboard activity",
      onSelect: openOverview,
    },
    {
      id: "workspace-assistant",
      label: "Hush",
      detail: "Workspace assistant",
      keywords: "parent assistant workspace chat",
      image: botArt({ character: "hush", computerType: "container" }),
      onSelect: () => void openAssistant(),
    },
    ...bots
      .filter((bot) => !bot.isWorkspaceAssistant)
      .map((bot) => ({
        id: `bot-${bot.id}`,
        label: bot.name,
        detail: bot.parentBotId
          ? `${bots.find((parent) => parent.id === bot.parentBotId)?.name ?? "Bot"} · Task`
          : bot.description || "Open conversation",
        keywords: `bot chat ${botIdentityLabel(bot)}`,
        image: botArt(bot),
        onSelect: () => {
          setArea("bots");
          if (bot.id === selectedId && chatFailed) setChatAttempt((count) => count + 1);
          setSelectedId(bot.id);
          setViews({ botId: bot.id, stageView: "chat" });
          setAgentPanelOpen(false);
          setNavigationOpen(false);
          if (overlay && panelOpen) closeComputer();
        },
      })),
    ...(
      [
        ["spaces", "Spaces", "Pages and shared knowledge"],
        ["mailbox", "Mailbox", "Shared workspace inbox"],
        ["team", "Teams", "People and workspace access"],
        ["settings", "Settings", "Appearance and account"],
      ] as const
    ).map(([target, label, detail]) => ({
      id: target,
      label,
      detail,
      onSelect: () => {
        setArea(target);
        setAgentPanelOpen(false);
        setNavigationOpen(false);
      },
    })),
    {
      id: "new-bot",
      label: "New bot",
      detail: "Create a new companion",
      keywords: "add create",
      onSelect: newBot,
    },
    ...(selected
      ? (
          [
            ["chat", "Chat", "Continue the conversation"],
            ["schedule", "Schedule", "Recurring tasks and reminders"],
            ["skills", "Skills", "Manage bot capabilities"],
          ] as const
        ).map(([view, label, detail]) => ({
          id: `view-${view}`,
          label,
          detail: `${selected.name} · ${detail}`,
          onSelect: () => {
            showView(view);
            setNavigationOpen(false);
            setAgentPanelOpen(false);
            if (view === "chat" || (overlay && panelOpen)) closeComputer();
          },
        }))
      : []),
    ...(selected
      ? [
          {
            id: "computer",
            label: "Computer",
            detail: `${selected.name} · Open the desktop`,
            onSelect: () => {
              showComputer();
              setNavigationOpen(false);
            },
          },
        ]
      : []),
  ];

  if (creating) {
    return (
      <CreateBot
        onboarding={companionBots.length === 0}
        cloud={system?.computers.cloud ?? "none"}
        container={system?.computers.container ?? "none"}
        plan={plan}
        onCreate={createBot}
        onCancel={() => setCreating(false)}
        onPlans={onPlans}
      />
    );
  }

  return (
    <div
      className="hush-workspace"
      data-sidebar-collapsed={sidebarCollapsed || undefined}
      style={{ "--sidebar": `${sidebarWidth}px` } as React.CSSProperties}
    >
      <WorkspaceBar
        botName={
          selected?.parentBotId ? `${selectedParent?.name} · ${selected.name}` : selected?.name
        }
        contextLabel={
          area === "settings"
            ? "Settings"
            : area === "team"
              ? "Teams"
              : area === "spaces"
                ? "Spaces"
                : area === "mailbox"
                  ? "Mailbox"
                  : undefined
        }
        computerState={computerState}
        computerButtonRef={computerChip}
        computerOpen={area === "bots" && panelOpen}
        computerExpanded={computerExpanded}
        onToggleExpanded={() => setComputerExpanded((expanded) => !expanded)}
        sidebarCollapsed={compact ? !navigationOpen : sidebarCollapsed}
        onToggleSidebar={() =>
          compact
            ? setNavigationOpen((open) => !open)
            : setSidebarCollapsed((collapsed) => !collapsed)
        }
        onShowComputer={showComputer}
        onCloseComputer={closeComputer}
        onPreviousBot={
          selectedIndex > 0
            ? () => {
                setArea("bots");
                setSelectedId(bots[selectedIndex - 1]?.id);
              }
            : undefined
        }
        onNextBot={
          selectedIndex >= 0 && selectedIndex < bots.length - 1
            ? () => {
                setArea("bots");
                setSelectedId(bots[selectedIndex + 1]?.id);
              }
            : undefined
        }
      />
      <aside className="sidebar" data-open={navigationOpen || undefined}>
        <WorkspaceRail
          area={area}
          assistantSelected={area === "bots" && selectedParent?.isWorkspaceAssistant === true}
          assistantOpening={assistantOpening}
          onAssistant={() => void openAssistant()}
          onHome={openOverview}
          onArea={(next) => {
            setArea(next);
            setAgentPanelOpen(false);
            setNavigationOpen(false);
          }}
        />
        <div className="side-panel">
          <WorkspaceAssistant
            selected={area === "bots" && selectedParent?.isWorkspaceAssistant === true}
            opening={assistantOpening}
            failed={assistantFailed}
            onOpen={() => void openAssistant()}
          />
          {assistant ? (
            <BotSessionList
              parent={assistant}
              sessions={sessionsByParent[assistant.id] ?? []}
              selectedId={area === "bots" ? selectedId : undefined}
              previews={previews}
              onSelect={openConversation}
            />
          ) : null}
          <button type="button" className="side-create-bot" onClick={newBot}>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M12 5v14M5 12h14" />
            </svg>
            New bot
          </button>
          <BotViewTabs
            view={area === "bots" && selected ? stageView : undefined}
            counts={selected && counts?.botId === selected.id ? counts : undefined}
            botName={selected?.name}
            spacesActive={area === "spaces"}
            onMailbox={() => {
              setArea("mailbox");
              setAgentPanelOpen(false);
              setNavigationOpen(false);
            }}
            mailboxActive={area === "mailbox"}
            onSpaces={() => {
              setArea("spaces");
              setSpacesVisited(true);
              setAgentPanelOpen(false);
              setNavigationOpen(false);
            }}
            disabled={!selected}
            onView={(view) => {
              showView(view);
              setAgentPanelOpen(false);
              setNavigationOpen(false);
              if (overlay && panelOpen) closeComputer();
            }}
          />
          <button
            type="button"
            className="side-command-search"
            aria-label="Search workspace"
            aria-keyshortcuts="Meta+K Control+K"
            onClick={() => setCommandOpen(true)}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <circle cx="10.5" cy="10.5" r="6.5" />
              <path d="m16 16 4 4" />
            </svg>
            <span>Search workspace</span>
            <kbd>{navigator.platform.startsWith("Mac") ? "⌘ K" : "Ctrl K"}</kbd>
          </button>
          <nav className="nav" aria-label="Bots">
            {orderedBots.length > 0 ? (
              <div className="nav-group">
                {orderedBots.map((bot, index) => (
                  <Fragment key={bot.id}>
                    {index === 0 || pins.has(bot.id) !== pins.has(orderedBots[index - 1]!.id) ? (
                      <h2 className="side-bot-group-title">
                        {pins.has(bot.id) ? "Pinned" : "Bots"}
                      </h2>
                    ) : null}
                    <BotChatItem
                      bot={bot}
                      pinned={pins.has(bot.id)}
                      onTogglePin={() => togglePinnedBot(bot.id)}
                      onOpenComputer={() => {
                        setSelectedId(bot.id);
                        setViews({ botId: bot.id, stageView: "chat" });
                        setComputerSurface("own");
                        setNavigationOpen(false);
                        showComputer();
                      }}
                      selected={area === "bots" && bot.id === selectedId}
                      preview={previews[bot.id]}
                      activeTasks={
                        (sessionsByParent[bot.id] ?? []).filter((session) =>
                          taskIsRunning(previews[session.id]),
                        ).length
                      }
                      draft={drafts[bot.id]}
                      story={stories[bot.id] ?? []}
                      statusUnseen={storySignature(stories[bot.id] ?? []) !== statusSeen[bot.id]}
                      unread={
                        // The open chat is read by definition; the seen effect
                        // persists the mark after paint, so never flash its badge.
                        bot.id === selectedId
                          ? 0
                          : unreadCount(seen[bot.id], previews[bot.id]?.message?.seq)
                      }
                      onSelect={() => {
                        setArea("bots");
                        if (bot.id === selectedId && chatFailed) {
                          setChatAttempt((count) => count + 1);
                        }
                        setSelectedId(bot.id);
                        setViews({ botId: bot.id, stageView: "chat" });
                        setAgentPanelOpen(false);
                        setNavigationOpen(false);
                        if (overlay && panelOpen) closeComputer();
                      }}
                      onOpenStatus={() => setStatusViewer(bot.id)}
                      dpRef={(element) => {
                        statusDp.current[bot.id] = element;
                      }}
                    />
                    <BotSessionList
                      parent={bot}
                      sessions={sessionsByParent[bot.id] ?? []}
                      selectedId={area === "bots" ? selectedId : undefined}
                      previews={previews}
                      onSelect={openConversation}
                    />
                  </Fragment>
                ))}
              </div>
            ) : null}
            {failed ? <p className="mt-2 text-sm text-danger">Something went wrong.</p> : null}
          </nav>
          <div className="side-private">
            <ConnectAppsButton
              busy={appRequest.current}
              onClick={() => {
                if (plan === null || sendRefused) onPlans();
                else setAppsOpen(true);
              }}
            />
          </div>
        </div>
        {!compact && !sidebarCollapsed ? (
          <SidebarResizeHandle
            width={sidebarWidth}
            onWidth={setSidebarWidth}
            onWidthCommit={storeSidebarWidth}
          />
        ) : null}
      </aside>
      {appsOpen ? (
        <ConnectApps
          bots={bots}
          selectedBotId={selectedId}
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
      ) : null}
      {resources ? (
        <AgentResources bots={bots} cards={workspaceCards} onClose={() => setResources(false)} />
      ) : null}
      {appConnection && active ? (
        <aside className="connect-app-notice" aria-label="App connection">
          <div
            className="connect-app-notice-copy"
            role={appConnection.phase === "failed" ? "alert" : "status"}
          >
            <strong>{COMPUTER_APPS.find((app) => app.id === appConnection.appId)?.name}</strong>
            <span>
              {appConnection.phase === "opening"
                ? "Opening on your computer…"
                : appConnection.phase === "ready"
                  ? "Sign in, then return control to your bot."
                  : "Couldn’t open the app. Your computer may still be starting."}
            </span>
            {appConnection.phase === "failed" ? (
              <button
                type="button"
                className="text-btn"
                onClick={() => void connectApp(appConnection.botId, appConnection.appId)}
              >
                Try again
              </button>
            ) : null}
            {appConnection.phase !== "opening" &&
            (selectedId !== appConnection.botId || !panelOpen || area !== "bots") ? (
              <button
                type="button"
                className="text-btn"
                onClick={() => {
                  setSelectedId(appConnection.botId);
                  setComputerSurface("own");
                  showComputer();
                }}
              >
                Open computer
              </button>
            ) : null}
          </div>
          <button
            type="button"
            className="icon-btn"
            aria-label="Dismiss app connection"
            onClick={() => setAppConnection(null)}
          >
            <svg viewBox="0 0 20 20" aria-hidden="true">
              <path d="m5 5 10 10M15 5 5 15" />
            </svg>
          </button>
        </aside>
      ) : null}
      {navigationOpen ? (
        <button
          type="button"
          className="workspace-nav-backdrop"
          aria-label="Close bot list"
          onClick={() => setNavigationOpen(false)}
        />
      ) : null}
      <div className="shell">
        <div
          className="workspace"
          data-computer-open={(area === "bots" && panelOpen) || undefined}
          data-computer-expanded={(area === "bots" && panelOpen && computerExpanded) || undefined}
          data-resizing={computerResizing || undefined}
          style={{ "--computer-share": `${computerShare}%` } as React.CSSProperties}
        >
          <section
            className="workspace-chat"
            aria-label="Agent chat"
            hidden={area !== "bots" || (panelOpen && (computerExpanded || overlay))}
            inert={area !== "bots" || (panelOpen && (computerExpanded || overlay))}
          >
            {selected ? (
              <header className="topbar">
                {selected ? (
                  <>
                    <div className="agent-heading">
                      <img src={botArt(selected)} alt="" />
                      <span className="agent-heading-copy">
                        <h2
                          aria-label={
                            selected.parentBotId
                              ? `${selectedParent?.name} / ${selected.name}`
                              : undefined
                          }
                        >
                          {selectedParent ? (
                            <BotSessionBreadcrumb
                              parent={selectedParent}
                              session={selected}
                              onParent={() => openConversation(selectedParent.id)}
                            />
                          ) : (
                            selected.name
                          )}
                        </h2>
                        <span>
                          {chatFailed
                            ? "Connection lost"
                            : !chat
                              ? "Connecting…"
                              : isRunActive(chat)
                                ? "Working…"
                                : botModelConnected(system, selected)
                                  ? "Ready"
                                  : "Not connected"}
                        </span>
                      </span>
                    </div>
                    <div className="bot-session-header-actions">
                      {selectedParent && stageView === "chat" ? (
                        <SubTaskButton busy={sessionCreating} onCreate={() => void createTask()} />
                      ) : null}
                      <fieldset
                        className="workspace-topbar-actions agent-menu-anchor"
                        aria-label="Bot actions"
                      >
                        <button
                          type="button"
                          className="icon-btn chat-options-button"
                          aria-label="Chat options"
                          title="Chat options"
                          aria-expanded={agentPanelOpen}
                          aria-controls={chatOptionsId}
                          onClick={() => setAgentPanelOpen((open) => !open)}
                        >
                          <svg viewBox="0 0 24 24" aria-hidden="true">
                            <circle cx="12" cy="5" r="1.5" />
                            <circle cx="12" cy="12" r="1.5" />
                            <circle cx="12" cy="19" r="1.5" />
                          </svg>
                        </button>
                        {agentPanelOpen ? (
                          <AgentPanel
                            id={chatOptionsId}
                            bot={selected}
                            chat={chat}
                            modelConnected={botModelConnected(system, selected)}
                            hostAvailable={hostAvailable}
                            localLabel={device.label}
                            onCall={() => setConnectionDialog("call")}
                            onSlack={() => setConnectionDialog("slack")}
                            onResources={() => {
                              setAgentPanelOpen(false);
                              setArea("mailbox");
                            }}
                            onComputer={showComputer}
                            onOpenLocalComputer={() => {
                              setComputerSurface("local");
                              setAgentPanelOpen(false);
                              showComputer();
                            }}
                            onAllowLocal={() => {
                              if (locked) onPlans();
                              else setLocalDialogOpen(true);
                            }}
                            onRevokeLocal={() => revokeLocal(selected.id)}
                            onScreenError={() => refreshComputer.current()}
                            onClose={() => setAgentPanelOpen(false)}
                          />
                        ) : null}
                      </fieldset>
                    </div>
                  </>
                ) : null}
              </header>
            ) : null}
            {selectedParent && sessionError?.parentId === selectedParent.id ? (
              <div className="sub-task-error" role="alert">
                <span>{sessionError.message}</span>
                <button
                  type="button"
                  className="text-btn"
                  disabled={sessionCreating}
                  onClick={() => void createTask()}
                >
                  Try again
                </button>
                <button
                  type="button"
                  className="text-btn"
                  aria-label="Dismiss sub task error"
                  onClick={() => setSessionError(null)}
                >
                  ×
                </button>
              </div>
            ) : null}
            <main className={selected ? "stage workspace-stage" : "stage dashboard-stage"}>
              {selected && stageView === "schedule" ? (
                <ScheduleView
                  key={selected.id}
                  bot={selected}
                  locked={locked}
                  onPlans={onPlans}
                  onCount={(count) => reportCount(selected.id, "schedules", count)}
                />
              ) : selected && stageView === "skills" ? (
                <SkillsView
                  key={selectedParent?.id ?? selected.id}
                  bot={selectedParent ?? selected}
                  locked={locked}
                  onPlans={onPlans}
                  onBack={() => showView("chat")}
                  onCount={(count) => {
                    const known = counts?.botId === selected.id ? counts.skills : null;
                    reportCount(selected.id, "skills", count);
                    // One more skill in use may be a new one, with its starter kit.
                    if (known !== null && count > known) refreshKitCounts(selected.id);
                  }}
                  onOpenView={(view) => {
                    refreshKitCounts(selected.id);
                    if (view === "spaces") setArea("spaces");
                    else showView(view);
                  }}
                />
              ) : selected ? (
                <>
                  <ChatWallpaper />
                  <div className="stage-main">
                    {chatFailed ? (
                      <div className="chat-load-error" role="alert">
                        <p>Couldn’t load this chat.</p>
                        <button
                          className="btn quiet"
                          type="button"
                          onClick={() => setChatAttempt((attempt) => attempt + 1)}
                        >
                          Try again
                        </button>
                      </div>
                    ) : chat && hasConversation(chat) ? (
                      <ChatThread bot={selected} chat={chat} />
                    ) : null}
                  </div>
                  <div className="chat-compose-dock">
                    {!chatFailed && (!chat || !hasConversation(chat)) ? (
                      <section className="chat-starters" aria-label="Conversation starters">
                        {[
                          {
                            label: "Think it through",
                            text: "Help me think through an idea. Start by asking what I have in mind.",
                            path: "M9 18h6m-5 3h4M8 14a6 6 0 1 1 8 0c-1 1-1 2-1 2H9s0-1-1-2Z",
                          },
                          {
                            label: "Make a plan",
                            text: "Help me turn a goal into a clear, practical plan.",
                            path: "M9 5h11M9 12h11M9 19h11M3 5h1M3 12h1M3 19h1",
                          },
                          {
                            label: "Explore a question",
                            text: "Help me explore a question from different perspectives.",
                            path: "m12 3 9 5-9 5-9-5 9-5Zm-9 10 9 5 9-5M3 17l9 5 9-5",
                          },
                        ].map((starter) => (
                          <button
                            type="button"
                            key={starter.label}
                            onClick={() => {
                              setDrafts((current) =>
                                current[selected.id]?.trim()
                                  ? current
                                  : { ...current, [selected.id]: starter.text },
                              );
                              document
                                .querySelector<HTMLTextAreaElement>(".message-composer-input")
                                ?.focus();
                            }}
                          >
                            <svg viewBox="0 0 24 24" aria-hidden="true">
                              <path d={starter.path} />
                            </svg>
                            <span>{starter.label}</span>
                          </button>
                        ))}
                      </section>
                    ) : null}
                    <MessageComposer
                      key={selected.id}
                      botName={selected.name}
                      value={drafts[selected.id] ?? ""}
                      onChange={(value) =>
                        setDrafts((current) => ({ ...current, [selected.id]: value }))
                      }
                      modelConnected={botModelConnected(system, selected)}
                      running={chat ? isRunActive(chat) : false}
                      disabled={!chat || chatFailed}
                      locked={locked}
                      planMismatch={planMismatch}
                      onPlans={onPlans}
                      onSend={send}
                      onStop={stop}
                      onVoiceSend={send}
                      reply={voiceReply}
                      onSkills={() => {
                        showView("skills");
                        setAgentPanelOpen(false);
                        if (overlay && panelOpen) closeComputer();
                      }}
                      onConnectApps={() => {
                        if (plan === null || sendRefused) onPlans();
                        else setAppsOpen(true);
                      }}
                    />
                  </div>
                </>
              ) : (
                <Dashboard
                  workspaceName={me.team?.name}
                  headingRef={overviewHeading}
                  bots={companionBots}
                  previews={previews}
                  loading={!listed}
                  failed={failed}
                  modelConnected={system?.modelConnected ?? false}
                  onOpenBot={(id) => {
                    setSelectedId(id);
                    setNavigationOpen(false);
                  }}
                  onCreateBot={newBot}
                />
              )}
            </main>
          </section>
          {spacesVisited ? (
            <section
              className="workspace-spaces"
              aria-label="Workspace spaces"
              hidden={area !== "spaces"}
              inert={area !== "spaces"}
            >
              <SpacesView changes={spaceChanges} />
            </section>
          ) : null}
          {area === "mailbox" ? <WorkspaceMailbox /> : null}
          {area === "settings" ? (
            <SettingsView me={me} onPlans={onPlans} onSignOut={onSignOut} />
          ) : null}
          {area === "team" ? <TeamView me={me} onChanged={onRefreshMe} /> : null}
          {area === "bots" && selected && panelOpen && !computerExpanded ? (
            <ComputerResizeHandle
              share={computerShare}
              onShare={setComputerShare}
              onShareCommit={storeShare}
              onResizing={setComputerResizing}
            />
          ) : null}
          {selected ? (
            <ComputerSidePanel
              key={selected.id}
              botId={selected.id}
              botName={selected.name}
              botAvatar={<img src={botArt(selected)} alt="" />}
              account={
                selectedParent ? (
                  <ComputerAccount
                    bot={selectedParent}
                    bots={bots}
                    model={workspaceCards}
                    onCards={() => setResources(true)}
                    onMailbox={() => setArea("mailbox")}
                  />
                ) : undefined
              }
              surface={localActive ? "local" : "own"}
              localAvailable={hostAvailable && localConnected}
              localLabel={device.label}
              onSurfaceChange={setComputerSurface}
              state={localActive ? (chat?.local.computer ?? null) : computerState}
              screenHint={localActive ? false : screenHint}
              progress={localActive ? null : (chat?.progress ?? null)}
              control={
                localActive
                  ? (chat?.local.control ?? OWNER_CONTROL)
                  : (chat?.control ?? BOT_CONTROL)
              }
              pointer={localActive ? (chat?.local.pointer ?? null) : (chat?.pointer ?? null)}
              open={active && area === "bots" && panelOpen}
              expanded={computerExpanded}
              onExpandedChange={setComputerExpanded}
              runActive={chat ? isRunActive(chat) : false}
              onClose={closeComputer}
              onStop={stop}
              locked={locked}
              planMismatch={planMismatch}
              onPlans={onPlans}
              onStart={() => (locked ? Promise.resolve() : startComputer(selected.id))}
              onTakeOver={() => {
                if (locked) return Promise.resolve();
                const generation = chatGeneration.current;
                const botId = selected.id;
                const surface: "own" | "local" = localActive ? "local" : "own";
                // Own stays surface-free on the wire (the server defaults to it).
                const target = localActive ? { botId, surface } : { botId };
                return rpc.computer.takeOver(target).then((result) => {
                  // A takeover landing after the panel closed or the chat
                  // moved on has no UI to return it: hand it straight back.
                  if (generation !== chatGeneration.current || !panelOpenRef.current) {
                    void rpc.computer
                      .returnControl(target)
                      .then(applyHandoff(botId, generation, surface))
                      .catch(() => {});
                    return;
                  }
                  applyHandoff(botId, generation, surface)(result);
                });
              }}
              onReturnControl={() => {
                const surface: "own" | "local" = localActive ? "local" : "own";
                const target = localActive
                  ? { botId: selected.id, surface }
                  : { botId: selected.id };
                return rpc.computer
                  .returnControl(target)
                  .then(applyHandoff(selected.id, chatGeneration.current, surface));
              }}
              onInput={(actions) =>
                locked
                  ? Promise.resolve()
                  : rpc.computer
                      .input(
                        localActive
                          ? { botId: selected.id, surface: "local", actions }
                          : { botId: selected.id, actions },
                      )
                      .then(() => undefined)
              }
              onScreenError={() => refreshComputer.current()}
            />
          ) : null}
        </div>
      </div>
      {selected ? (
        <WorkspaceConnectionDialog
          kind={connectionDialog}
          bot={selected}
          onClose={() => setConnectionDialog(null)}
        />
      ) : null}
      {selected ? (
        <LocalComputerDialog
          open={localDialogOpen}
          bot={selected}
          label={device.label}
          onAllow={() => {
            allowLocal(selected.id);
            setLocalDialogOpen(false);
          }}
          onClose={() => setLocalDialogOpen(false)}
        />
      ) : null}
      {statusBot ? (
        <BotStatusViewer
          bot={statusBot}
          items={stories[statusBot.id] ?? []}
          onStatus={() => refreshStatus(statusBot.id)}
          onClose={() => setStatusViewer(null)}
          returnFocus={() => statusDp.current[statusBot.id]?.focus()}
        />
      ) : null}
      {commandOpen && active ? (
        <CommandPalette commands={workspaceCommands} onClose={() => setCommandOpen(false)} />
      ) : null}
    </div>
  );
}

type SidebarResizeHandleProps = {
  /** The sidebar's inline size in pixels. */
  width: number;
  onWidth: (width: number) => void;
  /** A drag or key finished on this rendered width: safe to persist. */
  onWidthCommit: (width: number) => void;
};

/**
 * The sidebar's inline-end seam. Dragging or arrow keys change the sidebar's
 * width; a double-click restores the default. The sidebar box is the handle's
 * parent.
 */
function SidebarResizeHandle({ width, onWidth, onWidthCommit }: SidebarResizeHandleProps) {
  const dragging = useRef(false);
  const sidebarBox = (element: HTMLElement) =>
    (element.parentElement ?? element).getBoundingClientRect();
  return (
    // biome-ignore lint/a11y/useSemanticElements: a separator is the ARIA pattern for a splitter; no HTML element carries it
    <div
      className="sidebar-resize"
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize sidebar"
      aria-valuemin={SIDEBAR_WIDTH_MIN}
      aria-valuemax={SIDEBAR_WIDTH_MAX}
      aria-valuenow={width}
      tabIndex={0}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        dragging.current = true;
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        if (!dragging.current) return;
        onWidth(widthFromPointer(sidebarBox(event.currentTarget).left, event.clientX));
      }}
      onPointerUp={(event) => {
        if (!dragging.current) return;
        dragging.current = false;
        event.currentTarget.releasePointerCapture(event.pointerId);
        onWidthCommit(width);
      }}
      onDoubleClick={() => {
        onWidth(SIDEBAR_WIDTH_DEFAULT);
        onWidthCommit(SIDEBAR_WIDTH_DEFAULT);
      }}
      onKeyDown={(event) => {
        // The handle sits on the sidebar's inline-end edge: left shrinks it.
        const delta =
          event.key === "ArrowLeft"
            ? -SIDEBAR_WIDTH_STEP
            : event.key === "ArrowRight"
              ? SIDEBAR_WIDTH_STEP
              : 0;
        if (delta === 0) return;
        event.preventDefault();
        const next = clampSidebarWidth(width + delta);
        onWidth(next);
        onWidthCommit(next);
      }}
    />
  );
}
