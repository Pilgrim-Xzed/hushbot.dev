import type { BotCharacter, BotComputerType, CreateBotInput, Plan } from "@hush/contracts";
import {
  BOT_CHARACTERS,
  BOT_COMPUTER_TYPES,
  BOT_DESCRIPTION_MAX_LENGTH,
  BOT_NAME_MAX_LENGTH,
  computerAllowed,
  DEFAULT_BOT_CHARACTER,
  lowestPlanWith,
} from "@hush/contracts";
import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  Match,
  mergeProps,
  on,
  onMount,
  Show,
  Switch,
} from "solid-js";
import { EntranceArrow } from "../AuthEntrance";
import { ComputerPicker } from "../ComputerPicker";
import type { CloudBackend, ContainerBackend } from "../lib/bot-identity";
import { botArt, CHARACTER_LABELS, COMPUTER_LABELS } from "../lib/bot-identity";
import { botsLine, subscriptionRefusal } from "../lib/subscription";
import { SetupChrome } from "../SetupChrome";

type CreateBotProps = {
  /** The provider behind Cloud on this server; "none" until the system status loads. */
  cloud: CloudBackend;
  /** The runtime behind Local container on this server; "none" until the system status loads. */
  container: ContainerBackend;
  /** The team's active plan, or null: computer types it doesn't allow are disabled. */
  plan?: Plan | null;
  onCreate: (input: CreateBotInput) => Promise<void>;
  onCancel: () => void;
  onPlans?: () => void;
  /** Shows the account setup progress only when creating the first bot. */
  onboarding?: boolean;
};

type Failure = { reason: "error" | "bot_limit" } | { reason: "plan"; computer: BotComputerType };

