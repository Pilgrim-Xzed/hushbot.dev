import type { Bot, ChatPreview } from "@hush/contracts";
import type { KeyboardEvent, MouseEvent, RefObject } from "react";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { botArt } from "./lib/bot-identity";
import type { StoryItem } from "./lib/bot-status-story";
import { formatUnread } from "./lib/chat-seen";
import type { MessageReceipt } from "./lib/message-receipt";
import { getMessageReceipt } from "./lib/message-receipt";

/** What the stage shows for the selected bot. */
export type StageView = "chat" | "schedule" | "skills";

/** How many schedules the bot has and how many skills it uses; null while unknown. */
export type ViewCounts = {
  schedules: number | null;
  skills: number | null;
};

type BotChatItemProps = {
  bot: Bot;
  selected: boolean;
  preview?: ChatPreview;
  draft?: string;
  /** The bot's status story; its length shapes the dp ring's segments. */
  story: readonly StoryItem[];
  /** The story changed since this device last viewed it: the ring turns accent. */
  statusUnseen: boolean;
  /** Messages that arrived since this device last saw the chat. */
  unread: number;
  onSelect: () => void;
  /** The dp was tapped: open the status viewer, not the chat. */
  onOpenStatus: () => void;
  /** Focus returns to the dp button when the status viewer closes. */
  dpRef?: (element: HTMLButtonElement | null) => void;
  pinned?: boolean;
  onTogglePin?: () => void;
  onMarkUnread?: () => void;
  onOpenComputer?: () => void;
  activeTasks?: number;
};

export function BotChatItem({
  bot,
  selected,
  preview,
  draft,
  story,
  statusUnseen,
  unread,
  onSelect,
  onOpenStatus,
  dpRef,
  pinned = false,
  onTogglePin,
  onMarkUnread,
  onOpenComputer,
  activeTasks = 0,
}: BotChatItemProps) {
  const previewId = useId();
  const menuId = useId();
  const menuTrigger = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const [menuPosition, setMenuPosition] = useState<{ x: number; y: number } | null>(null);
  const closeMenu = useCallback((restoreFocus = true) => {
    setMenuPosition(null);
    if (restoreFocus) returnFocus.current?.focus();
  }, []);

  function openMenu(event: MouseEvent<HTMLElement> | KeyboardEvent<HTMLElement>) {
    event.preventDefault();
    event.stopPropagation();
    const target = event.target instanceof Element ? event.target.closest("button") : null;
    const anchor = target ?? menuTrigger.current;
    returnFocus.current = anchor;
    const rect = anchor?.getBoundingClientRect();
    setMenuPosition(
      "clientX" in event && event.type === "contextmenu"
        ? { x: event.clientX, y: event.clientY }
        : { x: rect?.left ?? 0, y: (rect?.bottom ?? 0) + 5 },
    );
  }

  function onRowKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) openMenu(event);
  }
  const message = preview?.message;
  const run = preview?.run;
  const receipt = message ? getMessageReceipt(message, [message], run ?? null) : null;
  const hasDraft = Boolean(draft?.trim());
  const working = run?.status === "queued" || run?.status === "running";
  // A schedule's instruction was posted on the owner's behalf, not typed by them.
  const scheduled = message?.role === "user" && message.scheduleId !== undefined;
  const text = message?.blocks
    .flatMap((block) => (block.kind === "text" ? [block.text] : []))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  const summary = hasDraft
    ? draft?.trim()
    : working
      ? run.status === "queued"
        ? "Waiting…"
        : "Working…"
      : activeTasks > 0
        ? `${activeTasks} ${activeTasks === 1 ? "task" : "tasks"} working`
        : message
          ? text || "Computer activity"
          : preview
            ? "Say hello"
            : "Loading…";

  const showUnread = unread > 0 && !hasDraft;
  const author =
    !hasDraft && !working && message?.role === "user" ? (scheduled ? "Scheduled: " : "You: ") : "";
  const description = [
    hasDraft ? "Draft:" : "Latest:",
    !hasDraft && receipt ? receiptLabel(receipt) : "",
    `${author}${summary}`,
    showUnread ? `${unread} unread` : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the row delegates its context menu and shortcut to the focusable buttons within it.
    <div
      className="bot-chat-item"
      data-selected={selected || undefined}
      data-unread={unread > 0 || undefined}
      data-pinned={pinned || undefined}
      data-menu-open={menuPosition ? true : undefined}
      onContextMenu={openMenu}
      onKeyDownCapture={onRowKeyDown}
    >
      <button
        ref={dpRef}
        type="button"
        className="bot-chat-dp"
        aria-label={`${bot.name}’s status`}
        data-unseen={statusUnseen || undefined}
        onClick={onOpenStatus}
      >
        <span className="bot-chat-avatar">
          <img src={botArt(bot)} alt="" />
        </span>
        <StatusRing story={story} />
      </button>
      <button
        className="bot-chat-select"
        type="button"
        aria-label={bot.name}
        aria-describedby={previewId}
        aria-current={selected ? "true" : undefined}
        onClick={onSelect}
      >
        <span className="bot-chat-copy">
          <span className="bot-chat-heading">
            <span className="bot-chat-name">
              <strong>{bot.name}</strong>
              {pinned ? (
                <span className="bot-chat-pinned" role="img" aria-label="Pinned">
                  <MenuGlyph kind="pin" />
                </span>
              ) : null}
            </span>
            {message ? (
              <time
                dateTime={message.createdAt}
                title={new Date(message.createdAt).toLocaleString()}
              >
                {formatPreviewTime(message.createdAt)}
              </time>
            ) : null}
          </span>
          <span className="bot-chat-preview" data-working={(working && !hasDraft) || undefined}>
            {hasDraft ? (
              <span className="bot-chat-draft">Draft:</span>
            ) : receipt ? (
              <PreviewReceipt receipt={receipt} />
            ) : null}
            <span className="bot-chat-snippet">
              {author}
              {summary}
            </span>
            {showUnread ? (
              <span className="bot-chat-unread" role="img" aria-label={`${unread} unread`}>
                {formatUnread(unread)}
              </span>
            ) : null}
          </span>
        </span>
      </button>
      <span id={previewId} hidden>
        {description}
      </span>
      <button
        ref={menuTrigger}
        type="button"
        className="bot-chat-more"
        aria-label={`Options for ${bot.name}`}
        aria-haspopup="menu"
        aria-expanded={menuPosition !== null}
        aria-controls={menuPosition ? menuId : undefined}
        onClick={(event) => (menuPosition ? closeMenu() : openMenu(event))}
      >
        <svg viewBox="0 0 20 20" aria-hidden="true">
          <circle cx="4" cy="10" r="0.8" />
          <circle cx="10" cy="10" r="0.8" />
          <circle cx="16" cy="10" r="0.8" />
        </svg>
      </button>
      {menuPosition
        ? createPortal(
            <BotChatMenu
              id={menuId}
              bot={bot}
              pinned={pinned}
              position={menuPosition}
              trigger={menuTrigger}
              onClose={closeMenu}
              onTogglePin={onTogglePin}
              onMarkUnread={onMarkUnread}
              onOpenComputer={onOpenComputer}
            />,
            document.body,
          )
        : null}
    </div>
  );
}

