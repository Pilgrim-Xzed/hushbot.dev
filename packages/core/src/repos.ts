import type {
  BotEvent,
  MarketingItemChannel,
  MarketingItemStatus,
  PauseReason,
  ScheduleOutcome,
  SkillId,
} from "@hush/contracts";
import type { AgentCardsRepo } from "./agent-cards.js";
import type { AgentMailBindingRepo } from "./agent-mail-bindings.js";
import type { ChannelRepo } from "./channel-repo.js";
import type { CodingRepo } from "./coding-repo.js";
import type {
  Bot,
  BotSkill,
  ComputerSignIn,
  Connection,
  EgressGrant,
  LocalComputerGrant,
  MarketingAutopilot,
  MarketingItem,
  Message,
  OwnerRule,
  Page,
  Run,
  Schedule,
  Session,
  Space,
  StandingGrant,
  Subscription,
  Team,
  TeamInvite,
  TeamMember,
  User,
  WorkspaceEgressGrant,
} from "./domain.js";
import type { SecretRepo } from "./secret-vault.js";
import type { SeoRepo } from "./seo-repo.js";

/** Thrown by `TeamRepo.create` when the owner already has a team. */
export class TeamExistsError extends Error {
  constructor() {
    super("Team already exists");
    this.name = "TeamExistsError";
  }
}

/** Thrown by `MarketingItemRepo.update` when the stored version moved on (or the item is gone). */
export class MarketingItemConflictError extends Error {
  constructor() {
    super("Item changed");
    this.name = "MarketingItemConflictError";
  }
}

/** Thrown by `ConnectionRepo.update` when the stored version moved on (or the row is gone). */
export class ConnectionConflictError extends Error {
  constructor() {
    super("Connection changed");
    this.name = "ConnectionConflictError";
  }
}

export interface UserRepo {
  create(user: User): Promise<void>;
  /** Stores a new user and its first session atomically (onboarding). */
  createWithSession(user: User, session: Session): Promise<void>;
  findById(id: string): Promise<User | null>;
  findByAccountHash(accountHash: string): Promise<User | null>;
  /** Sets `backupConfirmedAt` only when it is still null; a no-op otherwise. */
  markBackupConfirmed(userId: string, at: Date): Promise<void>;
}

export interface SessionRepo {
  create(session: Session): Promise<void>;
  findByTokenHash(tokenHash: string): Promise<Session | null>;
  delete(tokenHash: string): Promise<void>;
  /** Moves a session's expiry (renewal); a no-op for unknown sessions. */
  touch(tokenHash: string, expiresAt: Date): Promise<void>;
  /** Deletes every session with expiresAt <= now; returns how many. */
  deleteExpired(now: Date): Promise<number>;
}

export interface TeamRepo {
  /** Throws TeamExistsError when the owner already has a team. */
  create(team: Team): Promise<void>;
  findByOwnerId(ownerId: string): Promise<Team | null>;
  findById(id: string): Promise<Team | null>;
  listForUser(userId: string): Promise<Team[]>;
  rename(id: string, ownerId: string, name: string): Promise<Team | null>;
  listMembers(teamId: string): Promise<TeamMember[]>;
  findMember(teamId: string, userId: string): Promise<TeamMember | null>;
  createInvite(invite: TeamInvite): Promise<void>;
  listInvites(teamId: string, now: Date): Promise<TeamInvite[]>;
  revokeInvite(teamId: string, inviteId: string, at: Date): Promise<boolean>;
  /** Claim a live invitation and insert membership atomically; a failure consumes neither. */
  acceptInvite(
    tokenHash: string,
    userId: string,
    memberId: string,
    at: Date,
  ): Promise<
    { status: "joined"; team: Team } | { status: "unavailable" } | { status: "already_member" }
  >;
  removeMember(teamId: string, memberId: string): Promise<boolean>;
  leave(teamId: string, userId: string): Promise<boolean>;
}

export interface SubscriptionRepo {
  findByTeamId(teamId: string): Promise<Subscription | null>;
  /** Creates or replaces the team's subscription (one per team). */
  save(subscription: Subscription): Promise<void>;
}

