import type {
  BootProgress,
  ComputerActionInput,
  ComputerControl,
  ComputerSignInState,
  ComputerState,
} from "@hush/contracts";
import { COMPUTER_APPS } from "@hush/contracts";
import { ORPCError } from "@orpc/client";
import type { Accessor } from "solid-js";
import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  Index,
  mergeProps,
  on,
  onCleanup,
  onMount,
  Show,
  untrack,
} from "solid-js";
import { ComputerBoot } from "./ComputerBoot";
import { AppGlyph } from "./ConnectApps";
import { DeskCard } from "./DeskCard";
import { ComputerGlyph } from "./icons";
import { activeStepIndex } from "./lib/boot-progress";
import type { ComputerActionKind, ComputerPointer } from "./lib/chat-state";
import {
  accumulateWheel,
  createHoverThrottle,
  desktopToPointer,
  isReleaseChord,
  keyEventToAction,
  pasteActions,
  pointerToClick,
  pointerToDesktop,
  pushAction,
  takeBatch,
} from "./lib/computer-input";
import {
  BOOT_STEP_LABELS,
  COMPUTER_CONNECTING_LABEL,
  COMPUTER_RECONNECTING_LABEL,
  computerStateLabel,
} from "./lib/computer-labels";
import {
  COMPUTER_SHARE_DEFAULT,
  COMPUTER_SHARE_MAX,
  COMPUTER_SHARE_MIN,
  COMPUTER_SHARE_STEP,
  clampShare,
  maxShareForWidth,
  shareFromPointer,
} from "./lib/computer-share";
import { createComputerStream } from "./lib/computer-stream";
import { createEventListener, Keyed, restartAnimation } from "./lib/solid";
import { subscriptionRefusal } from "./lib/subscription";
import type { StopPhase } from "./MessageComposer";
import { textButton } from "./ui";

/** A connecting screen says so only past this, so a fast connect never flashes it. */
const CONNECTING_DELAY_MS = 300;

/** True once `on` has held for `ms`; false again as soon as it drops. */
function createDelayed(flag: Accessor<boolean>, ms: number): Accessor<boolean> {
  const [late, setLate] = createSignal(false);
  // A memo so only a change of the flag itself, not of what feeds it, restarts the clock.
  const held = createMemo(flag);
  createEffect(
    on(held, (active) => {
      setLate(false);
      if (!active) return;
      const timer = setTimeout(() => setLate(true), ms);
      onCleanup(() => clearTimeout(timer));
    }),
  );
  return () => held() && late();
}

/** The screen's pill. Always mounted, so a screen reader hears each change. */
function ScreenStatus(props: { label: string | null }) {
  return (
    <span class="computer-screen-status" role="status" aria-live="polite">
      <Show when={props.label}>
        <span
          class="computer-boot-track"
          data-indeterminate="true"
          aria-hidden="true"
          style={{ display: "block", "margin-block-end": "var(--space-2)" }}
        >
          <span class="computer-boot-fill" />
        </span>
      </Show>
      {props.label}
    </span>
  );
}

/** How many of the bot's latest actions the activity strip keeps. */
const ACTIVITY_TICKS = 28;

const ACTION_VERBS: Record<ComputerActionKind, string> = {
  move: "Moving",
  click: "Clicking",
  scroll: "Scrolling",
  type: "Typing",
  key: "Typing",
};

/** The bot's latest actions as a strip of ticks, newest at the end; empty slots wait at the start. */
function ActivityStrip(props: { ticks: readonly ComputerActionKind[]; live: boolean }) {
  const slots = () => [
    ...Array<ComputerActionKind | null>(Math.max(0, ACTIVITY_TICKS - props.ticks.length)).fill(
      null,
    ),
    ...props.ticks,
  ];
  return (
    <span class="desk-activity" data-live={props.live || undefined} aria-hidden="true">
      <Index each={slots()}>{(kind) => <i data-kind={kind() ?? undefined} />}</Index>
    </span>
  );
}

type ActivityInput = {
  state: ComputerState | null;
  control: ComputerControl;
  runActive: boolean;
};

/** The bot is at work on its running computer, and holds it. */
function computerWorking(input: ActivityInput): boolean {
  return input.state === "running" && input.runActive && input.control.holder === "bot";
}

/** What is happening on the computer right now, in a word or two. */
function computerActivity(input: ActivityInput, last: ComputerActionKind | undefined): string {
  if (input.control.signIn) return "Signing in";
  if (input.state === "running" && input.control.holder === "owner") return "You’re driving";
  if (input.state === "starting") return "Starting";
  if (!computerWorking(input)) return "Idle";
  return last ? ACTION_VERBS[last] : "Working";
}

function CloudGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M7 18h10a4 4 0 0 0 .6-8 6 6 0 0 0-11.4 1.6A3.2 3.2 0 0 0 7 18Z" />
    </svg>
  );
}

function LaptopGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <rect x="5" y="5" width="14" height="10" rx="1.5" />
      <path d="M3 19h18" />
    </svg>
  );
}

/** The control bar's room, held while the state is unknown so the screen keeps its size. */
function ComputerBarSpacer() {
  return (
    <div class="computer-bar" data-placeholder="true" aria-hidden="true">
      <p class="computer-bar-text"> </p>
      <span class="computer-bar-button"> </span>
    </div>
  );
}

type ComputerSidePanelProps = {
  id?: string;
  botId: string;
  botName: string;
  /** Which computer the pane shows: the bot's own (default) or the owner's own machine. */
  surface?: "own" | "local";
  /** The owner's own machine is granted, so the pane offers a tab for it. */
  localAvailable?: boolean;
  /** This device's label, rendered on-device only; never sent to the API. */
  localLabel?: string;
  /** Switch the pane between the bot's own computer and the owner's own machine. */
  onSurfaceChange?: (surface: "own" | "local") => void;
  /** Null while the state is not known yet: the panel says it is connecting. */
  state: ComputerState | null;
  /**
   * An unknown state last seen running: the screen connects at once, while
   * the panel still says it is connecting and offers no control.
   */
  screenHint?: boolean;
  /** A starting computer's reported boot steps; without them the boot shows no steps. */
  progress?: BootProgress | null;
  /** Who drives the desktop; the owner's input reaches it only while they hold control. */
  control: ComputerControl;
  /** The bot's latest desktop action, drawn as its cursor over the live screen. */
  pointer: ComputerPointer | null;
  open: boolean;
  /** Fill the workspace while retaining its navigation and the current screen stream. */
  expanded?: boolean;
  onExpandedChange?: (expanded: boolean) => void;
  /** A run is active: the expanded view offers Stop. */
  runActive: boolean;
  onClose: () => void;
  /** No active subscription covers this computer; viewing remains available. */
  locked?: boolean;
  onPlans?: () => void;
  /** Rejects with the server's refusal; a plan refusal (402) shows its line. */
  onStart: () => Promise<void> | void;
  /** A connection prerequisite failed before the computer could start. */
  connectionError?: string;
  onStop: () => void;
  /** Where Stop stands for the run (see MessageComposer). */
  stopPhase?: StopPhase;
  onTakeOver: () => Promise<void>;
  onReturnControl: () => Promise<void>;
  onFinishSignIn?: (signIn: ComputerSignInState) => Promise<void>;
  onInput: (actions: ComputerActionInput[]) => Promise<void>;
  /** A frame failed to load: the computer may have stopped, so re-check its status. */
  onScreenError?: () => void;
};

/**
 * The computer's right side panel — state, start, close, a starting
 * computer's boot, and the live screen over its control bar — which expands
 * in place without replacing its canvas or stream.
 */
