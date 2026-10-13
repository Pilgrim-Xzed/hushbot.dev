import type { BotTemplateId } from "@hush/contracts";
import { For } from "solid-js";
import { CMO_STARTER_IDS, CMO_WORKFLOWS } from "./cmo-workflows";

const STARTERS = [
  {
    label: "Think it through",
    text: "Help me think through an idea. Start by asking what I have in mind.",
    path: "M9 18h6m-5 3h4M8 14a6 6 0 1 1 8 0c-1 1-1 2-1 2H9s0-1-1-2Z",
  },
  {
    label: "Make a plan",
    text: "Help me turn a goal into a clear, practical plan.",
    path: "M9 5h11M9 12h11M9 19h11M3 5h1M3 12h1M3 19h1",
  },
  {
    label: "Explore a question",
    text: "Help me explore a question from different perspectives.",
    path: "m12 3 9 5-9 5-9-5 9-5Zm-9 10 9 5 9-5M3 17l9 5 9-5",
  },
] as const;

// In the chips' own order, not the menu's.
const CMO_STARTERS = CMO_STARTER_IDS.map(
  (id) => CMO_WORKFLOWS.find((workflow) => workflow.id === id) ?? CMO_WORKFLOWS[0],
);

function focusComposer(): void {
  document.querySelector<HTMLTextAreaElement>(".message-composer-input")?.focus();
}

/** Openers for an empty chat: each fills an empty draft, then hands focus to the composer. */
export function ChatStarters(props: {
  templateId?: BotTemplateId;
  onPick: (text: string) => void;
}) {
  return (
    <section class="chat-starters" aria-label="Conversation starters">
      <For each={props.templateId === "cmo" ? CMO_STARTERS : STARTERS}>
        {(starter) => (
          <button
            type="button"
            onClick={() => {
              props.onPick(starter.text);
              focusComposer();
            }}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d={starter.path} />
            </svg>
            <span>{starter.label}</span>
          </button>
        )}
      </For>
    </section>
  );
}
