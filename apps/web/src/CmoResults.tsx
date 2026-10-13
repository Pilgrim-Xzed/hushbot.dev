import type { Page, CmoResults as Results, ResultsDay } from "@hush/contracts";
import type { Accessor } from "solid-js";
import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  on,
  onCleanup,
  Show,
} from "solid-js";
import type { SeriesMetric, SeriesPoint, SeriesWindow, WeekBar } from "./lib/cmo-results";
import {
  barText,
  changeLabel,
  channelTotals,
  countLabel,
  createCmoResults,
  dayLabel,
  editFreeLabel,
  latestReading,
  linePath,
  niceScale,
  outBars,
  outSummary,
  outTotal,
  pointText,
  resultsChannelName,
  SERIES_METRICS,
  SERIES_NAMES,
  SERIES_UNITS,
  seriesDays,
  seriesPoints,
  seriesRuns,
  seriesTicks,
  seriesWindow,
  shippedAny,
  tickLabel,
  weekOnWeek,
} from "./lib/cmo-results";
import type { CmoSpaceData } from "./lib/cmo-space-data";
import type { ContentEntry } from "./lib/cmo-space-view";
import { Markdown } from "./lib/markdown";
import { rpc } from "./lib/rpc";
import { effectiveTimeZone } from "./lib/time-zone";
import { LoadFailure, LoadingState } from "./SpacesParts";
import { WeekCard } from "./WeekCard";

export type CmoResultsProps = {
  /** The CMO Space's data: the ledger the Feed reads (its review and plan) and the Space read. */
  data: CmoSpaceData;
  /** The root CMO. */
  botId: string;
  /** Opens a ledger entry in the item pane, by key ("item:{id}"). */
  onOpen: (key: string) => void;
  /** Opens a page of the CMO's Space; without it the pages show no Open page. */
  onOpenPage?: ((pageId: string) => void) | undefined;
};

/** The pages Results shows the bodies of, in order, by the role their fixed page carries. */
const RESULTS_PAGE_ROLES = ["experiments", "results"] as const;

/**
 * Space › Results (S§3.7): the weekly review on top (the Feed's own This
 * week card, from the ledger, so it shows while the figures load or when
 * they can't), then what went out week by week and on which channels, the
 * owner's own Search Console and Analytics totals day by day over 90 days,
 * what brought visits, and the Experiments and Results pages the review
 * writes. Every chart has a table and names its marks in words; a day nobody
 * measured breaks the line, never reads 0.
 */
export function CmoResults(props: CmoResultsProps) {
  const timeZone = () => effectiveTimeZone();
  const store = createCmoResults(() => props.botId, {
    timeZone,
    // The ledger reads again on a run's end, the window's return and an action: so do Results.
    reloadOn: () => props.data.feed(),
  });
  const pages = createRolePages(
    () => props.data.space()?.spaceId ?? null,
    () => props.data.space(),
  );
  const ready = () => {
    const results = store.results();
    return results && store.state() === "ready" ? results : null;
  };

  return (
    <div class="cmo-results">
      <WeekCard feed={props.data.feed()} now={props.data.now()} />
      <Show
        when={ready()}
        fallback={
          <Show
            when={store.state() === "failed"}
            fallback={<LoadingState copy="Loading results…" />}
          >
            <LoadFailure copy="Couldn’t load results." onRetry={() => store.reload()} />
          </Show>
        }
      >
        {(results) => (
          <>
            <Show
              when={shippedAny(results())}
              fallback={<p class="cmo-results-empty">Nothing has gone out yet.</p>}
            >
              <ResultsStrip results={results()} />
              <OutPerWeek results={results()} />
            </Show>
            <SearchAndVisits
              results={results()}
              googleConnected={props.data
                .destinations()
                .some((destination) => destination.kind === "analytics")}
            />
            <Show when={shippedAny(results())}>
              <WhatWorked
                results={results()}
                entryOf={(itemId) => props.data.entries().find((entry) => holds(entry, itemId))}
                onOpen={props.onOpen}
              />
            </Show>
            <Show when={pages().length > 0}>
              <RolePages pages={pages()} onOpenPage={props.onOpenPage} />
            </Show>
          </>
        )}
      </Show>
    </div>
  );
}

