import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { ComposerTextFileError, readComposerTextFile } from "./lib/composer-text-file";

type ComposerAddMenuProps = {
  disabled?: boolean;
  onText: (text: string) => void;
  onSkills?: () => void;
  onConnectApps?: () => void;
  onError: (message: string) => void;
};

export function ComposerAddMenu({
  disabled = false,
  onText,
  onSkills,
  onConnectApps,
  onError,
}: ComposerAddMenuProps) {
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const firstFocus = useRef<"first" | "last">("first");
  const importRef = useRef<AbortController | null>(null);

  useEffect(() => () => importRef.current?.abort(), []);

  useEffect(() => {
    if (!disabled) return;
    setOpen(false);
    importRef.current?.abort();
  }, [disabled]);

  useLayoutEffect(() => {
    if (!open) return;
    const items = menuRef.current?.querySelectorAll<HTMLButtonElement>("[role=menuitem]");
    items?.[firstFocus.current === "last" ? items.length - 1 : 0]?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
    };
  }, [open]);

  const close = (restoreFocus = false) => {
    setOpen(false);
    if (restoreFocus) triggerRef.current?.focus();
  };

  const importFile = async (file: File) => {
    importRef.current?.abort();
    const controller = new AbortController();
    importRef.current = controller;
    try {
      const text = await readComposerTextFile(file, controller.signal);
      if (!controller.signal.aborted && importRef.current === controller) onText(text);
    } catch (error) {
      if (!controller.signal.aborted && importRef.current === controller) {
        onError(
          error instanceof ComposerTextFileError
            ? error.message
            : "Couldn’t read that file. Try again.",
        );
      }
    }
  };

  return (
    <div className="composer-actions" ref={rootRef}>
      <button
        ref={triggerRef}
        type="button"
        className="composer-tool composer-add"
        aria-label="Composer actions"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        disabled={disabled}
        onClick={() => {
          firstFocus.current = "first";
          setOpen((value) => !value);
        }}
        onKeyDown={(event) => {
          if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
          event.preventDefault();
          firstFocus.current = event.key === "ArrowUp" ? "last" : "first";
          setOpen(true);
        }}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M12 5v14M5 12h14" />
        </svg>
      </button>
      <input
        ref={fileRef}
        type="file"
        accept=".txt,.md,.csv,.json,text/plain,text/markdown,text/csv,application/json"
        hidden
        aria-label="Attach text file"
        disabled={disabled}
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file && !disabled) void importFile(file);
        }}
      />
      {open ? (
        <div
          id={menuId}
          ref={menuRef}
          role="menu"
          aria-label="Composer actions"
          className="composer-add-menu"
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              close(true);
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
          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            className="composer-menu-item"
            onClick={() => {
              close(true);
              fileRef.current?.click();
            }}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="m8 12 6-6a3 3 0 0 1 4 4l-8 8a5 5 0 0 1-7-7l8-8m4 5-7 7a1 1 0 0 1-2-2l6-6" />
            </svg>
            Attach text file
          </button>
          {onSkills ? (
            <button
              type="button"
              role="menuitem"
              tabIndex={-1}
              className="composer-menu-item"
              onClick={() => {
                close();
                onSkills();
              }}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="m12 3 9 5-9 5-9-5 9-5Zm-9 9 9 5 9-5M3 16l9 5 9-5" />
              </svg>
              Use a skill
            </button>
          ) : null}
          {onConnectApps ? (
            <button
              type="button"
              role="menuitem"
              tabIndex={-1}
              className="composer-menu-item"
              onClick={() => {
                close();
                onConnectApps();
              }}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M8 3v5m8-5v5M6 8h12v3a6 6 0 0 1-12 0V8Zm6 9v4" />
              </svg>
              Connect apps
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
