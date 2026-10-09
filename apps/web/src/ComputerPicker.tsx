import type { BotComputerType, Plan } from "@hush/contracts";
import { BOT_COMPUTER_TYPES, computerAllowed, lowestPlanWith } from "@hush/contracts";
import { createMemo, createUniqueId, For, Match, mergeProps, Show, Switch } from "solid-js";
import { ChoiceBrief, ChoiceTraits } from "./Choice";
import type { CloudBackend, ContainerBackend } from "./lib/bot-identity";
import { COMPUTER_LABELS, COMPUTER_TAGLINES, computerBrief } from "./lib/bot-identity";

type Traits = { private: number; start: number; files: number };

const TRAIT_LABELS: Record<keyof Traits, string> = {
  private: "Private",
  start: "Quick start",
  files: "Keeps files",
};

/**
 * What each computer type trades, per backend, kept in step with `computerBrief` in
 * lib/bot-identity: a private model on a cloud computer of its own; a cloud sandbox the
 * provider can see; a container on this machine.
 */
function traitsFor(
  type: BotComputerType,
  cloud: CloudBackend,
  container: ContainerBackend,
): Traits {
  const cloudFiles = cloud === "daytona" ? 3 : cloud === "e2b" ? 2 : 1;
  if (type === "confidential") return { private: 3, start: 3, files: cloudFiles };
  if (type === "cloud") return { private: 1, start: 3, files: cloudFiles };
  return { private: 2, start: 3, files: container === "none" ? 2 : 3 };
}

type ComputerPickerProps = {
  value: BotComputerType;
  onChange: (type: BotComputerType) => void;
  /** The provider behind Cloud on this server; "none" until the system status loads. */
  cloud: CloudBackend;
  /** The runtime behind Local container on this server; "none" until the system status loads. */
  container: ContainerBackend;
  /** The team's active plan, or null: types it doesn't allow are locked and name a plan that has them. */
  plan: Plan | null;
  disabled?: boolean;
};

export function ComputerPicker(rawProps: ComputerPickerProps) {
  const props = mergeProps({ disabled: false }, rawProps);
  const id = createUniqueId();
  const allowed = (type: BotComputerType) => computerAllowed(props.plan, type);
  const brief = createMemo(() => computerBrief(props.value, props.cloud, props.container));

  return (
    <fieldset class="computer-picker" disabled={props.disabled} aria-describedby={`${id}-brief`}>
      <legend>Computer type</legend>
      <div class="computer-cards">
        <For each={BOT_COMPUTER_TYPES}>
          {(type) => {
            const traits = () => traitsFor(type, props.cloud, props.container);
            const locked = () => !allowed(type);
            const selected = () => props.value === type;
            return (
              <div
                class="computer-row"
                data-type={type}
                data-selected={selected() || undefined}
                data-locked={locked() || undefined}
              >
                <label class="computer-card">
                  <input
                    type="radio"
                    name="computer-type"
                    value={type}
                    checked={selected()}
                    disabled={locked()}
                    aria-labelledby={
                      locked() ? `${id}-${type}-name ${id}-${type}-locked` : `${id}-${type}-name`
                    }
                    aria-describedby={`${id}-${type}-traits`}
                    onChange={() => props.onChange(type)}
                  />
                  <span class="computer-card-body">
                    <ComputerScene type={type} />
                    <span class="computer-card-heading">
                      <span class="computer-card-name" id={`${id}-${type}-name`}>
                        {COMPUTER_LABELS[type]}
                      </span>
                      <span class="computer-card-tagline">{COMPUTER_TAGLINES[type]}</span>
                      <Show when={locked()}>
                        <span class="computer-locked" id={`${id}-${type}-locked`}>
                          <svg viewBox="0 0 24 24" aria-hidden="true">
                            <rect x="5" y="11" width="14" height="9" rx="2" />
                            <path d="M8 11V8a4 4 0 0 1 8 0v3" />
                          </svg>
                          Included with {lowestPlanWith(type).name}
                        </span>
                      </Show>
                    </span>
                    <ChoiceTraits
                      id={`${id}-${type}-traits`}
                      traits={(Object.keys(TRAIT_LABELS) as (keyof Traits)[]).map((trait) => ({
                        label: TRAIT_LABELS[trait],
                        level: traits()[trait],
                      }))}
                    />
                    <svg class="computer-check" viewBox="0 0 20 20" aria-hidden="true">
                      <path d="m4 10 4 4 8-8" />
                    </svg>
                  </span>
                </label>
              </div>
            );
          }}
        </For>
      </div>
      <div class="computer-briefing">
        <p class="computer-briefing-caution">{brief().cons.join(" ")}</p>
        <details class="computer-details">
          <summary>
            Privacy & computer details
            <svg viewBox="0 0 20 20" aria-hidden="true">
              <path d="m6 8 4 4 4-4" />
            </svg>
          </summary>
          <ChoiceBrief id={`${id}-brief`} brief={brief()} />
        </details>
      </div>
    </fieldset>
  );
}

/**
 * Where the bot works, drawn small: a screen whose lock stands for the private model,
 * a screen the cloud can see, or this machine.
 */
function ComputerScene(props: { type: BotComputerType }) {
  return (
    <Switch
      fallback={
        <svg class="computer-scene" viewBox="0 0 120 64" aria-hidden="true">
          <rect class="scene-frame" x="26" y="6" width="68" height="42" rx="4" />
          <path class="scene-frame" d="M14 54h92l-7 6H21z" />
          <g class="scene-box">
            <path class="scene-mark" d="M48 20l12-6 12 6v13l-12 6-12-6z" />
            <path class="scene-mark" d="M48 20l12 6 12-6M60 26v13" />
          </g>
        </svg>
      }
    >
      <Match when={props.type === "confidential"}>
        <svg class="computer-scene" viewBox="0 0 120 64" aria-hidden="true">
          <rect class="scene-frame" x="22" y="6" width="76" height="42" rx="5" />
          <path class="scene-frame" d="M52 56h16M60 48v8" />
          <path class="scene-text" d="M31 18h40M31 26h52M31 34h30" />
          <circle class="scene-seal" cx="96" cy="46" r="10" />
          <rect class="scene-mark" x="91.5" y="45" width="9" height="6.5" rx="1.2" />
          <path class="scene-mark" d="M93.5 45v-2a2.5 2.5 0 0 1 5 0v2" />
        </svg>
      </Match>
      <Match when={props.type === "cloud"}>
        <svg class="computer-scene" viewBox="0 0 120 64" aria-hidden="true">
          <rect class="scene-frame" x="22" y="10" width="76" height="40" rx="5" />
          <path class="scene-frame" d="M52 58h16M60 50v8" />
          <path class="scene-text" d="M31 22h40M31 30h52M31 38h30" />
          <path class="scene-seal" d="M84 25h24a7 7 0 0 0 0-14 9 9 0 0 0-17-3 7 7 0 0 0-7 17z" />
          <g class="scene-eye">
            <path class="scene-mark" d="M89 15.5s3-4 7.5-4 7.5 4 7.5 4-3 4-7.5 4-7.5-4-7.5-4z" />
            <circle class="scene-pupil" cx="96.5" cy="15.5" r="1.6" />
          </g>
        </svg>
      </Match>
    </Switch>
  );
}
