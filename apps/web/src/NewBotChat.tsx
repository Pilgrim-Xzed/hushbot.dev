import type { BotCharacter, BotTemplateId, Plan, QuestionBlock } from "@hush/contracts";
import {
  BOT_CHARACTERS,
  BOT_NAME_MAX_LENGTH,
  BOT_TEMPLATES,
  BOT_TYPE_QUESTION,
  botTypeOptions,
  findBotTemplate,
  PRODUCT_URL_MAX_LENGTH,
} from "@hush/contracts";
import { createSignal, For, onMount, Show, untrack } from "solid-js";
import { ChatMascot } from "./ChatMascot";
import { ChatWallpaper } from "./ChatWallpaper";
import { botArt, CHARACTER_LABELS, CHARACTER_TRAITS, headerName } from "./lib/bot-identity";
import type { QuestionAnswer } from "./lib/question";
import { Keyed } from "./lib/solid";
import { botsLine, subscriptionRefusal } from "./lib/subscription";
import { QuestionCard, siteAddress } from "./QuestionCard";

export type NewBot = {
  name: string;
  character: BotCharacter;
  templateId?: BotTemplateId;
  clientNonce?: string;
  /** Initial owner request; stripped before saving the bot. */
  cmoSetup?: { product: string; source: "website" | "description"; mode: "review" | "autopilot" };
};

type NewBotChatProps = {
  /** The team's active plan, or null: a bot needs one. */
  plan: Plan | null;
  /** The look it starts with; the owner can pick another before creating it. */
  character: BotCharacter;
  /** Saves the bot and opens its chat; rejects when the bot could not be saved. */
  onCreate: (bot: NewBot) => Promise<void>;
  onPlans: () => void;
};

/** What a bot is asked before it exists: one row per template, then a bot without one. */
const TYPE_QUESTION: QuestionBlock = {
  kind: "question",
  id: "bot-type",
  question: BOT_TYPE_QUESTION,
  options: botTypeOptions(),
};

/**
 * Identity, then what kind of bot: the type question is asked under the
 * identity card as the bot's first message would be, and its pick is kept
 * here until Create. Nothing is saved before that.
 */
