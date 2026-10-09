import type { Accessor } from "solid-js";
import { createSignal, onCleanup } from "solid-js";

/**
 * A module singleton (theme, accent, typography) as a signal: `get` is read now
 * and again whenever `subscribe` notifies. Replaces `useSyncExternalStore`; the
 * subscription ends with the owning component.
 */
export function createExternalStore<T>(
  subscribe: (callback: () => void) => () => void,
  get: () => T,
): Accessor<T> {
  const [value, setValue] = createSignal<T>(get());
  onCleanup(subscribe(() => setValue(() => get())));
  return value;
}
