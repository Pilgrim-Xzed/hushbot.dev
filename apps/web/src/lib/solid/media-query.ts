import type { Accessor } from "solid-js";
import { createSignal, onCleanup } from "solid-js";

/**
 * Whether a media query matches, kept current. Without `matchMedia` (jsdom, or
 * a test stub with no listener methods) it reports the initial match only.
 */
export function createMediaQuery(query: string): Accessor<boolean> {
  const media = typeof matchMedia === "function" ? matchMedia(query) : undefined;
  const [matches, setMatches] = createSignal(media?.matches ?? false);
  if (media && typeof media.addEventListener === "function") {
    const onChange = (event: MediaQueryListEvent) => setMatches(event.matches);
    media.addEventListener("change", onChange);
    onCleanup(() => media.removeEventListener("change", onChange));
  }
  return matches;
}
