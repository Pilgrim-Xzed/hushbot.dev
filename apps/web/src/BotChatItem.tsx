import type { Bot, ChatPreview, ComputerState, LiveRun } from "@hush/contracts";
import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  Match,
  mergeProps,
  on,
  onMount,
  Show,
  Switch,
} from "solid-js";
import { Portal } from "solid-js/web";
import { botArt } from "./lib/bot-identity";
import type { StoryItem } from "./lib/bot-status-story";
import { formatUnread } from "./lib/chat-seen";
import { computerStateLabel } from "./lib/computer-labels";
import type { MessageReceipt } from "./lib/message-receipt";
import { getMessageReceipt } from "./lib/message-receipt";
import { awaitsAnswer, messageSummary } from "./lib/question";
import { createEventListener, createOutsidePointer } from "./lib/solid";

export type { StageView, ViewCounts } from "./lib/types";

type MenuPosition = { x: number; y: number };

type BotChatItemProps = {
  bot: Bot;
  selected: boolean;
  preview?: ChatPreview;
  /** The reply running for an open chat: busy before `preview.run` reports it. */
  live?: LiveRun | null;
  draft?: string;
  /** The bot's status story; its length shapes the dp ring's segments. */
  story: readonly StoryItem[];
  /** The story changed since this device last viewed it: the ring turns accent. */
  statusUnseen: boolean;
  /** Messages that arrived since this device last saw the chat. */
  unread: number;
  onSelect: () => void;
  /** The row menu's View status: open the status viewer, not the chat. */
  onOpenStatus: () => void;
  /** Focus returns to the dp button when the status viewer or computer closes. */
  dpRef?: (element: HTMLButtonElement | null) => void;
  pinned?: boolean;
  onTogglePin?: () => void;
  onMarkUnread?: () => void;
  /** The dp was tapped: open (or close) the bot's computer beside its chat. */
  onOpenComputer: () => void;
  /** The open chat's computer: its last reported state, and whether its pane shows. */
  computer?: { state: ComputerState | null; open: boolean };
  activeTasks?: number;
};

