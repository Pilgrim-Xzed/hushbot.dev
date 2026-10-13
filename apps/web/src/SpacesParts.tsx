import type { JSX } from "solid-js";
import { createEffect, createSignal, createUniqueId, For, Match, on, Show, Switch } from "solid-js";
import type { PageTemplateId } from "./lib/page-templates";
import { createOutsidePointer } from "./lib/solid";
import { buttonQuiet } from "./ui";

/*
 * Shared pieces of the Spaces library: its menu, loading and failure states,
 * the page icon and the glyphs. Moved unchanged from SpacesView.
 */

export type MenuEntry = {
  label: string;
  onSelect: () => void;
  /** Set for a choice among the entries (a radio item); left out for an action. */
  checked?: boolean;
  danger?: boolean;
  /** Tells entries apart when two labels could match. */
  id?: string;
};

type MenuProps = {
  /** The button's and the menu's accessible name. */
  label: string;
  /** Visible words on the button; without them it is an icon button named by `label`. */
  text?: string;
  icon: JSX.Element;
  class: string;
  entries: readonly MenuEntry[];
  /** Which edge of the button the menu lines up with. */
  align?: "start" | "end";
  /** Marks the button while a choice in it narrows what is shown. */
  marked?: boolean;
};

function menuItems(menu: HTMLElement | undefined): HTMLElement[] {
  return [...(menu?.querySelectorAll<HTMLElement>("[role^='menuitem']") ?? [])];
}

/**
 * A button that opens a short menu under it. Arrow keys, Home and End move through
 * the items; choosing one or Escape closes it and returns focus to the button; Tab
 * or a press outside closes it.
 */
export function Menu(props: MenuProps) {
  const [open, setOpen] = createSignal(false);
  const menuId = createUniqueId();
  let anchor!: HTMLDivElement;
  let trigger!: HTMLButtonElement;
  let list: HTMLDivElement | undefined;

  createEffect(
    on(open, (shown) => {
      if (!shown) return;
      const items = menuItems(list);
      (items.find((item) => item.getAttribute("aria-checked") === "true") ?? items[0])?.focus();
    }),
  );
  createOutsidePointer(
    () => anchor,
    () => setOpen(false),
    open,
  );

  function close() {
    setOpen(false);
    trigger.focus();
  }

  function onKeyDown(event: KeyboardEvent) {
    const items = menuItems(list);
    const active = document.activeElement;
    const index = active instanceof HTMLElement ? items.indexOf(active) : -1;
    const move = (next: number) => {
      event.preventDefault();
      items[(next + items.length) % items.length]?.focus();
    };
    if (event.key === "ArrowDown") move(index + 1);
    else if (event.key === "ArrowUp") move(index - 1);
    else if (event.key === "Home") move(0);
    else if (event.key === "End") move(items.length - 1);
    else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if (event.key === "Tab") setOpen(false);
  }

  return (
    <div ref={anchor} class="spaces-menu-anchor">
      <button
        ref={trigger}
        type="button"
        class={props.class}
        aria-label={props.text === undefined ? props.label : undefined}
        aria-haspopup="menu"
        aria-expanded={open()}
        aria-controls={open() ? menuId : undefined}
        data-marked={props.marked ? true : undefined}
        onClick={() => setOpen((value) => !value)}
      >
        {props.text}
        {props.icon}
      </button>
      <Show when={open()}>
        <div
          ref={list}
          id={menuId}
          role="menu"
          aria-label={props.label}
          tabindex={-1}
          class="spaces-menu"
          data-align={props.align ?? "end"}
          onKeyDown={onKeyDown}
        >
          <For each={props.entries}>
            {(entry) => {
              const choose = () => {
                close();
                entry.onSelect();
              };
              return (
                <Show
                  when={entry.checked === undefined}
                  fallback={
                    <button
                      type="button"
                      role="menuitemradio"
                      aria-checked={entry.checked}
                      tabindex={-1}
                      onClick={choose}
                    >
                      <CheckGlyph />
                      <span>{entry.label}</span>
                    </button>
                  }
                >
                  <button
                    type="button"
                    role="menuitem"
                    tabindex={-1}
                    data-danger={entry.danger ? true : undefined}
                    onClick={choose}
                  >
                    <span>{entry.label}</span>
                  </button>
                </Show>
              );
            }}
          </For>
        </div>
      </Show>
    </div>
  );
}

