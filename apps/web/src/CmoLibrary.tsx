import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  Match,
  on,
  Show,
  Switch,
} from "solid-js";
import { CmoPreview, EntryMark } from "./CmoPreview";
import type { CmoSpaceData } from "./lib/cmo-space-data";
import type { ContentEntry, ContentGroup, LibraryFilter } from "./lib/cmo-space-view";
import {
  CONTENT_CHANNEL_NAMES,
  CONTENT_GROUP_NAMES,
  CONTENT_GROUP_ORDER,
  channelsPresent,
  filterEntries,
  GROUP_PAGE,
  groupCounts,
  metaLine,
  NO_FILTER,
  needChip,
  SPACE_GROUPS,
  statusWord,
} from "./lib/cmo-space-view";
import { clockLabel } from "./lib/feed";
import { effectiveTimeZone } from "./lib/time-zone";
import { ChevronGlyph, LoadFailure, LoadingState, Menu } from "./SpacesParts";
import { buttonQuiet } from "./ui";

export type CmoLibraryProps = {
  data: CmoSpaceData;
  botId: string;
  layout: "grid" | "list";
  query?: string;
  /** The entry open in the item pane, by key. */
  selected: string | null;
  onOpen: (key: string) => void;
};

/** What every card and row reads: the clock, the zone, the brand and the destinations. */
type Shared = {
  botId: string;
  data: CmoSpaceData;
  timeZone: string;
  selected: string | null;
  onOpen: (key: string) => void;
};

/**
 * The CMO Space's Library: everything the CMO made, as it will show where it
 * goes. Needs you, Going out and Shipped are the Feed's own sections; Drafts
 * (post blocks on pages, article and video pages) and Archived come from the
 * Space read and hide when it is missing. Status chips and a channel menu
 * narrow it; overview groups show four and selected groups page by twelve. A card opens the
 * item pane beside it.
 */
export function CmoLibrary(props: CmoLibraryProps) {
  const timeZone = () => effectiveTimeZone();
  const filter = () => props.data.filter();
  const entries = () => props.data.entries();
  const [sort, setSort] = createSignal<"recent" | "name">("recent");
  const searched = createMemo(() => {
    const query = props.query?.trim().toLocaleLowerCase() ?? "";
    return entries().filter((entry) => {
      const body =
        entry.kind === "item"
          ? entry.item.body
          : entry.kind === "draft"
            ? entry.draft.body
            : entry.article.opening;
      return !query || `${entry.title}\n${body}`.toLocaleLowerCase().includes(query);
    });
  });
  const hasSpace = () => props.data.spaceState() === "ready";
  /** The groups this read can fill; without the Space read, Drafts and Archived are gone. */
  const groups = createMemo(() =>
    CONTENT_GROUP_ORDER.filter((group) => hasSpace() || !SPACE_GROUPS.has(group)),
  );
  const counts = createMemo(() => groupCounts(searched(), filter().channel));
  const channels = createMemo(() => channelsPresent(entries()));
  const shown = createMemo(() =>
    [...filterEntries(searched(), filter())].sort((a, b) =>
      sort() === "name"
        ? a.title.localeCompare(b.title) || a.key.localeCompare(b.key)
        : b.at.localeCompare(a.at) || a.key.localeCompare(b.key),
    ),
  );
  const loading = () =>
    props.data.state() === "loading" ||
    (props.data.state() === "ready" && props.data.spaceState() === "loading");
  const setFilter = (next: Partial<LibraryFilter>) =>
    props.data.setFilter({ ...filter(), ...next });
  const channelLabel = () => {
    const { channel } = filter();
    return channel === "all" ? "All channels" : CONTENT_CHANNEL_NAMES[channel];
  };
  const shared = (): Shared => ({
    botId: props.botId,
    data: props.data,
    timeZone: timeZone(),
    selected: props.selected,
    onOpen: props.onOpen,
  });

  return (
    <div class="cmo-library">
      <Switch>
        <Match when={props.data.state() === "failed"}>
          <LoadFailure copy="Couldn’t load the library." onRetry={() => props.data.reload()} />
        </Match>
        <Match when={loading()}>
          <LoadingState copy="Loading the library…" />
        </Match>
        <Match when={entries().length === 0}>
          <div class="spaces-empty cmo-empty">
            <p>Drafts and posts show up here.</p>
          </div>
        </Match>
        <Match when={true}>
          <div class="cmo-filters">
            <fieldset class="spaces-quick-filters" aria-label="Status">
              <button
                type="button"
                aria-pressed={filter().status === "all"}
                onClick={() => setFilter({ status: "all" })}
              >
                All
              </button>
              <For each={groups()}>
                {(group) => (
                  <button
                    type="button"
                    aria-pressed={filter().status === group}
                    onClick={() => setFilter({ status: group })}
                  >
                    {CONTENT_GROUP_NAMES[group]}
                    <span class="cmo-count">{counts()[group]}</span>
                  </button>
                )}
              </For>
            </fieldset>
            <div class="cmo-filter-menus">
              <Menu
                label="Channel"
                text={channelLabel()}
                class="cmo-channel"
                icon={<ChevronGlyph />}
                align="end"
                marked={filter().channel !== "all"}
                entries={[
                  {
                    label: "All channels",
                    checked: filter().channel === "all",
                    onSelect: () => setFilter({ channel: "all" }),
                  },
                  ...channels().map((channel) => ({
                    label: CONTENT_CHANNEL_NAMES[channel],
                    checked: filter().channel === channel,
                    onSelect: () => setFilter({ channel }),
                  })),
                ]}
              />
              <Menu
                label="Sort content"
                text={sort() === "recent" ? "Recent" : "Name"}
                class="cmo-channel"
                icon={<ChevronGlyph />}
                align="end"
                entries={[
                  {
                    label: "Recent",
                    checked: sort() === "recent",
                    onSelect: () => setSort("recent"),
                  },
                  { label: "Name", checked: sort() === "name", onSelect: () => setSort("name") },
                ]}
              />
            </div>
          </div>
          <Show
            when={shown().length > 0}
            fallback={
              <div class="spaces-empty cmo-empty">
                <p>Nothing matches.</p>
                <Show when={filter().status !== "all" || filter().channel !== "all"}>
                  <button
                    type="button"
                    class={buttonQuiet}
                    onClick={() => props.data.setFilter(NO_FILTER)}
                  >
                    Clear filters
                  </button>
                </Show>
              </div>
            }
          >
            <For
              each={groups().filter(
                (group) =>
                  (filter().status === "all" || filter().status === group) &&
                  shown().some((entry) => entry.group === group),
              )}
            >
              {(group) => (
                <GroupSection
                  group={group}
                  entries={shown().filter((entry) => entry.group === group)}
                  // Archived waits behind its toggle unless it is the chosen status.
                  collapsible={group === "archived" && filter().status !== "archived"}
                  overview={filter().status === "all"}
                  scope={`${filter().channel}:${props.query ?? ""}:${sort()}`}
                  onViewAll={() => setFilter({ status: group })}
                  layout={props.layout}
                  shared={shared()}
                />
              )}
            </For>
          </Show>
        </Match>
      </Switch>
    </div>
  );
}

