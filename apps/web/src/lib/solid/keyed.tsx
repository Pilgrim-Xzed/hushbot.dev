import type { Accessor, JSX } from "solid-js";
import { createMemo, Show } from "solid-js";

/**
 * Remounts its children whenever `by()` changes identity, falsy keys included:
 * what a React `key` did for a subtree. The same key never remounts.
 */
export function Keyed<T>(props: { by: Accessor<T>; children: (value: T) => JSX.Element }) {
  // A fresh box per key, so Show's identity check remounts even when the key is falsy.
  const key = createMemo(() => ({ value: props.by() }), undefined, {
    equals: (previous, next) => previous.value === next.value,
  });
  return (
    <Show when={key()} keyed>
      {(current) => props.children(current.value)}
    </Show>
  );
}
