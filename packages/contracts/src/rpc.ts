import { eventIterator, oc } from "@orpc/contract";
import * as z from "zod";
import { agentCardsContract } from "./agent-cards.js";
import { agentMailContract } from "./agent-mail.js";
import { OpenRequestedAppInput } from "./app-requests.js";
import { autopilotContract } from "./autopilot-contract.js";
import { channelsContract } from "./channels.js";
import {
  ChatPreviewSchema,
  COMPUTER_SURFACE_DEFAULT,
  ComputerControlSchema,
  ComputerInputInput,
  ComputerStatusSchema,
  ComputerSurfaceSchema,
  EgressStateSchema,
  LiveRunSchema,
  LocalGrantStateSchema,
  MessageSchema,
  RunSchema,
  SendMessageInput,
  StopStateSchema,
  StreamCursorsInput,
  StreamFrameSchema,
  SystemStatusSchema,
} from "./chat.js";
import {
  CodingConfigureInputSchema,
  CodingDigestSchema,
  CodingModeSchema,
  CodingRepositorySchema,
  CodingRespondInputSchema,
  CodingStartInputSchema,
  CodingTaskInputSchema,
  CodingTaskSchema,
  CodingVersionInputSchema,
  CodingWorkspaceSchema,
} from "./coding.js";
import { OpenComputerAppInput } from "./computer-apps.js";
import { connectionsContract, grantsContract } from "./connections.js";
import {
  AccountNumberInput,
  AccountNumberSchema,
  BotSchema,
  CreateBotInput,
  CreateBotSessionInput,
  Id,
  MeSchema,
  PlanIdSchema,
  PlanTermSchema,
  RenameBotInput,
  SubscriptionRequiredReasonSchema,
  SubscriptionSchema,
  TeamNameInput,
  TeamSchema,
} from "./domain.js";
import { gatherContract } from "./gather.js";
import {
  ApproveMarketingItemInput,
  DismissMarketingItemInput,
  EditMarketingItemInput,
  ListMarketingItemsInput,
  MARKETING_ITEMS_LIST_MAX,
  MarketingFeedSchema,
  MarketingItemSchema,
  MarkMarketingItemPostedInput,
  OpenMarketingItemComposerInput,
  PostNowMarketingItemInput,
  RetryMarketingItemInput,
  StopMarketingItemInput,
  TakeDownMarketingItemInput,
  takeDownErrors,
} from "./marketing-items.js";
import { MarketingSpaceSchema } from "./marketing-space.js";
import { CreateRuleInput, RuleSchema } from "./rules.js";
import { CreateScheduleInput, ScheduleSchema, UpdateScheduleInput } from "./schedules.js";
import {
  SeoBindInputSchema,
  SeoBindingSchema,
  SeoChangeSchema,
  SeoPrepareInputSchema,
  SeoRepositorySchema,
  SeoWorkspaceSchema,
} from "./seo.js";
import { AddSkillInput, AddSkillResultSchema, BotSkillSchema, SkillIdSchema } from "./skills.js";
import {
  PageBodyInput,
  PageSchema,
  PageSearchQueryInput,
  PageSummarySchema,
  PageTitleInput,
  SpaceNameInput,
  SpaceSchema,
} from "./spaces.js";
import {
  TeamInviteSchema,
  TeamInviteTokenSchema,
  TeamMemberSchema,
  TeamSummarySchema,
} from "./teams.js";
import { TimeZoneSchema } from "./time-zone.js";

const ok = z.object({ ok: z.literal(true) });

/** The longest access code onboarding accepts; the API refuses to boot with a longer one. */
export const ACCESS_CODE_MAX = 200;
const botTarget = z.object({ botId: Id });
/** An opaque, device-generated id: never a hostname or anything name-like. */
const DeviceIdInput = z.string().min(1).max(128);
/**
 * A bot plus which computer surface the call targets ("own" default, "local"
 * for the owner's own machine). Kept separate from `botTarget` so the chat
 * procedures stay surface-free.
 */
