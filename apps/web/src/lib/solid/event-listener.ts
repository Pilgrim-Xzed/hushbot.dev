import { createEffect, onCleanup } from "solid-js";

type Target = EventTarget | null | undefined;

/**
 * `addEventListener` that is removed with its owner. A plain target is wired at
 * once; an accessor (a ref, a signal) is wired once it resolves and rewired
 * whenever it changes.
 */
export function createEventListener<K extends keyof WindowEventMap>(
  target: Window | (() => Window | null | undefined),
  type: K,
  handler: (event: WindowEventMap[K]) => void,
  options?: boolean | AddEventListenerOptions,
): void;
export function createEventListener<K extends keyof DocumentEventMap>(
  target: Document | (() => Document | null | undefined),
  type: K,
  handler: (event: DocumentEventMap[K]) => void,
  options?: boolean | AddEventListenerOptions,
): void;
export function createEventListener<K extends keyof HTMLElementEventMap>(
  target: HTMLElement | (() => HTMLElement | null | undefined),
  type: K,
  handler: (event: HTMLElementEventMap[K]) => void,
  options?: boolean | AddEventListenerOptions,
): void;
export function createEventListener(
  target: Target | (() => Target),
  type: string,
  handler: (event: Event) => void,
  options?: boolean | AddEventListenerOptions,
): void;
export function createEventListener(
  target: Target | (() => Target),
  type: string,
  handler: (event: Event) => void,
  options?: boolean | AddEventListenerOptions,
): void {
  if (typeof target === "function") {
    createEffect(() => {
      const node = target();
      if (!node) return;
      node.addEventListener(type, handler, options);
      onCleanup(() => node.removeEventListener(type, handler, options));
    });
    return;
  }
  if (!target) return;
  target.addEventListener(type, handler, options);
  onCleanup(() => target.removeEventListener(type, handler, options));
}
