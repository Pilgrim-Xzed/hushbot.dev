import type { Bot, Limit, MarketingItem, Page, PageSummary, Space } from "@hush/contracts";
import {
  CMO_SECTIONS,
  LIMITS,
  PAGE_BODY_MAX_LENGTH,
  PAGE_DEPTH_MAX,
  PAGE_SEARCH_QUERY_MAX_LENGTH,
  PAGE_SEARCH_RESULTS_MAX,
  PAGE_TITLE_MAX_LENGTH,
  PAGES_PER_SPACE_MAX,
  postFenceOf,
  SPACE_NAME_MAX_LENGTH,
  SPACES_PER_WORKSPACE_MAX,
} from "@hush/contracts";
import { ORPCError } from "@orpc/client";
import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  Index,
  Match,
  on,
  onCleanup,
  onMount,
  Show,
  Switch,
  untrack,
} from "solid-js";
import { CmoItemPane } from "./CmoItemPane";
import { PostBlock } from "./CmoPreview";
import { CmoSpaceHome } from "./CmoSpaceHome";
import { ExpandGlyph } from "./expand-glyph";
import type { CmoSpaceData } from "./lib/cmo-space-data";
import { createCmoSpaceData } from "./lib/cmo-space-data";
import type { CmoView } from "./lib/cmo-space-view";
import { CMO_VIEW_NAMES, CMO_VIEWS, isCmoView } from "./lib/cmo-space-view";
import type { RenderCode } from "./lib/markdown";
import { Markdown } from "./lib/markdown";
import type { PageTemplate } from "./lib/page-templates";
import { PAGE_TEMPLATES } from "./lib/page-templates";
import { rpc } from "./lib/rpc";
import { createModalDialog, Keyed } from "./lib/solid";
import type { LibrarySort } from "./lib/space-library";
import {
  LIBRARY_PAGE_SIZE,
  libraryChildren,
  libraryFolder,
  libraryTitleMatches,
  sortLibraryPages,
} from "./lib/space-library";
import { createSpacePreviewReader } from "./lib/space-preview";
import {
  ancestorIds,
  byRecent,
  childPages,
  descendantIds,
  pageAge,
  pageDepth,
} from "./lib/space-tree";
import { SpacePagePreview } from "./SpacePagePreview";
import {
  BackGlyph,
  ChevronGlyph,
  CloseGlyph,
  FolderGlyph,
  GridGlyph,
  ListGlyph,
  LoadFailure,
  LoadingState,
  Menu,
  MoreGlyph,
  PageIcon,
  PlusGlyph,
  SearchGlyph,
  TemplateGlyph,
} from "./SpacesParts";
import { buttonPrimary, buttonQuiet, textButton } from "./ui";

/** Quiet time after the last keystroke before an edited page saves. */
export const AUTOSAVE_DELAY_MS = 800;
/** Quiet time after the last keystroke before a search runs. */
export const SEARCH_DELAY_MS = 250;

type SpacesViewProps = {
  /** Bumps when any bot changed workspace pages during a run: refetch what is shown. */
  changes: number;
  /**
   * A fresh request opens a bot's bound workspace, preserving any unsaved
   * page; with `pageId`, that page of it too; with `view`, that marketing view
   * of a CMO's Space.
   */
  openSpace?: { spaceId: string; pageId?: string; view?: CmoView };
  /** Optional count for the workspace, reported only once the list is known. */
  onCount?: (count: number) => void;
  /**
   * Root CMOs whose Space is ready: selecting one's Space offers its marketing
   * views (Library) beside its pages.
   */
  cmoBots?: readonly Bot[] | undefined;
  /** Whether a model is connected; the Calendar says when none is and hides runs. */
  modelConnected?: boolean | undefined;
  /** How many runs of a CMO (or its task sessions) completed: its ledger reads again on a bump. */
  ledgerEpoch?: ((botId: string) => number) | undefined;
  /** How many times a Space changed: its Library reads the Space again on a bump. */
  spaceEpoch?: ((spaceId: string) => number) | undefined;
  /** Opens an item's composer on the bot's screen, where the workspace has a computer. */
  onOpenPost?: ((item: MarketingItem) => Promise<void>) | undefined;
};

type SpacesLimit = Exclude<Limit, "schedules" | "rules">;
type Notice = SpacesLimit | "failed";
/** Whose last edit the library lists: anyone's, the owner's, or any bot's. */
type Filter = "anyone" | "owner" | "bot";
type Layout = "list" | "grid";
type Opened = { spaceId: string; pageId: string };
/** The open page: `page` is the server's last copy, `title`/`body` the owner's text. */
type Draft = { page: Page; title: string; body: string };
/** One save's worth of text for one page. */
type Snapshot = { pageId: string; spaceId: string; title: string; body: string };
type Confirm =
  | { kind: "space"; spaceId: string }
  | { kind: "page"; spaceId: string; pageId: string };
/** Where focus goes once it exists, when the element that had it went away. */
type FocusTarget =
  | { kind: "title" }
  | { kind: "back" }
  | { kind: "folder" }
  | { kind: "templates" }
  | { kind: "row"; pageId: string }
  | { kind: "item"; key: string };
/** One library row, ready to show; `count` is how many pages sit under it, when any do. */
type Row = {
  page: PageSummary;
  space: string;
  parent: string | null;
  editor: string;
  age: string;
  count?: number;
  folder: boolean;
};

const DEFAULT_SPACE_NAME = "Notes";
const DEFAULT_PAGE_TITLE = "Untitled";
const LIMIT_COPY: Record<SpacesLimit, string> = {
  spaces: `This workspace has ${SPACES_PER_WORKSPACE_MAX} spaces.`,
  pages: "This space is full.",
  depth: `Pages nest ${PAGE_DEPTH_MAX} deep.`,
  sessions: "This bot has reached its task limit.",
};
const FILTERS: readonly { value: Filter; label: string }[] = [
  { value: "anyone", label: "Anyone" },
  { value: "bot", label: "Bots" },
  { value: "owner", label: "You" },
];
/** From this many pages, a CMO Space says how full it is. */
const CMO_CAPACITY_NOTICE = 180;
const LAYOUT_KEY = "hush-pages-layout";
const TEMPLATES_KEY = "hush-page-templates-hidden";
const CMO_VIEW_KEY = "hush-cmo-view";

/** Grid or list: a per-device convenience only, stored as that one word. */
function storedLayout(): Layout {
  try {
    return localStorage.getItem(LAYOUT_KEY) === "list" ? "list" : "grid";
  } catch {
    return "grid";
  }
}

function storeLayout(layout: Layout): void {
  try {
    localStorage.setItem(LAYOUT_KEY, layout);
  } catch {
    // Storage may be unavailable; the choice still holds while the view is open.
  }
}

/** The CMO Space's last view: a per-device convenience only, stored as that one word. */
function storedCmoView(): CmoView {
  try {
    const stored = localStorage.getItem(CMO_VIEW_KEY);
    return isCmoView(stored) ? stored : "pages";
  } catch {
    return "pages";
  }
}

function storeCmoView(view: CmoView): void {
  try {
    localStorage.setItem(CMO_VIEW_KEY, view);
  } catch {
    // Storage may be unavailable; the view still holds while the Spaces view is open.
  }
}

/** Whether this device hid the templates: a per-device convenience only. */
function storedTemplatesHidden(): boolean {
  try {
    return localStorage.getItem(TEMPLATES_KEY) === "1";
  } catch {
    return false;
  }
}

function storeTemplatesHidden(): void {
  try {
    localStorage.setItem(TEMPLATES_KEY, "1");
  } catch {
    // Storage may be unavailable; the templates stay hidden while the view is open.
  }
}

/** Which cap a refused write hit (409 LIMIT_REACHED), or null for any other failure. */
function limitOf(error: unknown): SpacesLimit | null {
  if (!(error instanceof ORPCError) || error.code !== "LIMIT_REACHED") return null;
  const limit: unknown = (error.data as { limit?: unknown } | undefined)?.limit;
  const known = LIMITS.find((candidate) => candidate === limit);
  return known === undefined || known === "schedules" || known === "rules" ? null : known;
}

function isCode(error: unknown, code: string): boolean {
  return error instanceof ORPCError && error.code === code;
}

const pageCount = (count: number) => `${count} ${count === 1 ? "page" : "pages"}`;

function noticeCopy(notice: Notice): string {
  return notice === "failed" ? "Something went wrong." : LIMIT_COPY[notice];
}

function toSummary({ body: _body, ...summary }: Page): PageSummary {
  return summary;
}

/** What a save would send for `text` over `base`: a blank title never saves. Null when nothing. */
function changesOf(
  text: { title: string; body: string },
  base: Page,
): { title?: string; body?: string } | null {
  const title = text.title.trim();
  const patch: { title?: string; body?: string } = {};
  if (title !== "" && title !== base.title) patch.title = title;
  if (text.body !== base.body) patch.body = text.body;
  return patch.title === undefined && patch.body === undefined ? null : patch;
}

function snapshotOf(draft: Draft): Snapshot {
  return {
    pageId: draft.page.id,
    spaceId: draft.page.spaceId,
    title: draft.title,
    body: draft.body,
  };
}

