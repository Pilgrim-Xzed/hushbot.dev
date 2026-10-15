import type {
  BotCharacter,
  BotTemplateId,
  BotTemplateSetup,
  ComputerAppId,
  ConnectionKind,
  ConnectionProvider,
  ConnectionStatus,
  DeliveryFailure,
  Destination,
  Inference,
  ItemNeed,
  MarketingItemChannel,
  MarketingItemKind,
  MarketingItemPath,
  MarketingItemStatus,
  MessageBlock,
  MessageRole,
  PageAuthor,
  PauseReason,
  PlanId,
  PlanTerm,
  RulePolicy,
  RunStatus,
  ScheduleDay,
  ScheduleEffort,
  ScheduleOutcome,
  SkillId,
  StandingGrantScope,
  MarketingItemCheck as WireMarketingItemCheck,
} from "@hush/contracts";

export interface User {
  id: string;
  accountHash: string;
  createdAt: Date;
  /** When the owner confirmed saving the account number (or proved it by logging in). */
  backupConfirmedAt: Date | null;
}

export interface Session {
  tokenHash: string;
  userId: string;
  createdAt: Date;
  expiresAt: Date;
}

/** A private sign-in holds the owner's shared computer. No credentials or account labels. */
export interface ComputerSignIn {
  id: string;
  userId: string;
  botId: string;
  appId: ComputerAppId;
  requestBlockId: string | null;
  startedAt: Date;
  /** Timestamps of owner input only. */
  lastInputAt: Date;
  remindedAt: Date | null;
}

export interface Bot {
  id: string;
  userId: string;
  name: string;
  description: string;
  character: BotCharacter;
  templateId?: BotTemplateId;
  templateSpaceId?: string;
  templateSetup?: BotTemplateSetup;
  parentBotId?: string;
  task?: string;
  createdAt: Date;
}

export interface Message {
  id: string;
  botId: string;
  seq: number;
  role: MessageRole;
  blocks: MessageBlock[];
  runId?: string;
  /** Idempotency key for user sends; absent on bot messages. */
  clientNonce?: string;
  /** Scheduled occurrences and owner continuations that retain scheduled permissions. */
  scheduleId?: string;
  /** Recorded on bot messages when written: whether the model ran confidentially. */
  inference?: Inference;
  /** Set on bot messages: tokens in the model's context after its latest call (input plus output). */
  contextTokens?: number;
  createdAt: Date;
}

/**
 * What the client that sent a run's prompt can show, and what its owner
 * chose for the reply; only the sender knows. Stored with the run, so one
 * that waits its turn behind another starts as it was sent, whoever starts it.
 */
export interface RunStartOptions {
  /**
   * It shows the bot's questions, so the bot may ask one. Off unless said:
   * a client from before questions would drop the question and leave the
   * reply waiting on an answer nobody can see.
   */
  questions?: boolean;
  /** This client can render native product-marketing review cards. */
  marketingCards?: boolean;
  /** Client can render contextual browser app requests and respond durably. */
  appRequests?: boolean;
  /** The model the owner picked for this reply; the default when absent or not on offer. */
  model?: string;
  /** The owner's effort for this reply: its step budget and reasoning. Absent keeps the runtime's. */
  effort?: ScheduleEffort;
  /**
   * The owner isn't waiting to review: no question or marketing card, the
   * bot decides those itself. Sign-ins, passwords, codes and human checks
   * still go to the owner.
   */
  autoApprove?: boolean;
  /**
   * A scheduled sub task's share of its parent's step budget, set by the
   * delegate tool; ignored for any other run.
   */
  maxSteps?: number;
}

export interface Run {
  id: string;
  botId: string;
  status: RunStatus;
  /** Clamped and secret-sanitized before storage. */
  error?: string;
  /** Metering, written when the run settles: tool calls plus model turns, and tokens used. */
  steps?: number;
  tokens?: number;
  /** How its sender asked for the reply; written once, with the run. Absent: the defaults. */
  options?: RunStartOptions;
  createdAt: Date;
  finishedAt?: Date;
}

