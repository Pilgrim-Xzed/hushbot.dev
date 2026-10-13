import { createSignal, createUniqueId, For, Show } from "solid-js";
import type { SerpMode, SerpRichResult, SerpSide, SerpVersions } from "./lib/serp";
import {
  breadcrumbOf,
  charCount,
  meterState,
  monogramOf,
  ownSiteIcon,
  SERP_DESCRIPTION_LIMIT,
  SERP_FAQ_ROWS,
  SERP_TITLE_LIMIT,
  siteNameFor,
} from "./lib/serp";

export type SerpPreviewProps = {
  /** The page the result stands for; shown as its breadcrumb, never opened. */
  url: string;
  /** The brand on the result; else the after title's brand, else the host. */
  siteName?: string | undefined;
  /** Absent when no fix touches it: a muted placeholder says it stays as it is. */
  title?: SerpVersions | undefined;
  description?: SerpVersions | undefined;
  side: SerpSide;
  /** Shows the Now / After switch; leave it out where the side is settled. */
  onSideChange?: ((side: SerpSide) => void) | undefined;
  mode?: SerpMode | undefined;
  /** What a schema fix adds under the snippet; pass it only where it applies. */
  rich?: SerpRichResult | null | undefined;
  /** The site's icon on the app's own origin; the monogram stands in until it loads. */
  iconSrc?: string | undefined;
};

/** What the result shows for one field on one side, or why it shows a placeholder. */
type Shown = { text: string } | { missing: "unchanged" | "empty" };

const shownOf = (versions: SerpVersions | undefined, side: SerpSide): Shown => {
  if (!versions) return { missing: "unchanged" };
  const text = versions[side].trim();
  return text ? { text } : { missing: "empty" };
};

const textOf = (shown: Shown) => ("text" in shown ? shown.text : undefined);

function placeholderNote(title: Shown, description: Shown): string {
  const missing = (field: Shown) => ("missing" in field ? field.missing : null);
  const titleGap = missing(title);
  const descriptionGap = missing(description);
  if (titleGap === "unchanged" && descriptionGap === "unchanged") {
    return "Title and description unchanged";
  }
  const notes = [
    titleGap === "unchanged" ? "Title unchanged" : titleGap === "empty" ? "No title" : null,
    descriptionGap === "unchanged"
      ? "Description unchanged"
      : descriptionGap === "empty"
        ? "No description"
        : null,
  ];
  return notes.filter(Boolean).join(" · ");
}

/**
 * A page as a results page lists it: site, breadcrumb, a one-line title and a
 * two-line snippet (mobile: two and three). It imitates the look only; the
 * title is text, and the icon comes from the app's origin, never the site.
 */
export function SerpPreview(props: SerpPreviewProps) {
  const mode = () => props.mode ?? "desktop";
  const site = () => props.siteName?.trim() || siteNameFor(props.title?.after, props.url);
  const crumb = () => breadcrumbOf(props.url);
  const title = () => shownOf(props.title, props.side);
  const description = () => shownOf(props.description, props.side);
  const note = () => placeholderNote(title(), description());
  const questions = () =>
    props.rich?.type === "FAQPage" ? props.rich.questions.slice(0, SERP_FAQ_ROWS) : [];
  const richLine = () =>
    props.rich && !(props.rich.type === "FAQPage" && props.rich.questions.length)
      ? `Rich result: ${props.rich.type}`
      : null;
  const captionId = createUniqueId();
  return (
    <figure class="serp" data-mode={mode()} data-side={props.side} aria-labelledby={captionId}>
      <figcaption id={captionId} class="sr-only">
        {`Search result preview, ${props.side === "after" ? "after fixes" : "now"}`}
      </figcaption>
      <Show when={props.onSideChange}>
        {(change) => (
          <fieldset class="spaces-mode serp-switch" aria-label="Search preview version">
            <button
              type="button"
              aria-pressed={props.side === "now"}
              onClick={() => change()("now")}
            >
              Now
            </button>
            <button
              type="button"
              aria-pressed={props.side === "after"}
              onClick={() => change()("after")}
            >
              After
            </button>
          </fieldset>
        )}
      </Show>
      <div class="serp-result">
        <div class="serp-source">
          <SiteIcon src={props.iconSrc} name={site()} />
          <span class="serp-site">{site()}</span>
          <span class="serp-url">
            {crumb().origin}
            <For each={crumb().segments}>{(segment) => <span> › {segment}</span>}</For>
          </span>
        </div>
        <Show
          when={textOf(title())}
          fallback={
            <div class="serp-skeleton" data-field="title" aria-hidden="true">
              <i />
            </div>
          }
        >
          {(text) => <p class="serp-title">{text()}</p>}
        </Show>
        <Show
          when={textOf(description())}
          fallback={
            <div class="serp-skeleton" data-field="description" aria-hidden="true">
              <i />
              <i />
            </div>
          }
        >
          {(text) => <p class="serp-snippet">{text()}</p>}
        </Show>
        <Show when={note()}>{(text) => <p class="serp-note">{text()}</p>}</Show>
        <Show when={questions().length}>
          <ul class="serp-faq">
            <For each={questions()}>
              {(question) => (
                <li>
                  <span>{question}</span>
                  <svg viewBox="0 0 20 20" aria-hidden="true">
                    <path d="m5.5 8 4.5 4.5L14.5 8" />
                  </svg>
                </li>
              )}
            </For>
          </ul>
        </Show>
        <Show when={richLine()}>{(text) => <p class="serp-rich">{text()}</p>}</Show>
      </div>
    </figure>
  );
}