/** Two rows that would show the same thing: the one on screen is kept. */
function sameRow(shown: Row, next: Row): boolean {
  return (
    shown.page.id === next.page.id &&
    shown.page.title === next.page.title &&
    shown.page.revision === next.page.revision &&
    shown.page.updatedAt === next.page.updatedAt &&
    shown.space === next.space &&
    shown.parent === next.parent &&
    shown.editor === next.editor &&
    shown.age === next.age &&
    shown.count === next.count &&
    shown.folder === next.folder
  );
}

const RELATIVE_UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ["year", 365 * 86_400],
  ["month", 30 * 86_400],
  ["day", 86_400],
  ["hour", 3_600],
  ["minute", 60],
];

/** "5 minutes ago", "yesterday", "now" — in the reader's locale. */
function relativeTime(value: string, now = Date.now()): string {
  const seconds = Math.round((new Date(value).getTime() - now) / 1000);
  const format = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
  for (const [unit, size] of RELATIVE_UNITS) {
    if (Math.abs(seconds) >= size) return format.format(Math.round(seconds / size), unit);
  }
  return format.format(0, "second");
}

/**
 * Workspace Spaces as a folder-first library: direct children in a list or a
 * grid, narrowed by who edited them last or by a scoped search, with templates
 * to start from. A document opens beside the library, or fills compact screens. Edits
 * autosave against the page's revision, so an owner save never overwrites what the
 * bot wrote meanwhile; the conflict is shown instead. Unsaved text lives in memory only.
 */