type MenuGlyphKind = "pin" | "unread" | "computer" | "copy";

function MenuGlyph({ kind }: { kind: MenuGlyphKind }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      {kind === "pin" ? (
        <path d="m15 3 6 6-4 1-4 4 1 3-2 2-7-7 2-2 3 1 4-4 1-4ZM8 16l-5 5" />
      ) : kind === "unread" ? (
        <>
          <path d="M20 11v7a2 2 0 0 1-2 2H6l-4 2V6a2 2 0 0 1 2-2h9" />
          <circle cx="19" cy="5" r="3" />
        </>
      ) : kind === "computer" ? (
        <>
          <rect x="3" y="4" width="18" height="12" rx="1" />
          <path d="M8 21h8m-4-5v5" />
        </>
      ) : (
        <>
          <rect x="8" y="3" width="12" height="14" rx="1" />
          <path d="M15 21H4V7" />
        </>
      )}
    </svg>
  );
}

type BotChatMenuProps = {
  id: string;
  bot: Bot;
  pinned: boolean;
  position: { x: number; y: number };
  trigger: RefObject<HTMLButtonElement | null>;
  onClose: (restoreFocus?: boolean) => void;
  onTogglePin?: () => void;
  onMarkUnread?: () => void;
  onOpenComputer?: () => void;
};