export function BotChatItem(rawProps: BotChatItemProps) {
  const props = mergeProps({ pinned: false, activeTasks: 0 }, rawProps);
  const previewId = createUniqueId();
  const menuId = createUniqueId();
  let row!: HTMLDivElement;
  let menuTrigger!: HTMLButtonElement;
  let returnFocus: HTMLElement | null = null;
  const [menuPosition, setMenuPosition] = createSignal<MenuPosition | null>(null);
  const closeMenu = (restoreFocus = true) => {
    setMenuPosition(null);
    if (restoreFocus) returnFocus?.focus();
  };

  function openMenu(event: MouseEvent | KeyboardEvent) {
    event.preventDefault();
    event.stopPropagation();
    const target = event.target instanceof Element ? event.target.closest("button") : null;
    const anchor = target ?? menuTrigger;
    returnFocus = anchor;
    const rect = anchor?.getBoundingClientRect();
    setMenuPosition(
      "clientX" in event && event.type === "contextmenu"
        ? { x: event.clientX, y: event.clientY }
        : { x: rect?.left ?? 0, y: (rect?.bottom ?? 0) + 5 },
    );
  }

  // The row hears the shortcut in the capture phase, ahead of the buttons within it.
  createEventListener(
    () => row,
    "keydown",
    (event) => {
      if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) openMenu(event);
    },
    true,
  );

  const message = () => props.preview?.message;
  const run = () => props.preview?.run;
  const receipt = createMemo(() => {
    const current = message();
    return current ? getMessageReceipt(current, [current], run() ?? null) : null;
  });
  const hasDraft = () => Boolean(props.draft?.trim());
  // Busy while a reply streams, or while the run is still queued or running.
  const working = () =>
    Boolean(props.live) || run()?.status === "queued" || run()?.status === "running";
  // The bot stopped to ask: the row says so where a receipt would go.
  const needsYou = () => !working() && !hasDraft() && awaitsAnswer(props.preview);
  // A schedule's instruction was posted on the owner's behalf, not typed by them.
  const scheduled = () => message()?.role === "user" && message()?.scheduleId !== undefined;
  const text = createMemo(() => {
    const current = message();
    return current && messageSummary(current).replace(/\s+/g, " ");
  });
  const summary = createMemo(() =>
    hasDraft()
      ? props.draft?.trim()
      : working()
        ? !props.live && run()?.status === "queued"
          ? "Queued"
          : "Working…"
        : props.activeTasks > 0
          ? `${props.activeTasks} ${props.activeTasks === 1 ? "task" : "tasks"} working`
          : message()
            ? text() || "Computer activity"
            : props.preview
              ? "Say hello"
              : "Loading…",
  );

  const showUnread = () => props.unread > 0 && !hasDraft();
  const author = () =>
    !hasDraft() && !working() && message()?.role === "user"
      ? scheduled()
        ? "Scheduled: "
        : "You: "
      : "";
  const description = createMemo(() =>
    [
      hasDraft() ? "Draft:" : "Latest:",
      !hasDraft() && receipt() ? receiptLabel(receipt() as MessageReceipt) : "",
      `${author()}${summary()}`,
      showUnread() ? `${props.unread} unread` : "",
    ]
      .filter(Boolean)
      .join(" "),
  );

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the row delegates its context menu and shortcut to the focusable buttons within it.
    <div
      ref={row}
      class="bot-chat-item"
      data-selected={props.selected || undefined}
      data-unread={props.unread > 0 || undefined}
      data-pinned={props.pinned || undefined}
      data-menu-open={menuPosition() ? true : undefined}
      onContextMenu={openMenu}
    >
      <button
        ref={(element) => props.dpRef?.(element)}
        type="button"
        class="bot-chat-dp"
        aria-label={`${props.bot.name}’s computer`}
        aria-description={props.computer ? computerStateLabel(props.computer.state) : undefined}
        aria-pressed={props.computer?.open ?? false}
        title={
          props.computer
            ? `${props.computer.open ? "Hide" : "Show"} computer · ${computerStateLabel(props.computer.state)}`
            : "Show computer"
        }
        data-state={props.computer?.state ?? undefined}
        data-unseen={props.statusUnseen || undefined}
        onClick={() => props.onOpenComputer()}
      >
        <span class="bot-chat-avatar">
          <img src={botArt(props.bot)} alt="" />
        </span>
        <StatusRing story={props.story} />
      </button>
      <button
        class="bot-chat-select"
        type="button"
        aria-label={props.bot.name}
        aria-describedby={previewId}
        aria-current={props.selected ? "true" : undefined}
        onClick={() => props.onSelect()}
      >
        <span class="bot-chat-copy">
          <span class="bot-chat-heading">
            <span class="bot-chat-name">
              <strong>{props.bot.name}</strong>
              <Show when={props.pinned}>
                <span class="bot-chat-pinned" role="img" aria-label="Pinned">
                  <MenuGlyph kind="pin" />
                </span>
              </Show>
            </span>
            <Show when={message()}>
              {(current) => (
                <time
                  datetime={current().createdAt}
                  title={new Date(current().createdAt).toLocaleString()}
                >
                  {formatPreviewTime(current().createdAt)}
                </time>
              )}
            </Show>
          </span>
          <span
            class="bot-chat-preview"
            data-working={(working() && !hasDraft()) || undefined}
            data-needs-you={needsYou() || undefined}
          >
            <Switch>
              <Match when={hasDraft()}>
                <span class="bot-chat-draft">Draft:</span>
              </Match>
              <Match when={needsYou()}>
                <span class="bot-chat-needs-you">Needs you</span>
              </Match>
              <Match when={receipt()}>{(current) => <PreviewReceipt receipt={current()} />}</Match>
            </Switch>
            <span class="bot-chat-snippet">
              {author()}
              {summary()}
            </span>
            <Show when={showUnread()}>
              <span class="bot-chat-unread" role="img" aria-label={`${props.unread} unread`}>
                {formatUnread(props.unread)}
              </span>
            </Show>
          </span>
        </span>
      </button>
      <span id={previewId} hidden>
        {description()}
      </span>
      <button
        ref={menuTrigger}
        type="button"
        class="bot-chat-more"
        aria-label={`Options for ${props.bot.name}`}
        aria-haspopup="menu"
        aria-expanded={menuPosition() !== null}
        aria-controls={menuPosition() ? menuId : undefined}
        onClick={(event) => (menuPosition() ? closeMenu() : openMenu(event))}
      >
        <svg viewBox="0 0 20 20" aria-hidden="true">
          <circle cx="4" cy="10" r="0.8" />
          <circle cx="10" cy="10" r="0.8" />
          <circle cx="16" cy="10" r="0.8" />
        </svg>
      </button>
      <Show when={menuPosition()}>
        {(position) => (
          <Portal mount={document.body}>
            <BotChatMenu
              id={menuId}
              bot={props.bot}
              pinned={props.pinned}
              position={position()}
              trigger={menuTrigger}
              onClose={closeMenu}
              onTogglePin={props.onTogglePin}
              onMarkUnread={props.onMarkUnread}
              onOpenStatus={props.onOpenStatus}
            />
          </Portal>
        )}
      </Show>
    </div>
  );
}

