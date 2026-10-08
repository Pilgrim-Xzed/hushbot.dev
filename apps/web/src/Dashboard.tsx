import type { Bot, ChatPreview } from "@hush/contracts";
import type { Ref } from "react";
import { useId, useState } from "react";
import { botArt, botIdentityLabel } from "./lib/bot-identity";

type DashboardProps = {
  bots: readonly Bot[];
  previews: Record<string, ChatPreview>;
  loading: boolean;
  failed: boolean;
  modelConnected: boolean;
  workspaceName?: string;
  headingRef?: Ref<HTMLHeadingElement>;
  onOpenBot: (id: string) => void;
  onCreateBot: () => void;
};

type BotActivity = {
  label: string;
  action: string;
  tone: "quiet" | "active" | "attention" | "failed";
  rank: number;
};

type ActivityFilter = "all" | "active" | "attention";

function botActivity(preview: ChatPreview | undefined): BotActivity {
  if (preview?.control.request)
    return { label: "Needs you", action: "Review request", tone: "attention", rank: 0 };
  const active = preview?.run?.status === "queued" || preview?.run?.status === "running";
  if (active && preview?.control.holder === "owner")
    return { label: "Paused for you", action: "Open workspace", tone: "attention", rank: 0 };
  if (preview?.run?.status === "failed")
    return { label: "Reply failed", action: "Review conversation", tone: "failed", rank: 1 };
  if (preview?.run?.status === "queued")
    return { label: "Queued", action: "View progress", tone: "active", rank: 2 };
  if (preview?.run?.status === "running")
    return { label: "Working", action: "View progress", tone: "active", rank: 2 };
  if (preview?.run?.status === "cancelled")
    return { label: "Stopped", action: "Continue conversation", tone: "quiet", rank: 3 };
  if (preview?.message)
    return { label: "Idle", action: "Continue conversation", tone: "quiet", rank: 3 };
  return preview
    ? { label: "New", action: "Start a conversation", tone: "quiet", rank: 4 }
    : { label: "No preview yet", action: "Open conversation", tone: "quiet", rank: 4 };
}

function recentActivity(bot: Bot, preview: ChatPreview | undefined): string {
  const dates = [bot.createdAt, preview?.message?.createdAt, preview?.run?.createdAt].filter(
    (date): date is string => Boolean(date),
  );
  return dates.reduce(
    (latest, date) => (new Date(date).getTime() > new Date(latest).getTime() ? date : latest),
    bot.createdAt,
  );
}

