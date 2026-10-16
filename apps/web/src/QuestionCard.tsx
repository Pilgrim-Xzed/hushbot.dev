import type { QuestionBlock } from "@hush/contracts";
import {
  answerText,
  MESSAGE_TEXT_MAX_LENGTH,
  normalizeProductUrl,
  PRODUCT_URL_MAX_LENGTH,
} from "@hush/contracts";
import type { JSX } from "solid-js";
import { createEffect, createSignal, createUniqueId, Index, on, Show } from "solid-js";
import { SendUnsettledError } from "./lib/pending-sends";
import type { QuestionAnswer, QuestionState } from "./lib/question";
import { createEventListener } from "./lib/solid";

/** What a website field says when its words are not a public address. */
const SITE_ANSWER_MESSAGE = "Use a public website address.";

/**
 * Words the owner gave as a website, as the canonical address the chat
 * stores, or null when they are not one. An address is a single word: the
 * URL parser would take "acme.example/ a CRM" as a page of that site and quietly
 * join "acme.example" and "crm" across a line break, so words with whitespace
 * inside are never an address.
 */
export function siteAddress(words: string): string | null {
  const text = words.trim();
  return /\s/.test(text) ? null : normalizeProductUrl(text);
}

/**
 * An answer refused for a reason the owner can act on: the card shows its
 * message in place of the generic failure line and keeps the words.
 */
export class QuestionAnswerError extends Error {
  constructor(message: string = SITE_ANSWER_MESSAGE) {
    super(message);
    this.name = "QuestionAnswerError";
  }
}

const SEND_FAILED = "Couldn’t send. Try again.";

type QuestionCardProps = {
  block: QuestionBlock;
  state: QuestionState;
  /** The owner's message that answered it in their own words, kept in the card once answered. */
  reply?: string;
  /**
   * Sends the answer. True: it is on its way, and the card holds it until its
   * state moves on. False: nothing was sent and the caller already said why,
   * so the card simply restores. Rejecting restores it with an error.
   */
  onAnswer: (answer: QuestionAnswer) => Promise<boolean>;
  /** Shown open but not answerable yet, such as while the bot finishes the reply that asks. */
  disabled?: boolean;
  /** It is arriving now, asked live or with an introduction: it rises in. History sits still. */
  entering?: boolean;
  /** The last row takes an answer in the owner's own words; false leaves the options alone. */
  ownWords?: boolean;
  /**
   * A pick the caller keeps rather than the server: the card shows it
   * answered, that pick latched and the rest folded, until it is cleared.
   */
  answer?: { selected: number[] };
  /** A click on the kept row of a locally answered card asks to choose again. */
  onReopen?: () => void;
};

/** Keys typed into a field are words, never shortcuts. */
function typing(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLInputElement ||
    (target instanceof HTMLElement && target.isContentEditable)
  );
}

/**
 * A question the bot put to its owner, under its words as part of the same
 * message. Open, one pick answers it (several, then Send, when it takes more
 * than one), and its last row takes an answer or request in the owner's own
 * words. A question with a field puts that field first instead: a website
 * address goes out as the answer. Answered, the rest folds away and the
 * answer stays in place.
 */
