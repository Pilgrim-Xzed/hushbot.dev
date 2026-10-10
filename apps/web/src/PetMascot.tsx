import type { JSX } from "solid-js";
import { createMemo, onCleanup, Show } from "solid-js";
import type { MascotExpression } from "./lib/pet-expression";
import { DRAG_THRESHOLD_PX, swingAngle } from "./lib/pet-expression";
import { Keyed } from "./lib/solid";

const STILL = "/assets/hush.png";
const WORKING = "/assets/hush-working.gif";

/** With no movement for this long, the swing eases back. */
const SWING_SETTLE_MS = 120;
/** A double-click this soon after a drag is a drag and a click, not a request to go home. */
const RESET_AFTER_DRAG_MS = 600;

interface Press {
  readonly pointerId: number;
  readonly startX: number;
  readonly startY: number;
  lastX: number;
  lastY: number;
  /** Past the threshold: never a boop, and a drag when the window can move. */
  moved: boolean;
  dragging: boolean;
}

/** Takes the whole pixels travelled; a fraction waits for the next message. */
function takeWhole(pending: { dx: number; dy: number }) {
  const dx = Math.round(pending.dx);
  const dy = Math.round(pending.dy);
  pending.dx -= dx;
  pending.dy -= dy;
  return { dx, dy };
}

/**
 * The window moves only through its bridge: deltas in screen pixels, at most
 * one message per frame, then one drag end to persist the spot.
 */
function createMascotDrag(
  figure: () => HTMLDivElement | undefined,
  reducedMotion: () => boolean,
  onDragChange: (dragging: boolean) => void,
  onBoop: () => void,
) {
  let press: Press | null = null;
  let pending = { dx: 0, dy: 0 };
  let frame: number | undefined;
  let settle: number | undefined;
  let flushedAt = 0;
  let draggedAt = Number.NEGATIVE_INFINITY;

  const setSwing = (angle: number) => {
    figure()?.style.setProperty("--pet-swing", `${angle}deg`);
  };

  const flush = () => {
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
    const { dx, dy } = takeWhole(pending);
    if (dx === 0 && dy === 0) return;
    window.hushPet?.dragBy?.(dx, dy);
    const at = performance.now();
    if (!reducedMotion()) setSwing(swingAngle(dx, at - flushedAt));
    flushedAt = at;
    window.clearTimeout(settle);
    settle = window.setTimeout(() => setSwing(0), SWING_SETTLE_MS);
  };

  /** Ends a press; only a release that never moved is a boop. */
  const release = (event: PointerEvent, boop: boolean) => {
    const current = press;
    if (!current || event.pointerId !== current.pointerId) return;
    press = null;
    if (current.dragging) {
      flush();
      window.clearTimeout(settle);
      setSwing(0);
      window.hushPet?.dragEnd?.();
      draggedAt = performance.now();
      onDragChange(false);
    } else if (boop && !current.moved) {
      onBoop();
    }
  };

  // Unmounting mid-drag still lets the window keep its spot.
  onCleanup(() => {
    if (frame !== undefined) cancelAnimationFrame(frame);
    window.clearTimeout(settle);
    if (!press?.dragging) return;
    const { dx, dy } = takeWhole(pending);
    if (dx !== 0 || dy !== 0) window.hushPet?.dragBy?.(dx, dy);
    window.hushPet?.dragEnd?.();
  });

  return {
    onPointerDown: (event: PointerEvent & { currentTarget: HTMLElement }) => {
      if (event.button !== 0) return;
      if (press) {
        // Another finger waits; the same pointer means its release never came.
        if (press.pointerId !== event.pointerId) return;
        release(event, false);
      }
      press = {
        pointerId: event.pointerId,
        startX: event.screenX,
        startY: event.screenY,
        lastX: event.screenX,
        lastY: event.screenY,
        moved: false,
        dragging: false,
      };
      pending = { dx: 0, dy: 0 };
      event.currentTarget.setPointerCapture?.(event.pointerId);
    },
    onPointerMove: (event: PointerEvent) => {
      const current = press;
      if (!current || event.pointerId !== current.pointerId) return;
      if (!current.moved) {
        const distance = Math.hypot(event.screenX - current.startX, event.screenY - current.startY);
        if (distance <= DRAG_THRESHOLD_PX) return;
        current.moved = true;
        // A plain browser has no window to move.
        if (!window.hushPet?.dragBy) return;
        current.dragging = true;
        flushedAt = performance.now();
        onDragChange(true);
      }
      if (!current.dragging) return;
      // Everything since the press, so the mascot stays under the pointer.
      pending.dx += event.screenX - current.lastX;
      pending.dy += event.screenY - current.lastY;
      current.lastX = event.screenX;
      current.lastY = event.screenY;
      frame ??= requestAnimationFrame(flush);
    },
    onPointerUp: (event: PointerEvent) => release(event, true),
    onPointerCancel: (event: PointerEvent) => release(event, false),
    onLostPointerCapture: (event: PointerEvent) => release(event, false),
    // Keeps focus where it was, so grabbing the mascot never folds an open input.
    onMouseDown: (event: MouseEvent) => event.preventDefault(),
    onDblClick: () => {
      if (performance.now() - draggedAt < RESET_AFTER_DRAG_MS) return;
      window.hushPet?.resetPosition?.();
    },
  };
}

