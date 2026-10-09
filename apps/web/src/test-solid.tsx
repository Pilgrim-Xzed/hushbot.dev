import { render } from "@solidjs/testing-library";
import type { Component } from "solid-js";
import { createStore } from "solid-js/store";

export type RenderWithProps<P> = ReturnType<typeof render> & {
  /** Merges new values in; only the keys that changed notify the component. */
  setProps: (partial: Partial<P>) => void;
};

/**
 * Renders a component whose props a test can change afterwards, where a React
 * test called `rerender`. Props live in a store: reads are tracked per key, so
 * `setProps({ botId })` reruns only what read `props.botId`. Object and array
 * props are store proxies, so compare them by content rather than identity.
 */
export function renderWithProps<P extends object>(
  Component: Component<P>,
  initial: P,
): RenderWithProps<P> {
  const [props, setProps] = createStore<P>({ ...initial });
  const result = render(() => <Component {...props} />);
  return { ...result, setProps: (partial) => setProps(partial as P) };
}

/** Lets queued microtasks (resolved promises, settled fetches) run. */
export async function flush(turns = 1): Promise<void> {
  for (let turn = 0; turn < turns; turn += 1) await Promise.resolve();
}