type MenuGlyphKind = "pin" | "unread" | "status" | "copy";

function MenuGlyph(props: { kind: MenuGlyphKind }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <Switch
        fallback={
          <>
            <rect x="8" y="3" width="12" height="14" rx="1" />
            <path d="M15 21H4V7" />
          </>
        }
      >
        <Match when={props.kind === "pin"}>
          <path d="m15 3 6 6-4 1-4 4 1 3-2 2-7-7 2-2 3 1 4-4 1-4ZM8 16l-5 5" />
        </Match>
        <Match when={props.kind === "unread"}>
          <path d="M20 11v7a2 2 0 0 1-2 2H6l-4 2V6a2 2 0 0 1 2-2h9" />
          <circle cx="19" cy="5" r="3" />
        </Match>
        <Match when={props.kind === "status"}>
          <path d="M12 3a9 9 0 1 1-6.4 2.6" />
          <circle cx="12" cy="12" r="4" />
        </Match>
      </Switch>
    </svg>
  );
}

type BotChatMenuProps = {
  id: string;
  bot: Bot;
  pinned: boolean;
  position: MenuPosition;
  trigger: HTMLButtonElement;
  onClose: (restoreFocus?: boolean) => void;
  onTogglePin?: () => void;
  onMarkUnread?: () => void;
  onOpenStatus: () => void;
};

function BotChatMenu(props: BotChatMenuProps) {
  let menu!: HTMLDivElement;
  const [copyStatus, setCopyStatus] = createSignal<"idle" | "copied" | "failed">("idle");
  const [placement, setPlacement] = createSignal(props.position);
  const items = () => [...menu.querySelectorAll<HTMLButtonElement>("[role='menuitem']")];

  // Measured once in the document; clipboard feedback changes the menu height, so clamp again.
  createEffect(
    on([() => props.position, copyStatus], ([position]) => {
      const rect = menu.getBoundingClientRect();
      const gutter = 8;
      setPlacement({
        x: Math.max(gutter, Math.min(position.x, window.innerWidth - rect.width - gutter)),
        y: Math.max(gutter, Math.min(position.y, window.innerHeight - rect.height - gutter)),
      });
    }),
  );

  onMount(() => menu.querySelector<HTMLButtonElement>("[role='menuitem']")?.focus());
  createOutsidePointer(
    () => [menu, props.trigger],
    () => props.onClose(false),
  );
  createEventListener(window, "resize", () => props.onClose());
  createEventListener(
    document,
    "scroll",
    (event) => {
      if (event.target instanceof Node && !menu.contains(event.target)) props.onClose();
    },
    true,
  );

  function onKeyDown(event: KeyboardEvent) {
    // The portal still bubbles through its row. Keep menu shortcuts local.
    event.stopPropagation();
    const buttons = items();
    const index =
      document.activeElement instanceof HTMLButtonElement
        ? buttons.indexOf(document.activeElement)
        : -1;
    let next: number | undefined;
    if (event.key === "ArrowDown") next = (index + 1) % buttons.length;
    else if (event.key === "ArrowUp") next = (index - 1 + buttons.length) % buttons.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = buttons.length - 1;
    else if (event.key === "Escape") {
      event.preventDefault();
      props.onClose();
    } else if (event.key === "Tab") {
      // Resume the row's natural tab order after dismissing the portal.
      props.onClose();
    }
    if (next !== undefined) {
      event.preventDefault();
      buttons[next]?.focus();
    }
  }

  function select(action: (() => void) | undefined) {
    props.onClose();
    action?.();
  }

  async function copyId() {
    try {
      await navigator.clipboard.writeText(props.bot.id);
      setCopyStatus("copied");
    } catch {
      setCopyStatus("failed");
    }
  }

  return (
    <div
      ref={menu}
      id={props.id}
      class="bot-chat-menu"
      role="menu"
      aria-label={`Options for ${props.bot.name}`}
      style={{ left: `${placement().x}px`, top: `${placement().y}px` }}
      onKeyDown={onKeyDown}
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
    >
      <Show when={props.onTogglePin}>
        <button
          type="button"
          role="menuitem"
          tabindex={-1}
          onClick={() => select(props.onTogglePin)}
        >
          <MenuGlyph kind="pin" />
          <span>{props.pinned ? "Unpin" : "Pin"}</span>
        </button>
      </Show>
      <Show when={props.onMarkUnread}>
        <button
          type="button"
          role="menuitem"
          tabindex={-1}
          onClick={() => select(props.onMarkUnread)}
        >
          <MenuGlyph kind="unread" />
          <span>Mark as unread</span>
        </button>
      </Show>
      <button
        type="button"
        role="menuitem"
        tabindex={-1}
        onClick={() => select(props.onOpenStatus)}
      >
        <MenuGlyph kind="status" />
        <span>View status</span>
      </button>
      <hr />
      <button type="button" role="menuitem" tabindex={-1} onClick={() => void copyId()}>
        <MenuGlyph kind="copy" />
        <span>{copyStatus() === "copied" ? "Copied" : "Copy conversation ID"}</span>
      </button>
      <span class="bot-chat-menu-notice" role="status">
        {copyStatus() === "copied"
          ? "Conversation ID copied"
          : copyStatus() === "failed"
            ? "Couldn’t copy ID"
            : ""}
      </span>
    </div>
  );
}

