import { createEffect, createSignal, on, onCleanup, Show, untrack } from "solid-js";
import { ChatMascot } from "./ChatMascot";
import { createMediaQuery } from "./lib/solid";

/** How long the duck behind the field takes; workspace.css plays it in the same time. */
export const DUCK_MS = 320;

type ComposerMascotProps = {
  art: string;
  /** What the owner is typing; every change is heard. */
  heard: string;
  /** The chat is still waiting for its first message. */
  waiting: boolean;
};

/**
 * The bot peeking over its composer while the chat waits for a first message:
 * head above the field's edge, body behind it. Once a message lands it ducks
 * behind the field and leaves; under reduced motion it simply leaves.
 */
export function ComposerMascot(props: ComposerMascotProps) {
  const reducedMotion = createMediaQuery("(prefers-reduced-motion: reduce)");
  const [present, setPresent] = createSignal(untrack(() => props.waiting));

  createEffect(
    on(
      () => props.waiting,
      (waiting) => {
        if (waiting || reducedMotion()) {
          setPresent(waiting);
          return;
        }
        const timer = window.setTimeout(() => setPresent(false), DUCK_MS);
        onCleanup(() => window.clearTimeout(timer));
      },
      { defer: true },
    ),
  );

  return (
    <Show when={present()}>
      <div class="composer-mascot" data-away={!props.waiting || undefined}>
        <ChatMascot art={props.art} heard={props.heard} />
      </div>
    </Show>
  );
}
