import { randomUUID } from "node:crypto";
import type { ComputerEgress } from "@hush/adapters";
import { relayDesktopPasswordFor } from "@hush/adapters";
import type {
  BootProgress,
  ComputerAppId,
  ComputerState,
  ComputerStatus,
  EgressState,
  ModelOption,
  OpenMarketingItemComposerInput,
  SystemStatus,
  BotSkill as WireBotSkill,
  Page as WirePage,
  PageSummary as WirePageSummary,
  Schedule as WireSchedule,
  Space as WireSpace,
  Team as WireTeam,
} from "@hush/contracts";
import {
  appContract,
  archivedErrors,
  autopilotErrors,
  CMO_BROWSER_CHANNELS,
  computerMaintenanceErrors,
  isOpenableTarget,
  runActiveErrors,
  sendErrors,
  takeDownErrors,
} from "@hush/contracts";
import type {
  AgentCardProvider,
  AgentMailProvider,
  BillingProvider,
  Bot,
  BotEvents,
  BotLocks,
  BotSkill,
  CodingRunner,
  Computer,
  ComputerBoots,
  ComputerControl,
  ComputerProvider,
  ConnectionDeps,
  JobQueue,
  LiveRuns,
  LocalComputerGrant,
  Page,
  Repos,
  RunExecutor,
  SafeFetch,
  Schedule,
  SpaceWithCount,
  Team,
} from "@hush/core";
import {
  AppAnswerError,
  addSkill,
  allowAutopilot,
  approveMarketingItem,
  archiveBotSession,
  authenticate,
  autopilotView,
  BotArchivedError,
  BotNotFoundError,
  beginComputerSignIn,
  botComputerFor,
  ChannelInputError,
  ChannelMessageConflictError,
  ChannelNameConflictError,
  ChannelNotFoundError,
  CmoSetupError,
  ComputerSignInConflictError,
  ComputerSignInRequiredError,
  claimForRunNow,
  cmoKeyOf,
  computerOwnerLock,
  confirmBackup,
  createBot,
  createBotSession,
  createChannel,
  createPage,
  createRule,
  createSchedule,
  createSpace,
  createTeam,
  createTeamInvite,
  deletePage,
  deleteRule,
  deleteSchedule,
  deleteSpace,
  dismissMarketingItem,
  editMarketingItem,
  effectiveComputerControl,
  effectiveEgressGrant,
  egressGrantBotId,
  egressGrantState,
  ensureCmoStructures,
  ensureWorkspaceAssistant,
  finishComputerSignIn,
  followAccountEvents,
  getChannel,
  getChat,
  getEntitlement,
  getPage,
  getTeamDetails,
  introduceBot,
  isComputerGone,
  isEgressGrantActive,
  isLocalGrantActive,
  isSessionValid,
  joinTeam,
  LimitReachedError,
  leaveTeam,
  listAllPages,
  listBots,
  listChannelMessages,
  listChannels,
  listChatPreviews,
  listMarketingItems,
  listPages,
  listRules,
  listSchedules,
  listSkills,
  listSpaces,
  listTeams,
  localComputerFor,
  localGrantState,
  login,
  logout,
  MandateRefusedError,
  MarketingAnswerError,
  MarketingAutopilotConflictError,
  MarketingItemConflictError,
  MarketingItemNotFoundError,
  MarketingItemTransitionError,
  MarketingItemUrlError,
  marketingFeed,
  marketingItemComposer,
  marketingSpace,
  markMarketingItemPosted,
  markMarketingItemsStale,
  movePage,
  NoTeamError,
  onboard,
  PageConflictError,
  PageFixedError,
  PageMoveError,
  PageNotFoundError,
  pauseAutopilot,
  postNowMarketingItem,
  RunActiveError,
  removeSkill,
  removeTeamMember,
  renameBot,
  renameSpace,
  renameTeam,
  requireBot,
  requireComputerStart,
  requirePendingAppRequest,
  restoreBotSession,
  resumeAutopilot,
  retryBotTemplateSetup,
  retryMarketingItem,
  revokeTeamInvite,
  ScheduleNotFoundError,
  SendMismatchError,
  SIGN_IN_TOUCH_MS,
  SiteUrlError,
  SkillNotFoundError,
  SlotScheduleError,
  SpaceFixedError,
  SpaceNotFoundError,
  SubscriptionRequiredError,
  searchPages,
  sendChannelMessage,
  sendMessage,
  setAutopilot,
  setSkillEnabled,
  stopMarketingItem,
  subscribe,
  TakeDownError,
  TeamExistsError,
  TeamForbiddenError,
  TeamMemberExistsError,
  TeamNotFoundError,
  takeDownMarketingItem,
  touchComputerSignIn,
  toWireSubscription,
  turnOffAutopilot,
  unblockPlatform,
  updatePage,
  updateSchedule,
  wireBot,
  wireMarketingItem,
  wireMessage,
  wireRule,
  wireRun,
  withSharedComputerLock,
} from "@hush/core";
import type { Router } from "@orpc/server";
import { implement, ORPCError } from "@orpc/server";
import { accessCodeMatches } from "./access.js";
import { createAgentCardsRouter } from "./agent-cards-router.js";
import { createAgentMailRouter } from "./agent-mail-router.js";
import { createCodingRouter } from "./coding-router.js";
import { browserLaunchCommand, computerAppCommand } from "./computer-apps.js";
import { createConnectionsRouter } from "./connections-router.js";
import { createGatherRouter } from "./gather-router.js";
import type { GatherTurnConfig } from "./gather-turn.js";
import type { RateLimiter } from "./rate-limit.js";
import { createRateLimiter, LOGIN_LIMIT, ONBOARD_LIMIT } from "./rate-limit.js";
import { createSeoRouter } from "./seo-router.js";
import { watchSession } from "./session-watch.js";

/** How long a link login the API hands the owner's Mac stays good, in seconds. */
const EGRESS_LINK_TTL_S = 30 * 60;

export interface SessionCookies {
  readonly token: string | undefined;
  set(token: string, expiresAt: Date): void;
  clear(): void;
}

export interface RequestContext {
  cookies: SessionCookies;
  /**
   * The connecting socket's address, used only as a rate-limit key (HMAC'd,
   * never stored or logged). Undefined when there is no socket (tests).
   */
  clientAddress: string | undefined;
}

export interface SystemInfo {
  modelConnected: boolean;
  model: string | null;
  /** The models an owner may pick, default first; a send naming another is refused. */
  models: ModelOption[];
  computers: SystemStatus["computers"];
  /** Which providers this server can connect; empty offers no Connections. */
  connections: SystemStatus["connections"];
}

export interface RouterDeps {
  gatherTurn?: GatherTurnConfig | null;
  mailProvider?: AgentMailProvider | null;
  cardProvider?: AgentCardProvider | null;
  cardReturnUrl?: string | null;
  repos: Repos;
  now: () => Date;
  events: BotEvents;
  /** The replies in flight, handed to `chat.get` and to new stream subscribers. */
  liveRuns: LiveRuns;
  executor: RunExecutor;
  computers: ComputerProvider | null;
  /**
   * The machines' egress proxy, also the relay to owners' Macs; null when
   * their browsers use the sandbox's network. Its secret signs link logins.
   */
  egress?: ComputerEgress | null;
  /** The owner's own machine, additive to the Confidential one. */
  localComputers: ComputerProvider | null;
  /**
   * Shared with the run executor, so every boot of a machine is one boot,
   * whichever of its bots asked.
   */
  boots: ComputerBoots;
  control: ComputerControl;
  locks: BotLocks;
  system: SystemInfo;
  billing: BillingProvider;
  /** How often a long-lived stream re-checks its session. */
  sessionRecheckMs: number;
  /** Required to create an account when set; null leaves sign-up open. */
  accessCode?: string | null;
  /** Takes the deliveries an authorization or a retry queues; null leaves api items waiting. */
  jobs?: Pick<JobQueue, "enqueue"> | null;
  /** The connections hub; null when no provider is configured. */
  hub?: ConnectionDeps | null;
  codingRunner?: CodingRunner | null;
  /** Public-site verification uses the same SSRF-guarded transport as research. */
  fetch?: SafeFetch | null;
}

function wireTeam(team: Team): WireTeam {
  // The owner id never goes on the wire.
  return { id: team.id, name: team.name, createdAt: team.createdAt.toISOString() };
}