export interface BotRepo {
  create(bot: Bot): Promise<void>;
  /** Insert-if-absent for a root creation retry; never resets existing bot settings. */
  createOnce(bot: Bot): Promise<Bot>;
  /**
   * Finish a pending template atomically: its dedicated space, pages, initial
   * skills, and ready flag. Ready bots return without writes. Validate ownership
   * and the reserved space linkage; never overwrite existing user content, and
   * never re-add a skill the owner removed (insert-if-absent per skill).
   */
  completeTemplateSetup(input: {
    botId: string;
    userId: string;
    space: Space;
    pages: Page[];
    skills: BotSkill[];
  }): Promise<Bot>;
  /** Insert-if-absent so a retried blank-session open cannot reset its title or task. */
  createTaskSession(bot: Bot): Promise<Bot>;
  /** Compare-and-set: only an untouched default sub task may adopt its first message. */
  initializeTaskSession(id: string, name: string, task: string): Promise<void>;
  /** Compare-and-set: shelves an open task session (never a root bot); a no-op once archived. */
  archive(id: string, at: Date): Promise<void>;
  /** Compare-and-set: reinstates an archived task session; a no-op while it is open. */
  restore(id: string): Promise<void>;
  rename(id: string, name: string): Promise<void>;
  findById(id: string): Promise<Bot | null>;
  /** Every owned bot, archived task sessions included; callers filter on archivedAt. */
  listByUserId(userId: string): Promise<Bot[]>;
  /** Every bot, for process-wide bookkeeping such as adopting running computers. */
  listAll(): Promise<Bot[]>;
}

export interface MessageRepo {
  /**
   * Allocates the next per-bot seq and stores the built message atomically. A
   * user message whose `clientNonce` the bot already holds is refused and
   * consumes no seq (Prisma: the `(botId, clientNonce)` unique index, P2002).
   */
  append(botId: string, build: (seq: number) => Message): Promise<Message>;
  /**
   * Stores a reply's blocks, inference and context tokens as they stand (a
   * running reply is written at each block boundary); a no-op when the
   * message is gone.
   */
  update(message: Message): Promise<void>;
  findByClientNonce(botId: string, clientNonce: string): Promise<Message | null>;
  /**
   * The highest persisted per-bot sequence, without loading the history;
   * `spoken` passes over the messages of silent scheduled occurrences.
   */
  findLatestByBot(botId: string, options?: { spoken?: boolean }): Promise<Message | null>;
  /** Ordered by seq ascending. */
  listByBot(botId: string): Promise<Message[]>;
}

export interface RunRepo {
  create(run: Run): Promise<void>;
  findById(id: string): Promise<Run | null>;
  /** The queued or running run for a bot, if any. */
  findActiveByBot(botId: string): Promise<Run | null>;
  /** The most recently created run for a bot, any status. */
  findLatestByBot(botId: string): Promise<Run | null>;
  /** Every queued or running run, across bots (startup reconciliation). */
  listActive(): Promise<Run[]>;
  update(run: Run): Promise<void>;
  /** How many of the bot's runs were created at or after `since`, any status. */
  countByBotSince(botId: string, since: Date): Promise<number>;
}

export interface MarketingItemFilter {
  status?: readonly MarketingItemStatus[];
  /** Only items of this channel. */
  channel?: MarketingItemChannel;
  /** Only items created at or after this instant. */
  createdSince?: Date;
  /** Only items at this connected destination. */
  destinationId?: string;
}