export function NewBotChat(props: NewBotChatProps) {
  const [character, setCharacter] = createSignal(untrack(() => props.character));
  const [name, setName] = createSignal("");
  const [product, setProduct] = createSignal("");
  const [source, setSource] = createSignal<"website" | "description">("website");
  const [mode, setMode] = createSignal<"review" | "autopilot">("review");
  const [setupError, setSetupError] = createSignal<string>();
  const [customize, setCustomize] = createSignal(false);
  // The type question's pick: a template's row, or the last row for none.
  const [pick, setPick] = createSignal<number>();
  // The question rises in once; chosen again, it simply opens.
  const [entering, setEntering] = createSignal(true);
  const templateId = (): BotTemplateId | undefined => {
    const at = pick();
    return at !== undefined && at < TYPE_QUESTION.options.length - 1
      ? BOT_TEMPLATES[at]?.id
      : undefined;
  };
  const template = () => findBotTemplate(templateId() ?? "");
  /** The pick as the card shows it: answered locally, nothing stored. */
  const answer = () => {
    const at = pick();
    return at === undefined ? undefined : { selected: [at] };
  };
  // An uncertain CMO save retries the same request, even if its response was lost.
  const [attempt, setAttempt] = createSignal<NewBot>();
  const frozen = () => saving() || attempt() !== undefined;
  const [saving, setSaving] = createSignal(false);
  const [refusal, setRefusal] = createSignal<"full" | "failed">();
  // Each pick and each Create is worth a cheer.
  const [cheers, setCheers] = createSignal(0);
  // Which way the last turn went, so the next look slides in from that side.
  const [turn, setTurn] = createSignal(0);
  let nameInput!: HTMLInputElement;
  let productInput: HTMLInputElement | HTMLTextAreaElement | undefined;

  const pickLook = (next: BotCharacter, direction: number) => {
    setTurn(direction);
    setCharacter(next);
  };
  const step = (direction: 1 | -1) => {
    const at = BOT_CHARACTERS.indexOf(character());
    const count = BOT_CHARACTERS.length;
    pickLook(BOT_CHARACTERS[(at + direction + count) % count] ?? character(), direction);
  };

  onMount(() => nameInput.focus({ preventScroll: true }));

  /** A type pick stays on this screen: nothing is saved until Create. */
  const chooseType = async (answer: QuestionAnswer) => {
    const at = answer.selected[0];
    if (at === undefined) return false;
    setPick(at);
    setEntering(false);
    setCheers((count) => count + 1);
    return true;
  };

  const create = async () => {
    if (saving()) return;
    if (props.plan === null) {
      props.onPlans();
      return;
    }
    setSetupError(undefined);
    const productValue = source() === "website" ? siteAddress(product()) : product().trim();
    if (templateId() === "cmo" && !attempt() && !productValue) {
      setSetupError(
        source() === "website"
          ? "Use a public website address, or describe your product."
          : "Tell me what your product does.",
      );
      productInput?.focus();
      return;
    }
    setRefusal(undefined);
    setSaving(true);
    setCheers((count) => count + 1);
    try {
      const identity = attempt() ?? {
        name: name().trim() || template()?.defaultName || CHARACTER_LABELS[character()],
        character: character(),
        ...(templateId() ? { templateId: templateId(), clientNonce: crypto.randomUUID() } : {}),
        ...(templateId() === "cmo" && productValue
          ? { cmoSetup: { product: productValue, source: source(), mode: mode() } }
          : {}),
      };
      if (identity.templateId) setAttempt(identity);
      await props.onCreate(identity);
      setAttempt(undefined);
    } catch (error) {
      // A full plan is a reason to see the plans; anything else, a reason to try again.
      setRefusal(subscriptionRefusal(error) === "bot_limit" ? "full" : "failed");
      if (subscriptionRefusal(error)) setAttempt(undefined);
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <header class="topbar">
        <div class="agent-heading">
          <img src={botArt({ character: character() })} alt="" />
          <span class="agent-heading-copy">
            <h2 aria-label={name().trim() || "New bot"}>
              {name().trim() ? headerName(name().trim()) : "New bot"}
            </h2>
          </span>
        </div>
      </header>
      <main class="stage workspace-stage">
        <ChatWallpaper />
        <div class="stage-main new-bot-main">
          <form
            class="new-bot-intro"
            aria-label="New bot"
            onSubmit={(event) => {
              event.preventDefault();
              void create();
            }}
          >
            {/* The bot's first question, as its message row; the card above is its face. */}
            <div class="msg msg-bot new-bot-type">
              <div class="msg-body">
                <QuestionCard
                  block={TYPE_QUESTION}
                  state="open"
                  entering={entering()}
                  ownWords={false}
                  disabled={frozen()}
                  answer={answer()}
                  onAnswer={chooseType}
                  onReopen={() => setPick(undefined)}
                />
              </div>
            </div>
            <Show when={templateId() === "cmo"}>
              <section class="new-cmo-setup" aria-label="Your product">
                <h3>What are we marketing?</h3>
                <Show
                  when={source() === "website"}
                  fallback={
                    <textarea
                      ref={(element) => {
                        productInput = element;
                      }}
                      aria-label="Product description"
                      placeholder="What it does, and who it helps"
                      maxlength={3000}
                      disabled={frozen()}
                      value={product()}
                      onInput={(event) => setProduct(event.currentTarget.value)}
                    />
                  }
                >
                  <input
                    ref={(element) => {
                      productInput = element;
                    }}
                    aria-label="Product website"
                    placeholder="yourproduct.com"
                    type="text"
                    inputmode="url"
                    autocomplete="url"
                    maxlength={PRODUCT_URL_MAX_LENGTH}
                    disabled={frozen()}
                    value={product()}
                    onInput={(event) => setProduct(event.currentTarget.value)}
                  />
                </Show>
                <button
                  type="button"
                  class="text-btn"
                  disabled={frozen()}
                  onClick={() => {
                    setSource(source() === "website" ? "description" : "website");
                    setProduct("");
                    setSetupError(undefined);
                    productInput?.focus();
                  }}
                >
                  {source() === "website" ? "I'll describe it instead" : "Use a website"}
                </button>
                <fieldset class="new-cmo-mode" disabled={frozen()}>
                  <legend>How should we work?</legend>
                  <label>
                    <input
                      type="radio"
                      name="cmo-mode"
                      value="review"
                      checked={mode() === "review"}
                      onChange={() => setMode("review")}
                    />
                    <span>
                      <strong>Prepare for review</strong>
                      <small>Ongoing research and drafts. You choose what goes out.</small>
                    </span>
                  </label>
                  <label>
                    <input
                      type="radio"
                      name="cmo-mode"
                      value="autopilot"
                      checked={mode() === "autopilot"}
                      onChange={() => setMode("autopilot")}
                    />
                    <span>
                      <strong>Autopilot</strong>
                      <small>
                        Set up ongoing work. Confirm accounts and limits before publishing.
                      </small>
                    </span>
                  </label>
                </fieldset>
                <Show when={setupError()}>
                  {(error) => (
                    <p class="new-bot-limit" role="alert">
                      {error()}
                    </p>
                  )}
                </Show>
                <button
                  type="button"
                  class="text-btn new-cmo-customize"
                  aria-expanded={customize()}
                  onClick={() => setCustomize((value) => !value)}
                >
                  Customize bot
                </button>
              </section>
            </Show>
            <div class="new-bot-identity" hidden={templateId() === "cmo" && !customize()}>
              <div class="new-bot-stage">
                <button
                  type="button"
                  class="new-bot-turn"
                  aria-label="Previous look"
                  disabled={frozen()}
                  data-motion="back"
                  onClick={() => step(-1)}
                >
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="m15 6-6 6 6 6" />
                  </svg>
                </button>
                {/* A new look remounts the figure, sliding it in from the side it came from. */}
                <Keyed by={character}>
                  {(look) => (
                    <div class="new-bot-figure" style={{ "--turn": untrack(turn) }}>
                      <ChatMascot
                        art={botArt({ character: look })}
                        heard={name()}
                        cheer={`${cheers()}`}
                      />
                    </div>
                  )}
                </Keyed>
                <button
                  type="button"
                  class="new-bot-turn"
                  aria-label="Next look"
                  disabled={frozen()}
                  data-motion="forward"
                  onClick={() => step(1)}
                >
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="m9 6 6 6-6 6" />
                  </svg>
                </button>
              </div>
              <input
                ref={nameInput}
                class="new-bot-name"
                aria-label="Bot name"
                placeholder={template()?.defaultName ?? "Name your bot"}
                disabled={frozen()}
                maxlength={BOT_NAME_MAX_LENGTH}
                autocomplete="off"
                spellcheck={false}
                value={name()}
                onInput={(event) => setName(event.currentTarget.value)}
              />
              <p class="new-bot-who" aria-live="polite">
                <span>{CHARACTER_LABELS[character()]}</span> · {CHARACTER_TRAITS[character()]}
              </p>
              <fieldset class="new-bot-looks">
                <legend>Look</legend>
                <For each={BOT_CHARACTERS}>
                  {(option, index) => (
                    <input
                      type="radio"
                      class="new-bot-dot"
                      name="new-bot-look"
                      value={option}
                      aria-label={CHARACTER_LABELS[option]}
                      title={CHARACTER_LABELS[option]}
                      checked={character() === option}
                      disabled={frozen()}
                      onChange={() =>
                        pickLook(option, Math.sign(index() - BOT_CHARACTERS.indexOf(character())))
                      }
                    />
                  )}
                </For>
              </fieldset>
            </div>
            <button type="submit" class="btn new-bot-create" disabled={saving()}>
              Create
            </button>
            <Show when={refusal() === "full" ? props.plan : null}>
              {(plan) => (
                <p class="new-bot-limit" role="alert">
                  Your plan holds {botsLine(plan())}.
                  <button type="button" class="text-btn" onClick={() => props.onPlans()}>
                    See plans
                  </button>
                </p>
              )}
            </Show>
            <Show when={refusal() === "failed"}>
              <p class="new-bot-limit" role="alert">
                Couldn’t create. Try again.
              </p>
            </Show>
          </form>
        </div>
      </main>
    </>
  );
}
