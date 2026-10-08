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
import type { FormEvent } from "react";
import { useEffect, useId, useRef, useState } from "react";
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

export function CreateBot({
  cloud,
  container,
  plan = null,
  onCreate,
  onCancel,
  onPlans,
  onboarding = false,
}: CreateBotProps) {
  const [character, setCharacter] = useState<BotCharacter>(DEFAULT_BOT_CHARACTER);
  const [chosenComputer, setComputerType] = useState<BotComputerType>("container");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);
  /** A plan refusal remembers the computer it refused, so a later fallback can't hide it. */
  const [failed, setFailed] = useState<
    { reason: "error" | "bot_limit" } | { reason: "plan"; computer: BotComputerType } | null
  >(null);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const optionsId = useId();
  const nameInput = useRef<HTMLInputElement>(null);
  const computerError = useRef<HTMLParagraphElement>(null);
  const named = name.trim() !== "";
  const allowed = (option: BotComputerType) => computerAllowed(plan, option);
  const refused = failed?.reason === "plan" ? failed.computer : null;
  // A choice the plan does not include falls back to the first one it does, except a choice
  // the server just refused: it stays chosen (and locked) until another is picked, so a
  // retry never submits a computer nobody chose.
  const computerType =
    allowed(chosenComputer) || chosenComputer === refused
      ? chosenComputer
      : (BOT_COMPUTER_TYPES.find(allowed) ?? chosenComputer);
  const blocked = !allowed(computerType);
  const pickComputer = (next: BotComputerType) => {
    setFailed(null);
    setComputerType(next);
  };

  useEffect(() => {
    nameInput.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    if (failed?.reason === "plan") computerError.current?.focus();
  }, [failed]);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy || !named || blocked) return;
    setBusy(true);
    setFailed(null);
    try {
      await onCreate({
        name: name.trim(),
        description: description.trim(),
        character,
        computerType,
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
            ? { reason: "plan", computer: computerType }
            : { reason: "error" },
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="bot-setup bot-create">
      <SetupChrome stage={onboarding ? "bot" : undefined} onBack={onCancel} busy={busy} />
      <main className="bot-setup-main" aria-label="Create bot">
        <form
          className="bot-setup-form"
          data-options-open={optionsOpen || undefined}
          onSubmit={submit}
          aria-label="Create bot"
          aria-busy={busy}
        >
          <div className="bot-setup-intro">
            <div className="bot-setup-title">
              <h1>Create a bot.</h1>
              <p>Choose a name and character.</p>
            </div>
            <section className="bot-casting" aria-label="Bot preview">
              <div className="bot-casting-stage">
                <img
                  className="bot-casting-art"
                  src={botArt({ character, computerType })}
                  alt={`${CHARACTER_LABELS[character]}, ${COMPUTER_LABELS[computerType]} character preview`}
                  draggable={false}
                />
              </div>
              <span className="bot-casting-name">{name.trim() || "Your new bot"}</span>
            </section>
          </div>
          <div className="bot-setup-field">
            <label htmlFor="bot-name">Name</label>
            <input
              ref={nameInput}
              id="bot-name"
              className="input"
              placeholder="Weekend researcher"
              maxLength={BOT_NAME_MAX_LENGTH}
              autoComplete="off"
              required
              readOnly={busy}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </div>
          <fieldset className="bot-character-field" disabled={busy}>
            <legend>Character</legend>
            <div className="bot-character-options">
              {BOT_CHARACTERS.map((option) => (
                <label className="bot-character-option" key={option}>
                  <input
                    type="radio"
                    name="character"
                    value={option}
                    checked={character === option}
                    onChange={() => setCharacter(option)}
                  />
                  <span className="bot-character-tile">
                    <img src={botArt({ character: option, computerType })} alt="" />
                    <span>{CHARACTER_LABELS[option]}</span>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
          <button
            type="button"
            className="bot-options-toggle"
            aria-expanded={optionsOpen}
            aria-controls={optionsId}
            disabled={busy}
            onClick={() => setOptionsOpen((open) => !open)}
          >
            More options
            <svg viewBox="0 0 20 20" aria-hidden="true">
              <path d="m6 8 4 4 4-4" />
            </svg>
          </button>
          <div className="bot-options" id={optionsId} hidden={!optionsOpen} inert={!optionsOpen}>
            <div className="bot-setup-field">
              <label htmlFor="bot-description">
                Description <span>optional</span>
              </label>
              <textarea
                id="bot-description"
                className="input"
                placeholder="What should it help you with?"
                maxLength={BOT_DESCRIPTION_MAX_LENGTH}
                rows={3}
                readOnly={busy}
                value={description}
                onChange={(event) => setDescription(event.target.value)}
              />
            </div>
            <ComputerPicker
              value={computerType}
              onChange={pickComputer}
              cloud={cloud}
              container={container}
              plan={plan}
              disabled={busy}
            />
          </div>
          <div className="bot-setup-submit">
            {failed?.reason === "bot_limit" && plan ? (
              <p className="entrance-error bot-setup-limit" role="alert">
                Your plan holds {botsLine(plan)}.
                {onPlans ? (
                  <button type="button" className="text-btn" onClick={onPlans}>
                    See plans
                  </button>
                ) : null}
              </p>
            ) : failed?.reason === "plan" ? (
              <p
                className="entrance-error bot-setup-limit"
                role="alert"
                ref={computerError}
                tabIndex={-1}
              >
                {COMPUTER_LABELS[failed.computer]} is included with{" "}
                {lowestPlanWith(failed.computer).name}.
                {onPlans ? (
                  <button type="button" className="text-btn" onClick={onPlans}>
                    See plans
                  </button>
                ) : null}
              </p>
            ) : failed ? (
              <p className="entrance-error" role="alert">
                Couldn’t create your bot. Try again.
              </p>
            ) : !plan ? (
              <p className="bot-setup-limit">
                Subscribe to create bots.
                {onPlans ? (
                  <button type="button" className="text-btn" onClick={onPlans}>
                    See plans
                  </button>
                ) : null}
              </p>
            ) : null}
            <button
              className="btn entrance-button"
              type="submit"
              disabled={busy || !named || blocked}
            >
              <span>{busy ? "Creating…" : "Create bot"}</span>
              <EntranceArrow busy={busy} />
            </button>
          </div>
        </form>
      </main>
    </div>
  );
}