/** The four numbers on top: copied from the Feed's strip. */
function ResultsStrip(props: { results: Results }) {
  const thisWeek = () => props.results.weeks.at(-1)?.out ?? 0;
  return (
    <dl class="cmo-results-strip" aria-label="Results summary">
      <div>
        <dt>Out this week</dt>
        <dd>{countLabel(thisWeek())}</dd>
      </div>
      <div>
        <dt>Live</dt>
        <dd>{countLabel(props.results.live)}</dd>
      </div>
      <div>
        <dt>Removed</dt>
        <dd>{countLabel(props.results.removed)}</dd>
      </div>
      <div>
        <dt>Edit-free</dt>
        <dd>{editFreeLabel(props.results.editFreeRate)}</dd>
      </div>
    </dl>
  );
}

/** Out per week: twelve bars, the current week in the accent, and the channels beside them. */
function OutPerWeek(props: { results: Results }) {
  const id = createUniqueId();
  const bars = createMemo(() => outBars(props.results.weeks));
  const channels = createMemo(() => channelTotals(props.results.weeks));
  return (
    <section class="cmo-results-section" aria-labelledby={id}>
      <h2 id={id}>Out per week</h2>
      <div class="cmo-results-out">
        <figure class="cmo-figure" aria-label={outSummary(props.results.weeks)}>
          <figcaption class="cmo-figure-head">
            <p class="cmo-figure-figure">
              <span class="cmo-figure-value">{countLabel(outTotal(props.results.weeks))}</span>{" "}
              <span class="cmo-figure-sub">out in {props.results.weeks.length} weeks</span>
            </p>
          </figcaption>
          <WeekBars bars={bars()} unit="out" yTitle="Out" />
          <details class="cmo-figure-table">
            <summary>Table</summary>
            <table class="cmo-results-table">
              <thead>
                <tr>
                  <th scope="col">Week of</th>
                  <th scope="col">Out</th>
                </tr>
              </thead>
              <tbody>
                <For each={bars()}>
                  {(bar) => (
                    <tr data-current={bar.current ? "" : undefined}>
                      <th scope="row">{bar.label}</th>
                      <td>{countLabel(bar.value ?? 0)}</td>
                    </tr>
                  )}
                </For>
              </tbody>
            </table>
          </details>
        </figure>
        <Show when={channels().length > 0}>
          <div class="cmo-panel">
            <table class="cmo-results-table cmo-results-channels">
              <caption>By channel</caption>
              <thead>
                <tr>
                  <th scope="col">Channel</th>
                  <th scope="col">This week</th>
                  <th scope="col">12 weeks</th>
                </tr>
              </thead>
              <tbody>
                <For each={channels()}>
                  {(row) => (
                    <tr>
                      <th scope="row">{row.name}</th>
                      <td>{countLabel(row.week)}</td>
                      <td>{countLabel(row.total)}</td>
                    </tr>
                  )}
                </For>
              </tbody>
            </table>
          </div>
        </Show>
      </div>
    </section>
  );
}

/**
 * The owner's own search and visit totals, one small chart each on its own
 * scale (never two scales on one chart): each point is the 7 days to its
 * day, the headline the newest one beside the reading a week before it.
 */
