import { Show } from "solid-js";
import { botArt } from "./lib/bot-identity";

type WorkspaceAssistantProps = {
  selected: boolean;
  opening: boolean;
  failed: boolean;
  onOpen: () => void;
};

/** A permanent entry outside the scrollable list; its first open creates the saved chat. */
export function WorkspaceAssistant(props: WorkspaceAssistantProps) {
  return (
    <div class="workspace-assistant">
      <button
        type="button"
        class="workspace-assistant-button"
        aria-label="Open Hush workspace assistant"
        aria-current={props.selected ? "page" : undefined}
        aria-busy={props.opening || undefined}
        disabled={props.opening}
        onClick={() => props.onOpen()}
      >
        <span class="workspace-assistant-portrait">
          <img src={botArt({ character: "hush", computerType: "container" })} alt="" />
          <span class="workspace-assistant-badge" aria-hidden="true">
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <path d="m8 2 1.8 3.7 4.1.6-3 2.9.7 4.1L8 11.4l-3.6 1.9.7-4.1-3-2.9 4.1-.6Z" />
            </svg>
          </span>
        </span>
        <strong>Hush</strong>
        <span class="workspace-assistant-caption">
          {props.opening ? "Opening…" : "Workspace assistant"}
        </span>
      </button>
      <Show when={props.failed}>
        <p class="workspace-assistant-error" role="alert">
          Couldn’t open Hush. Try again.
        </p>
      </Show>
    </div>
  );
}
