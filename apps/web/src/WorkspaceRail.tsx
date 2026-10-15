import { Show } from "solid-js";
import { botArt } from "./lib/bot-identity";
import { createTranslator } from "./lib/i18n";
import type { StageView } from "./lib/types";

export type WorkspaceArea =
  | "bots"
  | "threads"
  | "gather"
  | "channels"
  | "spaces"
  | "mailbox"
  | "team"
  | "settings";

type WorkspaceRailProps = {
  area: WorkspaceArea;
  /** The selected bot's view, when a bot is open. */
  view?: StageView;
  /** The selected bot (or its parent) is a CMO, which has a Feed. */
  feed?: boolean;
  /** The selected bot's schedule count, once known. */
  schedules?: number | null;
  onHome: () => void;
  onArea: (area: WorkspaceArea) => void;
  onView: (view: "schedule" | "feed") => void;
  onAssistant?: () => void;
  assistantSelected?: boolean;
  assistantOpening?: boolean;
};

/** The rail holds every destination outside the bot list. */
export function WorkspaceRail(props: WorkspaceRailProps) {
  const t = createTranslator();
  const botPage = (view: StageView) =>
    props.area === "bots" && props.view === view ? "page" : undefined;
  const needsBot = (label: string) => (props.view ? label : t("rail.selectBot"));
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
        aria-current={
          props.area === "channels" ||
          (props.area === "bots" && props.view !== "schedule" && props.view !== "feed")
            ? "page"
            : undefined
        }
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
      <button
        type="button"
        class="side-rail-tool"
        aria-label={
          typeof props.schedules === "number"
            ? `${t("rail.schedule")} ${props.schedules}`
            : t("rail.schedule")
        }
        title={needsBot(t("rail.schedule"))}
        aria-current={botPage("schedule")}
        disabled={!props.view}
        onClick={() => props.onView("schedule")}
      >
        <span class="side-rail-icon">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M8 3v4m8-4v4M4 10h16M5 5h14a1 1 0 0 1 1 1v14H4V6a1 1 0 0 1 1-1ZM8 14h3m2 3h3" />
          </svg>
        </span>
        <Show when={props.schedules}>
          <span class="side-rail-count" aria-hidden="true">
            {props.schedules}
          </span>
        </Show>
      </button>
      <Show when={props.feed}>
        <button
          type="button"
          class="side-rail-tool"
          aria-label={t("rail.feed")}
          title={needsBot(t("rail.feed"))}
          aria-current={botPage("feed")}
          disabled={!props.view}
          onClick={() => props.onView("feed")}
        >
          <span class="side-rail-icon">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M4 5h16v14H4zM4 10h16M9 10v9" />
            </svg>
          </span>
        </button>
      </Show>
      <button
        type="button"
        class="side-rail-tool"
        aria-label={t("rail.spaces")}
        title={t("rail.spaces")}
        aria-current={props.area === "spaces" ? "page" : undefined}
        onClick={() => props.onArea("spaces")}
      >
        <span class="side-rail-icon">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z" />
          </svg>
        </span>
      </button>
      <button
        type="button"
        class="side-rail-tool"
        aria-label={t("rail.mailbox")}
        title={t("rail.mailbox")}
        aria-current={props.area === "mailbox" ? "page" : undefined}
        onClick={() => props.onArea("mailbox")}
      >
        <span class="side-rail-icon">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <rect x="3" y="5" width="18" height="14" rx="3" />
            <path d="m3 6 9 7 9-7" />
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
