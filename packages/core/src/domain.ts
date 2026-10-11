import type {
  BotCharacter,
  Inference,
  MessageBlock,
  MessageRole,
  PageAuthor,
  PlanId,
  PlanTerm,
  RulePolicy,
  RunStatus,
  ScheduleDay,
  ScheduleEffort,
  ScheduleOutcome,
  SkillId,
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

export interface Bot {
  id: string;
  userId: string;
  name: string;
  description: string;
  character: BotCharacter;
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
  /** Set only on the user message a schedule fired: the owner did not send it. */
  scheduleId?: string;
  /** Recorded on bot messages when written: whether the model ran confidentially. */
  inference?: Inference;
  createdAt: Date;
}

export interface Run {
  id: string;
  botId: string;
  status: RunStatus;
  /** Clamped and secret-sanitized before storage. */
  error?: string;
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