export function SpacesView(props: SpacesViewProps) {
  const templatesId = createUniqueId();
  const subpagesId = createUniqueId();
  const [spaces, setSpaces] = createSignal<Space[] | null>(null);
  const [pages, setPages] = createSignal<PageSummary[] | null>(null);
  const [loadFailed, setLoadFailed] = createSignal(false);
  const [attempt, setAttempt] = createSignal(0);
  const [tab, setTab] = createSignal<string | null>(null);
  const [folderId, setFolderId] = createSignal<string | null>(null);
  const [searchScope, setSearchScope] = createSignal<"folder" | "all">("all");
  const [sort, setSort] = createSignal<LibrarySort>("recent");
  const [pageIndex, setPageIndex] = createSignal(0);
  const [filter, setFilter] = createSignal<Filter>("anyone");
  const [layout, setLayout] = createSignal<Layout>(storedLayout());
  const [templatesShown, setTemplatesShown] = createSignal(!storedTemplatesHidden());
  const [templatesExpanded, setTemplatesExpanded] = createSignal(false);
  const [query, setQuery] = createSignal("");
  /** Results belong to the current global query only. */
  const [found, setFound] = createSignal<PageSummary[] | "failed" | null>(null);
  const [namingSpace, setNamingSpace] = createSignal(false);
  const [renaming, setRenaming] = createSignal(false);
  const [notice, setNotice] = createSignal<Notice | null>(null);
  const [opened, setOpened] = createSignal<Opened | null>(null);
  const [expanded, setExpanded] = createSignal(false);
  const [draft, setDraft] = createSignal<Draft | null>(null);
  const [pageFailed, setPageFailed] = createSignal(false);
  const [saveState, setSaveState] = createSignal<"idle" | "saved" | "failed">("idle");
  const [conflict, setConflict] = createSignal<Page | null>(null);
  const [mode, setMode] = createSignal<"edit" | "preview">("preview");
  const [paneFailed, setPaneFailed] = createSignal(false);
  const [confirm, setConfirm] = createSignal<Confirm | null>(null);
  /** The marketing view of a CMO's Space: its pages, or its Library. */
  const [cmoView, setCmoView] = createSignal<CmoView>(storedCmoView());
  /** The Library entry open in the item pane, by key; it and an open page exclude each other. */
  const [openedItem, setOpenedItem] = createSignal<string | null>(null);
  createEffect(
    on(
      () => opened() !== null || openedItem() !== null,
      (open) => {
        if (!open) setExpanded(false);
      },
    ),
  );
  const readPreview = createSpacePreviewReader((page, signal) =>
    rpc.pages
      .get({ spaceId: page.spaceId, pageId: page.id }, { signal })
      .then(({ page }) => page.body),
  );
  onCleanup(() => readPreview.dispose());

  const spaceList = () => spaces() ?? [];
  const pageList = () => pages() ?? [];
  /** A CMO's product Spaces: their sections and fixed pages carry a role. */
  const cmoSpaceIds = createMemo(
    () => new Set(pageList().flatMap((page) => (page.role ? [page.spaceId] : []))),
  );
  /** The ready root CMO whose Space this is, when the host named one. */
  const cmoBotOf = (spaceId: string | null) =>
    spaceId === null
      ? null
      : (props.cmoBots?.find((bot) => bot.templateSpaceId === spaceId && !bot.parentBotId) ?? null);
  const isCmoSpace = (spaceId: string | null) =>
    spaceId !== null && (cmoSpaceIds().has(spaceId) || cmoBotOf(spaceId) !== null);
  /** The CMO whose Space is the open tab: its marketing views are offered. */
  const cmoBot = createMemo(() => cmoBotOf(tab()));
  const contentView = () => cmoBot() !== null && cmoView() === "library";
  createEffect(
    on([tab, folderId, filter, query, searchScope, sort, cmoView], () => setPageIndex(0)),
  );
  createEffect(() => {
    const id = folderId();
    if (pages() && id && !pageList().some((page) => page.id === id && page.spaceId === tab()))
      setFolderId(null);
  });
  /**
   * Its Library's data, read only while a marketing view or an item is open:
   * the Pages view reads nothing more than it did.
   */
  const cmoDataFor = createMemo(() => {
    const bot = cmoBot();
    return bot && (cmoView() !== "pages" || openedItem() !== null) ? bot.id : null;
  });
  const cmoData = createMemo(
    on(cmoDataFor, (botId): CmoSpaceData | null =>
      botId === null
        ? null
        : createCmoSpaceData(() => botId, {
            epoch: () => props.ledgerEpoch?.(botId) ?? 0,
            spaceEpoch: () => {
              const spaceId = cmoBot()?.templateSpaceId;
              return spaceId ? (props.spaceEpoch?.(spaceId) ?? 0) : 0;
            },
          }),
    ),
  );
  /** The open item, with the data and the CMO it belongs to. */
  const itemPane = createMemo(() => {
    const key = openedItem();
    const data = cmoData();
    const bot = cmoBot();
    return key && data && bot ? { key, data, bot } : null;
  });
  const missingSpace = () =>
    tab() !== null &&
    tab() === props.openSpace?.spaceId &&
    !spaceList().some((space) => space.id === tab());
  /** The server's last copy of every page this view has seen: saves send its revision. */
  const known = new Map<string, Page>();
  /** Text of pages left while their save was refused; it comes back when the page reopens. */
  const stash = new Map<string, { title: string; body: string; revision: number }>();
  /** Saves run one at a time, so each one sends the revision the previous one returned. */
  let chain: Promise<void> = Promise.resolve();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let searchTimer: ReturnType<typeof setTimeout> | null = null;
  let searchToken = 0;
  let libraryToken = 0;
  let openToken = 0;
  /** One page or space is made at a time, so a double click never makes two. */
  let creating = false;
  let focusNext: FocusTarget | null = null;
  let root!: HTMLDivElement;
  let searchInput: HTMLInputElement | undefined;

  function clearTimer() {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  }

  /** The server's copy of a page replaces the listed one, or joins the library when new. */
  function listPage(page: PageSummary) {
    const merge = (list: PageSummary[], insert: boolean) => {
      const listed = list.some((entry) => entry.id === page.id);
      if (!listed && !insert) return list;
      return byRecent(
        listed ? list.map((entry) => (entry.id === page.id ? page : entry)) : [page, ...list],
      );
    };
    setPages((list) => (list ? merge(list, true) : list));
    setFound((list) => (Array.isArray(list) ? merge(list, false) : list));
  }

  function unlistPages(gone: (page: PageSummary) => boolean) {
    const keep = (list: PageSummary[]) => list.filter((page) => !gone(page));
    setPages((list) => (list ? keep(list) : list));
    setFound((list) => (Array.isArray(list) ? keep(list) : list));
  }

  function countPages(spaceId: string, delta: number) {
    setSpaces(
      (list) =>
        list?.map((space) =>
          space.id === spaceId
            ? { ...space, pageCount: Math.max(0, space.pageCount + delta) }
            : space,
        ) ?? null,
    );
  }

  async function persist(snapshot: Snapshot): Promise<void> {
    const base = known.get(snapshot.pageId);
    const patch = base ? changesOf(snapshot, base) : null;
    if (!base || !patch) return;
    const isOpen = () => draft()?.page.id === snapshot.pageId;
    try {
      const { page } = await rpc.pages.update({
        spaceId: snapshot.spaceId,
        pageId: snapshot.pageId,
        revision: base.revision,
        ...patch,
      });
      // A containing page or space may have been deleted while this save was in flight.
      if (!known.has(snapshot.pageId)) return;
      known.set(page.id, page);
      listPage(toSummary(page));
      const open = draft();
      if (open && isOpen()) {
        const next = { ...open, page };
        setDraft(next);
        if (!changesOf(next, page)) setSaveState("saved");
      }
    } catch (error) {
      if (!known.has(snapshot.pageId)) return;
      if (isCode(error, "CONFLICT") && isOpen()) {
        // The bot wrote this page meanwhile: show theirs beside the owner's text.
        const theirs = await fetchPage(snapshot.spaceId, snapshot.pageId);
        if (theirs && isOpen()) {
          clearTimer();
          setConflict(theirs);
          return;
        }
      }
      if (!isOpen()) {
        stash.set(snapshot.pageId, {
          title: snapshot.title,
          body: snapshot.body,
          revision: base.revision,
        });
        return;
      }
      setSaveState("failed");
    }
  }

  function queueSave(snapshot: Snapshot): Promise<void> {
    const next = chain.then(() => persist(snapshot));
    chain = next;
    return next;
  }

  /** Saves the open page now if it has unsaved text and no conflict is waiting. */
  function flush() {
    clearTimer();
    const open = draft();
    if (open && !conflict() && changesOf(open, open.page)) void queueSave(snapshotOf(open));
  }

  function scheduleSave() {
    clearTimer();
    if (conflict()) return;
    timer = setTimeout(() => {
      timer = null;
      flush();
    }, AUTOSAVE_DELAY_MS);
  }

  function edit(text: { title?: string; body?: string }) {
    const open = draft();
    if (!open) return;
    setDraft({ ...open, ...text });
    setSaveState((state) => (state === "failed" ? "idle" : state));
    setPaneFailed(false);
    scheduleSave();
  }

  /** Leaves the open page: its text saves, or waits in the stash while a conflict is open. */
  function leavePage() {
    clearTimer();
    const open = draft();
    const theirs = conflict();
    if (open && theirs && changesOf(open, theirs)) {
      stash.set(open.page.id, {
        title: open.title,
        body: open.body,
        revision: open.page.revision,
      });
    } else flush();
    openToken += 1;
    setDraft(null);
    setConflict(null);
    setSaveState("idle");
    setPageFailed(false);
    setPaneFailed(false);
  }

  /** Forgets the open page without saving it: it was deleted. */
  function dropPage() {
    clearTimer();
    openToken += 1;
    setDraft(null);
    setConflict(null);
    setSaveState("idle");
    setPageFailed(false);
  }

  async function fetchPage(spaceId: string, pageId: string): Promise<Page | null> {
    try {
      return (await rpc.pages.get({ spaceId, pageId })).page;
    } catch {
      return null;
    }
  }

  async function openPage(
    spaceId: string,
    pageId: string,
    options: { created?: Page; focus?: "title" | "back" } = {},
  ) {
    leavePage();
    if (!options.created) setMode("preview");
    setOpenedItem(null);
    setOpened({ spaceId, pageId });
    setNotice(null);
    setRenaming(false);
    setNamingSpace(false);
    focusSoon({ kind: options.focus ?? "back" });
    const token = openToken;
    // Saves already queued land first, so the copy read below includes them.
    await chain;
    const page = options.created ?? (await fetchPage(spaceId, pageId));
    if (token !== openToken) return;
    if (!page) {
      setPageFailed(true);
      return;
    }
    known.set(page.id, page);
    const mine = stash.get(page.id);
    stash.delete(page.id);
    if (!mine) {
      setDraft({ page, title: page.title, body: page.body });
      return;
    }
    setDraft({ page, title: mine.title, body: mine.body });
    if (page.revision !== mine.revision) setConflict(page);
    else scheduleSave();
  }

  /** Back to the library on `nextTab` (All when null); focus returns to the page's row. */
  function closePage(nextTab: string | null) {
    const open = opened();
    const item = openedItem();
    leavePage();
    setOpened(null);
    setOpenedItem(null);
    setExpanded(false);
    if (nextTab !== tab()) {
      setFolderId(null);
      setSearchScope(nextTab === null ? "all" : "folder");
      search("");
    }
    setTab(nextTab);
    setNotice(null);
    focusSoon(
      open ? { kind: "row", pageId: open.pageId } : item ? { kind: "item", key: item } : null,
    );
  }

  function chooseTab(spaceId: string | null) {
    closePage(spaceId);
    setFolderId(null);
    setSearchScope(spaceId === null ? "all" : "folder");
    search("");
    setFilter("anyone");
    setRenaming(false);
    setNotice(null);
  }

  function browseFolder(page: PageSummary) {
    closePage(page.spaceId);
    setFolderId(page.id);
    setSearchScope("folder");
    search("");
    setFilter("anyone");
    chooseView("pages");
  }

  function chooseView(view: CmoView) {
    if (view === "pages") setOpenedItem(null);
    else setFolderId(null);
    setCmoView(view);
    storeCmoView(view);
    search("");
  }

  /** Opens a Library entry in the pane, leaving any open page (its text saves). */
  function openItem(key: string) {
    leavePage();
    setOpened(null);
    setNotice(null);
    setOpenedItem(key);
    focusSoon({ kind: "back" });
  }

  /** Back to the Library; focus returns to the entry's card. */
  function closeItem() {
    const key = openedItem();
    setOpenedItem(null);
    setExpanded(false);
    focusSoon(key ? { kind: "item", key } : { kind: "folder" });
  }

  function chooseLayout(next: Layout) {
    setLayout(next);
    storeLayout(next);
  }

  function hideTemplates() {
    setTemplatesShown(false);
    storeTemplatesHidden();
    focusSoon({ kind: "folder" });
  }

  function showTemplates() {
    search("");
    setTemplatesShown(true);
    setTemplatesExpanded(true);
    focusSoon({ kind: "templates" });
  }

  async function showCreated(page: Page, nextMode: "edit" | "preview") {
    listPage(toSummary(page));
    countPages(page.spaceId, 1);
    setTab(page.spaceId);
    setFolderId(page.parentId);
    setSearchScope("folder");
    search("");
    setMode(nextMode);
    await openPage(page.spaceId, page.id, {
      created: page,
      focus: nextMode === "edit" ? "title" : "back",
    });
  }

  /** The space a new page goes in: the open tab's, else the first, else a new `Notes`. */
  async function spaceForNewPage(): Promise<Space> {
    const list = spaceList();
    const chosen = list.find((space) => space.id === tab()) ?? list[0];
    if (chosen) return chosen;
    const { space } = await rpc.spaces.create({ name: DEFAULT_SPACE_NAME });
    setSpaces((current) => [...(current ?? []), space]);
    return space;
  }

  /** A blank page (its title ready to type over), or one from a template, opened at once. */
  async function newPage(template: PageTemplate | null) {
    if (creating) return;
    creating = true;
    setNotice(null);
    try {
      const space = await spaceForNewPage();
      if (space.pageCount >= PAGES_PER_SPACE_MAX) {
        setNotice("pages");
        return;
      }
      const parentId = folderId();
      if (parentId && pageDepth(pageList(), parentId) >= PAGE_DEPTH_MAX) {
        setNotice("depth");
        return;
      }
      const { page } = await rpc.pages.create({
        spaceId: space.id,
        parentId,
        ...(template
          ? { title: template.name, body: template.body }
          : { title: DEFAULT_PAGE_TITLE }),
      });
      await showCreated(page, template ? "preview" : "edit");
    } catch (error) {
      setNotice(limitOf(error) ?? "failed");
    } finally {
      creating = false;
    }
  }

  async function addSubpage() {
    const parent = draft()?.page;
    if (!parent || creating) return;
    setNotice(null);
    const space = spaces()?.find((entry) => entry.id === parent.spaceId);
    if (space && space.pageCount >= PAGES_PER_SPACE_MAX) {
      setNotice("pages");
      return;
    }
    if (pageDepth(pageList(), parent.id) >= PAGE_DEPTH_MAX) {
      setNotice("depth");
      return;
    }
    creating = true;
    try {
      const { page } = await rpc.pages.create({
        spaceId: parent.spaceId,
        parentId: parent.id,
        title: DEFAULT_PAGE_TITLE,
      });
      await showCreated(page, "edit");
    } catch (error) {
      setNotice(limitOf(error) ?? "failed");
    } finally {
      creating = false;
    }
  }

  /** Files a page, with its subpages, at the end of a CMO Space's section. */
  async function moveToSection(pageId: string, section: PageSummary) {
    setNotice(null);
    setPaneFailed(false);
    try {
      const { pages: moved } = await rpc.pages.move({
        spaceId: section.spaceId,
        pageId,
        parentId: section.id,
        index: childPages(pageList(), section.id).length,
      });
      setPages((list) =>
        list
          ? byRecent([...list.filter((page) => page.spaceId !== section.spaceId), ...moved])
          : list,
      );
    } catch (error) {
      setNotice(limitOf(error) ?? "failed");
    }
  }

  function startSpace() {
    setNotice(null);
    if (spaceList().length >= SPACES_PER_WORKSPACE_MAX) setNotice("spaces");
    else setNamingSpace(true);
  }

  async function createSpace(name: string) {
    setNamingSpace(false);
    const trimmed = name.trim();
    if (trimmed !== "") {
      try {
        const { space } = await rpc.spaces.create({ name: trimmed });
        setSpaces((list) => [...(list ?? []), space]);
        chooseTab(space.id);
      } catch (error) {
        setNotice(limitOf(error) ?? "failed");
      }
    }
    // Focus lands on the new space's tab, or back on the tab that was open.
    focusSoon({ kind: "folder" });
  }

  /** Renames in place at once; a refused name goes back. */
  async function renameSpace(spaceId: string, name: string) {
    setRenaming(false);
    const before = spaces()?.find((space) => space.id === spaceId);
    const trimmed = name.trim();
    if (!before || trimmed === "" || trimmed === before.name) return;
    const named = (value: string) =>
      setSpaces(
        (list) =>
          list?.map((space) => (space.id === spaceId ? { ...space, name: value } : space)) ?? null,
      );
    named(trimmed);
    try {
      const { space } = await rpc.spaces.rename({ spaceId, name: trimmed });
      named(space.name);
    } catch {
      named(before.name);
      setNotice("failed");
    }
  }

  async function deletePage(target: { spaceId: string; pageId: string }) {
    clearTimer();
    const list = pageList();
    const removed = new Set([target.pageId, ...descendantIds(list, target.pageId)]);
    const parentId = list.find((page) => page.id === target.pageId)?.parentId ?? null;
    try {
      await rpc.pages.delete({ spaceId: target.spaceId, pageId: target.pageId });
    } catch {
      setPaneFailed(true);
      scheduleSave();
      return;
    }
    for (const id of removed) {
      known.delete(id);
      stash.delete(id);
    }
    unlistPages((page) => removed.has(page.id));
    countPages(target.spaceId, -removed.size);
    const open = opened();
    if (!open || !removed.has(open.pageId)) return;
    dropPage();
    if (parentId !== null && !removed.has(parentId) && list.some((page) => page.id === parentId)) {
      void openPage(target.spaceId, parentId);
      return;
    }
    setOpened(null);
    focusSoon({ kind: "folder" });
  }

  async function deleteSpace(spaceId: string) {
    if (opened()?.spaceId === spaceId) clearTimer();
    try {
      await rpc.spaces.delete({ spaceId });
    } catch {
      setNotice("failed");
      if (opened()?.spaceId === spaceId) scheduleSave();
      return;
    }
    if (opened()?.spaceId === spaceId) {
      dropPage();
      setOpened(null);
    }
    for (const page of pageList()) {
      if (page.spaceId !== spaceId) continue;
      known.delete(page.id);
      stash.delete(page.id);
    }
    setSpaces((list) => list?.filter((space) => space.id !== spaceId) ?? null);
    unlistPages((page) => page.spaceId === spaceId);
    if (tab() === spaceId) chooseTab(null);
    focusSoon({ kind: "folder" });
  }

  function deleteTarget(target: Confirm) {
    setConfirm(null);
    setPaneFailed(false);
    setNotice(null);
    if (target.kind === "page") void deletePage(target);
    else void deleteSpace(target.spaceId);
  }

  function loadTheirs() {
    const open = draft();
    const theirs = conflict();
    if (!open || !theirs) return;
    known.set(theirs.id, theirs);
    listPage(toSummary(theirs));
    setConflict(null);
    setDraft({ page: theirs, title: theirs.title, body: theirs.body });
    setSaveState("idle");
  }

  function keepMine() {
    const open = draft();
    const theirs = conflict();
    if (!open || !theirs) return;
    // Mine goes on top of theirs: the save sends their revision.
    known.set(theirs.id, theirs);
    listPage(toSummary(theirs));
    setConflict(null);
    setDraft({ ...open, page: theirs });
    flush();
  }

  function search(value: string) {
    setQuery(value);
    if (searchTimer !== null) clearTimeout(searchTimer);
    searchTimer = null;
    searchToken += 1;
    setFound(null);
    const text = value.trim();
    if (text === "" || contentView() || searchScope() === "folder") {
      return;
    }
    searchTimer = setTimeout(() => {
      searchTimer = null;
      void runSearch(text);
    }, SEARCH_DELAY_MS);
  }

  async function runSearch(text: string) {
    if (contentView() || searchScope() === "folder") return;
    const token = ++searchToken;
    try {
      const { pages: matches } = await rpc.pages.search({ query: text });
      if (token === searchToken) setFound(byRecent(matches));
    } catch {
      if (token === searchToken) setFound("failed");
    }
  }

  /** Reads the spaces and every page; a part that fails keeps the copy it had. */
  async function readLibrary(): Promise<Space[] | null> {
    const token = ++libraryToken;
    const [spacesRead, pagesRead] = await Promise.allSettled([
      (async () => (await rpc.spaces.list({})).spaces)(),
      (async () => (await rpc.pages.all({})).pages)(),
    ]);
    if (token !== libraryToken) return null;
    if (spacesRead.status === "fulfilled") setSpaces(spacesRead.value);
    if (pagesRead.status === "fulfilled") setPages(byRecent(pagesRead.value));
    setLoadFailed(spacesRead.status === "rejected" || pagesRead.status === "rejected");
    return spacesRead.status === "fulfilled" ? spacesRead.value : null;
  }

  /** A workspace page changed: re-read the library, the search and the open page. */
  async function refresh() {
    const list = await readLibrary();
    if (list === null) return;
    const open = opened();
    if (open && !list.some((space) => space.id === open.spaceId)) {
      for (const [id, page] of known) {
        if (page.spaceId === open.spaceId) {
          known.delete(id);
          stash.delete(id);
        }
      }
      dropPage();
      setOpened(null);
      focusSoon({ kind: "folder" });
    }
    const text = query().trim();
    if (text !== "") void runSearch(text);
    await reloadOpenPage();
  }

  async function reloadOpenPage() {
    const open = draft();
    if (!open) return;
    const token = openToken;
    await chain;
    let page: Page;
    try {
      page = (await rpc.pages.get({ spaceId: open.page.spaceId, pageId: open.page.id })).page;
    } catch (error) {
      if (isCode(error, "NOT_FOUND") && token === openToken) {
        known.delete(open.page.id);
        stash.delete(open.page.id);
        dropPage();
        setOpened(null);
        focusSoon({ kind: "folder" });
      }
      return;
    }
    const current = draft();
    if (token !== openToken || !current || page.revision <= current.page.revision) return;
    listPage(toSummary(page));
    if (conflict() || changesOf(current, current.page)) {
      // The owner has unsaved text: never replace it, show the conflict instead.
      clearTimer();
      setConflict(page);
      return;
    }
    known.set(page.id, page);
    setDraft({ page, title: page.title, body: page.body });
    setSaveState("idle");
  }

  // Focus follows a page opening or closing when it was lost on the way, so whatever
  // the owner moved focus to meanwhile keeps it. A page the owner just made always
  // takes it, at its title.
  function applyFocus() {
    const target = focusNext;
    if (!target || !root) return;
    const element = focusElement(root, target);
    if (!element) return;
    focusNext = null;
    const active = document.activeElement;
    if (
      target.kind !== "title" &&
      target.kind !== "templates" &&
      active !== null &&
      active !== document.body &&
      !(target.kind === "back" && active.closest(".spaces-library"))
    )
      return;
    element.focus();
    if (target.kind === "title" && element instanceof HTMLInputElement) element.select();
  }

  /** Focus goes to `target` now if it is on screen, else as soon as it appears. */
  function focusSoon(target: FocusTarget | null) {
    focusNext = target;
    applyFocus();
  }

  // Read once for the workspace and per Try again.
  createEffect(on(attempt, () => void readLibrary()));

  createEffect(
    on(
      () => props.openSpace,
      (request) => {
        if (!request) return;
        closePage(request.spaceId);
        setFolderId(null);
        setSearchScope("folder");
        setFilter("anyone");
        search("");
        setTemplatesExpanded(false);
        setRenaming(false);
        if (request.view) chooseView(request.view);
        if (request.pageId) void openPage(request.spaceId, request.pageId);
      },
    ),
  );

  // Refetch only when a workspace change is reported.
  createEffect(
    on(
      () => props.changes,
      () => void refresh(),
      { defer: true },
    ),
  );

  // Save what is unsaved on unmount only.
  onCleanup(() => {
    flush();
    if (searchTimer !== null) clearTimeout(searchTimer);
  });

  const count = createMemo(() => spaces()?.length ?? null);
  createEffect(
    on(count, (value) => {
      if (value !== null) props.onCount?.(value);
    }),
  );

  // A target that was not yet on screen (a page's title while it loads, the folder
  // selector while a name is typed) is tried again once what is shown changes.
  createEffect(
    on(
      [
        opened,
        openedItem,
        draft,
        namingSpace,
        renaming,
        templatesShown,
        tab,
        spaces,
        pages,
        cmoView,
        () => cmoData()?.entries(),
      ],
      applyFocus,
      { defer: true },
    ),
  );

  function NoticeLine() {
    return (
      <Show when={notice()}>
        {(current) => (
          <p
            class="spaces-notice"
            data-tone={current() === "failed" ? "failed" : undefined}
            role={current() === "failed" ? "alert" : "status"}
          >
            {noticeCopy(current())}
          </p>
        )}
      </Show>
    );
  }

  function Rows(props: { rows: readonly Row[]; hideSpace?: boolean }) {
    const open = (page: PageSummary) => void openPage(page.spaceId, page.id);
    return (
      <Show
        when={layout() === "grid"}
        fallback={
          <table class="spaces-table">
            <thead>
              <tr>
                <th scope="col">Name</th>
                <Show when={!props.hideSpace}>
                  <th scope="col" class="spaces-col-space">
                    Space
                  </th>
                </Show>
                <th scope="col" class="spaces-col-editor">
                  Edited by
                </th>
                <th scope="col" class="spaces-col-age">
                  Last activity
                </th>
              </tr>
            </thead>
            <tbody>
              <For each={props.rows}>
                {(row) => (
                  <tr>
                    <td>
                      <span class="spaces-name">
                        <button
                          type="button"
                          class="spaces-open"
                          data-page={row.page.id}
                          aria-current={opened()?.pageId === row.page.id ? "page" : undefined}
                          aria-label={row.folder ? `Open folder ${row.page.title}` : undefined}
                          onClick={() => (row.folder ? browseFolder(row.page) : open(row.page))}
                        >
                          <Show when={row.folder} fallback={<PageIcon />}>
                            <span class="spaces-page-icon">
                              <FolderGlyph />
                            </span>
                          </Show>
                          <span class="spaces-open-title">{row.page.title}</span>
                        </button>
                        <Show when={row.folder}>
                          <span class="spaces-parent">{pageCount(row.count ?? 0)}</span>
                          <button
                            type="button"
                            class="spaces-row-preview"
                            aria-label={`Preview ${row.page.title}`}
                            onClick={() => open(row.page)}
                          >
                            Preview
                          </button>
                        </Show>
                        <Show when={row.parent !== null}>
                          <span class="spaces-parent">{row.parent}</span>
                        </Show>
                      </span>
                    </td>
                    <Show when={!props.hideSpace}>
                      <td class="spaces-col-space">{row.space}</td>
                    </Show>
                    <td class="spaces-col-editor">{row.editor}</td>
                    <td class="spaces-col-age">
                      <time datetime={row.page.updatedAt}>{row.age}</time>
                    </td>
                  </tr>
                )}
              </For>
            </tbody>
          </table>
        }
      >
        <ul class="spaces-grid">
          <For each={props.rows}>
            {(row) => (
              <li>
                <Show
                  when={row.folder}
                  fallback={
                    <PageCard
                      row={row}
                      selected={opened()?.pageId === row.page.id}
                      readPreview={readPreview}
                      onOpen={() => open(row.page)}
                    />
                  }
                >
                  <div class="spaces-folder-card">
                    <button
                      type="button"
                      class="spaces-folder-open"
                      data-page={row.page.id}
                      aria-label={`Open folder ${row.page.title}`}
                      onClick={() => browseFolder(row.page)}
                    >
                      <span class="spaces-collection-icon">
                        <SpaceFolderArt />
                      </span>
                      <strong>{row.page.title}</strong>
                      <span>{pageCount(row.count ?? 0)}</span>
                    </button>
                    <button
                      type="button"
                      class="spaces-folder-preview"
                      aria-label={`Preview ${row.page.title}`}
                      aria-current={opened()?.pageId === row.page.id ? "page" : undefined}
                      onClick={() => open(row.page)}
                    >
                      Preview
                    </button>
                  </div>
                </Show>
              </li>
            )}
          </For>
        </ul>
      </Show>
    );
  }

  function Library() {
    const activeSpace = createMemo(() => spaceList().find((space) => space.id === tab()) ?? null);
    const folder = createMemo(() => pageList().find((page) => page.id === folderId()) ?? null);
    const searching = () => query().trim() !== "";
    const overview = () => activeSpace() === null && !searching();
    const cmoTab = () => isCmoSpace(activeSpace()?.id ?? null);
    const home = createMemo(() => {
      const data = cmoData();
      const bot = cmoBot();
      const view = cmoView();
      return bot && data && view !== "pages" ? { data, bot, view } : null;
    });
    const trail = createMemo(() => {
      const current = folder();
      if (!current) return [];
      const ids = [...ancestorIds(pageList(), current.id), current.id];
      return ids.flatMap((id) => pageList().find((page) => page.id === id) ?? []);
    });
    const counts = createMemo(() => {
      const result = new Map<string, number>();
      for (const page of pageList()) {
        if (page.parentId) result.set(page.parentId, (result.get(page.parentId) ?? 0) + 1);
      }
      return result;
    });
    const collections = createMemo(() =>
      [...spaceList()].sort(
        (a, b) =>
          (sort() === "name"
            ? a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" })
            : Date.parse(b.updatedAt) - Date.parse(a.updatedAt)) || a.id.localeCompare(b.id),
      ),
    );
    const rows = createMemo<Row[] | undefined>((previous) => {
      const active = activeSpace();
      const allSearch = searchScope() === "all" || active === null;
      const matches = found();
      let source: readonly PageSummary[];
      if (searching()) {
        if (allSearch) {
          if (!Array.isArray(matches)) return undefined;
          const titles = libraryTitleMatches(pageList(), null, null, query());
          source = [...new Map([...matches, ...titles].map((page) => [page.id, page])).values()];
        } else source = libraryTitleMatches(pageList(), active.id, folderId(), query());
      } else source = active ? libraryChildren(pageList(), active.id, folderId()) : [];
      const names = new Map(spaceList().map((space) => [space.id, space.name]));
      const titles = new Map(pageList().map((page) => [page.id, page.title]));
      const shown = new Map(previous?.map((row) => [row.page.id, row]));
      const now = Date.now();
      return sortLibraryPages(
        source.filter((page) => filter() === "anyone" || page.updatedBy === filter()),
        counts(),
        sort(),
      ).map((page): Row => {
        const count = counts().get(page.id) ?? 0;
        const row: Row = {
          page,
          space: names.get(page.spaceId) ?? "",
          parent: searching() && page.parentId ? (titles.get(page.parentId) ?? null) : null,
          editor: page.updatedBy === "bot" ? "Bot" : "You",
          age: pageAge(page.updatedAt, now),
          count,
          folder: libraryFolder(page, count),
        };
        const before = shown.get(page.id);
        return before && sameRow(before, row) ? before : row;
      });
    });
    const total = () => (overview() ? collections().length : (rows()?.length ?? 0));
    const lastPage = () => Math.max(0, Math.ceil(total() / LIBRARY_PAGE_SIZE) - 1);
    const currentPage = () => Math.min(pageIndex(), lastPage());
    const start = () => currentPage() * LIBRARY_PAGE_SIZE;
    const visibleRows = () => rows()?.slice(start(), start() + LIBRARY_PAGE_SIZE) ?? [];
    const visibleSpaces = () => collections().slice(start(), start() + LIBRARY_PAGE_SIZE);
    const pageScope = () => activeSpace() !== null && !contentView();
    const changeScope = (scope: "folder" | "all") => {
      setSearchScope(scope);
      setFound(null);
      search(query());
    };
    const goPage = (index: number) => {
      setPageIndex(index);
      root.querySelector(".spaces-library")?.scrollTo?.({ top: 0 });
    };

    return (
      <div class="spaces-library" data-overview={overview() || undefined}>
        <Show when={activeSpace()}>
          {(space) => (
            <nav class="spaces-browser-crumbs" aria-label="Folder breadcrumb">
              <button type="button" onClick={() => chooseTab(null)}>
                Spaces
              </button>
              <span aria-hidden="true">/</span>
              <button
                type="button"
                aria-current={!folder() ? "page" : undefined}
                onClick={() => chooseTab(space().id)}
              >
                {space().name}
              </button>
              <For each={trail()}>
                {(page) => (
                  <>
                    <span aria-hidden="true">/</span>
                    <button
                      type="button"
                      aria-current={page.id === folderId() ? "page" : undefined}
                      onClick={() => browseFolder(page)}
                    >
                      {page.title}
                    </button>
                  </>
                )}
              </For>
            </nav>
          )}
        </Show>
        <div class="spaces-content-heading">
          <div class="spaces-heading">
            <h1>{folder()?.title ?? activeSpace()?.name ?? "Spaces"}</h1>
            <Show when={!home()}>
              <span class="spaces-total">
                {total()}{" "}
                {overview()
                  ? total() === 1
                    ? "space"
                    : "spaces"
                  : total() === 1
                    ? "item"
                    : "items"}
              </span>
            </Show>
          </div>
          <div class="spaces-heading-actions">
            <Show when={folder()}>
              {(page) => (
                <button
                  type="button"
                  class={buttonQuiet}
                  onClick={() => void openPage(page().spaceId, page().id)}
                >
                  Preview folder
                </button>
              )}
            </Show>
            <Menu
              label="New"
              text="New"
              class="spaces-new"
              icon={<ChevronGlyph />}
              entries={[
                ...(activeSpace()
                  ? [{ label: "New page", onSelect: () => void newPage(null) }]
                  : []),
                { label: "New space", onSelect: startSpace },
                ...(activeSpace() && !cmoTab()
                  ? [{ label: "From template", onSelect: showTemplates }]
                  : []),
              ]}
            />
          </div>
        </div>
        <div class="spaces-toolbar">
          <div class="spaces-folder">
            <Show
              when={renaming() && activeSpace()}
              fallback={
                <label class="spaces-folder-control">
                  <FolderGlyph />
                  <select
                    class="spaces-folder-select"
                    aria-label="Space"
                    value={activeSpace()?.id ?? ""}
                    onChange={(event) => chooseTab(event.currentTarget.value || null)}
                  >
                    <option value="" selected={activeSpace() === null}>
                      All spaces ({spaceList().length})
                    </option>
                    <Index each={spaceList()}>
                      {(space) => (
                        <option value={space().id} selected={space().id === activeSpace()?.id}>
                          {space().name} ({space().pageCount})
                        </option>
                      )}
                    </Index>
                  </select>
                </label>
              }
            >
              {(space) => (
                <Keyed by={() => space().id}>
                  {() => (
                    <InlineInput
                      class="spaces-heading-input"
                      label="Space name"
                      defaultValue={space().name}
                      maxLength={SPACE_NAME_MAX_LENGTH}
                      onCommit={(name) => void renameSpace(space().id, name)}
                      onCancel={() => setRenaming(false)}
                    />
                  )}
                </Keyed>
              )}
            </Show>
            <Show when={!renaming() && activeSpace()}>
              {(space) => (
                <Menu
                  label="Space options"
                  class="spaces-icon-btn"
                  icon={<MoreGlyph />}
                  align="start"
                  entries={[
                    {
                      label: "Rename space",
                      onSelect: () => {
                        setNotice(null);
                        setRenaming(true);
                      },
                    },
                    ...(isCmoSpace(space().id)
                      ? []
                      : [
                          {
                            label: "Delete space",
                            danger: true,
                            onSelect: () =>
                              setConfirm({ kind: "space" as const, spaceId: space().id }),
                          },
                        ]),
                  ]}
                />
              )}
            </Show>
            <Show when={namingSpace()}>
              <InlineInput
                class="spaces-heading-input"
                label="Space name"
                defaultValue={DEFAULT_SPACE_NAME}
                maxLength={SPACE_NAME_MAX_LENGTH}
                onCommit={(name) => void createSpace(name)}
                onCancel={() => {
                  setNamingSpace(false);
                  focusSoon({ kind: "folder" });
                }}
              />
            </Show>
          </div>
          <div class="spaces-head-actions">
            <label class="spaces-search" data-filled={query() === "" ? undefined : true}>
              <SearchGlyph />
              <input
                ref={searchInput}
                type="search"
                aria-label={contentView() ? "Search content" : "Search pages"}
                placeholder={
                  contentView()
                    ? "Search content…"
                    : pageScope() && searchScope() === "folder"
                      ? "Search page titles…"
                      : "Search all pages…"
                }
                value={query()}
                maxlength={PAGE_SEARCH_QUERY_MAX_LENGTH}
                onInput={(event) => search(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.key === "Escape" && query()) {
                    event.preventDefault();
                    search("");
                  }
                }}
              />
            </label>
            <Show when={pageScope()}>
              <select
                class="spaces-compact-select"
                aria-label="Search scope"
                value={searchScope()}
                onChange={(event) => changeScope(event.currentTarget.value as "folder" | "all")}
              >
                <option value="folder">This folder</option>
                <option value="all">All spaces</option>
              </select>
            </Show>
            <div class="spaces-tools">
              <button
                type="button"
                class="spaces-tool"
                aria-label="Grid view"
                aria-pressed={layout() === "grid"}
                onClick={() => chooseLayout("grid")}
              >
                <GridGlyph />
              </button>
              <button
                type="button"
                class="spaces-tool"
                aria-label="List view"
                aria-pressed={layout() === "list"}
                onClick={() => chooseLayout("list")}
              >
                <ListGlyph />
              </button>
            </div>
          </div>
        </div>
        <Show when={cmoBot()}>
          <div class="spaces-document-heading">
            <fieldset class="spaces-quick-filters" aria-label="Marketing views">
              <For each={CMO_VIEWS}>
                {(view) => (
                  <button
                    type="button"
                    aria-pressed={cmoView() === view}
                    onClick={() => chooseView(view)}
                  >
                    {CMO_VIEW_NAMES[view]}
                  </button>
                )}
              </For>
            </fieldset>
          </div>
        </Show>
        <Show when={!home()}>
          <div class="spaces-document-heading">
            <span class="spaces-document-kind">
              {overview() ? "Your spaces" : searching() ? "Search results" : "In this folder"}
            </span>
            <div class="spaces-heading-actions">
              <Show when={!overview()}>
                <label class="spaces-sort-label">
                  Edited by
                  <select
                    class="spaces-compact-select"
                    aria-label="Edited by"
                    value={filter()}
                    onChange={(event) => setFilter(event.currentTarget.value as Filter)}
                  >
                    <For each={FILTERS}>
                      {(option) => <option value={option.value}>{option.label}</option>}
                    </For>
                  </select>
                </label>
              </Show>
              <label class="spaces-sort-label">
                Sort
                <select
                  class="spaces-compact-select"
                  aria-label="Sort items"
                  value={sort()}
                  onChange={(event) => setSort(event.currentTarget.value as LibrarySort)}
                >
                  <option value="recent">Recent</option>
                  <option value="name">Name</option>
                </select>
              </label>
            </div>
          </div>
        </Show>
        <div class="spaces-scroll">
          <NoticeLine />
          <Show
            when={cmoTab() && !home() && (activeSpace()?.pageCount ?? 0) >= CMO_CAPACITY_NOTICE}
          >
            <p class="spaces-notice" role="status">
              This Space holds {activeSpace()?.pageCount} of {PAGES_PER_SPACE_MAX} pages.
            </p>
          </Show>
          <Switch>
            <Match when={home()}>
              {(shown) => (
                <CmoSpaceHome
                  view={shown().view}
                  data={shown().data}
                  botId={shown().bot.id}
                  layout={layout()}
                  selected={openedItem()}
                  onOpen={openItem}
                  query={query()}
                />
              )}
            </Match>
            <Match when={overview()}>
              <Show
                when={spaceList().length > 0}
                fallback={
                  <div class="spaces-empty">
                    <FolderGlyph />
                    <p>No spaces yet.</p>
                    <button type="button" class="spaces-empty-action" onClick={startSpace}>
                      <PlusGlyph />
                      Create a space
                    </button>
                  </div>
                }
              >
                <section class="spaces-collections" aria-label="Spaces">
                  <div class="spaces-collection-list" data-layout={layout()}>
                    <For each={visibleSpaces()}>
                      {(space) => (
                        <button
                          type="button"
                          class="spaces-collection"
                          aria-label={`Open space ${space.name}`}
                          onClick={() => chooseTab(space.id)}
                        >
                          <span class="spaces-collection-icon">
                            <SpaceFolderArt />
                          </span>
                          <span class="spaces-collection-copy">
                            <strong>{space.name}</strong>
                            <span>{pageCount(space.pageCount)}</span>
                          </span>
                        </button>
                      )}
                    </For>
                  </div>
                </section>
              </Show>
            </Match>
            <Match when={searching() && searchScope() === "all" && found() === "failed"}>
              <p class="spaces-notice" data-tone="failed" role="alert">
                Couldn’t search pages.
                <button
                  type="button"
                  class={textButton}
                  onClick={() => void runSearch(query().trim())}
                >
                  Try again
                </button>
              </p>
            </Match>
            <Match when={rows() === undefined}>
              <LoadingState copy="Searching pages…" />
            </Match>
            <Match when={rows()?.length === 0}>
              <div class="spaces-empty">
                <FolderGlyph />
                <p>
                  {searching() || filter() !== "anyone"
                    ? "No pages match."
                    : "This folder is empty."}
                </p>
                <Show
                  when={!searching() && filter() === "anyone"}
                  fallback={
                    <button
                      type="button"
                      class={buttonQuiet}
                      onClick={() => {
                        if (searching()) search("");
                        else setFilter("anyone");
                        searchInput?.focus();
                      }}
                    >
                      {searching() ? "Clear search" : "Clear filter"}
                    </button>
                  }
                >
                  <button
                    type="button"
                    class="spaces-empty-action"
                    onClick={() => void newPage(null)}
                  >
                    <PlusGlyph />
                    Create a page
                  </button>
                </Show>
              </div>
            </Match>
            <Match when={rows()}>
              <Show
                when={
                  searching() &&
                  searchScope() === "all" &&
                  Array.isArray(found()) &&
                  (found() as PageSummary[]).length >= PAGE_SEARCH_RESULTS_MAX
                }
              >
                <p class="spaces-notice">
                  Content matches are limited to {PAGE_SEARCH_RESULTS_MAX}. Refine your search to
                  find more.
                </p>
              </Show>
              <Rows rows={visibleRows()} hideSpace={searchScope() !== "all" || !searching()} />
            </Match>
          </Switch>
          <Show when={!home() && total() > LIBRARY_PAGE_SIZE}>
            <nav class="spaces-pagination" aria-label="Library pages">
              <span>
                {start() + 1}–{Math.min(start() + LIBRARY_PAGE_SIZE, total())} of {total()}
              </span>
              <button
                type="button"
                class={buttonQuiet}
                disabled={currentPage() === 0}
                onClick={() => goPage(currentPage() - 1)}
              >
                Previous
              </button>
              <button
                type="button"
                class={buttonQuiet}
                disabled={currentPage() === lastPage()}
                onClick={() => goPage(currentPage() + 1)}
              >
                Next
              </button>
            </nav>
          </Show>
          <Show when={templatesShown() && !searching() && activeSpace() && !cmoTab()}>
            <section class="spaces-templates" aria-labelledby={templatesId}>
              <div class="spaces-section-head">
                <h3 id={templatesId}>
                  <button
                    type="button"
                    class="spaces-template-toggle"
                    aria-expanded={templatesExpanded()}
                    aria-controls={`${templatesId}-list`}
                    onClick={() => setTemplatesExpanded((value) => !value)}
                  >
                    <TemplateGlyph id="guide" />
                    Start with a template
                    <ChevronGlyph />
                  </button>
                </h3>
                <button
                  type="button"
                  class="spaces-icon-btn spaces-hide"
                  aria-label="Hide templates"
                  onClick={hideTemplates}
                >
                  <CloseGlyph />
                </button>
              </div>
              <ul
                class="spaces-template-row"
                id={`${templatesId}-list`}
                hidden={!templatesExpanded()}
              >
                <For each={PAGE_TEMPLATES}>
                  {(template) => (
                    <li>
                      <button
                        type="button"
                        class="spaces-template"
                        onClick={() => void newPage(template)}
                      >
                        <TemplateGlyph id={template.id} />
                        <span>{template.name}</span>
                      </button>
                    </li>
                  )}
                </For>
              </ul>
            </section>
          </Show>
        </div>
      </div>
    );
  }

  function Doc(props: {
    current: Draft;
    subpages: readonly PageSummary[];
    fixed: boolean;
    /** A CMO Space's page draws its post blocks as the real posts. */
    renderCode?: RenderCode | undefined;
  }) {
    let bodyInput: HTMLTextAreaElement | undefined;
    const failed = () => saveState() === "failed" || paneFailed();
    const status = () => {
      const current = props.current;
      return failed()
        ? "Something went wrong."
        : changesOf(current, current.page)
          ? "Saving…"
          : saveState() === "saved"
            ? "Saved"
            : `Edited by ${current.page.updatedBy === "bot" ? "a bot" : "you"} · ${relativeTime(current.page.updatedAt)}`;
    };
    return (
      <div class="spaces-doc">
        <input
          class="spaces-title"
          aria-label="Page title"
          value={props.current.title}
          maxlength={PAGE_TITLE_MAX_LENGTH}
          readonly={props.fixed}
          aria-readonly={props.fixed ? "true" : undefined}
          onInput={(event) => edit({ title: event.currentTarget.value })}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.isComposing) return;
            event.preventDefault();
            if (bodyInput?.isConnected) bodyInput.focus();
            else event.currentTarget.blur();
          }}
          onBlur={() => {
            const open = draft();
            if (open && open.title.trim() === "") setDraft({ ...open, title: open.page.title });
            flush();
          }}
        />
        <Show
          when={conflict()}
          fallback={
            <p class="spaces-status" data-tone={failed() ? "failed" : undefined} role="status">
              {status()}
            </p>
          }
        >
          {(theirs) => (
            <div class="spaces-conflict" role="alert">
              <span>
                {theirs().updatedBy === "bot"
                  ? "A bot changed this page."
                  : "This page changed elsewhere."}
              </span>
              <span class="spaces-conflict-actions">
                <button type="button" class={buttonQuiet} onClick={loadTheirs}>
                  Load theirs
                </button>
                <button type="button" class={buttonQuiet} onClick={keepMine}>
                  Keep mine
                </button>
              </span>
            </div>
          )}
        </Show>
        <Show
          when={mode() === "edit"}
          fallback={
            <div class="spaces-preview">
              <Show
                when={props.current.body.trim() === ""}
                fallback={<Markdown source={props.current.body} renderCode={props.renderCode} />}
              >
                <p class="spaces-muted">Nothing here yet.</p>
              </Show>
            </div>
          }
        >
          <textarea
            ref={bodyInput}
            class="spaces-body"
            aria-label="Page"
            placeholder="Write something worth keeping…"
            value={props.current.body}
            maxlength={PAGE_BODY_MAX_LENGTH}
            onInput={(event) => edit({ body: event.currentTarget.value })}
            onBlur={flush}
          />
        </Show>
        <section class="spaces-subpages" aria-labelledby={subpagesId}>
          <h3 id={subpagesId}>Subpages</h3>
          <Show when={props.subpages.length > 0}>
            <ul class="spaces-sublist">
              <For each={props.subpages}>
                {(page) => (
                  <li>
                    <button
                      type="button"
                      class="spaces-open"
                      data-page={page.id}
                      onClick={() => void openPage(page.spaceId, page.id)}
                    >
                      <PageIcon />
                      <span class="spaces-open-title">{page.title}</span>
                    </button>
                    <time datetime={page.updatedAt}>{pageAge(page.updatedAt, Date.now())}</time>
                  </li>
                )}
              </For>
            </ul>
          </Show>
          <NoticeLine />
          <button
            type="button"
            class={`${textButton} spaces-add`}
            onClick={() => void addSubpage()}
          >
            <PlusGlyph />
            Add subpage
          </button>
        </section>
      </div>
    );
  }

  function PageView(props: { open: Opened }) {
    const space = createMemo(
      () => spaceList().find((entry) => entry.id === props.open.spaceId) ?? null,
    );
    const byId = createMemo(() => new Map(pageList().map((page) => [page.id, page])));
    const trail = createMemo(() =>
      ancestorIds(pageList(), props.open.pageId).flatMap((id) => byId().get(id) ?? []),
    );
    const subpages = createMemo(() => childPages(pageList(), props.open.pageId));
    const current = createMemo(() => {
      const open = draft();
      return open?.page.id === props.open.pageId ? open : null;
    });
    /** A CMO Space's section or fixed page: its title and place are fixed, its text is not. */
    const fixed = () => Boolean(current()?.page.role ?? byId().get(props.open.pageId)?.role);
    /** In a CMO's Space, a post block previews as the post it will be, under the CMO's brand. */
    const renderCode = createMemo((): RenderCode | undefined => {
      if (!isCmoSpace(props.open.spaceId)) return undefined;
      const botId = cmoBotOf(props.open.spaceId)?.id;
      return (block) => {
        const fence = postFenceOf(block);
        return fence ? <PostBlock fence={fence} botId={botId} /> : null;
      };
    });
    /** The sections another page of a CMO Space can move to: all but the one it is directly in. */
    const sections = createMemo(() => {
      if (fixed() || !isCmoSpace(props.open.spaceId)) return [];
      const parentId = byId().get(props.open.pageId)?.parentId ?? null;
      return CMO_SECTIONS.flatMap((section) => {
        const page = pageList().find(
          (entry) => entry.spaceId === props.open.spaceId && entry.role === section.key,
        );
        return page && page.id !== parentId ? [{ title: section.title, page }] : [];
      });
    });
    const title = () => {
      const open = current();
      return (
        (open ? open.title.trim() || open.page.title : byId().get(props.open.pageId)?.title) ?? ""
      );
    };
    return (
      <section
        class="spaces-page"
        aria-label="Document"
        onKeyDown={(event) => {
          if (event.key !== "Escape" || event.defaultPrevented || confirm()) return;
          event.preventDefault();
          event.stopPropagation();
          closePage(tab());
        }}
      >
        <div class="spaces-page-bar">
          <button
            type="button"
            class="spaces-icon-btn spaces-back"
            aria-label="Back to pages"
            onClick={() => closePage(tab())}
          >
            <BackGlyph />
          </button>
          <nav class="spaces-crumbs" aria-label="Breadcrumb">
            <ol>
              <li>
                <button type="button" onClick={() => chooseTab(null)}>
                  All
                </button>
              </li>
              <Show when={space()}>
                {(entry) => (
                  <li>
                    <button type="button" onClick={() => chooseTab(entry().id)}>
                      {entry().name}
                    </button>
                  </li>
                )}
              </Show>
              <For each={trail()}>
                {(page) => (
                  <li>
                    <button type="button" onClick={() => void openPage(page.spaceId, page.id)}>
                      {page.title}
                    </button>
                  </li>
                )}
              </For>
              <li>
                <span aria-current="page">{title()}</span>
              </li>
            </ol>
          </nav>
          <button
            type="button"
            class="spaces-icon-btn spaces-expand"
            aria-label={expanded() ? "Collapse document" : "Expand document"}
            aria-pressed={expanded()}
            onClick={() => setExpanded((value) => !value)}
          >
            <ExpandGlyph expanded={expanded()} />
          </button>
          <Show when={current()}>
            <div class="spaces-page-tools">
              <div class="spaces-mode">
                <button
                  type="button"
                  aria-pressed={mode() === "edit"}
                  onClick={() => setMode("edit")}
                >
                  Edit
                </button>
                <button
                  type="button"
                  aria-pressed={mode() === "preview"}
                  onClick={() => setMode("preview")}
                >
                  Preview
                </button>
              </div>
              <Menu
                label="Page options"
                class="spaces-icon-btn"
                icon={<MoreGlyph />}
                entries={[
                  { label: "Add subpage", onSelect: () => void addSubpage() },
                  ...sections().map((target) => ({
                    label: `Move to ${target.title}`,
                    onSelect: () => void moveToSection(props.open.pageId, target.page),
                  })),
                  ...(fixed()
                    ? []
                    : [
                        {
                          label: "Delete page",
                          danger: true,
                          onSelect: () =>
                            setConfirm({
                              kind: "page",
                              spaceId: props.open.spaceId,
                              pageId: props.open.pageId,
                            }),
                        },
                      ]),
                ]}
              />
            </div>
          </Show>
        </div>
        <div class="spaces-page-scroll" aria-busy={!current() && !pageFailed() ? true : undefined}>
          <Switch fallback={<LoadingState copy="Opening page…" />}>
            <Match when={pageFailed()}>
              <LoadFailure
                copy="Couldn’t load this page."
                onRetry={() => void openPage(props.open.spaceId, props.open.pageId)}
              />
            </Match>
            <Match when={current()}>
              {(open) => (
                <Doc
                  current={open()}
                  subpages={subpages()}
                  fixed={fixed()}
                  renderCode={renderCode()}
                />
              )}
            </Match>
          </Switch>
        </div>
      </section>
    );
  }

  return (
    <div
      ref={root}
      class="spaces-view"
      aria-busy={(spaces() === null || pages() === null) && !loadFailed() ? true : undefined}
    >
      <Show
        when={spaces() !== null && pages() !== null}
        fallback={
          <Show when={loadFailed()} fallback={<LoadingState copy="Loading pages…" />}>
            <LoadFailure
              copy="Couldn’t load pages."
              onRetry={() => {
                setLoadFailed(false);
                setAttempt((value) => value + 1);
              }}
            />
          </Show>
        }
      >
        <Show
          when={!missingSpace()}
          fallback={
            <div class="spaces-empty">
              <p role="alert">This workspace is no longer available.</p>
              <button type="button" class={buttonQuiet} onClick={() => closePage(null)}>
                All spaces
              </button>
            </div>
          }
        >
          <div
            class="spaces-layout"
            data-open={!!opened() || !!openedItem() || undefined}
            data-expanded={((!!opened() || !!openedItem()) && expanded()) || undefined}
          >
            <Library />
            <Show when={opened()}>{(open) => <PageView open={open()} />}</Show>
            <Show when={itemPane()}>
              {(pane) => (
                <CmoItemPane
                  itemKey={pane().key}
                  data={pane().data}
                  botId={pane().bot.id}
                  spaceName={spaceList().find((space) => space.id === tab())?.name ?? null}
                  expanded={expanded()}
                  onExpand={() => setExpanded((value) => !value)}
                  onBack={closeItem}
                  onAll={() => closePage(null)}
                  onOpenPage={(pageId) => {
                    const spaceId = pane().bot.templateSpaceId;
                    if (spaceId) void openPage(spaceId, pageId);
                  }}
                  onOpenPost={props.onOpenPost}
                />
              )}
            </Show>
          </div>
          <Show when={cmoData()}>
            {(data) => (
              <p
                class="cmo-feed-toast cmo-space-toast"
                role="status"
                data-open={data().actions.toast() ? "" : undefined}
              >
                {data().actions.toast()}
              </p>
            )}
          </Show>
        </Show>
      </Show>
      <Show when={confirm()}>
        {(target) => (
          <ConfirmDialog
            question={
              target().kind === "page"
                ? "Delete this page and its subpages?"
                : "Delete this space and all its pages?"
            }
            onConfirm={() => deleteTarget(target())}
            onClose={() => setConfirm(null)}
          />
        )}
      </Show>
    </div>
  );
}

