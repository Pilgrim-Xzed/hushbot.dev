import type { JSX } from "solid-js";
import { Show } from "solid-js";

type DeskCardProps = {
  title: string;
  /** A short value at the head's end, readable while the card is folded. */
  meta?: JSX.Element;
  folded?: boolean;
  children: JSX.Element;
};

/** A card on the computer's stage: a title that folds it, a short meta, then its body. */
export function DeskCard(props: DeskCardProps) {
  return (
    <details class="desk-card" open={!props.folded}>
      <summary class="desk-card-head">
        <span class="desk-card-title">
          {props.title}
          <svg viewBox="0 0 20 20" aria-hidden="true">
            <path d="m6 8 4 4 4-4" />
          </svg>
        </span>
        <Show when={props.meta}>
          <span class="desk-card-meta">{props.meta}</span>
        </Show>
      </summary>
      <div class="desk-card-body">{props.children}</div>
    </details>
  );
}
