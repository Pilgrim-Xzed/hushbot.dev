import {
  clampSidebarWidth,
  SIDEBAR_WIDTH_DEFAULT,
  SIDEBAR_WIDTH_MAX,
  SIDEBAR_WIDTH_MIN,
  SIDEBAR_WIDTH_STEP,
  widthFromPointer,
} from "./lib/sidebar-width";

type SidebarResizeHandleProps = {
  /** The sidebar's inline size in pixels. */
  width: number;
  onWidth: (width: number) => void;
  /** A drag or key finished on this rendered width: safe to persist. */
  onWidthCommit: (width: number) => void;
};

/**
 * The sidebar's inline-end seam. Dragging or arrow keys change the sidebar's
 * width; a double-click restores the default. The sidebar box is the handle's
 * parent.
 */
export function SidebarResizeHandle(props: SidebarResizeHandleProps) {
  let dragging = false;
  const sidebarBox = (element: HTMLElement) =>
    (element.parentElement ?? element).getBoundingClientRect();
  return (
    // biome-ignore lint/a11y/useSemanticElements: a separator is the ARIA pattern for a splitter; no HTML element carries it
    <div
      class="sidebar-resize"
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize sidebar"
      aria-valuemin={SIDEBAR_WIDTH_MIN}
      aria-valuemax={SIDEBAR_WIDTH_MAX}
      aria-valuenow={props.width}
      tabindex={0}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        dragging = true;
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        if (!dragging) return;
        props.onWidth(widthFromPointer(sidebarBox(event.currentTarget).left, event.clientX));
      }}
      onPointerUp={(event) => {
        if (!dragging) return;
        dragging = false;
        event.currentTarget.releasePointerCapture(event.pointerId);
        props.onWidthCommit(props.width);
      }}
      onDblClick={() => {
        props.onWidth(SIDEBAR_WIDTH_DEFAULT);
        props.onWidthCommit(SIDEBAR_WIDTH_DEFAULT);
      }}
      onKeyDown={(event) => {
        // The handle sits on the sidebar's inline-end edge: left shrinks it.
        const delta =
          event.key === "ArrowLeft"
            ? -SIDEBAR_WIDTH_STEP
            : event.key === "ArrowRight"
              ? SIDEBAR_WIDTH_STEP
              : 0;
        if (delta === 0) return;
        event.preventDefault();
        const next = clampSidebarWidth(props.width + delta);
        props.onWidth(next);
        props.onWidthCommit(next);
      }}
    />
  );
}