/**
 * The owner's consent for a bot to use their own machine ("your computer").
 * Keyed on an opaque, device-generated id — never a hostname or any other PII
 * (privacy invariant #1). Revocable: a set `revokedAt` ends access at once.
 * One active grant per bot in v0.
 */
export interface LocalComputerGrant {
  botId: string;
  deviceId: string;
  createdAt: Date;
  revokedAt: Date | null;
}

/**
 * The owner's consent for a bot's browser to reach the internet from their
 * own Mac ("Through your Mac"). Keyed on the consenting Mac's opaque,
 * device-generated id; nothing about its address is ever stored. `linkId`
 * names the Mac's link at the relay: fresh for every consent, never reused
 * after a revoke, and not a secret. Task sessions follow their parent's grant.
 */
export interface EgressGrant {
  botId: string;
  linkId: string;
  deviceId: string;
  createdAt: Date;
  revokedAt: Date | null;
}

/** The owner's routing choice for all current and future bots in their workspace. */
export interface WorkspaceEgressGrant {
  userId: string;
  linkId: string;
  deviceId: string;
  createdAt: Date;
  revokedAt: Date | null;
}

/**
 * A bot's recurring task: the bot runs `instruction` on its own at local
 * `time` on `days` in `timeZone`, at most once a day. The instruction is user
 * content and the time zone coarse location data: neither is ever logged.
 */
