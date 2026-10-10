import type { Limit, Page, PageSummary, Space } from "@hush/contracts";
import {
  LIMITS,
  PAGE_BODY_MAX_LENGTH,
  PAGE_DEPTH_MAX,
  PAGE_SEARCH_QUERY_MAX_LENGTH,
  PAGE_TITLE_MAX_LENGTH,
  PAGES_PER_SPACE_MAX,
  SPACE_NAME_MAX_LENGTH,
  SPACES_PER_WORKSPACE_MAX,
} from "@hush/contracts";
import { ORPCError } from "@orpc/client";
import type { JSX } from "solid-js";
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
import { Markdown } from "./lib/markdown";
import type { PageTemplate, PageTemplateId } from "./lib/page-templates";
import { PAGE_TEMPLATES } from "./lib/page-templates";
import { rpc } from "./lib/rpc";
import { createModalDialog, createOutsidePointer, Keyed } from "./lib/solid";
import {
  ancestorIds,
  byRecent,
  childPages,
  descendantIds,
  pageAge,
  pageDepth,
} from "./lib/space-tree";
import { buttonPrimary, buttonQuiet, textButton } from "./ui";

/** Quiet time after the last keystroke before an edited page saves. */
export const AUTOSAVE_DELAY_MS = 800;
/** Quiet time after the last keystroke before a search runs. */
export const SEARCH_DELAY_MS = 250;

