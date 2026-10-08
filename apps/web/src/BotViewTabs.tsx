import type { StageView, ViewCounts } from "./BotChatItem";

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

/** The selected bot's schedule and shared workspace pages live below New bot. */
export function BotViewTabs({
  view,
  counts,
  botName,
  disabled,
  onView,
  onSpaces,
  onMailbox,
  mailboxActive = false,
  spacesActive = false,
}: BotViewTabsProps) {
  return (
    <nav className="bot-view-tabs" aria-label="Bot views">
      <button
        type="button"
        className="bot-view-tab"
        aria-current={!spacesActive && !mailboxActive && view === "schedule" ? "page" : undefined}
        disabled={disabled}
        title={botName ? `${botName} · Schedule` : "Select a bot first"}
        onClick={() => onView("schedule")}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M8 3v4m8-4v4M4 10h16M5 5h14a1 1 0 0 1 1 1v14H4V6a1 1 0 0 1 1-1ZM8 14h3m2 3h3" />
        </svg>
        <span>Schedule</span>
        {typeof counts?.schedules === "number" ? (
          <>
            {" "}
            <span className="bot-view-tab-count">{counts.schedules}</span>
          </>
        ) : null}
      </button>
      <button
        type="button"
        className="bot-view-tab"
        aria-current={spacesActive ? "page" : undefined}
        title="Workspace spaces"
        onClick={onSpaces}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z" />
        </svg>
        <span>Spaces</span>
      </button>
      {onMailbox ? (
        <button
          type="button"
          className="bot-view-tab"
          aria-current={mailboxActive ? "page" : undefined}
          title="Workspace mailbox"
          onClick={onMailbox}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <rect x="3" y="5" width="18" height="14" rx="3" />
            <path d="m3 6 9 7 9-7" />
          </svg>
          <span>Mailbox</span>
        </button>
      ) : null}
    </nav>
  );
}