export function QuestionCard(props: QuestionCardProps) {
  const id = createUniqueId();
  const questionId = `${id}-question`;
  const errorId = `${id}-error`;
  let card!: HTMLDivElement;
  const rows: HTMLButtonElement[] = [];
  const [picked, setPicked] = createSignal<readonly number[]>([]);
  const [draft, setDraft] = createSignal("");
  const [phase, setPhase] = createSignal<"idle" | "sending" | "sent">("idle");
  // What went out in the owner's own words, until their message arrives to say it.
  const [sentWords, setSentWords] = createSignal("");
  // Why the last send did not go, until the next try.
  const [failed, setFailed] = createSignal("");
  // The one option in the tab order; arrows move it.
  const [current, setCurrent] = createSignal(0);
  // The row whose key is held down from the keyboard, as a press holds it under the pointer.
  const [pressed, setPressed] = createSignal<number>();
  const multiple = () => props.block.multiple === true;
  const field = () => props.block.field;
  // A pick kept by the caller answers the card as a stored one would.
  const state = (): QuestionState => (props.answer ? "answered" : props.state);
  const open = () => state() === "open";
  const locked = () => !open() || props.disabled === true || phase() !== "idle";
  const count = () => props.block.options.length;
  const selected = () => props.answer?.selected ?? props.block.answer?.selected ?? [];
  // The field takes the owner's words where the last row would.
  const ownRow = () => props.ownWords !== false && field() === undefined;
  // Answered in the owner's own words: those words stay where they were typed.
  const ownWords = () =>
    state() === "answered" && selected().length === 0 ? (props.reply || sentWords()).trim() : "";
  const kept = (index: number) => state() === "answered" && selected().includes(index);
  const bare = () => !open() && selected().length === 0 && !ownWords();
  // A pick the caller keeps can be taken back from its row.
  const reopenable = () =>
    props.answer !== undefined && props.onReopen !== undefined && props.disabled !== true;
  const words = () => draft().trim();
  // Picks share the message with the owner's words, so the words leave room
  // for every label they could go out with, and the line between. A field's
  // words are the whole message.
  const wordsMax = () =>
    field()
      ? PRODUCT_URL_MAX_LENGTH
      : MESSAGE_TEXT_MAX_LENGTH -
        1 -
        (multiple()
          ? answerText(
              props.block,
              props.block.options.map((_, index) => index),
            ).length
          : Math.max(...props.block.options.map((option) => option.label.length)));
  const canSend = () => !locked() && (words().length > 0 || (multiple() && picked().length > 0));
  const sendingWords = () => phase() !== "idle" && sentWords() !== "";
  // The field's row comes first; the options follow it.
  const rowOffset = () => (field() ? 1 : 0);

  createEffect(
    on(
      open,
      (isOpen) => {
        if (isOpen) {
          // Open again, it starts over.
          setPhase("idle");
          setPicked([]);
          setDraft("");
          setSentWords("");
          setFailed("");
          return;
        }
        // The rest folds away; focus stays with the card rather than falling to
        // the page, or on the kept row of a pick the caller holds: it is still
        // there, and still the way back.
        const focused = document.activeElement;
        if (!card.contains(focused)) return;
        if (reopenable() && rows.some((row, index) => row === focused && kept(index))) return;
        card.focus({ preventScroll: true });
      },
      { defer: true },
    ),
  );

  const restore = () => {
    setPhase("idle");
    setSentWords("");
    if (!multiple()) setPicked([]);
  };

  const submit = async (answer: QuestionAnswer) => {
    const text = answer.text?.trim() ?? "";
    if (locked() || (answer.selected.length === 0 && !text)) return;
    setPicked(answer.selected);
    setSentWords(answer.selected.length === 0 ? text : "");
    setFailed("");
    setPhase("sending");
    try {
      const sent = await props.onAnswer(
        text ? { selected: [...answer.selected], text } : { selected: [...answer.selected] },
      );
      if (sent) setPhase("sent");
      else restore();
    } catch (error) {
      restore();
      // The words wait in the composer's pending send, which says so and retries.
      if (error instanceof SendUnsettledError) return;
      setFailed(error instanceof QuestionAnswerError ? error.message : SEND_FAILED);
    }
  };

  /** The field's words, with the picks when the question takes several. */
  const send = () => {
    if (!canSend()) return;
    if (field()?.kind === "url") {
      // The address goes out in its canonical form, which the field then shows.
      const url = siteAddress(draft());
      if (url === null) {
        setFailed(SITE_ANSWER_MESSAGE);
        return;
      }
      setDraft(url);
      void submit({ selected: [], text: url });
      return;
    }
    void submit({ selected: multiple() ? [...picked()] : [], text: draft() });
  };

  const choose = (index: number) => {
    if (locked() || index < 0 || index >= count()) return;
    setCurrent(index);
    if (!multiple()) {
      // Words already in the field go with the pick, never lost under it. A
      // website field's words are an address, not words: the pick goes alone.
      void submit(
        words() && !field() ? { selected: [index], text: draft() } : { selected: [index] },
      );
      return;
    }
    setFailed("");
    setPicked((chosen) =>
      chosen.includes(index)
        ? chosen.filter((other) => other !== index)
        : [...chosen, index].sort((a, b) => a - b),
    );
  };

  /** A row's press: its pick, or, on the kept row of a pick the caller holds, the way back. */
  const activate = (index: number) => {
    if (reopenable() && kept(index)) {
      props.onReopen?.();
      return;
    }
    choose(index);
  };

  const focusRow = (index: number) => {
    const next = (index + count()) % count();
    setCurrent(next);
    rows[next]?.focus();
  };

  const onRowKey = (event: KeyboardEvent, index: number) => {
    switch (event.key) {
      case "ArrowDown":
      case "ArrowRight":
        focusRow(index + 1);
        break;
      case "ArrowUp":
      case "ArrowLeft":
        focusRow(index - 1);
        break;
      case "Home":
        focusRow(0);
        break;
      case "End":
        focusRow(count() - 1);
        break;
      case "Enter":
      case " ":
        // With Cmd or Ctrl, Enter sends; the card hears it.
        if (event.metaKey || event.ctrlKey) return;
        setPressed(index);
        activate(index);
        break;
      default:
        return;
    }
    event.preventDefault();
  };

  const onFieldKey = (event: KeyboardEvent) => {
    // WebKit ends a composition with an Enter that is no longer composing, but says 229.
    if (event.key !== "Enter" || event.shiftKey || event.isComposing || event.keyCode === 229) {
      return;
    }
    event.preventDefault();
    send();
  };

  // Heard anywhere in the card but its field: a digit picks its option, Cmd/Ctrl+Enter sends several.
  createEventListener(
    () => card,
    "keydown",
    (event) => {
      if (typing(event.target)) return;
      if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
        if (!multiple()) return;
        event.preventDefault();
        send();
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey || event.isComposing) return;
      if (!/^[1-9]$/.test(event.key)) return;
      const index = Number(event.key) - 1;
      if (!open() || index >= count()) return;
      event.preventDefault();
      if (!locked()) rows[index]?.focus();
      setPressed(index);
      choose(index);
    },
  );
  // The key comes back up as the key that pressed it does, or as focus leaves.
  createEventListener(
    () => card,
    "keyup",
    () => setPressed(undefined),
  );
  createEventListener(
    () => card,
    "focusout",
    () => setPressed(undefined),
  );

  return (
    <div
      ref={card}
      class="question-card"
      data-state={state()}
      data-entering={props.entering || undefined}
      data-bare={bare() || undefined}
      // Focus lands here when the rest folds away under it.
      tabindex={-1}
    >
      <p class="question-text" id={questionId}>
        {props.block.question}
      </p>
      <div class="question-group" aria-hidden={bare() || undefined} bool:inert={bare()}>
        <Show when={field()}>
          {(given) => (
            <div
              class="question-row question-field"
              data-folded={(!open() && !ownWords()) || undefined}
              aria-hidden={(!open() && !ownWords()) || undefined}
              bool:inert={!open() && !ownWords()}
              style={{ "--row": 0 }}
            >
              <div
                class="question-own-clip"
                data-dim={(phase() !== "idle" && !sendingWords()) || undefined}
              >
                <div class="question-row-body">
                  <label class="question-own-label">
                    <Keycap picked={sendingWords() || ownWords() !== ""}>
                      <LinkGlyph />
                    </Keycap>
                    <input
                      class="question-field-input"
                      type="text"
                      inputmode="url"
                      aria-labelledby={questionId}
                      placeholder={given().placeholder}
                      maxlength={wordsMax()}
                      autocomplete="off"
                      spellcheck={false}
                      value={draft()}
                      disabled={props.disabled}
                      readOnly={phase() !== "idle"}
                      aria-disabled={locked() || undefined}
                      // The address was refused: the field says so to assistive tech as well.
                      aria-invalid={failed() === SITE_ANSWER_MESSAGE || undefined}
                      aria-describedby={failed() ? errorId : undefined}
                      hidden={!open()}
                      onInput={(event) => {
                        setDraft(event.currentTarget.value);
                        setFailed("");
                      }}
                      onKeyDown={onFieldKey}
                    />
                    <span class="question-own-words" hidden={open()}>
                      {ownWords()}
                    </span>
                  </label>
                  <button
                    type="button"
                    class="question-own-send"
                    aria-label="Send answer"
                    aria-disabled={!canSend() || undefined}
                    data-motion="lift"
                    hidden={!open() || !words()}
                    onClick={send}
                  >
                    <svg viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M12 19V5m-6 6 6-6 6 6" />
                    </svg>
                  </button>
                </div>
              </div>
            </div>
          )}
        </Show>
        {/* biome-ignore lint/a11y/useAriaPropsSupportedByRole: the role is radiogroup or group, and both are named by the question. */}
        <div
          class="question-options"
          role={multiple() ? "group" : "radiogroup"}
          aria-labelledby={questionId}
          aria-hidden={(!open() && selected().length === 0) || undefined}
        >
          <Index each={props.block.options}>
            {(option, index) => {
              const chosen = () => (open() ? picked().includes(index) : kept(index));
              const folded = () => !open() && !kept(index);
              // The kept row of a pick the caller holds stays live: it is the way back.
              const live = () => reopenable() && kept(index);
              const labelId = `${id}-label-${index}`;
              const suggestedId = `${id}-suggested-${index}`;
              const descriptionId = `${id}-description-${index}`;
              const suggested = () => props.block.recommended === index;
              return (
                <div
                  class="question-row"
                  data-folded={folded() || undefined}
                  aria-hidden={folded() || undefined}
                  bool:inert={folded()}
                  style={{ "--row": index + rowOffset() }}
                >
                  {/* biome-ignore lint/a11y/useAriaPropsSupportedByRole: the role is radio or checkbox, and both are checked or not. */}
                  <button
                    ref={(element) => {
                      rows[index] = element;
                    }}
                    type="button"
                    class="question-option"
                    role={multiple() ? "checkbox" : "radio"}
                    aria-checked={chosen()}
                    aria-disabled={(locked() && !live()) || undefined}
                    aria-labelledby={labelId}
                    aria-describedby={
                      [suggested() ? suggestedId : "", option().description ? descriptionId : ""]
                        .filter(Boolean)
                        .join(" ") || undefined
                    }
                    aria-keyshortcuts={String(index + 1)}
                    tabindex={(open() && index === current()) || live() ? 0 : -1}
                    data-dim={(phase() !== "idle" && !chosen()) || undefined}
                    data-pressed={pressed() === index || undefined}
                    onFocus={() => setCurrent(index)}
                    onClick={() => activate(index)}
                    onKeyDown={(event) => onRowKey(event, index)}
                  >
                    <span class="question-row-body">
                      <Keycap picked={chosen()}>{index + 1}</Keycap>
                      <span class="question-copy">
                        <span class="question-heading">
                          <span class="question-label" id={labelId}>
                            {option().label}
                          </span>
                          <Show when={suggested()}>
                            <span class="question-suggested" id={suggestedId}>
                              Suggested
                            </span>
                          </Show>
                        </span>
                        <Show when={option().description}>
                          {(description) => (
                            <span class="question-description" id={descriptionId}>
                              {description()}
                            </span>
                          )}
                        </Show>
                      </span>
                    </span>
                  </button>
                </div>
              );
            }}
          </Index>
        </div>
        <Show when={ownRow()}>
          <div
            class="question-row question-own"
            data-folded={(!open() && !ownWords()) || undefined}
            aria-hidden={(!open() && !ownWords()) || undefined}
            bool:inert={!open() && !ownWords()}
            style={{ "--row": count() }}
          >
            {/* Its parts stay mounted as it folds, so focus inside is never dropped on the page. */}
            <div
              class="question-own-clip"
              data-dim={(phase() !== "idle" && !sendingWords()) || undefined}
            >
              <div class="question-row-body">
                <label class="question-own-label">
                  <Keycap picked={sendingWords() || ownWords() !== ""}>
                    <PenGlyph />
                  </Keycap>
                  <span class="question-own-field" data-replica={draft()} hidden={!open()}>
                    <textarea
                      rows={1}
                      aria-label="Your own answer or request"
                      placeholder="Your own answer or request…"
                      maxlength={wordsMax()}
                      value={draft()}
                      disabled={props.disabled}
                      readOnly={phase() !== "idle"}
                      aria-disabled={locked() || undefined}
                      aria-describedby={failed() ? errorId : undefined}
                      onInput={(event) => {
                        setDraft(event.currentTarget.value);
                        setFailed("");
                      }}
                      onKeyDown={onFieldKey}
                    />
                  </span>
                  <span class="question-own-words" hidden={open()}>
                    {ownWords()}
                  </span>
                </label>
                <button
                  type="button"
                  class="question-own-send"
                  aria-label="Send answer"
                  aria-disabled={!canSend() || undefined}
                  data-motion="lift"
                  hidden={!open() || !(words() || (multiple() && picked().length > 0))}
                  onClick={send}
                >
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M12 19V5m-6 6 6-6 6 6" />
                  </svg>
                </button>
              </div>
            </div>
          </div>
        </Show>
      </div>
      <Show when={open() && failed()}>
        <p class="question-error" id={errorId} role="alert">
          {failed()}
        </p>
      </Show>
    </div>
  );
}

/** The key that picks a row: it lifts under the pointer, presses, and latches down with a check. */
function Keycap(props: { picked: boolean; children: JSX.Element }) {
  return (
    <span class="question-key" data-picked={props.picked || undefined} aria-hidden="true">
      <span class="question-key-glyph">{props.children}</span>
      <svg class="question-key-check" viewBox="0 0 16 16" aria-hidden="true">
        <path d="m3.5 8.5 3 3 6-7" pathLength="1" />
      </svg>
    </span>
  );
}

function PenGlyph() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M10.5 3.5 12.5 5.5M3 13l.5-2.5 7.25-7.25a1.4 1.4 0 0 1 2 2L5.5 12.5Z" />
    </svg>
  );
}

/** A website: two links of a chain, for the field that takes an address. */
function LinkGlyph() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="m9.5 6.5-3 3M8.75 4.25 10 3a2.3 2.3 0 0 1 3.25 3.25L12 7.5M7.25 11.75 6 13a2.3 2.3 0 0 1-3.25-3.25L4 8.5" />
    </svg>
  );
}