export function ComputerSidePanel(rawProps: ComputerSidePanelProps) {
  const props = mergeProps(
    {
      surface: "own" as const,
      localAvailable: false,
      localLabel: "This computer",
      screenHint: false,
      progress: null,
      locked: false,
    },
    rawProps,
  );
  const [localExpanded, setLocalExpanded] = createSignal(false);
  const expanded = () => props.expanded ?? localExpanded();
  const setExpanded = (next: boolean) => {
    if (props.expanded === undefined) setLocalExpanded(next);
    props.onExpandedChange?.(next);
  };
  // The last Start was refused because the team's plan does not cover it.
  const [startRefused, setStartRefused] = createSignal(false);
  const [startFailed, setStartFailed] = createSignal(false);
  const [starting, setStarting] = createSignal(false);
  let startingRequest = false;
  const start = async () => {
    if (props.locked || startingRequest) return;
    startingRequest = true;
    setStarting(true);
    setStartRefused(false);
    setStartFailed(false);
    try {
      await props.onStart();
    } catch (error) {
      if (subscriptionRefusal(error)) setStartRefused(true);
      else setStartFailed(true);
    } finally {
      startingRequest = false;
      setStarting(false);
    }
  };
  // Opening the pane is the intent to use the computer: the first state it shows,
  // if off or failed, starts it once per opening. Later states never do (an idle
  // stop or a failure waits for Start, so a pane left open never restarts a machine
  // nobody uses), nor does a plan that unlocks meanwhile. The panel is keyed by
  // bot, so a switch is a fresh opening.
  let attempted = false;
  createEffect(() => {
    if (!props.open) {
      attempted = false;
      return;
    }
    const state = props.state;
    if (attempted || state === null) return;
    attempted = true;
    if (props.locked || props.surface !== "own") return;
    if (state === "off" || state === "error") void start();
  });
  createEffect(() => {
    if (props.state === "running" || props.state === "starting") {
      setStartFailed(false);
      setStartRefused(false);
    }
  });
  const bootStepLabel = () => {
    const step = props.progress ? props.progress.steps[activeStepIndex(props.progress)] : undefined;
    return step ? BOOT_STEP_LABELS[step.id] : "Getting your desktop ready…";
  };
  // A handoff request is in flight; the bar's button waits for the server's answer.
  const [pending, setPending] = createSignal<{ holder: ComputerControl["holder"] } | null>(null);
  const [handoffFailed, setHandoffFailed] = createSignal(false);
  let expandButton: HTMLButtonElement | undefined;
  let controlButton: HTMLButtonElement | undefined;
  // Set by the keyboard release so focus lands on the bar once its button is enabled again.
  let refocus = false;
  const interactive = createMemo(
    () => !props.locked && props.state === "running" && props.control.holder === "owner",
  );

  // Closing or losing the computer returns the workspace to its normal layout.
  createEffect(() => {
    if (expanded() && (!props.open || props.state === "unavailable")) setExpanded(false);
  });

  // Expansion is inline: preserve focus and keep navigation available. Escape restores
  // the split view while observing; an owner-controlled desktop receives Escape itself.
  createEffect(() => {
    if (!props.open || !expanded() || interactive()) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      setExpanded(false);
      expandButton?.focus({ preventScroll: true });
    };
    document.addEventListener("keydown", onKeyDown);
    onCleanup(() => document.removeEventListener("keydown", onKeyDown));
  });

  // The account stream can confirm a handoff before its HTTP response arrives.
  // An older response must not clear the next handoff's loading/error state.
  createEffect(() => {
    const request = pending();
    if (request && props.control.holder === request.holder) {
      setPending(null);
      setHandoffFailed(false);
    }
  });
  createEffect(
    on(
      () => props.control.holder,
      () => setHandoffFailed(false),
    ),
  );
  const handoff = async (holder: ComputerControl["holder"], request: () => Promise<void>) => {
    if (pending()) return;
    const asked = { holder };
    setHandoffFailed(false);
    setPending(asked);
    try {
      await request();
    } catch {
      if (pending() === asked) setHandoffFailed(true);
    } finally {
      if (pending() === asked) setPending(null);
    }
  };
  const returnControl = () => {
    if (props.control.signIn) {
      controlButton?.focus();
      return Promise.resolve();
    }
    refocus = true;
    return handoff("bot", () => props.onReturnControl());
  };

  createEffect(() => {
    if (pending() || interactive() || !refocus) return;
    refocus = false;
    controlButton?.focus();
  });

  // The release chord works even when focus has moved to the panel controls.
  createEffect(() => {
    if (!interactive()) return;
    const release = (event: KeyboardEvent) => {
      if (!isReleaseChord(event)) return;
      event.preventDefault();
      void returnControl();
    };
    document.addEventListener("keydown", release);
    onCleanup(() => document.removeEventListener("keydown", release));
  });

  // The reason renders for both holders: the owner may already hold the
  // desktop when the bot asks. The emphasized button stays a bot-side call.
  const request = () => props.control.request;
  // Why a private sign-in looks the way it does: the owner has been away, or it ended for that.
  const noticeText = () =>
    props.control.notice === "sign-in-idle"
      ? "Bots are waiting. Choose Done when you’re signed in."
      : props.control.notice === "sign-in-ended"
        ? "Sign-in ended after an hour away."
        : undefined;
  const screenEnabled = () =>
    props.state === "running" || (props.state === null && props.screenHint);

  // The bot's recent actions on the shown computer, for the activity strip.
  const [ticks, setTicks] = createSignal<readonly ComputerActionKind[]>([]);
  createEffect(
    on(
      () => props.pointer?.seq,
      (seq) => {
        const kind = props.pointer?.kind;
        if (seq === undefined || !kind) return;
        setTicks((current) => [...current, kind].slice(-ACTIVITY_TICKS));
      },
    ),
  );
  createEffect(
    on(
      () => props.surface,
      () => setTicks([]),
      { defer: true },
    ),
  );
  const working = () => computerWorking(props);
  const nowLabel = () => computerActivity(props, ticks().at(-1));
  const bootMeta = () => {
    const progress = props.progress;
    if (!progress || progress.steps.length === 0) return undefined;
    return `${Math.min(activeStepIndex(progress) + 1, progress.steps.length)} of ${progress.steps.length}`;
  };

  return (
    <aside
      id={props.id}
      class="computer-side"
      data-open={props.open ? "true" : undefined}
      data-expanded={expanded() ? "true" : undefined}
      aria-label="Computer"
      aria-hidden={!props.open ? true : undefined}
      inert={!props.open || undefined}
    >
      <Show when={props.open}>
        <div class="computer-side-inner">
          <div class="computer-side-head">
            <div class="computer-side-heading">
              <ComputerGlyph />
              <div class="computer-side-heading-copy">
                <h2>Computer</h2>
                {/* The screen itself announces an unknown connection state. */}
                <div class="computer-side-status">
                  <Show when={props.state}>
                    {(state) => (
                      <span class="computer-side-state" data-state={state()}>
                        <i aria-hidden="true" />
                        {computerStateLabel(state())}
                      </span>
                    )}
                  </Show>
                  <Show when={props.state === "running"}>
                    <span class="desk-now" data-live={working() || undefined}>
                      {nowLabel()}
                    </span>
                    <Show when={working() && ticks().length > 0}>
                      <ActivityStrip ticks={ticks()} live={working()} />
                    </Show>
                  </Show>
                </div>
              </div>
            </div>
            <div class="computer-side-actions">
              <Show
                when={props.surface === "own" && (props.state === "off" || props.state === "error")}
              >
                <button
                  type="button"
                  class={textButton}
                  disabled={props.locked || starting()}
                  aria-busy={starting()}
                  onClick={() => void start()}
                >
                  {starting() ? "Starting…" : "Start"}
                </button>
              </Show>
              <Show when={expanded() && props.runActive}>
                {/* The chat, and the composer's line with it, is hidden while the computer fills
                    the stage: Stop's own line says how a press went here. */}
                <span
                  id="computer-stop-status"
                  aria-live="polite"
                  class={
                    props.stopPhase === "failed" ? "computer-stop-status text-danger" : "sr-only"
                  }
                >
                  {props.stopPhase === "failed"
                    ? "Couldn’t stop"
                    : props.stopPhase
                      ? "Stopping…"
                      : ""}
                </span>
                <button
                  type="button"
                  class={textButton}
                  aria-describedby={
                    props.stopPhase === "failed" ? "computer-stop-status" : undefined
                  }
                  disabled={props.stopPhase === "requested"}
                  onClick={() => props.onStop()}
                >
                  {props.stopPhase === "requested" || props.stopPhase === "stopping"
                    ? "Stopping…"
                    : "Stop"}
                </button>
              </Show>
              <Show when={props.state !== "unavailable"}>
                <button
                  ref={expandButton}
                  type="button"
                  class="computer-expand"
                  aria-label={expanded() ? "Restore split view" : "Expand computer"}
                  title={expanded() ? "Restore split view" : "Expand computer"}
                  aria-pressed={expanded()}
                  onClick={(event) => {
                    setExpanded(!expanded());
                    event.currentTarget.focus({ preventScroll: true });
                  }}
                >
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path
                      d={
                        expanded()
                          ? "M4 9h5V4m0 5L3 3m17 12h-5v5m0-5 6 6"
                          : "M14 4h6v6m0-6-7 7M10 20H4v-6m0 6 7-7"
                      }
                    />
                  </svg>
                </button>
              </Show>
              <button
                type="button"
                class="computer-side-close"
                aria-label="Close computer"
                onClick={() => {
                  if (expanded()) setExpanded(false);
                  props.onClose();
                }}
              >
                <svg viewBox="0 0 20 20" aria-hidden="true">
                  <path d="m5 5 10 10M15 5 5 15" />
                </svg>
              </button>
            </div>
          </div>
          <Show when={props.localAvailable}>
            <div class="computer-tabs" role="tablist" aria-label="Computers">
              <button
                type="button"
                role="tab"
                aria-selected={props.surface === "own"}
                class="computer-tab"
                data-selected={props.surface === "own" ? "true" : undefined}
                tabindex={props.surface === "own" ? 0 : -1}
                onKeyDown={(event) => {
                  if (!["ArrowDown", "ArrowRight", "End"].includes(event.key)) return;
                  event.preventDefault();
                  props.onSurfaceChange?.("local");
                  (event.currentTarget.nextElementSibling as HTMLButtonElement | null)?.focus();
                }}
                onClick={() => props.onSurfaceChange?.("own")}
              >
                <CloudGlyph />
                <span>{props.botName}’s computer</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={props.surface === "local"}
                class="computer-tab"
                data-selected={props.surface === "local" ? "true" : undefined}
                tabindex={props.surface === "local" ? 0 : -1}
                onKeyDown={(event) => {
                  if (!["ArrowUp", "ArrowLeft", "Home"].includes(event.key)) return;
                  event.preventDefault();
                  props.onSurfaceChange?.("own");
                  (event.currentTarget.previousElementSibling as HTMLButtonElement | null)?.focus();
                }}
                onClick={() => props.onSurfaceChange?.("local")}
              >
                <LaptopGlyph />
                <span>{props.localLabel}</span>
              </button>
            </div>
          </Show>
          <Show
            when={
              props.locked ||
              (startRefused() &&
                props.surface === "own" &&
                (props.state === "off" || props.state === "error"))
            }
          >
            <p class="computer-side-notice" role="alert">
              Subscribe to start the computer.
              <Show when={props.onPlans}>
                <button type="button" class="text-btn" onClick={() => props.onPlans?.()}>
                  See plans
                </button>
              </Show>
            </p>
          </Show>
          <Show when={props.connectionError && props.surface === "own"}>
            <p class="computer-side-notice" role="alert">
              {props.connectionError}
            </p>
          </Show>
          <Show
            when={
              !props.locked && !props.connectionError && startFailed() && props.surface === "own"
            }
          >
            <p class="computer-side-notice" role="alert">
              Couldn’t start the computer. Try again.
            </p>
          </Show>
          <div class="computer-preview">
            <div class="computer-stage">
              <div class="computer-frame">
                {/* One screen element for unknown and running alike: an answer keeps its
                    stream, its canvas and its pill's clock instead of remounting them. */}
                <Show
                  when={props.state === "running" || props.state === null}
                  fallback={
                    <div class="computer-side-empty" data-state={props.state ?? undefined}>
                      <span class="computer-empty-glyph" aria-hidden="true">
                        <ComputerGlyph />
                      </span>
                      <strong>
                        {props.state === "unavailable"
                          ? "No computer connected"
                          : props.state === "starting"
                            ? "Starting your computer"
                            : props.state === "error"
                              ? "Couldn’t start the computer"
                              : "Ready when you are"}
                      </strong>
                      <span>
                        {props.state === "starting"
                          ? bootStepLabel()
                          : props.state === "off"
                            ? "Start your computer to get to work."
                            : props.state === "error"
                              ? "Try starting it again."
                              : "Your desktop will appear here."}
                      </span>
                      <Show when={props.state === "starting"}>
                        <span
                          class="computer-boot-track computer-preview-loading"
                          data-indeterminate="true"
                          aria-hidden="true"
                        >
                          <span class="computer-boot-fill" />
                        </span>
                      </Show>
                    </div>
                  }
                >
                  <Keyed by={() => props.surface}>
                    {(surface) => (
                      <ComputerScreen
                        botId={props.botId}
                        surface={surface}
                        enabled={screenEnabled()}
                        interactive={interactive()}
                        privateSignIn={!!props.control.signIn}
                        pointer={props.pointer}
                        onInput={(actions) => props.onInput(actions)}
                        onInputRefused={() => {
                          if (props.control.signIn) props.onScreenError?.();
                          else void handoff("bot", () => props.onReturnControl());
                        }}
                        onReleaseControl={() => void returnControl()}
                        onScreenError={() => props.onScreenError?.()}
                      />
                    )}
                  </Keyed>
                </Show>
              </div>
            </div>
            <div class="computer-controls">
              <Show
                when={props.control.signIn || props.state === "running" || props.state === null}
              >
                <Show
                  when={props.control.signIn || props.state === "running"}
                  fallback={<ComputerBarSpacer />}
                >
                  <div
                    class="computer-bar"
                    data-holder={props.control.holder}
                    data-request={props.control.holder === "bot" && request() ? "true" : undefined}
                  >
                    <p class="computer-bar-text">
                      <Show
                        when={props.control.signIn}
                        fallback={
                          <Show when={props.control.holder !== "owner"} fallback="You have control">
                            <Show
                              when={request()?.kind !== "human-check"}
                              fallback="This site wants a human check"
                            >
                              <strong>{props.botName}</strong>{" "}
                              {request() ? "needs you" : "has control"}
                            </Show>
                          </Show>
                        }
                      >
                        {(signIn) => (
                          <>
                            <span class="computer-sign-in-app" aria-hidden="true">
                              <AppGlyph appId={signIn().appId} />
                            </span>
                            <span>
                              Private sign-in{" "}
                              <span class="computer-sign-in-name">
                                · {COMPUTER_APPS.find((app) => app.id === signIn().appId)?.name}
                              </span>
                            </span>
                          </>
                        )}
                      </Show>
                    </p>
                    <Show when={!props.control.signIn && request()}>
                      {(asked) => <p class="computer-bar-reason">{asked().reason}</p>}
                    </Show>
                    <Show when={noticeText()}>
                      {(text) => <p class="computer-bar-reason">{text()}</p>}
                    </Show>
                    <button
                      ref={controlButton}
                      type="button"
                      class="computer-bar-button"
                      disabled={
                        pending() !== null ||
                        (!!props.control.signIn && !props.onFinishSignIn) ||
                        (props.locked && props.control.holder !== "owner")
                      }
                      aria-busy={pending() !== null}
                      aria-keyshortcuts={
                        interactive() && !props.control.signIn ? "Shift+Escape" : undefined
                      }
                      onClick={() =>
                        void (props.control.signIn
                          ? handoff("bot", () => props.onFinishSignIn!(props.control.signIn!))
                          : props.control.holder === "owner"
                            ? returnControl()
                            : handoff("owner", () => props.onTakeOver()))
                      }
                    >
                      {props.control.signIn
                        ? "Done"
                        : props.control.holder === "owner"
                          ? "Return control"
                          : "Take over"}
                    </button>
                  </div>
                </Show>
              </Show>
              <Show when={handoffFailed()}>
                <p class="computer-side-notice" role="alert">
                  {props.control.signIn
                    ? "Couldn’t finish sign-in. Try again."
                    : "Couldn’t confirm control. Try again."}
                </p>
              </Show>
              <Show when={interactive()}>
                <p class="computer-input-hint">
                  <Show
                    when={props.control.signIn}
                    fallback={
                      <>
                        Click the screen to type or paste. <kbd>Shift Esc</kbd> to return control.
                      </>
                    }
                  >
                    Only you can use this computer until you choose Done.
                  </Show>
                </p>
              </Show>
              <Show when={props.state === "starting"}>
                <DeskCard title="Startup" meta={bootMeta()} folded>
                  <ComputerBoot progress={props.progress} />
                </DeskCard>
              </Show>
            </div>
          </div>
        </div>
      </Show>
    </aside>
  );
}

