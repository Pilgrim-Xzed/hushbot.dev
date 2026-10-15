import type {
  AutopilotBlocked,
  AutopilotDestination,
  AutopilotRow,
  AutopilotScope,
  AutopilotScopeRule,
  AutopilotView,
  Destination,
} from "@hush/contracts";
import {
  AUTOPILOT_DAYS,
  AUTOPILOT_OFFER_STREAK,
  autopilotScopeName,
  consentLines,
  findCmoSlot,
  holdLabel,
  isUnpublishProvider,
  isValidTimeZone,
  localDateKey,
  moneyLabel,
  pauseText,
  SCOPE_RULES,
} from "@hush/contracts";
import { destinationName } from "./connections";
import { clockLabel } from "./feed";
import { deviceTimeZone, formatTimeOfDay } from "./schedule-format";

/*
 * The Autopilot card's and sheet's words, from `autopilot.get`. The policy
 * and the consent text are the contract's; what each row says in each state,
 * the choice lists and the times on the reader's clock are the web's. Times
 * go through `clockLabel`; quiet hours are minutes of the slots' day, written
 * on the reader's 12-hour clock with the slots' city when the zones differ.
 */

const DAY_MS = 86_400_000;

/** A scope's rule, widened so the optional fee fields read the same for both scopes. */
function ruleOf(scope: AutopilotScope): AutopilotScopeRule {
  return SCOPE_RULES[scope];
}
/** A mandate this close to its end says so on its row, and the sheet offers Renew. */
export const ENDING_SOON_MS = 3 * DAY_MS;

/** What a row's one button does. */
export type AutopilotRowAction =
  | "connect"
  | "turn_on"
  | "change"
  | "renew"
  | "resume"
  | "reconnect"
  | "allow";

/** One channel's line on the card: its name, what it says now, and its button. */
export type AutopilotRowLine = {
  scope: AutopilotScope;
  name: string;
  text: string;
  action: AutopilotRowAction | null;
};

/** The zone's city as people say it: "America/New_York" → "New York". */
export function zoneCity(timeZone: string): string {
  return (timeZone.split("/").at(-1) ?? timeZone).replaceAll("_", " ");
}

function canonicalZone(timeZone: string): string {
  if (!isValidTimeZone(timeZone)) return deviceTimeZone();
  return new Intl.DateTimeFormat("en-US", { timeZone }).resolvedOptions().timeZone;
}

/** Whether two zone ids name the same zone (aliases included). */
export function sameZone(a: string, b: string): boolean {
  return canonicalZone(a) === canonicalZone(b);
}

/** A minute of the day on the reader's 12-hour clock: 1260 → "9:00 PM". */
export function minuteLabel(minutes: number, locale?: string): string {
  const whole = ((Math.round(minutes) % 1440) + 1440) % 1440;
  const hours = String(Math.floor(whole / 60)).padStart(2, "0");
  const rest = String(whole % 60).padStart(2, "0");
  return formatTimeOfDay(`${hours}:${rest}`, locale);
}

/** ", New York time" when the slots count in another zone than the reader's; "" otherwise. */
export function zoneSuffix(readerZone: string, slotsZone: string): string {
  return sameZone(readerZone, slotsZone) ? "" : `, ${zoneCity(slotsZone)} time`;
}

/**
 * Quiet hours as the reader reads them: "9:00 PM–8:00 AM", with ", New York
 * time" when the slots' zone is not the reader's; null when there are none
 * (from equals to).
 */
export function quietRange(
  from: number,
  to: number,
  readerZone: string,
  slotsZone: string,
  locale?: string,
): string | null {
  if (from === to) return null;
  return `${minuteLabel(from, locale)}–${minuteLabel(to, locale)}${zoneSuffix(readerZone, slotsZone)}`;
}

/** The card's quiet line: "Quiet 9:00 PM–8:00 AM", or "No quiet hours". */
export function quietLine(view: AutopilotView, readerZone: string, locale?: string): string {
  const { quietFrom, quietTo, timeZone } = view.settings;
  const range = quietRange(quietFrom, quietTo, readerZone, timeZone, locale);
  return range ? `Quiet ${range}` : "No quiet hours";
}