export interface MarketingItemRepo {
  /** Throws when the id is taken; callers make ids deterministic and check first. */
  create(item: MarketingItem): Promise<void>;
  findById(id: string): Promise<MarketingItem | null>;
  /** Newest first (createdAt, then id, descending), at most `limit` (MARKETING_ITEMS_LIST_MAX). */
  listByBot(botId: string, filter?: MarketingItemFilter, limit?: number): Promise<MarketingItem[]>;
  /**
   * Compare-and-set: stores the item with `version + 1` only while the stored
   * row still has `item.version`, and returns what was stored. Throws
   * MarketingItemConflictError otherwise, and for a missing item.
   */
  update(item: MarketingItem): Promise<MarketingItem>;
  /**
   * The items the scan picks up (`nextMarketingScanAt` at or before `now`),
   * earliest due first, at most `limit`: published items whose next liveness
   * check is due (`nextMarketingCheckAt`), authorized api items whose
   * delivery is due, at `scheduledFor`, or, without one, once
   * MARKETING_DELIVERY_RESCAN_MS passed since `updatedAt` (a queue that lost
   * the job on a restart), and delivering api items once DELIVERY_STUCK_MS
   * passed since `updatedAt` (a delivery a crash cut short).
   */
  listDue(now: Date, limit?: number): Promise<MarketingItem[]>;
  /**
   * The first-post rule: true when one of the bot's items on `channel` that
   * autopilot could carry (`scopeForItem` not null: an X post or a CMS
   * article) is "published" or "removed" and the owner sent it, by an
   * approval in the Feed (`approvedAt`) or on a card (`blockId`). Items that
   * went out under a mandate alone never count.
   */
  hasOwnerPublished(botId: string, channel: MarketingItemChannel): Promise<boolean>;
  /**
   * Autopilot fees on the channel, in millicents, for the rolling window that
   * starts at `since`: the `chargedMillicents` of the bot's items on the
   * channel that carry a `grantId` and no `approvedAt`, by `publishedAt` at or
   * after `since`. On X it adds, at `xThreadMillicents(body)` each, the same
   * kind of items still "scheduled" (reserved, whenever created) or
   * "delivering" (being sent, with no receipt to charge yet), and those that
   * "failed" with "network" (they may have posted), by `updatedAt` at or after
   * `since`. The owner's own approvals are their spend, never counted.
   */
  autopilotSpentMillicents(
    botId: string,
    channel: MarketingItemChannel,
    since: Date,
  ): Promise<number>;
}

export interface EventRepo {
  /** Allocates the next per-bot seq and stores the built event atomically. */
  append(botId: string, build: (seq: number) => BotEvent): Promise<BotEvent>;
  /** Events with seq > afterSeq, ordered by seq ascending. */
  listSince(botId: string, afterSeq: number): Promise<BotEvent[]>;
  /** Latest allocated seq for a bot (0 when none). */
  latestSeq(botId: string): Promise<number>;
  /** Drops a finished run's transient events (desktop actions). */
  pruneTransient(botId: string, runId: string): Promise<void>;
}

export interface LocalGrantRepo {
  /** The bot's grant, revoked or not, or null when it was never granted. */
  findByBot(botId: string): Promise<LocalComputerGrant | null>;
  /** Creates or replaces the bot's grant (re-allow clears `revokedAt`). */
  upsert(grant: LocalComputerGrant): Promise<void>;
  /** Marks the bot's grant revoked; a no-op when there is none. */
  revoke(botId: string, revokedAt: Date): Promise<void>;
}

export interface EgressGrantRepo {
  /** A workspace choice overrides older per-bot grants, even when revoked. */
  findByWorkspace(userId: string): Promise<WorkspaceEgressGrant | null>;
  upsertWorkspace(grant: WorkspaceEgressGrant): Promise<void>;
  revokeWorkspace(userId: string, revokedAt: Date): Promise<void>;
  /** The bot's grant, revoked or not, or null when it was never granted. */
  findByBot(botId: string): Promise<EgressGrant | null>;
  /** The owner's unrevoked grants across their bots, by createdAt ascending, then bot id. */
  listActiveByUser(userId: string): Promise<EgressGrant[]>;
  /** Creates or replaces the bot's grant, link id included (re-allow clears `revokedAt`). */
  upsert(grant: EgressGrant): Promise<void>;
  /** Marks the bot's grant revoked; a no-op when there is none. */
  revoke(botId: string, revokedAt: Date): Promise<void>;
}

/** What a won claim writes: the advanced occurrence and how the due one went. */
export interface ScheduleClaimPatch {
  nextRunAt: Date;
  lastRunAt: Date | null;
  lastOutcome: ScheduleOutcome | null;
  updatedAt: Date;
}

export interface ScheduleRepo {
  create(schedule: Schedule): Promise<void>;
  /** Null for unknown ids and for another bot's schedule. */
  findById(botId: string, id: string): Promise<Schedule | null>;
  /** Ordered by createdAt ascending, then id. */
  listByBot(botId: string): Promise<Schedule[]>;
  /** Replaces the bot's stored schedule; a no-op when it is gone. */
  update(schedule: Schedule): Promise<void>;
  /** A no-op for unknown ids and for another bot's schedule. */
  delete(botId: string, id: string): Promise<void>;
  /** Enabled schedules with nextRunAt <= now, ordered by nextRunAt then id, at most `limit`. */
  listDue(now: Date, limit: number): Promise<Schedule[]>;
  /**
   * Compare-and-set: applies the patch only while the schedule is enabled and
   * its nextRunAt still equals `expectedNextRunAt`. True when this caller won,
   * so an occurrence is claimed at most once, across processes too.
   */
  claim(id: string, expectedNextRunAt: Date, patch: ScheduleClaimPatch): Promise<boolean>;
  /** Records how the claimed occurrence went; a no-op when the schedule is gone. */
  setOutcome(id: string, outcome: ScheduleOutcome, updatedAt: Date): Promise<void>;
}