type ComputerScreenProps = {
  botId: string;
  /** Which computer to stream: the bot's own (default) or the owner's own machine. */
  surface?: "own" | "local";
  /** False while the computer's state is unknown: the screen waits, blank, without a stream. */
  enabled?: boolean;
  /** The owner holds control: pointer and keys on the image reach the desktop. */
  interactive?: boolean;
  privateSignIn?: boolean;
  /** The bot's cursor; hidden while the owner holds the desktop. */
  pointer?: ComputerPointer | null;
  onInput?: (actions: ComputerActionInput[]) => Promise<void>;
  /** The server refused input with CONFLICT: control moved, so resync. */
  onInputRefused?: () => void;
  /** Explicit keyboard exit from remote input forwarding. */
  onReleaseControl?: () => void;
  /** The server refused the stream, or input failed: re-check the computer's state. */
  onScreenError?: () => void;
};

/**
 * Live screen of the bot's computer: one stream per mounted screen, drawn on
 * a canvas that starts blank (a remount for another bot never shows this
 * one's frame). A delayed pill says it is connecting; after a drop the last
 * frame stays, dimmed, while it reconnects. The bot's cursor is drawn over
 * the live frame from its action events.
 */
export function ComputerScreen(rawProps: ComputerScreenProps) {
  const props = mergeProps(
    { surface: "own" as const, enabled: true, interactive: false, pointer: null },
    rawProps,
  );
  const stream = createComputerStream(
    () => ({ botId: props.botId, surface: props.surface, enabled: props.enabled }),
    { onScreenError: () => props.onScreenError?.() },
  );
  const status = stream.status;
  // The canvas the stream paints, while one is mounted; its box places the cursor.
  const [canvas, setCanvas] = createSignal<HTMLCanvasElement>();
  const [cursor, setCursor] = createSignal<{ left: number; top: number } | null>(null);
  // The bot this screen has shown a frame for: a later wait reads as reconnecting.
  const [seenFor, setSeenFor] = createSignal<string | null>(null);
  const seen = () => seenFor() === props.botId;
  const instructionId = createUniqueId();
  let frame!: HTMLDivElement;
  let queue: ComputerActionInput[] = [];
  let flushing = false;
  let wheelRemainder = 0;
  // Owner input is forwarded only between the control effect's run and its
  // cleanup: a request still in flight at unmount must not send what it queued.
  let forwarding = false;
  const hover = createHoverThrottle((action) => enqueue(action));
  // Intentional background pauses never age into a connection warning.
  const waiting = createDelayed(
    () => status() !== "live" && status() !== "paused",
    CONNECTING_DELAY_MS,
  );
  const reconnecting = () =>
    seen() && (status() === "reconnecting" || status() === "offline" || waiting());

  // The cursor is placed from the canvas's own box, so it follows the letterbox.
  const measure = () => {
    const target = untrack(canvas);
    const point = untrack(() => props.pointer);
    const natural = untrack(stream.screen);
    if (!target || !point || !natural) {
      setCursor(null);
      return;
    }
    setCursor(desktopToPointer(target.getBoundingClientRect(), natural, point.x, point.y));
  };

  // The bot's own input lands before its event reaches us: ask for the
  // frame at once rather than at the next poll.
  createEffect(
    on(
      () => props.pointer?.seq,
      (seq) => {
        if (seq !== undefined) stream.refresh();
      },
      { defer: true },
    ),
  );

  createEffect(
    on(
      () => props.pointer,
      () => measure(),
    ),
  );

  // The first frame names the screen's size: place the cursor on it.
  createEffect(
    on([status, () => props.botId, stream.screen], ([current, botId]) => {
      if (current !== "live") return;
      setSeenFor(botId);
      measure();
    }),
  );

  onMount(() => {
    if (typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver(measure);
    observer.observe(frame);
    onCleanup(() => observer.disconnect());
  });

  // Keys land on the desktop only while the frame is focused; drop queued
  // input when control ends.
  createEffect(
    on(
      () => props.interactive,
      (interactive) => {
        forwarding = interactive;
        if (interactive) frame.focus();
        else {
          hover.cancel();
          queue = [];
          wheelRemainder = 0;
        }
        onCleanup(() => {
          forwarding = false;
          hover.cancel();
          queue = [];
          wheelRemainder = 0;
        });
      },
    ),
  );

  const flush = async () => {
    const send = props.onInput;
    if (flushing || !send || !forwarding) return;
    flushing = true;
    try {
      while (forwarding && queue.length > 0) {
        const actions = takeBatch(queue);
        await send(actions);
        if (forwarding) stream.refresh();
      }
    } catch (error) {
      // Only a CONFLICT means someone else holds the desktop. Any other
      // failure (a flaky action, a network blip) drops the batch but must
      // not hand the desktop back while the owner is typing.
      hover.cancel();
      queue = [];
      if (!forwarding) return;
      if (error instanceof ORPCError && error.code === "CONFLICT") props.onInputRefused?.();
      else props.onScreenError?.();
    } finally {
      flushing = false;
    }
  };

  function enqueue(action: ComputerActionInput | null) {
    if (!action || !forwarding) return;
    pushAction(queue, action);
    // Coalesce actions from this browser task without adding a frame of delay.
    queueMicrotask(() => void flush());
  }

  // Before the first frame the screen has no size and maps no point.
  const pointAt = (event: { clientX: number; clientY: number }) => {
    const target = canvas();
    const natural = stream.screen();
    if (!target || !natural) return null;
    return pointerToDesktop(target.getBoundingClientRect(), natural, event.clientX, event.clientY);
  };

  // Wheel must be a non-passive listener to keep the page from scrolling.
  createEventListener(
    () => (props.interactive ? frame : undefined),
    "wheel",
    (event) => {
      event.preventDefault();
      const point = pointAt(event);
      if (point) {
        const result = accumulateWheel(wheelRemainder, event.deltaY, point);
        wheelRemainder = result.carried;
        if (result.action) hover.flush();
        enqueue(result.action);
      }
    },
    { passive: false },
  );

  // A native listener, so stopping the release chord here keeps it from the
  // document-level listener that the panel adds for the same chord.
  createEventListener(
    () => frame,
    "keydown",
    (event) => {
      if (!props.interactive) return;
      if (isReleaseChord(event) && props.onReleaseControl) {
        event.preventDefault();
        event.stopPropagation();
        hover.cancel();
        queue = [];
        props.onReleaseControl();
        return;
      }
      // The host's paste chord is left to the browser: the paste event below carries the text.
      if (
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === "v"
      )
        return;
      const action = keyEventToAction(event);
      if (action) {
        event.preventDefault();
        hover.flush();
        enqueue(action);
      }
    },
  );

  // The owner's clipboard reaches the bot machine only as typing, on the
  // owner's own paste gesture, in pieces the batch budget takes.
  createEventListener(
    () => frame,
    "paste",
    (event) => {
      if (!props.interactive) return;
      event.preventDefault();
      const text = event.clipboardData?.getData("text/plain") ?? "";
      hover.flush();
      // Nothing to type from the owner's clipboard: paste what the bot machine itself holds.
      if (!text) {
        enqueue({ type: "key", keys: "ctrl+v" });
        return;
      }
      for (const action of pasteActions(text)) enqueue(action);
    },
  );

  const showCursor = () =>
    status() === "live" && !props.interactive && props.pointer !== null && cursor() !== null;
  const label = () =>
    reconnecting() ? COMPUTER_RECONNECTING_LABEL : waiting() ? COMPUTER_CONNECTING_LABEL : null;

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the application role and all input handlers are enabled together only under owner control
    // biome-ignore lint/a11y/useAriaPropsSupportedByRole: both branches explicitly provide a labelled group or application role
    <div
      ref={frame}
      class="computer-screen"
      data-interactive={props.interactive ? "true" : undefined}
      tabindex={props.interactive ? 0 : undefined}
      role={props.interactive ? "application" : props.enabled ? "group" : undefined}
      aria-label={props.interactive ? "Desktop" : props.enabled ? "Desktop preview" : undefined}
      aria-describedby={props.interactive && props.onReleaseControl ? instructionId : undefined}
      aria-keyshortcuts={props.interactive && props.onReleaseControl ? "Shift+Escape" : undefined}
      onMouseMove={(event) => {
        if (!props.interactive) return;
        // Moves are hover only; pressed-button dragging needs its own protocol.
        if (event.buttons !== 0) return;
        const point = pointAt(event);
        if (point) hover.push(point);
      }}
      onMouseLeave={() => {
        if (props.interactive) hover.cancel();
      }}
      onMouseDown={(event) => {
        if (!props.interactive) return;
        event.preventDefault();
        frame.focus();
        const point = pointAt(event);
        if (point) {
          // A click carries its destination; an older hover must not follow it.
          hover.cancel();
          enqueue(pointerToClick(event.button, point));
        }
      }}
      onContextMenu={(event) => {
        if (props.interactive) event.preventDefault();
      }}
    >
      <Show when={props.interactive && props.onReleaseControl}>
        <span id={instructionId} class="sr-only">
          {props.privateSignIn
            ? "Press Shift Escape to focus Done. Choose Done to end private sign-in."
            : "Press Shift Escape to release control."}
        </span>
      </Show>
      <Show when={props.enabled}>
        <canvas
          ref={(element) => {
            setCanvas(element);
            stream.setCanvas(element);
          }}
          role="img"
          aria-label="Computer screen"
          data-dim={reconnecting() ? "true" : undefined}
        />
      </Show>
      <Show when={showCursor() ? cursor() : null}>
        {(at) => (
          <div
            class="computer-cursor"
            aria-hidden="true"
            data-kind={props.pointer?.kind}
            style={{ transform: `translate(${at().left}px, ${at().top}px)` }}
          >
            <Show when={props.pointer?.kind === "click" || props.pointer?.kind === "scroll"}>
              <CursorRipple seq={props.pointer?.seq ?? 0} />
            </Show>
            <span class="computer-cursor-halo" />
            <svg class="computer-cursor-arrow" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M4 3v16.2l4.3-3.6 2.9 6.2 2.8-1.3-2.8-6.1h5.4z" />
            </svg>
          </div>
        )}
      </Show>
      <ScreenStatus label={label()} />
    </div>
  );
}

