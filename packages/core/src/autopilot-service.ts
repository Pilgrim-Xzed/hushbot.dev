import { randomUUID } from "node:crypto";
import type {
  AutopilotBlocked,
  AutopilotDestination,
  AutopilotRow,
  AutopilotScope,
  AutopilotView,
  DeliveryFailure,
  Destination,
  ItemNeed,
  MarketingItemChannel,
  PauseAutopilotInput,
  PauseReason,
  ResumeAutopilotInput,
  SetAutopilotInput,
  TurnOffAutopilotInput,
} from "@hush/contracts";
import {
  AllowAutopilotInput,
  AUTOPILOT_DAYS,
  AUTOPILOT_SCOPES,
  CMO_SLOT_IDS,
  CONSENT_VERSION,
  destinationAcceptsChannel,
  isAutopilotScope,
  isUnpublishProvider,
  localDateKey,
  QUIET_FROM_DEFAULT,
  QUIET_TO_DEFAULT,
  SCOPE_RULES,
  scopeForItem,
  xThreadMillicents,
} from "@hush/contracts";
import type { QuietHours, Route, SendDecision } from "./autopilot.js";
import {
  decide,
  FEE_WINDOW_MS,
  isMandatePaused,
  nextSendAt,
  STOPS_TO_ASK,
  STOPS_WINDOW_MS,
  sendDecision,
  sendTimeOf,
  sensitiveCodes,
  TAKEN_READ_MAX,
  TAKEN_WINDOW_MS,
} from "./autopilot.js";
import type { ChatDeps } from "./chat.js";
import { requireBot } from "./chat.js";
import { cmoAutopilotSetup } from "./cmo-autopilot-setup.js";
import { cmoTimeZone } from "./cmo-slots.js";
import type { ConnectionDeps } from "./connections.js";
import { findConnectedDestination, isConnectionConnected } from "./connections.js";
import type { Bot, MarketingAutopilot, MarketingItem, StandingGrant } from "./domain.js";
import { MandateRefusedError, MarketingAutopilotConflictError } from "./errors.js";
import type { JobQueue } from "./jobs.js";
import type { BotLocks } from "./locks.js";
import { createBotLocks } from "./locks.js";
import {
  enqueueMarketingDelivery,
  isMarketingItemExpired,
  isStandingGrantActive,
  marketingItemExpiryMs,
  returnMarketingItem,
  transitionMarketingItem,
  wireStandingGrant,
} from "./marketing-items.js";
import type { Repos } from "./repos.js";
import { MarketingItemConflictError } from "./repos.js";

/**
 * Autopilot (A§3, A§6.1): after one Allow per channel, the bot's X posts and
 * live articles go out on their own, each after a hold in Going out the owner
 * can stop. Everything here fails closed: with no mandate, no hub or a failed
 * read, an item waits for the owner's tap. Logs, events and errors carry
 * opaque ids and codes only, never a body, a title or a destination's name.
 *
 * Locks: every write to a mandate or the bot's settings runs under
 * `autopilotLockKey(botId)`. The proposal path takes it inside
 * `propose:{botId}:{channel}`, never the other way round. Locks are not
 * reentrant: a function documented as taking it is never called while
 * holding it.
 */
export type AutopilotDeps = Pick<ChatDeps, "repos" | "now"> & {
  locks: BotLocks;
  /** The connections hub; null or absent (a worker without one), nothing is sent and Allow is refused. */
  connections?: ConnectionDeps | null;
  /** Queues a scheduled item's delivery at its time; absent, the delivery scan finds it. */
  jobs?: Pick<JobQueue, "enqueue"> | null;
};

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
/** How long an ended mandate keeps its row's "ended" state. */
const ENDED_SHOWN_MS = 7 * DAY_MS;
/** What the view reads per channel: a month of items. */
const VIEW_WINDOW_MS = 31 * DAY_MS;
const VIEW_READ_MAX = 200;
const VIEW_DESTINATIONS_MAX = 100;
const DESTINATION_NAME_MAX = 120;
/** A slot run that stopped short shows on the card this long. */
const BLOCKED_SHOWN_MS = DAY_MS;
const BLOCKED_OUTCOMES: ReadonlySet<string> = new Set([
  "human_check",
  "needs_owner",
  "needs_plan",
  "waiting_app",
]);
const CMO_SLOTS: ReadonlySet<string> = new Set(CMO_SLOT_IDS);
/** Hold codes code lifts on its own once the cause clears (A§3.9). */
const REGATED: ReadonlySet<string> = new Set<ItemNeed>(["paused", "budget", "first_post"]);
/** The skill each scope needs on the bot. */
const SCOPE_SKILLS = { x_posts: "x", cms_publish: "articles" } as const;

/** The lock every autopilot write of the bot runs under. */
export function autopilotLockKey(botId: string): string {
  return `autopilot:${botId}`;
}

/** Without a hub the jobs have no shared locks; one set for this process keeps them apart. */
const JOB_LOCKS = createBotLocks();

/**
 * The autopilot deps a background job runs with: the hub's shared locks (the
 * same the router holds), or, with no hub, this process's own (then nothing
 * is sent at all, and every grant write is a targeted one anyway).
 */
export function autopilotJobDeps(deps: {
  repos: Repos;
  now: () => Date;
  connections?: ConnectionDeps | null;
}): AutopilotDeps {
  const hub = deps.connections ?? null;
  return { repos: deps.repos, now: deps.now, locks: hub?.locks ?? JOB_LOCKS, connections: hub };
}

/**
 * The bot's settings as stored, or, before the first save, the defaults
 * (quiet 21:00 to 08:00, no AI line, not paused) at version 0 with `now` as
 * their dates. Version 0 is what a `set` against no row carries.
 */
export async function autopilotSettings(
  deps: Pick<AutopilotDeps, "repos" | "now">,
  botId: string,
): Promise<MarketingAutopilot> {
  const stored = await deps.repos.marketingAutopilot.find(botId);
  if (stored) return stored;
  const now = deps.now();
  return {
    botId,
    pausedAt: null,
    workPausedAt: null,
    quietFrom: QUIET_FROM_DEFAULT,
    quietTo: QUIET_TO_DEFAULT,
    discloseAi: false,
    version: 0,
    createdAt: now,
    updatedAt: now,
  };
}

/** Saves the settings by compare-and-set on the version read (0: the row doesn't exist yet). */
async function saveSettings(
  deps: Pick<AutopilotDeps, "repos">,
  row: MarketingAutopilot,
  readVersion: number,
): Promise<MarketingAutopilot> {
  return deps.repos.marketingAutopilot.save(row, readVersion === 0 ? null : readVersion);
}

function publishingPaused(settings: MarketingAutopilot): boolean {
  return Boolean(settings.pausedAt || settings.workPausedAt);
}