export function LoadingState(props: { copy: string }) {
  return (
    <div class="spaces-loading" role="status">
      <PageIcon />
      <span>{props.copy}</span>
    </div>
  );
}

export function LoadFailure(props: { copy: string; onRetry: () => void }) {
  return (
    <div class="spaces-failure" role="alert">
      <PageIcon />
      <p>{props.copy}</p>
      <button type="button" class={buttonQuiet} onClick={() => props.onRetry()}>
        Try again
      </button>
    </div>
  );
}

export function PageIcon() {
  return (
    <span class="spaces-page-icon">
      <PageGlyph />
    </span>
  );
}

export function TemplateGlyph(props: { id: PageTemplateId }) {
  return (
    <Switch>
      <Match when={props.id === "guide"}>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="m2 9 10-5 10 5-10 5L2 9Z" />
          <path d="M6 11v5c0 1.5 2.7 3 6 3s6-1.5 6-3v-5M22 9v6" />
        </svg>
      </Match>
      <Match when={props.id === "todo"}>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="m4 7 2 2 3-4M4 16l2 2 3-4M13 7h7M13 16h7" />
        </svg>
      </Match>
      <Match when={props.id === "tracker"}>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M3 20h18M6 20v-8M12 20V5M18 20v-5" />
        </svg>
      </Match>
      <Match when={props.id === "weekly"}>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M5 5h14v15H5V5ZM5 10h14M9 3v4M15 3v4" />
        </svg>
      </Match>
      <Match when={props.id === "meeting"}>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M4 5h16v11H9l-5 4V5ZM8 9h8M8 12h5" />
        </svg>
      </Match>
      <Match when={props.id === "reading"}>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M3 5c3-1 6-1 9 1 3-2 6-2 9-1v14c-3-1-6-1-9 1-3-2-6-2-9-1V5ZM12 6v14" />
        </svg>
      </Match>
    </Switch>
  );
}

export function ChevronGlyph() {
  return (
    <svg class="spaces-chevron" viewBox="0 0 24 24" aria-hidden="true">
      <path d="m8 10 4 4 4-4" />
    </svg>
  );
}

export function SearchGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M11 4.5a6.5 6.5 0 1 1 0 13 6.5 6.5 0 0 1 0-13ZM16 16l4 4" />
    </svg>
  );
}

export function MoreGlyph() {
  return (
    <svg class="spaces-more" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M6 12h.01M12 12h.01M18 12h.01" />
    </svg>
  );
}

export function GridGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M4 4h6v6H4V4ZM14 4h6v6h-6V4ZM4 14h6v6H4v-6ZM14 14h6v6h-6v-6Z" />
    </svg>
  );
}

export function ListGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01" />
    </svg>
  );
}

export function CloseGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="m6 6 12 12M18 6 6 18" />
    </svg>
  );
}

export function BackGlyph() {
  return (
    <svg class="spaces-back-glyph" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M19 12H5M11 6l-6 6 6 6" />
    </svg>
  );
}

export function CheckGlyph() {
  return (
    <svg class="spaces-check" viewBox="0 0 24 24" aria-hidden="true">
      <path d="m5 12 5 5 9-10" />
    </svg>
  );
}

export function PageGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M6 3h8l4 4v14H6V3Z" />
      <path d="M14 3v4h4M9 12h6M9 16h4" />
    </svg>
  );
}

export function FolderGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M3 7a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9H3Z" />
    </svg>
  );
}

export function PlusGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}