/** A date without its time, in the reader's zone: "3 Oct", the year only when it isn't this one. */
export function dateLabel(
  at: string,
  options: { timeZone: string; now: Date; locale?: string | undefined },
): string {
  const zone = isValidTimeZone(options.timeZone) ? options.timeZone : deviceTimeZone();
  const year = (when: Date | string) => localDateKey(when, zone).slice(0, 4);
  return new Intl.DateTimeFormat(options.locale, {
    timeZone: zone,
    day: "numeric",
    month: "short",
    ...(year(at) !== year(options.now) ? { year: "numeric" } : {}),
  }).format(new Date(at));
}

/** How long until an item goes out: "in 1 h 40 m", "in 25 m"; null once it is due. */
export function goesOutIn(at: string, now: Date): string | null {
  const minutes = Math.ceil((Date.parse(at) - now.getTime()) / 60_000);
  if (!Number.isFinite(minutes) || minutes <= 0) return null;
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const rest = minutes % 60;
  const parts = [
    ...(days > 0 ? [`${days} d`] : []),
    ...(hours > 0 ? [`${hours} h`] : []),
    ...(rest > 0 && days === 0 ? [`${rest} m`] : []),
  ];
  return `in ${parts.join(" ")}`;
}

/** Going out's line for an autopilot item: "Goes out 2:30 PM · in 1 h 40 m"; Sending… once due. */
export function goingOutLine(
  at: string | undefined,
  options: { now: Date; timeZone: string },
): string {
  const left = at ? goesOutIn(at, options.now) : null;
  return at && left ? `Goes out ${clockLabel(at, options)} · ${left}` : "Sending…";
}

/** Whether any channel runs on its own, or the owner paused the whole bot: the card's live look. */
export function autopilotLive(view: AutopilotView): boolean {
  return (
    view.settings.pausedAt !== undefined ||
    view.rows.some(
      (row) => row.state === "on" || row.state === "paused" || row.state === "reconnect",
    )
  );
}

/** "Autopilot", "Autopilot · On" or "Autopilot · Paused". */
export function autopilotState(view: AutopilotView): "On" | "Paused" | null {
  if (view.settings.pausedAt !== undefined) return "Paused";
  return view.rows.some((row) => row.state === "on") ? "On" : null;
}

/** The newest destination the scope can use: the sheet's default. */
export function newestDestination(row: AutopilotRow): AutopilotDestination | null {
  let newest: AutopilotDestination | null = null;
  for (const destination of row.destinations) {
    if (!newest || Date.parse(destination.connectedAt) > Date.parse(newest.connectedAt))
      newest = destination;
  }
  return newest;
}

/** The blog an articles row names: its mandate's, else the newest it could use. */
function blogName(row: AutopilotRow, destinations: readonly Destination[]): string | null {
  const id = row.mandate?.destinationId;
  const own = id ? row.destinations.find((destination) => destination.id === id) : undefined;
  if (own) return own.name;
  if (id) return destinationName(destinations, id);
  return newestDestination(row)?.name ?? null;
}

/** A connected CMS that can't put an article back to draft, so can't carry live ones. */
function lockedBlog(destinations: readonly Destination[]): string | null {
  return (
    destinations.find(
      (destination) => destination.kind === "cms" && !isUnpublishProvider(destination.provider),
    )?.name ?? null
  );
}

/** The defaults an off row offers: "2 a day · waits 2 h · fees up to $5". */
export function defaultsSummary(scope: AutopilotScope): string {
  const rule = ruleOf(scope);
  const head = `${rule.capDefault} a day`;
  if (rule.feeCapDefault === undefined)
    return `${head} · live · waits ${holdLabel(rule.holdDefault)}`;
  return `${head} · waits ${holdLabel(rule.holdDefault)} · fees up to ${moneyLabel(rule.feeCapDefault)}`;
}

type RowContext = {
  now: Date;
  /** The reader's zone, for times. */
  timeZone: string;
  /** The card is live: an off row offers Turn on itself. */
  live: boolean;
  /** Every destination the bot has, for a blog's name. */
  destinations: readonly Destination[];
};