function quietOf(settings: Pick<MarketingAutopilot, "quietFrom" | "quietTo">): QuietHours {
  return { from: settings.quietFrom, to: settings.quietTo };
}

/** The bot's live mandates of the scope (one, unless a crash left two), newest first. */
async function liveMandates(
  deps: Pick<AutopilotDeps, "repos">,
  botId: string,
  scope: AutopilotScope,
  now: Date,
): Promise<StandingGrant[]> {
  return (await deps.repos.standingGrants.listByBot(botId)).filter(
    (grant) => grant.scope === scope && isStandingGrantActive(grant, now),
  );
}

/** The scope's live mandate: the newest live one. */
async function liveMandate(
  deps: Pick<AutopilotDeps, "repos">,
  botId: string,
  scope: AutopilotScope,
  now: Date,
): Promise<StandingGrant | null> {
  return (await liveMandates(deps, botId, scope, now))[0] ?? null;
}

/**
 * Whether the destination is connected right now and carries the channel.
 * Reads the stored connection only: routing needs no hub, sending does.
 */
async function destinationConnected(
  deps: Pick<AutopilotDeps, "repos" | "now">,
  botId: string,
  destinationId: string,
  channel: MarketingItemChannel,
): Promise<boolean> {
  const found = await findConnectedDestination(deps, { botId, destinationId });
  return found !== null && destinationAcceptsChannel(found.destination, channel);
}

/**
 * The other send times at the destination, the item's own left out: what a
 * new send is spaced against and counted with under the daily cap.
 */
async function takenAt(
  deps: Pick<AutopilotDeps, "repos">,
  botId: string,
  destinationId: string,
  excludeId: string | null,
  now: Date,
): Promise<Date[]> {
  const items = await deps.repos.marketingItems.listByBot(
    botId,
    { destinationId, createdSince: new Date(now.getTime() - TAKEN_WINDOW_MS) },
    TAKEN_READ_MAX,
  );
  const taken: Date[] = [];
  for (const item of items) {
    if (item.id === excludeId) continue;
    const at = sendTimeOf(item);
    if (at) taken.push(at);
  }
  return taken;
}

/** What the scope's items cost on X this window, in millicents; zero elsewhere. */
async function spentOn(
  deps: Pick<AutopilotDeps, "repos">,
  botId: string,
  scope: AutopilotScope,
  now: Date,
): Promise<number> {
  if (scope !== "x_posts") return 0;
  return deps.repos.marketingItems.autopilotSpentMillicents(
    botId,
    "x",
    new Date(now.getTime() - FEE_WINDOW_MS),
  );
}

/** One draft's X price in millicents; zero for an article. */
function estimateOf(scope: AutopilotScope, body: string): number {
  return scope === "x_posts" ? xThreadMillicents(body) : 0;
}

/** The items queued ("scheduled") at the destination. */
async function queuedAt(
  deps: Pick<AutopilotDeps, "repos">,
  botId: string,
  destinationId: string,
): Promise<MarketingItem[]> {
  return deps.repos.marketingItems.listByBot(
    botId,
    { status: ["scheduled"], destinationId },
    TAKEN_READ_MAX,
  );
}

/** The spacing inputs every slot of the scope shares. */
interface Spacing {
  gapMinutes: number;
  cap: number;
  quiet: QuietHours;
  timeZone: string;
}

function spacingOf(
  mandate: StandingGrant,
  scope: AutopilotScope,
  settings: MarketingAutopilot,
  timeZone: string,
): Spacing {
  return {
    gapMinutes: mandate.minGapMinutes ?? SCOPE_RULES[scope].gapMinutes,
    cap: mandate.cap,
    quiet: quietOf(settings),
    timeZone,
  };
}

/** Past this the item would expire, so no slot may lie beyond it. */
function horizonOf(item: Pick<MarketingItem, "createdAt" | "kind" | "channel">): Date {
  return new Date(item.createdAt.getTime() + marketingItemExpiryMs(item));
}

/** When a hold, counted from now, lets the item go at the soonest: never before its own time. */
function earliestOf(holdMinutes: number, scheduledFor: Date | undefined, now: Date): Date {
  return new Date(Math.max(now.getTime() + holdMinutes * MINUTE_MS, scheduledFor?.getTime() ?? 0));
}

/** CAS-writes one item, re-reading it once when it moved; null when it no longer fits `change`. */
async function rewrite(
  deps: Pick<AutopilotDeps, "repos">,
  item: MarketingItem,
  change: (current: MarketingItem) => MarketingItem | null,
): Promise<MarketingItem | null> {
  let current: MarketingItem | null = item;
  for (let attempt = 0; attempt < 2 && current; attempt += 1) {
    const next = change(current);
    if (!next) return null;
    try {
      return await deps.repos.marketingItems.update(next);
    } catch (error) {
      if (!(error instanceof MarketingItemConflictError)) throw error;
      current = await deps.repos.marketingItems.findById(item.id);
    }
  }
  return null;
}

/**
 * Hands the bot's queued items back to the owner (A§3.9): every "scheduled"
 * item, of `scope` only or of `grantId` only when given, goes to "proposed"
 * with `needs` (absent: no chip), its time dropped and its grant kept. Call
 * only while holding `autopilotLockKey(botId)`. Returns how many moved.
 */
async function returnQueuedLocked(
  deps: Pick<AutopilotDeps, "repos" | "now">,
  botId: string,
  options: { scope?: AutopilotScope; grantId?: string; needs?: ItemNeed },
): Promise<number> {
  const queued = await deps.repos.marketingItems.listByBot(
    botId,
    { status: ["scheduled"] },
    TAKEN_READ_MAX,
  );
  let moved = 0;
  for (const item of queued) {
    if (options.scope && scopeForItem(item) !== options.scope) continue;
    if (options.grantId && item.grantId !== options.grantId) continue;
    const now = deps.now();
    const returned = await rewrite(deps, item, (current) =>
      current.status === "scheduled" ? returnMarketingItem(current, now, options.needs) : null,
    );
    if (returned) moved += 1;
  }
  return moved;
}

/**
 * `returnQueuedLocked` under `autopilotLockKey(botId)`: the bot's queued
 * items (of `scope` only, when given) back to Needs you with `needs`.
 */
export async function returnQueued(
  deps: AutopilotDeps,
  botId: string,
  options: { scope?: AutopilotScope; needs?: ItemNeed } = {},
): Promise<number> {
  return deps.locks.withLock(autopilotLockKey(botId), () =>
    returnQueuedLocked(deps, botId, options),
  );
}