function GroupSection(props: {
  group: ContentGroup;
  entries: readonly ContentEntry[];
  collapsible: boolean;
  overview: boolean;
  scope: string;
  onViewAll: () => void;
  layout: "grid" | "list";
  shared: Shared;
}) {
  const headingId = createUniqueId();
  const listId = createUniqueId();
  const [open, setOpen] = createSignal(false);
  const [page, setPage] = createSignal(0);
  createEffect(
    on(
      () => [props.scope, props.overview],
      () => setPage(0),
    ),
  );
  const lastPage = () => Math.max(0, Math.ceil(props.entries.length / GROUP_PAGE) - 1);
  const currentPage = () => Math.min(page(), lastPage());
  const name = () => CONTENT_GROUP_NAMES[props.group];
  const hidden = () => props.collapsible && !open();
  /** Keys, so a card whose row the server returned anew keeps its element. */
  const keys = createMemo(() =>
    (props.overview
      ? props.entries.slice(0, 4)
      : props.entries.slice(currentPage() * GROUP_PAGE, (currentPage() + 1) * GROUP_PAGE)
    ).map((entry) => entry.key),
  );
  const byKey = createMemo(() => new Map(props.entries.map((entry) => [entry.key, entry])));
  return (
    <section
      class="cmo-group"
      data-group={props.group}
      data-overview={props.overview ? "" : undefined}
      aria-labelledby={headingId}
    >
      <div class="spaces-collection-heading cmo-group-head">
        <Show
          when={props.collapsible}
          fallback={
            <h2 id={headingId}>
              {name()}
              <span class="spaces-total">{props.entries.length}</span>
            </h2>
          }
        >
          <h2 id={headingId}>
            <button
              type="button"
              class="spaces-template-toggle cmo-group-toggle"
              aria-expanded={open()}
              aria-controls={listId}
              onClick={() => setOpen((value) => !value)}
            >
              {name()}
              <span class="spaces-total">{props.entries.length}</span>
              <ChevronGlyph />
            </button>
          </h2>
        </Show>
        <Show when={props.overview && props.entries.length > 4 && !hidden()}>
          <button
            type="button"
            class="text-btn cmo-more"
            aria-label={`View all ${name().toLowerCase()}`}
            onClick={props.onViewAll}
          >
            View all
          </button>
        </Show>
      </div>
      <div id={listId} class="cmo-group-body" hidden={hidden()}>
        <Show when={!hidden()}>
          <Show
            when={props.layout === "grid"}
            fallback={<EntryTable keys={keys()} byKey={byKey()} shared={props.shared} />}
          >
            <ul class="cmo-grid">
              <For each={keys()}>
                {(key) => (
                  <Show when={byKey().get(key)}>
                    {(entry) => (
                      <li>
                        <EntryCard entry={entry()} shared={props.shared} />
                      </li>
                    )}
                  </Show>
                )}
              </For>
            </ul>
          </Show>
          <Show when={!props.overview && lastPage() > 0}>
            <nav class="cmo-pagination" aria-label={`${name()} pages`}>
              <span role="status">
                {currentPage() * GROUP_PAGE + 1}–
                {Math.min((currentPage() + 1) * GROUP_PAGE, props.entries.length)} of{" "}
                {props.entries.length}
              </span>
              <button
                type="button"
                class={buttonQuiet}
                disabled={currentPage() === 0}
                onClick={() => setPage(currentPage() - 1)}
              >
                Previous
              </button>
              <button
                type="button"
                class={buttonQuiet}
                disabled={currentPage() === lastPage()}
                onClick={() => setPage(currentPage() + 1)}
              >
                Next
              </button>
            </nav>
          </Show>
        </Show>
      </div>
    </section>
  );
}

