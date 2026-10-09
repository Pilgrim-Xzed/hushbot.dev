import { createEffect, createMemo, createSignal, createUniqueId, For, Show } from "solid-js";
import { createModalDialog } from "./lib/solid";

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
export function CommandPalette(props: CommandPaletteProps) {
  const id = createUniqueId();
  let dialog: HTMLDialogElement | undefined;
  let input: HTMLInputElement | undefined;
  let close: HTMLButtonElement | undefined;
  const [query, setQuery] = createSignal("");
  const [selected, setSelected] = createSignal(0);
  const terms = createMemo(() => query().trim().toLocaleLowerCase().split(/\s+/).filter(Boolean));
  const results = createMemo(() =>
    props.commands.filter((command) => {
      const text =
        `${command.label} ${command.detail} ${command.keywords ?? ""}`.toLocaleLowerCase();
      return terms().every((term) => text.includes(term));
    }),
  );
  const index = createMemo(() => Math.min(selected(), Math.max(0, results().length - 1)));
  const current = () => results()[index()];

  // Native modality makes the workspace inert and contains assistive-technology focus.
  createModalDialog(() => dialog, {
    open: () => true,
    onRequestClose: () => props.onClose(),
    initialFocus: () => input,
  });

  createEffect(() => {
    const option = document.getElementById(`${id}-option-${index()}`);
    option?.scrollIntoView?.({ block: "nearest" });
  });

  function choose(command: WorkspaceCommand) {
    props.onClose();
    command.onSelect();
  }

  return (
    <dialog
      ref={dialog}
      class="command-palette"
      aria-label="Search workspace"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          props.onClose();
        }
        // Only the search and close button participate in Tab order. Results use arrows.
        if (event.key === "Tab") {
          event.preventDefault();
          if (document.activeElement === input) close?.focus();
          else input?.focus();
        }
      }}
    >
      <div class="command-palette-search">
        <SearchGlyph />
        <input
          ref={input}
          role="combobox"
          aria-label="Search bots and actions"
          aria-autocomplete="list"
          aria-expanded="true"
          aria-controls={`${id}-results`}
          aria-activedescendant={current() ? `${id}-option-${index()}` : undefined}
          autocomplete="off"
          spellcheck={false}
          placeholder="Where would you like to go?"
          value={query()}
          onInput={(event) => {
            setQuery(event.currentTarget.value);
            setSelected(0);
          }}
          onKeyDown={(event) => {
            if (event.isComposing || event.keyCode === 229) return;
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              const count = results().length;
              if (count) {
                const step = event.key === "ArrowDown" ? 1 : -1;
                setSelected((index() + step + count) % count);
              }
            } else if (event.key === "Enter") {
              event.preventDefault();
              const command = current();
              if (command && !event.repeat) choose(command);
            }
          }}
        />
        <button ref={close} type="button" aria-label="Close search" onClick={() => props.onClose()}>
          <kbd>Esc</kbd>
        </button>
      </div>
      <div class="command-palette-body">
        <span class="command-palette-label">{query().trim() ? "Results" : "Jump to"}</span>
        <div
          id={`${id}-results`}
          class="command-palette-results"
          role="listbox"
          aria-label="Bots and actions"
        >
          <For each={results()}>
            {(command, resultIndex) => (
              <button
                type="button"
                role="option"
                id={`${id}-option-${resultIndex()}`}
                aria-selected={resultIndex() === index()}
                tabindex={-1}
                onMouseDown={(event) => event.preventDefault()}
                onMouseMove={() => setSelected(resultIndex())}
                onClick={() => choose(command)}
              >
                <span class="command-palette-icon" aria-hidden="true">
                  <Show when={command.image} fallback={<ActionGlyph />}>
                    <img src={command.image} alt="" />
                  </Show>
                </span>
                <span class="command-palette-copy">
                  <strong>{command.label}</strong>
                  <span>{command.detail}</span>
                </span>
                <span class="command-palette-enter" aria-hidden="true">
                  ↵
                </span>
              </button>
            )}
          </For>
        </div>
        <Show when={results().length === 0}>
          <p class="command-palette-empty" role="status">
            No matches. Try a bot or a workspace tool.
          </p>
        </Show>
      </div>
      <footer class="command-palette-footer" aria-hidden="true">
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