type SpacesViewProps = {
  /** Bumps when any bot changed workspace pages during a run: refetch what is shown. */
  changes: number;
  /** Optional count for the workspace, reported only once the list is known. */
  onCount?: (count: number) => void;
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
  | { kind: "row"; pageId: string };
/** One library row, ready to show. */
type Row = { page: PageSummary; space: string; parent: string | null; editor: string; age: string };

const DEFAULT_SPACE_NAME = "Notes";
const DEFAULT_PAGE_TITLE = "Untitled";
const LIMIT_COPY: Record<SpacesLimit, string> = {
  spaces: `This workspace has ${SPACES_PER_WORKSPACE_MAX} spaces.`,
  pages: "This space is full.",
  depth: `Pages nest ${PAGE_DEPTH_MAX} deep.`,
  sessions: "This bot has reached its task limit.",
};
const FILTERS: readonly { value: Filter; label: string }[] = [
  { value: "anyone", label: "Edited by anyone" },
  { value: "owner", label: "Edited by you" },
  { value: "bot", label: "Edited by bots" },
];
const LAYOUT_KEY = "hush-pages-layout";
const TEMPLATES_KEY = "hush-page-templates-hidden";

/** Grid or list: a per-device convenience only, stored as that one word. */
function storedLayout(): Layout {
  try {
    return localStorage.getItem(LAYOUT_KEY) === "grid" ? "grid" : "list";
  } catch {
    return "list";
  }
}

function storeLayout(layout: Layout): void {
  try {
    localStorage.setItem(LAYOUT_KEY, layout);
  } catch {
    // Storage may be unavailable; the choice still holds while the view is open.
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
    shown.page.updatedAt === next.page.updatedAt &&
    shown.space === next.space &&
    shown.parent === next.parent &&
    shown.editor === next.editor &&
    shown.age === next.age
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
 * Workspace Spaces as a pages library: every page across all spaces in a list or a
 * grid, narrowed by space, by who edited it last, or by a search, with templates
 * to start from. Opening a page replaces the library with the page itself. Edits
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
  const [filter, setFilter] = createSignal<Filter>("anyone");
  const [layout, setLayout] = createSignal<Layout>(storedLayout());
  const [templatesShown, setTemplatesShown] = createSignal(!storedTemplatesHidden());
  const [templatesExpanded, setTemplatesExpanded] = createSignal(false);
  const [query, setQuery] = createSignal("");
  /** The last search answer; it stays up while the next one is on its way. */
  const [found, setFound] = createSignal<PageSummary[] | "failed" | null>(null);
  const [namingSpace, setNamingSpace] = createSignal(false);
  const [renaming, setRenaming] = createSignal(false);
  const [notice, setNotice] = createSignal<Notice | null>(null);
  const [opened, setOpened] = createSignal<Opened | null>(null);
  const [draft, setDraft] = createSignal<Draft | null>(null);
  const [pageFailed, setPageFailed] = createSignal(false);
  const [saveState, setSaveState] = createSignal<"idle" | "saved" | "failed">("idle");
  const [conflict, setConflict] = createSignal<Page | null>(null);
  const [mode, setMode] = createSignal<"edit" | "preview">("edit");
  const [paneFailed, setPaneFailed] = createSignal(false);
  const [confirm, setConfirm] = createSignal<Confirm | null>(null);

  const spaceList = () => spaces() ?? [];
  const pageList = () => pages() ?? [];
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
      known.set(page.id, page);
      listPage(toSummary(page));
      const open = draft();
      if (open && isOpen()) {
        const next = { ...open, page };
        setDraft(next);
        if (!changesOf(next, page)) setSaveState("saved");
      }
    } catch (error) {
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
    leavePage();
    setOpened(null);
    setTab(nextTab);
    setNotice(null);
    focusSoon(open ? { kind: "row", pageId: open.pageId } : null);
  }

  function chooseTab(spaceId: string | null) {
    setTab(spaceId);
    setRenaming(false);
    setNotice(null);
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
      const { page } = await rpc.pages.create({
        spaceId: space.id,
        parentId: null,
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
        setTab(space.id);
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
    try {
      await rpc.spaces.delete({ spaceId });
    } catch {
      setNotice("failed");
      return;
    }
    for (const page of pageList()) {
      if (page.spaceId !== spaceId) continue;
      known.delete(page.id);
      stash.delete(page.id);
    }
    setSpaces((list) => list?.filter((space) => space.id !== spaceId) ?? null);
    unlistPages((page) => page.spaceId === spaceId);
    if (tab() === spaceId) setTab(null);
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
    const text = value.trim();
    if (text === "") {
      searchToken += 1;
      setFound(null);
      return;
    }
    searchTimer = setTimeout(() => {
      searchTimer = null;
      void runSearch(text);
    }, SEARCH_DELAY_MS);
  }

  async function runSearch(text: string) {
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
      active !== document.body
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
    on([opened, draft, namingSpace, renaming, templatesShown, tab, spaces, pages], applyFocus, {
      defer: true,
    }),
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

  function Rows(props: { rows: readonly Row[] }) {
    const open = (page: PageSummary) => void openPage(page.spaceId, page.id);
    return (
      <Show
        when={layout() === "grid"}
        fallback={
          <table class="spaces-table">
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col" class="spaces-col-space">
                  Space
                </th>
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
                          onClick={() => open(row.page)}
                        >
                          <PageIcon />
                          <span class="spaces-open-title">{row.page.title}</span>
                        </button>
                        <Show when={row.parent !== null}>
                          <span class="spaces-parent">{row.parent}</span>
                        </Show>
                      </span>
                    </td>
                    <td class="spaces-col-space">{row.space}</td>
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
                <PageCard row={row} onOpen={() => open(row.page)} />
              </li>
            )}
          </For>
        </ul>
      </Show>
    );
  }

  function Library() {
    const activeSpace = createMemo(() => spaceList().find((space) => space.id === tab()) ?? null);
    const searching = createMemo(() => query().trim() !== "");
    /** The rows to show; a row whose content is unchanged keeps its element. */
    const rows = createMemo<Row[] | undefined>((previous) => {
      const active = activeSpace();
      const who = filter();
      const names = new Map(spaceList().map((space) => [space.id, space.name]));
      const titles = new Map(pageList().map((page) => [page.id, page.title]));
      const matches = found();
      const source = searching() ? (Array.isArray(matches) ? matches : null) : pageList();
      if (!source) return undefined;
      const now = Date.now();
      const shown = new Map(previous?.map((row) => [row.page.id, row]));
      return source
        .filter(
          (page) =>
            (active === null || page.spaceId === active.id) &&
            (who === "anyone" || page.updatedBy === who),
        )
        .map((page): Row => {
          const row: Row = {
            page,
            space: names.get(page.spaceId) ?? "",
            parent: page.parentId === null ? null : (titles.get(page.parentId) ?? null),
            editor: page.updatedBy === "bot" ? "Bot" : "You",
            age: pageAge(page.updatedAt, now),
          };
          const before = shown.get(page.id);
          return before && sameRow(before, row) ? before : row;
        });
    });

    return (
      <div class="spaces-library">
        <div class="spaces-content-heading">
          <div class="spaces-heading">
            <h1>Spaces</h1>
            <Show when={rows()}>
              {(list) => (
                <span class="spaces-total">
                  {list().length} {list().length === 1 ? "page" : "pages"}
                </span>
              )}
            </Show>
          </div>
          <Menu
            label="New"
            text="New"
            class="spaces-new"
            icon={<ChevronGlyph />}
            entries={[
              { label: "New page", onSelect: () => void newPage(null) },
              { label: "New space", onSelect: startSpace },
              { label: "From template", onSelect: showTemplates },
            ]}
          />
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
                    {/* Each option carries its own selectedness: the list is positional, so a
                        refresh that reorders or drops spaces moves the chosen id without the
                        select's value binding re-running. The property leaves no attribute. */}
                    <option value="" selected={activeSpace() === null}>
                      All spaces ({pageList().length})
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
                    {
                      label: "Delete space",
                      danger: true,
                      onSelect: () => setConfirm({ kind: "space", spaceId: space().id }),
                    },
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
                aria-label="Search pages"
                placeholder="Search pages…"
                value={query()}
                maxlength={PAGE_SEARCH_QUERY_MAX_LENGTH}
                onInput={(event) => search(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.key !== "Escape" || query() === "") return;
                  event.preventDefault();
                  search("");
                }}
              />
            </label>
            <div class="spaces-tools">
              <Menu
                label="Filter"
                class="spaces-tool"
                icon={<FilterGlyph />}
                marked={filter() !== "anyone"}
                entries={FILTERS.map((option) => ({
                  id: option.value,
                  label: option.label,
                  checked: filter() === option.value,
                  onSelect: () => setFilter(option.value),
                }))}
              />
              <span class="spaces-tools-rule" aria-hidden="true" />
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
        <div class="spaces-scroll">
          <NoticeLine />
          <Switch>
            <Match when={searching() && found() === "failed"}>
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
                <PageIcon />
                <p>{searching() || filter() !== "anyone" ? "No pages match." : "No pages yet."}</p>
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
            <Match when={rows()}>{(list) => <Rows rows={list()} />}</Match>
          </Switch>
          <Show when={templatesShown() && !searching()}>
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

  function Doc(props: { current: Draft; subpages: readonly PageSummary[] }) {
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
                fallback={<Markdown source={props.current.body} />}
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
    const title = () => {
      const open = current();
      return (
        (open ? open.title.trim() || open.page.title : byId().get(props.open.pageId)?.title) ?? ""
      );
    };
    return (
      <div class="spaces-page">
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
                <button type="button" onClick={() => closePage(null)}>
                  All
                </button>
              </li>
              <Show when={space()}>
                {(entry) => (
                  <li>
                    <button type="button" onClick={() => closePage(entry().id)}>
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
              {(open) => <Doc current={open()} subpages={subpages()} />}
            </Match>
          </Switch>
        </div>
      </div>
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
        <Show when={opened()} fallback={<Library />}>
          {(open) => <PageView open={open()} />}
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
  const rows = root.querySelectorAll<HTMLElement>(".spaces-library [data-page]");
  return [...rows].find((row) => row.dataset.page === target.pageId) ?? folder;
}

type MenuEntry = {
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
function Menu(props: MenuProps) {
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

/** A library card: the title names it, its space and age describe it. */
function PageCard(props: { row: Row; onOpen: () => void }) {
  const titleId = createUniqueId();
  const metaId = createUniqueId();
  return (
    <button
      type="button"
      class="spaces-card"
      data-page={props.row.page.id}
      aria-labelledby={titleId}
      aria-describedby={metaId}
      onClick={() => props.onOpen()}
    >
      <PageIcon />
      <span class="spaces-card-text">
        <span id={titleId} class="spaces-card-title">
          {props.row.page.title}
        </span>
        <span id={metaId} class="spaces-card-meta">
          {props.row.space} · {props.row.age}
        </span>
      </span>
    </button>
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

function LoadingState(props: { copy: string }) {
  return (
    <div class="spaces-loading" role="status">
      <PageIcon />
      <span>{props.copy}</span>
    </div>
  );
}

function LoadFailure(props: { copy: string; onRetry: () => void }) {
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

function PageIcon() {
  return (
    <span class="spaces-page-icon">
      <PageGlyph />
    </span>
  );
}

function TemplateGlyph(props: { id: PageTemplateId }) {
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

function ChevronGlyph() {
  return (
    <svg class="spaces-chevron" viewBox="0 0 24 24" aria-hidden="true">
      <path d="m8 10 4 4 4-4" />
    </svg>
  );
}

function SearchGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M11 4.5a6.5 6.5 0 1 1 0 13 6.5 6.5 0 0 1 0-13ZM16 16l4 4" />
    </svg>
  );
}

function MoreGlyph() {
  return (
    <svg class="spaces-more" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M6 12h.01M12 12h.01M18 12h.01" />
    </svg>
  );
}

function FilterGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M4 7h16M7 12h10M10 17h4" />
    </svg>
  );
}

function GridGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M4 4h6v6H4V4ZM14 4h6v6h-6V4ZM4 14h6v6H4v-6ZM14 14h6v6h-6v-6Z" />
    </svg>
  );
}

function ListGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01" />
    </svg>
  );
}

function CloseGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="m6 6 12 12M18 6 6 18" />
    </svg>
  );
}

function BackGlyph() {
  return (
    <svg class="spaces-back-glyph" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M19 12H5M11 6l-6 6 6 6" />
    </svg>
  );
}

function CheckGlyph() {
  return (
    <svg class="spaces-check" viewBox="0 0 24 24" aria-hidden="true">
      <path d="m5 12 5 5 9-10" />
    </svg>
  );
}

function PageGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M6 3h8l4 4v14H6V3Z" />
      <path d="M14 3v4h4M9 12h6M9 16h4" />
    </svg>
  );
}

function FolderGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M3 7a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9H3Z" />
    </svg>
  );
}

function PlusGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}
