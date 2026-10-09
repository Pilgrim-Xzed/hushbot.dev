/** The brief a chosen plan row opens onto. Styles live in choice.css. */

import { For } from "solid-js";
import type { ChoiceBriefContent } from "./lib/types";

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
