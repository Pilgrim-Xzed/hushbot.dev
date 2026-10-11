import { Show } from "solid-js";

/** Quiet Fold: two ribbon forms separated by a private seam. */
export function Brand(props: { variant?: "app" | "signature" } = {}) {
  const signature = () => props.variant === "signature";
  return (
    <div class="brand" data-variant={props.variant ?? "app"}>
      <svg
        class="brand-icon"
        viewBox={signature() ? "224 168 576 688" : "0 0 1024 1024"}
        aria-hidden="true"
      >
        <Show when={!signature()}>
          <rect class="brand-icon-tile" width="1024" height="1024" rx="224" />
        </Show>
        <path
          class="brand-icon-glyph"
          d="M248 292C248 230 284 192 338 192C404 192 452 243 452 312V418C452 464 467 491 500 530L556 596V672H416C313 672 248 611 248 515ZM504 388H622C711 388 776 454 776 542V740C776 798 741 832 684 832C620 832 572 783 572 724C572 686 592 650 612 604C630 556 621 513 586 475L504 436Z"
        />
      </svg>
      <span class="wordmark">hush</span>
    </div>
  );
}