/** Puts a held proposal into Going out under the mandate at `slot`, and queues its delivery. */
async function scheduleHeld(
  deps: AutopilotDeps,
  item: MarketingItem,
  mandate: StandingGrant,
  slot: Date,
  now: Date,
): Promise<MarketingItem | null> {
  const saved = await rewrite(deps, item, (current) =>
    current.status === "proposed" && current.needs === item.needs
      ? {
          ...transitionMarketingItem(current, "scheduled", now),
          grantId: mandate.id,
          scheduledFor: slot,
        }
      : null,
  );
  if (saved) await enqueueMarketingDelivery(deps.jobs, saved, now);
  return saved;
}

/**
 * The Autopilot card's one read (A§2.1), for `autopilot.get` and as the
 * answer of every owner action; the executor builds its autopilot line and
 * digest input from it. Throws BotNotFoundError.
 *
 * Contract:
 * - `settings`: `autopilotSettings`, in `cmoTimeZone(deps, botId)`.
 * - One row per AUTOPILOT_SCOPES entry, in that order, while the scope's
 *   skill (x, articles) is on or a mandate of it is live or recently ended
 *   (A§2.1: a row exists only for a channel in the plan). `state`: "on"
 *   under a live mandate; "reconnect" when its destination is not connected;
 *   "paused" when it or the bot is paused; "ended" when it expired, or three
 *   Stops ended it ("stops"), within 7 days; "off" otherwise. `mandate` is
 *   the live one, or the newest that ended in the last 7 days.
 * - Counts from `listByBot(botId, { channel, createdSince: now − 31 d }, 200)`
 *   over the scope's items (at the mandate's destination when there is one):
 *   sent today on the zone's local day, queued (scheduled), the next send,
 *   sent and removed in 30 days under autopilot; `spentMillicents` on x_posts
 *   only (`autopilotSpentMillicents` over 30 days); `firstPostNeeded` is
 *   `!hasOwnerPublished`; `streak` counts the owner's unedited approvals in a
 *   row, newest first.
 * - `destinations`: the connected ones that can carry the scope (for
 *   cms_publish, a provider in UNPUBLISH_PROVIDERS whose adapter unpublishes),
 *   newest connection first, at most 100, `connectedAt` its connection's
 *   `createdAt`; `otherDestinations` counts connected CMSes that can't
 *   unpublish.
 * - `blocked`: slot schedules whose `lastOutcome` is human_check, needs_owner,
 *   needs_plan or waiting_app, with `lastRunAt` in the last 24 h.
 */
export async function autopilotView(
  deps: AutopilotDeps,
  input: { userId: string; botId: string },
): Promise<AutopilotView> {
  const bot = await requireBot(deps, input.userId, input.botId);
  const now = deps.now();
  const settings = await autopilotSettings(deps, input.botId);
  const timeZone = await cmoTimeZone(deps, input.botId);
  const [grants, connections, skills, schedules, messages] = await Promise.all([
    deps.repos.standingGrants.listByBot(input.botId),
    deps.repos.connections.listByBot(input.botId),
    deps.repos.skills.listByBot(input.botId),
    deps.repos.schedules.listByBot(input.botId),
    deps.repos.messages.listByBot(input.botId),
  ]);
  const connected = connections
    .filter((connection) => isConnectionConnected(connection, now))
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id));
  const enabled = new Set(skills.filter((skill) => skill.enabled).map((skill) => skill.skillId));
  const rows: AutopilotRow[] = [];
  for (const scope of AUTOPILOT_SCOPES) {
    const ofScope = grants.filter((grant) => grant.scope === scope);
    const live = ofScope.find((grant) => isStandingGrantActive(grant, now)) ?? null;
    const ended = live ? null : endedMandate(ofScope, now);
    if (!live && !ended && !enabled.has(SCOPE_SKILLS[scope])) continue;
    rows.push(
      await viewRow(deps, {
        botId: input.botId,
        scope,
        live,
        ended,
        connected,
        botPaused: publishingPaused(settings),
        timeZone,
        now,
      }),
    );
  }
  const blocked: AutopilotBlocked[] = [];
  for (const schedule of schedules) {
    if (!schedule.slot || !CMO_SLOTS.has(schedule.slot)) continue;
    if (!schedule.lastOutcome || !BLOCKED_OUTCOMES.has(schedule.lastOutcome)) continue;
    if (!schedule.lastRunAt || schedule.lastRunAt.getTime() < now.getTime() - BLOCKED_SHOWN_MS)
      continue;
    blocked.push({
      slot: schedule.slot as AutopilotBlocked["slot"],
      outcome: schedule.lastOutcome as AutopilotBlocked["outcome"],
      at: schedule.lastRunAt.toISOString(),
    });
  }
  const enabledSchedules = schedules.filter((schedule) => schedule.enabled);
  const nextWorkAt = settings.workPausedAt
    ? null
    : enabledSchedules.reduce<Date | null>(
        (next, schedule) =>
          schedule.nextRunAt && (!next || schedule.nextRunAt < next) ? schedule.nextRunAt : next,
        null,
      );
  return {
    settings: {
      ...(settings.pausedAt ? { pausedAt: settings.pausedAt.toISOString() } : {}),
      ...(settings.workPausedAt ? { workPausedAt: settings.workPausedAt.toISOString() } : {}),
      quietFrom: settings.quietFrom,
      quietTo: settings.quietTo,
      timeZone,
      discloseAi: settings.discloseAi,
      version: settings.version,
    },
    rows,
    blocked: blocked.slice(0, CMO_SLOT_IDS.length),
    work: {
      enabledSchedules: enabledSchedules.length,
      nextRunAt: nextWorkAt?.toISOString() ?? null,
      setupPending: cmoAutopilotSetup(messages, bot),
    },
  };
}

/**
 * The newest of the scope's mandates that ended in the last 7 days: it
 * expired, or three Stops revoked it. One the owner turned off is just off.
 */
function endedMandate(grants: readonly StandingGrant[], now: Date): StandingGrant | null {
  const since = now.getTime() - ENDED_SHOWN_MS;
  return (
    grants.find((grant) =>
      grant.revokedAt
        ? grant.pauseReason === "stops" && grant.revokedAt.getTime() >= since
        : grant.expiresAt.getTime() <= now.getTime() && grant.expiresAt.getTime() >= since,
    ) ?? null
  );
}

/** Whether a CMS provider can carry live articles here: listed, with an adapter that unpublishes. */
function canUnpublish(deps: Pick<AutopilotDeps, "connections">, provider: string): boolean {
  if (!isUnpublishProvider(provider)) return false;
  const hub = deps.connections ?? null;
  return hub ? Boolean(hub.providers.cms[provider as Destination["provider"]]?.unpublish) : true;
}