function SearchAndVisits(props: { results: Results; googleConnected: boolean }) {
  const id = createUniqueId();
  const days = createMemo(() => seriesDays(props.results.series));
  return (
    <section class="cmo-results-section" aria-labelledby={id}>
      <h2 id={id}>Search and visits</h2>
      <Show
        when={seriesWindow(days())}
        fallback={
          <p class="cmo-results-note">
            {props.googleConnected
              ? "Search and visits show after the next Measure run."
              : "Connect Google in Settings to see search and visits."}
          </p>
        }
      >
        {(range) => (
          <>
            <p class="cmo-results-note">
              From your own Search Console and Analytics. Each point is the 7 days to that day.
            </p>
            <div class="cmo-results-series">
              <For each={SERIES_METRICS}>
                {(metric) => <SeriesFigure metric={metric} days={days()} window={range()} />}
              </For>
            </div>
            <details class="cmo-figure-table">
              <summary>Table</summary>
              <table class="cmo-results-table">
                <thead>
                  <tr>
                    <th scope="col">7 days to</th>
                    <For each={SERIES_METRICS}>
                      {(metric) => <th scope="col">{SERIES_NAMES[metric]}</th>}
                    </For>
                  </tr>
                </thead>
                <tbody>
                  <For each={[...days()].reverse()}>
                    {(reading) => (
                      <tr>
                        <th scope="row">{dayLabel(reading.day)}</th>
                        <For each={SERIES_METRICS}>
                          {(metric) => <td>{figureLabel(reading[metric])}</td>}
                        </For>
                      </tr>
                    )}
                  </For>
                </tbody>
              </table>
            </details>
          </>
        )}
      </Show>
    </section>
  );
}

/** A figure in the table: "—" for one nobody read (no property of its kind), never 0. */
function figureLabel(value: number | null): string {
  return value === null ? "—" : countLabel(value);
}

/**
 * One metric: its newest 7-day total, then its line over the window on its
 * own scale; "No reading" when nobody read it (Search Console alone reads no
 * visits, Analytics alone no clicks or impressions).
 */
function SeriesFigure(props: {
  metric: SeriesMetric;
  days: readonly ResultsDay[];
  window: SeriesWindow;
}) {
  const latest = () => latestReading(props.days, props.metric);
  const points = createMemo(() => seriesPoints(props.days, props.metric, props.window));
  /** The change on the week before, as words; a change of 0 is still said ("No change"). */
  const change = () => {
    const reading = latest();
    const value = reading ? weekOnWeek(props.days, reading, props.metric) : null;
    if (value === null) return null;
    const text = changeLabel(value);
    return { text, trend: text === "No change" ? "flat" : value > 0 ? "up" : "down" };
  };
  const label = () => {
    const reading = latest();
    const name = SERIES_NAMES[props.metric];
    return reading
      ? `${name}: ${figureLabel(reading[props.metric])} in the 7 days to ${dayLabel(reading.day)}`
      : `${name}: no reading`;
  };
  return (
    <figure class="cmo-figure cmo-figure-series" aria-label={label()}>
      <figcaption class="cmo-figure-head">
        <h3>{SERIES_NAMES[props.metric]}</h3>
        <Show
          when={latest()}
          fallback={
            <p class="cmo-figure-figure">
              <span class="cmo-figure-sub">No reading</span>
            </p>
          }
        >
          {(reading) => (
            <p class="cmo-figure-figure">
              <span class="cmo-figure-value">{figureLabel(reading()[props.metric])}</span>
              <span class="cmo-figure-sub">7 days to {dayLabel(reading().day)}</span>
              <Show when={change()}>
                {(delta) => (
                  <span class="cmo-figure-delta" data-trend={delta().trend}>
                    {delta().text} vs the week before
                  </span>
                )}
              </Show>
            </p>
          )}
        </Show>
      </figcaption>
      <Show when={points().length > 0}>
        <LineChart
          name={SERIES_NAMES[props.metric]}
          unit={SERIES_UNITS[props.metric]}
          points={points()}
          window={props.window}
        />
      </Show>
    </figure>
  );
}

/**
 * One series over the window: a 2px line on a round axis, broken wherever a
 * day has no reading (a reading alone shows as a dot), and a dot on the newest
 * reading. A pointer finds the nearest day (a hairline and a card name it);
 * so do the arrow keys, Home and End, the plot being a slider over the days
 * whose value a screen reader hears in words. The table holds every value.
 */
