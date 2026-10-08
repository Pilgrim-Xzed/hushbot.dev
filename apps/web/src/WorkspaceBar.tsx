import type { ComputerState } from "@hush/contracts";
import type { Ref } from "react";
import { computerStateLabel } from "./lib/computer-labels";

type WorkspaceBarProps = {
  botName: string | undefined;
  contextLabel?: string;
  computerOpen: boolean;
  computerState?: ComputerState | null;
  computerExpanded?: boolean;
  computerButtonRef?: Ref<HTMLButtonElement>;
  onToggleExpanded?: () => void;
  sidebarCollapsed: boolean;
  onToggleSidebar: () => void;
  onShowComputer: () => void;
  onCloseComputer: () => void;
  onPreviousBot?: () => void;
  onNextBot?: () => void;
};

export function WorkspaceBar({
  botName,
  contextLabel,
  computerOpen,
  computerState,
  computerExpanded = false,
  computerButtonRef,
  onToggleExpanded,
  sidebarCollapsed,
  onToggleSidebar,
  onShowComputer,
  onCloseComputer,
  onPreviousBot,
  onNextBot,
}: WorkspaceBarProps) {
  return (
    <header
      className="workspace-bar"
      data-sidebar-collapsed={sidebarCollapsed}
      data-mac={navigator.platform.startsWith("Mac") || undefined}
    >
      <nav className="workspace-bar-navigation" aria-label="Workspace navigation">
        <div className="workspace-bar-history">
          <button
            type="button"
            className="workspace-bar-icon"
            aria-label="Previous bot"
            title="Previous bot"
            disabled={!onPreviousBot}
            onClick={onPreviousBot}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="m12 19-7-7 7-7M5 12h14" />
            </svg>
          </button>
          <button
            type="button"
            className="workspace-bar-icon"
            aria-label="Next bot"
            title="Next bot"
            disabled={!onNextBot}
            onClick={onNextBot}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M5 12h14m-7-7 7 7-7 7" />
            </svg>
          </button>
        </div>
        <button
          type="button"
          className="workspace-bar-icon"
          aria-label={sidebarCollapsed ? "Show sidebar" : "Hide sidebar"}
          title={sidebarCollapsed ? "Show sidebar" : "Hide sidebar"}
          aria-expanded={!sidebarCollapsed}
          onClick={onToggleSidebar}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <rect x="3" y="3" width="18" height="18" rx="2" />
            <path d="M9 3v18" />
          </svg>
        </button>
      </nav>
      <span className="workspace-bar-divider" aria-hidden="true" />
      <div className="workspace-bar-center">
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M20 20H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2Z" />
        </svg>
        <span className="workspace-bar-context" title={contextLabel ?? botName ?? "Workspace"}>
          {contextLabel ?? botName ?? "Workspace"}
        </span>
      </div>
      <div className="workspace-bar-actions">
        {computerOpen && onToggleExpanded ? (
          <button
            type="button"
            className="workspace-bar-icon"
            aria-label={computerExpanded ? "Restore split workspace" : "Expand computer workspace"}
            title={computerExpanded ? "Restore split workspace" : "Expand computer workspace"}
            aria-pressed={computerExpanded}
            onClick={onToggleExpanded}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path
                d={
                  computerExpanded
                    ? "M4 10h6V4m-6 6 6-6m10 10h-6v6m6-6-6 6"
                    : "M14 4h6v6m0-6-7 7M10 20H4v-6m0 6 7-7"
                }
              />
            </svg>
          </button>
        ) : null}
        <button
          ref={computerButtonRef}
          type="button"
          className="workspace-bar-icon"
          aria-label={computerOpen ? "Hide computer" : "Show computer"}
          aria-description={computerStateLabel(computerState ?? null)}
          data-state={computerState ?? undefined}
          title={`${computerOpen ? "Hide computer" : "Show computer"} · ${computerStateLabel(computerState ?? null)}`}
          aria-pressed={computerOpen}
          disabled={!botName && !computerOpen}
          onClick={computerOpen ? onCloseComputer : onShowComputer}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <rect x="3" y="4" width="18" height="13" rx="2" />
            <path d="M9 21h6m-3-4v4" />
          </svg>
        </button>
      </div>
    </header>
  );
}
