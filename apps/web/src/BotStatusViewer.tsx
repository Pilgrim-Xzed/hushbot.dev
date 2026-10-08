import type { Bot } from "@hush/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import { ComputerGlyph } from "./ComputerPanel";
import { botArt } from "./lib/bot-identity";
import type { StoryItem } from "./lib/bot-status-story";
import { COMPUTER_STATE_LABELS } from "./lib/computer-labels";

/** How long each story item holds the stage before advancing. */
export const STORY_ITEM_MS = 5_000;
/** A press longer than this is a pause, and its trailing click never navigates. */
export const HOLD_TAP_MS = 250;

type BotStatusViewerProps = {
  bot: Bot;
  items: readonly StoryItem[];
  /** The mood card was tapped: swap the quip for a fresh one. */
  onStatus: () => void;
  /** Closed, cancelled, or finished: the caller unmounts the viewer. */
  onClose: () => void;
  /** Runs after the dialog closes, to land focus back on the dp that opened it. */
  returnFocus?: () => void;
};

/**
 * The full-screen status story, WhatsApp style: segmented progress bars that
 * auto-advance, tap/arrow navigation, hold to pause, Escape closes. Opening
 * it marks the story seen — the caller owns that, like the chat's seen marks.
 */
export function BotStatusViewer({
  bot,
  items,
  onStatus,
  onClose,
  returnFocus,
}: BotStatusViewerProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  // The mount effect runs once; the focus target is fixed for that open.
  const returnFocusRef = useRef(returnFocus);
  useEffect(() => {
    returnFocusRef.current = returnFocus;
  }, [returnFocus]);
  const [index, setIndex] = useState(0);
  // Pointer held down anywhere, or the window lost focus: the timer waits.
  const [held, setHeld] = useState(false);
  // When the pointer went down, to tell a tap from a hold on the trailing click.
  const heldAt = useRef(0);
  const [blurred, setBlurred] = useState(false);
  // The one snapshot this open shows failed to load: fall back to the glyph.
  const [screenFailed, setScreenFailed] = useState(false);
  // Static bars and manual navigation only under reduced motion.
  const [reducedMotion] = useState(
    () =>
      typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  // The story can change while open (a quip swap); never point past its end.
  const safeIndex = Math.min(index, Math.max(0, items.length - 1));
  const paused = held || blurred;

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    // A native modal keeps focus and pointer input out of the workspace behind it.
    if (typeof element.showModal === "function") element.showModal();
    else element.setAttribute("open", "");
    closeButton.current?.focus();
    return () => {
      // Close before refocusing: a modal dialog blocks focus outside itself.
      if (typeof element.close === "function") element.close();
      returnFocusRef.current?.();
    };
  }, []);

  useEffect(() => {
    const onBlur = () => setBlurred(true);
    const onFocus = () => setBlurred(false);
    window.addEventListener("blur", onBlur);
    window.addEventListener("focus", onFocus);
    return () => {
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("focus", onFocus);
    };
  }, []);

  const advance = useCallback(() => {
    if (safeIndex >= items.length - 1) onClose();
    else setIndex(safeIndex + 1);
  }, [safeIndex, items.length, onClose]);
  const retreat = useCallback(() => {
    setIndex(safeIndex > 0 ? safeIndex - 1 : 0);
  }, [safeIndex]);

  // Each item gets STORY_ITEM_MS of running time; a hold spends none of it.
  const remaining = useRef(STORY_ITEM_MS);
  const startedAt = useRef(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new item restarts its clock
  useEffect(() => {
    remaining.current = STORY_ITEM_MS;
  }, [safeIndex]);
  useEffect(() => {
    if (reducedMotion || paused) return;
    startedAt.current = Date.now();
    const timer = setTimeout(advance, remaining.current);
    return () => {
      clearTimeout(timer);
      remaining.current = Math.max(0, remaining.current - (Date.now() - startedAt.current));
    };
  }, [paused, reducedMotion, advance]);

  const item = items[safeIndex];
  if (!item) return null;

  return (
    <dialog
      ref={dialog}
      className="bot-status"
      aria-label={`${bot.name}’s status`}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      // The UA can close a modal regardless of `cancel`; React must follow.
      // A close that the mount effect already reopened (dev StrictMode runs
      // it twice) is not one: `close()` fires its event from a queued task.
      onClose={() => {
        if (!dialog.current?.open) onClose();
      }}
      onPointerDown={(event) => {
        heldAt.current = Date.now();
        // An off-window release must still deliver pointerup and unpause.
        event.currentTarget.setPointerCapture?.(event.pointerId);
        setHeld(true);
      }}
      onPointerUp={() => setHeld(false)}
      onPointerCancel={() => setHeld(false)}
      onClick={(event) => {
        // A long hold pauses; its trailing click must resume, not navigate.
        const heldFor = heldAt.current === 0 ? 0 : Date.now() - heldAt.current;
        heldAt.current = 0;
        if (heldFor > HOLD_TAP_MS) return;
        // The mood card and the close control act for themselves.
        if ((event.target as HTMLElement).closest("button")) return;
        const box = event.currentTarget.getBoundingClientRect();
        const ratio = box.width > 0 ? (event.clientX - box.left) / box.width : 1;
        if (ratio < 1 / 3) retreat();
        else advance();
      }}
      onKeyDown={(event) => {
        if (event.key === "ArrowRight") {
          event.preventDefault();
          advance();
        } else if (event.key === "ArrowLeft") {
          event.preventDefault();
          retreat();
        } else if (event.key === "Escape") {
          event.preventDefault();
          onClose();
        }
      }}
    >
      <div className="bot-status-stage">
        <div className="bot-status-tracks">
          {items.map((track, trackIndex) => (
            <span key={track.id} className="bot-status-track">
              {trackIndex < safeIndex ? (
                <span className="bot-status-fill" data-done="true" />
              ) : trackIndex === safeIndex ? (
                <span
                  key={`${track.id}:${safeIndex}`}
                  className="bot-status-fill"
                  data-active="true"
                  data-paused={paused || undefined}
                  data-static={reducedMotion || undefined}
                />
              ) : null}
            </span>
          ))}
        </div>
        <header className="bot-status-head">
          <span className="bot-status-dp">
            <img src={botArt(bot)} alt="" />
          </span>
          <strong>{bot.name}</strong>
          {item.kind === "reply" ? (
            <time dateTime={item.createdAt}>{formatStoryTime(item.createdAt)}</time>
          ) : null}
          <button
            ref={closeButton}
            type="button"
            className="bot-status-close"
            aria-label="Close status"
            onClick={onClose}
          >
            ×
          </button>
        </header>
        {item.kind === "mood" ? (
          <button type="button" className="bot-status-card bot-status-mood" onClick={onStatus}>
            <img className="bot-status-art" src={botArt(bot)} alt="" />
            <span className="bot-status-quip">{item.quip}</span>
          </button>
        ) : item.kind === "working" ? (
          <div className="bot-status-card">
            <img className="bot-status-art" src={botArt(bot)} alt="" />
            <p className="bot-status-working">Working…</p>
          </div>
        ) : item.kind === "reply" ? (
          <div className="bot-status-card">
            <p className="bot-status-snippet">{item.snippet}</p>
            <time dateTime={item.createdAt}>{formatStoryTime(item.createdAt)}</time>
          </div>
        ) : (
          <figure className="bot-status-card bot-status-computer">
            <span className="bot-status-screen">
              {screenFailed ? (
                <ComputerGlyph />
              ) : (
                <img
                  src={`/computers/${item.botId}/screen.png`}
                  alt=""
                  onError={() => setScreenFailed(true)}
                />
              )}
            </span>
            <figcaption>{COMPUTER_STATE_LABELS.running}</figcaption>
          </figure>
        )}
      </div>
    </dialog>
  );
}

function formatStoryTime(value: string): string {
  const date = new Date(value);
  const now = new Date();
  if (date.toDateString() === now.toDateString())
    return new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" }).format(date);
  return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(date);
}
