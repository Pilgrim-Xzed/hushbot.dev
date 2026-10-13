import * as z from "zod";
import type { MarketingItemChannel, MarketingItemKind } from "./marketing-items.js";

/**
 * Autopilot: after one Allow per channel, the bot's proposals there go out on
 * their own, each after a wait in Going out the owner can stop. These are the
 * policy data and the owner-facing words; the gate itself runs in core.
 * Replies, comments, outreach, LinkedIn, Reddit and Hacker News are never
 * covered.
 */
export const AUTOPILOT_SCOPES = ["x_posts", "cms_publish"] as const;
export const AutopilotScopeSchema = z.enum(AUTOPILOT_SCOPES);
export type AutopilotScope = z.infer<typeof AutopilotScopeSchema>;

const SCOPES: ReadonlySet<string> = new Set(AUTOPILOT_SCOPES);
export function isAutopilotScope(scope: string): scope is AutopilotScope {
  return SCOPES.has(scope);
}

export interface AutopilotScopeRule {
  channel: Extract<MarketingItemChannel, "x" | "cms">;
  kind: Extract<MarketingItemKind, "post" | "article">;
  /** Items per local day: the default the sheet offers and the most it allows. */
  capDefault: number;
  capMax: number;
  /** The least time between two sends at the destination. */
  gapMinutes: number;
  /** How long an item waits in Going out: the default and the choices. */
  holdDefault: number;
  holdChoices: readonly number[];
  /** X fees per rolling 30 days, in millicents. */
  feeCapDefault?: number;
  feeCapChoices?: readonly number[];
}

export const SCOPE_RULES = {
  x_posts: {
    channel: "x",
    kind: "post",
    capDefault: 2,
    capMax: 5,
    gapMinutes: 180,
    holdDefault: 120,
    holdChoices: [30, 60, 120, 240, 480, 720],
    feeCapDefault: 500_000,
    feeCapChoices: [100_000, 200_000, 500_000, 1_000_000, 2_000_000, 5_000_000],
  },
  cms_publish: {
    channel: "cms",
    kind: "article",
    capDefault: 1,
    capMax: 2,
    gapMinutes: 720,
    holdDefault: 240,
    holdChoices: [60, 120, 240, 480, 720, 1440],
  },
} as const satisfies Record<AutopilotScope, AutopilotScopeRule>;

/** The scope that could carry an item: an X post or a CMS article; null for anything else. */
export function scopeForItem(item: { channel: string; kind: string }): AutopilotScope | null {
  for (const scope of AUTOPILOT_SCOPES) {
    const rule = SCOPE_RULES[scope];
    if (item.channel === rule.channel && item.kind === rule.kind) return scope;
  }
  return null;
}

const SCOPE_NAMES: Record<AutopilotScope, string> = { x_posts: "X", cms_publish: "Articles" };
/** The channel's name on the Autopilot card and in its notices. */
export function autopilotScopeName(scope: AutopilotScope): string {
  return SCOPE_NAMES[scope];
}

/** How long one Allow lasts; Renew is another Allow. */
export const AUTOPILOT_DAYS = 30;
/** The version of the consent text below; an Allow must carry it. */
export const CONSENT_VERSION = 1;
/** Quiet hours as minutes of the local day: 9:00 PM to 8:00 AM. */
export const QUIET_FROM_DEFAULT = 21 * 60;
export const QUIET_TO_DEFAULT = 8 * 60;
/** CMS providers whose adapter can put a live article back to draft; live articles need one. */
export const UNPUBLISH_PROVIDERS = [
  "wordpress",
  "wordpress_com",
  "ghost",
  "webflow",
  "fake",
] as const;
const UNPUBLISH: ReadonlySet<string> = new Set(UNPUBLISH_PROVIDERS);
export function isUnpublishProvider(provider: string): boolean {
  return UNPUBLISH.has(provider);
}
/** The line a live article may end with; off unless the owner turns it on. */
export const AI_DISCLOSURE_LINE = "Drafted with AI.";
/** Unedited owner approvals in a row on a channel before the card offers autopilot. */
export const AUTOPILOT_OFFER_STREAK = 10;