/** What one channel's row says and offers, in each state (A§2.1). */
export function rowLine(row: AutopilotRow, context: RowContext): AutopilotRowLine {
  const { scope } = row;
  const x = scope === "x_posts";
  const name = autopilotScopeName(scope);
  const at = (iso: string) => clockLabel(iso, context);
  const day = (iso: string) => dateLabel(iso, context);
  const mandate = row.mandate;
  const line = (text: string, action: AutopilotRowAction | null, shown = name) => ({
    scope,
    name: shown,
    text,
    action,
  });

  if (row.state === "ended") {
    if (mandate?.pauseReason === "stops") return line(pauseText(scope, "stops"), "turn_on");
    const ended = mandate ? day(mandate.revokedAt ?? mandate.expiresAt) : null;
    const counts = `${row.sent30d} out · ${row.removed30d} removed`;
    return line(
      `${ended ? `Ended ${ended} · ` : ""}${counts}. Posts wait for you.`,
      mandate ? "renew" : "turn_on",
    );
  }
  if (row.state === "reconnect") {
    const fresh = row.destinations.some((destination) => destination.id !== mandate?.destinationId);
    return line(
      x ? "Reconnect X, then allow again." : "Reconnect your blog, then allow again.",
      fresh ? "allow" : "reconnect",
    );
  }
  if (row.state === "paused" && mandate?.pauseReason) {
    return line(pauseText(scope, mandate.pauseReason, mandate.feeCapMillicents), "resume");
  }
  if ((row.state === "on" || row.state === "paused") && mandate) {
    const ending = Date.parse(mandate.expiresAt) - context.now.getTime() <= ENDING_SOON_MS;
    const tail = ending ? ` · Ends ${day(mandate.expiresAt)}` : "";
    if (row.firstPostNeeded)
      return line(`Your first post waits for your tap.${tail}`, ending ? "renew" : "change");
    const parts = [`${row.sentToday} of ${mandate.cap} today`];
    if (row.nextAt) parts.push(`next ${at(row.nextAt)}`);
    if (x && mandate.feeCapMillicents !== undefined)
      parts.push(
        `${moneyLabel(row.spentMillicents ?? 0)} of ${moneyLabel(mandate.feeCapMillicents)}`,
      );
    if (!x) {
      const blog = blogName(row, context.destinations);
      parts.push(blog ? `live on ${blog}` : "live");
    }
    return line(`${parts.join(" · ")}${tail}`, ending ? "renew" : "change");
  }
  // Off.
  if (row.destinations.length === 0) {
    const locked = x || row.otherDestinations === 0 ? null : lockedBlog(context.destinations);
    if (!x && row.otherDestinations > 0)
      return line(
        "Autopilot needs WordPress, WordPress.com, Ghost or Webflow",
        null,
        locked ? `Articles on ${locked}` : name,
      );
    return line(x ? "Connect X first" : "Connect your blog first", "connect");
  }
  const blog = x ? null : blogName(row, context.destinations);
  return line(
    defaultsSummary(scope),
    context.live ? "turn_on" : null,
    blog ? `Articles on ${blog}` : name,
  );
}

/** Rows the sheet's Turn on covers: channels with somewhere to post and nothing live yet. */
export function scopesToTurnOn(view: AutopilotView): AutopilotScope[] {
  return view.rows
    .filter((row) => row.destinations.length > 0 && (row.state === "off" || row.state === "ended"))
    .map((row) => row.scope);
}

/** The earned offer on an off row: "10 X posts went out as written. Let X post on its own?" */
export function offerText(row: AutopilotRow): string | null {
  if (row.state !== "off" || row.destinations.length === 0) return null;
  if (row.streak < AUTOPILOT_OFFER_STREAK) return null;
  return row.scope === "x_posts"
    ? `${row.streak} X posts went out as written. Let X post on its own?`
    : `${row.streak} articles went out as written. Let them go live on their own?`;
}

/** Where Not now on an offer is kept, on this device only. */
export function offerKey(botId: string, scope: AutopilotScope): string {
  return `hush.autopilot.offer.${botId}.${scope}`;
}

/** Whether the owner said Not now to the offer here; storage that can't be read reads as not. */
export function offerDismissed(botId: string, scope: AutopilotScope): boolean {
  try {
    return localStorage.getItem(offerKey(botId, scope)) === "1";
  } catch {
    return false;
  }
}

export function dismissOffer(botId: string, scope: AutopilotScope): void {
  try {
    localStorage.setItem(offerKey(botId, scope), "1");
  } catch {
    // Storage may be unavailable; the offer then shows again next time.
  }
}

