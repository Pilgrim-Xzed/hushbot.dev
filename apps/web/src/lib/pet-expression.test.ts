import type { ChatPreview, Message } from "@hush/contracts";
import { BOT_CONTROL } from "@hush/contracts";
import { describe, expect, it } from "vitest";
import type { ExpressionInputs, PetMoment, PetMoments } from "./pet-expression";
import {
  EXPRESSIONS,
  HAPPY_BOOP_MS,
  HAPPY_REPLY_MS,
  hasNewReply,
  initialMoments,
  latestSeqs,
  nextExpressionChange,
  OOPS_MS,
  petExpression,
  petMoments,
  SLEEPY_AFTER_MS,
  SWING_MAX_DEG,
  swingAngle,
} from "./pet-expression";

const T0 = 1_000_000;

const calm: ExpressionInputs = {
  signedIn: true,
  dragging: false,
  needsYou: false,
  sending: false,
  working: false,
  hovering: false,
  inputOpen: false,
  lastActivityAt: T0,
};

const message = (seq: number, role: Message["role"] = "bot"): Message => ({
  id: `message-${seq}`,
  seq,
  role,
  blocks: [{ kind: "text", text: "Sample reply." }],
  createdAt: "2026-01-01T00:00:00.000Z",
});

const preview = (botId: string, latest: Message | null = null): ChatPreview => ({
  botId,
  message: latest,
  run: null,
  control: BOT_CONTROL,
});

/** Replays moments on a fake clock, the way the pet's reducer sees them. */
function replay(...moments: PetMoment[]): PetMoments {
  return moments.reduce(petMoments, initialMoments(T0));
}

describe("petExpression", () => {
  it("ranks every trigger in one fixed order", () => {
    // Everything at once, then each winner switched off in turn.
    let inputs: ExpressionInputs = {
      ...calm,
      dragging: true,
      oopsUntil: T0 + 1,
      needsYou: true,
      happyUntil: T0 + 1,
      sending: true,
      working: true,
      hovering: true,
      inputOpen: true,
      lastActivityAt: T0 - SLEEPY_AFTER_MS,
    };
    const off: Record<string, Partial<ExpressionInputs>> = {
      dangling: { dragging: false },
      oops: { oopsUntil: undefined },
      alert: { needsYou: false },
      happy: { happyUntil: undefined },
      sending: { sending: false },
      working: { working: false },
      listening: { hovering: false, inputOpen: false },
      sleepy: { lastActivityAt: T0 },
    };
    const order: string[] = [];
    for (;;) {
      const expression = petExpression(inputs, T0);
      order.push(expression);
      if (expression === "idle") break;
      inputs = { ...inputs, ...off[expression] };
    }
    expect(order).toEqual([...EXPRESSIONS]);
  });

  it("listens while hovered or while the input is open", () => {
    expect(petExpression({ ...calm, hovering: true }, T0)).toBe("listening");
    expect(petExpression({ ...calm, inputOpen: true }, T0)).toBe("listening");
    expect(petExpression(calm, T0)).toBe("idle");
  });

  it("keeps timed windows exactly as long as they say", () => {
    expect(petExpression({ ...calm, oopsUntil: T0 + OOPS_MS }, T0 + OOPS_MS - 1)).toBe("oops");
    expect(petExpression({ ...calm, oopsUntil: T0 + OOPS_MS }, T0 + OOPS_MS)).toBe("idle");
    expect(petExpression({ ...calm, happyUntil: T0 + 10 }, T0 + 9)).toBe("happy");
    expect(petExpression({ ...calm, happyUntil: T0 + 10 }, T0 + 10)).toBe("idle");
  });

  it("signed out, reacts only to its own handling", () => {
    const out: ExpressionInputs = {
      ...calm,
      signedIn: false,
      oopsUntil: T0 + 1,
      needsYou: true,
      sending: true,
      working: true,
    };
    expect(petExpression(out, T0)).toBe("idle");
    expect(petExpression({ ...out, dragging: true }, T0)).toBe("dangling");
    expect(petExpression({ ...out, happyUntil: T0 + 1 }, T0)).toBe("happy");
    expect(petExpression({ ...out, hovering: true }, T0)).toBe("listening");
    expect(petExpression(out, T0 + SLEEPY_AFTER_MS)).toBe("sleepy");
  });
});