const computerTarget = botTarget.extend({
  surface: ComputerSurfaceSchema.default(COMPUTER_SURFACE_DEFAULT),
});
const scheduleTarget = botTarget.extend({ scheduleId: Id });
const workspaceTarget = z.object({});
const spaceTarget = z.object({ spaceId: Id });
const pageTarget = spaceTarget.extend({ pageId: Id });
const skillTarget = botTarget.extend({ skillId: SkillIdSchema });
const ruleTarget = z.object({ ruleId: Id });
const teamTarget = z.object({ teamId: Id });

/**
 * Typed errors for gated procedures: the caller's team has no plan that
 * covers the action. `reason` says which rule failed.
 */
export const subscriptionErrors = {
  SUBSCRIPTION_REQUIRED: {
    status: 402,
    message: "Subscription required",
    data: z.object({ reason: SubscriptionRequiredReasonSchema }),
  },
};

/** The word the owner types to reset the bots' computer; the same in every language. */
export const COMPUTER_RESET_WORD = "reset";

/**
 * Typed errors for the owner's computer maintenance: the shared machine is
 * left alone while a private sign-in stands, while a bot's desktop is held
 * by its owner or waits for them, or (reset only) while a bot works.
 */
export const computerMaintenanceErrors = {
  PRIVATE_SIGN_IN: { status: 409, message: "Private sign-in in progress" },
  DESKTOP_IN_USE: { status: 409, message: "A bot's desktop is in use" },
  COMPUTER_BUSY: { status: 409, message: "A bot is running" },
};

/** Caps a write can hit; "depth" is how deep pages nest, "rules" is per account. */
export const LIMITS = ["schedules", "spaces", "pages", "depth", "sessions", "rules"] as const;
export const LimitSchema = z.enum(LIMITS);
export type Limit = z.infer<typeof LimitSchema>;

/** Typed error for capped writes: `limit` says which cap was reached. */
export const limitErrors = {
  LIMIT_REACHED: {
    status: 409,
    message: "Limit reached",
    data: z.object({ limit: LimitSchema }),
  },
};

/** Typed refusal while the bot is already at work (a send, an archive): clients wait as for a run of their own. */
export const runActiveErrors = {
  RUN_ACTIVE: { status: 409, message: "A run is active" },
};

/**
 * Typed errors for `chat.send`: the bot is working, or a retried nonce arrived
 * with another payload. Neither message repeats what was sent.
 */
export const sendErrors = {
  ...runActiveErrors,
  SEND_MISMATCH: { status: 409, message: "That retry doesn't match the message it repeats" },
};

/** Typed refusal for new work on an archived task session. */
export const archivedErrors = {
  ARCHIVED: { status: 409, message: "Task archived" },
};

export const CheckoutResultSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("complete") }),
  z.object({ status: z.literal("redirect"), url: z.string().url() }),
]);
export type CheckoutResult = z.infer<typeof CheckoutResultSchema>;