function LineChart(props: {
  name: string;
  unit: string;
  points: SeriesPoint[];
  window: SeriesWindow;
}) {
  const scale = createMemo(() =>
    niceScale(Math.max(0, ...props.points.map((point) => point.value))),
  );
  const runs = createMemo(() => seriesRuns(props.points));
  const span = () => Math.max(1, props.window.days - 1);
  const x = (at: number) => `${(at / span()) * 100}%`;
  const y = (value: number) => `${(value / scale().max) * 100}%`;
  const [active, setActive] = createSignal<number | null>(null);
  const current = () => {
    const index = active();
    return index === null ? null : (props.points[index] ?? null);
  };
  const newest = () => props.points.at(-1) ?? null;
  const edge = (at: number) =>
    at / span() < 0.2 ? "start" : at / span() > 0.8 ? "end" : undefined;
  let plot: HTMLDivElement | undefined;
  const rtl = () => (plot ? getComputedStyle(plot).direction === "rtl" : false);
  /** The point nearest the pointer's day. */
  const nearest = (clientX: number): number | null => {
    if (!plot || props.points.length === 0) return null;
    const box = plot.getBoundingClientRect();
    if (box.width <= 0) return null;
    const share = Math.min(1, Math.max(0, (clientX - box.left) / box.width));
    const at = (rtl() ? 1 - share : share) * span();
    let best = 0;
    props.points.forEach((point, index) => {
      const shown = props.points[best];
      if (shown && Math.abs(point.at - at) < Math.abs(shown.at - at)) best = index;
    });
    return best;
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const last = props.points.length - 1;
    if (last < 0) return;
    const index = active() ?? last;
    const back = rtl() ? "ArrowRight" : "ArrowLeft";
    const forward = rtl() ? "ArrowLeft" : "ArrowRight";
    const next =
      event.key === back || event.key === "ArrowDown"
        ? Math.max(0, index - 1)
        : event.key === forward || event.key === "ArrowUp"
          ? Math.min(last, index + 1)
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? last
              : null;
    if (next === null) return;
    event.preventDefault();
    setActive(next);
  };
  const shown = () => current() ?? newest();
  return (
    <div class="cmo-chart cmo-line-chart">
      <span class="cmo-chart-y-title" aria-hidden="true">
        7-day total
      </span>
      <div class="cmo-chart-y" aria-hidden="true">
        <For each={scale().ticks}>{(tick) => <span>{tickLabel(tick)}</span>}</For>
      </div>
      <div class="cmo-chart-grid" aria-hidden="true">
        <For each={scale().ticks}>{(tick) => <span style={{ "inset-block-end": y(tick) }} />}</For>
      </div>
      {/* biome-ignore lint/a11y/useFocusableInteractive: tabindex={0} makes it focusable; the rule reads only the camel-cased tabIndex */}
      <div
        ref={plot}
        class="cmo-line-plot"
        role="slider"
        tabindex={0}
        aria-label={`${props.name} by day`}
        aria-valuemin={0}
        aria-valuemax={Math.max(0, props.points.length - 1)}
        aria-valuenow={active() ?? Math.max(0, props.points.length - 1)}
        aria-valuetext={(() => {
          const point = shown();
          return point ? pointText(point, props.unit) : undefined;
        })()}
        onPointerMove={(event) => setActive(nearest(event.clientX))}
        onPointerDown={(event) => setActive(nearest(event.clientX))}
        onPointerLeave={() => {
          if (document.activeElement !== plot) setActive(null);
        }}
        onFocus={() => {
          // A press already chose its day; the keyboard starts on the newest.
          if (active() === null) setActive(props.points.length - 1);
        }}
        onBlur={() => setActive(null)}
        onKeyDown={onKeyDown}
      >
        <svg
          class="cmo-line-svg"
          viewBox={`0 0 ${span()} 100`}
          preserveAspectRatio="none"
          aria-hidden="true"
          focusable="false"
        >
          <For each={runs()}>
            {(run) => (
              <path
                class="cmo-line"
                d={linePath(run, scale())}
                vector-effect="non-scaling-stroke"
              />
            )}
          </For>
        </svg>
        <For each={runs().filter((run) => run.length === 1)}>
          {(run) => (
            <span
              class="cmo-line-dot"
              data-lone=""
              aria-hidden="true"
              style={{
                "inset-inline-start": x(run[0]?.at ?? 0),
                "inset-block-end": y(run[0]?.value ?? 0),
              }}
            />
          )}
        </For>
        <Show when={newest()}>
          {(point) => (
            <span
              class="cmo-line-dot"
              aria-hidden="true"
              style={{ "inset-inline-start": x(point().at), "inset-block-end": y(point().value) }}
            />
          )}
        </Show>
        <Show when={current()}>
          {(point) => (
            <>
              <span
                class="cmo-line-cross"
                aria-hidden="true"
                style={{ "inset-inline-start": x(point().at) }}
              />
              <span
                class="cmo-line-dot"
                data-active=""
                aria-hidden="true"
                style={{
                  "inset-inline-start": x(point().at),
                  "inset-block-end": y(point().value),
                }}
              />
              <span
                class="cmo-line-tip"
                data-edge={edge(point().at)}
                aria-hidden="true"
                style={{ "inset-inline-start": x(point().at) }}
              >
                <strong>
                  {countLabel(point().value)} {props.unit}
                </strong>
                <span>7 days to {dayLabel(point().day)}</span>
              </span>
            </>
          )}
        </Show>
      </div>
      <div class="cmo-line-x" aria-hidden="true">
        <For each={seriesTicks(props.window)}>
          {(tick) => (
            <span data-edge={edge(tick.at)} style={{ "inset-inline-start": x(tick.at) }}>
              {tick.label}
            </span>
          )}
        </For>
      </div>
    </div>
  );
}

