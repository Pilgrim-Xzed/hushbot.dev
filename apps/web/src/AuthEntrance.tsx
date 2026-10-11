import type { JSX } from "solid-js";
import { createUniqueId, For, mergeProps, Show } from "solid-js";
import { Brand } from "./Brand";
import { SetupChrome } from "./SetupChrome";

type AuthEntranceProps = {
  children: JSX.Element;
  stage?: "account" | "workspace";
  variant?: "entry" | "setup";
};

/** A stable, focused setup shell that inherits the workspace appearance. */
export function AuthEntrance(rawProps: AuthEntranceProps) {
  const props = mergeProps({ variant: "entry" as const }, rawProps);
  return (
    <main class="entrance" data-variant={props.variant}>
      <EntranceArtwork />
      <SetupChrome stage={props.stage} />
      <section class="entrance-content" aria-label="Hush">
        <div class="entrance-room">
          <div class="entrance-identity">
            <Brand variant="signature" />
          </div>
          <div class="entrance-controls">{props.children}</div>
          <p class="entrance-assurances">
            <EntranceLock /> No personal details required.
          </p>
        </div>
      </section>
    </main>
  );
}

/** Decorative ink dots stay vector-sharp, theme-aware, and entirely local. */
export function EntranceArtwork() {
  const id = createUniqueId();
  const silhouette = `${id}-silhouette`;
  const dots = [1.15, 1.85, 2.65, 3.5];
  return (
    <div class="entrance-artwork" aria-hidden="true">
      <svg
        viewBox="0 0 700 900"
        preserveAspectRatio="xMidYMid slice"
        focusable="false"
        aria-hidden="true"
      >
        <defs>
          <For each={dots}>
            {(radius, index) => (
              <pattern
                id={`${id}-dots-${index()}`}
                width="8"
                height="8"
                patternUnits="userSpaceOnUse"
              >
                <path
                  d={`M4 ${4 - radius} ${4 + radius} 4 4 ${4 + radius} ${4 - radius} 4Z`}
                  fill="currentColor"
                />
              </pattern>
            )}
          </For>
          <clipPath id={silhouette}>
            <path
              d="M-30-20H740V940H590c-113-102-151-163-239-213-84-48-133-82-119-166 9-52 75-116 54-169-21-54-123-90-165-134C64 198 33 117-30-20Z"
              fill="currentColor"
            />
          </clipPath>
        </defs>
        <g clip-path={`url(#${silhouette})`}>
          <path d="M0 0H700V900H0Z" fill={`url(#${id}-dots-0)`} />
          <path
            d="M74-30H730V940H620c-98-131-201-172-288-252-115-106 73-215 42-305-25-73-136-112-185-179C123 114 96 40 74-30Z"
            fill={`url(#${id}-dots-1)`}
          />
          <path
            d="M224-30H730V940H665c-61-117-148-167-221-244-123-130 58-203 13-339-27-78-136-137-170-214C253 67 234 12 224-30Z"
            fill={`url(#${id}-dots-2)`}
          />
          <path
            d="M410-30H730V565c-67-52-66-151-126-173-74-27-25-114-88-189C461 138 424 54 410-30Zm320 659v311h-48c-36-91-104-171-168-225-73-62-47-142 4-153 65-13 108 38 119 101 9 51 58 13 93-34Z"
            fill={`url(#${id}-dots-3)`}
          />
          <path
            d="M475 68c-64-57-150-80-203-49 44 96 123 104 166 166 35 50 21 112 65 142 26 17 58 19 75-3 31-41-15-103-27-151-12-49-36-70-76-105Zm13 523c-47-37-115-25-145 6-27 28-14 67 36 102 27 19 90 69 125 58 46-15 49-115-16-166Z"
            fill={`url(#${id}-dots-3)`}
          />
          <path
            d="M590 316c-34-12-55 28-35 62 13 21 40 38 47 72 9 39 49 50 67 23 22-35-10-61-18-90-9-34-29-55-61-67Z"
            fill="var(--surface)"
          />
          <path
            d="M617 343c-23-7-26 21-14 34 21 21 20 49 33 48 19-2 4-59-19-82Z"
            fill={`url(#${id}-dots-2)`}
          />
        </g>
      </svg>
    </div>
  );
}

export function EntranceLock() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <rect x="5" y="10" width="14" height="11" rx="3" />
      <path d="M8 10V7a4 4 0 0 1 8 0v3M12 14v3" />
    </svg>
  );
}

export function EntranceArrow(props: { busy?: boolean }) {
  return (
    <Show
      when={props.busy}
      fallback={
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M5 12h14m-5-5 5 5-5 5" />
        </svg>
      }
    >
      <span class="entrance-spinner" aria-hidden="true" />
    </Show>
  );
}