function wireSchedule(schedule: Schedule): WireSchedule {
  // The bot id never goes on the wire.
  return {
    id: schedule.id,
    instruction: schedule.instruction,
    days: schedule.days,
    time: schedule.time,
    timeZone: schedule.timeZone,
    enabled: schedule.enabled,
    nextRunAt: schedule.nextRunAt?.toISOString() ?? null,
    lastRunAt: schedule.lastRunAt?.toISOString() ?? null,
    lastOutcome: schedule.lastOutcome,
    useComputer: schedule.useComputer,
    freshStart: schedule.freshStart,
    effort: schedule.effort,
    ...(schedule.slot !== undefined ? { slot: schedule.slot } : {}),
    ...(schedule.model !== undefined ? { model: schedule.model } : {}),
    createdAt: schedule.createdAt.toISOString(),
    updatedAt: schedule.updatedAt.toISOString(),
  };
}

function wireSpace(space: SpaceWithCount): WireSpace {
  // The workspace id never goes on the wire.
  return {
    id: space.id,
    name: space.name,
    pageCount: space.pageCount,
    createdAt: space.createdAt.toISOString(),
    updatedAt: space.updatedAt.toISOString(),
  };
}

/**
 * A page without its body, for listings. The workspace id never goes on the
 * wire. A CMO Space's sections and fixed pages carry their role, derived
 * from the page's id.
 */
function wirePageSummary(page: Page): WirePageSummary {
  const role = cmoKeyOf(page);
  return {
    id: page.id,
    spaceId: page.spaceId,
    parentId: page.parentId,
    title: page.title,
    position: page.position,
    revision: page.revision,
    updatedBy: page.updatedBy,
    updatedAt: page.updatedAt.toISOString(),
    ...(role ? { role } : {}),
  };
}

function wirePage(page: Page): WirePage {
  return { ...wirePageSummary(page), body: page.body };
}

function wireBotSkill(skill: BotSkill): WireBotSkill {
  // The bot id never goes on the wire.
  return { skillId: skill.skillId, enabled: skill.enabled, addedAt: skill.createdAt.toISOString() };
}

function startingStatus(boot: { progress?: BootProgress } | undefined): ComputerStatus {
  return boot?.progress ? { state: "starting", progress: boot.progress } : { state: "starting" };
}

/** Maps service errors onto wire codes; everything else propagates. */
async function serviceCall<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    // Inaccessible resources read exactly like missing resources.
    if (
      error instanceof BotNotFoundError ||
      error instanceof ScheduleNotFoundError ||
      error instanceof SpaceNotFoundError ||
      error instanceof PageNotFoundError ||
      error instanceof SkillNotFoundError ||
      error instanceof TeamNotFoundError ||
      error instanceof ChannelNotFoundError ||
      error instanceof MarketingItemNotFoundError
    ) {
      throw new ORPCError("NOT_FOUND");
    }
    // The bot is working, or a retried nonce arrived with another payload: the
    // composer waits, or drops the nonce; neither answer repeats what was sent.
    if (error instanceof RunActiveError) {
      throw new ORPCError("RUN_ACTIVE", {
        status: 409,
        message: runActiveErrors.RUN_ACTIVE.message,
      });
    }
    if (error instanceof SendMismatchError) {
      throw new ORPCError("SEND_MISMATCH", {
        status: 409,
        message: sendErrors.SEND_MISMATCH.message,
      });
    }
    // A shelved task session takes no new work until restored.
    if (error instanceof BotArchivedError) {
      throw new ORPCError("ARCHIVED", { status: 409, message: archivedErrors.ARCHIVED.message });
    }
    // A stale card answer, page or item: someone saved since it was read,
    // or the item no longer stands where that receipt applies.
    if (
      error instanceof MarketingAnswerError ||
      error instanceof AppAnswerError ||
      error instanceof ComputerSignInConflictError ||
      error instanceof ComputerSignInRequiredError ||
      error instanceof PageConflictError ||
      error instanceof MarketingItemConflictError ||
      error instanceof MarketingItemTransitionError ||
      error instanceof TeamMemberExistsError ||
      error instanceof ChannelNameConflictError ||
      error instanceof ChannelMessageConflictError
    ) {
      throw new ORPCError("CONFLICT");
    }
    // The bot's autopilot settings moved on since the owner read them.
    if (error instanceof MarketingAutopilotConflictError) {
      throw new ORPCError("CONFLICT", { status: 409, message: autopilotErrors.CONFLICT.message });
    }
    // An account or a CMS that cannot carry a mandate: which one, or why, is never said.
    if (error instanceof MandateRefusedError) {
      throw new ORPCError("MANDATE_REFUSED", {
        status: 400,
        message: autopilotErrors.MANDATE_REFUSED.message,
      });
    }
    // Matches the contract's takeDownErrors: the reason's code alone, never the provider's words.
    if (error instanceof TakeDownError) {
      throw new ORPCError("TAKE_DOWN_FAILED", {
        status: 502,
        message: takeDownErrors.TAKE_DOWN_FAILED.message,
        data: { reason: error.reason },
      });
    }
    if (error instanceof NoTeamError) throw new ORPCError("PRECONDITION_FAILED");
    // A template's slot schedule, or the Space a CMO works in, is not the owner's to delete.
    if (
      error instanceof TeamForbiddenError ||
      error instanceof SlotScheduleError ||
      error instanceof SpaceFixedError
    ) {
      throw new ORPCError("FORBIDDEN");
    }
    // Invalid channel input or fixed page edits never echo submitted content.
    if (
      error instanceof PageMoveError ||
      error instanceof PageFixedError ||
      error instanceof ChannelInputError
    ) {
      throw new ORPCError("BAD_REQUEST");
    }
    // The link is never repeated: only that it is not the channel's.
    if (error instanceof MarketingItemUrlError) {
      throw new ORPCError("BAD_REQUEST", { message: "That link isn't on this channel." });
    }
    // The address is never repeated: only that the bot may not read it.
    if (error instanceof SiteUrlError) {
      throw new ORPCError("BAD_REQUEST", { message: "Use a public website address." });
    }
    if (error instanceof CmoSetupError) {
      throw new ORPCError("BAD_REQUEST", {
        message: "That setup choice is unavailable. Refresh and try again.",
      });
    }
    if (error instanceof LimitReachedError) {
      // Matches the contract's limitErrors; `limit` names the cap, never content.
      throw new ORPCError("LIMIT_REACHED", {
        status: 409,
        message: "Limit reached",
        data: { limit: error.limit },
      });
    }
    if (error instanceof SubscriptionRequiredError) {
      // Matches the contract's subscriptionErrors, so clients see it as defined.
      throw new ORPCError("SUBSCRIPTION_REQUIRED", {
        status: 402,
        message: "Subscription required",
        data: { reason: error.reason },
      });
    }
    throw error;
  }
}

/**
 * The Feed's own moves (Post, Edit): like serviceCall, except an item that
 * cannot make the move is the owner's refusal, not a stale read, so it says
 * so in fixed words. Nothing of the item, its body above all, is repeated.
 */
async function itemMove<T>(work: () => Promise<T>): Promise<T> {
  return serviceCall(async () => {
    try {
      return await work();
    } catch (error) {
      if (error instanceof MarketingItemTransitionError) {
        throw new ORPCError("BAD_REQUEST", { message: "That item can't change that way." });
      }
      throw error;
    }
  });
}