export const appContract = {
  agentMail: agentMailContract,
  agentCards: agentCardsContract,
  health: {
    ping: oc.output(z.object({ ok: z.boolean() })),
  },
  auth: {
    /**
     * The only response that ever carries the account number. FORBIDDEN when
     * the operator requires an access code and this is not it.
     */
    onboard: oc
      .input(z.object({ accessCode: z.string().max(ACCESS_CODE_MAX).optional() }).optional())
      .output(z.object({ accountNumber: AccountNumberSchema })),
    login: oc.input(z.object({ accountNumber: AccountNumberInput })).output(ok),
    logout: oc.output(ok),
    me: oc.output(MeSchema),
    /** Marks the account number as saved. */
    confirmBackup: oc.output(ok),
  },
  channels: channelsContract,
  gather: gatherContract,
  teams: {
    /** CONFLICT when the caller already has a team. */
    create: oc.input(z.object({ name: TeamNameInput })).output(z.object({ team: TeamSchema })),
    list: oc.output(z.object({ teams: z.array(TeamSummarySchema) })),
    get: oc.input(teamTarget).output(
      z.object({
        team: TeamSummarySchema,
        members: z.array(TeamMemberSchema),
        invites: z.array(TeamInviteSchema),
      }),
    ),
    rename: oc
      .input(teamTarget.extend({ name: TeamNameInput }))
      .output(z.object({ team: TeamSummarySchema })),
    createInvite: oc
      .input(teamTarget)
      .output(z.object({ invite: TeamInviteSchema, token: TeamInviteTokenSchema })),
    revokeInvite: oc.input(teamTarget.extend({ inviteId: Id })).output(ok),
    join: oc
      .input(z.object({ token: TeamInviteTokenSchema }))
      .output(z.object({ team: TeamSummarySchema })),
    removeMember: oc.input(teamTarget.extend({ memberId: Id })).output(ok),
    leave: oc.input(teamTarget).output(ok),
  },
  billing: {
    /**
     * Buys one term of a plan for the caller's team (PRECONDITION_FAILED
     * without a team). `subscription` is the record after checkout; null only
     * for a redirect when the team had no subscription yet.
     */
    subscribe: oc.input(z.object({ planId: PlanIdSchema, term: PlanTermSchema })).output(
      z.object({
        subscription: SubscriptionSchema.nullable(),
        checkout: CheckoutResultSchema,
      }),
    ),
  },
  bots: {
    list: oc.output(z.object({ bots: z.array(BotSchema) })),
    /** Explicit, idempotent provisioning; listing bots never creates one. */
    workspaceAssistant: oc
      .route({ method: "POST" })
      .errors(subscriptionErrors)
      .output(z.object({ bot: BotSchema })),
    create: oc
      .errors(subscriptionErrors)
      .input(CreateBotInput)
      .output(z.object({ bot: BotSchema })),
    retryTemplateSetup: oc
      .errors({ NOT_FOUND: { status: 404, message: "Bot not found" } })
      .input(botTarget)
      .output(z.object({ bot: BotSchema })),
    createSession: oc
      .errors({
        ...subscriptionErrors,
        ...limitErrors,
        NOT_FOUND: { status: 404, message: "Bot not found" },
      })
      .input(CreateBotSessionInput)
      .output(z.object({ bot: BotSchema })),
    /** Shelves an idle task session; RUN_ACTIVE while a run is queued or running. */
    archive: oc
      .errors({ ...runActiveErrors, NOT_FOUND: { status: 404, message: "Bot not found" } })
      .input(botTarget)
      .output(z.object({ bot: BotSchema })),
    /** Reinstates an archived task session, gated like createSession. */
    restore: oc
      .errors({
        ...subscriptionErrors,
        ...limitErrors,
        NOT_FOUND: { status: 404, message: "Bot not found" },
      })
      .input(botTarget)
      .output(z.object({ bot: BotSchema })),
    rename: oc
      .errors({ NOT_FOUND: { status: 404, message: "Bot not found" } })
      .input(RenameBotInput)
      .output(z.object({ bot: BotSchema })),
  },
  chat: {
    previews: oc.output(z.object({ previews: z.array(ChatPreviewSchema) })),
    /**
     * Snapshot: the cursor is read before the messages, so resuming the
     * stream from it never skips an event, and `live` is the running reply
     * as it stands, so a chat opened mid-run shows it at once.
     */
    get: oc
      .input(
        botTarget.extend({
          questions: z.boolean().optional(),
          marketingCards: z.boolean().optional(),
          appRequests: z.boolean().optional(),
        }),
      )
      .output(
        z.object({
          messages: z.array(MessageSchema),
          cursor: z.number().int().min(0),
          run: RunSchema.nullable(),
          live: LiveRunSchema.nullable(),
        }),
      ),
    /**
     * A retried send (same clientNonce) answers with the first send's run and
     * message, `replayed: true`; a nonce reused with another payload is
     * SEND_MISMATCH. `messageId` and `replayed` are absent from an older server.
     */
    send: oc
      .errors({ ...subscriptionErrors, ...sendErrors, ...archivedErrors })
      .input(SendMessageInput)
      .output(
        z.object({
          runId: Id,
          messageId: Id.optional(),
          replayed: z.boolean().optional(),
          bot: BotSchema.optional(),
        }),
      ),
    /** `ok` stays for older clients; `state` says whether the reply settled within the wait or something is still settling. */
    stop: oc
      .errors({ NOT_FOUND: { status: 404, message: "Bot not found" } })
      .input(botTarget)
      .output(ok.extend({ state: StopStateSchema, runId: Id.optional() })),
  },
  events: {
    /**
     * The account's one event stream: every owned bot, resumed per bot from
     * `cursors`. Ends with UNAUTHORIZED when the session ends meanwhile.
     */
    subscribe: oc
      .input(z.object({ cursors: StreamCursorsInput }))
      .output(eventIterator(StreamFrameSchema)),
  },
  computer: {
    status: oc.input(computerTarget).output(
      z.object({
        status: ComputerStatusSchema,
        control: ComputerControlSchema,
        /** Present only for surface "local": the owner's grant state. */
        grant: LocalGrantStateSchema.optional(),
        /** Present only for surface "own": whether its browser goes through the owner's Mac. */
        egress: EgressStateSchema.optional(),
      }),
    ),
    /** Boots the bot's computer; transitions stream as events, the result resyncs the caller. */
    start: oc
      .errors(subscriptionErrors)
      .input(computerTarget)
      .output(z.object({ status: ComputerStatusSchema })),
    /** Opens an allowlisted app on the bot's own screen, held by its owner for sign-in. */
    openApp: oc
      .errors(subscriptionErrors)
      .input(OpenComputerAppInput)
      .output(
        z.object({
          status: z.object({ state: z.literal("running") }),
          control: ComputerControlSchema,
        }),
      ),
    /** Opens only the exact app in the latest unanswered request; opening never answers it. */
    openRequestedApp: oc
      .errors(subscriptionErrors)
      .input(OpenRequestedAppInput)
      .output(
        z.object({
          status: z.object({ state: z.literal("running") }),
          control: ComputerControlSchema,
        }),
      ),
    /**
     * Opens a waiting handoff item's composer on the bot's own screen, held by
     * its owner; the page is built from the ledger row, never from the client
     * or the bot. BAD_REQUEST while a private sign-in stands or the item is not
     * the owner's to post; CONFLICT on a stale version.
     */
    openPost: oc
      .errors(subscriptionErrors)
      .input(OpenMarketingItemComposerInput)
      .output(
        z.object({
          status: z.object({ state: z.literal("running") }),
          control: ComputerControlSchema,
        }),
      ),
    /** The owner takes the desktop; a working bot pauses until it is returned. */
    takeOver: oc.input(computerTarget).output(z.object({ control: ComputerControlSchema })),
    returnControl: oc.input(computerTarget).output(z.object({ control: ComputerControlSchema })),
    /** Explicit owner completion of one exact private sign-in; never asserts authentication. */
    finishSignIn: oc
      .input(z.object({ botId: Id, signInId: Id }))
      .output(z.object({ control: ComputerControlSchema })),
    /** The owner's own desktop input; accepted only while they hold control. */
    input: oc.input(ComputerInputInput).output(ok),
    /**
     * The owner's shared machine, never one bot's. Restart brings every
     * screen's desktop back with files and sign-ins kept; sign-out quits
     * every browser and forgets every sign-in, files kept; reset replaces
     * the machine, files and sign-ins lost, and needs the typed word.
     */
    restart: oc
      .errors({ ...subscriptionErrors, ...computerMaintenanceErrors })
      .input(z.object({}))
      .output(z.object({ status: ComputerStatusSchema })),
    signOutAll: oc
      .errors({ ...subscriptionErrors, ...computerMaintenanceErrors })
      .input(z.object({}))
      .output(z.object({ status: ComputerStatusSchema })),
    reset: oc
      .errors({ ...subscriptionErrors, ...computerMaintenanceErrors })
      .input(z.object({ confirm: z.literal(COMPUTER_RESET_WORD) }))
      .output(z.object({ status: ComputerStatusSchema })),
    /**
     * Grant this bot access to the owner's own machine. `deviceId` is an opaque,
     * device-generated id — never a hostname. Revocable and immediate.
     */
    allowLocal: oc
      .input(botTarget.extend({ deviceId: DeviceIdInput }))
      .output(z.object({ grant: LocalGrantStateSchema })),
    revokeLocal: oc.input(botTarget).output(z.object({ grant: LocalGrantStateSchema })),
    /** Set the first workspace routing default without replacing any existing choice. */
    initializeEgress: oc.input(z.object({ deviceId: DeviceIdInput })).output(ok),
    /**
     * Route this bot's browser through the owner's own Mac, the device named by
     * its opaque, device-generated `deviceId`. Sites then see the Mac's address.
     * Workspace scope applies to every current and future bot owned by the caller.
     */
    allowEgress: oc
      .input(
        botTarget.extend({
          deviceId: DeviceIdInput,
          scope: z.enum(["bot", "workspace"]).optional(),
        }),
      )
      .output(z.object({ egress: EgressStateSchema })),
    revokeEgress: oc
      .input(botTarget.extend({ scope: z.enum(["bot", "workspace"]).optional() }))
      .output(z.object({ egress: EgressStateSchema })),
    /**
     * The only response that carries link credentials: for the calling device's
     * granted bots only, short-lived, to be held in memory by the desktop app
     * and never shown. `relay` is null when no relay is configured.
     */
    egressLink: oc.input(z.object({ deviceId: DeviceIdInput })).output(
      z.object({
        relay: z
          .object({
            host: z.string().min(1).max(253),
            port: z.number().int().min(1).max(65_535),
            fingerprint: z.string().regex(/^[0-9a-f]{64}$/),
          })
          .nullable(),
        links: z.array(
          z.object({
            /** The owner's own bot this link carries, so this Mac can say which bots it serves. */
            botId: Id,
            /** All owned bot screens carried by a shared workspace link. */
            botIds: z.array(Id).min(1).max(512).optional(),
            link: z.string().uuid(),
            /** Unix seconds after which the relay drops the link unless re-authenticated. */
            exp: z.number().int().positive(),
            password: z.string().regex(/^[0-9a-f]{64}$/),
          }),
        ),
      }),
    ),
  },
  /**
   * Recurring tasks the bot runs on its own. A schedule spends compute, so
   * create, and update when the result is enabled, are gated like a send.
   */
  schedules: {
    list: oc.input(botTarget).output(z.object({ schedules: z.array(ScheduleSchema) })),
    create: oc
      .errors({ ...subscriptionErrors, ...limitErrors })
      .input(CreateScheduleInput)
      .output(z.object({ schedule: ScheduleSchema })),
    update: oc
      .errors(subscriptionErrors)
      .input(UpdateScheduleInput)
      .output(z.object({ schedule: ScheduleSchema })),
    /** A template-owned slot schedule (`slot` set) cannot be deleted. */
    delete: oc.input(scheduleTarget).output(ok),
    /** Fires the schedule now, claimed like a due one; `runId` is null while the bot is busy. */
    runNow: oc
      .errors({ ...subscriptionErrors, ...archivedErrors })
      .input(scheduleTarget)
      .output(z.object({ runId: Id.nullable() })),
  },
  /**
   * The CMO bot's work ledger. Never gated: reading and the owner's own
   * receipts cost no compute. Errors never echo item content.
   */
  items: {
    /** Newest first, at most MARKETING_ITEMS_LIST_MAX; `status` narrows. */
    list: oc
      .input(ListMarketingItemsInput)
      .output(z.object({ items: z.array(MarketingItemSchema).max(MARKETING_ITEMS_LIST_MAX) })),
    /**
     * "I posted it": the URL becomes the item's remote id (or stays the URL
     * for site and cms); waiting or authorized → published. CONFLICT when
     * `version` is stale; BAD_REQUEST when the URL is not the channel's.
     */
    markPosted: oc
      .input(MarkMarketingItemPostedInput)
      .output(z.object({ item: MarketingItemSchema })),
    /** "Not now": waiting or proposed → skipped. CONFLICT when `version` is stale. */
    dismiss: oc.input(DismissMarketingItemInput).output(z.object({ item: MarketingItemSchema })),
    /** "Try again": failed → authorized and delivery is queued again. CONFLICT when `version` is stale. */
    retry: oc.input(RetryMarketingItemInput).output(z.object({ item: MarketingItemSchema })),
    /**
     * The owner's Post or Publish in the Feed: a proposed api item → authorized
     * with `approvedAt`, and delivery is queued; a destination no longer
     * connected hands the item to the owner instead. CONFLICT when `version` is
     * stale; BAD_REQUEST when the item can't change that way.
     */
    approve: oc.input(ApproveMarketingItemInput).output(z.object({ item: MarketingItemSchema })),
    /**
     * The owner's edit of a proposed or waiting item no page backs, or of an
     * autopilot item in Going out (it keeps its time): a new body and hash,
     * the bot's original kept as `proposedHash`. CONFLICT when `version` is
     * stale; BAD_REQUEST when the item can't change that way.
     */
    edit: oc.input(EditMarketingItemInput).output(z.object({ item: MarketingItemSchema })),
    /**
     * "Stop" in Going out: an autopilot item → proposed, held "stopped".
     * CONFLICT when `version` is stale; BAD_REQUEST when the item can't change that way.
     */
    stop: oc.input(StopMarketingItemInput).output(z.object({ item: MarketingItemSchema })),
    /**
     * "Post now" in Going out: an autopilot item → authorized with
     * `approvedAt`, and delivery is queued. CONFLICT when `version` is stale;
     * BAD_REQUEST when the item can't change that way.
     */
    postNow: oc.input(PostNowMarketingItemInput).output(z.object({ item: MarketingItemSchema })),
    /**
     * "Take down": a published X post or thread is deleted, a live article
     * goes back to draft; the item → removed with `takenDownAt`.
     * TAKE_DOWN_FAILED says why the provider call failed; CONFLICT when
     * `version` is stale; BAD_REQUEST when it can't be taken down.
     */
    takeDown: oc
      .errors(takeDownErrors)
      .input(TakeDownMarketingItemInput)
      .output(z.object({ item: MarketingItemSchema })),
  },
  /** The Feed view's one read: what needs the owner, what is going out, what shipped, today's runs. */
  feed: {
    get: oc.input(botTarget).output(MarketingFeedSchema),
  },
  /**
   * The CMO's autopilot: one Allow per channel, then posts go out on their
   * own after their wait. Never gated: it spends no compute of its own.
   */
  autopilot: autopilotContract,
  coding: {
    get: oc.input(botTarget).output(CodingWorkspaceSchema),
    task: oc.input(CodingTaskInputSchema).output(z.object({ task: CodingTaskSchema })),
    repositories: oc
      .input(botTarget.extend({ connectionId: Id, mode: CodingModeSchema }))
      .output(z.object({ repositories: z.array(CodingRepositorySchema).max(1000) })),
    configure: oc.input(CodingConfigureInputSchema).output(CodingWorkspaceSchema),
    start: oc.input(CodingStartInputSchema).output(z.object({ task: CodingTaskSchema })),
    cancel: oc.input(CodingVersionInputSchema).output(z.object({ task: CodingTaskSchema })),
    respond: oc.input(CodingRespondInputSchema).output(z.object({ task: CodingTaskSchema })),
    openPr: oc
      .input(CodingVersionInputSchema.extend({ patchDigest: CodingDigestSchema }))
      .output(z.object({ task: CodingTaskSchema })),
  },
  seo: {
    get: oc.input(botTarget).output(SeoWorkspaceSchema),
    change: oc
      .input(botTarget.extend({ changeId: Id }))
      .output(z.object({ change: SeoChangeSchema })),
    repositories: oc
      .input(botTarget.extend({ connectionId: Id }))
      .output(z.object({ repositories: z.array(SeoRepositorySchema).max(1000) })),
    bindRepository: oc.input(SeoBindInputSchema).output(z.object({ binding: SeoBindingSchema })),
    prepare: oc.input(SeoPrepareInputSchema).output(z.object({ change: SeoChangeSchema })),
    openPr: oc
      .input(botTarget.extend({ changeId: Id, expectedVersion: z.number().int().min(1) }))
      .output(z.object({ change: SeoChangeSchema })),
    refresh: oc
      .input(botTarget.extend({ changeId: Id }))
      .output(z.object({ change: SeoChangeSchema })),
    configureAutopilot: oc
      .errors(subscriptionErrors)
      .errors(limitErrors)
      .input(
        botTarget.extend({
          enabled: z.boolean(),
          weeklyPrCap: z.number().int().min(1).max(5),
          expectedVersion: z.number().int().min(1),
          timeZone: TimeZoneSchema.optional(),
        }),
      )
      .output(z.object({ binding: SeoBindingSchema })),
  },
  /**
   * The CMO Space's Library beside `feed.get`: drafts on pages, unbound
   * articles, the archive and the runs ahead. Never gated.
   */
  marketingSpace: {
    get: oc.input(botTarget).output(MarketingSpaceSchema),
  },
  /**
   * The owner's verified sign-ins to their own accounts and properties, and
   * the standing grants that let scheduled runs publish drafts without a card.
   */
  connections: connectionsContract,
  grants: grantsContract,
  /** The owned workspace's knowledge spaces. Never gated: they cost no compute. */
  spaces: {
    list: oc.input(workspaceTarget).output(z.object({ spaces: z.array(SpaceSchema) })),
    create: oc
      .errors(limitErrors)
      .input(workspaceTarget.extend({ name: SpaceNameInput }))
      .output(z.object({ space: SpaceSchema })),
    rename: oc
      .input(spaceTarget.extend({ name: SpaceNameInput }))
      .output(z.object({ space: SpaceSchema })),
    /** Deletes all of its pages too. */
    delete: oc.input(spaceTarget).output(ok),
  },
  pages: {
    /** No bodies; root pages first, then by position. */
    list: oc.input(spaceTarget).output(z.object({ pages: z.array(PageSummarySchema) })),
    /** Every page of the workspace across its spaces; no bodies; most recently edited first. */
    all: oc.input(workspaceTarget).output(z.object({ pages: z.array(PageSummarySchema) })),
    /**
     * Pages of the workspace whose title or body contains `query`, ignoring case; no
     * bodies; at most PAGE_SEARCH_RESULTS_MAX.
     */
    search: oc
      .input(workspaceTarget.extend({ query: PageSearchQueryInput }))
      .output(z.object({ pages: z.array(PageSummarySchema) })),
    get: oc.input(pageTarget).output(z.object({ page: PageSchema })),
    create: oc
      .errors(limitErrors)
      .input(
        spaceTarget.extend({
          parentId: Id.nullable().default(null),
          title: PageTitleInput,
          body: PageBodyInput.default(""),
        }),
      )
      .output(z.object({ page: PageSchema })),
    /** An owner edit; CONFLICT when `revision` is stale, so a bot edit is never overwritten. */
    update: oc
      .input(
        pageTarget.extend({
          revision: z.number().int().min(1),
          title: PageTitleInput.optional(),
          body: PageBodyInput.optional(),
        }),
      )
      .output(z.object({ page: PageSchema })),
    /**
     * Moves a page (and its subpages) to `index` among `parentId`'s children.
     * BAD_REQUEST into its own subtree; LIMIT_REACHED "depth" when too deep.
     */
    move: oc
      .errors(limitErrors)
      .input(pageTarget.extend({ parentId: Id.nullable(), index: z.number().int().min(0) }))
      .output(z.object({ pages: z.array(PageSummarySchema) })),
    /** Deletes the page and its subpages. */
    delete: oc.input(pageTarget).output(ok),
  },
  /**
   * Skills from the built-in library on a bot. Never gated: a starter task
   * that needs a plan is skipped, and the skill is added anyway.
   */
  skills: {
    /** The bot's skills, in the order they were added. */
    list: oc.input(botTarget).output(z.object({ skills: z.array(BotSkillSchema) })),
    /** Idempotent: a skill already on the bot is returned and creates nothing again. */
    add: oc.errors(limitErrors).input(AddSkillInput).output(AddSkillResultSchema),
    update: oc
      .input(skillTarget.extend({ enabled: z.boolean() }))
      .output(z.object({ skill: BotSkillSchema })),
    /** Tasks and pages its starter kit created stay with the bot. */
    remove: oc.input(skillTarget).output(ok),
  },
  /**
   * The owner's rules, which every bot of the account follows. Never gated:
   * they cost no compute.
   */
  rules: {
    /** In the order they were set. */
    list: oc.input(workspaceTarget).output(z.object({ rules: z.array(RuleSchema) })),
    create: oc
      .errors(limitErrors)
      .input(CreateRuleInput)
      .output(z.object({ rule: RuleSchema })),
    delete: oc.input(ruleTarget).output(ok),
  },
  system: {
    status: oc.output(SystemStatusSchema),
  },
};

export type AppContract = typeof appContract;
