import type { BotCharacter, Plan } from "@hush/contracts";
import { BOT_CHARACTERS, BOT_NAME_MAX_LENGTH } from "@hush/contracts";
import { createSignal, For, onMount, Show, untrack } from "solid-js";
import { ChatStarters, focusComposer } from "./ChatStarters";
import { ChatWallpaper } from "./ChatWallpaper";
import { botArt, CHARACTER_LABELS } from "./lib/bot-identity";
import { nameFromMessage } from "./lib/bot-name";
import { botsLine, subscriptionRefusal } from "./lib/subscription";
import { MessageComposer } from "./MessageComposer";

export type NewBotStart = { name: string; character: BotCharacter; text: string };

type NewBotChatProps = {
  /** The team's active plan, or null: the first message needs one. */
  plan: Plan | null;
  modelConnected: boolean;
  /** The look it starts with; the owner can pick another before the first message. */
  character: BotCharacter;
  /** Saves the bot and sends its first message; rejects when the bot could not be saved. */
  onStart: (start: NewBotStart) => Promise<void>;
  onPlans: () => void;
};

/**
 * A chat for a bot that does not exist yet. Nothing is saved until the first
 * message: then the bot takes the typed name, or its first message's opening words.
 */
export function NewBotChat(props: NewBotChatProps) {
  const [character, setCharacter] = createSignal(untrack(() => props.character));
  const [name, setName] = createSignal("");
  const [text, setText] = createSignal("");
  const [full, setFull] = createSignal(false);
  let nameInput!: HTMLInputElement;

  onMount(() => nameInput.focus({ preventScroll: true }));

  const send = async () => {
    const message = text().trim();
    if (!message) return;
    setFull(false);
    try {
      await props.onStart({
        name: name().trim() || nameFromMessage(message),
        character: character(),
        text: message,
      });
    } catch (error) {
      // A full plan is answered here; anything else is the composer's to report.
      if (subscriptionRefusal(error) === "bot_limit") setFull(true);
      else throw error;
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
          <section class="new-bot-intro" aria-label="New bot">
            <img
              class="new-bot-portrait"
              src={botArt({ character: character() })}
              alt=""
              draggable={false}
            />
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
              onKeyDown={(event) => {
                if (event.key !== "Enter" || event.isComposing) return;
                event.preventDefault();
                focusComposer();
              }}
            />
            <fieldset class="new-bot-looks">
              <legend>Look</legend>
              <For each={BOT_CHARACTERS}>
                {(option) => (
                  <label class="new-bot-look" title={CHARACTER_LABELS[option]}>
                    <input
                      type="radio"
                      name="new-bot-look"
                      value={option}
                      aria-label={CHARACTER_LABELS[option]}
                      checked={character() === option}
                      onChange={() => setCharacter(option)}
                    />
                    <img src={botArt({ character: option })} alt="" draggable={false} />
                  </label>
                )}
              </For>
            </fieldset>
          </section>
        </div>
        <div class="chat-compose-dock">
          <Show when={full() ? props.plan : null}>
            {(plan) => (
              <p class="new-bot-limit" role="alert">
                Your plan holds {botsLine(plan())}.
                <button type="button" class="text-btn" onClick={() => props.onPlans()}>
                  See plans
                </button>
              </p>
            )}
          </Show>
          <ChatStarters
            onPick={(starter) => {
              if (!text().trim()) setText(starter);
            }}
          />
          <MessageComposer
            botName={name().trim() || "your new bot"}
            value={text()}
            onChange={setText}
            modelConnected={props.modelConnected}
            running={false}
            locked={props.plan === null}
            onPlans={() => props.onPlans()}
            onSend={send}
            onStop={() => {}}
          />
        </div>
      </main>
    </>
  );
}
