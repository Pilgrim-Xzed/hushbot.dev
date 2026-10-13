import type { Bot, ChatPreview } from "@hush/contracts";
import { For, Show } from "solid-js";
import { headerName } from "./lib/bot-identity";
import { awaitsAnswer } from "./lib/question";

export function taskIsRunning(preview: ChatPreview | undefined): boolean {
  return preview?.run?.status === "queued" || preview?.run?.status === "running";
}

function taskStatus(preview: ChatPreview | undefined): string {
  if (preview?.control?.request || awaitsAnswer(preview)) return "Needs you";
  if (preview?.run?.status === "queued") return "Queued";
  if (preview?.run?.status === "running") return "Working";
  if (preview?.run?.status === "failed") return "Failed";
  if (preview?.run?.status === "cancelled") return "Stopped";
  if (preview?.run?.status === "done") return "Done";
  return "Ready";
}

export function BotSessionList(props: {
  parent: Bot;
  sessions: readonly Bot[];
  selectedId?: string;
  previews: Readonly<Record<string, ChatPreview>>;
  onSelect: (botId: string) => void;
}) {
  return (
    <Show when={props.sessions.length > 0}>
      <fieldset class="bot-session-list" aria-label={`${props.parent.name} tasks`}>
        <For each={props.sessions}>
          {(session) => (
            <button
              type="button"
              class="bot-session-row"
              aria-label={session.name === "Sub task" ? "Open sub task" : `${session.name} task`}
              aria-current={props.selectedId === session.id ? "page" : undefined}
              onClick={() => props.onSelect(session.id)}
              title={session.task}
              aria-description={taskStatus(props.previews[session.id])}
            >
              <span
                class="task-state-dot"
                data-running={taskIsRunning(props.previews[session.id]) || undefined}
                data-failed={props.previews[session.id]?.run?.status === "failed" || undefined}
                aria-hidden="true"
              />
              <span class="bot-session-name">{session.name}</span>
              <span
                class="bot-session-state"
                data-idle={taskStatus(props.previews[session.id]) === "Ready" || undefined}
              >
                {taskStatus(props.previews[session.id])}
              </span>
            </button>
          )}
        </For>
      </fieldset>
    </Show>
  );
}

/** Task navigation lives in the sidebar; this breadcrumb keeps the current context light. */
export function BotSessionBreadcrumb(props: { parent: Bot; session: Bot; onParent: () => void }) {
  return (
    <Show
      when={props.session.parentBotId}
      fallback={<span title={props.parent.name}>{headerName(props.parent.name)}</span>}
    >
      <span class="bot-session-breadcrumb">
        <button
          type="button"
          onClick={() => props.onParent()}
          title={`Return to ${props.parent.name}`}
          aria-label={`Return to ${props.parent.name}`}
        >
          Parent
        </button>
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <path d="m6 4 4 4-4 4" />
        </svg>
        <span title={props.session.name}>{headerName(props.session.name)}</span>
      </span>
    </Show>
  );
}

export function SubTaskButton(props: { busy: boolean; onCreate: () => void }) {
  return (
    <button
      type="button"
      class="bot-session-add"
      onClick={() => props.onCreate()}
      disabled={props.busy}
      aria-busy={props.busy}
      aria-label="Sub task"
      title="Open a separate chat for this bot"
    >
      <Show
        when={props.busy}
        fallback={
          <svg viewBox="0 0 20 20" aria-hidden="true">
            <path d="M10 4v12M4 10h12" />
          </svg>
        }
      >
        <span class="task-state-dot" data-running aria-hidden="true" />
      </Show>
      <span>{props.busy ? "Opening…" : "Sub task"}</span>
    </button>
  );
}