export interface SpaceRepo {
  create(space: Space): Promise<void>;
  /** Null for unknown ids and for another workspace's space. */
  findById(teamId: string, id: string): Promise<Space | null>;
  /** Ordered by createdAt ascending, then id. */
  listByTeamId(teamId: string): Promise<Space[]>;
  /** Replaces the workspace's stored space; a no-op when it is gone. */
  update(space: Space): Promise<void>;
  /** Removes the space and all its pages; a no-op for unknown ids and another workspace's space. */
  delete(teamId: string, id: string): Promise<void>;
}

export interface PageRepo {
  create(page: Page): Promise<void>;
  /** Null for unknown ids and for another workspace's page. */
  findById(teamId: string, id: string): Promise<Page | null>;
  /**
   * Every page of the space, bodies included (callers strip them for the
   * wire): root pages first, then by parent, position and id.
   */
  listBySpace(teamId: string, spaceId: string): Promise<Page[]>;
  countBySpace(teamId: string, spaceId: string): Promise<number>;
  /**
   * The workspace's pages whose title or body contains `query`, ignoring case, most
   * recently updated first (then id), at most `limit`.
   */
  searchByTeamId(teamId: string, query: string, limit: number): Promise<Page[]>;
  /**
   * Compare-and-set: stores the page only while the stored one (of the same
   * workspace) still has `expectedRevision`. True when it was written.
   */
  update(page: Page, expectedRevision: number): Promise<boolean>;
  /** Deletes the workspace's pages among `ids`; others' and unknown ids are ignored. */
  deleteMany(teamId: string, ids: readonly string[]): Promise<void>;
}

export interface RuleRepo {
  create(rule: OwnerRule): Promise<void>;
  /** Ordered by createdAt ascending, then id. */
  listByUser(userId: string): Promise<OwnerRule[]>;
  countByUser(userId: string): Promise<number>;
  /** A no-op for unknown ids and for another account's rule. */
  delete(userId: string, id: string): Promise<void>;
}

export interface BotSkillRepo {
  /** Ordered by createdAt ascending, then skill id. */
  listByBot(botId: string): Promise<BotSkill[]>;
  /** Null when the bot doesn't have the skill. */
  find(botId: string, skillId: SkillId): Promise<BotSkill | null>;
  /**
   * Adds the skill to its bot, or, when the bot already has it, stores its
   * enabled and updatedAt, keeping when it was added.
   */
  upsert(skill: BotSkill): Promise<void>;
  /** Stores enabled and updatedAt of the bot's skill; a no-op when the bot doesn't have it. */
  update(skill: BotSkill): Promise<void>;
  /** A no-op when the bot doesn't have the skill. */
  delete(botId: string, skillId: SkillId): Promise<void>;
}

export interface ConnectionRepo {
  /** Throws when the id is taken; callers make ids unguessable. */
  create(connection: Connection): Promise<void>;
  /** Null for unknown ids and for another bot's connection. */
  findById(botId: string, id: string): Promise<Connection | null>;
  /** The pending connection a callback's state names; null once the state was consumed. */
  findByStateHash(stateHash: string): Promise<Connection | null>;
  /** Ordered by createdAt ascending, then id; revoked ones included. */
  listByBot(botId: string): Promise<Connection[]>;
  /** Every connection across the owner's bots, in the same order. */
  listByUser(userId: string): Promise<Connection[]>;
  /**
   * Compare-and-set: stores the connection as given (an absent optional
   * field clears its column) with `version + 1` only while the stored row
   * still has `connection.version`, and returns what was stored. Throws
   * ConnectionConflictError otherwise, and for a missing row.
   */
  update(connection: Connection): Promise<Connection>;
}