/** The element a focus target names, once it is on screen; a row gone from view falls back to the folder selector. */
function focusElement(root: HTMLElement, target: FocusTarget): HTMLElement | null {
  if (target.kind === "title") return root.querySelector<HTMLInputElement>(".spaces-title");
  if (target.kind === "back") return root.querySelector<HTMLButtonElement>(".spaces-back");
  const folder = root.querySelector<HTMLSelectElement>(".spaces-folder-select");
  if (target.kind === "folder") return folder;
  if (target.kind === "templates")
    return root.querySelector<HTMLElement>(".spaces-template") ?? folder;
  if (target.kind === "item") {
    const cards = root.querySelectorAll<HTMLElement>(".spaces-library .cmo-card-open[data-item]");
    return [...cards].find((card) => card.dataset.item === target.key) ?? folder;
  }
  const rows = root.querySelectorAll<HTMLElement>(".spaces-library [data-page]");
  return [...rows].find((row) => row.dataset.page === target.pageId) ?? folder;
}

/** A library card: the title names it, its space and age describe it. */
function PageCard(props: {
  row: Row;
  selected: boolean;
  readPreview: (page: PageSummary, signal?: AbortSignal) => Promise<string>;
  onOpen: () => void;
}) {
  const titleId = createUniqueId();
  const metaId = createUniqueId();
  return (
    <button
      type="button"
      class="spaces-card"
      data-page={props.row.page.id}
      aria-labelledby={titleId}
      aria-describedby={metaId}
      aria-current={props.selected ? "page" : undefined}
      onClick={() => props.onOpen()}
    >
      <SpacePagePreview page={props.row.page} read={props.readPreview} />
      <span class="spaces-card-text">
        <span class="spaces-card-collection">{props.row.space}</span>
        <span id={titleId} class="spaces-card-title">
          {props.row.page.title}
        </span>
        <span id={metaId} class="spaces-card-meta">
          <span>
            {props.row.editor} · {props.row.age}
            {props.row.count ? ` · ${pageCount(props.row.count)}` : ""}
          </span>
          <span>v{props.row.page.revision}</span>
        </span>
      </span>
    </button>
  );
}

