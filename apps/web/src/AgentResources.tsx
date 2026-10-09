import type { Bot } from "@hush/contracts";
import { createMemo, createSignal, createUniqueId } from "solid-js";
import { AgentCardsPanel } from "./AgentCardsPanel";
import { createModalDialog, Keyed } from "./lib/solid";
import type { WorkspaceCards } from "./lib/workspace-cards";
import { ResourceIcon } from "./resource-ui";

export function AgentResources(props: {
  bots: readonly Bot[];
  cards: WorkspaceCards;
  onClose: () => void;
}) {
  const id = createUniqueId();
  let dialog: HTMLDialogElement | undefined;
  let close: HTMLButtonElement | undefined;
  const roots = createMemo(() => props.bots.filter((bot) => !bot.parentBotId));
  const [busy, setBusy] = createSignal(false);
  createModalDialog(() => dialog, {
    open: () => true,
    onRequestClose: () => {
      if (!busy()) props.onClose();
    },
    initialFocus: () => close,
  });
  return (
    <dialog
      ref={dialog}
      class="agent-resources-dialog"
      aria-labelledby={`${id}-title`}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          if (!busy()) props.onClose();
        }
        if (event.key !== "Tab") return;
        const controls = [
          ...(dialog?.querySelectorAll<HTMLElement>(
            "button:not(:disabled), input:not(:disabled), select:not(:disabled), a[href], summary",
          ) ?? []),
        ];
        const visibleControls = controls.filter(
          (control) => !control.closest("details:not([open])") || control.tagName === "SUMMARY",
        );
        const index = visibleControls.indexOf(document.activeElement as HTMLElement);
        if (
          (event.shiftKey && index <= 0) ||
          (!event.shiftKey && index === visibleControls.length - 1)
        ) {
          event.preventDefault();
          visibleControls[event.shiftKey ? visibleControls.length - 1 : 0]?.focus();
        }
      }}
    >
      <header class="agent-resources-heading">
        <div>
          <span class="resource-eyebrow">Your workspace</span>
          <h2 id={`${id}-title`}>Cards</h2>
        </div>
        <button
          ref={close}
          type="button"
          class="icon-btn"
          aria-label="Close agent resources"
          onClick={() => props.onClose()}
          disabled={busy()}
        >
          <ResourceIcon kind="close" />
        </button>
      </header>
      <div class="agent-resources-content">
        <Keyed by={() => props.cards.ownerId}>
          {() => <AgentCardsPanel bots={roots()} model={props.cards} onBusyChange={setBusy} />}
        </Keyed>
      </div>
      <footer class="agent-resources-footnote">
        Workspace cards. Assign each one to the bots you choose.
      </footer>
    </dialog>
  );
}