/** Why a breaker paused a mandate; "stops" ends it instead. */
export const PAUSE_REASONS = [
  "removed",
  "reconnect",
  "rate_limit",
  "refused",
  "failures",
  "spend",
  "stops",
] as const;
export const PauseReasonSchema = z.enum(PAUSE_REASONS);
export type PauseReason = z.infer<typeof PauseReasonSchema>;

export const BOT_PAUSED_TEXT = "Autopilot paused. Nothing goes out on its own.";
export const NEVER_ON_ITS_OWN = "replies, messages, likes, follows and ads";

const dollars = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 0,
  maximumFractionDigits: 0,
});
const cents = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
/** Millicents as dollars, rounded up to the cent: "$5", "$0.21". */
export function moneyLabel(millicents: number): string {
  const total = Math.max(0, Math.ceil(millicents / 1000));
  return total % 100 === 0 ? dollars.format(total / 100) : cents.format(total / 100);
}

/** A wait or gap in minutes: "30 min", "2 h", "1 h 30 min". */
export function holdLabel(minutes: number): string {
  const whole = Math.max(0, Math.round(minutes));
  if (whole < 60) return `${whole} min`;
  const rest = whole % 60;
  const hours = `${Math.floor(whole / 60)} h`;
  return rest === 0 ? hours : `${hours} ${rest} min`;
}

/** The notice for a paused (or, for "stops", ended) mandate. */
export function pauseText(
  scope: AutopilotScope,
  reason: PauseReason,
  feeCapMillicents?: number,
): string {
  const x = scope === "x_posts";
  const name = autopilotScopeName(scope);
  switch (reason) {
    case "removed":
      return x ? "Paused X: a post was removed." : "Paused Articles: an article was removed.";
    case "reconnect":
      return x ? "Paused X: reconnect X." : "Paused Articles: reconnect your blog.";
    case "rate_limit":
      return `Paused ${name}: rate limited. It resumes on its own in 24 h.`;
    case "refused":
      return x ? "Paused X: X refused a post." : "Paused Articles: your blog refused an article.";
    case "failures":
      return x ? "Paused X: two posts failed." : "Paused Articles: two articles failed.";
    case "spend":
      return feeCapMillicents === undefined
        ? `Paused ${name}: its fee limit is used.`
        : `Paused ${name}: its ${moneyLabel(feeCapMillicents)} for fees is used.`;
    case "stops":
      return `${name} ${x ? "is" : "are"} back to Ask: you stopped 3 this week.`;
  }
}

/** The consent sheet's first line, above every channel's lines. */
export const CONSENT_INTRO = "Hush may post for you through each account’s official API.";

/**
 * A channel's consent lines on the sheet, version CONSENT_VERSION. `quiet` is
 * the caller's rendering of the quiet range on the reader's clock, or null
 * when there are none. The destination is named on the channel line above
 * these, not in them.
 */
export function consentLines(
  scope: AutopilotScope,
  v: {
    cap: number;
    holdMinutes: number;
    feeCapMillicents?: number;
    quiet: string | null;
    destinationName: string;
  },
): string[] {
  const spacing = v.cap > 1 ? `, at least ${holdLabel(SCOPE_RULES[scope].gapMinutes)} apart` : "";
  const quiet = v.quiet === null ? "" : `, never ${v.quiet}`;
  const limit = `Up to ${v.cap} a day${spacing}${quiet}.`;
  const wait = `Each waits ${holdLabel(v.holdMinutes)} in Going out, where you can stop or edit it.`;
  if (scope === "cms_publish")
    return ["Live articles from your Space.", limit, wait, "Take down puts it back to draft."];
  const fees = moneyLabel(v.feeCapMillicents ?? SCOPE_RULES.x_posts.feeCapDefault);
  return [
    "Original posts and threads from your plan. No replies, likes, follows, reposts or messages.",
    limit,
    wait,
    `Up to ${fees} in X fees every 30 days.`,
  ];
}