async function viewRow(
  deps: AutopilotDeps,
  input: {
    botId: string;
    scope: AutopilotScope;
    live: StandingGrant | null;
    ended: StandingGrant | null;
    connected: readonly {
      createdAt: Date;
      provider: string;
      destinations: Destination[];
    }[];
    botPaused: boolean;
    timeZone: string;
    now: Date;
  },
): Promise<AutopilotRow> {
  const { botId, scope, live, now } = input;
  const rule = SCOPE_RULES[scope];
  const destinations: AutopilotDestination[] = [];
  let otherDestinations = 0;
  for (const connection of input.connected) {
    for (const destination of connection.destinations) {
      if (!destinationAcceptsChannel(destination, rule.channel)) continue;
      if (scope === "cms_publish" && !canUnpublish(deps, connection.provider)) {
        otherDestinations += 1;
        continue;
      }
      const name = destination.name.trim().slice(0, DESTINATION_NAME_MAX).trim();
      if (!name) continue;
      destinations.push({
        id: destination.id,
        name,
        connectedAt: connection.createdAt.toISOString(),
      });
    }
  }
  const mandate = live ?? input.ended;
  const items = (
    await deps.repos.marketingItems.listByBot(
      botId,
      { channel: rule.channel, createdSince: new Date(now.getTime() - VIEW_WINDOW_MS) },
      VIEW_READ_MAX,
    )
  ).filter(
    (item) =>
      scopeForItem(item) === scope && (!mandate || item.destinationId === mandate.destinationId),
  );
  const today = localDateKey(now, input.timeZone);
  const sentToday = items.filter((item) => {
    if (item.status !== "published" && item.status !== "removed" && item.status !== "delivering")
      return false;
    const at = sendTimeOf(item);
    return at !== null && localDateKey(at, input.timeZone) === today;
  }).length;
  const queued = items.filter((item) => item.status === "scheduled");
  const nextAt = queued
    .map((item) => item.scheduledFor?.getTime())
    .filter((at): at is number => at !== undefined)
    .sort((a, b) => a - b)[0];
  const monthAgo = now.getTime() - 30 * DAY_MS;
  const sent = items.filter(
    (item) =>
      item.grantId !== undefined &&
      item.approvedAt === undefined &&
      (item.status === "published" || item.status === "removed") &&
      (item.publishedAt?.getTime() ?? 0) >= monthAgo,
  );
  let streak = 0;
  const approvals = items
    .filter(
      (item) =>
        item.approvedAt !== undefined &&
        item.proposedHash !== undefined &&
        (item.status === "published" || item.status === "removed"),
    )
    .sort((a, b) => (b.approvedAt?.getTime() ?? 0) - (a.approvedAt?.getTime() ?? 0));
  for (const item of approvals) {
    if (item.bodyHash !== item.proposedHash) break;
    streak += 1;
  }
  const connectedHere = live
    ? await destinationConnected(deps, botId, live.destinationId, rule.channel)
    : false;
  const state: AutopilotRow["state"] = live
    ? !connectedHere
      ? "reconnect"
      : input.botPaused || isMandatePaused(live, now)
        ? "paused"
        : "on"
    : input.ended
      ? "ended"
      : "off";
  return {
    scope,
    state,
    destinations: destinations.slice(0, VIEW_DESTINATIONS_MAX),
    otherDestinations,
    ...(mandate ? { mandate: wireStandingGrant(mandate) } : {}),
    sentToday,
    queued: queued.length,
    ...(nextAt !== undefined ? { nextAt: new Date(nextAt).toISOString() } : {}),
    ...(scope === "x_posts" ? { spentMillicents: await spentOn(deps, botId, scope, now) } : {}),
    sent30d: sent.length,
    removed30d: sent.filter((item) => item.status === "removed").length,
    firstPostNeeded: !(await deps.repos.marketingItems.hasOwnerPublished(botId, rule.channel)),
    streak,
  };
}

/**
 * The gate for one new proposal (A§3.2), called by `proposeItem` while it
 * holds `propose:{botId}:{channel}`. Takes `autopilotLockKey(botId)`, gathers
 * the inputs (the scope from `scopeForItem(draft)`, the live mandate, whether
 * the destination is connected, the bot's pause, `hasOwnerPublished`, the
 * sensitive codes of the title and body against `competitors`, the fees
 * spent and this draft's estimate, the queue at the destination and
 * `nextSendAt`), calls `decide`, and, when the route carries `trip`, pauses
 * the scope's mandate before returning. Content checks come before pause and
 * budget checks, so a "paused", "budget" or "first_post" hold always means
 * the copy passed the sensitive screen and an explicit critic PASS.
 *
 * `draft` is the row `proposeItem` would create as "proposed", not yet
 * stored. `criticPassed` is `sure` from the run's review: an explicit PASS
 * this run on copy not similar to copy flagged this run. Not covered (no
 * scope, no api destination, no mandate there, or not connected) is a plain
 * `ask` with no `needs`: exactly slice 1. Needs no hub: nothing is sent here.
 *
 * `onAuto`, when given, runs with an `auto` route before the lock lets go:
 * create the scheduled row (and queue its delivery) there, so no re-gate,
 * pause, Turn off or other proposal can run between the slot being picked
 * and the row that takes it. Never call an autopilot function that takes
 * the lock from it.
 */
export async function routeProposal(
  deps: AutopilotDeps,
  input: {
    bot: Pick<Bot, "id" | "userId">;
    draft: Pick<
      MarketingItem,
      | "kind"
      | "channel"
      | "path"
      | "destinationId"
      | "title"
      | "body"
      | "scheduledFor"
      | "createdAt"
    >;
    criticPassed: boolean;
    competitors: readonly string[];
    onAuto?: (route: Extract<Route, { kind: "auto" }>) => Promise<void>;
  },
): Promise<Route> {
  const { bot, draft } = input;
  const scope = scopeForItem(draft);
  const destinationId = draft.path === "api" ? draft.destinationId : undefined;
  if (!scope || !destinationId) return { kind: "ask" };
  return deps.locks.withLock(autopilotLockKey(bot.id), async () => {
    const now = deps.now();
    const mandate = await liveMandate(deps, bot.id, scope, now);
    if (!mandate || mandate.destinationId !== destinationId) return { kind: "ask" };
    const settings = await autopilotSettings(deps, bot.id);
    const timeZone = await cmoTimeZone(deps, bot.id);
    const spacing = spacingOf(mandate, scope, settings, timeZone);
    const route = decide({
      scope,
      destinationId,
      mandate,
      destinationConnected: await destinationConnected(deps, bot.id, destinationId, draft.channel),
      botPaused: publishingPaused(settings),
      ownerPublishedBefore: await deps.repos.marketingItems.hasOwnerPublished(
        bot.id,
        draft.channel,
      ),
      sensitive: sensitiveCodes(`${draft.title}\n${draft.body}`, input.competitors),
      criticPassed: input.criticPassed,
      spent: await spentOn(deps, bot.id, scope, now),
      estimate: estimateOf(scope, draft.body),
      queued: (await queuedAt(deps, bot.id, destinationId)).length,
      slot: nextSendAt({
        ...spacing,
        earliest: earliestOf(
          mandate.holdMinutes ?? SCOPE_RULES[scope].holdDefault,
          draft.scheduledFor,
          now,
        ),
        taken: await takenAt(deps, bot.id, destinationId, null, now),
        horizon: horizonOf(draft),
      }),
      now,
    });
    if (route.kind === "ask" && route.trip) {
      await tripMandateLocked(deps, bot.id, scope, route.trip);
    }
    if (route.kind === "auto" && input.onAuto) await input.onAuto(route);
    return route;
  });
}

