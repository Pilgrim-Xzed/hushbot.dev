import { useEffect, useId, useRef, useState } from "react";

export type WorkspaceCommand = {
  id: string;
  label: string;
  detail: string;
  keywords?: string;
  image?: string;
  onSelect: () => void;
};

type CommandPaletteProps = {
  commands: readonly WorkspaceCommand[];
  onClose: () => void;
};

/** A local switcher: searching never stores a query or asks the server for content. */
export function CommandPalette({ commands, onClose }: CommandPaletteProps) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const terms = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const results = commands.filter((command) => {
    const text = `${command.label} ${command.detail} ${command.keywords ?? ""}`.toLocaleLowerCase();
    return terms.every((term) => text.includes(term));
  });
  const index = Math.min(selected, Math.max(0, results.length - 1));
  const current = results[index];

  useEffect(() => {
    const node = dialog.current;
    if (!node) return;
    const previous = document.activeElement;
    // Native modality makes the workspace inert and contains assistive-technology focus.
    if (typeof node.showModal === "function") node.showModal();
    else node.setAttribute("open", "");
    input.current?.focus();
    return () => {
      if (typeof node.close === "function") node.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);

  useEffect(() => {
    const option = document.getElementById(`${id}-option-${index}`);
    option?.scrollIntoView?.({ block: "nearest" });
  }, [id, index]);

  function choose(command: WorkspaceCommand) {
    onClose();
    command.onSelect();
  }

  return (
    <dialog
      ref={dialog}
      className="command-palette"
      aria-label="Search workspace"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }
        // Only the search and close button participate in Tab order. Results use arrows.
        if (event.key === "Tab") {
          event.preventDefault();
          if (document.activeElement === input.current) close.current?.focus();
          else input.current?.focus();
        }
      }}
    >
      <div className="command-palette-search">
        <SearchGlyph />
        <input
          ref={input}
          role="combobox"
          aria-label="Search bots and actions"
          aria-autocomplete="list"
          aria-expanded="true"
          aria-controls={`${id}-results`}
          aria-activedescendant={current ? `${id}-option-${index}` : undefined}
          autoComplete="off"
          spellCheck={false}
          placeholder="Where would you like to go?"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setSelected(0);
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              if (results.length) {
                const step = event.key === "ArrowDown" ? 1 : -1;
                setSelected((index + step + results.length) % results.length);
              }
            } else if (event.key === "Enter") {
              event.preventDefault();
              if (current && !event.repeat) choose(current);
            }
          }}
        />
        <button ref={close} type="button" aria-label="Close search" onClick={onClose}>
          <kbd>Esc</kbd>
        </button>
      </div>
      <div className="command-palette-body">
        <span className="command-palette-label">{query.trim() ? "Results" : "Jump to"}</span>
        <div
          id={`${id}-results`}
          className="command-palette-results"
          role="listbox"
          aria-label="Bots and actions"
        >
          {results.map((command, resultIndex) => (
            <button
              key={command.id}
              type="button"
              role="option"
              id={`${id}-option-${resultIndex}`}
              aria-selected={resultIndex === index}
              tabIndex={-1}
              onMouseDown={(event) => event.preventDefault()}
              onMouseMove={() => setSelected(resultIndex)}
              onClick={() => choose(command)}
            >
              <span className="command-palette-icon" aria-hidden="true">
                {command.image ? <img src={command.image} alt="" /> : <ActionGlyph />}
              </span>
              <span className="command-palette-copy">
                <strong>{command.label}</strong>
                <span>{command.detail}</span>
              </span>
              <span className="command-palette-enter" aria-hidden="true">
                ↵
              </span>
            </button>
          ))}
        </div>
        {results.length === 0 ? (
          <p className="command-palette-empty" role="status">
            No matches. Try a bot or a workspace tool.
          </p>
        ) : null}
      </div>
      <footer className="command-palette-footer" aria-hidden="true">
        <span>
          <kbd>↑</kbd>
          <kbd>↓</kbd> Navigate
        </span>
        <span>
          <kbd>↵</kbd> Open
        </span>
        <span>Search stays on this device</span>
      </footer>
    </dialog>
  );
}

function SearchGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="10.5" cy="10.5" r="6.5" />
      <path d="m16 16 4 4" />
    </svg>
  );
}

function ActionGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M5 12h14m-6-6 6 6-6 6" />
    </svg>
  );
}
