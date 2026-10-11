import type { BotEvent, ScheduleOutcome, SkillId } from "@hush/contracts";
import type { AgentCardsRepo } from "./agent-cards.js";
import type { AgentMailBindingRepo } from "./agent-mail-bindings.js";
import type {
  Bot,
  BotSkill,
  EgressGrant,
  LocalComputerGrant,
  Message,
  OwnerRule,
  Page,
  Run,
  Schedule,
  Session,
  Space,
  Subscription,
  Team,
  TeamInvite,
  TeamMember,
  User,
  WorkspaceEgressGrant,
} from "./domain.js";

/** Thrown by `TeamRepo.create` when the owner already has a team. */
export class TeamExistsError extends Error {
  constructor() {
    super("Team already exists");
    this.name = "TeamExistsError";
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
  /** Insert-if-absent so a retried blank-session open cannot reset its title or task. */
  createTaskSession(bot: Bot): Promise<Bot>;
  /** Compare-and-set: only an untouched default sub task may adopt its first message. */
  initializeTaskSession(id: string, name: string, task: string): Promise<void>;
  rename(id: string, name: string): Promise<void>;
  findById(id: string): Promise<Bot | null>;
  listByUserId(userId: string): Promise<Bot[]>;
  /** Every bot, for process-wide bookkeeping such as adopting running computers. */
  listAll(): Promise<Bot[]>;
}

export interface MessageRepo {
  /** Allocates the next per-bot seq and stores the built message atomically. */
  append(botId: string, build: (seq: number) => Message): Promise<Message>;
  /**
   * Stores a reply's blocks and inference as they stand (a running reply is
   * written at each block boundary); a no-op when the message is gone.
   */
  update(message: Message): Promise<void>;
  findByClientNonce(botId: string, clientNonce: string): Promise<Message | null>;
  /** The highest persisted per-bot sequence, without loading the history. */
  findLatestByBot(botId: string): Promise<Message | null>;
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

export interface Repos {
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
}
