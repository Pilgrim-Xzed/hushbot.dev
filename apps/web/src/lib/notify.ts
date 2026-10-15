import type { AutopilotView, Bot } from "@hush/contracts";
import { autopilotScopeName, isValidTimeZone, localDateKey, pauseText } from "@hush/contracts";
import { blockedLine, dateLabel, ENDING_SOON_MS } from "./autopilot";
import { needsYouOf } from "./feed";
import { rpc } from "./rpc";
import { effectiveTimeZone } from "./time-zone";

/*
 * The opt-in notifications: how many Feed posts wait on the owner, what
 * autopilot needs from them (a pause, a run stopped on the computer, a
 * mandate about to end), a sign-in left waiting, and a bot that stopped to
 * ask them something. Counts, fixed words and a bot's own name only, never
 * a message's words. At most one per check, never between 21:00 and 08:00 in
 * the owner's zone, and never while Hush is the window in front. The switch, the day the count last
 * fired and the notices already shown are this device's conveniences:
 * storage that cannot be read simply reads as off, or as nothing seen.
 */

/** "1": the owner turned Notify me on, on this device. */
export const NOTIFY_KEY = "hush.feed.notify";
/** The owner's local day ("YYYY-MM-DD") a notification last went out. */
export const NOTIFIED_DAY_KEY = "hush.feed.notifiedDay";

/** Notifications wait outside these hours, in the owner's zone. */
export const NOTIFY_FROM_HOUR = 8;
export const NOTIFY_UNTIL_HOUR = 21;

export const NOTIFY_TITLE = "Hush";

/** The autopilot notices already shown on this device, newest last. */
export const AUTOPILOT_SEEN_KEY = "hush.autopilot.seen";
/** How many of them are kept. */
export const AUTOPILOT_SEEN_MAX = 50;

export function needsYouBody(count: number): string {
  return count === 1 ? "1 post needs you" : `${count} posts need you`;
}

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Storage may be unavailable; the switch then reads as off next time.
  }
}

export function notifyEnabled(): boolean {
  return read(NOTIFY_KEY) === "1";
}

export function setNotifyEnabled(on: boolean): void {
  write(NOTIFY_KEY, on ? "1" : null);
}

export function notifiedDay(): string | null {
  return read(NOTIFIED_DAY_KEY);
}

export function markNotified(now: Date, timeZone: string): void {
  write(NOTIFIED_DAY_KEY, localDateKey(now, timeZone));
}

/** The keys of autopilot notices already shown here; none when storage can't be read. */
export function autopilotSeen(): string[] {
  try {
    const parsed: unknown = JSON.parse(read(AUTOPILOT_SEEN_KEY) ?? "[]");
    return Array.isArray(parsed)
      ? parsed.filter((key): key is string => typeof key === "string")
      : [];
  } catch {
    return [];
  }
}

/** Keeps a shown notice's key, the newest AUTOPILOT_SEEN_MAX only. */
export function markAutopilotSeen(key: string): void {
  const kept = autopilotSeen().filter((seen) => seen !== key);
  kept.push(key);
  write(AUTOPILOT_SEEN_KEY, JSON.stringify(kept.slice(-AUTOPILOT_SEEN_MAX)));
}

/** One autopilot notice: its fixed body, and the key it is shown once by. */
export type AutopilotNotice = { key: string; body: string };

/**
 * The autopilot notice a check would show, in priority order: a channel a
 * breaker paused (or three Stops ended), then a slot run that stopped on the
 * computer, then a mandate within 3 days of its end. Each once, by key
 * (`grantId:pausedAt`, `slot:at`, `grantId:ending`); null when all were shown.
 */
