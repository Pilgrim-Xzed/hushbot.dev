import type { Bot } from "@hush/contracts";
import { useEffect, useId, useRef, useState } from "react";
import { AgentCardsPanel } from "./AgentCardsPanel";
import type { WorkspaceCards } from "./lib/workspace-cards";
import { ResourceIcon } from "./resource-ui";

export function AgentResources({
  bots,
  cards,
  onClose,
}: {
  bots: readonly Bot[];
  cards: WorkspaceCards;
  onClose: () => void;
}) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const roots = bots.filter((bot) => !bot.parentBotId);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const node = dialog.current;
    if (!node) return;
    const previous = document.activeElement;
    if (typeof node.showModal === "function") node.showModal();
    else node.setAttribute("open", "");
    close.current?.focus();
    return () => {
      if (typeof node.close === "function") node.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);
  return (
    <dialog
      ref={dialog}
      className="agent-resources-dialog"
      aria-labelledby={`${id}-title`}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          if (!busy) onClose();
        }
        if (event.key !== "Tab") return;
        const controls = [
          ...(dialog.current?.querySelectorAll<HTMLElement>(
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
      <header className="agent-resources-heading">
        <div>
          <span className="resource-eyebrow">Your workspace</span>
          <h2 id={`${id}-title`}>Cards</h2>
        </div>
        <button
          ref={close}
          type="button"
          className="icon-btn"
          aria-label="Close agent resources"
          onClick={onClose}
          disabled={busy}
        >
          <ResourceIcon kind="close" />
        </button>
      </header>
      <div className="agent-resources-content">
        <AgentCardsPanel key={cards.ownerId} bots={roots} model={cards} onBusyChange={setBusy} />
      </div>
      <footer className="agent-resources-footnote">
        Workspace cards. Assign each one to the bots you choose.
      </footer>
    </dialog>
  );
}