const RING_RADIUS = 20;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;
/** Breathing room between ring segments, like WhatsApp's status ring. */
const RING_GAP_DEG = 14;

/** One arc per story item; a single item draws the full circle. */
function StatusRing(props: { story: readonly StoryItem[] }) {
  const count = () => Math.max(1, props.story.length);
  const gapDeg = () => (count() > 1 ? RING_GAP_DEG : 0);
  const segment = () => ((360 / count() - gapDeg()) / 360) * RING_CIRCUMFERENCE;
  const gap = () => (gapDeg() / 360) * RING_CIRCUMFERENCE;
  return (
    <svg class="bot-chat-ring" viewBox="0 0 44 44" aria-hidden="true">
      <For each={props.story}>
        {(_item, index) => (
          <circle
            cx="22"
            cy="22"
            r={RING_RADIUS}
            stroke-dasharray={`${segment()} ${RING_CIRCUMFERENCE - segment()}`}
            stroke-dashoffset={-(index() * (segment() + gap()))}
            transform="rotate(-90 22 22)"
          />
        )}
      </For>
    </svg>
  );
}

function receiptLabel(receipt: MessageReceipt) {
  return receipt.runStatus === "failed"
    ? "Sent · reply failed"
    : receipt.runStatus === "cancelled"
      ? "Sent · response stopped"
      : receipt.delivery === "read"
        ? "Read"
        : "Sent";
}

function PreviewReceipt(props: { receipt: MessageReceipt }) {
  const failed = () => props.receipt.runStatus === "failed";
  const label = () => receiptLabel(props.receipt);
  return (
    <span
      class="bot-chat-receipt"
      data-delivery={props.receipt.delivery}
      data-failed={failed() || undefined}
      role="img"
      aria-label={label()}
      title={label()}
    >
      <svg viewBox="0 0 16 12" aria-hidden="true">
        <path d="m1 6.5 3.5 3.5L10.5 2.5" />
        <Show when={props.receipt.delivery === "read"}>
          <path d="m6 6.5 3.5 3.5L15 2.5" />
        </Show>
      </svg>
    </span>
  );
}

function formatPreviewTime(value: string): string {
  const date = new Date(value);
  const now = new Date();
  if (date.toDateString() === now.toDateString())
    return new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" }).format(date);
  return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(date);
}
