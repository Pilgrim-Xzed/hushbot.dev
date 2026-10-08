import { botArt } from "./lib/bot-identity";

export type WorkspaceArea = "bots" | "spaces" | "mailbox" | "team" | "settings";

type WorkspaceRailProps = {
  area: WorkspaceArea;
  onHome: () => void;
  onArea: (area: WorkspaceArea) => void;
  onAssistant?: () => void;
  assistantSelected?: boolean;
  assistantOpening?: boolean;
};

/** The rail is for app-wide destinations; bot tools live inside their chat. */
export function WorkspaceRail({
  area,
  onHome,
  onArea,
  onAssistant,
  assistantSelected,
  assistantOpening,
}: WorkspaceRailProps) {
  return (
    <nav className="side-rail" aria-label="Workspace tools">
      {onAssistant ? (
        <button
          type="button"
          className="side-rail-tool side-rail-assistant"
          aria-label="Hush workspace assistant"
          title="Hush workspace assistant"
          aria-current={assistantSelected ? "page" : undefined}
          disabled={assistantOpening}
          onClick={onAssistant}
        >
          <span className="side-rail-icon">
            <img src={botArt({ character: "hush", computerType: "container" })} alt="" />
          </span>
        </button>
      ) : null}
      <button
        type="button"
        className="side-rail-tool"
        aria-label="Home"
        title="Home"
        aria-current={area === "bots" ? "page" : undefined}
        onClick={onHome}
      >
        <span className="side-rail-icon">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="m3 10 9-7 9 7v10H3Z" />
            <path d="M9 20v-7h6v7" />
          </svg>
        </span>
      </button>
      <button
        type="button"
        className="side-rail-tool"
        aria-label="Teams"
        title="Teams"
        aria-current={area === "team" ? "page" : undefined}
        onClick={() => onArea("team")}
      >
        <span className="side-rail-icon">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="9" cy="8" r="3" />
            <path d="M3 20v-2a6 6 0 0 1 12 0v2M16 5a3 3 0 0 1 0 6m2 3a5 5 0 0 1 3 4v2" />
          </svg>
        </span>
      </button>
      <div className="side-rail-bottom">
        <button
          type="button"
          className="side-rail-tool"
          aria-label="Settings"
          title="Settings"
          aria-current={area === "settings" ? "page" : undefined}
          onClick={() => onArea("settings")}
        >
          <span className="side-rail-icon">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="m10 3-.7 2.3-2 .9-2.2-.9-2 3.4L5 10.3v2.4l-1.9 1.6 2 3.4 2.2-.9 2 .9L10 20h4l.7-2.3 2-.9 2.2.9 2-3.4-1.9-1.6v-2.4l1.9-1.6-2-3.4-2.2.9-2-.9L14 3Z" />
              <circle cx="12" cy="11.5" r="3" />
            </svg>
          </span>
        </button>
      </div>
    </nav>
  );
}