export interface StandingGrantRepo {
  /** Throws when the id is taken. */
  create(grant: StandingGrant): Promise<void>;
  /** Null for unknown ids and for another bot's grant. */
  findById(botId: string, id: string): Promise<StandingGrant | null>;
  /** Newest first (createdAt, then id, descending); revoked and expired ones included. */
  listByBot(botId: string): Promise<StandingGrant[]>;
  /**
   * Replaces the bot's stored grant; a no-op when it is gone. A blind write:
   * card grants only. Mandates change through `pause` and `revoke`.
   */
  update(grant: StandingGrant): Promise<void>;
  /**
   * Targeted: writes only `pausedAt` and `pauseReason` (null clears either,
   * and a cleared one reads absent; both null is a resume) of the bot's
   * grant, and only while it is unrevoked, so a stale read can never bring a
   * revoked mandate back. True when it wrote.
   */
  pause(botId: string, id: string, at: Date | null, reason: PauseReason | null): Promise<boolean>;
  /**
   * Targeted: writes only `revokedAt` (and `pauseReason`, when given) of the
   * bot's grant, and only while it is unrevoked. True when this call revoked
   * it; false when it was already revoked or is gone.
   */
  revoke(botId: string, id: string, at: Date, reason?: "stops"): Promise<boolean>;
  /**
   * How many of the bot's items carry the grant's id (`grantId`) and were
   * created since 00:00 UTC of `now`: the ones the grant covered. An item the
   * owner approved in the Feed or on a card carries none, so it never counts.
   */
  countUsedToday(grant: Pick<StandingGrant, "id" | "botId">, now: Date): Promise<number>;
}

export interface MarketingAutopilotRepo {
  /** The bot's settings row, or null before its first save. */
  find(botId: string): Promise<MarketingAutopilot | null>;
  /**
   * Compare-and-set. `expectedVersion` null creates the row and fails when one
   * exists; a number stores it only while the stored row still has that
   * version. The stored row gets version `(expectedVersion ?? 0) + 1` (1 on
   * create, whatever `row.version` says) and keeps its first `createdAt`;
   * returns what was stored. Throws MarketingAutopilotConflictError otherwise.
   */
  save(row: MarketingAutopilot, expectedVersion: number | null): Promise<MarketingAutopilot>;
}

export interface Repos {
  channels: ChannelRepo;
  coding: CodingRepo;
  seo: SeoRepo;
  computerSignIns: ComputerSignInRepo;
  agentMailBindings: AgentMailBindingRepo;
  agentCards: AgentCardsRepo;
  users: UserRepo;
  sessions: SessionRepo;
  teams: TeamRepo;
  subscriptions: SubscriptionRepo;
  bots: BotRepo;
  messages: MessageRepo;
  runs: RunRepo;
  events: EventRepo;
  localGrants: LocalGrantRepo;
  egressGrants: EgressGrantRepo;
  schedules: ScheduleRepo;
  spaces: SpaceRepo;
  pages: PageRepo;
  skills: BotSkillRepo;
  rules: RuleRepo;
  marketingItems: MarketingItemRepo;
  connections: ConnectionRepo;
  secrets: SecretRepo;
  standingGrants: StandingGrantRepo;
  marketingAutopilot: MarketingAutopilotRepo;
}

export class ComputerSignInConflictError extends Error {
  constructor() {
    super("A private sign-in is already in progress.");
    this.name = "ComputerSignInConflictError";
  }
}

export interface ComputerSignInRepo {
  findByUserId(userId: string): Promise<ComputerSignIn | null>;
  /** Inserts only when this owner has no hold; throws ComputerSignInConflictError otherwise. */
  create(row: ComputerSignIn): Promise<void>;
  /** An older completion can never release a newer private sign-in. */
  delete(userId: string, expectedId: string): Promise<boolean>;
  /**
   * Holds due for a reminder (unreminded, `lastInputAt <= remindSince`) or
   * for release (`lastInputAt <= releaseSince`), oldest `lastInputAt` first.
   */
  listIdle(remindSince: Date, releaseSince: Date): Promise<ComputerSignIn[]>;
  /**
   * Records owner input and clears the reminder, only when `lastInputAt <=
   * unlessAfter` or a reminder stands; true when written.
   */
  touch(userId: string, expectedId: string, at: Date, unlessAfter: Date): Promise<boolean>;
  /** Marks the reminder once; false when one already stands or the hold is gone. */
  remind(userId: string, expectedId: string, at: Date): Promise<boolean>;
}

/** The connections hub's slice of the repositories, for a store that builds it apart. */
export type ConnectionRepos = Pick<Repos, "connections" | "secrets" | "standingGrants">;