export interface Schedule {
  id: string;
  botId: string;
  instruction: string;
  /** Unique, non-empty, in SCHEDULE_DAYS order. */
  days: ScheduleDay[];
  /** Local wall time, "HH:MM" on a 24-hour clock. */
  time: string;
  /** IANA zone, stored per schedule only. */
  timeZone: string;
  enabled: boolean;
  /** The occurrence that fires next; null while disabled. */
  nextRunAt: Date | null;
  /** When the latest due occurrence was handled, whether it ran or was skipped. */
  lastRunAt: Date | null;
  /** How that occurrence went; null until it is recorded. */
  lastOutcome: ScheduleOutcome | null;
  /** Off: its runs get no computer tools and never boot the bot's computer. */
  useComputer: boolean;
  /** On: each run starts without the chat's earlier history. */
  freshStart: boolean;
  /** Sets each run's step budget. */
  effort: ScheduleEffort;
  /** Set by a bot template that owns this schedule (a CMO slot id); never by the owner. */
  slot?: string;
  /** The owner's model for these runs; the server's default when absent. */
  model?: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface MarketingItemCheck {
  at: Date;
  state: WireMarketingItemCheck["state"];
}

export interface MarketingItemMetrics {
  at: Date;
  /** Where the numbers came from ("hn"); never a credential or a URL with a handle. */
  source: string;
  values: Record<string, number>;
}

/**
 * One row of the CMO bot's work ledger: what it proposed, the owner
 * authorized, and a receipt or liveness check confirmed. The title and body
 * are user content: never logged. `version` is a compare-and-set counter the
 * repository bumps on every write; absent optional fields mean "not yet".
 */
export interface MarketingItem {
  id: string;
  botId: string;
  kind: MarketingItemKind;
  channel: MarketingItemChannel;
  status: MarketingItemStatus;
  path: MarketingItemPath;
  /** The connected destination an "api" item delivers to; absent for browser and handoff. */
  destinationId?: string;
  title: string;
  body: string;
  /** The Space page the body came from, at the revision read; a newer revision makes it stale. */
  pageId?: string;
  revision?: number;
  /** sha256 of `body`, lowercase hex. */
  bodyHash: string;
  /** The card block whose answer created it. */
  blockId?: string;
  rule?: string;
  scheduledFor?: Date;
  /** The destination's own id, in the shape `marketingItemUrl` expects for the channel. */
  remoteId?: string;
  /** Only for "site" and "cms": a page on the owner's own site. */
  url?: string;
  publishedAt?: Date;
  verifiedAt?: Date;
  checks: MarketingItemCheck[];
  metrics: MarketingItemMetrics[];
  estimateCents?: number;
  chargedCents?: number;
  /** Why the last delivery failed; a retry clears it. A published item keeps it when a thread broke midway. */
  failure?: DeliveryFailure;
  /** The standing grant it went out under; absent for an item a card or the owner approved. */
  grantId?: string;
  /** When the owner tapped Post or Publish in the Feed. */
  approvedAt?: Date;
  /** sha256 of the body the bot proposed, lowercase hex; differs from `bodyHash` once the owner edited it. */
  proposedHash?: string;
  /** Reddit only: the public community it goes to, e.g. "r/SaaS". */
  community?: string;
  /** Reddit only: the thread or comment it answers, `<post>` or `<post>/<comment>`; never its text. */
  inReplyTo?: string;
  /**
   * Delivery attempts in a row that broke before the provider was called (a
   * read that failed, say), 1 or 2; the third fails the item. Absent until
   * one breaks; any status change clears it. Never on the wire.
   */
  deliveryAttempts?: number;
  /**
   * Why a proposed item waits for the owner rather than going out on its own
   * (a hold code, ITEM_NEEDS). Set only while the status is "proposed"; every
   * move off proposed drops it.
   */
  needs?: ItemNeed;
  /** When the owner stopped it in Going out; counted toward the "stops" breaker. */
  stoppedAt?: Date;
  /** When the owner's Take down removed it, so the removal breaker never trips on it. */
  takenDownAt?: Date;
  /** What sending it (and any paid reads of it) cost, in millicents; autopilot X fees. */
  chargedMillicents?: number;
  /** X only: the ids of a thread's replies after the head (`remoteId`), in order, at most 5. */
  remoteParts?: string[];
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * A rule every bot of an account follows: when a bot wants to `action`, it
 * goes ahead ("allow") or asks its owner first ("ask"). Belongs to the
 * account, not a bot or team. The action is user content: never logged.
 */
export interface OwnerRule {
  id: string;
  userId: string;
  action: string;
  policy: RulePolicy;
  createdAt: Date;
}

/**
 * A workspace's knowledge zone: nested markdown pages shared by its owner
 * and every bot they own. The name is user content: never logged.
 */
export interface Space {
  id: string;
  teamId: string;
  name: string;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * A markdown page in a space, nested under `parentId` (null at the root). The
 * title and body are user content, whether the owner or the bot wrote them:
 * never logged or evented.
 */
export interface Page {
  id: string;
  teamId: string;
  spaceId: string;
  parentId: string | null;
  title: string;
  body: string;
  /** Order among the pages under the same parent. */
  position: number;
  /** Starts at 1 and bumps on every edit; the owner's saves are checked against it. */
  revision: number;
  /** Who made the latest edit. */
  updatedBy: PageAuthor;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * A skill from the built-in library on a bot. Holds no user content: the id
 * names first-party catalog text. A disabled skill stays on the bot, but the
 * bot doesn't see it until it is turned back on.
 */
export interface BotSkill {
  botId: string;
  skillId: SkillId;
  enabled: boolean;
  /** When the owner added it; a bot's skills list in this order. */
  createdAt: Date;
  updatedAt: Date;
}

/**
 * A workspace and billing unit. One team per owner for now; bots stay owned
 * by `Bot.userId`. The name is user content: never logged.
 */
export interface Team {
  id: string;
  ownerId: string;
  name: string;
  createdAt: Date;
}

/** Owners are implicit in Team.ownerId; each joined account has one anonymous membership. */
export interface TeamMember {
  id: string;
  teamId: string;
  userId: string;
  joinedAt: Date;
}

/** Invitation credentials are persisted only as hashes, never as shareable tokens. */
export interface TeamInvite {
  id: string;
  teamId: string;
  tokenHash: string;
  createdAt: Date;
  expiresAt: Date;
  revokedAt: Date | null;
  usedAt: Date | null;
}

/**
 * A team's purchased plan term. Never auto-renews: access ends at
 * `currentPeriodEnd` unless another term is bought.
 */
export interface Subscription {
  teamId: string;
  planId: PlanId;
  term: PlanTerm;
  /** The BillingProvider id that collected the latest term. */
  provider: string;
  currentPeriodEnd: Date;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * A verified sign-in to one of the owner's own accounts or properties, for
 * one bot. Holds ids and status only: the token blob and, while pending, the
 * PKCE verifier live in the vault, named here by opaque secret ids. Never a
 * handle, email, label or token. `version` is a compare-and-set counter the
 * repository bumps on every write.
 */
export interface Connection {
  id: string;
  botId: string;
  /** The owner, so account deletion can revoke everything; never on the wire. */
  userId: string;
  provider: ConnectionProvider;
  kind: ConnectionKind;
  status: ConnectionStatus;
  scopes: string[];
  /** The vault record holding the token blob; absent while pending and after a revoke. */
  secretId?: string;
  /** The provider's own names for the owner's collections, blogs, repos, sites or properties. */
  destinations: Destination[];
  /** The vault record holding the PKCE verifier while pending; absent once the callback ran. */
  pkceVerifierSecretId?: string;
  /** sha256 of the signed state `begin` issued, lowercase hex; single-use, absent once consumed. */
  stateHash?: string;
  /** When the provider's grant ends on its own; absent when it refreshes or never ends. */
  expiresAt?: Date;
  /** The last explicit Check or daily verify that found it live. */
  lastVerifiedAt: Date | null;
  revokedAt: Date | null;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * The owner's standing consent for a bot to act at one destination without a
 * card, under a daily cap, for at most thirty days: a publish card grants
 * drafts or pull requests (`cms_drafts`, `repo_prs`); an autopilot Allow is a
 * mandate (`x_posts`, `cms_publish`) under which X posts and live articles go
 * out after their hold. Never covers replies, comments, outreach, LinkedIn,
 * Reddit or Hacker News. A card grant's use is counted from the items created
 * under it (their `grantId`). The autopilot fields are set on mandates only.
 */
export interface StandingGrant {
  id: string;
  botId: string;
  scope: StandingGrantScope;
  destinationId: string;
  /** Items per day. */
  cap: number;
  expiresAt: Date;
  createdAt: Date;
  revokedAt: Date | null;
  /** Mandates only: how long each item waits in Going out. */
  holdMinutes?: number;
  /** Mandates only: the least time between two sends at the destination. */
  minGapMinutes?: number;
  /** x_posts only: X fees allowed per rolling 30 days, in millicents. */
  feeCapMillicents?: number;
  /** Mandates only: when a breaker paused it; absent while it runs (a store reads null as absent). */
  pausedAt?: Date | null;
  /** Mandates only: why a breaker paused it, or "stops" when three Stops ended it. */
  pauseReason?: PauseReason;
  /** Mandates only: the consent text version (CONSENT_VERSION) the owner allowed. */
  consentVersion?: number;
}

/**
 * A bot's autopilot settings: one row per bot, created at its first Allow or
 * change. Absent, the defaults stand (quiet 21:00 to 08:00 in the slots'
 * zone, no AI line, not paused). `version` is a compare-and-set counter the
 * repository sets on every save.
 */
export interface MarketingAutopilot {
  botId: string;
  /** Set while the owner paused the whole bot: nothing goes out on its own. */
  pausedAt: Date | null;
  /** All recurring CMO work is paused; individual schedule choices are retained. */
  workPausedAt: Date | null;
  /** Quiet hours as minutes of the slots' local day, 0 to 1439; equal means none. */
  quietFrom: number;
  quietTo: number;
  /** Live articles end with AI_DISCLOSURE_LINE. */
  discloseAi: boolean;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}
