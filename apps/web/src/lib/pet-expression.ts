import type { ChatPreview } from "@hush/contracts";

/** What the pet's face says, highest priority first. */
export const EXPRESSIONS = [
  "dangling",
  "oops",
  "alert",
  "happy",
  "sending",
  "working",
  "listening",
  "sleepy",
  "idle",
] as const;
export type Expression = (typeof EXPRESSIONS)[number];
/** Every face the mascot can draw: the pet's, plus those only a chat's mascot makes. */
export type MascotExpression = Expression | "curious";

/** A failed send, or a feed that keeps failing. */
export const OOPS_MS = 3_000;
/** A bot replied. */
export const HAPPY_REPLY_MS = 4_000;
/** A press on the mascot that was not a drag. */
export const HAPPY_BOOP_MS = 1_200;
/** Nothing has happened for this long. */
export const SLEEPY_AFTER_MS = 10 * 60_000;
/** Consecutive failed polls (not sign-outs) that count as an oops. */
export const PREVIEW_ERROR_STREAK = 3;

export interface ExpressionInputs {
  readonly signedIn: boolean;
  readonly dragging: boolean;
  readonly oopsUntil?: number;
  /** A bot asked its owner to step in on its computer. */
  readonly needsYou: boolean;
  readonly happyUntil?: number;
  readonly sending: boolean;
  readonly working: boolean;
  readonly hovering: boolean;
  readonly inputOpen: boolean;
  readonly lastActivityAt: number;
}

const before = (until: number | undefined, now: number) => until !== undefined && now < until;

/** The one expression for this moment. Signed out, the pet only reacts to its own handling. */
export function petExpression(inputs: ExpressionInputs, now: number): Expression {
  const { signedIn } = inputs;
  if (inputs.dragging) return "dangling";
  if (signedIn && before(inputs.oopsUntil, now)) return "oops";
  if (signedIn && inputs.needsYou) return "alert";
  if (before(inputs.happyUntil, now)) return "happy";
  if (signedIn && inputs.sending) return "sending";
  if (signedIn && inputs.working) return "working";
  if (inputs.hovering || inputs.inputOpen) return "listening";
  if (now - inputs.lastActivityAt >= SLEEPY_AFTER_MS) return "sleepy";
  return "idle";
}

/** The timed part of the inputs, plus the clock it was last read at. */
export interface PetMoments {
  readonly now: number;
  readonly lastActivityAt: number;
  readonly happyUntil?: number;
  readonly oopsUntil?: number;
  /** When happiness last started; a new cheer replays the hop. */
  readonly cheeredAt?: number;
}

export type PetMoment =
  /** The clock reached a deadline. */
  | { readonly kind: "tick"; readonly at: number }
  /** An interaction, a send, or a reply under way. */
  | { readonly kind: "touch"; readonly at: number }
  | { readonly kind: "reply"; readonly at: number }
  | { readonly kind: "boop"; readonly at: number }
  | { readonly kind: "fumble"; readonly at: number };

export function initialMoments(at: number): PetMoments {
  return { now: at, lastActivityAt: at };
}

/** Moments only move forward: a late event never rewinds the clock or shortens a window. */
export function petMoments(state: PetMoments, moment: PetMoment): PetMoments {
  const now = Math.max(state.now, moment.at);
  const cheer = (ms: number): PetMoments => ({
    ...state,
    now,
    lastActivityAt: now,
    happyUntil: Math.max(state.happyUntil ?? now, now + ms),
    cheeredAt: now,
  });
  switch (moment.kind) {
    case "tick":
      return now === state.now ? state : { ...state, now };
    case "touch":
      return { ...state, now, lastActivityAt: now };
    case "reply":
      return cheer(HAPPY_REPLY_MS);
    case "boop":
      return cheer(HAPPY_BOOP_MS);
    case "fumble":
      return { ...state, now, oopsUntil: Math.max(state.oopsUntil ?? now, now + OOPS_MS) };
  }
}

/** The next time the expression can change on its own, if any. */
export function nextExpressionChange(moments: PetMoments): number | undefined {
  const { now } = moments;
  let next: number | undefined;
  for (const at of [
    moments.oopsUntil,
    moments.happyUntil,
    moments.lastActivityAt + SLEEPY_AFTER_MS,
  ]) {
    if (at !== undefined && at > now && (next === undefined || at < next)) next = at;
  }
  return next;
}

/** Per bot, the seq of its latest message; 0 for a chat with none yet. */
export type LatestSeqs = ReadonlyMap<string, number>;

export function latestSeqs(previews: readonly ChatPreview[]): LatestSeqs {
  return new Map(previews.map((preview) => [preview.botId, preview.message?.seq ?? 0]));
}

/**
 * A bot's latest message is a reply newer than the previous poll saw. The
 * first poll (null) and a bot not seen before only set the baseline; the
 * owner's own messages never count.
 */
export function hasNewReply(
  previous: LatestSeqs | null,
  previews: readonly ChatPreview[],
): boolean {
  if (previous === null) return false;
  return previews.some((preview) => {
    const seen = previous.get(preview.botId);
    return preview.message?.role === "bot" && seen !== undefined && preview.message.seq > seen;
  });
}

/** Movement past this many px turns a press on the mascot into a drag. */
export const DRAG_THRESHOLD_PX = 4;

export const SWING_MAX_DEG = 18;
/** Degrees of swing per px/ms of horizontal drag speed. */
const SWING_PER_SPEED = 12;

/**
 * The dangling pendulum's angle for a horizontal move of `dx` px over `ms`.
 * Pivoting at the top, dragging right swings the feet left: clockwise, positive.
 */
export function swingAngle(dx: number, ms: number): number {
  if (!Number.isFinite(dx) || !Number.isFinite(ms) || ms <= 0) return 0;
  const angle = Math.max(-SWING_MAX_DEG, Math.min(SWING_MAX_DEG, (dx / ms) * SWING_PER_SPEED));
  return Math.round(angle * 10) / 10 || 0;
}
