import type {
  BootProgress,
  ComputerActionInput,
  ComputerControl,
  ComputerState,
} from "@hush/contracts";
import { COMPUTER_INPUT_MAX_ACTIONS } from "@hush/contracts";
import { ORPCError } from "@orpc/client";
import type { ReactNode, Ref } from "react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { ComputerBoot } from "./ComputerBoot";
import { activeStepIndex } from "./lib/boot-progress";
import type { ComputerPointer } from "./lib/chat-store";
import {
  accumulateWheel,
  createHoverThrottle,
  desktopToPointer,
  isReleaseChord,
  keyEventToAction,
  pointerToClick,
  pointerToDesktop,
  pushAction,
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
import { useComputerStream } from "./lib/computer-stream";
import { subscriptionRefusal } from "./lib/subscription";
import { textButton } from "./ui";

type ComputerChipProps = {
  /** Null while the state is not known yet. */
  state: ComputerState | null;
  panelOpen: boolean;
  onToggle: () => void;
  /** Focus returns here when the panel closes. */
  ref?: Ref<HTMLButtonElement>;
};

/** Keep an unconnected computer discoverable without pretending it can run. */
export function ComputerChip({ state, panelOpen, onToggle, ref }: ComputerChipProps) {
  return (
    <button
      ref={ref}
      type="button"
      className="chip computer-chip"
      data-state={state ?? undefined}
      aria-pressed={panelOpen}
      onClick={onToggle}
    >
      <ComputerGlyph />
      <span className="sr-only">Computer</span>
      {` ${computerStateLabel(state)}`}
    </button>
  );
}

/** A connecting screen says so only past this, so a fast connect never flashes it. */
const CONNECTING_DELAY_MS = 300;

/** True once `on` has held for `ms`; false again as soon as it drops. */
function useDelayed(on: boolean, ms: number): boolean {
  const [late, setLate] = useState(false);
  useEffect(() => {
    setLate(false);
    if (!on) return;
    const timer = setTimeout(() => setLate(true), ms);
    return () => clearTimeout(timer);
  }, [on, ms]);
  return on && late;
}

/** The screen's pill. Always mounted, so a screen reader hears each change. */
function ScreenStatus({ label }: { label: string | null }) {
  return (
    <span className="computer-screen-status" role="status" aria-live="polite">
      {label ? (
        <span
          className="computer-boot-track"
          data-indeterminate="true"
          aria-hidden="true"
          style={{ display: "block", marginBlockEnd: "var(--space-2)" }}
        >
          <span className="computer-boot-fill" />
        </span>
      ) : null}
      {label}
    </span>
  );
}

/** The control bar's room, held while the state is unknown so the screen keeps its size. */
function ComputerBarSpacer() {
  return (
    <div className="computer-bar" data-placeholder="true" aria-hidden="true">
      <p className="computer-bar-text">{" "}</p>
      <span className="computer-bar-button">{" "}</span>
    </div>
  );
}

type ComputerSidePanelProps = {
  botId: string;
  botName: string;
  /** Existing bot artwork, rendered decoratively beside its name. */
  botAvatar?: ReactNode;
  /** Account resources belong to the parent bot and remain below the compact preview. */
  account?: ReactNode;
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
  planMismatch?: boolean;
  onPlans?: () => void;
  /** Rejects with the server's refusal; a plan refusal (402) shows its line. */
  onStart: () => Promise<void> | void;
  onStop: () => void;
  onTakeOver: () => Promise<void>;
  onReturnControl: () => Promise<void>;
  onInput: (actions: ComputerActionInput[]) => Promise<void>;
  /** A frame failed to load: the computer may have stopped, so re-check its status. */
  onScreenError?: () => void;
};

/**
 * The computer's right side panel — state, start, close, a starting
 * computer's boot, and the live screen over its control bar — which expands
 * in place without replacing its canvas or stream.
 */
export function ComputerSidePanel({
  botId,
  botName,
  botAvatar,
  account,
  surface = "own",
  localAvailable = false,
  localLabel = "This computer",
  onSurfaceChange,
  state,
  screenHint = false,
  progress = null,
  control,
  pointer,
  open,
  expanded: controlledExpanded,
  onExpandedChange,
  runActive,
  onClose,
  locked = false,
  planMismatch = false,
  onPlans,
  onStart,
  onStop,
  onTakeOver,
  onReturnControl,
  onInput,
  onScreenError,
}: ComputerSidePanelProps) {
  const [localExpanded, setLocalExpanded] = useState(false);
  const expanded = controlledExpanded ?? localExpanded;
  const setExpanded = useCallback(
    (next: boolean) => {
      if (controlledExpanded === undefined) setLocalExpanded(next);
      onExpandedChange?.(next);
    },
    [controlledExpanded, onExpandedChange],
  );
  // The last Start was refused because the team's plan does not cover it.
  const [startRefused, setStartRefused] = useState(false);
  const [startFailed, setStartFailed] = useState(false);
  const [starting, setStarting] = useState(false);
  const startingRequest = useRef(false);
  const start = async () => {
    if (locked || startingRequest.current) return;
    startingRequest.current = true;
    setStarting(true);
    setStartRefused(false);
    setStartFailed(false);
    try {
      await onStart();
    } catch (error) {
      if (subscriptionRefusal(error)) setStartRefused(true);
      else setStartFailed(true);
    } finally {
      startingRequest.current = false;
      setStarting(false);
    }
  };
  useEffect(() => {
    if (state === "running" || state === "starting") {
      setStartFailed(false);
      setStartRefused(false);
    }
  }, [state]);
  const title = (
    <span className="computer-title">
      <strong>{surface === "local" ? localLabel : botName}</strong>
    </span>
  );
  const bootStep = progress?.steps[activeStepIndex(progress)];
  const statusLabel = state === "running" ? "Live screen" : computerStateLabel(state);
  const tabs = localAvailable ? (
    <div className="computer-tabs" role="tablist" aria-label="Computers">
      <button
        type="button"
        role="tab"
        aria-selected={surface === "own"}
        className="computer-tab"
        data-active={surface === "own" ? "true" : undefined}
        tabIndex={surface === "own" ? 0 : -1}
        onKeyDown={(event) => {
          if (!["ArrowLeft", "ArrowRight", "End"].includes(event.key)) return;
          event.preventDefault();
          onSurfaceChange?.("local");
          (event.currentTarget.nextElementSibling as HTMLButtonElement | null)?.focus();
        }}
        onClick={() => onSurfaceChange?.("own")}
      >
        {botName}’s computer
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={surface === "local"}
        className="computer-tab"
        data-active={surface === "local" ? "true" : undefined}
        tabIndex={surface === "local" ? 0 : -1}
        onKeyDown={(event) => {
          if (!["ArrowLeft", "ArrowRight", "Home"].includes(event.key)) return;
          event.preventDefault();
          onSurfaceChange?.("own");
          (event.currentTarget.previousElementSibling as HTMLButtonElement | null)?.focus();
        }}
        onClick={() => onSurfaceChange?.("local")}
      >
        {localLabel}
      </button>
    </div>
  ) : null;
  // A handoff request is in flight; the bar's button waits for the server's answer.
  const [pending, setPending] = useState(false);
  const expandButton = useRef<HTMLButtonElement>(null);
  const controlButton = useRef<HTMLButtonElement>(null);
  // Set by the keyboard release so focus lands on the bar once its button is enabled again.
  const refocus = useRef(false);
  const interactive = !locked && state === "running" && control.holder === "owner";

  // Closing or losing the computer returns the workspace to its normal layout.
  useEffect(() => {
    if (expanded && (!open || state === "unavailable")) setExpanded(false);
  }, [open, state, expanded, setExpanded]);

  // Expansion is inline: preserve focus and keep navigation available. Escape restores
  // the split view while observing; an owner-controlled desktop receives Escape itself.
  useEffect(() => {
    if (!open || !expanded || interactive) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      setExpanded(false);
      expandButton.current?.focus({ preventScroll: true });
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open, expanded, interactive, setExpanded]);

  const handoff = useCallback(async (request: () => Promise<void>) => {
    setPending(true);
    try {
      await request();
    } catch {
      // The control state stays whatever the server last reported.
    } finally {
      setPending(false);
    }
  }, []);
  const returnControl = useCallback(() => {
    refocus.current = true;
    return handoff(onReturnControl);
  }, [handoff, onReturnControl]);

  useEffect(() => {
    if (pending || interactive || !refocus.current) return;
    refocus.current = false;
    controlButton.current?.focus();
  }, [pending, interactive]);

  // The release chord works even when focus has moved to the panel controls.
  useEffect(() => {
    if (!interactive) return;
    const release = (event: KeyboardEvent) => {
      if (!isReleaseChord(event)) return;
      event.preventDefault();
      void returnControl();
    };
    document.addEventListener("keydown", release);
    return () => document.removeEventListener("keydown", release);
  }, [interactive, returnControl]);

  // The reason renders for both holders: the owner may already hold the
  // desktop when the bot asks. The emphasized button stays a bot-side call.
  const request = control.request;
  const bar =
    state === "running" ? (
      <div
        className="computer-bar"
        data-holder={control.holder}
        data-request={control.holder === "bot" && request ? "true" : undefined}
      >
        <p className="computer-bar-text">
          {control.holder === "owner" ? (
            "You have control"
          ) : (
            <>
              <strong>{botName}</strong> {request ? "needs you" : "has control"}
            </>
          )}
        </p>
        {request ? <p className="computer-bar-reason">{request.reason}</p> : null}
        <button
          ref={controlButton}
          type="button"
          className="computer-bar-button"
          disabled={pending || (locked && control.holder !== "owner")}
          aria-keyshortcuts={interactive ? "Shift+Escape" : undefined}
          onClick={() => void (control.holder === "owner" ? returnControl() : handoff(onTakeOver))}
        >
          {control.holder === "owner" ? "Return control" : "Take over"}
        </button>
      </div>
    ) : null;

  // One screen element for unknown and running alike: an answer keeps its
  // stream, its canvas and its pill's clock instead of remounting them.
  const screen = (
    <ComputerScreen
      key={surface}
      botId={botId}
      surface={surface}
      enabled={state === "running" || (state === null && screenHint)}
      interactive={interactive}
      pointer={pointer}
      onInput={onInput}
      onInputRefused={() => void handoff(onReturnControl)}
      onReleaseControl={() => void returnControl()}
      onScreenError={onScreenError}
    />
  );

  return (
    <aside
      className="computer-side"
      data-companion={account ? "true" : undefined}
      data-open={open ? "true" : undefined}
      data-expanded={expanded ? "true" : undefined}
      aria-label="Computer"
      aria-hidden={!open ? true : undefined}
      inert={!open}
    >
      {open ? (
        <div className="computer-side-inner">
          <div className="computer-side-head">
            <div className="computer-pane-title">
              <span className="computer-profile-avatar" aria-hidden="true">
                {surface === "own" && botAvatar ? botAvatar : <ComputerGlyph />}
              </span>
              <div>
                {title}
                <span className="computer-side-state" data-state={state ?? undefined}>
                  {statusLabel}
                </span>
              </div>
            </div>
            <div className="computer-side-actions">
              {surface === "own" && (state === "off" || state === "error") ? (
                <button
                  type="button"
                  className={textButton}
                  disabled={locked || starting}
                  aria-busy={starting}
                  onClick={() => void start()}
                >
                  {starting ? "Starting…" : "Start"}
                </button>
              ) : null}
              {expanded && runActive ? (
                <button type="button" className={textButton} onClick={onStop}>
                  Stop
                </button>
              ) : null}
              {state !== "unavailable" ? (
                <button
                  ref={expandButton}
                  type="button"
                  className="computer-expand"
                  aria-label={expanded ? "Restore split view" : "Expand computer"}
                  title={expanded ? "Restore split view" : "Expand computer"}
                  aria-pressed={expanded}
                  onClick={(event) => {
                    setExpanded(!expanded);
                    event.currentTarget.focus({ preventScroll: true });
                  }}
                >
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path
                      d={
                        expanded
                          ? "M4 9h5V4m0 5L3 3m17 12h-5v5m0-5 6 6"
                          : "M14 4h6v6m0-6-7 7M10 20H4v-6m0 6 7-7"
                      }
                    />
                  </svg>
                </button>
              ) : null}
              <button
                type="button"
                className="computer-side-close"
                aria-label="Close computer"
                onClick={() => {
                  if (expanded) setExpanded(false);
                  onClose();
                }}
              >
                <svg viewBox="0 0 20 20" aria-hidden="true">
                  <path d="m5 5 10 10M15 5 5 15" />
                </svg>
              </button>
            </div>
          </div>
          {tabs}
          {locked ||
          (startRefused && surface === "own" && (state === "off" || state === "error")) ? (
            <p className="computer-side-notice" role="alert">
              {planMismatch
                ? "Your plan doesn’t include this computer."
                : "Subscribe to start the computer."}
              {onPlans ? (
                <button type="button" className="text-btn" onClick={onPlans}>
                  See plans
                </button>
              ) : null}
            </p>
          ) : null}
          {!locked && startFailed && surface === "own" ? (
            <p className="computer-side-notice" role="alert">
              Couldn’t start the computer. Try again.
            </p>
          ) : null}
          <div className="computer-preview">
            <div className="computer-stage">
              <div className="computer-frame">
                {state === "running" || state === null ? (
                  screen
                ) : (
                  <div className="computer-side-empty" data-state={state}>
                    <span className="computer-empty-glyph" aria-hidden="true">
                      <ComputerGlyph />
                    </span>
                    <strong>
                      {state === "unavailable"
                        ? "No computer connected"
                        : state === "starting"
                          ? "Starting your computer"
                          : state === "error"
                            ? "Couldn’t start the computer"
                            : "Ready when you are"}
                    </strong>
                    <span>
                      {state === "starting"
                        ? bootStep
                          ? BOOT_STEP_LABELS[bootStep.id]
                          : "Getting your desktop ready…"
                        : state === "off"
                          ? "Start your computer to get to work."
                          : state === "error"
                            ? "Try starting it again."
                            : "Your desktop will appear here."}
                    </span>
                    {state === "starting" ? (
                      <span
                        className="computer-boot-track computer-preview-loading"
                        data-indeterminate="true"
                        aria-hidden="true"
                      >
                        <span className="computer-boot-fill" />
                      </span>
                    ) : null}
                  </div>
                )}
              </div>
            </div>
            {state === "running" || state === null ? (bar ?? <ComputerBarSpacer />) : null}
            {state === "starting" ? (
              <details className="computer-boot-details">
                <summary>
                  Startup details
                  <svg className="computer-details-chevron" viewBox="0 0 20 20" aria-hidden="true">
                    <path d="m6 8 4 4 4-4" />
                  </svg>
                </summary>
                <ComputerBoot progress={progress} />
              </details>
            ) : null}
            {!expanded ? account : null}
            {interactive ? (
              <p className="computer-input-hint">
                Click the screen to type. <kbd>Shift Esc</kbd> to return control.
              </p>
            ) : null}
          </div>
        </div>
      ) : null}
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
export function ComputerScreen({
  botId,
  surface = "own",
  enabled = true,
  interactive = false,
  pointer = null,
  onInput,
  onInputRefused,
  onReleaseControl,
  onScreenError,
}: ComputerScreenProps) {
  const { status, canvasRef, refresh } = useComputerStream(botId, enabled, {
    onScreenError,
    surface,
  });
  const [cursor, setCursor] = useState<{ left: number; top: number } | null>(null);
  // The bot this screen has shown a frame for: a later wait reads as reconnecting.
  const [seenFor, setSeenFor] = useState<string | null>(null);
  const seen = seenFor === botId;
  const instructionId = useId();
  const frame = useRef<HTMLDivElement>(null);
  const latestPointer = useRef(pointer);
  const queue = useRef<ComputerActionInput[]>([]);
  const flushing = useRef(false);
  const wheelRemainder = useRef(0);
  const interactiveRef = useRef(interactive);
  interactiveRef.current = interactive;
  const enqueueRef = useRef<(action: ComputerActionInput) => void>(() => {});
  const [hover] = useState(() => createHoverThrottle((action) => enqueueRef.current(action)));
  // Any wait without a live frame, unknown state included, runs one clock.
  const waiting = useDelayed(status !== "live", CONNECTING_DELAY_MS);
  const reconnecting = seen && (status === "reconnecting" || status === "offline" || waiting);

  // The cursor is placed from the canvas's own box, so it follows the letterbox.
  const measure = useCallback(() => {
    const canvas = canvasRef.current;
    const point = latestPointer.current;
    if (!canvas || !point) {
      setCursor(null);
      return;
    }
    setCursor(
      desktopToPointer(
        canvas.getBoundingClientRect(),
        { width: canvas.width, height: canvas.height },
        point.x,
        point.y,
      ),
    );
  }, [canvasRef]);

  useEffect(() => {
    latestPointer.current = pointer;
    measure();
  }, [pointer, measure]);

  // The first frame sizes the canvas: place the cursor on it.
  useEffect(() => {
    if (status !== "live") return;
    setSeenFor(botId);
    measure();
  }, [status, botId, measure]);

  useEffect(() => {
    const element = frame.current;
    if (!element || typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [measure]);

  // Keys land on the desktop only while the frame is focused; drop queued
  // input when control ends.
  useEffect(() => {
    interactiveRef.current = interactive;
    if (interactive) frame.current?.focus();
    else {
      hover.cancel();
      queue.current = [];
      wheelRemainder.current = 0;
    }
    return () => {
      interactiveRef.current = false;
      hover.cancel();
      queue.current = [];
      wheelRemainder.current = 0;
    };
  }, [interactive, hover]);

  const flush = useCallback(async () => {
    if (flushing.current || !onInput || !interactiveRef.current) return;
    flushing.current = true;
    try {
      while (interactiveRef.current && queue.current.length > 0) {
        const batch = queue.current.splice(0, COMPUTER_INPUT_MAX_ACTIONS);
        await onInput(batch);
        if (interactiveRef.current) refresh();
      }
    } catch (error) {
      // Only a CONFLICT means someone else holds the desktop. Any other
      // failure (a flaky action, a network blip) drops the batch but must
      // not hand the desktop back while the owner is typing.
      hover.cancel();
      queue.current = [];
      if (!interactiveRef.current) return;
      if (error instanceof ORPCError && error.code === "CONFLICT") onInputRefused?.();
      else onScreenError?.();
    } finally {
      flushing.current = false;
    }
  }, [onInput, onInputRefused, onScreenError, hover, refresh]);

  const enqueue = useCallback(
    (action: ComputerActionInput | null) => {
      if (!action || !interactiveRef.current) return;
      pushAction(queue.current, action);
      // Coalesce actions from this browser task without adding a frame of delay.
      queueMicrotask(() => void flush());
    },
    [flush],
  );
  enqueueRef.current = enqueue;

  // A canvas with no frame yet is 0x0 and maps no point.
  const pointAt = useCallback(
    (event: { clientX: number; clientY: number }) => {
      const canvas = canvasRef.current;
      if (!canvas) return null;
      return pointerToDesktop(
        canvas.getBoundingClientRect(),
        { width: canvas.width, height: canvas.height },
        event.clientX,
        event.clientY,
      );
    },
    [canvasRef],
  );

  // Wheel must be a non-passive listener to keep the page from scrolling.
  useEffect(() => {
    const element = frame.current;
    if (!element || !interactive) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const point = pointAt(event);
      if (point) {
        const result = accumulateWheel(wheelRemainder.current, event.deltaY, point);
        wheelRemainder.current = result.carried;
        if (result.action) hover.flush();
        enqueue(result.action);
      }
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [interactive, pointAt, enqueue, hover]);

  const showCursor = status === "live" && !interactive && pointer !== null && cursor !== null;
  const label = reconnecting
    ? COMPUTER_RECONNECTING_LABEL
    : waiting
      ? COMPUTER_CONNECTING_LABEL
      : null;

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the application role and all input handlers are enabled together only under owner control
    // biome-ignore lint/a11y/useAriaPropsSupportedByRole: both branches explicitly provide a labelled group or application role
    <div
      ref={frame}
      className="computer-screen"
      data-interactive={interactive ? "true" : undefined}
      tabIndex={interactive ? 0 : undefined}
      role={interactive ? "application" : enabled ? "group" : undefined}
      aria-label={interactive ? "Desktop" : enabled ? "Desktop preview" : undefined}
      aria-describedby={interactive && onReleaseControl ? instructionId : undefined}
      aria-keyshortcuts={interactive && onReleaseControl ? "Shift+Escape" : undefined}
      onMouseMove={
        interactive
          ? (event) => {
              // Moves are hover only; pressed-button dragging needs its own protocol.
              if (event.buttons !== 0) return;
              const point = pointAt(event);
              if (point) hover.push(point);
            }
          : undefined
      }
      onMouseLeave={interactive ? () => hover.cancel() : undefined}
      onMouseDown={
        interactive
          ? (event) => {
              event.preventDefault();
              frame.current?.focus();
              const point = pointAt(event);
              if (point) {
                // A click carries its destination; an older hover must not follow it.
                hover.cancel();
                enqueue(pointerToClick(event.button, point));
              }
            }
          : undefined
      }
      onContextMenu={interactive ? (event) => event.preventDefault() : undefined}
      onKeyDown={
        interactive
          ? (event) => {
              if (isReleaseChord(event) && onReleaseControl) {
                event.preventDefault();
                event.stopPropagation();
                hover.cancel();
                queue.current = [];
                onReleaseControl();
                return;
              }
              const action = keyEventToAction(event);
              if (action) {
                event.preventDefault();
                hover.flush();
                enqueue(action);
              }
            }
          : undefined
      }
    >
      {interactive && onReleaseControl ? (
        <span id={instructionId} className="sr-only">
          Press Shift Escape to release control.
        </span>
      ) : null}
      {enabled ? (
        <canvas
          ref={canvasRef}
          role="img"
          aria-label="Computer screen"
          data-dim={reconnecting ? "true" : undefined}
        />
      ) : null}
      {showCursor ? (
        <div
          className="computer-cursor"
          aria-hidden="true"
          data-kind={pointer.kind}
          style={{ transform: `translate(${cursor.left}px, ${cursor.top}px)` }}
        >
          {pointer.kind === "click" || pointer.kind === "scroll" ? (
            <span key={pointer.seq} className="computer-cursor-ripple" />
          ) : null}
          <span className="computer-cursor-halo" />
          <svg className="computer-cursor-arrow" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M4 3v16.2l4.3-3.6 2.9 6.2 2.8-1.3-2.8-6.1h5.4z" />
          </svg>
        </div>
      ) : null}
      <ScreenStatus label={label} />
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
export function ComputerResizeHandle({
  share,
  onShare,
  onShareCommit,
  onResizing,
}: ComputerResizeHandleProps) {
  const dragging = useRef(false);
  const workspaceBox = (element: HTMLElement) =>
    (element.parentElement ?? element).getBoundingClientRect();
  // The chat keeps its CSS floor, so the share never outgrows what renders.
  const capped = (element: HTMLElement, value: number) =>
    Math.min(value, maxShareForWidth(workspaceBox(element).width));
  return (
    // biome-ignore lint/a11y/useSemanticElements: a separator is the ARIA pattern for a splitter; no HTML element carries it
    <div
      className="computer-resize"
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize computer"
      aria-valuemin={COMPUTER_SHARE_MIN}
      aria-valuemax={COMPUTER_SHARE_MAX}
      aria-valuenow={share}
      tabIndex={0}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        dragging.current = true;
        event.currentTarget.setPointerCapture(event.pointerId);
        onResizing(true);
      }}
      onPointerMove={(event) => {
        if (!dragging.current) return;
        const box = workspaceBox(event.currentTarget);
        onShare(Math.min(shareFromPointer(box, event.clientX), maxShareForWidth(box.width)));
      }}
      onPointerUp={(event) => {
        if (!dragging.current) return;
        dragging.current = false;
        event.currentTarget.releasePointerCapture(event.pointerId);
        onResizing(false);
        onShareCommit(share);
      }}
      onDoubleClick={(event) => {
        const next = capped(event.currentTarget, COMPUTER_SHARE_DEFAULT);
        onShare(next);
        onShareCommit(next);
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
        const next = capped(event.currentTarget, clampShare(share + delta));
        onShare(next);
        onShareCommit(next);
      }}
    />
  );
}

/** The one computer pictogram, shared with the status viewer's fallback. */
export function ComputerGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <rect x="3" y="4" width="18" height="13" rx="2" />
      <path d="M9 21h6m-3-4v4" />
    </svg>
  );
}