/**
 * Whether autopilot covers new proposals on `channel` at `destinationId`
 * (A§3.10): true only under a live mandate at that destination that is not
 * paused, while the bot is not paused either and the destination is
 * connected (otherwise every proposal would be a plain ask, and those keep
 * the waiting cap). `cap` is that mandate's daily cap, 0 when not covered.
 * While covered, the waiting cap (PROPOSE_WAITING_MAX) gives way to the queue
 * bound and the day's limit is `max(PROPOSE_DAILY_LIMITS[channel], cap)`;
 * otherwise slice 1's limits stand. Reads only; takes no lock.
 */
export async function covers(
  deps: AutopilotDeps,
  input: { botId: string; channel: MarketingItemChannel; destinationId?: string },
): Promise<{ covered: boolean; cap: number }> {
  const notCovered = { covered: false, cap: 0 };
  const scope = AUTOPILOT_SCOPES.find((each) => SCOPE_RULES[each].channel === input.channel);
  if (!scope || !input.destinationId) return notCovered;
  const now = deps.now();
  const mandate = await liveMandate(deps, input.botId, scope, now);
  if (!mandate || mandate.destinationId !== input.destinationId) return notCovered;
  if (isMandatePaused(mandate, now)) return notCovered;
  if (publishingPaused(await autopilotSettings(deps, input.botId))) return notCovered;
  if (!(await destinationConnected(deps, input.botId, input.destinationId, input.channel)))
    return notCovered;
  return { covered: true, cap: mandate.cap };
}

/**
 * Re-gates held proposals whose cause cleared (A§3.9), under
 * `autopilotLockKey(botId)`: unexpired "proposed" items at a live, unpaused,
 * connected mandate's destination (of `scope` only, when given), the bot
 * unpaused, whose `needs` is "paused", "budget", or "first_post" once the
 * owner has published on the channel. Oldest first: the queue bound, the fee
 * check, then `nextSendAt(earliest = now + hold)`; a slot schedules the item
 * (`grantId` the mandate's id, `scheduledFor` the slot, delivery queued), no
 * slot leaves it to expire. "sensitive", "check", "stopped" and "missed"
 * stay for the owner. Runs after `autopilot.resume` and `autopilot.allow`,
 * and at the start of every scheduled root CMO run (best effort). Returns how
 * many items it scheduled.
 */
export async function regateReturned(
  deps: AutopilotDeps,
  botId: string,
  scope?: AutopilotScope,
): Promise<number> {
  return deps.locks.withLock(autopilotLockKey(botId), async () => {
    const settings = await autopilotSettings(deps, botId);
    if (publishingPaused(settings)) return 0;
    const timeZone = await cmoTimeZone(deps, botId);
    let scheduled = 0;
    for (const each of scope ? [scope] : AUTOPILOT_SCOPES) {
      scheduled += await regateScope(deps, botId, each, settings, timeZone);
    }
    return scheduled;
  });
}

async function regateScope(
  deps: AutopilotDeps,
  botId: string,
  scope: AutopilotScope,
  settings: MarketingAutopilot,
  timeZone: string,
): Promise<number> {
  const now = deps.now();
  const rule = SCOPE_RULES[scope];
  const mandate = await liveMandate(deps, botId, scope, now);
  if (!mandate || isMandatePaused(mandate, now)) return 0;
  const { destinationId } = mandate;
  if (!(await destinationConnected(deps, botId, destinationId, rule.channel))) return 0;
  const published = await deps.repos.marketingItems.hasOwnerPublished(botId, rule.channel);
  const held = (
    await deps.repos.marketingItems.listByBot(
      botId,
      { status: ["proposed"], destinationId },
      TAKEN_READ_MAX,
    )
  )
    .filter(
      (item) =>
        item.path === "api" &&
        scopeForItem(item) === scope &&
        item.needs !== undefined &&
        REGATED.has(item.needs) &&
        (item.needs !== "first_post" || published) &&
        !isMarketingItemExpired(item, now),
    )
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id));
  if (held.length === 0) return 0;
  const spacing = spacingOf(mandate, scope, settings, timeZone);
  let queued = (await queuedAt(deps, botId, destinationId)).length;
  let spent = await spentOn(deps, botId, scope, now);
  const taken = await takenAt(deps, botId, destinationId, null, now);
  const feeCap = mandate.feeCapMillicents ?? 0;
  let scheduled = 0;
  for (const item of held) {
    if (queued >= mandate.cap) break;
    const estimate = estimateOf(scope, item.body);
    if (scope === "x_posts" && spent + estimate > feeCap) continue;
    const slot = nextSendAt({
      ...spacing,
      earliest: earliestOf(mandate.holdMinutes ?? rule.holdDefault, item.scheduledFor, now),
      taken,
      horizon: horizonOf(item),
    });
    if (!slot) continue;
    const saved = await scheduleHeld(deps, item, mandate, slot, now);
    if (!saved) continue;
    taken.push(slot);
    queued += 1;
    spent += estimate;
    scheduled += 1;
  }
  return scheduled;
}

/**
 * The send-time check for a "scheduled" item that fell due (A§3.4), first
 * match wins: no hub → `wait`; the bot paused → `return` "paused"; its grant
 * (`item.grantId`) no longer live → `return`, no chip; the grant paused →
 * `return` "paused"; the destination disconnected → `return`, no chip, trip
 * "reconnect"; on X, fees spent (this item excluded) plus its estimate over
 * the cap → `return` "budget", tripping "spend" only when even a plain post
 * can't fit; `nextSendAt(earliest: now)` null → `return` "missed", later than
 * `now` + 60 s → `reschedule`; otherwise `send`. Decides only, takes no lock;
 * `publish.deliver` applies the decision and claims the item.
 */