/** A slot run that stopped on the computer, as its note and notification read. */
export function blockedLine(entry: AutopilotBlocked): string | null {
  const slot = findCmoSlot(entry.slot)?.name ?? "A run";
  if (entry.outcome === "human_check") return `${slot} stopped at a human check on the computer.`;
  if (entry.outcome === "needs_owner") return `${slot} stopped: it needs you on the computer.`;
  if (entry.outcome === "waiting_app") return `${slot} is waiting for your app request.`;
  return null;
}

/** "Runs are paused: your plan ended." when any slot run in the view stopped for a plan. */
export function planEnded(view: AutopilotView): boolean {
  return view.blocked.some((entry) => entry.outcome === "needs_plan");
}

/* The sheet's choices: value and label, in menu order. */

export type Choice = readonly [number, string];

export function capChoices(scope: AutopilotScope): Choice[] {
  return Array.from({ length: ruleOf(scope).capMax }, (_, index) => [
    index + 1,
    `${index + 1} a day`,
  ]);
}

export function holdChoices(scope: AutopilotScope): Choice[] {
  return ruleOf(scope).holdChoices.map((minutes) => [minutes, `waits ${holdLabel(minutes)}`]);
}

/** X's fee limits; none for articles. */
export function feeChoices(scope: AutopilotScope): Choice[] {
  return (ruleOf(scope).feeCapChoices ?? []).map((millicents) => [
    millicents,
    `fees up to ${moneyLabel(millicents)}`,
  ]);
}

/** 24 whole hours on the reader's clock, plus the stored minute when it falls between them. */
export function quietChoices(current: number, locale?: string): Choice[] {
  const hours: number[] = Array.from({ length: 24 }, (_, hour) => hour * 60);
  if (!hours.includes(current)) hours.push(current);
  return hours.sort((a, b) => a - b).map((minutes) => [minutes, minuteLabel(minutes, locale)]);
}

/** "X · connected 3 Oct": the sheet's destination picker. */
export function destinationChoice(
  destination: AutopilotDestination,
  options: { timeZone: string; now: Date },
): string {
  return `${destination.name} · connected ${dateLabel(destination.connectedAt, options)}`;
}

/** What the owner picks for one channel on the sheet. */
export type ChannelChoice = {
  destinationId: string;
  cap: number;
  holdMinutes: number;
  /** X only. */
  feeCapMillicents?: number;
};

/** The sheet's starting values: the live mandate's (Change, Renew), else the defaults. */
export function initialChoice(row: AutopilotRow): ChannelChoice | null {
  const rule = ruleOf(row.scope);
  const mandate = row.mandate;
  const kept = mandate
    ? row.destinations.find((destination) => destination.id === mandate.destinationId)
    : undefined;
  const destination = kept ?? newestDestination(row);
  if (!destination) return null;
  const cap = mandate && mandate.cap <= rule.capMax ? mandate.cap : rule.capDefault;
  const hold =
    mandate?.holdMinutes !== undefined && rule.holdChoices.includes(mandate.holdMinutes)
      ? mandate.holdMinutes
      : rule.holdDefault;
  const fee =
    mandate?.feeCapMillicents !== undefined &&
    rule.feeCapChoices?.includes(mandate.feeCapMillicents)
      ? mandate.feeCapMillicents
      : rule.feeCapDefault;
  return {
    destinationId: destination.id,
    cap,
    holdMinutes: hold,
    ...(fee !== undefined ? { feeCapMillicents: fee } : {}),
  };
}

/** The consent lines for a channel as chosen, with the quiet range on the reader's clock. */
export function consentFor(
  scope: AutopilotScope,
  choice: ChannelChoice,
  quiet: string | null,
  destinationName: string,
): string[] {
  return consentLines(scope, {
    cap: choice.cap,
    holdMinutes: choice.holdMinutes,
    ...(choice.feeCapMillicents !== undefined ? { feeCapMillicents: choice.feeCapMillicents } : {}),
    quiet,
    destinationName,
  });
}

/** When an Allow made now ends: "Ends 11 Nov." */
export function allowEndsOn(options: { timeZone: string; now: Date }): string {
  return dateLabel(
    new Date(options.now.getTime() + AUTOPILOT_DAYS * DAY_MS).toISOString(),
    options,
  );
}

/** The sheet's title for a channel opened from Change or Renew: "X autopilot". */
export function channelTitle(scope: AutopilotScope): string {
  return `${autopilotScopeName(scope)} autopilot`;
}
