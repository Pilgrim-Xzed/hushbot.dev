import { Show } from "solid-js";
import { botArt } from "./lib/bot-identity";
import { createTranslator } from "./lib/i18n";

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
export function WorkspaceRail(props: WorkspaceRailProps) {
  const t = createTranslator();
  return (
    <nav class="side-rail" aria-label={t("rail.tools")}>
      <Show when={props.onAssistant}>
        <button
          type="button"
          class="side-rail-tool side-rail-assistant"
          aria-label={t("rail.assistant")}
          title={t("rail.assistant")}
          aria-current={props.assistantSelected ? "page" : undefined}
          disabled={props.assistantOpening}
          onClick={() => props.onAssistant?.()}
        >
          <span class="side-rail-icon">
            <img src={botArt({ character: "hush" })} alt="" />
          </span>
        </button>
      </Show>
      <button
        type="button"
        class="side-rail-tool"
        aria-label={t("rail.home")}
        title={t("rail.home")}
        aria-current={props.area === "bots" ? "page" : undefined}
        onClick={() => props.onHome()}
      >
        <span class="side-rail-icon">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="m3 10 9-7 9 7v10H3Z" />
            <path d="M9 20v-7h6v7" />
          </svg>
        </span>
      </button>
      <button
        type="button"
        class="side-rail-tool"
        aria-label={t("rail.teams")}
        title={t("rail.teams")}
        aria-current={props.area === "team" ? "page" : undefined}
        onClick={() => props.onArea("team")}
      >
        <span class="side-rail-icon">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="9" cy="8" r="3" />
            <path d="M3 20v-2a6 6 0 0 1 12 0v2M16 5a3 3 0 0 1 0 6m2 3a5 5 0 0 1 3 4v2" />
          </svg>
        </span>
      </button>
      <div class="side-rail-bottom">
        <button
          type="button"
          class="side-rail-tool"
          aria-label={t("rail.settings")}
          title={t("rail.settings")}
          data-motion="spin"
          aria-current={props.area === "settings" ? "page" : undefined}
          onClick={() => props.onArea("settings")}
        >
          <span class="side-rail-icon">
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
