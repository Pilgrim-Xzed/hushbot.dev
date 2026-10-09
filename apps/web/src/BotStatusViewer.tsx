import type { Bot } from "@hush/contracts";
import {
  createEffect,
  createMemo,
  createSignal,
  Index,
  Match,
  on,
  onCleanup,
  Show,
  Switch,
} from "solid-js";
import { ComputerGlyph } from "./icons";
import { botArt } from "./lib/bot-identity";
import type { StoryItem } from "./lib/bot-status-story";
import { COMPUTER_STATE_LABELS } from "./lib/computer-labels";
import { createEventListener, createMediaQuery, createModalDialog, Keyed } from "./lib/solid";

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
export function BotStatusViewer(props: BotStatusViewerProps) {
  const [dialog, setDialog] = createSignal<HTMLDialogElement>();
  let closeButton: HTMLButtonElement | undefined;
  const [index, setIndex] = createSignal(0);
  // Pointer held down anywhere, or the window lost focus: the timer waits.
  const [held, setHeld] = createSignal(false);
  // When the pointer went down, to tell a tap from a hold on the trailing click.
  let heldAt = 0;
  const [blurred, setBlurred] = createSignal(false);
  // The one snapshot this open shows failed to load: fall back to the glyph.
  const [screenFailed, setScreenFailed] = createSignal(false);
  // Static bars and manual navigation only under reduced motion.
  const reducedMotion = createMediaQuery("(prefers-reduced-motion: reduce)");
  // The story can change while open (a quip swap); never point past its end.
  const safeIndex = createMemo(() => Math.min(index(), Math.max(0, props.items.length - 1)));
  const paused = () => held() || blurred();

  // A native modal keeps focus and pointer input out of the workspace behind it.
  createModalDialog(dialog, {
    open: () => true,
    onRequestClose: () => props.onClose(),
    initialFocus: () => closeButton,
    restoreFocus: false,
  });
  // The dialog is closed first (a modal blocks focus outside itself), then focus lands back.
  onCleanup(() => props.returnFocus?.());

  createEventListener(window, "blur", () => setBlurred(true));
  createEventListener(window, "focus", () => setBlurred(false));

  const advance = () => {
    if (safeIndex() >= props.items.length - 1) props.onClose();
    else setIndex(safeIndex() + 1);
  };
  const retreat = () => {
    setIndex(safeIndex() > 0 ? safeIndex() - 1 : 0);
  };

  // Each item gets STORY_ITEM_MS of running time; a hold spends none of it,
  // and a new item restarts its clock.
  let remaining = STORY_ITEM_MS;
  let startedAt = 0;
  createEffect(
    on([paused, reducedMotion, safeIndex], ([isPaused, reduced, item], previous) => {
      if (previous && previous[2] !== item) remaining = STORY_ITEM_MS;
      if (reduced || isPaused) return;
      startedAt = Date.now();
      const timer = setTimeout(advance, remaining);
      onCleanup(() => {
        clearTimeout(timer);
        remaining = Math.max(0, remaining - (Date.now() - startedAt));
      });
    }),
  );

  const item = () => props.items[safeIndex()];

  return (
    <Show when={item()}>
      {(item) => (
        <dialog
          ref={setDialog}
          class="bot-status"
          aria-label={`${props.bot.name}’s status`}
          onPointerDown={(event) => {
            heldAt = Date.now();
            // An off-window release must still deliver pointerup and unpause.
            event.currentTarget.setPointerCapture?.(event.pointerId);
            setHeld(true);
          }}
          onPointerUp={() => setHeld(false)}
          onPointerCancel={() => setHeld(false)}
          onClick={(event) => {
            // A long hold pauses; its trailing click must resume, not navigate.
            const heldFor = heldAt === 0 ? 0 : Date.now() - heldAt;
            heldAt = 0;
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
              props.onClose();
            }
          }}
        >
          <div class="bot-status-stage">
            <div class="bot-status-tracks">
              {/* Rows are keyed by position: a rebuilt story (same ids, new objects)
                  must not remount them, or the active bar's fill animation restarts
                  while the item timer keeps counting. Only an id change at the
                  active position restarts the fill, as React's key did. */}
              <Index each={props.items}>
                {(track, trackIndex) => (
                  <span class="bot-status-track">
                    <Switch>
                      <Match when={trackIndex < safeIndex()}>
                        <span class="bot-status-fill" data-done="true" />
                      </Match>
                      <Match when={trackIndex === safeIndex()}>
                        <Keyed by={() => track().id}>
                          {() => (
                            <span
                              class="bot-status-fill"
                              data-active="true"
                              data-paused={paused() || undefined}
                              data-static={reducedMotion() || undefined}
                            />
                          )}
                        </Keyed>
                      </Match>
                    </Switch>
                  </span>
                )}
              </Index>
            </div>
            <header class="bot-status-head">
              <span class="bot-status-dp">
                <img src={botArt(props.bot)} alt="" />
              </span>
              <strong>{props.bot.name}</strong>
              <Show when={replyItem(item())}>
                {(reply) => (
                  <time datetime={reply().createdAt}>{formatStoryTime(reply().createdAt)}</time>
                )}
              </Show>
              <button
                ref={closeButton}
                type="button"
                class="bot-status-close"
                aria-label="Close status"
                onClick={() => props.onClose()}
              >
                ×
              </button>
            </header>
            <Switch
              fallback={
                <figure class="bot-status-card bot-status-computer">
                  <span class="bot-status-screen">
                    <Show when={!screenFailed()} fallback={<ComputerGlyph />}>
                      <img
                        src={`/computers/${computerItem(item())?.botId}/screen.png`}
                        alt=""
                        onError={() => setScreenFailed(true)}
                      />
                    </Show>
                  </span>
                  <figcaption>{COMPUTER_STATE_LABELS.running}</figcaption>
                </figure>
              }
            >
              <Match when={moodItem(item())}>
                {(mood) => (
                  <button
                    type="button"
                    class="bot-status-card bot-status-mood"
                    onClick={() => props.onStatus()}
                  >
                    <img class="bot-status-art" src={botArt(props.bot)} alt="" />
                    <span class="bot-status-quip">{mood().quip}</span>
                  </button>
                )}
              </Match>
              <Match when={item().kind === "working"}>
                <div class="bot-status-card">
                  <img class="bot-status-art" src={botArt(props.bot)} alt="" />
                  <p class="bot-status-working">Working…</p>
                </div>
              </Match>
              <Match when={replyItem(item())}>
                {(reply) => (
                  <div class="bot-status-card">
                    <p class="bot-status-snippet">{reply().snippet}</p>
                    <time datetime={reply().createdAt}>{formatStoryTime(reply().createdAt)}</time>
                  </div>
                )}
              </Match>
            </Switch>
          </div>
        </dialog>
      )}
    </Show>
  );
}

const moodItem = (item: StoryItem) => (item.kind === "mood" ? item : undefined);
const replyItem = (item: StoryItem) => (item.kind === "reply" ? item : undefined);
const computerItem = (item: StoryItem) => (item.kind === "computer" ? item : undefined);

function formatStoryTime(value: string): string {
  const date = new Date(value);
  const now = new Date();
  if (date.toDateString() === now.toDateString())
    return new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" }).format(date);
  return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(date);
}
