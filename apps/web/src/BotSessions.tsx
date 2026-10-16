import type { Bot, ChatPreview } from "@hush/contracts";
import { runOutcomeLabel } from "@hush/contracts";
import { createEffect, createMemo, createSignal, createUniqueId, For, on, Show } from "solid-js";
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
  /** Shelves an idle task; offered on each open row while it is not working. */
  onArchive?: (botId: string) => void;
  /** Reinstates a shelved task; offered on each archived row. */
  onRestore?: (botId: string) => void;
  /** The rows are the parent's archived tasks. */
  archived?: boolean;
}) {
  return (
    <Show when={props.sessions.length > 0}>
      <fieldset
        class="bot-session-list"
        aria-label={
          props.archived ? `${props.parent.name} archived tasks` : `${props.parent.name} tasks`
        }
      >
        <For each={props.sessions}>
          {(session) => (
            <div class="bot-session-item" data-task={session.id}>
              <button
                type="button"
                class="bot-session-row"
                aria-label={session.name === "Sub task" ? "Open sub task" : `${session.name} task`}
                aria-current={props.selectedId === session.id ? "page" : undefined}
                onClick={() => props.onSelect(session.id)}
                title={session.task}
                aria-description={
                  props.archived ? undefined : taskDescription(props.previews[session.id])
                }
              >
                <span
                  class="task-state-dot"
                  data-running={taskIsRunning(props.previews[session.id]) || undefined}
                  data-failed={props.previews[session.id]?.run?.status === "failed" || undefined}
                  aria-hidden="true"
                />
                <span class="bot-session-name">{session.name}</span>
                {/* A shelved row shows no state word, as it carries no description. */}
                <span
                  class="bot-session-state"
                  data-idle={
                    props.archived ||
                    taskStatus(props.previews[session.id]) === "Ready" ||
                    undefined
                  }
                  title={
                    runOutcomeLabel(props.previews[session.id]?.run ?? { status: "done" }) ||
                    undefined
                  }
                >
                  {taskStatus(props.previews[session.id])}
                </span>
              </button>
              <Show when={props.onArchive && !taskIsRunning(props.previews[session.id])}>
                <button
                  type="button"
                  class="bot-session-action"
                  aria-label={`Archive ${session.name}`}
                  title="Archive"
                  onClick={() => props.onArchive?.(session.id)}
                >
                  <svg viewBox="0 0 16 16" aria-hidden="true">
                    <path d="M2.5 4.5h11v2h-11zM3.5 6.5v6h9v-6M6.5 9h3" />
                  </svg>
                </button>
              </Show>
              <Show when={props.onRestore}>
                <button
                  type="button"
                  class="bot-session-action"
                  aria-label={`Restore ${session.name}`}
                  title="Restore"
                  onClick={() => props.onRestore?.(session.id)}
                >
                  <svg viewBox="0 0 16 16" aria-hidden="true">
                    <path d="M3.5 8a4.5 4.5 0 1 0 1.3-3.2M3.5 3.5v2.5H6" />
                  </svg>
                </button>
              </Show>
            </div>
          )}
        </For>
      </fieldset>
    </Show>
  );
}

/** A parent's shelved tasks behind one toggle; it opens on its own when one of them is the open chat. */
export function ArchivedSessions(props: {
  parent: Bot;
  sessions: readonly Bot[];
  selectedId?: string;
  previews: Readonly<Record<string, ChatPreview>>;
  onSelect: (botId: string) => void;
  onRestore: (botId: string) => void;
}) {
  const [open, setOpen] = createSignal(false);
  const listId = createUniqueId();
  // Only the selection arriving opens it: the list's other changes keep the owner's choice.
  const holdsSelected = createMemo(() =>
    props.sessions.some((session) => session.id === props.selectedId),
  );
  createEffect(
    on(holdsSelected, (held) => {
      if (held) setOpen(true);
    }),
  );
  return (
    <Show when={props.sessions.length > 0}>
      <div class="bot-session-archived">
        <button
          type="button"
          class="bot-session-archived-toggle"
          data-parent={props.parent.id}
          aria-expanded={open()}
          aria-controls={listId}
          onClick={() => setOpen((value) => !value)}
        >
          Archived <span>{props.sessions.length}</span>
        </button>
        <div id={listId} hidden={!open()}>
          <BotSessionList
            parent={props.parent}
            sessions={props.sessions}
            selectedId={props.selectedId}
            previews={props.previews}
            onSelect={props.onSelect}
            onRestore={props.onRestore}
            archived
          />
        </div>
      </div>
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