/**
 * A ledger row's status, for the badge's tint; page entries have none. What
 * the owner took down is their own choice, not a failure: it wears no alarm.
 */
const statusOf = (entry: ContentEntry) => {
  if (entry.kind !== "item") return undefined;
  return entry.item.takenDownAt ? "taken_down" : entry.item.status;
};
/** Why a proposal waits, as a code, for the chip's tint (the Feed's own rule). */
const needOf = (entry: ContentEntry) =>
  entry.kind === "item" && entry.item.status === "proposed" ? entry.item.needs : undefined;

/** A card: the network and where it stands, the post as it will show, its title and one line. */
function EntryCard(props: { entry: ContentEntry; shared: Shared }) {
  const metaId = createUniqueId();
  const options = () => ({ now: props.shared.data.now(), timeZone: props.shared.timeZone });
  const selected = () => props.shared.selected === props.entry.key;
  return (
    <article
      class="cmo-card"
      data-group={props.entry.group}
      data-selected={selected() || undefined}
    >
      <div class="cmo-card-head">
        <EntryMark entry={props.entry} />
        <span class="cmo-card-channel">{CONTENT_CHANNEL_NAMES[props.entry.channel]}</span>
        <span
          class="marketing-badge cmo-badge"
          data-group={props.entry.group}
          data-status={statusOf(props.entry)}
        >
          {statusWord(props.entry, options())}
        </span>
        <Show when={needChip(props.entry)}>
          {(chip) => (
            <span class="marketing-badge cmo-need" data-need={needOf(props.entry)}>
              {chip()}
            </span>
          )}
        </Show>
      </div>
      <div class="cmo-card-preview" inert>
        <CmoPreview
          entry={props.entry}
          botId={props.shared.botId}
          brand={props.shared.data.feed()?.brand}
          now={options().now}
          timeZone={options().timeZone}
        />
      </div>
      <h3 class="cmo-card-title">
        <button
          type="button"
          class="cmo-card-open"
          data-item={props.entry.key}
          aria-describedby={metaId}
          aria-current={selected() ? "true" : undefined}
          onClick={() => props.shared.onOpen(props.entry.key)}
        >
          {props.entry.title}
        </button>
      </h3>
      <p id={metaId} class="cmo-card-meta">
        {metaLine(props.entry, { ...options(), destinations: props.shared.data.destinations() })}
      </p>
    </article>
  );
}

/** The list layout: one row each, the way the pages table reads. */
function EntryTable(props: {
  keys: readonly string[];
  byKey: ReadonlyMap<string, ContentEntry>;
  shared: Shared;
}) {
  const options = () => ({ now: props.shared.data.now(), timeZone: props.shared.timeZone });
  return (
    <table class="spaces-table cmo-table">
      <thead>
        <tr>
          <th scope="col">Name</th>
          <th scope="col" class="cmo-col-channel">
            Channel
          </th>
          <th scope="col" class="cmo-col-status">
            Status
          </th>
          <th scope="col" class="cmo-col-when">
            When
          </th>
        </tr>
      </thead>
      <tbody>
        <For each={props.keys}>
          {(key) => (
            <Show when={props.byKey.get(key)}>
              {(entry) => (
                <tr data-group={entry().group}>
                  <td>
                    <span class="spaces-name">
                      <button
                        type="button"
                        class="spaces-open cmo-card-open"
                        data-item={entry().key}
                        aria-current={props.shared.selected === entry().key ? "true" : undefined}
                        onClick={() => props.shared.onOpen(entry().key)}
                      >
                        <EntryMark entry={entry()} />
                        <span class="spaces-open-title">{entry().title}</span>
                      </button>
                    </span>
                  </td>
                  <td class="cmo-col-channel">{CONTENT_CHANNEL_NAMES[entry().channel]}</td>
                  <td class="cmo-col-status">
                    <span
                      class="marketing-badge cmo-badge"
                      data-group={entry().group}
                      data-status={statusOf(entry())}
                    >
                      {statusWord(entry(), options())}
                    </span>
                    <Show when={needChip(entry())}>
                      {(chip) => (
                        <span class="marketing-badge cmo-need" data-need={needOf(entry())}>
                          {chip()}
                        </span>
                      )}
                    </Show>
                  </td>
                  <td class="cmo-col-when">
                    <time datetime={entry().at}>{clockLabel(entry().at, options())}</time>
                  </td>
                </tr>
              )}
            </Show>
          )}
        </For>
      </tbody>
    </table>
  );
}