type ComputerResizeHandleProps = {
  /** Percentage of the workspace the computer takes. */
  share: number;
  onShare: (share: number) => void;
  /** A drag or key finished on this rendered share: safe to persist. */
  onShareCommit: (share: number) => void;
  /** A drag is in progress: the panel follows the pointer without easing. */
  onResizing: (resizing: boolean) => void;
};

/**
 * The seam between the chat and the computer. Dragging or arrow keys change
 * the computer's share of the workspace; a double-click restores the default.
 * The workspace box is the handle's parent.
 */
export function ComputerResizeHandle(props: ComputerResizeHandleProps) {
  let dragging = false;
  const workspaceBox = (element: HTMLElement) =>
    (element.parentElement ?? element).getBoundingClientRect();
  // The chat keeps its CSS floor, so the share never outgrows what renders.
  const capped = (element: HTMLElement, value: number) =>
    Math.min(value, maxShareForWidth(workspaceBox(element).width));
  return (
    // biome-ignore lint/a11y/useSemanticElements: a separator is the ARIA pattern for a splitter; no HTML element carries it
    <div
      class="computer-resize"
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize computer"
      aria-valuemin={COMPUTER_SHARE_MIN}
      aria-valuemax={COMPUTER_SHARE_MAX}
      aria-valuenow={props.share}
      tabindex={0}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        dragging = true;
        event.currentTarget.setPointerCapture(event.pointerId);
        props.onResizing(true);
      }}
      onPointerMove={(event) => {
        if (!dragging) return;
        const box = workspaceBox(event.currentTarget);
        props.onShare(Math.min(shareFromPointer(box, event.clientX), maxShareForWidth(box.width)));
      }}
      onPointerUp={(event) => {
        if (!dragging) return;
        dragging = false;
        event.currentTarget.releasePointerCapture(event.pointerId);
        props.onResizing(false);
        props.onShareCommit(props.share);
      }}
      onDblClick={(event) => {
        const next = capped(event.currentTarget, COMPUTER_SHARE_DEFAULT);
        props.onShare(next);
        props.onShareCommit(next);
      }}
      onKeyDown={(event) => {
        // The handle sits on the computer's start edge: left grows the computer.
        const delta =
          event.key === "ArrowLeft"
            ? COMPUTER_SHARE_STEP
            : event.key === "ArrowRight"
              ? -COMPUTER_SHARE_STEP
              : 0;
        if (delta === 0) return;
        event.preventDefault();
        const next = capped(event.currentTarget, clampShare(props.share + delta));
        props.onShare(next);
        props.onShareCommit(next);
      }}
    />
  );
}

/** The bot's click ripple; a repeated click at one spot replays it, as a remount under a new key did. */
function CursorRipple(props: { seq: number }) {
  let ripple!: HTMLSpanElement;
  createEffect(
    on(
      () => props.seq,
      () => restartAnimation(ripple),
      { defer: true },
    ),
  );
  return <span ref={ripple} class="computer-cursor-ripple" />;
}
