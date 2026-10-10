import { createEffect, createSignal, on, onCleanup } from "solid-js";
import type { MascotExpression } from "./lib/pet-expression";
import { HAPPY_BOOP_MS } from "./lib/pet-expression";
import { createMediaQuery } from "./lib/solid";
import { PetMascot } from "./PetMascot";

/** Left alone, a bot waiting for its first message passes through these moods in turn. */
export const MOODS: readonly { readonly expression: MascotExpression; readonly ms: number }[] = [
  { expression: "idle", ms: 6_000 },
  { expression: "curious", ms: 2_600 },
  { expression: "idle", ms: 7_000 },
  { expression: "happy", ms: 2_000 },
  { expression: "idle", ms: 8_000 },
  { expression: "sleepy", ms: 4_500 },
];

/** It keeps listening this long after the owner's last keystroke. */
export const HEARD_MS = 1_500;

type ChatMascotProps = {
  art: string;
  /** What the owner is typing; every change is heard. */
  heard: string;
  /** A new value is worth a cheer, such as a new look. */
  cheer?: string;
};

/**
 * A bot waiting for its first message: it idles through its moods, listens
 * while the owner types or points at it, and hops when booped. Under reduced
 * motion it rests, yet still answers.
 */
export function ChatMascot(props: ChatMascotProps) {
  const reducedMotion = createMediaQuery("(prefers-reduced-motion: reduce)");
  const [mood, setMood] = createSignal(0);
  const [hovering, setHovering] = createSignal(false);
  const [heard, setHeard] = createSignal(false);
  const [cheeredAt, setCheeredAt] = createSignal<number>();
  const [cheering, setCheering] = createSignal(false);

  createEffect(
    on([mood, reducedMotion], ([current, still]) => {
      if (still) return;
      const timer = window.setTimeout(
        () => setMood((current + 1) % MOODS.length),
        MOODS[current]?.ms,
      );
      onCleanup(() => window.clearTimeout(timer));
    }),
  );

  createEffect(
    on(
      () => props.heard,
      () => {
        setHeard(true);
        const timer = window.setTimeout(() => setHeard(false), HEARD_MS);
        onCleanup(() => window.clearTimeout(timer));
      },
      { defer: true },
    ),
  );

  const cheer = () => setCheeredAt(Date.now());
  createEffect(on(() => props.cheer, cheer, { defer: true }));
  createEffect(
    on(cheeredAt, (at) => {
      if (at === undefined) return;
      setCheering(true);
      const timer = window.setTimeout(() => setCheering(false), HAPPY_BOOP_MS);
      onCleanup(() => window.clearTimeout(timer));
    }),
  );

  const expression = (): MascotExpression =>
    cheering()
      ? "happy"
      : heard() || hovering()
        ? "listening"
        : reducedMotion()
          ? "idle"
          : (MOODS[mood()]?.expression ?? "idle");

  return (
    <div
      class="chat-mascot"
      onPointerEnter={() => setHovering(true)}
      onPointerLeave={() => setHovering(false)}
    >
      <PetMascot
        art={props.art}
        expression={expression()}
        reducedMotion={reducedMotion()}
        cue={String(cheeredAt() ?? 0)}
        onDragChange={() => {}}
        onBoop={cheer}
      />
    </div>
  );
}
