import type { BotCharacter, Plan } from "@hush/contracts";
import { BOT_CHARACTERS, BOT_NAME_MAX_LENGTH } from "@hush/contracts";
import { createSignal, For, onMount, Show, untrack } from "solid-js";
import { ChatMascot } from "./ChatMascot";
import { ChatWallpaper } from "./ChatWallpaper";
import { botArt, CHARACTER_LABELS, CHARACTER_TRAITS } from "./lib/bot-identity";
import { Keyed } from "./lib/solid";
import { botsLine, subscriptionRefusal } from "./lib/subscription";

export type NewBot = { name: string; character: BotCharacter };

type NewBotChatProps = {
  /** The team's active plan, or null: a bot needs one. */
  plan: Plan | null;
  /** The look it starts with; the owner can pick another before creating it. */
  character: BotCharacter;
  /** Saves the bot and opens its chat; rejects when the bot could not be saved. */
  onCreate: (bot: NewBot) => Promise<void>;
  onPlans: () => void;
};

/**
 * A bot that does not exist yet: who it will be, and nothing else. Create
 * saves it with the typed name, or its look's, and its chat opens on its
 * introduction.
 */
export function NewBotChat(props: NewBotChatProps) {
  const [character, setCharacter] = createSignal(untrack(() => props.character));
  const [name, setName] = createSignal("");
  const [saving, setSaving] = createSignal(false);
  const [refusal, setRefusal] = createSignal<"full" | "failed">();
  // Each Create is worth a cheer.
  const [cheers, setCheers] = createSignal(0);
  // Which way the last turn went, so the next look slides in from that side.
  const [turn, setTurn] = createSignal(0);
  let nameInput!: HTMLInputElement;

  const pick = (next: BotCharacter, direction: number) => {
    setTurn(direction);
    setCharacter(next);
  };
  const step = (direction: 1 | -1) => {
    const at = BOT_CHARACTERS.indexOf(character());
    const count = BOT_CHARACTERS.length;
    pick(BOT_CHARACTERS[(at + direction + count) % count] ?? character(), direction);
  };

  onMount(() => nameInput.focus({ preventScroll: true }));

  const create = async () => {
    if (saving()) return;
    if (props.plan === null) {
      props.onPlans();
      return;
    }
    setRefusal(undefined);
    setSaving(true);
    setCheers((count) => count + 1);
    try {
      await props.onCreate({
        name: name().trim() || CHARACTER_LABELS[character()],
        character: character(),
      });
    } catch (error) {
      // A full plan is a reason to see the plans; anything else, a reason to try again.
      setRefusal(subscriptionRefusal(error) === "bot_limit" ? "full" : "failed");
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
            <h2>{name().trim() || "New bot"}</h2>
          </span>
        </div>
      </header>
      <main class="stage workspace-stage">
        <ChatWallpaper />
        <div class="stage-main">
          <form
            class="new-bot-intro"
            aria-label="New bot"
            onSubmit={(event) => {
              event.preventDefault();
              void create();
            }}
          >
            <div class="new-bot-stage">
              <button
                type="button"
                class="new-bot-turn"
                aria-label="Previous look"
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
              placeholder="Name your bot"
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
                    onChange={() =>
                      pick(option, Math.sign(index() - BOT_CHARACTERS.indexOf(character())))
                    }
                  />
                )}
              </For>
            </fieldset>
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