function BotChatMenu({
  id,
  bot,
  pinned,
  position,
  trigger,
  onClose,
  onTogglePin,
  onMarkUnread,
  onOpenComputer,
}: BotChatMenuProps) {
  const menu = useRef<HTMLDivElement>(null);
  const [copyStatus, setCopyStatus] = useState<"idle" | "copied" | "failed">("idle");
  const [placement, setPlacement] = useState(position);
  const items = () => [
    ...(menu.current?.querySelectorAll<HTMLButtonElement>("[role='menuitem']") ?? []),
  ];

  // biome-ignore lint/correctness/useExhaustiveDependencies: clipboard feedback changes the menu height, so clamp it again.
  useLayoutEffect(() => {
    const rect = menu.current?.getBoundingClientRect();
    const gutter = 8;
    setPlacement({
      x: Math.max(gutter, Math.min(position.x, window.innerWidth - (rect?.width ?? 0) - gutter)),
      y: Math.max(gutter, Math.min(position.y, window.innerHeight - (rect?.height ?? 0) - gutter)),
    });
  }, [position, copyStatus]);

  useEffect(() => {
    menu.current?.querySelector<HTMLButtonElement>("[role='menuitem']")?.focus();
    const onPointerDown = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !menu.current?.contains(event.target) &&
        !trigger.current?.contains(event.target)
      ) {
        onClose(false);
      }
    };
    const onViewportChange = () => onClose();
    const onScroll = (event: Event) => {
      if (event.target instanceof Node && !menu.current?.contains(event.target)) onClose();
    };
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("resize", onViewportChange);
    document.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("resize", onViewportChange);
      document.removeEventListener("scroll", onScroll, true);
    };
  }, [onClose, trigger]);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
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
      onClose();
    } else if (event.key === "Tab") {
      // Resume the row's natural tab order after dismissing the portal.
      onClose();
    }
    if (next !== undefined) {
      event.preventDefault();
      buttons[next]?.focus();
    }
  }

  function select(action: () => void) {
    onClose();
    action();
  }

  async function copyId() {
    try {
      await navigator.clipboard.writeText(bot.id);
      setCopyStatus("copied");
    } catch {
      setCopyStatus("failed");
    }
  }

  return (
    <div
      ref={menu}
      id={id}
      className="bot-chat-menu"
      role="menu"
      aria-label={`Options for ${bot.name}`}
      style={{ left: placement.x, top: placement.y }}
      onKeyDown={onKeyDown}
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
    >
      {onTogglePin ? (
        <button type="button" role="menuitem" tabIndex={-1} onClick={() => select(onTogglePin)}>
          <MenuGlyph kind="pin" />
          <span>{pinned ? "Unpin" : "Pin"}</span>
        </button>
      ) : null}
      {onMarkUnread ? (
        <button type="button" role="menuitem" tabIndex={-1} onClick={() => select(onMarkUnread)}>
          <MenuGlyph kind="unread" />
          <span>Mark as unread</span>
        </button>
      ) : null}
      {onOpenComputer ? (
        <button type="button" role="menuitem" tabIndex={-1} onClick={() => select(onOpenComputer)}>
          <MenuGlyph kind="computer" />
          <span>Open computer</span>
        </button>
      ) : null}
      {onTogglePin || onMarkUnread || onOpenComputer ? <hr /> : null}
      <button type="button" role="menuitem" tabIndex={-1} onClick={() => void copyId()}>
        <MenuGlyph kind="copy" />
        <span>{copyStatus === "copied" ? "Copied" : "Copy conversation ID"}</span>
      </button>
      <span className="bot-chat-menu-notice" role="status">
        {copyStatus === "copied"
          ? "Conversation ID copied"
          : copyStatus === "failed"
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
function StatusRing({ story }: { story: readonly StoryItem[] }) {
  const count = Math.max(1, story.length);
  const gapDeg = count > 1 ? RING_GAP_DEG : 0;
  const segment = ((360 / count - gapDeg) / 360) * RING_CIRCUMFERENCE;
  const gap = (gapDeg / 360) * RING_CIRCUMFERENCE;
  return (
    <svg className="bot-chat-ring" viewBox="0 0 44 44" aria-hidden="true">
      {story.map((item, index) => (
        <circle
          key={item.id}
          cx="22"
          cy="22"
          r={RING_RADIUS}
          strokeDasharray={`${segment} ${RING_CIRCUMFERENCE - segment}`}
          strokeDashoffset={-(index * (segment + gap))}
          transform="rotate(-90 22 22)"
        />
      ))}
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

function PreviewReceipt({ receipt }: { receipt: MessageReceipt }) {
  const failed = receipt.runStatus === "failed";
  const label = receiptLabel(receipt);
  return (
    <span
      className="bot-chat-receipt"
      data-delivery={receipt.delivery}
      data-failed={failed || undefined}
      role="img"
      aria-label={label}
      title={label}
    >
      <svg viewBox="0 0 16 12" aria-hidden="true">
        <path d="m1 6.5 3.5 3.5L10.5 2.5" />
        {receipt.delivery === "read" ? <path d="m6 6.5 3.5 3.5L15 2.5" /> : null}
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