export function createRouter({
  repos,
  now,
  events,
  liveRuns,
  executor,
  computers,
  egress = null,
  localComputers,
  boots,
  control,
  locks,
  system,
  billing,
  sessionRecheckMs,
  mailProvider = null,
  cardProvider = null,
  cardReturnUrl = null,
  accessCode = null,
  jobs = null,
  hub = null,
  codingRunner = null,
  fetch = null,
  gatherTurn = null,
}: RouterDeps): Router<typeof appContract, RequestContext> {
  const services = { repos, now };
  const limits: Record<"onboard" | "login", RateLimiter> = {
    onboard: createRateLimiter(ONBOARD_LIMIT, () => now().getTime()),
    login: createRateLimiter(LOGIN_LIMIT, () => now().getTime()),
  };
  const throttle = (limiter: RateLimiter, context: RequestContext): void => {
    if (!limiter.take(context.clientAddress)) throw new ORPCError("TOO_MANY_REQUESTS");
  };
  // The queue rides along so an authorized api item is queued for delivery as it is recorded.
  const chat = { repos, events, now, locks, liveRuns, jobs };
  /**
   * What autopilot and the Going out moves need beyond a chat: the hub, so
   * Allow can check a destination and Take down can reach the provider. Null
   * when no provider is configured; then nothing is allowed or taken down.
   */
  const ledger = { ...chat, connections: hub };
  /** A model an owner names must be one on offer; refused before anything is stored, never repeated. */
  const requireOfferedModel = (model: string | null | undefined): void => {
    if (typeof model !== "string") return;
    if (!system.models.some((offered) => offered.id === model)) {
      throw new ORPCError("BAD_REQUEST", { message: "That model isn't available." });
    }
  };
  /**
   * A saved page of a template Space outdates the open items drafted from an
   * earlier revision of it; given the title it had before the save, a
   * proposal named after it takes the new one. The save stands either way:
   * the ledger catches up on the next write.
   */
  const outdateItemsFrom = async (
    userId: string,
    page: Page,
    previousTitle: string | undefined,
  ): Promise<void> => {
    const bots = await repos.bots.listByUserId(userId).catch(() => []);
    for (const bot of bots) {
      if (bot.templateSpaceId !== page.spaceId) continue;
      await markMarketingItemsStale(chat, bot.id, page, previousTitle).catch(() => {});
    }
  };
  /** Last owner input per owner this process has forwarded to the hold; keeps hover batches off the repository. */
  const signInTouches = new Map<string, { id: string; at: number }>();
  /** The owner's own machine for a bot, or null when the host is off or there is no active grant. */
  const localComputerForBot = async (botId: string): Promise<Computer | null> => {
    const grant = await repos.localGrants.findByBot(botId).catch(() => null);
    return localComputerFor(localComputers, isLocalGrantActive(grant));
  };
  /** The local surface's status: unavailable without host/grant, else the daemon's own state. */
  const localStatus = async (grant: LocalComputerGrant | null): Promise<ComputerStatus> => {
    const computer = localComputerFor(localComputers, isLocalGrantActive(grant));
    if (!computer) return { state: "unavailable" };
    try {
      return { state: await computer.status() };
    } catch {
      return { state: "error" };
    }
  };
  /**
   * The state of the machine the bot's screen is on. A boot in flight, whichever
   * bot on the machine began it, answers without asking the provider. A
   * provider still booting with nothing in flight here (e.g. after a restart)
   * has its boot carried on, so its end is announced like any other.
   */
  const computerStatus = async (bot: Bot): Promise<ComputerStatus> => {
    const target = botComputerFor(computers, bot);
    if (!target) return { state: "unavailable" };
    const booting = boots.inFlight(bot.id, target.machineId);
    if (booting) return startingStatus(booting);
    let state: ComputerState;
    try {
      state = await target.computer.status();
    } catch {
      return { state: "error" };
    }
    if (state === "running") {
      boots.touch(bot.id, target);
      return { state };
    }
    if (state === "starting") {
      void requireComputerStart(services, bot.userId, bot.id)
        .then(() => boots.start(bot.id, target))
        .catch(() => {});
    }
    // That boot, or one that began while the provider answered, knows better.
    const booted = boots.inFlight(bot.id, target.machineId);
    return booted ? startingStatus(booted) : { state };
  };
  /**
   * Bots boot their computer as they are created. A bot whose machine another
   * of the owner's bots already runs just joins it. A boot failure never fails
   * the create.
   */
  const autoStart = (bot: Bot): void => {
    const target = botComputerFor(computers, bot);
    if (!target) return;
    // Starts in the background after a fresh entitlement check. Boot failures are
    // announced on the event stream; a computer the provider cannot address stays off.
    void requireComputerStart(services, bot.userId, bot.id)
      .then(() => boots.start(bot.id, target))
      .catch(() => {});
  };
  /**
   * The owner's one shared machine, reached through one of their bots (a root
   * bot when they have one) and named with every bot on it.
   */
  const ownerMachine = async (userId: string) => {
    const bots = await repos.bots.listByUserId(userId);
    const bot = bots.find((each) => !each.parentBotId) ?? bots[0];
    const target = bot ? botComputerFor(computers, bot) : null;
    if (!bot || !target) throw new ORPCError("NOT_FOUND");
    return { bot, bots, target };
  };
  /**
   * Settings → Bots' computer: restart its desktop, sign out of every site,
   * or reset it to a fresh machine. The boot a restart or sign-out needs, and
   * the fresh boot after a reset, run outside the owner key. Its exclusive
   * side, which drains every bot's computer work and bars new work, holds
   * only the refusals, the one short step and the hand-back of every screen.
   */
  const maintain = async (userId: string, kind: "restart" | "signOut" | "reset") => {
    const refused = (code: keyof typeof computerMaintenanceErrors) =>
      new ORPCError(code, computerMaintenanceErrors[code]);
    const { bot, bots, target } = await ownerMachine(userId);
    await serviceCall(() => requireComputerStart(services, userId, bot.id));
    const boot = async () => {
      try {
        await boots.start(bot.id, target);
      } catch {
        // The failure already reached the event stream as a computer.status error.
        throw new ORPCError("INTERNAL_SERVER_ERROR");
      }
    };
    if (kind !== "reset") await boot();
    // A boot already in flight is waited out here, not under the key; a reset
    // needs no running machine, so that boot's failure is nobody's.
    else if (boots.inFlight(bot.id, target.machineId)) {
      await boots.start(bot.id, target).catch(() => {});
    }
    const ids = bots.map((each) => each.id);
    await locks.withLock(computerOwnerLock(userId), async () => {
      if (await repos.computerSignIns.findByUserId(userId)) {
        throw refused("PRIVATE_SIGN_IN");
      }
      // A screen the owner holds, or a bot waiting for them, is handed back
      // below; refusing first keeps a pending request from reading as answered.
      for (const id of ids) {
        const { holder, request } = control.snapshot(id, "own");
        if (holder === "owner" || request !== null) throw refused("DESKTOP_IN_USE");
      }
      if (kind === "reset") {
        for (const id of ids) {
          if (await repos.runs.findActiveByBot(id)) throw refused("COMPUTER_BUSY");
        }
      }
      try {
        if (kind === "restart") {
          await boots.restart(ids, target);
        } else if (kind === "reset") {
          await boots.destroy(ids, target);
        } else {
          if (!target.computer.signOut) throw new Error("This computer cannot sign out.");
          await target.computer.signOut();
          boots.touch(bot.id, target);
        }
      } catch (error) {
        // No provider output enters responses, events or logs.
        throw new ORPCError(isComputerGone(error) ? "CONFLICT" : "INTERNAL_SERVER_ERROR");
      }
      // Every bot looks again before it acts. A request a bot raised during
      // the step (asking takes no key) is the owner's to answer, not this
      // hand-back's: resetting it would read as the owner having stepped in.
      for (const id of ids) {
        const { holder, request } = control.snapshot(id, "own");
        if (holder === "owner" || request !== null) continue;
        await control.reset(id, "own");
      }
    });
    if (kind === "reset") await boot();
    return { status: { state: "running" as const } };
  };
  /** Shared secure launch path; a contextual request re-resolves its server-owned app each time. */
  const openBrowserApp = async (
    token: string,
    userId: string,
    botId: string,
    resolveApp: () => Promise<ComputerAppId>,
    requestBlockId?: string,
  ) => {
    const authorized = async () => {
      if (!(await isSessionValid(services, token))) throw new ORPCError("UNAUTHORIZED");
      const bot = await serviceCall(() => requireComputerStart(services, userId, botId));
      return { bot, appId: await resolveApp() };
    };
    const initial = await authorized();
    const target = botComputerFor(computers, initial.bot);
    if (!target) throw new ORPCError("NOT_FOUND");
    try {
      await boots.start(botId, target);
    } catch {
      throw new ORPCError("INTERNAL_SERVER_ERROR");
    }
    // Slow boot never holds the bot lock. Once ready, an answer or newer message
    // cannot race the final validation, takeover and browser launch.
    return locks.withLock(botId, async () => {
      const check = async () => {
        const current = await authorized();
        if (current.appId !== initial.appId) throw new ORPCError("CONFLICT");
      };
      await check();
      await serviceCall(() =>
        beginComputerSignIn(
          { repos, locks, control, now },
          { userId, botId, appId: initial.appId, requestBlockId },
          async () => {
            // The shared owner lock drains earlier computer work before this
            // launch. Every bot remains blocked until this exact hold is ended.
            await check();
            try {
              const result = await target.computer.exec(computerAppCommand(initial.appId), {
                timeoutMs: 5_000,
              });
              if (result.exitCode !== 0) throw new Error("Browser did not open");
            } catch (error) {
              // An uncertain launch must preserve privacy. No provider output
              // enters responses, events or logs.
              throw new ORPCError(isComputerGone(error) ? "CONFLICT" : "INTERNAL_SERVER_ERROR");
            }
            boots.touch(botId, target);
          },
        ),
      );
      return {
        status: { state: "running" as const },
        control: await effectiveComputerControl({ repos, control }, { userId, botId }),
      };
    });
  };
  /**
   * The Feed's "Open on the bot computer": the owner takes the bot's own
   * screen and a waiting handoff item's composer page, built from the ledger
   * row alone, opens on it. No sign-in hold: nothing secret is typed, and the
   * plain takeover already keeps the bot's tools off the screen.
   */
  const openPostComposer = async (
    token: string,
    userId: string,
    input: OpenMarketingItemComposerInput,
  ) => {
    const authorized = async () => {
      if (!(await isSessionValid(services, token))) throw new ORPCError("UNAUTHORIZED");
      const bot = await serviceCall(() => requireComputerStart(services, userId, input.botId));
      const url = await itemMove(() => marketingItemComposer(chat, { ...input, userId }));
      return { bot, url };
    };
    const initial = await authorized();
    const target = botComputerFor(computers, initial.bot);
    if (!target) throw new ORPCError("NOT_FOUND");
    try {
      await boots.start(input.botId, target);
    } catch {
      throw new ORPCError("INTERNAL_SERVER_ERROR");
    }
    // Slow boot never holds the bot lock. Once ready, an answer or newer
    // message cannot race the final validation, takeover and launch.
    return locks.withLock(input.botId, () =>
      locks.withLock(computerOwnerLock(userId), async () => {
        // Exclusive: every bot's in-flight computer action has landed before
        // the composer opens, and none starts until it has (as maintain does).
        const check = async () => {
          if ((await authorized()).url !== initial.url) throw new ORPCError("CONFLICT");
        };
        await check();
        if (await repos.computerSignIns.findByUserId(userId)) {
          throw new ORPCError("BAD_REQUEST", { message: "Finish private sign-in first." });
        }
        if ((await computerStatus(initial.bot)).state !== "running")
          throw new ORPCError("CONFLICT");
        const controlState = await control.takeOver(input.botId, "own");
        await check();
        try {
          const result = await target.computer.exec(
            browserLaunchCommand(initial.url, isOpenableTarget),
            { timeoutMs: 5_000 },
          );
          if (result.exitCode !== 0) throw new Error("Browser did not open");
        } catch (error) {
          // An uncertain launch must preserve privacy. No provider output
          // enters responses, events or logs. The owner keeps the screen.
          throw new ORPCError(isComputerGone(error) ? "CONFLICT" : "INTERNAL_SERVER_ERROR");
        }
        boots.touch(input.botId, target);
        return { status: { state: "running" as const }, control: controlState };
      }),
    );
  };
  /** The bot whose grant decides this bot's egress: itself, or a task session's parent. */
  const egressRootOf = (userId: string, bot: Bot): Promise<Bot> =>
    bot.parentBotId
      ? serviceCall(() => requireBot(chat, userId, egressGrantBotId(bot)))
      : Promise.resolve(bot);
  /**
   * Hands the owner's clients the stored choice, then hands the running machine its
   * routes. Announcing consent first lets the Mac connect its link while the
   * machine refreshes. A machine that misses the routes must apply them before
   * its next request; the state event describes consent, not link readiness.
   */
  const syncEgress = async (root: Bot, state: EgressState): Promise<EgressState> => {
    const workspace = state.scope === "workspace";
    const affected = (await repos.bots.listByUserId(root.userId)).filter(
      (each) => workspace || each.id === root.id || each.parentBotId === root.id,
    );
    for (const each of affected) {
      await events.append(each.id, (seq) => ({ type: "computer.egress", seq, egress: state }));
    }
    let refreshFailed = false;
    await botComputerFor(computers, root)
      ?.computer.refreshEgress?.()
      .catch(() => {
        refreshFailed = true;
      });
    // Consent stays authoritative when the machine is unreachable. Its next
    // request must apply these routes; the caller must not mistake this for
    // a successful connection switch.
    if (workspace && refreshFailed) throw new ORPCError("INTERNAL_SERVER_ERROR");
    return state;
  };
  const changeEgress = (root: Bot, change: () => Promise<void>): Promise<EgressState> =>
    locks.withLock(`egress:${root.userId}`, async () => {
      await change();
      return syncEgress(root, egressGrantState(await effectiveEgressGrant(repos, root)));
    });
  const os = implement(appContract).$context<RequestContext>();
  const authed = os.use(async ({ context, next }) => {
    const token = context.cookies.token;
    if (!token) throw new ORPCError("UNAUTHORIZED");
    const session = await authenticate(services, token);
    if (!session) {
      // A stale cookie is dropped so the browser stops presenting it.
      context.cookies.clear();
      throw new ORPCError("UNAUTHORIZED");
    }
    if (session.renewed) context.cookies.set(token, session.expiresAt);
    return next({ context: { user: session.user, token } });
  });
  const hubRouter = createConnectionsRouter({ repos, now, locks, hub });
  return os.router({
    gather: createGatherRouter({ repos, now, chat, executor, turn: gatherTurn }),
    agentMail: createAgentMailRouter({ repos, now, mailProvider }),
    agentCards: createAgentCardsRouter({ repos, now, cardProvider, returnUrl: cardReturnUrl }),
    connections: hubRouter.connections,
    grants: hubRouter.grants,
    coding: createCodingRouter({
      repos,
      now,
      locks,
      connections: hub,
      runner: codingRunner,
      ...(jobs ? { queue: jobs } : {}),
      onChanged: async (botId, taskId, version) => {
        await events.append(botId, (seq) => ({ type: "coding.changed", seq, taskId, version }));
      },
    }),
    seo: createSeoRouter({ repos, now, locks, hub, fetch }),
    health: {
      ping: os.health.ping.handler(async () => ({ ok: true })),
    },
    auth: {
      onboard: os.auth.onboard.handler(async ({ context, input }) => {
        // Throttled first, so wrong codes count against the same limit.
        throttle(limits.onboard, context);
        if (accessCode !== null && !accessCodeMatches(accessCode, input?.accessCode)) {
          throw new ORPCError("FORBIDDEN");
        }
        const created = await onboard(services, { revokeToken: context.cookies.token });
        context.cookies.set(created.session.token, created.session.expiresAt);
        // The only response that ever carries the account number.
        return { accountNumber: created.accountNumber };
      }),
      login: os.auth.login.handler(async ({ context, input }) => {
        throttle(limits.login, context);
        // Null on malformed or unknown numbers; both fail alike, and the
        // presented session survives a failed attempt.
        const session = await login(services, input.accountNumber, {
          revokeToken: context.cookies.token,
        });
        if (!session) throw new ORPCError("UNAUTHORIZED");
        context.cookies.set(session.token, session.expiresAt);
        return { ok: true as const };
      }),
      logout: os.auth.logout.handler(async ({ context }) => {
        if (context.cookies.token) await logout(services, context.cookies.token);
        context.cookies.clear();
        return { ok: true as const };
      }),
      me: authed.auth.me.handler(async ({ context }) => {
        const at = now();
        const { team, subscription } = await getEntitlement(services, context.user.id, at);
        return {
          userId: context.user.id,
          createdAt: context.user.createdAt.toISOString(),
          backupConfirmed: context.user.backupConfirmedAt !== null,
          team: team ? wireTeam(team) : null,
          subscription: subscription ? toWireSubscription(subscription, at) : null,
        };
      }),
      confirmBackup: authed.auth.confirmBackup.handler(async ({ context }) => {
        await confirmBackup(services, context.user.id);
        return { ok: true as const };
      }),
    },
    teams: {
      list: authed.teams.list.handler(async ({ context }) => ({
        teams: await serviceCall(() => listTeams(services, context.user.id)),
      })),
      get: authed.teams.get.handler(async ({ context, input }) =>
        serviceCall(() => getTeamDetails(services, { ...input, userId: context.user.id })),
      ),
      rename: authed.teams.rename.handler(async ({ context, input }) => ({
        team: await serviceCall(() => renameTeam(services, { ...input, userId: context.user.id })),
      })),
      createInvite: authed.teams.createInvite.handler(async ({ context, input }) =>
        serviceCall(() => createTeamInvite(services, { ...input, userId: context.user.id })),
      ),
      revokeInvite: authed.teams.revokeInvite.handler(async ({ context, input }) => {
        await serviceCall(() => revokeTeamInvite(services, { ...input, userId: context.user.id }));
        return { ok: true as const };
      }),
      join: authed.teams.join.handler(async ({ context, input }) => ({
        team: await serviceCall(() => joinTeam(services, { ...input, userId: context.user.id })),
      })),
      removeMember: authed.teams.removeMember.handler(async ({ context, input }) => {
        await serviceCall(() => removeTeamMember(services, { ...input, userId: context.user.id }));
        return { ok: true as const };
      }),
      leave: authed.teams.leave.handler(async ({ context, input }) => {
        await serviceCall(() => leaveTeam(services, { ...input, userId: context.user.id }));
        return { ok: true as const };
      }),
      create: authed.teams.create.handler(async ({ context, input }) => {
        try {
          const team = await createTeam(services, { ownerId: context.user.id, name: input.name });
          return { team: wireTeam(team) };
        } catch (error) {
          if (error instanceof TeamExistsError) throw new ORPCError("CONFLICT");
          throw error;
        }
      }),
    },
    channels: {
      list: authed.channels.list.handler(({ context, input }) =>
        serviceCall(() => listChannels(services, { ...input, userId: context.user.id })),
      ),
      create: authed.channels.create.handler(async ({ context, input }) => ({
        channel: await serviceCall(() =>
          createChannel(services, { ...input, userId: context.user.id }),
        ),
      })),
      get: authed.channels.get.handler(({ context, input }) =>
        serviceCall(() => getChannel(services, { ...input, userId: context.user.id })),
      ),
      messages: authed.channels.messages.handler(async ({ context, input }) => ({
        messages: await serviceCall(() =>
          listChannelMessages(services, { ...input, userId: context.user.id }),
        ),
      })),
      send: authed.channels.send.handler(async ({ context, input }) => ({
        message: await serviceCall(() =>
          sendChannelMessage(services, { ...input, userId: context.user.id }),
        ),
      })),
    },
    billing: {
      subscribe: authed.billing.subscribe.handler(async ({ context, input }) => {
        try {
          const result = await subscribe(
            { repos, now, billing },
            { userId: context.user.id, planId: input.planId, term: input.term },
          );
          return {
            subscription: result.subscription
              ? toWireSubscription(result.subscription, now())
              : null,
            checkout: result.checkout,
          };
        } catch (error) {
          if (error instanceof NoTeamError) throw new ORPCError("PRECONDITION_FAILED");
          throw error;
        }
      }),
    },
    bots: {
      list: authed.bots.list.handler(async ({ context }) => ({
        bots: (await listBots(services, context.user.id)).map(wireBot),
      })),
      workspaceAssistant: authed.bots.workspaceAssistant.handler(async ({ context }) => {
        const bot = await serviceCall(() =>
          ensureWorkspaceAssistant({ ...services, locks }, context.user.id),
        );
        events.publishBot(bot);
        return { bot: wireBot(bot) };
      }),
      create: authed.bots.create.handler(async ({ context, input }) => {
        const bot = await serviceCall(() =>
          createBot({ ...services, locks }, { ...input, userId: context.user.id }),
        );
        // The bot's introduction, stored now so its new chat opens on it. A
        // courtesy: the bot works without it, and failing the create here
        // would only send the owner to make a second bot.
        if (input.introduce ?? !!bot.templateId) await introduceBot(chat, bot).catch(() => null);
        // Announced before its computer boots, so the boot's events find it known.
        events.publishBot(bot);
        autoStart(bot);
        return { bot: wireBot(bot) };
      }),
      retryTemplateSetup: authed.bots.retryTemplateSetup.handler(async ({ context, input }) => {
        const bot = await serviceCall(() =>
          retryBotTemplateSetup(
            { ...services, locks },
            {
              userId: context.user.id,
              botId: input.botId,
            },
          ),
        );
        await introduceBot(chat, bot).catch(() => null);
        events.publishBot(bot);
        return { bot: wireBot(bot) };
      }),
      createSession: authed.bots.createSession.handler(async ({ context, input }) => {
        const bot = await serviceCall(() =>
          createBotSession({ ...services, locks }, { ...input, userId: context.user.id }),
        );
        events.publishBot(bot);
        // A task session shares its parent's machine: its first tool call or status read joins any boot in flight.
        return { bot: wireBot(bot) };
      }),
      archive: authed.bots.archive.handler(async ({ context, input }) => {
        const bot = await serviceCall(() =>
          archiveBotSession({ ...services, locks }, { ...input, userId: context.user.id }),
        );
        events.publishBot(bot);
        return { bot: wireBot(bot) };
      }),
      restore: authed.bots.restore.handler(async ({ context, input }) => {
        const bot = await serviceCall(() =>
          restoreBotSession({ ...services, locks }, { ...input, userId: context.user.id }),
        );
        events.publishBot(bot);
        return { bot: wireBot(bot) };
      }),
      rename: authed.bots.rename.handler(async ({ context, input }) => {
        const bot = await serviceCall(() =>
          renameBot(services, { ...input, userId: context.user.id }),
        );
        events.publishBot(bot);
        return { bot: wireBot(bot) };
      }),
    },
    chat: {
      previews: authed.chat.previews.handler(async ({ context }) => ({
        previews: await Promise.all(
          (await listChatPreviews(chat, context.user.id)).map(async (preview) => ({
            botId: preview.botId,
            message: preview.message ? wireMessage(preview.message) : null,
            ...(preview.seq !== undefined ? { seq: preview.seq } : {}),
            run: preview.run ? wireRun(preview.run) : null,
            control: await effectiveComputerControl(
              { repos, control },
              { userId: context.user.id, botId: preview.botId },
            ),
          })),
        ),
      })),
      get: authed.chat.get.handler(async ({ context, input }) => {
        const snapshot = await serviceCall(() =>
          getChat(chat, { userId: context.user.id, botId: input.botId }),
        );
        if (snapshot.recoveredRunId)
          executor.start(snapshot.recoveredRunId, {
            questions: input.questions === true,
            marketingCards: input.marketingCards === true,
            appRequests: input.appRequests === true,
          });
        return {
          messages: snapshot.messages.map(wireMessage),
          cursor: snapshot.cursor,
          run: snapshot.run ? wireRun(snapshot.run) : null,
          live: snapshot.live,
        };
      }),
      send: authed.chat.send.handler(async ({ context, input }) => {
        const offered =
          input.model === undefined || system.models.some((model) => model.id === input.model);
        // Refused before anything is stored, never repeating the model: a model no longer offered
        // refuses a new message only. A retry of one the server already holds (its model retired
        // since) replays it, so its words never come back to the owner as a second assignment.
        if (!offered) {
          await serviceCall(() => requireBot(chat, context.user.id, input.botId));
          if (!(await repos.messages.findByClientNonce(input.botId, input.clientNonce)))
            throw new ORPCError("BAD_REQUEST", { message: "That model isn't available." });
        }
        const { runId, messageId, replayed, bot } = await serviceCall(() =>
          sendMessage(chat, {
            userId: context.user.id,
            botId: input.botId,
            text: input.text,
            clientNonce: input.clientNonce,
            // The website the owner hands their CMO: stored as a site block, never as prose.
            ...(input.site !== undefined ? { site: input.site } : {}),
            ...(input.setupIntent !== undefined ? { setupIntent: input.setupIntent } : {}),
            ...(input.answering ? { answering: input.answering } : {}),
            ...(input.marketingAnswer ? { marketingAnswer: input.marketingAnswer } : {}),
            ...(input.appAnswer ? { appAnswer: input.appAnswer } : {}),
          }),
        );
        // Unconditional: start() ignores a run this process already drives and claims
        // only queued runs, so a replay whose run finished or is running is a no-op, while one
        // whose driver never claimed it, or died, gets a driver.
        executor.start(runId, {
          questions: input.questions === true,
          marketingCards: input.marketingCards === true,
          appRequests: input.appRequests === true,
          ...(input.model !== undefined && offered ? { model: input.model } : {}),
          ...(input.effort !== undefined ? { effort: input.effort } : {}),
          autoApprove: input.autoApprove === true,
        });
        // A sub task's first message names it; every open client hears.
        if (bot) events.publishBot(bot);
        return { runId, messageId, replayed, ...(bot ? { bot: wireBot(bot) } : {}) };
      }),
      stop: authed.chat.stop.handler(async ({ context, input }) => {
        await serviceCall(() => requireBot(chat, context.user.id, input.botId));
        const result = await executor.stop(input.botId);
        return {
          ok: true as const,
          state: result.state,
          ...(result.runId ? { runId: result.runId } : {}),
        };
      }),
    },
    events: {
      subscribe: authed.events.subscribe.handler(async function* ({ context, input, signal }) {
        // The fetch adapter aborts this signal when the client disconnects; a
        // session that ends meanwhile (logout, expiry) ends the stream too.
        const watch = watchSession(
          signal ?? new AbortController().signal,
          () => isSessionValid(services, context.token),
          sessionRecheckMs,
        );
        try {
          yield* followAccountEvents(
            events,
            liveRuns,
            repos,
            context.user.id,
            input.cursors,
            watch.signal,
          );
        } finally {
          watch.stop();
        }
        if (watch.revoked()) throw new ORPCError("UNAUTHORIZED");
      }),
    },
    computer: {
      status: authed.computer.status.handler(async ({ context, input }) => {
        const bot = await serviceCall(() => requireBot(chat, context.user.id, input.botId));
        if (input.surface === "local") {
          const grant = await repos.localGrants.findByBot(bot.id).catch(() => null);
          return {
            status: await localStatus(grant),
            control: await effectiveComputerControl(
              { repos, control },
              { userId: context.user.id, botId: bot.id, surface: "local" },
            ),
            grant: localGrantState(grant),
          };
        }
        const status = await computerStatus(bot);
        // Only an authoritatively stopped desktop loses its holder; transient
        // "starting"/"error" probes never revoke an owner's hold.
        if (status.state === "off") await control.reset(input.botId, "own");
        const grant = await effectiveEgressGrant(repos, bot);
        return {
          status,
          control: await effectiveComputerControl(
            { repos, control },
            { userId: context.user.id, botId: bot.id },
          ),
          egress: egressGrantState(grant),
        };
      }),
      start: authed.computer.start.handler(async ({ context, input }) => {
        // Ownership, then the plan, before anything boots on either surface.
        const bot = await serviceCall(() =>
          requireComputerStart(services, context.user.id, input.botId),
        );
        if (input.surface === "local") {
          // The owner's machine is never booted; "start" just checks it answers.
          const computer = await localComputerForBot(bot.id);
          if (!computer) throw new ORPCError("NOT_FOUND");
          try {
            await computer.ensureRunning();
          } catch {
            throw new ORPCError("INTERNAL_SERVER_ERROR");
          }
          return { status: { state: "running" as const } };
        }
        const target = botComputerFor(computers, bot);
        if (!target) throw new ORPCError("NOT_FOUND");
        // A double-click, second tab, auto-start, run or another bot on the
        // same machine joins the boot already in flight; the bot lock stays
        // free so send/stop/claim never queue behind a boot.
        try {
          await boots.start(bot.id, target);
        } catch {
          // The failure already reached the event stream as a computer.status error.
          throw new ORPCError("INTERNAL_SERVER_ERROR");
        }
        // A boot resolves only once the computer accepts commands.
        return { status: { state: "running" as const } };
      }),
      openApp: authed.computer.openApp.handler(({ context, input }) =>
        openBrowserApp(context.token, context.user.id, input.botId, async () => input.appId),
      ),
      openRequestedApp: authed.computer.openRequestedApp.handler(({ context, input }) =>
        openBrowserApp(
          context.token,
          context.user.id,
          input.botId,
          async () =>
            (
              await serviceCall(() =>
                requirePendingAppRequest(chat, context.user.id, input.botId, input.blockId),
              )
            ).appId,
          input.blockId,
        ),
      ),
      openPost: authed.computer.openPost.handler(({ context, input }) =>
        openPostComposer(context.token, context.user.id, input),
      ),
      takeOver: authed.computer.takeOver.handler(async ({ context, input }) => {
        const bot = await serviceCall(() => requireBot(chat, context.user.id, input.botId));
        return withSharedComputerLock(locks, context.user.id, async () => {
          const state = await effectiveComputerControl(
            { repos, control },
            { userId: context.user.id, botId: bot.id, surface: input.surface },
          );
          // A private hold cannot be transferred to a different screen or bot.
          if (state.signIn) return { control: state };
          if (input.surface === "local") {
            if (!(await localComputerForBot(bot.id))) throw new ORPCError("NOT_FOUND");
            return { control: await control.takeOver(input.botId, "local") };
          }
          if (!botComputerFor(computers, bot)) throw new ORPCError("NOT_FOUND");
          if ((await computerStatus(bot)).state !== "running") throw new ORPCError("CONFLICT");
          return { control: await control.takeOver(input.botId, "own") };
        });
      }),
      returnControl: authed.computer.returnControl.handler(async ({ context, input }) => {
        const bot = await serviceCall(() => requireBot(chat, context.user.id, input.botId));
        return withSharedComputerLock(locks, context.user.id, async () => {
          if (await repos.computerSignIns.findByUserId(context.user.id)) {
            throw new ORPCError("CONFLICT");
          }
          if (input.surface === "local" && !(await localComputerForBot(bot.id))) {
            throw new ORPCError("NOT_FOUND");
          }
          return { control: await control.returnControl(input.botId, input.surface) };
        });
      }),
      finishSignIn: authed.computer.finishSignIn.handler(async ({ context, input }) => {
        // The hold names the app; once the owner is done there, the CMO's
        // journal no longer skips that platform.
        const hold = await repos.computerSignIns.findByUserId(context.user.id).catch(() => null);
        const finished = await serviceCall(() =>
          finishComputerSignIn(
            { repos, locks, control, now },
            { userId: context.user.id, ...input },
          ),
        );
        if (
          finished &&
          hold &&
          hold.id === input.signInId &&
          CMO_BROWSER_CHANNELS.includes(hold.appId as never)
        ) {
          await unblockPlatform(
            { repos, locks, now },
            { userId: context.user.id, botId: hold.botId, platform: hold.appId },
          ).catch(() => false);
        }
        // A Done for a hold that already ended answers with the current control;
        // one naming a different standing hold is a conflict.
        if (!finished && (await repos.computerSignIns.findByUserId(context.user.id))) {
          throw new ORPCError("CONFLICT");
        }
        return {
          control: await effectiveComputerControl(
            { repos, control },
            { userId: context.user.id, botId: input.botId },
          ),
        };
      }),
      input: authed.computer.input.handler(async ({ context, input }) => {
        const bot = await serviceCall(() => requireBot(chat, context.user.id, input.botId));
        return withSharedComputerLock(locks, context.user.id, async () => {
          const surface = input.surface;
          const state = await effectiveComputerControl(
            { repos, control },
            { userId: context.user.id, botId: bot.id, surface },
          );
          if (
            state.holder !== "owner" ||
            (state.signIn && (state.signIn.botId !== bot.id || surface === "local"))
          ) {
            throw new ORPCError("CONFLICT");
          }
          const own = surface === "local" ? null : botComputerFor(computers, bot);
          const computer = surface === "local" ? await localComputerForBot(bot.id) : own?.computer;
          if (!computer) throw new ORPCError("NOT_FOUND");
          control.touch(input.botId, surface);
          // Owner input keeps the private hold alive: one repository statement
          // per SIGN_IN_TOUCH_MS, at once while a reminder stands, and before
          // the act so a slow one never delays it. The holder check above has
          // confined this to the hold's bot on its own screen.
          if (state.signIn) {
            const last = signInTouches.get(context.user.id);
            const ms = now().getTime();
            if (
              state.notice === "sign-in-idle" ||
              last?.id !== state.signIn.id ||
              ms - last.at >= SIGN_IN_TOUCH_MS
            ) {
              await touchComputerSignIn(
                { repos, locks, control, now },
                context.user.id,
                state.signIn,
              );
              signInTouches.set(context.user.id, { id: state.signIn.id, at: ms });
            }
          }
          try {
            await computer.act(input.actions, { holder: "owner" });
          } catch (error) {
            throw new ORPCError(isComputerGone(error) ? "CONFLICT" : "INTERNAL_SERVER_ERROR");
          }
          if (own) boots.touch(bot.id, own);
          return { ok: true as const };
        });
      }),
      restart: authed.computer.restart.handler(({ context }) =>
        maintain(context.user.id, "restart"),
      ),
      signOutAll: authed.computer.signOutAll.handler(({ context }) =>
        maintain(context.user.id, "signOut"),
      ),
      // The typed word is the contract's to check; a wrong one never reaches here.
      reset: authed.computer.reset.handler(({ context }) => maintain(context.user.id, "reset")),
      allowLocal: authed.computer.allowLocal.handler(async ({ context, input }) => {
        await serviceCall(() => requireBot(chat, context.user.id, input.botId));
        const grant: LocalComputerGrant = {
          botId: input.botId,
          deviceId: input.deviceId,
          createdAt: now(),
          revokedAt: null,
        };
        await repos.localGrants.upsert(grant);
        return { grant: localGrantState(grant) };
      }),
      revokeLocal: authed.computer.revokeLocal.handler(async ({ context, input }) => {
        await serviceCall(() => requireBot(chat, context.user.id, input.botId));
        await repos.localGrants.revoke(input.botId, now());
        // Hand the owner's machine back to them and announce; this also stops
        // any in-flight bot action on the local surface.
        await control.reset(input.botId, "local");
        const grant = await repos.localGrants.findByBot(input.botId).catch(() => null);
        return { grant: localGrantState(grant) };
      }),
      initializeEgress: authed.computer.initializeEgress.handler(async ({ context, input }) => {
        if (!egress || !computers) throw new ORPCError("NOT_FOUND");
        await locks.withLock(`egress:${context.user.id}`, async () => {
          const workspace = await repos.egressGrants.findByWorkspace(context.user.id);
          const roots = (await repos.bots.listByUserId(context.user.id)).filter(
            (bot) => !bot.parentBotId,
          );
          if (workspace) {
            // Reopening never undoes off or transfers another Mac's link.
            // Reapply that same choice: an earlier attempt may have persisted
            // it but failed to reach an already-running computer. Retrying must
            // not acknowledge success while its old routes remain in place.
            if (roots[0]) {
              await botComputerFor(computers, roots[0])
                ?.computer.refreshEgress?.()
                .catch(() => {
                  throw new ORPCError("INTERNAL_SERVER_ERROR");
                });
            }
            return;
          }
          const legacy = await Promise.all(
            roots.map((bot) => repos.egressGrants.findByBot(bot.id)),
          );
          // Any recorded per-bot decision needs an explicit scope change.
          if (legacy.some((grant) => grant !== null)) return;
          const grant = {
            userId: context.user.id,
            linkId: randomUUID(),
            deviceId: input.deviceId,
            createdAt: now(),
            revokedAt: null,
          };
          await repos.egressGrants.upsertWorkspace(grant);
          // With no bots, consent is already in place before the first boot.
          // Existing screens are updated without starting an idle computer.
          if (roots[0]) await syncEgress(roots[0], egressGrantState(grant));
        });
        return { ok: true as const };
      }),
      allowEgress: authed.computer.allowEgress.handler(async ({ context, input }) => {
        const bot = await serviceCall(() => requireBot(chat, context.user.id, input.botId));
        // Only a machine whose browsers already leave through the relay can be routed.
        if (!egress || !computers) throw new ORPCError("NOT_FOUND");
        const root = await egressRootOf(context.user.id, bot);
        const state = await changeEgress(root, async () => {
          const workspace = await repos.egressGrants.findByWorkspace(root.userId);
          // A legacy per-bot click never authorizes changing every bot's route
          // or transferring the workspace connection to a different device.
          if (workspace && input.scope !== "workspace") throw new ORPCError("CONFLICT");
          if (input.scope === "workspace") {
            if (isEgressGrantActive(workspace) && workspace.deviceId === input.deviceId) return;
            await repos.egressGrants.upsertWorkspace({
              userId: root.userId,
              linkId: randomUUID(),
              deviceId: input.deviceId,
              createdAt: now(),
              revokedAt: null,
            });
            return;
          }
          const current = await repos.egressGrants.findByBot(root.id);
          // The same Mac allowing again keeps its link; any other consent gets a new one.
          if (isEgressGrantActive(current) && current.deviceId === input.deviceId) return;
          await repos.egressGrants.upsert({
            botId: root.id,
            linkId: randomUUID(),
            deviceId: input.deviceId,
            createdAt: now(),
            revokedAt: null,
          });
        });
        return { egress: state };
      }),
      revokeEgress: authed.computer.revokeEgress.handler(async ({ context, input }) => {
        const bot = await serviceCall(() => requireBot(chat, context.user.id, input.botId));
        const root = await egressRootOf(context.user.id, bot);
        return {
          egress: await changeEgress(root, async () => {
            const workspace = await repos.egressGrants.findByWorkspace(root.userId);
            if (workspace && input.scope !== "workspace") throw new ORPCError("CONFLICT");
            if (workspace) {
              await repos.egressGrants.revokeWorkspace(root.userId, now());
            } else if (input.scope === "workspace") {
              // Remember an explicit "off for all" even before first consent.
              // These unused opaque ids never authorize a device or a link.
              const at = now();
              await repos.egressGrants.upsertWorkspace({
                userId: root.userId,
                deviceId: randomUUID(),
                linkId: randomUUID(),
                createdAt: at,
                revokedAt: at,
              });
            } else {
              await repos.egressGrants.revoke(root.id, now());
            }
          }),
        };
      }),
      egressLink: authed.computer.egressLink.handler(async ({ context, input }) => {
        if (!egress) return { relay: null, links: [] };
        const exp = Math.floor(now().getTime() / 1000) + EGRESS_LINK_TTL_S;
        const relay = { host: egress.host, port: egress.port, fingerprint: egress.fingerprint };
        const workspace = await repos.egressGrants.findByWorkspace(context.user.id);
        if (workspace) {
          if (!isEgressGrantActive(workspace) || workspace.deviceId !== input.deviceId) {
            return { relay, links: [] };
          }
          const bots = await repos.bots.listByUserId(context.user.id);
          const representative = bots.find((bot) => !bot.parentBotId);
          // One shared link serves every screen, avoiding duplicate relay
          // connections fighting over the same identity. A future bot appears
          // here automatically; deleting the first bot never deletes consent.
          return {
            relay,
            links: representative
              ? [
                  {
                    botId: representative.id,
                    botIds: bots.map((bot) => bot.id),
                    link: workspace.linkId,
                    exp,
                    password: relayDesktopPasswordFor(egress.secret, workspace.linkId, exp),
                  },
                ]
              : [],
          };
        }
        // Only the Mac that consented gets a link login, for its own grants.
        const grants = await repos.egressGrants.listActiveByUser(context.user.id);
        return {
          relay,
          links: grants
            .filter((grant) => grant.deviceId === input.deviceId)
            .map((grant) => ({
              botId: grant.botId,
              link: grant.linkId,
              exp,
              password: relayDesktopPasswordFor(egress.secret, grant.linkId, exp),
            })),
        };
      }),
    },
    schedules: {
      list: authed.schedules.list.handler(async ({ context, input }) => {
        const schedules = await serviceCall(() =>
          listSchedules(chat, { userId: context.user.id, botId: input.botId }),
        );
        return { schedules: schedules.map(wireSchedule) };
      }),
      create: authed.schedules.create.handler(async ({ context, input }) => {
        requireOfferedModel(input.model);
        const schedule = await serviceCall(() =>
          createSchedule(chat, { ...input, userId: context.user.id }),
        );
        return { schedule: wireSchedule(schedule) };
      }),
      update: authed.schedules.update.handler(async ({ context, input }) => {
        requireOfferedModel(input.model);
        const schedule = await serviceCall(() =>
          updateSchedule(chat, { ...input, userId: context.user.id }),
        );
        return { schedule: wireSchedule(schedule) };
      }),
      delete: authed.schedules.delete.handler(async ({ context, input }) => {
        await serviceCall(() => deleteSchedule(chat, { ...input, userId: context.user.id }));
        return { ok: true as const };
      }),
      runNow: authed.schedules.runNow.handler(async ({ context, input }) => {
        const started = await serviceCall(() =>
          claimForRunNow(chat, { ...input, userId: context.user.id }),
        );
        if (started) executor.start(started.runId);
        return { runId: started?.runId ?? null };
      }),
    },
    items: {
      list: authed.items.list.handler(async ({ context, input }) => {
        const items = await serviceCall(() =>
          listMarketingItems(chat, { ...input, userId: context.user.id }),
        );
        return { items: items.map(wireMarketingItem) };
      }),
      markPosted: authed.items.markPosted.handler(async ({ context, input }) => {
        const item = await serviceCall(() =>
          markMarketingItemPosted(chat, { ...input, userId: context.user.id }),
        );
        return { item: wireMarketingItem(item) };
      }),
      dismiss: authed.items.dismiss.handler(async ({ context, input }) => {
        const item = await serviceCall(() =>
          dismissMarketingItem(chat, { ...input, userId: context.user.id }),
        );
        return { item: wireMarketingItem(item) };
      }),
      retry: authed.items.retry.handler(async ({ context, input }) => {
        const item = await serviceCall(() =>
          retryMarketingItem(chat, { ...input, userId: context.user.id }),
        );
        return { item: wireMarketingItem(item) };
      }),
      approve: authed.items.approve.handler(async ({ context, input }) => {
        const item = await itemMove(() =>
          approveMarketingItem(chat, { ...input, userId: context.user.id }),
        );
        return { item: wireMarketingItem(item) };
      }),
      edit: authed.items.edit.handler(async ({ context, input }) => {
        const item = await itemMove(() =>
          editMarketingItem(chat, { ...input, userId: context.user.id }),
        );
        return { item: wireMarketingItem(item) };
      }),
      stop: authed.items.stop.handler(async ({ context, input }) => {
        const item = await itemMove(() =>
          stopMarketingItem(ledger, { ...input, userId: context.user.id }),
        );
        return { item: wireMarketingItem(item) };
      }),
      postNow: authed.items.postNow.handler(async ({ context, input }) => {
        const item = await itemMove(() =>
          postNowMarketingItem(ledger, { ...input, userId: context.user.id }),
        );
        return { item: wireMarketingItem(item) };
      }),
      takeDown: authed.items.takeDown.handler(async ({ context, input }) => {
        const item = await itemMove(() =>
          takeDownMarketingItem(ledger, { ...input, userId: context.user.id }),
        );
        return { item: wireMarketingItem(item) };
      }),
    },
    feed: {
      get: authed.feed.get.handler(async ({ context, input }) => {
        const feed = await serviceCall(() =>
          marketingFeed(chat, { ...input, userId: context.user.id }),
        );
        return {
          ...feed,
          waiting: feed.waiting.map(wireMarketingItem),
          needsYou: feed.needsYou.map(wireMarketingItem),
          goingOut: feed.goingOut.map(wireMarketingItem),
          shipped: feed.shipped.map(wireMarketingItem),
        };
      }),
    },
    // Never gated: autopilot spends no compute of its own, and Pause must always work.
    autopilot: {
      get: authed.autopilot.get.handler(({ context, input }) =>
        serviceCall(() => autopilotView(ledger, { userId: context.user.id, botId: input.botId })),
      ),
      allow: authed.autopilot.allow.handler(({ context, input }) =>
        serviceCall(() => allowAutopilot(ledger, { ...input, userId: context.user.id })),
      ),
      set: authed.autopilot.set.handler(({ context, input }) =>
        serviceCall(() => setAutopilot(ledger, { ...input, userId: context.user.id })),
      ),
      pause: authed.autopilot.pause.handler(({ context, input }) =>
        serviceCall(() => pauseAutopilot(ledger, { ...input, userId: context.user.id })),
      ),
      resume: authed.autopilot.resume.handler(({ context, input }) =>
        serviceCall(() => resumeAutopilot(ledger, { ...input, userId: context.user.id })),
      ),
      turnOff: authed.autopilot.turnOff.handler(({ context, input }) =>
        serviceCall(() => turnOffAutopilot(ledger, { ...input, userId: context.user.id })),
      ),
    },
    // Never gated: a read of the owner's own Space and ledger.
    marketingSpace: {
      get: authed.marketingSpace.get.handler(async ({ context, input }) => {
        const space = await serviceCall(() =>
          marketingSpace(chat, { userId: context.user.id, botId: input.botId }),
        );
        return { ...space, archived: space.archived.map(wireMarketingItem) };
      }),
    },
    spaces: {
      list: authed.spaces.list.handler(async ({ context }) => {
        // A CMO's Space is put in its structure before anyone reads it; best effort.
        await ensureCmoStructures(chat, context.user.id).catch(() => {});
        const spaces = await serviceCall(() => listSpaces(chat, { userId: context.user.id }));
        return { spaces: spaces.map(wireSpace) };
      }),
      create: authed.spaces.create.handler(async ({ context, input }) => {
        const space = await serviceCall(() =>
          createSpace(chat, { ...input, userId: context.user.id }),
        );
        return { space: wireSpace(space) };
      }),
      rename: authed.spaces.rename.handler(async ({ context, input }) => {
        const space = await serviceCall(() =>
          renameSpace(chat, { ...input, userId: context.user.id }),
        );
        return { space: wireSpace(space) };
      }),
      delete: authed.spaces.delete.handler(async ({ context, input }) => {
        await serviceCall(() => deleteSpace(chat, { ...input, userId: context.user.id }));
        return { ok: true as const };
      }),
    },
    pages: {
      list: authed.pages.list.handler(async ({ context, input }) => {
        await ensureCmoStructures(chat, context.user.id).catch(() => {});
        const pages = await serviceCall(() =>
          listPages(chat, { ...input, userId: context.user.id }),
        );
        // Listings never carry bodies; the editor gets one page at a time.
        return { pages: pages.map(wirePageSummary) };
      }),
      all: authed.pages.all.handler(async ({ context }) => {
        await ensureCmoStructures(chat, context.user.id).catch(() => {});
        const pages = await serviceCall(() => listAllPages(chat, { userId: context.user.id }));
        return { pages: pages.map(wirePageSummary) };
      }),
      search: authed.pages.search.handler(async ({ context, input }) => {
        const pages = await serviceCall(() =>
          searchPages(chat, { ...input, userId: context.user.id }),
        );
        return { pages: pages.map(wirePageSummary) };
      }),
      get: authed.pages.get.handler(async ({ context, input }) => {
        const page = await serviceCall(() => getPage(chat, { ...input, userId: context.user.id }));
        return { page: wirePage(page) };
      }),
      create: authed.pages.create.handler(async ({ context, input }) => {
        const page = await serviceCall(() =>
          createPage(chat, { ...input, userId: context.user.id }),
        );
        return { page: wirePage(page) };
      }),
      update: authed.pages.update.handler(async ({ context, input }) => {
        // A rename: the title it replaces, read at the revision the save names, so on
        // success it is the page as it stood just before.
        const before =
          input.title === undefined
            ? null
            : await getPage(chat, {
                userId: context.user.id,
                spaceId: input.spaceId,
                pageId: input.pageId,
              }).catch(() => null);
        const page = await serviceCall(() =>
          updatePage(chat, { ...input, userId: context.user.id }),
        );
        const previousTitle =
          input.title === undefined
            ? page.title
            : before?.revision === input.revision
              ? before.title
              : undefined;
        await outdateItemsFrom(context.user.id, page, previousTitle);
        return { page: wirePage(page) };
      }),
      move: authed.pages.move.handler(async ({ context, input }) => {
        const pages = await serviceCall(() =>
          movePage(chat, { ...input, userId: context.user.id }),
        );
        return { pages: pages.map(wirePageSummary) };
      }),
      delete: authed.pages.delete.handler(async ({ context, input }) => {
        await serviceCall(() => deletePage(chat, { ...input, userId: context.user.id }));
        return { ok: true as const };
      }),
    },
    skills: {
      list: authed.skills.list.handler(async ({ context, input }) => {
        const skills = await serviceCall(() =>
          listSkills(chat, { userId: context.user.id, botId: input.botId }),
        );
        return { skills: skills.map(wireBotSkill) };
      }),
      add: authed.skills.add.handler(async ({ context, input }) => {
        const added = await serviceCall(() =>
          addSkill(chat, { ...input, userId: context.user.id }),
        );
        return { ...added, skill: wireBotSkill(added.skill) };
      }),
      update: authed.skills.update.handler(async ({ context, input }) => {
        const skill = await serviceCall(() =>
          setSkillEnabled(chat, { ...input, userId: context.user.id }),
        );
        return { skill: wireBotSkill(skill) };
      }),
      remove: authed.skills.remove.handler(async ({ context, input }) => {
        await serviceCall(() => removeSkill(chat, { ...input, userId: context.user.id }));
        return { ok: true as const };
      }),
    },
    rules: {
      list: authed.rules.list.handler(async ({ context }) => {
        const rules = await serviceCall(() => listRules(services, context.user.id));
        return { rules: rules.map(wireRule) };
      }),
      create: authed.rules.create.handler(async ({ context, input }) => {
        const rule = await serviceCall(() =>
          createRule(chat, { ...input, userId: context.user.id }),
        );
        return { rule: wireRule(rule) };
      }),
      delete: authed.rules.delete.handler(async ({ context, input }) => {
        await serviceCall(() => deleteRule(services, context.user.id, input.ruleId));
        return { ok: true as const };
      }),
    },
    system: {
      status: authed.system.status.handler(async () => ({
        modelConnected: system.modelConnected,
        model: system.model,
        models: system.models,
        computers: system.computers,
        connections: system.connections,
      })),
    },
  });
}
