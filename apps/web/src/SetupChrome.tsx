import { mergeProps, Show } from "solid-js";
import { Brand } from "./Brand";
import { ThemeToggle } from "./ThemeToggle";

export type SetupStage = "account" | "workspace" | "plan" | "bot";

type SetupChromeProps = {
  stage?: SetupStage;
  onBack?: () => void;
  backLabel?: string;
  busy?: boolean;
};

/** Minimal shared chrome leaves each setup screen focused on its current choice. */
export function SetupChrome(rawProps: SetupChromeProps) {
  const props = mergeProps({ backLabel: "Back", busy: false }, rawProps);
  return (
    <header class="setup-chrome">
      <Brand variant="signature" />
      <div class="setup-chrome-tools">
        <Show when={props.onBack}>
          <button
            type="button"
            class="setup-back"
            onClick={() => props.onBack?.()}
            disabled={props.busy}
          >
            <svg viewBox="0 0 20 20" aria-hidden="true">
              <path d="M15 10H5m4-4-4 4 4 4" />
            </svg>
            {props.backLabel}
          </button>
        </Show>
        <ThemeToggle />
      </div>
    </header>
  );
}
