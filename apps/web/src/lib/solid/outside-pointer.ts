import type { Accessor } from "solid-js";
import { createEffect, onCleanup } from "solid-js";

type Inside = Element | null | undefined;

/**
 * Calls `onOutside` for a `pointerdown` that lands outside `el` (one element,
 * or several such as a menu and its trigger). Listens only while `enabled`
 * holds, and stops with its owner.
 */
export function createOutsidePointer(
  el: () => Inside | readonly Inside[],
  onOutside: (event: PointerEvent) => void,
  enabled: Accessor<boolean> = () => true,
): void {
  createEffect(() => {
    if (!enabled()) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      const inside = el();
      const nodes = Array.isArray(inside) ? (inside as readonly Inside[]) : [inside as Inside];
      if (nodes.some((node) => node?.contains(target))) return;
      onOutside(event);
    };
    document.addEventListener("pointerdown", onPointerDown);
    onCleanup(() => document.removeEventListener("pointerdown", onPointerDown));
  });
}