/**
 * A site's mark: its icon in a circle, the name's first letter until the icon
 * loads, and for good when it fails or there is none. Never a broken image,
 * and only from the app's own icon route: any other src shows the letter.
 * `--site-icon-size` sets the circle (26px by default).
 */
export function SiteIcon(props: { src?: string | undefined; name: string }) {
  const [loaded, setLoaded] = createSignal<string>();
  const [failed, setFailed] = createSignal<string>();
  const src = () => ownSiteIcon(props.src);
  const state = () =>
    !src() || failed() === src() ? "none" : loaded() === src() ? "loaded" : "loading";
  return (
    <span class="site-icon" data-state={state()} aria-hidden="true">
      <Show when={state() !== "loaded"}>
        <span class="site-icon-monogram">{monogramOf(props.name)}</span>
      </Show>
      <Show when={state() === "none" ? undefined : src()}>
        {(icon) => (
          <img
            src={icon()}
            alt=""
            decoding="async"
            loading="lazy"
            onLoad={(event) => setLoaded(event.currentTarget.getAttribute("src") ?? undefined)}
            onError={(event) => setFailed(event.currentTarget.getAttribute("src") ?? undefined)}
          />
        )}
      </Show>
    </span>
  );
}

/** One length against its limit: the count, and a slim bar in the state's color. */
function SerpMeter(props: { label: string; text: string; limit: number }) {
  const count = () => charCount(props.text);
  const over = () => count() - props.limit;
  const name = () =>
    `${props.label}: ${count()} of ${props.limit} characters${over() > 0 ? `, ${over()} over` : ""}`;
  return (
    // biome-ignore lint/a11y/useSemanticElements: a native meter stops at its max, and this one names how far over the limit a text runs.
    <div
      class="serp-meter"
      role="meter"
      aria-label={name()}
      aria-valuemin={0}
      aria-valuemax={props.limit}
      aria-valuenow={Math.min(count(), props.limit)}
      data-state={meterState(count(), props.limit)}
    >
      <span class="serp-meter-label">{props.label}</span>
      <span class="serp-meter-count">
        {count()} / {props.limit}
      </span>
      <span class="serp-meter-bar">
        <span style={{ "inline-size": `${Math.min(count() / props.limit, 1) * 100}%` }} />
      </span>
    </div>
  );
}

/**
 * The lengths a results page cuts at, under the preview: "Title 54 / 60",
 * "Description 130 / 160". Pass the texts the preview shows; an absent one
 * has no meter.
 */
export function SerpMeters(props: {
  title?: string | undefined;
  description?: string | undefined;
}) {
  return (
    <Show when={props.title?.trim() || props.description?.trim()}>
      <div class="serp-meters">
        <Show when={props.title?.trim()}>
          {(text) => <SerpMeter label="Title" text={text()} limit={SERP_TITLE_LIMIT} />}
        </Show>
        <Show when={props.description?.trim()}>
          {(text) => <SerpMeter label="Description" text={text()} limit={SERP_DESCRIPTION_LIMIT} />}
        </Show>
      </div>
    </Show>
  );
}

/** The document's one Desktop / Mobile choice for every preview in it. */
export function SerpModeSwitch(props: { mode: SerpMode; onModeChange: (mode: SerpMode) => void }) {
  return (
    <fieldset class="spaces-mode serp-mode-switch" aria-label="Search preview size">
      <button
        type="button"
        aria-pressed={props.mode === "desktop"}
        onClick={() => props.onModeChange("desktop")}
      >
        Desktop
      </button>
      <button
        type="button"
        aria-pressed={props.mode === "mobile"}
        onClick={() => props.onModeChange("mobile")}
      >
        Mobile
      </button>
    </fieldset>
  );
}
