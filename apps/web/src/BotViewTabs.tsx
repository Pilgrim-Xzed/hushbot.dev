import { mergeProps, Show } from "solid-js";
import type { StageView, ViewCounts } from "./lib/types";

type BotViewTabsProps = {
  view?: StageView;
  counts?: ViewCounts;
  botName?: string;
  disabled?: boolean;
  onView: (view: "schedule") => void;
  onSpaces: () => void;
  onMailbox?: () => void;
  mailboxActive?: boolean;
  spacesActive?: boolean;
};

/** The selected bot's schedule and shared workspace pages live below the assistant. */
export function BotViewTabs(rawProps: BotViewTabsProps) {
  const props = mergeProps({ mailboxActive: false, spacesActive: false }, rawProps);
  return (
    <nav class="bot-view-tabs" aria-label="Bot views">
      <button
        type="button"
        class="bot-view-tab"
        aria-current={
          !props.spacesActive && !props.mailboxActive && props.view === "schedule"
            ? "page"
            : undefined
        }
        disabled={props.disabled}
        title={props.botName ? `${props.botName} · Schedule` : "Select a bot first"}
        onClick={() => props.onView("schedule")}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M8 3v4m8-4v4M4 10h16M5 5h14a1 1 0 0 1 1 1v14H4V6a1 1 0 0 1 1-1ZM8 14h3m2 3h3" />
        </svg>
        <span>Schedule</span>
        <Show when={typeof props.counts?.schedules === "number"}>
          {" "}
          <span class="bot-view-tab-count">{props.counts?.schedules}</span>
        </Show>
      </button>
      <button
        type="button"
        class="bot-view-tab"
        aria-current={props.spacesActive ? "page" : undefined}
        title="Workspace spaces"
        onClick={() => props.onSpaces()}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z" />
        </svg>
        <span>Spaces</span>
      </button>
      <Show when={props.onMailbox}>
        <button
          type="button"
          class="bot-view-tab"
          aria-current={props.mailboxActive ? "page" : undefined}
          title="Workspace mailbox"
          onClick={() => props.onMailbox?.()}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <rect x="3" y="5" width="18" height="14" rx="3" />
            <path d="m3 6 9 7 9-7" />
          </svg>
          <span>Mailbox</span>
        </button>
      </Show>
    </nav>
  );
}