describe("petMoments", () => {
  it("a reply cheers for four seconds and a boop for a moment", () => {
    const replied = replay({ kind: "reply", at: T0 + 5 });
    expect(replied.happyUntil).toBe(T0 + 5 + HAPPY_REPLY_MS);
    expect(replied.cheeredAt).toBe(T0 + 5);
    expect(replay({ kind: "boop", at: T0 }).happyUntil).toBe(T0 + HAPPY_BOOP_MS);
    // A boop never cuts a reply's cheer short, but it still replays the hop.
    const both = replay({ kind: "reply", at: T0 }, { kind: "boop", at: T0 + 100 });
    expect(both.happyUntil).toBe(T0 + HAPPY_REPLY_MS);
    expect(both.cheeredAt).toBe(T0 + 100);
  });

  it("an oops lasts three seconds and is not activity", () => {
    const fumbled = replay({ kind: "fumble", at: T0 + 50 });
    expect(fumbled.oopsUntil).toBe(T0 + 50 + OOPS_MS);
    expect(fumbled.lastActivityAt).toBe(T0);
  });

  it("falls asleep after ten quiet minutes, and activity wakes it", () => {
    const at = (moments: PetMoments) =>
      petExpression(
        { ...calm, lastActivityAt: moments.lastActivityAt, happyUntil: moments.happyUntil },
        moments.now,
      );
    const almost = replay({ kind: "tick", at: T0 + SLEEPY_AFTER_MS - 1 });
    expect(at(almost)).toBe("idle");
    const asleep = petMoments(almost, { kind: "tick", at: T0 + SLEEPY_AFTER_MS });
    expect(at(asleep)).toBe("sleepy");
    expect(at(petMoments(asleep, { kind: "touch", at: T0 + SLEEPY_AFTER_MS + 1 }))).toBe("idle");
    // A reply wakes it too, through its cheer.
    const cheered = petMoments(asleep, { kind: "reply", at: T0 + SLEEPY_AFTER_MS + 1 });
    expect(at(cheered)).toBe("happy");
    expect(at(petMoments(cheered, { kind: "tick", at: cheered.happyUntil ?? 0 }))).toBe("idle");
  });

  it("never rewinds the clock", () => {
    const later = replay({ kind: "tick", at: T0 + 500 });
    expect(petMoments(later, { kind: "tick", at: T0 + 100 })).toBe(later);
    expect(petMoments(later, { kind: "touch", at: T0 + 100 }).lastActivityAt).toBe(T0 + 500);
  });
});

describe("nextExpressionChange", () => {
  it("is the earliest deadline still ahead", () => {
    expect(nextExpressionChange(initialMoments(T0))).toBe(T0 + SLEEPY_AFTER_MS);
    const busy = replay({ kind: "reply", at: T0 }, { kind: "fumble", at: T0 });
    expect(nextExpressionChange(busy)).toBe(T0 + OOPS_MS);
    const past = petMoments(busy, { kind: "tick", at: T0 + OOPS_MS });
    expect(nextExpressionChange(past)).toBe(T0 + HAPPY_REPLY_MS);
    const asleep = petMoments(past, { kind: "tick", at: T0 + SLEEPY_AFTER_MS });
    expect(nextExpressionChange(asleep)).toBeUndefined();
  });
});

describe("hasNewReply", () => {
  it("never fires on the first load", () => {
    expect(hasNewReply(null, [preview("bot-a", message(4))])).toBe(false);
  });

  it("fires when a bot's latest message is a newer bot reply", () => {
    const before = latestSeqs([preview("bot-a", message(2)), preview("bot-b")]);
    expect(hasNewReply(before, [preview("bot-a", message(2)), preview("bot-b")])).toBe(false);
    expect(hasNewReply(before, [preview("bot-a", message(3)), preview("bot-b")])).toBe(true);
    // A first reply in an empty chat counts.
    expect(hasNewReply(before, [preview("bot-a", message(2)), preview("bot-b", message(2))])).toBe(
      true,
    );
  });

  it("ignores the owner's own messages and bots it has not met", () => {
    const before = latestSeqs([preview("bot-a", message(2))]);
    expect(hasNewReply(before, [preview("bot-a", message(3, "user"))])).toBe(false);
    expect(
      hasNewReply(before, [preview("bot-a", message(2)), preview("bot-new", message(1))]),
    ).toBe(false);
  });

  it("baselines every bot, with 0 for an empty chat", () => {
    expect([...latestSeqs([preview("bot-a", message(7)), preview("bot-b")])]).toEqual([
      ["bot-a", 7],
      ["bot-b", 0],
    ]);
  });
});

describe("swingAngle", () => {
  it("swings the feet against the drag, clamped", () => {
    expect(swingAngle(16, 16)).toBeGreaterThan(0);
    expect(swingAngle(-16, 16)).toBeLessThan(0);
    expect(swingAngle(0, 16)).toBe(0);
    expect(swingAngle(4_000, 16)).toBe(SWING_MAX_DEG);
    expect(swingAngle(-4_000, 16)).toBe(-SWING_MAX_DEG);
  });

  it("is still for a zero, negative, or unreadable interval", () => {
    expect(swingAngle(10, 0)).toBe(0);
    expect(swingAngle(10, -5)).toBe(0);
    expect(swingAngle(Number.NaN, 16)).toBe(0);
    expect(swingAngle(10, Number.POSITIVE_INFINITY)).toBe(0);
  });
});