export async function checkAtSend(
  deps: AutopilotDeps,
  item: MarketingItem,
  now: Date,
): Promise<SendDecision> {
  if (!deps.connections) return { kind: "wait" };
  const settings = await autopilotSettings(deps, item.botId);
  const scope = scopeForItem(item);
  const grant = item.grantId
    ? await deps.repos.standingGrants.findById(item.botId, item.grantId)
    : null;
  const mandate =
    scope &&
    grant &&
    grant.scope === scope &&
    isStandingGrantActive(grant, now) &&
    grant.destinationId === item.destinationId
      ? grant
      : null;
  const pending = publishingPaused(settings) || !mandate || isMandatePaused(mandate, now);
  if (pending || !scope || !item.destinationId) {
    return sendDecision({
      hub: true,
      botPaused: publishingPaused(settings),
      scope,
      mandate,
      destinationConnected: false,
      spent: 0,
      estimate: 0,
      slot: null,
      now,
    });
  }
  const timeZone = await cmoTimeZone(deps, item.botId);
  const estimate = estimateOf(scope, item.body);
  // The item's own reservation is in the sum while it is queued: leave it out.
  const reserved =
    scope === "x_posts" && item.approvedAt === undefined ? xThreadMillicents(item.body) : 0;
  return sendDecision({
    hub: true,
    botPaused: false,
    scope,
    mandate,
    destinationConnected: await destinationConnected(
      deps,
      item.botId,
      item.destinationId,
      item.channel,
    ),
    spent: Math.max(0, (await spentOn(deps, item.botId, scope, now)) - reserved),
    estimate,
    slot: nextSendAt({
      ...spacingOf(mandate, scope, settings, timeZone),
      earliest: now,
      taken: await takenAt(deps, item.botId, item.destinationId, item.id, now),
      horizon: horizonOf(item),
    }),
    now,
  });
}

/**
 * The owner's Allow, also Change and Renew (A§3.8), for `autopilot.allow`.
 * Validates first, refusing with MandateRefusedError: the input's own rules,
 * a connections hub, each destination connected and taking the channel with
 * an adapter to send through, for cms_publish a provider in
 * UNPUBLISH_PROVIDERS whose adapter unpublishes, and the scope's skill
 * enabled. Then, under `autopilotLockKey(botId)`, per mandate: revoke the
 * scope's live mandate, create the new 30-day grant (`consentVersion`
 * CONSENT_VERSION, `minGapMinutes` the scope's gap), re-point the old
 * grant's queued items at the same destination and return the rest with no
 * chip; save quiet hours when given (re-spacing what is queued). After the
 * lock: `regateReturned` for each scope. Returns the fresh view. Throws
 * BotNotFoundError.
 */
export async function allowAutopilot(
  deps: AutopilotDeps,
  input: AllowAutopilotInput & { userId: string },
): Promise<AutopilotView> {
  await requireBot(deps, input.userId, input.botId);
  const parsed = AllowAutopilotInput.safeParse(input);
  const hub = deps.connections ?? null;
  if (!parsed.success || !hub) throw new MandateRefusedError();
  const { botId, mandates } = parsed.data;
  for (const request of mandates) {
    const rule = SCOPE_RULES[request.scope];
    const found = await findConnectedDestination(hub, {
      botId,
      destinationId: request.destinationId,
    });
    if (!found || !destinationAcceptsChannel(found.destination, rule.channel))
      throw new MandateRefusedError();
    const provider = found.connection.provider;
    const carries =
      request.scope === "cms_publish"
        ? canUnpublish(deps, provider) && Boolean(hub.providers.cms[provider])
        : Boolean(hub.providers.social[provider]);
    if (!carries) throw new MandateRefusedError();
    const skill = await deps.repos.skills.find(botId, SCOPE_SKILLS[request.scope]);
    if (!skill?.enabled) throw new MandateRefusedError();
  }
  await deps.locks.withLock(autopilotLockKey(botId), async () => {
    const now = deps.now();
    for (const request of mandates) {
      const rule = SCOPE_RULES[request.scope];
      const previous = await liveMandates(deps, botId, request.scope, now);
      for (const old of previous) await deps.repos.standingGrants.revoke(botId, old.id, now);
      const grant: StandingGrant = {
        id: randomUUID(),
        botId,
        scope: request.scope,
        destinationId: request.destinationId,
        cap: request.cap,
        expiresAt: new Date(now.getTime() + AUTOPILOT_DAYS * DAY_MS),
        createdAt: now,
        revokedAt: null,
        holdMinutes: request.holdMinutes,
        minGapMinutes: rule.gapMinutes,
        ...(request.scope === "x_posts" && request.feeCapMillicents !== undefined
          ? { feeCapMillicents: request.feeCapMillicents }
          : {}),
        consentVersion: CONSENT_VERSION,
      };
      await deps.repos.standingGrants.create(grant);
      await repointQueued(deps, botId, request.scope, grant, new Set(previous.map((g) => g.id)));
    }
    if (parsed.data.quietFrom !== undefined || parsed.data.quietTo !== undefined) {
      await saveQuiet(deps, botId, parsed.data);
    }
  });
  for (const request of mandates) await regateReturned(deps, botId, request.scope);
  return autopilotView(deps, input);
}

/**
 * After an Allow: the scope's queued items under a mandate it replaced, at
 * the same destination, carry on under the new one; every other queued item
 * of the scope goes back to the owner with no chip. Under the autopilot lock.
 */
async function repointQueued(
  deps: AutopilotDeps,
  botId: string,
  scope: AutopilotScope,
  grant: StandingGrant,
  replaced: ReadonlySet<string>,
): Promise<void> {
  const queued = await deps.repos.marketingItems.listByBot(
    botId,
    { status: ["scheduled"] },
    TAKEN_READ_MAX,
  );
  for (const item of queued) {
    if (scopeForItem(item) !== scope) continue;
    const now = deps.now();
    const keeps =
      item.grantId !== undefined &&
      replaced.has(item.grantId) &&
      item.destinationId === grant.destinationId;
    await rewrite(deps, item, (current) => {
      if (current.status !== "scheduled") return null;
      return keeps
        ? { ...current, grantId: grant.id, updatedAt: now }
        : returnMarketingItem(current, now);
    });
  }
}

/** Stores new quiet hours (under the autopilot lock) and re-spaces what is queued. */
async function saveQuiet(
  deps: AutopilotDeps,
  botId: string,
  quiet: { quietFrom?: number | undefined; quietTo?: number | undefined },
): Promise<void> {
  const current = await autopilotSettings(deps, botId);
  await saveSettings(
    deps,
    {
      ...current,
      ...(quiet.quietFrom !== undefined ? { quietFrom: quiet.quietFrom } : {}),
      ...(quiet.quietTo !== undefined ? { quietTo: quiet.quietTo } : {}),
      updatedAt: deps.now(),
    },
    current.version,
  );
  await respaceQueuedLocked(deps, botId);
}

/**
 * Re-spaces the bot's queued items after the quiet hours changed, earliest
 * first, each through `nextSendAt` from its own time (never earlier than
 * now): one that now falls in the quiet hours moves to their end, one with
 * no time left before it expires goes back to the owner as "missed". Under
 * the autopilot lock.
 */
