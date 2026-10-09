import { Show } from "solid-js";

type ShieldProps = {
  /** Names the mark and titles it; without one the shield is decorative. */
  label?: string;
};

function ShieldIcon() {
  return (
    <svg class="shield" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 3.5 5 6.2v5.3c0 4.3 2.9 7.6 7 9 4.1-1.4 7-4.7 7-9V6.2Z" />
    </svg>
  );
}

/** The private-inference mark. */
export function Shield(props: ShieldProps) {
  return (
    <Show when={props.label} fallback={<ShieldIcon />}>
      {(label) => (
        <span class="shield-mark" role="img" aria-label={label()} title={label()}>
          <ShieldIcon />
        </span>
      )}
    </Show>
  );
}
