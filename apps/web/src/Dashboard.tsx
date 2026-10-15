import type { Bot, ChatPreview } from "@hush/contracts";
import { createMemo, createSignal, createUniqueId, For, Match, Show, Switch } from "solid-js";
import { botArt } from "./lib/bot-identity";
import { isRunActive } from "./lib/chat-state";
import { awaitsAnswer, introducing, messageSummary } from "./lib/question";

type DashboardProps = {
  bots: readonly Bot[];
  previews: Record<string, ChatPreview>;
  loading: boolean;
  failed: boolean;
  modelConnected: boolean;
  workspaceName?: string;
  headingRef?: (element: HTMLHeadingElement) => void;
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

type Row = { bot: Bot; activity: BotActivity; at: string };

function botActivity(preview: ChatPreview | undefined): BotActivity {
  if (preview?.control.request)
    return { label: "Needs you", action: "Review request", tone: "attention", rank: 0 };
  const active = preview?.run?.status === "queued" || preview?.run?.status === "running";
  if (active && preview?.control.holder === "owner")
    return { label: "Paused for you", action: "Open workspace", tone: "attention", rank: 0 };
  if (awaitsAnswer(preview))
    return { label: "Needs you", action: "Answer question", tone: "attention", rank: 0 };
  if (preview?.run?.status === "failed")
    return { label: "Reply failed", action: "Review conversation", tone: "failed", rank: 1 };
  if (preview?.run?.status === "queued")
    return { label: "Queued", action: "View progress", tone: "active", rank: 2 };
  if (preview?.run?.status === "running")
    return { label: "Working", action: "View progress", tone: "active", rank: 2 };
  if (preview?.run?.status === "cancelled")
    return { label: "Stopped", action: "Continue conversation", tone: "quiet", rank: 3 };
  // A new bot that has only introduced itself is still new.
  if (preview?.message && !introducing(preview))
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
  // Prose of the reply still being written is held back; an earlier reply stays readable.
  const replyActive =
    preview?.message?.runId !== undefined &&
    preview.message.runId === preview.run?.id &&
    isRunActive({ run: preview.run, live: null });
  const message =
    preview?.control.request?.reason ||
    (preview?.message && messageSummary(preview.message, replyActive));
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

export function Dashboard(props: DashboardProps) {
  const id = createUniqueId();
  const [filter, setFilter] = createSignal<ActivityFilter>("all");
  const known = () => !props.loading && !props.failed;
  const rows = createMemo<Row[]>(() =>
    props.bots
      .map((bot) => ({
        bot,
        activity: botActivity(props.previews[bot.id]),
        at: recentActivity(bot, props.previews[bot.id]),
      }))
      .sort(
        (a, b) =>
          a.activity.rank - b.activity.rank || new Date(b.at).getTime() - new Date(a.at).getTime(),
      ),
  );
  const working = createMemo(
    () => rows().filter(({ activity }) => activity.tone === "active").length,
  );
  const attention = createMemo(
    () =>
      rows().filter(({ activity }) => activity.tone === "attention" || activity.tone === "failed")
        .length,
  );
  const activityKnown = createMemo(() =>
    props.bots.every((bot) => props.previews[bot.id] !== undefined),
  );
  const visibleRows = createMemo(() =>
    rows().filter(
      ({ activity }) =>
        filter() === "all" ||
        (filter() === "active"
          ? activity.tone === "active"
          : activity.tone === "attention" || activity.tone === "failed"),
    ),
  );
  // Rows are keyed by the bot itself, so a preview update never remounts a row.
  const visibleBots = createMemo(() => visibleRows().map((row) => row.bot));
  const rowOf = (bot: Bot): Row =>
    rows().find((row) => row.bot.id === bot.id) ?? {
      bot,
      activity: botActivity(undefined),
      at: bot.createdAt,
    };
  const sectionTitle = () =>
    filter() === "active"
      ? "Working now"
      : filter() === "attention"
        ? "Needs attention"
        : "Your bots";

  return (
    <div class="dashboard">
      <section class="dashboard-overview" aria-label="Workspace status">
        <div class="dashboard-intro">
          <div class="dashboard-identity">
            <span class="dashboard-workspace-icon">
              <Workspace />
            </span>
            <h1 ref={(element) => props.headingRef?.(element)} tabindex={-1}>
              {props.workspaceName || "Your workspace."}
            </h1>
          </div>
          <div class="dashboard-header-actions">
            <p class="dashboard-connection" data-connected={props.modelConnected || undefined}>
              {props.modelConnected ? "Model connected" : "No model connected"}
            </p>
            <Show when={known() && props.bots.length > 0}>
              <button type="button" class="dashboard-create" onClick={() => props.onCreateBot()}>
                <Plus />
                Create a bot
              </button>
            </Show>
          </div>
        </div>
        <div class="dashboard-toolbar">
          <Show when={known() && props.bots.length > 0}>
            <fieldset class="dashboard-filters" aria-label="Filter bots">
              <button
                type="button"
                class="dashboard-filter"
                aria-label={`All bots (${props.bots.length})`}
                aria-controls={`${id}-bots-region`}
                aria-pressed={filter() === "all"}
                onClick={() => setFilter("all")}
              >
                All bots <span>{props.bots.length}</span>
              </button>
              <button
                type="button"
                class="dashboard-filter"
                aria-label={`Working bots (${working() || activityKnown() ? working() : "activity unavailable"})`}
                aria-controls={`${id}-bots-region`}
                aria-pressed={filter() === "active"}
                onClick={() => setFilter("active")}
              >
                Working <span>{working() || activityKnown() ? working() : "—"}</span>
              </button>
              <button
                type="button"
                class="dashboard-filter"
                aria-label={`Needs attention (${attention() || activityKnown() ? attention() : "activity unavailable"})`}
                aria-controls={`${id}-bots-region`}
                aria-pressed={filter() === "attention"}
                onClick={() => setFilter("attention")}
              >
                Needs attention <span>{attention() || activityKnown() ? attention() : "—"}</span>
              </button>
            </fieldset>
          </Show>
        </div>
        <Show when={known() && !activityKnown()}>
          <p class="dashboard-activity-pending">Activity not available yet</p>
        </Show>
      </section>
      <section class="dashboard-bots" id={`${id}-bots-region`} aria-labelledby={`${id}-bots`}>
        <h2 id={`${id}-bots`} class="sr-only">
          {sectionTitle()}
        </h2>
        <Switch
          fallback={
            <ul class="dashboard-bot-list">
              <For each={visibleBots()}>
                {(bot) => {
                  const row = () => rowOf(bot);
                  const statusId = `${id}-${bot.id}-status`;
                  return (
                    <li>
                      <button
                        type="button"
                        class="dashboard-bot"
                        data-tone={row().activity.tone}
                        onClick={() => props.onOpenBot(bot.id)}
                        aria-label={`Open ${bot.name}`}
                        aria-describedby={statusId}
                      >
                        <span class="dashboard-bot-icon">
                          <img src={botArt(bot)} alt="" loading="lazy" />
                        </span>
                        <span class="dashboard-bot-main">
                          <span class="dashboard-bot-identity">
                            <span class="dashboard-bot-name">{bot.name}</span>
                          </span>
                          <span class="dashboard-bot-preview">
                            {previewText(bot, props.previews[bot.id])}
                          </span>
                        </span>
                        <span class="dashboard-bot-meta">
                          <span class="dashboard-bot-status" id={statusId}>
                            {row().activity.label}
                          </span>
                          <time datetime={row().at}>
                            {new Intl.DateTimeFormat(undefined, {
                              month: "short",
                              day: "numeric",
                            }).format(new Date(row().at))}
                          </time>
                        </span>
                        <span class="dashboard-bot-action">
                          <span class="sr-only">{row().activity.action}</span>
                          <Arrow />
                        </span>
                      </button>
                    </li>
                  );
                }}
              </For>
            </ul>
          }
        >
          <Match when={props.failed}>
            <p class="dashboard-notice" role="alert">
              Couldn’t load your bots. Reload to try again.
            </p>
          </Match>
          <Match when={props.loading}>
            <p class="dashboard-notice" role="status">
              Opening your workspace…
            </p>
          </Match>
          <Match when={props.bots.length === 0}>
            <div class="dashboard-first">
              <span class="dashboard-first-icon">
                <img src={botArt({ character: "hush" })} alt="" />
              </span>
              <div class="dashboard-first-copy">
                <h3>Create your first bot.</h3>
                <p>Choose a character and give it a task.</p>
                <button type="button" class="dashboard-create" onClick={() => props.onCreateBot()}>
                  <Plus />
                  Create a bot
                </button>
              </div>
            </div>
          </Match>
          <Match when={visibleRows().length === 0}>
            <div class="dashboard-empty" role="status">
              <Show when={filter() === "attention"} fallback={<Activity />}>
                <Check />
              </Show>
              <h3>
                {!activityKnown()
                  ? "Still catching up."
                  : filter() === "attention"
                    ? "You’re all caught up."
                    : "A quiet moment."}
              </h3>
              <p>
                {!activityKnown()
                  ? "Activity is still loading for some bots."
                  : filter() === "attention"
                    ? "Nothing needs your attention right now."
                    : "Your bots are ready for their next task."}
              </p>
              <button type="button" class="dashboard-text-button" onClick={() => setFilter("all")}>
                View all bots <Arrow />
              </button>
            </div>
          </Match>
        </Switch>
      </section>
    </div>
  );
}

function Workspace() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <rect x="4" y="4" width="6" height="6" rx="1" />
      <rect x="14" y="4" width="6" height="6" rx="1" />
      <rect x="4" y="14" width="6" height="6" rx="1" />
      <rect x="14" y="14" width="6" height="6" rx="1" />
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