async function respaceQueuedLocked(deps: AutopilotDeps, botId: string): Promise<void> {
  const settings = await autopilotSettings(deps, botId);
  const timeZone = await cmoTimeZone(deps, botId);
  const queued = (
    await deps.repos.marketingItems.listByBot(botId, { status: ["scheduled"] }, TAKEN_READ_MAX)
  ).sort(
    (a, b) =>
      (a.scheduledFor?.getTime() ?? 0) - (b.scheduledFor?.getTime() ?? 0) ||
      a.id.localeCompare(b.id),
  );
  for (const item of queued) {
    const now = deps.now();
    const scope = scopeForItem(item);
    const grant = item.grantId
      ? await deps.repos.standingGrants.findById(botId, item.grantId)
      : null;
    if (!scope || !grant || !item.destinationId || !isStandingGrantActive(grant, now)) continue;
    const slot = nextSendAt({
      ...spacingOf(grant, scope, settings, timeZone),
      earliest: new Date(Math.max(item.scheduledFor?.getTime() ?? 0, now.getTime())),
      taken: await takenAt(deps, botId, item.destinationId, item.id, now),
      horizon: horizonOf(item),
    });
    if (slot && slot.getTime() === item.scheduledFor?.getTime()) continue;
    const saved = await rewrite(deps, item, (current) => {
      if (current.status !== "scheduled") return null;
      return slot
        ? { ...current, scheduledFor: slot, updatedAt: now }
        : returnMarketingItem(current, now, "missed");
    });
    if (saved?.status === "scheduled") await enqueueMarketingDelivery(deps.jobs, saved, now);
  }
}

/**
 * The owner's quiet hours and AI line (`autopilot.set`), compare-and-set on
 * the settings' version (0 before the row exists); throws
 * MarketingAutopilotConflictError when it is stale, and BotNotFoundError.
 * A quiet-hours change re-spaces queued items through `nextSendAt`.
 * Returns the fresh view.
 */
export async function setAutopilot(
  deps: AutopilotDeps,
  input: SetAutopilotInput & { userId: string },
): Promise<AutopilotView> {
  await requireBot(deps, input.userId, input.botId);
  await deps.locks.withLock(autopilotLockKey(input.botId), async () => {
    const current = await autopilotSettings(deps, input.botId);
    if (current.version !== input.version) throw new MarketingAutopilotConflictError();
    const saved = await saveSettings(
      deps,
      {
        ...current,
        ...(input.quietFrom !== undefined ? { quietFrom: input.quietFrom } : {}),
        ...(input.quietTo !== undefined ? { quietTo: input.quietTo } : {}),
        ...(input.discloseAi !== undefined ? { discloseAi: input.discloseAi } : {}),
        updatedAt: deps.now(),
      },
      current.version,
    );
    if (saved.quietFrom !== current.quietFrom || saved.quietTo !== current.quietTo) {
      await respaceQueuedLocked(deps, input.botId);
    }
  });
  return autopilotView(deps, input);
}

/**
 * Publishing pause by default; `work: all` independently stops recurring
 * work. Writes its own timestamp under `autopilotLockKey(botId)` and returns every
 * "scheduled" item of the bot to "proposed" with "paused". Returns the fresh
 * view. Throws BotNotFoundError.
 */
export async function pauseAutopilot(
  deps: AutopilotDeps,
  input: PauseAutopilotInput & { userId: string },
): Promise<AutopilotView> {
  await requireBot(deps, input.userId, input.botId);
  await deps.locks.withLock(autopilotLockKey(input.botId), async () => {
    const current = await autopilotSettings(deps, input.botId);
    const field = input.work === "all" ? "workPausedAt" : "pausedAt";
    if (!current[field]) {
      const now = deps.now();
      await saveSettings(deps, { ...current, [field]: now, updatedAt: now }, current.version);
    }
    await returnQueuedLocked(deps, input.botId, { needs: "paused" });
  });
  return autopilotView(deps, input);
}

/**
 * The owner's Resume clears only its selected pause: publishing by default,
 * all recurring work with `work: all`; with `scope`, clears a breaker's live
 * mandate (targeted `pause(…, null, null)`); both under
 * `autopilotLockKey(botId)`. After the lock, `regateReturned` re-spaces what
 * the pause returned. Returns the fresh view. Throws BotNotFoundError.
 */
export async function resumeAutopilot(
  deps: AutopilotDeps,
  input: ResumeAutopilotInput & { userId: string },
): Promise<AutopilotView> {
  await requireBot(deps, input.userId, input.botId);
  await deps.locks.withLock(autopilotLockKey(input.botId), async () => {
    const now = deps.now();
    if (input.scope) {
      for (const mandate of await liveMandates(deps, input.botId, input.scope, now)) {
        if (mandate.pausedAt)
          await deps.repos.standingGrants.pause(input.botId, mandate.id, null, null);
      }
      return;
    }
    const current = await autopilotSettings(deps, input.botId);
    const field = input.work === "all" ? "workPausedAt" : "pausedAt";
    if (!current[field]) return;
    await saveSettings(deps, { ...current, [field]: null, updatedAt: now }, current.version);
  });
  await regateReturned(deps, input.botId, input.scope);
  return autopilotView(deps, input);
}

/**
 * The owner's Turn off (`autopilot.turnOff`; also `grants.revoke` on a
 * mandate id): a targeted revoke of the scope's live mandate under
 * `autopilotLockKey(botId)`, then its queued items go back to Needs you with
 * no chip. Idempotent. Returns the fresh view. Throws BotNotFoundError.
 */
export async function turnOffAutopilot(
  deps: AutopilotDeps,
  input: TurnOffAutopilotInput & { userId: string },
): Promise<AutopilotView> {
  await requireBot(deps, input.userId, input.botId);
  await deps.locks.withLock(autopilotLockKey(input.botId), async () => {
    const now = deps.now();
    for (const mandate of await liveMandates(deps, input.botId, input.scope, now)) {
      await deps.repos.standingGrants.revoke(input.botId, mandate.id, now);
    }
    await returnQueuedLocked(deps, input.botId, { scope: input.scope });
  });
  return autopilotView(deps, input);
}

/**
 * Ends one mandate by id (`grants.revoke` on a mandate): a targeted revoke
 * under `autopilotLockKey(botId)`, then the items queued under it go back to
 * Needs you with no chip. A no-op for a grant already revoked or gone.
 */
