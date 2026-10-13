import type { AutopilotScope, ItemNeed, PauseReason } from "@hush/contracts";
import {
  isValidTimeZone,
  localDateKey,
  localMinuteOfDay,
  SCHEDULE_DAYS,
  X_POST_MILLICENTS,
} from "@hush/contracts";
import type { MarketingItem, StandingGrant } from "./domain.js";
import { nextOccurrence } from "./schedules.js";

/**
 * The autopilot gate's pure parts (A§3, A§6.1): the verdicts the service
 * (`autopilot-service.ts`) returns at proposal time and at send time, the
 * send-time spacing and the sensitive screen. The policy runs in code, never
 * in the prompt; nothing here reads a store or a clock of its own.
 */

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** A send due within this much of now goes now; anything later is rescheduled. */
export const SEND_SLACK_MS = MINUTE_MS;
/** A rate-limit pause lifts on its own this long after it began. */
export const RATE_LIMIT_PAUSE_MS = DAY_MS;
/** Stops under one mandate, within STOPS_WINDOW_MS, that send the channel back to Ask. */
export const STOPS_TO_ASK = 3;
export const STOPS_WINDOW_MS = 7 * DAY_MS;
/** X fees are counted over this rolling window. */
export const FEE_WINDOW_MS = 30 * DAY_MS;
/** How far back the sends a new one is spaced against are read. */
export const TAKEN_WINDOW_MS = 14 * DAY_MS;
/** The most items one spacing read considers. */
export const TAKEN_READ_MAX = 200;
/** `nextSendAt` gives up after this many moves (none needs more than a few). */
const NEXT_SEND_STEPS_MAX = 50;

/**
 * The gate's verdict on one new proposal (A§3.2):
 * - `auto`: it goes out under `grant`, the scope's live mandate: created
 *   "scheduled" with `grantId = grant.id` and `scheduledFor`, its delivery
 *   queued at that time;
 * - `ask`: it waits for the owner's tap as a plain proposal; `needs` is the
 *   hold code when autopilot would have carried it but something holds it
 *   (absent: slice 1's plain proposal), and `trip` names the breaker the hold
 *   also trips (only "spend", when even a plain post can't fit the fee limit);
 * - `refuse`: nothing is created; `message` is the model-facing text.
 */
export type Route =
  | { kind: "auto"; grant: StandingGrant; scheduledFor: Date }
  | { kind: "ask"; needs?: ItemNeed; trip?: PauseReason }
  | { kind: "refuse"; message: string };

/**
 * What delivery does with a "scheduled" item that fell due (A§3.4):
 * - `wait`: change nothing and trip nothing (no connections hub); the scan
 *   comes back;
 * - `return`: back to "proposed" with `needs` (absent: no chip), dropping
 *   `scheduledFor` and keeping `grantId`; `trip` pauses the scope's mandate;
 * - `reschedule`: stay "scheduled" at the later `scheduledFor` (quiet hours,
 *   spacing, the daily cap, lateness after downtime);
 * - `send`: prepare, then claim "scheduled" → "delivering" in one CAS.
 */
export type SendDecision =
  | { kind: "wait" }
  | { kind: "return"; needs?: ItemNeed; trip?: PauseReason }
  | { kind: "reschedule"; scheduledFor: Date }
  | { kind: "send" };

/** Quiet hours as minutes of the local day: `[from, to)`, wrapping past midnight when from > to; none when equal. */
export interface QuietHours {
  from: number;
  to: number;
}

const ALL_DAYS = [...SCHEDULE_DAYS];

/** The zone as `nextOccurrence` can read it: an unknown one counts in UTC, as the day keys do. */
function zoneOf(timeZone: string): string {
  return isValidTimeZone(timeZone) ? timeZone : "UTC";
}