function previewText(bot: Bot, preview: ChatPreview | undefined): string {
  const message =
    preview?.control.request?.reason ||
    preview?.message?.blocks
      .flatMap((block) => (block.kind === "text" ? [block.text] : []))
      .join("\n")
      .trim();
  const fallback = preview?.run
    ? "Open the conversation to see the latest run."
    : preview
      ? "A fresh conversation starts here."
      : "Open this bot to pick up the conversation.";
  const text = message || bot.description || fallback;
  // A short, inert preview: keep the words without exposing common Markdown markers.
  const line = text
    .replace(/^ {0,3}(?:`{3,}|~{3,}).*$/gm, "")
    .replace(/^ {0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/gm, "")
    .replace(/^ {0,3}(?:#{1,6}\s+|>\s?|(?:[-+*]|\d+[.)])\s+(?:\[[ xX]\]\s+)?)/gm, "")
    .replace(/!?\[([^\]\n]+)\]\((?:[^()\n]|\([^()\n]*\))*\)/g, "$1")
    .replace(/(`+)([^`]+)\1/g, "$2")
    .replace(/(\*\*|__|~~)(?=\S)(.+?)\1/g, "$2")
    .replace(/(^|[\s([])([*_])(?=\S)(.+?)\2(?=$|[\s)\],.!?:;])/g, "$1$3")
    .replace(/\s+/g, " ")
    .trim();
  return line.length > 180 ? `${line.slice(0, 177)}…` : line;
}

export function Dashboard({
  bots,
  previews,
  loading,
  failed,
  modelConnected,
  workspaceName,
  headingRef,
  onOpenBot,
  onCreateBot,
}: DashboardProps) {
  const id = useId();
  const [filter, setFilter] = useState<ActivityFilter>("all");
  const known = !loading && !failed;
  const rows = bots
    .map((bot) => ({
      bot,
      activity: botActivity(previews[bot.id]),
      at: recentActivity(bot, previews[bot.id]),
    }))
    .sort(
      (a, b) =>
        a.activity.rank - b.activity.rank || new Date(b.at).getTime() - new Date(a.at).getTime(),
    );
  const working = rows.filter(({ activity }) => activity.tone === "active").length;
  const attention = rows.filter(
    ({ activity }) => activity.tone === "attention" || activity.tone === "failed",
  ).length;
  const activityKnown = bots.every((bot) => previews[bot.id] !== undefined);
  const visibleRows = rows.filter(
    ({ activity }) =>
      filter === "all" ||
      (filter === "active"
        ? activity.tone === "active"
        : activity.tone === "attention" || activity.tone === "failed"),
  );
  const sectionTitle =
    filter === "active" ? "Working now" : filter === "attention" ? "Needs attention" : "Your bots";

  return (
    <div className="dashboard">
      <section className="dashboard-overview" aria-label="Workspace status">
        <div className="dashboard-intro">
          <div className="dashboard-identity">
            <p className="dashboard-eyebrow">Workspace</p>
            <h1 ref={headingRef} tabIndex={-1}>
              {workspaceName || "Your workspace."}
            </h1>
            <p className="dashboard-connection" data-connected={modelConnected || undefined}>
              {modelConnected ? "Model connected" : "No model connected"}
            </p>
          </div>
          {known && bots.length > 0 ? (
            <button type="button" className="dashboard-create" onClick={onCreateBot}>
              <Plus />
              Create a bot
            </button>
          ) : null}
        </div>
        <div className="dashboard-toolbar">
          {known && bots.length > 0 ? (
            <fieldset className="dashboard-filters" aria-label="Filter bots">
              <button
                type="button"
                className="dashboard-filter"
                aria-label={`All bots (${bots.length})`}
                aria-controls={`${id}-bots-region`}
                aria-pressed={filter === "all"}
                onClick={() => setFilter("all")}
              >
                All bots <span>{bots.length}</span>
              </button>
              <button
                type="button"
                className="dashboard-filter"
                aria-label={`Working bots (${working || activityKnown ? working : "activity unavailable"})`}
                aria-controls={`${id}-bots-region`}
                aria-pressed={filter === "active"}
                onClick={() => setFilter("active")}
              >
                Working <span>{working || activityKnown ? working : "—"}</span>
              </button>
              <button
                type="button"
                className="dashboard-filter"
                aria-label={`Needs attention (${attention || activityKnown ? attention : "activity unavailable"})`}
                aria-controls={`${id}-bots-region`}
                aria-pressed={filter === "attention"}
                onClick={() => setFilter("attention")}
              >
                Needs attention <span>{attention || activityKnown ? attention : "—"}</span>
              </button>
            </fieldset>
          ) : null}
        </div>
        {known && !activityKnown ? (
          <p className="dashboard-activity-pending">Activity not available yet</p>
        ) : null}
      </section>
      <section className="dashboard-bots" id={`${id}-bots-region`} aria-labelledby={`${id}-bots`}>
        <h2 id={`${id}-bots`} className="sr-only">
          {sectionTitle}
        </h2>
        {failed ? (
          <p className="dashboard-notice" role="alert">
            Couldn’t load your bots. Reload to try again.
          </p>
        ) : loading ? (
          <p className="dashboard-notice" role="status">
            Opening your workspace…
          </p>
        ) : bots.length === 0 ? (
          <div className="dashboard-empty">
            <BotIcon />
            <h3>Create your first bot.</h3>
            <p>Choose a character and give it a task.</p>
            <button type="button" className="dashboard-create" onClick={onCreateBot}>
              <Plus />
              Create a bot
            </button>
          </div>
        ) : visibleRows.length === 0 ? (
          <div className="dashboard-empty" role="status">
            {filter === "attention" ? <Check /> : <Activity />}
            <h3>
              {!activityKnown
                ? "Still catching up."
                : filter === "attention"
                  ? "You’re all caught up."
                  : "A quiet moment."}
            </h3>
            <p>
              {!activityKnown
                ? "Activity is still loading for some bots."
                : filter === "attention"
                  ? "Nothing needs your attention right now."
                  : "Your bots are ready for their next task."}
            </p>
            <button
              type="button"
              className="dashboard-text-button"
              onClick={() => setFilter("all")}
            >
              View all bots <Arrow />
            </button>
          </div>
        ) : (
          <ul className="dashboard-bot-list">
            {visibleRows.map(({ bot, activity, at }) => {
              const statusId = `${id}-${bot.id}-status`;
              return (
                <li key={bot.id}>
                  <button
                    type="button"
                    className="dashboard-bot"
                    data-tone={activity.tone}
                    onClick={() => onOpenBot(bot.id)}
                    aria-label={`Open ${bot.name}`}
                    aria-describedby={statusId}
                  >
                    <span className="dashboard-bot-icon">
                      <img src={botArt(bot)} alt="" loading="lazy" />
                    </span>
                    <span className="dashboard-bot-main">
                      <span className="dashboard-bot-identity">
                        <span className="dashboard-bot-name">{bot.name}</span>
                        <span className="dashboard-bot-kind">{botIdentityLabel(bot)}</span>
                      </span>
                      <span className="dashboard-bot-preview">
                        {previewText(bot, previews[bot.id])}
                      </span>
                    </span>
                    <span className="dashboard-bot-meta">
                      <span className="dashboard-bot-status" id={statusId}>
                        {activity.label}
                      </span>
                      <time dateTime={at}>
                        {new Intl.DateTimeFormat(undefined, {
                          month: "short",
                          day: "numeric",
                        }).format(new Date(at))}
                      </time>
                    </span>
                    <span className="dashboard-bot-action">
                      <span className="sr-only">{activity.action}</span>
                      <Arrow />
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}

function BotIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <rect x="4" y="7" width="16" height="13" rx="3" />
      <path d="M12 3v4M8 12v2m8-2v2M9 17h6M2 11v5m20-5v5" />
    </svg>
  );
}

function Activity() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M3 12h4l3-7 4 14 3-7h4" />
    </svg>
  );
}

function Check() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="m9 7 2 2 4-4M5 13h14M5 18h14" />
    </svg>
  );
}

function Arrow() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="m9 5 7 7-7 7" />
    </svg>
  );
}

function Plus() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}