export async function endMandate(
  deps: Pick<AutopilotDeps, "repos" | "now" | "locks">,
  botId: string,
  grantId: string,
): Promise<void> {
  await deps.locks.withLock(autopilotLockKey(botId), async () => {
    const grant = await deps.repos.standingGrants.findById(botId, grantId);
    if (!grant || grant.revokedAt || !isAutopilotScope(grant.scope)) return;
    await deps.repos.standingGrants.revoke(botId, grant.id, deps.now());
    await returnQueuedLocked(deps, botId, { scope: grant.scope, grantId: grant.id });
  });
}

/**
 * A breaker (A§3.5) on the scope's current live mandate, whatever grant the
 * item that tripped it carried, under `autopilotLockKey(botId)`: "stops"
 * revokes it (its queued items back with no chip); any other reason pauses
 * it, unless a pause already holds it, and returns its queued items
 * "paused". Targeted writes only, so a mandate the owner turned off
 * meanwhile stays off. True when this call paused or ended it.
 */
export async function tripMandate(
  deps: AutopilotDeps,
  input: { botId: string; scope: AutopilotScope; reason: PauseReason },
): Promise<boolean> {
  return deps.locks.withLock(autopilotLockKey(input.botId), () =>
    tripMandateLocked(deps, input.botId, input.scope, input.reason),
  );
}

async function tripMandateLocked(
  deps: Pick<AutopilotDeps, "repos" | "now">,
  botId: string,
  scope: AutopilotScope,
  reason: PauseReason,
): Promise<boolean> {
  const now = deps.now();
  const mandate = await liveMandate(deps, botId, scope, now);
  if (!mandate) return false;
  if (reason === "stops") {
    const ended = await deps.repos.standingGrants.revoke(botId, mandate.id, now, "stops");
    if (ended) await returnQueuedLocked(deps, botId, { scope });
    return ended;
  }
  const paused =
    !isMandatePaused(mandate, now) &&
    (await deps.repos.standingGrants.pause(botId, mandate.id, now, reason));
  await returnQueuedLocked(deps, botId, { scope, needs: "paused" });
  return paused;
}

/** Whether the item went out under an autopilot mandate: a grant of the item's scope, no owner approval. */
async function mandateOf(
  deps: Pick<AutopilotDeps, "repos">,
  item: MarketingItem,
): Promise<StandingGrant | null> {
  const scope = scopeForItem(item);
  if (!scope || !item.grantId || item.approvedAt) return null;
  const grant = await deps.repos.standingGrants.findById(item.botId, item.grantId);
  return grant && grant.scope === scope ? grant : null;
}

/**
 * The breakers a failed delivery of a mandate item trips (A§3.5): "auth"
 * (or a destination found disconnected) pauses "reconnect"; on a provider
 * call, a rate limit pauses "rate_limit" and a refusal "refused" (a broken
 * attempt, which never reached the provider, never trips "refused");
 * otherwise, when the last two mandate items at the destination that ended
 * published or failed both failed (a stuck send or a third broken attempt
 * counts; a broken thread's head is a receipt), "failures". Items the owner
 * approved never trip. Returns the reason tripped, or null.
 */
export async function tripOnFailure(
  deps: AutopilotDeps,
  item: MarketingItem,
  failure: DeliveryFailure,
  options: { providerCall: boolean },
): Promise<PauseReason | null> {
  const mandate = await mandateOf(deps, item);
  const scope = scopeForItem(item);
  if (!mandate || !scope || !item.destinationId) return null;
  const direct: PauseReason | null =
    failure === "auth"
      ? "reconnect"
      : options.providerCall && failure === "rate_limit"
        ? "rate_limit"
        : options.providerCall && failure === "provider"
          ? "refused"
          : null;
  if (direct)
    return (await tripMandate(deps, { botId: item.botId, scope, reason: direct })) ? direct : null;
  if (!(await lastTwoFailed(deps, item, scope))) return null;
  return (await tripMandate(deps, { botId: item.botId, scope, reason: "failures" }))
    ? "failures"
    : null;
}

/** Whether the last two mandate items at the item's destination that ended both failed. */
async function lastTwoFailed(
  deps: Pick<AutopilotDeps, "repos" | "now">,
  item: MarketingItem,
  scope: AutopilotScope,
): Promise<boolean> {
  const now = deps.now();
  const ended = (
    await deps.repos.marketingItems.listByBot(
      item.botId,
      {
        status: ["published", "removed", "failed"],
        destinationId: item.destinationId,
        createdSince: new Date(now.getTime() - FEE_WINDOW_MS),
      },
      TAKEN_READ_MAX,
    )
  )
    .filter(
      (each) =>
        scopeForItem(each) === scope && each.grantId !== undefined && each.approvedAt === undefined,
    )
    .map((each) => ({
      failed: each.status === "failed",
      at: (each.status === "failed"
        ? each.updatedAt
        : (each.publishedAt ?? each.updatedAt)
      ).getTime(),
    }))
    .sort((a, b) => b.at - a.at);
  return ended.length >= 2 && ended[0]?.failed === true && ended[1]?.failed === true;
}

/**
 * The removal breaker (A§3.5): a check found an item at a live mandate's
 * destination removed, and not by the owner's Take down (`takenDownAt`
 * unset): the mandate pauses "removed". True when it tripped.
 */
export async function tripOnRemoved(deps: AutopilotDeps, item: MarketingItem): Promise<boolean> {
  if (item.status !== "removed" || item.takenDownAt || !item.destinationId) return false;
  const scope = scopeForItem(item);
  if (!scope) return false;
  const mandate = await liveMandate(deps, item.botId, scope, deps.now());
  if (!mandate || mandate.destinationId !== item.destinationId) return false;
  return tripMandate(deps, { botId: item.botId, scope, reason: "removed" });
}

/**
 * After the owner's Stop: when the scope's items stopped since the later of
 * a week ago and the live mandate's start number STOPS_TO_ASK, the mandate
 * ends with "stops" and the channel is back to Ask (A§3.5). Under
 * `autopilotLockKey(botId)`. True when it ended the mandate.
 */
export async function tripOnStop(
  deps: AutopilotDeps,
  botId: string,
  scope: AutopilotScope,
): Promise<boolean> {
  return deps.locks.withLock(autopilotLockKey(botId), async () => {
    const now = deps.now();
    const mandate = await liveMandate(deps, botId, scope, now);
    if (!mandate) return false;
    const since = Math.max(now.getTime() - STOPS_WINDOW_MS, mandate.createdAt.getTime());
    const stops = (
      await deps.repos.marketingItems.listByBot(
        botId,
        {
          channel: SCOPE_RULES[scope].channel,
          createdSince: new Date(since - STOPS_WINDOW_MS),
        },
        TAKEN_READ_MAX,
      )
    ).filter(
      (item) => scopeForItem(item) === scope && (item.stoppedAt?.getTime() ?? -1) >= since,
    ).length;
    if (stops < STOPS_TO_ASK) return false;
    return tripMandateLocked(deps, botId, scope, "stops");
  });
}
