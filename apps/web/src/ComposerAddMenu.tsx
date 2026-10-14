import { createEffect, createSignal, createUniqueId, For, on, onCleanup, Show } from "solid-js";
import { ComposerTextFileError, readComposerTextFile } from "./lib/composer-text-file";
import { createEventListener, createOutsidePointer } from "./lib/solid";

/** A ready-made request the owner can start a draft from. */
export type ComposerWorkflow = { id: string; label: string; text: string; path: string };

type ComposerAddMenuProps = {
  disabled?: boolean;
  workflows?: readonly ComposerWorkflow[];
  onText: (text: string, source: "file" | "workflow") => void;
  onSkills?: () => void;
  onConnectApps?: () => void;
  /** Opens a separate chat with the same bot. */
  onSubTask?: () => void;
  subTaskBusy?: boolean;
  onError: (message: string) => void;
};

export function ComposerAddMenu(props: ComposerAddMenuProps) {
  const [open, setOpen] = createSignal(false);
  // Workflows replace the root items in the same popover, so it still fits a phone.
  const [level, setLevel] = createSignal<"root" | "work">("root");
  const menuId = createUniqueId();
  let root!: HTMLDivElement;
  let trigger!: HTMLButtonElement;
  let menu: HTMLDivElement | undefined;
  let file!: HTMLInputElement;
  let firstFocus: "first" | "last" = "first";
  let importController: AbortController | null = null;

  onCleanup(() => importController?.abort());

  createEffect(() => {
    if (!props.disabled) return;
    setOpen(false);
    importController?.abort();
  });

  const menuItems = () =>
    Array.from(menu?.querySelectorAll<HTMLButtonElement>("[role=menuitem]") ?? []);

  createEffect(
    on(open, (isOpen) => {
      if (!isOpen) {
        setLevel("root");
        return;
      }
      const items = menuItems();
      items[firstFocus === "last" ? items.length - 1 : 0]?.focus();
    }),
  );

  // Entering lands on the first workflow (after the back row); leaving returns to Start work.
  createEffect(
    on(
      level,
      (current) => {
        if (!open()) return;
        const items = menuItems();
        (current === "work"
          ? items[1]
          : items.find((item) => item.hasAttribute("aria-haspopup"))
        )?.focus();
      },
      { defer: true },
    ),
  );

  const outside = (event: Event) => {
    if (event.target instanceof Node && !root.contains(event.target)) setOpen(false);
  };
  createOutsidePointer(() => root, outside, open);
  createEventListener(document, "focusin", (event) => {
    if (open()) outside(event);
  });

  const close = (restoreFocus = false) => {
    setOpen(false);
    if (restoreFocus) trigger.focus();
  };

  const importFile = async (file: File) => {
    importController?.abort();
    const controller = new AbortController();
    importController = controller;
    try {
      const text = await readComposerTextFile(file, controller.signal);
      if (!controller.signal.aborted && importController === controller) {
        props.onText(text, "file");
      }
    } catch (error) {
      if (!controller.signal.aborted && importController === controller) {
        props.onError(
          error instanceof ComposerTextFileError
            ? error.message
            : "Couldn’t read that file. Try again.",
        );
      }
    }
  };

  return (
    <div class="composer-actions" ref={root}>
      <button
        ref={trigger}
        type="button"
        class="composer-tool composer-add"
        aria-label="Composer actions"
        data-motion="turn"
        aria-haspopup="menu"
        aria-expanded={open()}
        aria-controls={open() ? menuId : undefined}
        disabled={props.disabled}
        onClick={() => {
          firstFocus = "first";
          setOpen((value) => !value);
        }}
        onKeyDown={(event) => {
          if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
          event.preventDefault();
          firstFocus = event.key === "ArrowUp" ? "last" : "first";
          setOpen(true);
        }}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M12 5v14M5 12h14" />
        </svg>
      </button>
      <input
        ref={file}
        type="file"
        accept=".txt,.md,.csv,.json,text/plain,text/markdown,text/csv,application/json"
        hidden
        aria-label="Attach text file"
        disabled={props.disabled}
        onChange={(event) => {
          const selected = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (selected && !props.disabled) void importFile(selected);
        }}
      />
      <Show when={open()}>
        <div
          id={menuId}
          ref={menu}
          role="menu"
          aria-label={level() === "work" ? "Start work" : "Composer actions"}
          class="composer-add-menu"
          onKeyDown={(event) => {
            const nested = level() === "work";
            if (event.key === "Escape" || (nested && event.key === "ArrowLeft")) {
              event.preventDefault();
              event.stopPropagation();
              if (nested) setLevel("root");
              else close(true);
              return;
            }
            if (event.key === "Tab") {
              close();
              return;
            }
            if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
            event.preventDefault();
            const items = Array.from(
              event.currentTarget.querySelectorAll<HTMLButtonElement>("[role=menuitem]"),
            );
            const current = items.indexOf(document.activeElement as HTMLButtonElement);
            const next =
              event.key === "Home"
                ? 0
                : event.key === "End"
                  ? items.length - 1
                  : (current + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
            items[next]?.focus();
          }}
        >
          <Show when={level() === "root"}>
            <Show when={props.workflows?.length}>
              <button
                type="button"
                role="menuitem"
                tabindex={-1}
                class="composer-menu-item"
                aria-haspopup="menu"
                aria-expanded="false"
                onClick={() => setLevel("work")}
                onKeyDown={(event) => {
                  if (event.key !== "ArrowRight") return;
                  event.preventDefault();
                  setLevel("work");
                }}
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M4 8h16v11H4V8Zm5 0V5h6v3" />
                </svg>
                Start work
                <svg class="composer-menu-chevron" viewBox="0 0 24 24" aria-hidden="true">
                  <path d="m9 6 6 6-6 6" />
                </svg>
              </button>
            </Show>
            <Show when={props.onSubTask}>
              <button
                type="button"
                role="menuitem"
                tabindex={-1}
                class="composer-menu-item"
                disabled={props.subTaskBusy}
                onClick={() => {
                  close();
                  props.onSubTask?.();
                }}
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M6 3v11a4 4 0 0 0 4 4h9m-3-3 3 3-3 3" />
                </svg>
                {props.subTaskBusy ? "Opening…" : "Sub task"}
              </button>
            </Show>
            <button
              type="button"
              role="menuitem"
              tabindex={-1}
              class="composer-menu-item"
              onClick={() => {
                close(true);
                file.click();
              }}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="m8 12 6-6a3 3 0 0 1 4 4l-8 8a5 5 0 0 1-7-7l8-8m4 5-7 7a1 1 0 0 1-2-2l6-6" />
              </svg>
              Attach text file
            </button>
            <Show when={props.onSkills}>
              <button
                type="button"
                role="menuitem"
                tabindex={-1}
                class="composer-menu-item"
                onClick={() => {
                  close();
                  props.onSkills?.();
                }}
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="m12 3 9 5-9 5-9-5 9-5Zm-9 9 9 5 9-5M3 16l9 5 9-5" />
                </svg>
                Use a skill
              </button>
            </Show>
            <Show when={props.onConnectApps}>
              <button
                type="button"
                role="menuitem"
                tabindex={-1}
                class="composer-menu-item"
                onClick={() => {
                  close();
                  props.onConnectApps?.();
                }}
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M8 3v5m8-5v5M6 8h12v3a6 6 0 0 1-12 0V8Zm6 9v4" />
                </svg>
                Connect apps
              </button>
            </Show>
          </Show>
          <Show when={level() === "work"}>
            <button
              type="button"
              role="menuitem"
              tabindex={-1}
              class="composer-menu-item"
              onClick={() => setLevel("root")}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="m15 6-6 6 6 6" />
              </svg>
              <span class="sr-only">Back from</span> Start work
            </button>
            <For each={props.workflows}>
              {(workflow) => (
                <button
                  type="button"
                  role="menuitem"
                  tabindex={-1}
                  class="composer-menu-item"
                  onClick={() => {
                    close(true);
                    props.onText(workflow.text, "workflow");
                  }}
                >
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d={workflow.path} />
                  </svg>
                  {workflow.label}
                </button>
              )}
            </For>
          </Show>
        </div>
      </Show>
    </div>
  );
}