/**
 * Twelve weekly bars on a round axis: hairline gridlines at the ticks, the
 * week under each bar (every other one on a narrow chart), the current week
 * solid and its value on its cap, the others muted. Each bar is named in
 * words for a screen reader and on hover.
 */
function WeekBars(props: { bars: WeekBar[]; unit: string; yTitle: string }) {
  const scale = createMemo(() => niceScale(Math.max(0, ...props.bars.map((bar) => bar.value))));
  const at = (value: number) => `${(value / scale().max) * 100}%`;
  return (
    <div class="cmo-chart">
      <span class="cmo-chart-y-title" aria-hidden="true">
        {props.yTitle}
      </span>
      <div class="cmo-chart-y" aria-hidden="true">
        <For each={scale().ticks}>{(tick) => <span>{tickLabel(tick)}</span>}</For>
      </div>
      <div class="cmo-chart-grid" aria-hidden="true">
        <For each={scale().ticks}>{(tick) => <span style={{ "inset-block-end": at(tick) }} />}</For>
      </div>
      <ol class="cmo-bars">
        <For each={props.bars}>
          {(bar) => (
            <li
              data-current={bar.current ? "" : undefined}
              data-zero={bar.value === 0 ? "" : undefined}
              style={{ "--bar": at(bar.value) }}
            >
              <span class="sr-only">{barText(bar, props.unit)}</span>
              <span class="cmo-bar" aria-hidden="true">
                <Show when={bar.current}>
                  <span class="cmo-bar-value">{countLabel(bar.value)}</span>
                </Show>
                <span class="cmo-bar-tip">
                  <strong>
                    {countLabel(bar.value)} {props.unit}
                  </strong>
                  <span>Week of {bar.label}</span>
                </span>
              </span>
              <span class="cmo-bar-x" aria-hidden="true">
                {bar.label}
              </span>
            </li>
          )}
        </For>
      </ol>
      <span class="cmo-chart-x-title" aria-hidden="true">
        Week of
      </span>
    </div>
  );
}

/** Whether a Library entry shows the ledger row `itemId`: its own entry, or its page's fixes. */
function holds(entry: ContentEntry, itemId: string): boolean {
  if (entry.kind === "item") return entry.item.id === itemId;
  if (entry.kind === "fixes") return entry.page.fixes.some((fix) => fix.id === itemId);
  return false;
}

/** "Articles · 40 visits · 12 clicks", naming only the figures somebody read (R20). */
function topMeta(item: Results["top"][number]): string {
  return [
    resultsChannelName(item.channel),
    ...(item.sessions === null ? [] : [`${countLabel(item.sessions)} visits`]),
    ...(item.clicks === null ? [] : [`${countLabel(item.clicks)} clicks`]),
  ].join(" · ");
}

