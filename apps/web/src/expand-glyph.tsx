import { Show } from "solid-js";

/** Corners out to expand a document to the whole stage, corners in to collapse it: Spaces and the review pane. */
export function ExpandGlyph(props: { expanded: boolean }) {
  return (
    <svg
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      stroke-width="1.5"
      aria-hidden="true"
    >
      <Show when={props.expanded} fallback={<path d="M7 3H3v4m10-4h4v4M3 13v4h4m10-4v4h-4" />}>
        <path d="M3 7h4V3m10 4h-4V3M7 17v-4H3m10 4v-4h4" />
      </Show>
    </svg>
  );
}
