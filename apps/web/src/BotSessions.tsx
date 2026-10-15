import type { Bot, ChatPreview } from "@hush/contracts";
import { runOutcomeLabel } from "@hush/contracts";
import { For, Show } from "solid-js";
import { isStopping } from "./lib/chat-state";
import { awaitsAnswer } from "./lib/question";

export function taskIsRunning(preview: ChatPreview | undefined): boolean {
  return preview?.run?.status === "queued" || preview?.run?.status === "running";
}

/** The row's one word: the owner's turn, the run under way, Done only for a run that achieved its task. */
function taskStatus(preview: ChatPreview | undefined): string {
  const run = preview?.run;
  if (preview?.control?.request || awaitsAnswer(preview)) return "Needs you";
  if (run && isStopping({ run, live: null })) return "Stopping";
  if (run?.status === "queued") return "Queued";
  if (run?.status === "running") return "Working";
  if (!run) return "Ready";
  switch (run.outcome) {
    case "achieved":
      return "Done";
    case "incomplete":
      return "Incomplete";
    case "stopped":
      return "Stopped";
    case "failed":
      return "Failed";
    default:
      return run.status === "failed"
        ? "Failed"
        : run.status === "cancelled"
          ? "Stopped"
          : "Finished";
  }
}

/** The row's word for assistive tech, with why an incomplete task fell short: the title is mouse-only. */
function taskDescription(preview: ChatPreview | undefined): string {
  const word = taskStatus(preview);
  const why = word === "Incomplete" && preview?.run ? runOutcomeLabel(preview.run) : "";
  return why ? `${word}. ${why}` : word;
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
              aria-description={taskDescription(props.previews[session.id])}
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
                title={
                  runOutcomeLabel(props.previews[session.id]?.run ?? { status: "done" }) ||
                  undefined
                }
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
      fallback={<span title={props.parent.name}>{props.parent.name}</span>}
    >
      <span class="bot-session-breadcrumb">
        <button
          type="button"
          onClick={() => props.onParent()}
          title={`Return to ${props.parent.name}`}
          aria-label={`Return to ${props.parent.name}`}
        >
          {props.session.threadSourceMessageId ? props.parent.name : "Parent"}
        </button>
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <path d="m6 4 4 4-4 4" />
        </svg>
        <span title={props.session.name}>{props.session.name}</span>
      </span>
    </Show>
  );
}