export function autopilotNotice(
  view: AutopilotView,
  options: { now: Date; timeZone: string; seen: ReadonlySet<string> },
): AutopilotNotice | null {
  const pauses = view.rows.flatMap((row): AutopilotNotice[] => {
    const mandate = row.mandate;
    if (!mandate?.pauseReason) return [];
    if (row.state === "paused" && mandate.pausedAt)
      return [
        {
          key: `${mandate.id}:${mandate.pausedAt}`,
          body: pauseText(row.scope, mandate.pauseReason, mandate.feeCapMillicents),
        },
      ];
    if (row.state === "ended" && mandate.pauseReason === "stops" && mandate.revokedAt)
      return [{ key: `${mandate.id}:${mandate.revokedAt}`, body: pauseText(row.scope, "stops") }];
    return [];
  });
  const blocked = view.blocked.flatMap((entry): AutopilotNotice[] => {
    const body = blockedLine(entry);
    return body ? [{ key: `${entry.slot}:${entry.at}`, body }] : [];
  });
  const ending = view.rows.flatMap((row): AutopilotNotice[] => {
    const mandate = row.mandate;
    if (!mandate || (row.state !== "on" && row.state !== "paused")) return [];
    const left = Date.parse(mandate.expiresAt) - options.now.getTime();
    if (left <= 0 || left > ENDING_SOON_MS) return [];
    const date = dateLabel(mandate.expiresAt, options);
    return [
      {
        key: `${mandate.id}:ending`,
        body: `${autopilotScopeName(row.scope)} autopilot ends ${date}.`,
      },
    ];
  });
  return [...pauses, ...blocked, ...ending].find((notice) => !options.seen.has(notice.key)) ?? null;
}

/** Whether a notice may show now: turned on, Hush not in front, and daytime in the owner's zone. */
export function mayNotify(check: Pick<NotifyCheck, "enabled" | "focused" | "now" | "timeZone">) {
  if (!check.enabled || check.focused) return false;
  const hour = localHour(check.now, check.timeZone);
  return hour >= NOTIFY_FROM_HOUR && hour < NOTIFY_UNTIL_HOUR;
}

/** The hour of the day, 0..23, in the zone; the device's own for a zone it doesn't know. */
export function localHour(now: Date, timeZone: string): number {
  const hour = new Intl.DateTimeFormat("en-GB", {
    timeZone: isValidTimeZone(timeZone) ? timeZone : undefined,
    hour: "2-digit",
    hourCycle: "h23",
  }).format(now);
  return Number.parseInt(hour, 10);
}

/**
 * Posts that needed the owner at the last look at each CMO, this session:
 * what its Feed last showed, or what the last check counted. A notification
 * says only that more need them than that, so posts the owner already saw,
 * or cleared, never count as news.
 */
const needsYouSeen = new Map<string, number>();

export function noteNeedsYou(botId: string, count: number): void {
  needsYouSeen.set(botId, count);
}

/** The count at the last look; 0 before any this session. */
export function needsYouNoted(botId: string): number {
  return needsYouSeen.get(botId) ?? 0;
}

export type NotifyCheck = {
  enabled: boolean;
  /** Posts that need the owner now, and before this run finished. */
  count: number;
  previous: number;
  /** Hush is the focused window. */
  focused: boolean;
  now: Date;
  timeZone: string;
  /** The local day a notification last went out, if any. */
  lastDay: string | null;
};

/**
 * True only when every rule holds: turned on, more posts need the owner
 * than before, Hush is not in front, it is daytime in the owner's zone, and
 * none went out today.
 */
export function shouldNotify(check: NotifyCheck): boolean {
  if (!mayNotify(check) || check.count <= check.previous) return false;
  return check.lastDay !== localDateKey(check.now, check.timeZone);
}

/** What this runtime allows: "unsupported" where there is no Notification API at all. */
export type NotifyPermission = NotificationPermission | "unsupported";

export function notifyPermission(): NotifyPermission {
  return typeof Notification === "undefined" ? "unsupported" : Notification.permission;
}

/** Asks once, from the switch; whatever the runtime answers, or "denied" when asking fails. */
export async function requestNotifyPermission(): Promise<NotifyPermission> {
  if (typeof Notification === "undefined") return "unsupported";
  if (Notification.permission !== "default") return Notification.permission;
  try {
    return await Notification.requestPermission();
  } catch {
    return "denied";
  }
}

/** Shows the count; a click brings Hush forward and runs `onOpen`. Null when nothing showed. */
export function showNeedsYou(count: number, onOpen: () => void): Notification | null {
  return showNotice(needsYouBody(count), "hush-feed", onOpen);
}