/** A line in the mascot's ink: cream over a near-black outline. */
function Ink(props: { d: string }) {
  return (
    <>
      <path class="pet-ink-under" d={props.d} />
      <path class="pet-ink" d={props.d} />
    </>
  );
}

/** A four-point sparkle centered on (x, y). */
function sparkle(x: number, y: number, r: number): string {
  const k = r * 0.22;
  return [
    `M${x} ${y - r}`,
    `Q${x + k} ${y - k} ${x + r} ${y}`,
    `Q${x + k} ${y + k} ${x} ${y + r}`,
    `Q${x - k} ${y + k} ${x - r} ${y}`,
    `Q${x - k} ${y - k} ${x} ${y - r}Z`,
  ].join("");
}

/** A "z" whose top-left corner is (x, y). */
const zed = (x: number, y: number, size: number) => `M${x} ${y}h${size}l${-size} ${size}h${size}`;

/**
 * Overlays drawn on a 120×100 stage whose mascot fills the bottom-center
 * 72×72; the head spans about x 34–83, y 32–70.
 */
function overlay(expression: MascotExpression): JSX.Element {
  switch (expression) {
    case "listening":
      return (
        <g class="pet-hear">
          <g>
            <Ink d="M22 46q-3 5 0 10" />
          </g>
          <g>
            <Ink d="M16.5 42.5q-5 8.5 0 17" />
          </g>
        </g>
      );
    case "happy":
      return (
        <>
          <path class="pet-spark" d={sparkle(25, 34, 6)} />
          <path class="pet-spark" d={sparkle(96, 25, 5)} />
          <path class="pet-spark" d={sparkle(100, 51, 3.5)} />
        </>
      );
    case "alert":
      return (
        <g class="pet-bubble">
          <path
            class="pet-paper"
            d="M75 3h12a5 5 0 0 1 5 5v8a5 5 0 0 1-5 5h-6l-7 6 1.5-6H75a5 5 0 0 1-5-5V8a5 5 0 0 1 5-5Z"
          />
          <path class="pet-mark-line" d="M81 7.2v5.8" />
          <circle class="pet-mark" cx="81" cy="16.8" r="1.4" />
        </g>
      );
    case "curious":
      return (
        <g class="pet-bubble pet-query">
          <path
            class="pet-paper"
            d="M75 3h12a5 5 0 0 1 5 5v8a5 5 0 0 1-5 5h-6l-7 6 1.5-6H75a5 5 0 0 1-5-5V8a5 5 0 0 1 5-5Z"
          />
          <path class="pet-mark-line" d="M78.6 8.9a2.6 2.6 0 1 1 3.6 2.4c-.8.4-1.2.9-1.2 1.7v.3" />
          <circle class="pet-mark" cx="81" cy="16.8" r="1.4" />
        </g>
      );
    case "sending":
      return (
        <g class="pet-flick">
          <Ink d="M47 22l-3-6" />
          <Ink d="M58 19v-7" />
          <Ink d="M69 22l3-6" />
        </g>
      );
    case "oops":
      return (
        <g class="pet-sweat">
          <path
            class="pet-drop"
            d="M90 31c2 3.2 4.2 5.6 4.2 8.2a4.2 4.2 0 0 1-8.4 0c0-2.6 2.2-5 4.2-8.2Z"
          />
          <circle class="pet-glint" cx="88.4" cy="40" r="1" />
        </g>
      );
    case "sleepy":
      return (
        <>
          <g class="pet-z">
            <Ink d={zed(84, 24, 4)} />
          </g>
          <g class="pet-z">
            <Ink d={zed(91, 13.5, 5)} />
          </g>
          <g class="pet-z">
            <Ink d={zed(99, 2.5, 6.5)} />
          </g>
        </>
      );
    case "dangling":
      return (
        <g class="pet-sway">
          <Ink d="M19 38q-3.5 6 0 12" />
          <Ink d="M13 35q-5 9 0 18" />
          <Ink d="M101 38q3.5 6 0 12" />
          <Ink d="M107 35q5 9 0 18" />
        </g>
      );
    case "working":
    case "idle":
      return null;
  }
}

