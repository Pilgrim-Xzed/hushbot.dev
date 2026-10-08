import { botArt } from "./lib/bot-identity";

type WorkspaceAssistantProps = {
  selected: boolean;
  opening: boolean;
  failed: boolean;
  onOpen: () => void;
};

/** A permanent entry outside the scrollable list; its first open creates the saved chat. */
export function WorkspaceAssistant({ selected, opening, failed, onOpen }: WorkspaceAssistantProps) {
  return (
    <div className="workspace-assistant">
      <button
        type="button"
        className="workspace-assistant-button"
        aria-label="Open Hush workspace assistant"
        aria-current={selected ? "page" : undefined}
        aria-busy={opening || undefined}
        disabled={opening}
        onClick={onOpen}
      >
        <span className="workspace-assistant-portrait">
          <img src={botArt({ character: "hush", computerType: "container" })} alt="" />
          <span className="workspace-assistant-badge" aria-hidden="true">
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <path d="m8 2 1.8 3.7 4.1.6-3 2.9.7 4.1L8 11.4l-3.6 1.9.7-4.1-3-2.9 4.1-.6Z" />
            </svg>
          </span>
        </span>
        <strong>Hush</strong>
        <span className="workspace-assistant-caption">
          {opening ? "Opening…" : "Workspace assistant"}
        </span>
      </button>
      {failed ? (
        <p className="workspace-assistant-error" role="alert">
          Couldn’t open Hush. Try again.
        </p>
      ) : null}
    </div>
  );
}
