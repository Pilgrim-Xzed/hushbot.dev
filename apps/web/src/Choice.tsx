/**
 * Shared pieces of the choice rows (computer types, plans): pip meters for a glance at
 * the trade-off, and the brief the chosen row opens onto. Styles live in choice.css.
 */

import { For, Index } from "solid-js";
import type { ChoiceBriefContent, ChoiceTrait } from "./lib/types";

/** Three pips per trait. */
const PIP_SLOTS = ["first", "second", "third"] as const;

/** Trait rows with pips; screen readers hear "n of 3." after each label. */
export function ChoiceTraits(props: { id: string; traits: ChoiceTrait[] }) {
  return (
    <span class="choice-traits" id={props.id}>
      <For each={props.traits}>
        {(trait) => (
          <span class="choice-trait">
            <span>{trait.label}</span>
            <span class="choice-pips" aria-hidden="true">
              <Index each={PIP_SLOTS}>
                {(_slot, pip) => <i data-on={pip < trait.level || undefined} />}
              </Index>
            </span>
            <span class="choice-spoken">
              {trait.level} of {PIP_SLOTS.length}.
            </span>
          </span>
        )}
      </For>
    </span>
  );
}

/** What the chosen option is good for, and what it costs you. */
export function ChoiceBrief(props: { id: string; brief: ChoiceBriefContent }) {
  return (
    <div id={props.id} class="choice-brief">
      <p class="choice-brief-best">{props.brief.bestFor}</p>
      <div class="choice-brief-columns">
        <div>
          <p class="choice-brief-label" id={`${props.id}-pros`}>
            Why pick it
          </p>
          <ul class="choice-brief-pros" aria-labelledby={`${props.id}-pros`}>
            <For each={props.brief.pros}>{(line) => <li>{line}</li>}</For>
          </ul>
        </div>
        <div>
          <p class="choice-brief-label" id={`${props.id}-cons`}>
            Trade-offs
          </p>
          <ul class="choice-brief-cons" aria-labelledby={`${props.id}-cons`}>
            <For each={props.brief.cons}>{(line) => <li>{line}</li>}</For>
          </ul>
        </div>
      </div>
    </div>
  );
}
