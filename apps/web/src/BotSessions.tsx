import type { Bot, ChatPreview } from "@hush/contracts";

export function taskIsRunning(preview: ChatPreview | undefined): boolean {
  return preview?.run?.status === "queued" || preview?.run?.status === "running";
}

function taskStatus(preview: ChatPreview | undefined): string {
  if (preview?.control?.request) return "Needs you";
  if (preview?.run?.status === "queued") return "Queued";
  if (preview?.run?.status === "running") return "Working";
  if (preview?.run?.status === "failed") return "Failed";
  if (preview?.run?.status === "cancelled") return "Stopped";
  if (preview?.run?.status === "done") return "Done";
  return "Ready";
}

export function BotSessionList({
  parent,
  sessions,
  selectedId,
  previews,
  onSelect,
}: {
  parent: Bot;
  sessions: readonly Bot[];
  selectedId?: string;
  previews: Readonly<Record<string, ChatPreview>>;
  onSelect: (botId: string) => void;
}) {
  if (sessions.length === 0) return null;
  return (
    <fieldset className="bot-session-list" aria-label={`${parent.name} tasks`}>
      {sessions.map((session) => (
        <button
          key={session.id}
          type="button"
          className="bot-session-row"
          aria-label={session.name === "Sub task" ? "Open sub task" : `${session.name} task`}
          aria-current={selectedId === session.id ? "page" : undefined}
          onClick={() => onSelect(session.id)}
          title={session.task}
          aria-description={taskStatus(previews[session.id])}
        >
          <span
            className="task-state-dot"
            data-running={taskIsRunning(previews[session.id]) || undefined}
            data-failed={previews[session.id]?.run?.status === "failed" || undefined}
            aria-hidden="true"
          />
          <span className="bot-session-name">{session.name}</span>
          <span
            className="bot-session-state"
            data-idle={taskStatus(previews[session.id]) === "Ready" || undefined}
          >
            {taskStatus(previews[session.id])}
          </span>
        </button>
      ))}
    </fieldset>
  );
}

/** Task navigation lives in the sidebar; this breadcrumb keeps the current context light. */
export function BotSessionBreadcrumb({
  parent,
  session,
  onParent,
}: {
  parent: Bot;
  session: Bot;
  onParent: () => void;
}) {
  if (!session.parentBotId) return <>{parent.name}</>;
  return (
    <span className="bot-session-breadcrumb">
      <button
        type="button"
        onClick={onParent}
        title={`Return to ${parent.name}`}
        aria-label={`Return to ${parent.name}`}
      >
        Parent
      </button>
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <path d="m6 4 4 4-4 4" />
      </svg>
      <span title={session.name}>{session.name}</span>
    </span>
  );
}

export function SubTaskButton({ busy, onCreate }: { busy: boolean; onCreate: () => void }) {
  return (
    <button
      type="button"
      className="bot-session-add"
      onClick={onCreate}
      disabled={busy}
      aria-busy={busy}
      aria-label="Sub task"
      title="Open a separate chat for this bot"
    >
      {busy ? (
        <span className="task-state-dot" data-running aria-hidden="true" />
      ) : (
        <svg viewBox="0 0 20 20" aria-hidden="true">
          <path d="M10 4v12M4 10h12" />
        </svg>
      )}
      <span>{busy ? "Opening…" : "Sub task"}</span>
    </button>
  );
}