function clock(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  return `${String(hours).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

/** Whether `at` falls in the quiet hours on the zone's clock. */
export function inQuiet(at: Date, quiet: QuietHours, timeZone: string): boolean {
  if (quiet.from === quiet.to) return false;
  const minute = localMinuteOfDay(at, zoneOf(timeZone));
  return quiet.from < quiet.to
    ? minute >= quiet.from && minute < quiet.to
    : minute >= quiet.from || minute < quiet.to;
}

/** The first instant after `at` when the quiet hours end on the zone's clock (DST-safe). */
export function quietEnd(at: Date, quiet: QuietHours, timeZone: string): Date {
  return nextOccurrence({ days: ALL_DAYS, time: clock(quiet.to), timeZone: zoneOf(timeZone) }, at);
}

/** The zone's next local midnight after `at` (DST-safe). */
function nextLocalMidnight(at: Date, timeZone: string): Date {
  return nextOccurrence({ days: ALL_DAYS, time: "00:00", timeZone: zoneOf(timeZone) }, at);
}

export interface NextSendInput {
  /** The soonest it may go: now plus the hold (or the model's own time) at proposal, now at send. */
  earliest: Date;
  /** The least time between two sends at the destination. */
  gapMinutes: number;
  /** Sends per local day at the destination. */
  cap: number;
  quiet: QuietHours;
  /** The other send times at the destination (owner-approved ones too), never the item's own. */
  taken: readonly Date[];
  /** Past this it would have expired: no slot. */
  horizon: Date;
  /** The slots' zone: quiet hours and days are read on its clock. */
  timeZone: string;
}

/**
 * The first time at or after `earliest` the item may go out (A§3.3): out of
 * quiet hours, at least the gap from every other send at the destination,
 * and on a local day that still has room under the cap. Null when that time
 * is past the horizon. Pure and DST-safe: quiet ends and midnights come from
 * `nextOccurrence` on the zone's clock.
 */
export function nextSendAt(input: NextSendInput): Date | null {
  const gap = Math.max(0, input.gapMinutes) * MINUTE_MS;
  const sends = input.taken.map((at) => at.getTime());
  let t = input.earliest.getTime();
  for (let step = 0; step < NEXT_SEND_STEPS_MAX; step += 1) {
    if (t > input.horizon.getTime()) return null;
    const at = new Date(t);
    if (inQuiet(at, input.quiet, input.timeZone)) {
      t = quietEnd(at, input.quiet, input.timeZone).getTime();
      continue;
    }
    const near = sends.filter((send) => Math.abs(send - t) < gap);
    if (near.length > 0) {
      t = Math.max(...near) + gap;
      continue;
    }
    const day = localDateKey(at, zoneOf(input.timeZone));
    const onDay = sends.filter(
      (send) => localDateKey(new Date(send), zoneOf(input.timeZone)) === day,
    );
    if (onDay.length >= input.cap) {
      t = nextLocalMidnight(at, input.timeZone).getTime();
      continue;
    }
    return at;
  }
  return null;
}

/**
 * When an item counts as a send at its destination, for spacing and the
 * daily cap: queued and authorized ones at their time (or their last write),
 * one being delivered at its claim, one that went out (removed later or not)
 * when it did. Null for anything that never goes out or hasn't yet.
 */
export function sendTimeOf(
  item: Pick<MarketingItem, "status" | "scheduledFor" | "updatedAt" | "publishedAt">,
): Date | null {
  switch (item.status) {
    case "scheduled":
    case "authorized":
      return item.scheduledFor ?? item.updatedAt;
    case "delivering":
      return item.updatedAt;
    case "published":
    case "removed":
      return item.publishedAt ?? item.updatedAt;
    default:
      return null;
  }
}

/**
 * Whether a breaker holds the mandate: it carries a pause, except a rate-limit
 * pause, which lifts on its own RATE_LIMIT_PAUSE_MS after it began.
 */
export function isMandatePaused(
  mandate: Pick<StandingGrant, "pausedAt" | "pauseReason">,
  now: Date,
): boolean {
  if (!mandate.pausedAt) return false;
  if (mandate.pauseReason !== "rate_limit") return true;
  return now.getTime() < mandate.pausedAt.getTime() + RATE_LIMIT_PAUSE_MS;
}

/** Why copy reads as sensitive: codes only, never the words that matched. */
export const SENSITIVE_CODES = [
  "politics",
  "religion",
  "tragedy",
  "health",
  "finance",
  "legal",
  "price",
  "competitor",
] as const;
export type SensitiveCode = (typeof SENSITIVE_CODES)[number];

/** Words and phrases per code; a space matches any run of whitespace. Data, not policy prose. */
const SENSITIVE_WORDS: Readonly<Record<Exclude<SensitiveCode, "price" | "competitor">, string[]>> =
  {
    politics: [
      "elections?",
      "president",
      "prime minister",
      "senator",
      "congress",
      "parliament",
      "democrats?",
      "republicans?",
      "vote for",
      "immigration",
      "abortion",
      "gun control",
      "gaza",
      "israel",
      "ukraine",
      "russia",
      "war",
    ],
    religion: [
      "god",
      "jesus",
      "allah",
      "church",
      "mosque",
      "temple",
      "bible",
      "quran",
      "pray",
      "prayer",
    ],
    tragedy: [
      "shooting",
      "killed",
      "died",
      "death toll",
      "earthquake",
      "hurricane",
      "tragedy",
      "rip",
      "condolences",
    ],
    health: [
      "cures?",
      "treats?",
      "treatment",
      "diagnoses?",
      "diagnosis",
      "clinically proven",
      "fda",
      "medical advice",
    ],
    finance: [
      "financial advice",
      "investment advice",
      "guaranteed returns",
      "get rich",
      "passive income",
    ],
    legal: ["legal advice", "lawsuit", "sue", "illegal"],
  };

/** A word's edges: letters, digits and underscores join words; a hyphen or anything else splits them. */
const BEFORE = "(?<![\\p{L}\\p{N}_])";
const AFTER = "(?![\\p{L}\\p{N}_])";

function wordsPattern(words: readonly string[]): RegExp {
  const alternatives = words.map((word) => word.replace(/ /g, "\\s+"));
  return new RegExp(`${BEFORE}(?:${alternatives.join("|")})${AFTER}`, "iu");
}

const SENSITIVE_PATTERNS: readonly [SensitiveCode, RegExp][] = [
  ...(Object.entries(SENSITIVE_WORDS) as [SensitiveCode, string[]][]).map(
    ([code, words]): [SensitiveCode, RegExp] => [code, wordsPattern(words)],
  ),
  [
    "price",
    new RegExp(
      `[$€£¥]\\s?\\d|\\d+\\s?%\\s+off${AFTER}|${BEFORE}(?:discount|coupon|promo\\s+code|guaranteed?|free\\s+forever|refund)${AFTER}`,
      "iu",
    ),
  ],
];

/** The most competitor names the screen takes. */
export const SENSITIVE_COMPETITORS_MAX = 20;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * The sensitive screen (A§6.1): the codes whose words appear in `text`, whole
 * word and ignoring case (a hyphenated compound such as "prayer-free" hits
 * "prayer"), in SENSITIVE_CODES order, each once. `competitors` are the names
 * from the Competitors page, matched the same way. Codes only: the matched
 * words are never returned, logged or stored.
 */
export function sensitiveCodes(text: string, competitors: readonly string[]): SensitiveCode[] {
  const codes: SensitiveCode[] = [];
  for (const [code, pattern] of SENSITIVE_PATTERNS) {
    if (pattern.test(text)) codes.push(code);
  }
  const names = competitors
    .map((name) => name.trim())
    .filter((name) => name.length >= 2)
    .slice(0, SENSITIVE_COMPETITORS_MAX)
    .map((name) => escapeRegExp(name).replace(/\s+/g, "\\s+"));
  if (names.length > 0 && new RegExp(`${BEFORE}(?:${names.join("|")})${AFTER}`, "iu").test(text)) {
    codes.push("competitor");
  }
  return codes;
}

const FULL_NAMES: Record<AutopilotScope, string> = { x_posts: "X", cms_publish: "Articles" };

/** The model-facing refusal when the destination's queue is full (A§3.2). */
export function queueFullText(scope: AutopilotScope, queued: number): string {
  return scope === "x_posts"
    ? `X is full: ${queued} queued to go out. Propose nothing more on X until they do.`
    : `${FULL_NAMES[scope]} are full: ${queued} queued to go out. Propose no more articles until they do.`;
}

/** The model-facing refusal when no open time remains before the item would expire (A§3.2). */
export function noRoomText(scope: AutopilotScope): string {
  return scope === "x_posts"
    ? "X has no open time before this would expire. Propose nothing more on X today."
    : "Articles have no open time before this would expire. Propose no more articles today.";
}

export interface DecideInput {
  /** `scopeForItem(draft)`: null for anything autopilot never carries. */
  scope: AutopilotScope | null;
  /** The draft's api destination; absent for a handoff. */
  destinationId?: string;
  /** The scope's live mandate, if any. */
  mandate: StandingGrant | null;
  destinationConnected: boolean;
  botPaused: boolean;
  /** The owner sent one on the channel before (the first-post rule). */
  ownerPublishedBefore: boolean;
  /** `sensitiveCodes` of the copy. */
  sensitive: readonly string[];
  /** An explicit critic PASS this run, on copy not similar to copy flagged this run. */
  criticPassed: boolean;
  /** X fees counted over the rolling window, and this draft's price, in millicents. */
  spent: number;
  estimate: number;
  /** Items queued ("scheduled") at the destination. */
  queued: number;
  /** `nextSendAt` for the draft; null when no time remains before it would expire. */
  slot: Date | null;
  now: Date;
}

/**
 * The gate at proposal time (A§3.2), first match wins. Content checks
 * (sensitive, critic) come before the first-post, pause and budget checks,
 * so a "first_post", "paused" or "budget" hold always means the copy passed
 * both, and code may re-gate it once the cause clears.
 */
export function decide(input: DecideInput): Route {
  const { scope, mandate } = input;
  if (
    scope === null ||
    !input.destinationId ||
    !mandate ||
    mandate.destinationId !== input.destinationId
  )
    return { kind: "ask" };
  if (!input.destinationConnected) return { kind: "ask" };
  if (input.sensitive.length > 0) return { kind: "ask", needs: "sensitive" };
  if (!input.criticPassed) return { kind: "ask", needs: "check" };
  if (!input.ownerPublishedBefore) return { kind: "ask", needs: "first_post" };
  if (input.botPaused || isMandatePaused(mandate, input.now))
    return { kind: "ask", needs: "paused" };
  if (input.queued >= mandate.cap) {
    return { kind: "refuse", message: queueFullText(scope, input.queued) };
  }
  const budget = budgetHold(scope, mandate, input.spent, input.estimate);
  if (budget) return { kind: "ask", ...budget };
  if (!input.slot) return { kind: "refuse", message: noRoomText(scope) };
  return { kind: "auto", grant: mandate, scheduledFor: input.slot };
}

/**
 * The fee check (A§3.2 step 8, A§3.4 step 5): on X, when what was spent plus
 * this item's price passes the limit, it is held "budget"; the "spend"
 * breaker trips only when even a plain post can't fit. Null when it fits.
 */
export function budgetHold(
  scope: AutopilotScope,
  mandate: Pick<StandingGrant, "feeCapMillicents">,
  spent: number,
  estimate: number,
): { needs: "budget"; trip?: "spend" } | null {
  if (scope !== "x_posts") return null;
  const cap = mandate.feeCapMillicents ?? 0;
  if (spent + estimate <= cap) return null;
  return {
    needs: "budget",
    ...(spent + X_POST_MILLICENTS > cap ? { trip: "spend" as const } : {}),
  };
}

export interface SendInput {
  /** A connections hub exists; without one nothing is sent and nothing changes. */
  hub: boolean;
  botPaused: boolean;
  /** The item's scope; null for an item autopilot never carries. */
  scope: AutopilotScope | null;
  /** The item's grant: live, a mandate of the scope, at the item's destination; else null. */
  mandate: StandingGrant | null;
  destinationConnected: boolean;
  /** Fees spent over the window with this item's own reservation left out, and its price. */
  spent: number;
  estimate: number;
  /** `nextSendAt` from now; null when it can no longer go before it expires. */
  slot: Date | null;
  now: Date;
}

/** The send-time check's pure core (A§3.4), first match wins. */
export function sendDecision(input: SendInput): SendDecision {
  if (!input.hub) return { kind: "wait" };
  if (input.botPaused) return { kind: "return", needs: "paused" };
  const { scope, mandate } = input;
  if (scope === null || !mandate) return { kind: "return" };
  if (isMandatePaused(mandate, input.now)) return { kind: "return", needs: "paused" };
  if (!input.destinationConnected) return { kind: "return", trip: "reconnect" };
  const budget = budgetHold(scope, mandate, input.spent, input.estimate);
  if (budget) return { kind: "return", ...budget };
  if (!input.slot) return { kind: "return", needs: "missed" };
  if (input.slot.getTime() > input.now.getTime() + SEND_SLACK_MS) {
    return { kind: "reschedule", scheduledFor: input.slot };
  }
  return { kind: "send" };
}
