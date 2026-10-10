import type { ComputerState } from "@hush/contracts";
import { Match, mergeProps, Show, Switch } from "solid-js";
import { computerStateLabel } from "./lib/computer-labels";
import type { UpdateState } from "./lib/desktop";
import { createTranslator } from "./lib/i18n";

type WorkspaceBarProps = {
  botName: string | undefined;
  contextLabel?: string;
  computerOpen: boolean;
  computerState?: ComputerState | null;
  computerExpanded?: boolean;
  computerButtonRef?: (element: HTMLButtonElement) => void;
  onToggleExpanded?: () => void;
  sidebarCollapsed: boolean;
  onToggleSidebar: () => void;
  onShowComputer: () => void;
  onCloseComputer: () => void;
  onPreviousBot?: () => void;
  onNextBot?: () => void;
  /** The desktop updater's state; null (or absent) outside the desktop app. */
  update?: UpdateState | null;
  /** Restart into the downloaded version. */
  onInstallUpdate?: () => void;
};

export function WorkspaceBar(rawProps: WorkspaceBarProps) {
  const props = mergeProps({ computerExpanded: false }, rawProps);
  const t = createTranslator();
  const sidebarLabel = () => (props.sidebarCollapsed ? t("bar.showSidebar") : t("bar.hideSidebar"));
  const expandLabel = () =>
    props.computerExpanded ? t("bar.restoreComputer") : t("bar.expandComputer");
  const computerLabel = () => (props.computerOpen ? t("bar.hideComputer") : t("bar.showComputer"));
  const context = () => props.contextLabel ?? props.botName ?? t("bar.workspace");
  return (
    <header
      class="workspace-bar"
      data-sidebar-collapsed={props.sidebarCollapsed}
      data-mac={navigator.platform.startsWith("Mac") || undefined}
    >
      <nav class="workspace-bar-navigation" aria-label={t("bar.navigation")}>
        <div class="workspace-bar-history">
          <button
            type="button"
            class="workspace-bar-icon"
            aria-label={t("bar.previousBot")}
            title={t("bar.previousBot")}
            data-motion="back"
            disabled={!props.onPreviousBot}
            onClick={() => props.onPreviousBot?.()}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="m12 19-7-7 7-7M5 12h14" />
            </svg>
          </button>
          <button
            type="button"
            class="workspace-bar-icon"
            aria-label={t("bar.nextBot")}
            title={t("bar.nextBot")}
            data-motion="forward"
            disabled={!props.onNextBot}
            onClick={() => props.onNextBot?.()}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M5 12h14m-7-7 7 7-7 7" />
            </svg>
          </button>
        </div>
        <button
          type="button"
          class="workspace-bar-icon"
          aria-label={sidebarLabel()}
          title={sidebarLabel()}
          aria-expanded={!props.sidebarCollapsed}
          onClick={() => props.onToggleSidebar()}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <rect x="3" y="3" width="18" height="18" rx="2" />
            <path d="M9 3v18" />
          </svg>
        </button>
      </nav>
      <span class="workspace-bar-divider" aria-hidden="true" />
      <div class="workspace-bar-center">
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M20 20H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2Z" />
        </svg>
        <span class="workspace-bar-context" title={context()}>
          {context()}
        </span>
      </div>
      <div class="workspace-bar-actions">
        <Switch>
          <Match when={props.update?.status === "ready" ? props.update : null}>
            {(update) => (
              <button
                type="button"
                class="workspace-bar-update"
                data-state="ready"
                title={update().version}
                onClick={() => props.onInstallUpdate?.()}
              >
                {t("bar.restartToUpdate")}
              </button>
            )}
          </Match>
          <Match when={props.update?.status === "installing"}>
            <button type="button" class="workspace-bar-update" data-state="installing" disabled>
              {t("bar.updating")}
            </button>
          </Match>
        </Switch>
        <Show when={props.computerOpen && props.onToggleExpanded}>
          <button
            type="button"
            class="workspace-bar-icon"
            aria-label={expandLabel()}
            title={expandLabel()}
            aria-pressed={props.computerExpanded}
            onClick={() => props.onToggleExpanded?.()}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path
                d={
                  props.computerExpanded
                    ? "M4 10h6V4m-6 6 6-6m10 10h-6v6m6-6-6 6"
                    : "M14 4h6v6m0-6-7 7M10 20H4v-6m0 6 7-7"
                }
              />
            </svg>
          </button>
        </Show>
        <button
          ref={(element) => props.computerButtonRef?.(element)}
          type="button"
          class="workspace-bar-icon"
          aria-label={computerLabel()}
          aria-description={computerStateLabel(props.computerState ?? null)}
          data-state={props.computerState ?? undefined}
          title={`${computerLabel()} · ${computerStateLabel(props.computerState ?? null)}`}
          aria-pressed={props.computerOpen}
          disabled={!props.botName && !props.computerOpen}
          onClick={() => (props.computerOpen ? props.onCloseComputer() : props.onShowComputer())}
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