interface PetMascotProps {
  readonly expression: MascotExpression;
  readonly reducedMotion: boolean;
  /** Another bot's art; it has no working animation, so it holds still while working. */
  readonly art?: string;
  /** Names the mascot; without one, the mascot is decoration. */
  readonly label?: string;
  /** Changes whenever a cheer or an oops starts again, replaying its motion. */
  readonly cue?: string;
  readonly onDragChange: (dragging: boolean) => void;
  readonly onBoop: () => void;
}

/**
 * The hush mascot and its expression. Pressing it boops it; dragging it moves
 * the desktop pet's window; a double-click sends the window home. Under
 * reduced motion nothing moves, but every expression still shows.
 */
export function PetMascot(props: PetMascotProps) {
  let figure: HTMLDivElement | undefined;
  const handlers = createMascotDrag(
    () => figure,
    () => props.reducedMotion,
    (dragging) => props.onDragChange(dragging),
    () => props.onBoop(),
  );

  return (
    <div
      class="pet-stage"
      role="img"
      aria-label={props.label}
      aria-hidden={props.label === undefined || undefined}
      data-expression={props.expression}
      data-still={props.reducedMotion || undefined}
      data-movable={window.hushPet?.dragBy ? true : undefined}
      onPointerDown={handlers.onPointerDown}
      onPointerMove={handlers.onPointerMove}
      onPointerUp={handlers.onPointerUp}
      onPointerCancel={handlers.onPointerCancel}
      onLostPointerCapture={handlers.onLostPointerCapture}
      onMouseDown={handlers.onMouseDown}
      onDblClick={handlers.onDblClick}
    >
      {/* A new cue remounts the overlay and the figure, replaying their motion as React's key did. */}
      <Keyed by={() => props.cue}>
        {() => {
          const drawn = createMemo(() => overlay(props.expression));
          return (
            <>
              <Show when={drawn()}>
                <svg class="pet-overlay" viewBox="0 0 120 100" aria-hidden="true">
                  {drawn()}
                </svg>
              </Show>
              <div ref={figure} class="pet-figure">
                <div class="pet-swing">
                  <img
                    class="pet-mascot"
                    src={
                      props.art ??
                      (props.expression === "working" && !props.reducedMotion ? WORKING : STILL)
                    }
                    alt=""
                    width={72}
                    height={72}
                    draggable={false}
                  />
                </div>
              </div>
            </>
          );
        }}
      </Keyed>
    </div>
  );
}