function SpaceFolderArt() {
  return (
    <svg class="spaces-folder-art" viewBox="0 0 160 122" aria-hidden="true">
      <path
        class="spaces-folder-front"
        vector-effect="non-scaling-stroke"
        d="M18 34a10 10 0 0 1 10-10h28a10 10 0 0 1 7 3l8 8h61a10 10 0 0 1 10 10v48a10 10 0 0 1-10 10H28a10 10 0 0 1-10-10Z"
      />
      <path class="spaces-folder-edge" vector-effect="non-scaling-stroke" d="M19 48h122" />
    </svg>
  );
}

type InlineInputProps = {
  label: string;
  class: string;
  defaultValue?: string;
  maxLength: number;
  onCommit: (value: string) => void;
  onCancel: () => void;
};

/** A name typed in place: Enter or leaving commits, Escape cancels. */
function InlineInput(props: InlineInputProps) {
  let input!: HTMLInputElement;
  let cancelled = false;
  // Uncontrolled: the starting text is read once, when the input is made.
  const initial = untrack(() => props.defaultValue ?? "");

  onMount(() => {
    input.focus();
    input.select();
  });

  return (
    <input
      ref={(element) => {
        input = element;
        element.defaultValue = initial;
      }}
      class={props.class}
      aria-label={props.label}
      maxlength={props.maxLength}
      onKeyDown={(event) => {
        if (event.isComposing) return;
        if (event.key === "Enter") {
          event.preventDefault();
          event.currentTarget.blur();
        } else if (event.key === "Escape") {
          event.preventDefault();
          cancelled = true;
          props.onCancel();
        }
      }}
      onBlur={(event) => {
        if (!cancelled) props.onCommit(event.currentTarget.value);
      }}
    />
  );
}

type ConfirmDialogProps = { question: string; onConfirm: () => void; onClose: () => void };

/** A native modal: focus stays inside, the view behind it is inert, Escape cancels. */
function ConfirmDialog(props: ConfirmDialogProps) {
  let dialog!: HTMLDialogElement;
  const titleId = createUniqueId();

  createModalDialog(() => dialog, { open: () => true, onRequestClose: () => props.onClose() });

  return (
    <dialog ref={dialog} class="spaces-dialog" aria-labelledby={titleId}>
      <h2 id={titleId}>{props.question}</h2>
      <div class="spaces-dialog-actions">
        <button type="button" class={buttonQuiet} onClick={() => props.onClose()}>
          Cancel
        </button>
        <button
          type="button"
          class={`${buttonPrimary} spaces-danger`}
          onClick={() => props.onConfirm()}
        >
          Delete
        </button>
      </div>
    </dialog>
  );
}