/** Shows an autopilot notice's fixed body; its click opens the Feed like the count's. */
export function showAutopilotNotice(body: string, onOpen: () => void): Notification | null {
  return showNotice(body, "hush-autopilot", onOpen);
}

/** The owner's private sign-in has waited 15 minutes; a click opens that bot's computer. */
export function showSignInIdle(onOpen: () => void): Notification | null {
  return showNotice("Bots are waiting on your sign-in", "hush-sign-in", onOpen);
}

/**
 * A bot stopped on a question, a request or a review for its owner while
 * Hush was in the background; a click opens that conversation. The body
 * carries the bot's name and nothing of what it asked.
 */
export function showBotNeedsYou(
  botName: string,
  botId: string,
  onOpen: () => void,
): Notification | null {
  return showNotice(`${botName} needs you`, `hush-needs-you:${botId}`, onOpen);
}

/** Whether a per-event notice may go out now: on, allowed, Hush not in front, and daytime. */
export function canNotifyNow(): boolean {
  return (
    notifyEnabled() &&
    notifyPermission() === "granted" &&
    mayNotify({
      enabled: true,
      focused: document.hasFocus(),
      now: new Date(),
      timeZone: effectiveTimeZone(),
    })
  );
}

function showNotice(body: string, tag: string, onOpen: () => void): Notification | null {
  if (notifyPermission() !== "granted") return null;
  try {
    const notification = new Notification(NOTIFY_TITLE, { body, tag });
    notification.onclick = () => {
      window.focus();
      onOpen();
      notification.close();
    };
    return notification;
  } catch {
    return null;
  }
}

/** What a check needs from the app: the bots it knows, and a way to open a CMO's Feed. */
export type CmoNoticeContext = {
  /** A bot the account owns, by id; undefined when unknown. */
  bot: (botId: string) => Bot | undefined;
  /** Brings the CMO's Feed forward: a notification's click. */
  openFeed: (botId: string) => void;
};

/** The autopilot view beside the ledger; null on an older API or a failed read. */
async function readAutopilot(botId: string): Promise<AutopilotView | null> {
  try {
    return await rpc.autopilot.get({ botId });
  } catch {
    return null;
  }
}

/**
 * A run of a CMO, or of one of its task sessions, completed while Hush was in
 * the background, with Notify me on and allowed. One read of the ledger and
 * one of the autopilot view, then at most one notification, in the order
 * pause > blocked run > ending mandate > posts that need the owner: an
 * autopilot notice once each (`hush.autopilot.seen`), the count when more
 * posts need the owner than at their last look, at most once a day. Never at
 * night. A click opens the Feed. The last look is taken before the read, so a
 * Feed that reads again for the same run never counts as the owner having seen it.
 */
export async function checkCmoNotices(botId: string, ctx: CmoNoticeContext): Promise<void> {
  const bot = ctx.bot(botId);
  const root = bot?.parentBotId ? ctx.bot(bot.parentBotId) : bot;
  if (
    root?.templateId !== "cmo" ||
    !notifyEnabled() ||
    notifyPermission() !== "granted" ||
    document.hasFocus()
  )
    return;
  const previous = needsYouNoted(root.id);
  const [ledger, view] = await Promise.all([
    rpc.feed.get({ botId: root.id }).then(
      (feed) => feed,
      () => null,
    ),
    readAutopilot(root.id),
  ]);
  const count = ledger ? needsYouOf(ledger).length : null;
  const now = new Date();
  const timeZone = effectiveTimeZone();
  const open = () => ctx.openFeed(root.id);
  const gate = { enabled: notifyEnabled(), focused: document.hasFocus(), now, timeZone };
  const notice =
    view && mayNotify(gate)
      ? autopilotNotice(view, { now, timeZone, seen: new Set(autopilotSeen()) })
      : null;
  if (notice && showAutopilotNotice(notice.body, open)) {
    // The posts that need the owner stay news: the next check may still say how many.
    markAutopilotSeen(notice.key);
    return;
  }
  if (count === null) return;
  noteNeedsYou(root.id, count);
  const check = { ...gate, count, previous, lastDay: notifiedDay() };
  if (shouldNotify(check) && showNeedsYou(count, open)) markNotified(now, timeZone);
}