/**
 * What brought visits: the top items by their latest Google figures, each
 * opening its pane where the Library still lists it (a site fix opens its
 * page's fixes).
 */
function WhatWorked(props: {
  results: Results;
  entryOf: (itemId: string) => ContentEntry | undefined;
  onOpen: (key: string) => void;
}) {
  const id = createUniqueId();
  /** The meter shows visits, or clicks where no visits were read (Search Console alone). */
  const measure = createMemo(() =>
    props.results.top.some((item) => item.sessions !== null) ? "sessions" : "clicks",
  );
  const share = (item: Results["top"][number]) => item[measure()] ?? 0;
  const most = createMemo(() => Math.max(0, ...props.results.top.map(share)));
  return (
    <section class="cmo-results-section" aria-labelledby={id}>
      <h2 id={id}>What worked</h2>
      <Show
        when={props.results.top.length > 0}
        fallback={<p class="cmo-results-note">Figures arrive a week after something goes out.</p>}
      >
        <ol class="cmo-top">
          <For each={props.results.top}>
            {(item) => {
              const key = () => props.entryOf(item.itemId)?.key;
              return (
                <li
                  style={{
                    "--share": most() > 0 ? `${(share(item) / most()) * 100}%` : "0%",
                  }}
                >
                  <Show when={key()} fallback={<span class="cmo-top-title">{item.title}</span>}>
                    {(open) => (
                      <button
                        type="button"
                        class="cmo-top-title cmo-top-open"
                        data-item={open()}
                        onClick={() => props.onOpen(open())}
                      >
                        {item.title}
                      </button>
                    )}
                  </Show>
                  <span class="cmo-top-meter" aria-hidden="true" />
                  <span class="cmo-top-meta">{topMeta(item)}</span>
                </li>
              );
            }}
          </For>
        </ol>
      </Show>
    </section>
  );
}

/** The Experiments and Results pages, as the weekly review writes them. */
function RolePages(props: { pages: Page[]; onOpenPage?: ((pageId: string) => void) | undefined }) {
  const id = createUniqueId();
  return (
    <section class="cmo-results-section" aria-labelledby={id}>
      <h2 id={id}>Pages</h2>
      <div class="cmo-results-pages">
        <For each={props.pages}>
          {(page) => (
            <article class="cmo-results-page" aria-labelledby={`${id}-${page.id}`}>
              <header>
                <h3 id={`${id}-${page.id}`}>{page.title}</h3>
                <Show when={props.onOpenPage}>
                  {(open) => (
                    <button type="button" class="text-btn" onClick={() => open()(page.id)}>
                      Open page
                    </button>
                  )}
                </Show>
              </header>
              <Markdown source={page.body} />
            </article>
          )}
        </For>
      </div>
    </section>
  );
}

/**
 * The CMO Space's Experiments and Results pages with their bodies, read
 * again whenever the Space read is (`trigger`); empty until they land, and a
 * later failed read keeps what was read. Pages without a body are left out.
 */
function createRolePages(
  spaceId: Accessor<string | null>,
  trigger: Accessor<unknown>,
): Accessor<Page[]> {
  const [pages, setPages] = createSignal<Page[]>([]);
  createEffect(
    on([spaceId, trigger], ([id]) => {
      if (!id) {
        setPages([]);
        return;
      }
      let cancelled = false;
      const read = async () => {
        const { pages: all } = await rpc.pages.list({ spaceId: id });
        const wanted = RESULTS_PAGE_ROLES.flatMap((role) => {
          const found = all.find((page) => page.role === role);
          return found ? [found] : [];
        });
        const bodies = await Promise.all(
          wanted.map((page) =>
            rpc.pages
              .get({ spaceId: id, pageId: page.id })
              .then(({ page: full }) => full)
              .catch(() => null),
          ),
        );
        return bodies.filter((page): page is Page => page !== null && page.body.trim() !== "");
      };
      read()
        .then((loaded) => {
          if (!cancelled) setPages(loaded);
        })
        .catch(() => {});
      onCleanup(() => {
        cancelled = true;
      });
    }),
  );
  return pages;
}