export function CreateBot(rawProps: CreateBotProps) {
  const props = mergeProps({ plan: null, onboarding: false }, rawProps);
  const [character, setCharacter] = createSignal<BotCharacter>(DEFAULT_BOT_CHARACTER);
  const [chosenComputer, setComputerType] = createSignal<BotComputerType>("container");
  const [name, setName] = createSignal("");
  const [description, setDescription] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  /** A plan refusal remembers the computer it refused, so a later fallback can't hide it. */
  const [failed, setFailed] = createSignal<Failure | null>(null);
  const [optionsOpen, setOptionsOpen] = createSignal(false);
  const optionsId = createUniqueId();
  let nameInput!: HTMLInputElement;
  let computerError: HTMLParagraphElement | undefined;
  const named = () => name().trim() !== "";
  const allowed = (option: BotComputerType) => computerAllowed(props.plan, option);
  const refused = () => {
    const failure = failed();
    return failure?.reason === "plan" ? failure.computer : null;
  };
  // A choice the plan does not include falls back to the first one it does, except a choice
  // the server just refused: it stays chosen (and locked) until another is picked, so a
  // retry never submits a computer nobody chose.
  const computerType = createMemo(() =>
    allowed(chosenComputer()) || chosenComputer() === refused()
      ? chosenComputer()
      : (BOT_COMPUTER_TYPES.find(allowed) ?? chosenComputer()),
  );
  const blocked = () => !allowed(computerType());
  const pickComputer = (next: BotComputerType) => {
    setFailed(null);
    setComputerType(next);
  };

  onMount(() => {
    nameInput.focus({ preventScroll: true });
  });

  createEffect(
    on(failed, (failure) => {
      if (failure?.reason === "plan") computerError?.focus();
    }),
  );

  const submit = async (event: SubmitEvent) => {
    event.preventDefault();
    if (busy() || !named() || blocked()) return;
    setBusy(true);
    setFailed(null);
    try {
      await props.onCreate({
        name: name().trim(),
        description: description().trim(),
        character: character(),
        computerType: computerType(),
      });
    } catch (error) {
      const refusal = subscriptionRefusal(error);
      if (refusal === "no_subscription" || refusal === "expired" || refusal === "computer_type") {
        setOptionsOpen(true);
      }
      // The plan doesn't cover this computer (none, expired, or one without it): name the
      // plan that does. A retry can never pass; the way on is a plan or another computer.
      setFailed(
        refusal === "bot_limit"
          ? { reason: "bot_limit" }
          : refusal === "no_subscription" || refusal === "expired" || refusal === "computer_type"
            ? { reason: "plan", computer: computerType() }
            : { reason: "error" },
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div class="bot-setup bot-create">
      <SetupChrome
        stage={props.onboarding ? "bot" : undefined}
        onBack={() => props.onCancel()}
        busy={busy()}
      />
      <main class="bot-setup-main" aria-label="Create bot">
        <form
          class="bot-setup-form"
          data-options-open={optionsOpen() || undefined}
          onSubmit={submit}
          aria-label="Create bot"
          aria-busy={busy()}
        >
          <div class="bot-setup-intro">
            <div class="bot-setup-title">
              <h1>Create a bot.</h1>
              <p>Choose a name and character.</p>
            </div>
            <section class="bot-casting" aria-label="Bot preview">
              <div class="bot-casting-stage">
                <img
                  class="bot-casting-art"
                  src={botArt({ character: character(), computerType: computerType() })}
                  alt={`${CHARACTER_LABELS[character()]}, ${COMPUTER_LABELS[computerType()]} character preview`}
                  draggable={false}
                />
              </div>
              <span class="bot-casting-name">{name().trim() || "Your new bot"}</span>
            </section>
          </div>
          <div class="bot-setup-field">
            <label for="bot-name">Name</label>
            <input
              ref={nameInput}
              id="bot-name"
              class="input"
              placeholder="Weekend researcher"
              maxlength={BOT_NAME_MAX_LENGTH}
              autocomplete="off"
              required
              readonly={busy()}
              value={name()}
              onInput={(event) => setName(event.currentTarget.value)}
            />
          </div>
          <fieldset class="bot-character-field" disabled={busy()}>
            <legend>Character</legend>
            <div class="bot-character-options">
              <For each={BOT_CHARACTERS}>
                {(option) => (
                  <label class="bot-character-option">
                    <input
                      type="radio"
                      name="character"
                      value={option}
                      checked={character() === option}
                      onChange={() => setCharacter(option)}
                    />
                    <span class="bot-character-tile">
                      <img
                        src={botArt({ character: option, computerType: computerType() })}
                        alt=""
                      />
                      <span>{CHARACTER_LABELS[option]}</span>
                    </span>
                  </label>
                )}
              </For>
            </div>
          </fieldset>
          <button
            type="button"
            class="bot-options-toggle"
            aria-expanded={optionsOpen()}
            aria-controls={optionsId}
            disabled={busy()}
            onClick={() => setOptionsOpen((open) => !open)}
          >
            More options
            <svg viewBox="0 0 20 20" aria-hidden="true">
              <path d="m6 8 4 4 4-4" />
            </svg>
          </button>
          <div
            class="bot-options"
            id={optionsId}
            hidden={!optionsOpen()}
            bool:inert={!optionsOpen()}
          >
            <div class="bot-setup-field">
              <label for="bot-description">
                Description <span>optional</span>
              </label>
              <textarea
                id="bot-description"
                class="input"
                placeholder="What should it help you with?"
                maxlength={BOT_DESCRIPTION_MAX_LENGTH}
                rows={3}
                readonly={busy()}
                value={description()}
                onInput={(event) => setDescription(event.currentTarget.value)}
              />
            </div>
            <ComputerPicker
              value={computerType()}
              onChange={pickComputer}
              cloud={props.cloud}
              container={props.container}
              plan={props.plan}
              disabled={busy()}
            />
          </div>
          <div class="bot-setup-submit">
            <Switch>
              <Match when={failed()?.reason === "bot_limit" && props.plan}>
                {(plan) => (
                  <p class="entrance-error bot-setup-limit" role="alert">
                    Your plan holds {botsLine(plan())}.
                    <Show when={props.onPlans}>
                      <button type="button" class="text-btn" onClick={() => props.onPlans?.()}>
                        See plans
                      </button>
                    </Show>
                  </p>
                )}
              </Match>
              <Match when={refused()}>
                {(computer) => (
                  <p
                    class="entrance-error bot-setup-limit"
                    role="alert"
                    ref={computerError}
                    tabindex={-1}
                  >
                    {COMPUTER_LABELS[computer()]} is included with {lowestPlanWith(computer()).name}
                    .
                    <Show when={props.onPlans}>
                      <button type="button" class="text-btn" onClick={() => props.onPlans?.()}>
                        See plans
                      </button>
                    </Show>
                  </p>
                )}
              </Match>
              <Match when={failed()}>
                <p class="entrance-error" role="alert">
                  Couldn’t create your bot. Try again.
                </p>
              </Match>
              <Match when={!props.plan}>
                <p class="bot-setup-limit">
                  Subscribe to create bots.
                  <Show when={props.onPlans}>
                    <button type="button" class="text-btn" onClick={() => props.onPlans?.()}>
                      See plans
                    </button>
                  </Show>
                </p>
              </Match>
            </Switch>
            <button
              class="btn entrance-button"
              type="submit"
              disabled={busy() || !named() || blocked()}
            >
              <span>{busy() ? "Creating…" : "Create bot"}</span>
              <EntranceArrow busy={busy()} />
            </button>
          </div>
        </form>
      </main>
    </div>
  );
}
