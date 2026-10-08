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
import type { KeyboardEvent as ReactKeyboardEvent, ReactNode } from "react";
import { useEffect, useId, useRef, useState } from "react";
import { Markdown } from "./lib/markdown";
import type { PageTemplate, PageTemplateId } from "./lib/page-templates";
import { PAGE_TEMPLATES } from "./lib/page-templates";
import { rpc } from "./lib/rpc";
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

type SpacesLimit = Exclude<Limit, "schedules">;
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
  return known === undefined || known === "schedules" ? null : known;
}

function isCode(error: unknown, code: string): boolean {
  return error instanceof ORPCError && error.code === code;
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
export function SpacesView({ changes, onCount }: SpacesViewProps) {
  const templatesId = useId();
  const subpagesId = useId();
  const [spaces, setSpaces] = useState<Space[] | null>(null);
  const [pages, setPages] = useState<PageSummary[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [tab, setTab] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("anyone");
  const [layout, setLayout] = useState<Layout>(storedLayout);
  const [templatesShown, setTemplatesShown] = useState(() => !storedTemplatesHidden());
  const [templatesExpanded, setTemplatesExpanded] = useState(false);
  const [query, setQuery] = useState("");
  /** The last search answer; it stays up while the next one is on its way. */
  const [found, setFound] = useState<PageSummary[] | "failed" | null>(null);
  const [namingSpace, setNamingSpace] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [opened, setOpenedState] = useState<Opened | null>(null);
  const [draft, setDraftState] = useState<Draft | null>(null);
  const [pageFailed, setPageFailed] = useState(false);
  const [saveState, setSaveState] = useState<"idle" | "saved" | "failed">("idle");
  const [conflict, setConflictState] = useState<Page | null>(null);
  const [mode, setMode] = useState<"edit" | "preview">("edit");
  const [paneFailed, setPaneFailed] = useState(false);
  const [confirm, setConfirm] = useState<Confirm | null>(null);

  // Async work reads the latest state through these, never through a stale closure.
  const draftRef = useRef<Draft | null>(null);
  const conflictRef = useRef<Page | null>(null);
  const openedRef = useRef<Opened | null>(null);
  const spacesRef = useRef(spaces);
  spacesRef.current = spaces;
  const pagesRef = useRef(pages);
  pagesRef.current = pages;
  const tabRef = useRef(tab);
  tabRef.current = tab;
  const queryRef = useRef(query);
  queryRef.current = query;
  const report = useRef(onCount);
  report.current = onCount;
  /** The server's last copy of every page this view has seen: saves send its revision. */
  const known = useRef(new Map<string, Page>());
  /** Text of pages left while their save was refused; it comes back when the page reopens. */
  const stash = useRef(new Map<string, { title: string; body: string; revision: number }>());
  /** Saves run one at a time, so each one sends the revision the previous one returned. */
  const chain = useRef<Promise<void>>(Promise.resolve());
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const searchToken = useRef(0);
  const libraryToken = useRef(0);
  const openToken = useRef(0);
  const seenChanges = useRef(changes);
  /** One page or space is made at a time, so a double click never makes two. */
  const creating = useRef(false);
  const focusNext = useRef<FocusTarget | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const titleInput = useRef<HTMLInputElement>(null);
  const bodyInput = useRef<HTMLTextAreaElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const backButton = useRef<HTMLButtonElement>(null);

  function setDraft(next: Draft | null) {
    draftRef.current = next;
    setDraftState(next);
  }

  function setConflict(next: Page | null) {
    conflictRef.current = next;
    setConflictState(next);
  }

  function setOpened(next: Opened | null) {
    openedRef.current = next;
    setOpenedState(next);
  }

  function clearTimer() {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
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
    const base = known.current.get(snapshot.pageId);
    const patch = base ? changesOf(snapshot, base) : null;
    if (!base || !patch) return;
    const isOpen = () => draftRef.current?.page.id === snapshot.pageId;
    try {
      const { page } = await rpc.pages.update({
        spaceId: snapshot.spaceId,
        pageId: snapshot.pageId,
        revision: base.revision,
        ...patch,
      });
      known.current.set(page.id, page);
      listPage(toSummary(page));
      const open = draftRef.current;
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
        stash.current.set(snapshot.pageId, {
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
    const next = chain.current.then(() => persist(snapshot));
    chain.current = next;
    return next;
  }

  /** Saves the open page now if it has unsaved text and no conflict is waiting. */
  function flush() {
    clearTimer();
    const open = draftRef.current;
    if (open && !conflictRef.current && changesOf(open, open.page))
      void queueSave(snapshotOf(open));
  }

  function scheduleSave() {
    clearTimer();
    if (conflictRef.current) return;
    timer.current = setTimeout(() => {
      timer.current = null;
      flush();
    }, AUTOSAVE_DELAY_MS);
  }

  function edit(text: { title?: string; body?: string }) {
    const open = draftRef.current;
    if (!open) return;
    setDraft({ ...open, ...text });
    setSaveState((state) => (state === "failed" ? "idle" : state));
    setPaneFailed(false);
    scheduleSave();
  }

  /** Leaves the open page: its text saves, or waits in the stash while a conflict is open. */
  function leavePage() {
    clearTimer();
    const open = draftRef.current;
    const theirs = conflictRef.current;
    if (open && theirs && changesOf(open, theirs)) {
      stash.current.set(open.page.id, {
        title: open.title,
        body: open.body,
        revision: open.page.revision,
      });
    } else flush();
    openToken.current += 1;
    setDraft(null);
    setConflict(null);
    setSaveState("idle");
    setPageFailed(false);
    setPaneFailed(false);
  }

  /** Forgets the open page without saving it: it was deleted. */
  function dropPage() {
    clearTimer();
    openToken.current += 1;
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
    focusNext.current = { kind: options.focus ?? "back" };
    const token = openToken.current;
    // Saves already queued land first, so the copy read below includes them.
    await chain.current;
    const page = options.created ?? (await fetchPage(spaceId, pageId));
    if (token !== openToken.current) return;
    if (!page) {
      setPageFailed(true);
      return;
    }
    known.current.set(page.id, page);
    const mine = stash.current.get(page.id);
    stash.current.delete(page.id);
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
    const open = openedRef.current;
    leavePage();
    setOpened(null);
    setTab(nextTab);
    setNotice(null);
    focusNext.current = open ? { kind: "row", pageId: open.pageId } : null;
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
    focusNext.current = { kind: "folder" };
  }

  function showTemplates() {
    search("");
    setTemplatesShown(true);
    setTemplatesExpanded(true);
    focusNext.current = { kind: "templates" };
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
    const list = spacesRef.current ?? [];
    const chosen = list.find((space) => space.id === tabRef.current) ?? list[0];
    if (chosen) return chosen;
    const { space } = await rpc.spaces.create({ name: DEFAULT_SPACE_NAME });
    setSpaces((current) => [...(current ?? []), space]);
    return space;
  }

  /** A blank page (its title ready to type over), or one from a template, opened at once. */
  async function newPage(template: PageTemplate | null) {
    if (creating.current) return;
    creating.current = true;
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
      creating.current = false;
    }
  }

  async function addSubpage() {
    const parent = draftRef.current?.page;
    if (!parent || creating.current) return;
    setNotice(null);
    const space = spacesRef.current?.find((entry) => entry.id === parent.spaceId);
    if (space && space.pageCount >= PAGES_PER_SPACE_MAX) {
      setNotice("pages");
      return;
    }
    if (pageDepth(pagesRef.current ?? [], parent.id) >= PAGE_DEPTH_MAX) {
      setNotice("depth");
      return;
    }
    creating.current = true;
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
      creating.current = false;
    }
  }

  function startSpace() {
    setNotice(null);
    if ((spacesRef.current?.length ?? 0) >= SPACES_PER_WORKSPACE_MAX) setNotice("spaces");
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
    focusNext.current = { kind: "folder" };
  }

  /** Renames in place at once; a refused name goes back. */
  async function renameSpace(spaceId: string, name: string) {
    setRenaming(false);
    const before = spacesRef.current?.find((space) => space.id === spaceId);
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
    const list = pagesRef.current ?? [];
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
      known.current.delete(id);
      stash.current.delete(id);
    }
    unlistPages((page) => removed.has(page.id));
    countPages(target.spaceId, -removed.size);
    const open = openedRef.current;
    if (!open || !removed.has(open.pageId)) return;
    dropPage();
    if (parentId !== null && !removed.has(parentId) && list.some((page) => page.id === parentId)) {
      void openPage(target.spaceId, parentId);
      return;
    }
    setOpened(null);
    focusNext.current = { kind: "folder" };
  }

  async function deleteSpace(spaceId: string) {
    try {
      await rpc.spaces.delete({ spaceId });
    } catch {
      setNotice("failed");
      return;
    }
    for (const page of pagesRef.current ?? []) {
      if (page.spaceId !== spaceId) continue;
      known.current.delete(page.id);
      stash.current.delete(page.id);
    }
    setSpaces((list) => list?.filter((space) => space.id !== spaceId) ?? null);
    unlistPages((page) => page.spaceId === spaceId);
    if (tabRef.current === spaceId) setTab(null);
    focusNext.current = { kind: "folder" };
  }

  function deleteTarget(target: Confirm) {
    setConfirm(null);
    setPaneFailed(false);
    setNotice(null);
    if (target.kind === "page") void deletePage(target);
    else void deleteSpace(target.spaceId);
  }

  function loadTheirs() {
    const open = draftRef.current;
    const theirs = conflictRef.current;
    if (!open || !theirs) return;
    known.current.set(theirs.id, theirs);
    listPage(toSummary(theirs));
    setConflict(null);
    setDraft({ page: theirs, title: theirs.title, body: theirs.body });
    setSaveState("idle");
  }

  function keepMine() {
    const open = draftRef.current;
    const theirs = conflictRef.current;
    if (!open || !theirs) return;
    // Mine goes on top of theirs: the save sends their revision.
    known.current.set(theirs.id, theirs);
    listPage(toSummary(theirs));
    setConflict(null);
    setDraft({ ...open, page: theirs });
    flush();
  }

  function search(value: string) {
    setQuery(value);
    if (searchTimer.current !== null) clearTimeout(searchTimer.current);
    searchTimer.current = null;
    const text = value.trim();
    if (text === "") {
      searchToken.current += 1;
      setFound(null);
      return;
    }
    searchTimer.current = setTimeout(() => {
      searchTimer.current = null;
      void runSearch(text);
    }, SEARCH_DELAY_MS);
  }

  async function runSearch(text: string) {
    const token = ++searchToken.current;
    try {
      const { pages: matches } = await rpc.pages.search({ query: text });
      if (token === searchToken.current) setFound(byRecent(matches));
    } catch {
      if (token === searchToken.current) setFound("failed");
    }
  }

  /** Reads the spaces and every page; a part that fails keeps the copy it had. */
  async function readLibrary(): Promise<Space[] | null> {
    const token = ++libraryToken.current;
    const [spacesRead, pagesRead] = await Promise.allSettled([
      (async () => (await rpc.spaces.list({})).spaces)(),
      (async () => (await rpc.pages.all({})).pages)(),
    ]);
    if (token !== libraryToken.current) return null;
    if (spacesRead.status === "fulfilled") setSpaces(spacesRead.value);
    if (pagesRead.status === "fulfilled") setPages(byRecent(pagesRead.value));
    setLoadFailed(spacesRead.status === "rejected" || pagesRead.status === "rejected");
    return spacesRead.status === "fulfilled" ? spacesRead.value : null;
  }

  /** A workspace page changed: re-read the library, the search and the open page. */
  async function refresh() {
    const list = await readLibrary();
    if (list === null) return;
    const open = openedRef.current;
    if (open && !list.some((space) => space.id === open.spaceId)) {
      dropPage();
      setOpened(null);
      focusNext.current = { kind: "folder" };
    }
    const text = queryRef.current.trim();
    if (text !== "") void runSearch(text);
    await reloadOpenPage();
  }

  async function reloadOpenPage() {
    const open = draftRef.current;
    if (!open) return;
    const token = openToken.current;
    await chain.current;
    let page: Page;
    try {
      page = (await rpc.pages.get({ spaceId: open.page.spaceId, pageId: open.page.id })).page;
    } catch (error) {
      if (isCode(error, "NOT_FOUND") && token === openToken.current) {
        dropPage();
        setOpened(null);
        focusNext.current = { kind: "folder" };
      }
      return;
    }
    const current = draftRef.current;
    if (token !== openToken.current || !current || page.revision <= current.page.revision) return;
    listPage(toSummary(page));
    if (conflictRef.current || changesOf(current, current.page)) {
      // The owner has unsaved text: never replace it, show the conflict instead.
      clearTimer();
      setConflict(page);
      return;
    }
    known.current.set(page.id, page);
    setDraft({ page, title: page.title, body: page.body });
    setSaveState("idle");
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: read once for the workspace and per Try again
  useEffect(() => {
    void readLibrary();
  }, [attempt]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: refetch only when a workspace change is reported
  useEffect(() => {
    if (seenChanges.current === changes) return;
    seenChanges.current = changes;
    void refresh();
  }, [changes]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: save what is unsaved on unmount only
  useEffect(
    () => () => {
      flush();
      if (searchTimer.current !== null) clearTimeout(searchTimer.current);
    },
    [],
  );

  const count = spaces?.length ?? null;
  useEffect(() => {
    if (count !== null) report.current?.(count);
  }, [count]);

  // Focus follows a page opening or closing when it was lost on the way, so whatever
  // the owner moved focus to meanwhile keeps it. A page the owner just made always
  // takes it, at its title.
  useEffect(() => {
    const target = focusNext.current;
    if (!target) return;
    const element = focusElement(root.current, target, titleInput.current, backButton.current);
    if (!element) return;
    focusNext.current = null;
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
  });

  const noticeLine = notice ? (
    <p
      className="spaces-notice"
      data-tone={notice === "failed" ? "failed" : undefined}
      role={notice === "failed" ? "alert" : "status"}
    >
      {notice === "failed" ? "Something went wrong." : LIMIT_COPY[notice]}
    </p>
  ) : null;

  function renderRows(rows: readonly Row[]) {
    const open = (page: PageSummary) => void openPage(page.spaceId, page.id);
    if (layout === "grid") {
      return (
        <ul className="spaces-grid">
          {rows.map((row) => (
            <li key={row.page.id}>
              <PageCard row={row} onOpen={() => open(row.page)} />
            </li>
          ))}
        </ul>
      );
    }
    return (
      <table className="spaces-table">
        <thead>
          <tr>
            <th scope="col">Name</th>
            <th scope="col" className="spaces-col-space">
              Space
            </th>
            <th scope="col" className="spaces-col-editor">
              Edited by
            </th>
            <th scope="col" className="spaces-col-age">
              Last activity
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.page.id}>
              <td>
                <span className="spaces-name">
                  <button
                    type="button"
                    className="spaces-open"
                    data-page={row.page.id}
                    onClick={() => open(row.page)}
                  >
                    <PageIcon />
                    <span className="spaces-open-title">{row.page.title}</span>
                  </button>
                  {row.parent === null ? null : <span className="spaces-parent">{row.parent}</span>}
                </span>
              </td>
              <td className="spaces-col-space">{row.space}</td>
              <td className="spaces-col-editor">{row.editor}</td>
              <td className="spaces-col-age">
                <time dateTime={row.page.updatedAt}>{row.age}</time>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    );
  }

  function renderLibrary(spaceList: Space[], pageList: PageSummary[]) {
    const activeSpace = spaceList.find((space) => space.id === tab) ?? null;
    const searching = query.trim() !== "";
    const names = new Map(spaceList.map((space) => [space.id, space.name]));
    const titles = new Map(pageList.map((page) => [page.id, page.title]));
    const source = searching ? (Array.isArray(found) ? found : null) : pageList;
    const now = Date.now();
    const rows = source
      ?.filter(
        (page) =>
          (activeSpace === null || page.spaceId === activeSpace.id) &&
          (filter === "anyone" || page.updatedBy === filter),
      )
      .map(
        (page): Row => ({
          page,
          space: names.get(page.spaceId) ?? "",
          parent: page.parentId === null ? null : (titles.get(page.parentId) ?? null),
          editor: page.updatedBy === "bot" ? "Bot" : "You",
          age: pageAge(page.updatedAt, now),
        }),
      );
    const filters: { value: Filter; label: string }[] = [
      { value: "anyone", label: "Edited by anyone" },
      { value: "owner", label: "Edited by you" },
      { value: "bot", label: "Edited by bots" },
    ];

    return (
      <div className="spaces-library">
        <div className="spaces-content-heading">
          <div className="spaces-heading">
            <h1>Spaces</h1>
            {rows ? (
              <span className="spaces-total">
                {rows.length} {rows.length === 1 ? "page" : "pages"}
              </span>
            ) : null}
          </div>
          <Menu
            label="New"
            text="New"
            className="spaces-new"
            icon={<ChevronGlyph />}
            entries={[
              { label: "New page", onSelect: () => void newPage(null) },
              { label: "New space", onSelect: startSpace },
              { label: "From template", onSelect: showTemplates },
            ]}
          />
        </div>
        <div className="spaces-toolbar">
          <div className="spaces-folder">
            {renaming && activeSpace ? (
              <InlineInput
                key={activeSpace.id}
                className="spaces-heading-input"
                label="Space name"
                defaultValue={activeSpace.name}
                maxLength={SPACE_NAME_MAX_LENGTH}
                onCommit={(name) => void renameSpace(activeSpace.id, name)}
                onCancel={() => setRenaming(false)}
              />
            ) : (
              <label className="spaces-folder-control">
                <FolderGlyph />
                <select
                  className="spaces-folder-select"
                  aria-label="Space"
                  value={activeSpace?.id ?? ""}
                  onChange={(event) => chooseTab(event.target.value || null)}
                >
                  <option value="">All spaces ({pageList.length})</option>
                  {spaceList.map((space) => (
                    <option key={space.id} value={space.id}>
                      {space.name} ({space.pageCount})
                    </option>
                  ))}
                </select>
              </label>
            )}
            {activeSpace && !renaming ? (
              <Menu
                label="Space options"
                className="spaces-icon-btn"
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
                    onSelect: () => setConfirm({ kind: "space", spaceId: activeSpace.id }),
                  },
                ]}
              />
            ) : null}
            {namingSpace ? (
              <InlineInput
                className="spaces-heading-input"
                label="Space name"
                defaultValue={DEFAULT_SPACE_NAME}
                maxLength={SPACE_NAME_MAX_LENGTH}
                onCommit={(name) => void createSpace(name)}
                onCancel={() => {
                  setNamingSpace(false);
                  focusNext.current = { kind: "folder" };
                }}
              />
            ) : null}
          </div>
          <div className="spaces-head-actions">
            <label className="spaces-search" data-filled={query === "" ? undefined : true}>
              <SearchGlyph />
              <input
                ref={searchInput}
                type="search"
                aria-label="Search pages"
                placeholder="Search pages…"
                value={query}
                maxLength={PAGE_SEARCH_QUERY_MAX_LENGTH}
                onChange={(event) => search(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key !== "Escape" || query === "") return;
                  event.preventDefault();
                  search("");
                }}
              />
            </label>
            <div className="spaces-tools">
              <Menu
                label="Filter"
                className="spaces-tool"
                icon={<FilterGlyph />}
                marked={filter !== "anyone"}
                entries={filters.map((option) => ({
                  id: option.value,
                  label: option.label,
                  checked: filter === option.value,
                  onSelect: () => setFilter(option.value),
                }))}
              />
              <span className="spaces-tools-rule" aria-hidden="true" />
              <button
                type="button"
                className="spaces-tool"
                aria-label="Grid view"
                aria-pressed={layout === "grid"}
                onClick={() => chooseLayout("grid")}
              >
                <GridGlyph />
              </button>
              <button
                type="button"
                className="spaces-tool"
                aria-label="List view"
                aria-pressed={layout === "list"}
                onClick={() => chooseLayout("list")}
              >
                <ListGlyph />
              </button>
            </div>
          </div>
        </div>
        <div className="spaces-scroll">
          {noticeLine}
          {searching && found === "failed" ? (
            <p className="spaces-notice" data-tone="failed" role="alert">
              Couldn’t search pages.
              <button
                type="button"
                className={textButton}
                onClick={() => void runSearch(query.trim())}
              >
                Try again
              </button>
            </p>
          ) : rows === undefined ? (
            <LoadingState copy="Searching pages…" />
          ) : rows.length === 0 ? (
            <div className="spaces-empty">
              <PageIcon />
              <p>{searching || filter !== "anyone" ? "No pages match." : "No pages yet."}</p>
              {!searching && filter === "anyone" ? (
                <button
                  type="button"
                  className="spaces-empty-action"
                  onClick={() => void newPage(null)}
                >
                  <PlusGlyph />
                  Create a page
                </button>
              ) : (
                <button
                  type="button"
                  className={buttonQuiet}
                  onClick={() => {
                    if (searching) search("");
                    else setFilter("anyone");
                    searchInput.current?.focus();
                  }}
                >
                  {searching ? "Clear search" : "Clear filter"}
                </button>
              )}
            </div>
          ) : (
            renderRows(rows)
          )}
          {templatesShown && !searching ? (
            <section className="spaces-templates" aria-labelledby={templatesId}>
              <div className="spaces-section-head">
                <h3 id={templatesId}>
                  <button
                    type="button"
                    className="spaces-template-toggle"
                    aria-expanded={templatesExpanded}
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
                  className="spaces-icon-btn spaces-hide"
                  aria-label="Hide templates"
                  onClick={hideTemplates}
                >
                  <CloseGlyph />
                </button>
              </div>
              <ul
                className="spaces-template-row"
                id={`${templatesId}-list`}
                hidden={!templatesExpanded}
              >
                {PAGE_TEMPLATES.map((template) => (
                  <li key={template.id}>
                    <button
                      type="button"
                      className="spaces-template"
                      onClick={() => void newPage(template)}
                    >
                      <TemplateGlyph id={template.id} />
                      <span>{template.name}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </div>
      </div>
    );
  }

  function renderDoc(current: Draft, children: readonly PageSummary[]) {
    const failed = saveState === "failed" || paneFailed;
    const status = failed
      ? "Something went wrong."
      : changesOf(current, current.page)
        ? "Saving…"
        : saveState === "saved"
          ? "Saved"
          : `Edited by ${current.page.updatedBy === "bot" ? "a bot" : "you"} · ${relativeTime(current.page.updatedAt)}`;
    const now = Date.now();
    return (
      <div className="spaces-doc">
        <input
          ref={titleInput}
          className="spaces-title"
          aria-label="Page title"
          value={current.title}
          maxLength={PAGE_TITLE_MAX_LENGTH}
          onChange={(event) => edit({ title: event.target.value })}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
            event.preventDefault();
            if (bodyInput.current) bodyInput.current.focus();
            else event.currentTarget.blur();
          }}
          onBlur={() => {
            const open = draftRef.current;
            if (open && open.title.trim() === "") setDraft({ ...open, title: open.page.title });
            flush();
          }}
        />
        {conflict ? (
          <div className="spaces-conflict" role="alert">
            <span>
              {conflict.updatedBy === "bot"
                ? "A bot changed this page."
                : "This page changed elsewhere."}
            </span>
            <span className="spaces-conflict-actions">
              <button type="button" className={buttonQuiet} onClick={loadTheirs}>
                Load theirs
              </button>
              <button type="button" className={buttonQuiet} onClick={keepMine}>
                Keep mine
              </button>
            </span>
          </div>
        ) : (
          <p className="spaces-status" data-tone={failed ? "failed" : undefined} role="status">
            {status}
          </p>
        )}
        {mode === "edit" ? (
          <textarea
            ref={bodyInput}
            className="spaces-body"
            aria-label="Page"
            placeholder="Write something worth keeping…"
            value={current.body}
            maxLength={PAGE_BODY_MAX_LENGTH}
            onChange={(event) => edit({ body: event.target.value })}
            onBlur={flush}
          />
        ) : (
          <div className="spaces-preview">
            {current.body.trim() === "" ? (
              <p className="spaces-muted">Nothing here yet.</p>
            ) : (
              <Markdown source={current.body} />
            )}
          </div>
        )}
        <section className="spaces-subpages" aria-labelledby={subpagesId}>
          <h3 id={subpagesId}>Subpages</h3>
          {children.length > 0 ? (
            <ul className="spaces-sublist">
              {children.map((page) => (
                <li key={page.id}>
                  <button
                    type="button"
                    className="spaces-open"
                    data-page={page.id}
                    onClick={() => void openPage(page.spaceId, page.id)}
                  >
                    <PageIcon />
                    <span className="spaces-open-title">{page.title}</span>
                  </button>
                  <time dateTime={page.updatedAt}>{pageAge(page.updatedAt, now)}</time>
                </li>
              ))}
            </ul>
          ) : null}
          {noticeLine}
          <button
            type="button"
            className={`${textButton} spaces-add`}
            onClick={() => void addSubpage()}
          >
            <PlusGlyph />
            Add subpage
          </button>
        </section>
      </div>
    );
  }

  function renderPage(open: Opened, spaceList: Space[], pageList: PageSummary[]) {
    const space = spaceList.find((entry) => entry.id === open.spaceId) ?? null;
    const byId = new Map(pageList.map((page) => [page.id, page]));
    const trail = ancestorIds(pageList, open.pageId).flatMap((id) => byId.get(id) ?? []);
    const current = draft?.page.id === open.pageId ? draft : null;
    const title =
      (current ? current.title.trim() || current.page.title : byId.get(open.pageId)?.title) ?? "";
    return (
      <div className="spaces-page">
        <div className="spaces-page-bar">
          <button
            ref={backButton}
            type="button"
            className="spaces-icon-btn spaces-back"
            aria-label="Back to pages"
            onClick={() => closePage(tabRef.current)}
          >
            <BackGlyph />
          </button>
          <nav className="spaces-crumbs" aria-label="Breadcrumb">
            <ol>
              <li>
                <button type="button" onClick={() => closePage(null)}>
                  All
                </button>
              </li>
              {space ? (
                <li>
                  <button type="button" onClick={() => closePage(space.id)}>
                    {space.name}
                  </button>
                </li>
              ) : null}
              {trail.map((page) => (
                <li key={page.id}>
                  <button type="button" onClick={() => void openPage(page.spaceId, page.id)}>
                    {page.title}
                  </button>
                </li>
              ))}
              <li>
                <span aria-current="page">{title}</span>
              </li>
            </ol>
          </nav>
          {current ? (
            <div className="spaces-page-tools">
              <div className="spaces-mode">
                <button
                  type="button"
                  aria-pressed={mode === "edit"}
                  onClick={() => setMode("edit")}
                >
                  Edit
                </button>
                <button
                  type="button"
                  aria-pressed={mode === "preview"}
                  onClick={() => setMode("preview")}
                >
                  Preview
                </button>
              </div>
              <Menu
                label="Page options"
                className="spaces-icon-btn"
                icon={<MoreGlyph />}
                entries={[
                  { label: "Add subpage", onSelect: () => void addSubpage() },
                  {
                    label: "Delete page",
                    danger: true,
                    onSelect: () =>
                      setConfirm({ kind: "page", spaceId: open.spaceId, pageId: open.pageId }),
                  },
                ]}
              />
            </div>
          ) : null}
        </div>
        <div className="spaces-page-scroll" aria-busy={!current && !pageFailed ? true : undefined}>
          {pageFailed ? (
            <LoadFailure
              copy="Couldn’t load this page."
              onRetry={() => void openPage(open.spaceId, open.pageId)}
            />
          ) : current ? (
            renderDoc(current, childPages(pageList, open.pageId))
          ) : (
            <LoadingState copy="Opening page…" />
          )}
        </div>
      </div>
    );
  }

  const confirmQuestion =
    confirm?.kind === "page"
      ? "Delete this page and its subpages?"
      : "Delete this space and all its pages?";

  return (
    <div
      ref={root}
      className="spaces-view"
      aria-busy={(spaces === null || pages === null) && !loadFailed ? true : undefined}
    >
      {spaces === null || pages === null ? (
        loadFailed ? (
          <LoadFailure
            copy="Couldn’t load pages."
            onRetry={() => {
              setLoadFailed(false);
              setAttempt((value) => value + 1);
            }}
          />
        ) : (
          <LoadingState copy="Loading pages…" />
        )
      ) : opened ? (
        renderPage(opened, spaces, pages)
      ) : (
        renderLibrary(spaces, pages)
      )}
      {confirm ? (
        <ConfirmDialog
          question={confirmQuestion}
          onConfirm={() => deleteTarget(confirm)}
          onClose={() => setConfirm(null)}
        />
      ) : null}
    </div>
  );
}

/** The element a focus target names, once it is on screen; a row gone from view falls back to the folder selector. */
function focusElement(
  root: HTMLElement | null,
  target: FocusTarget,
  title: HTMLInputElement | null,
  back: HTMLButtonElement | null,
): HTMLElement | null {
  if (target.kind === "title") return title;
  if (target.kind === "back") return back;
  const folder = root?.querySelector<HTMLSelectElement>(".spaces-folder-select") ?? null;
  if (target.kind === "folder") return folder;
  if (target.kind === "templates")
    return root?.querySelector<HTMLElement>(".spaces-template") ?? folder;
  const rows = root?.querySelectorAll<HTMLElement>(".spaces-library [data-page]") ?? [];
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
  icon: ReactNode;
  className: string;
  entries: readonly MenuEntry[];
  /** Which edge of the button the menu lines up with. */
  align?: "start" | "end";
  /** Marks the button while a choice in it narrows what is shown. */
  marked?: boolean;
};

function menuItems(menu: HTMLElement | null): HTMLElement[] {
  return [...(menu?.querySelectorAll<HTMLElement>("[role^='menuitem']") ?? [])];
}

/**
 * A button that opens a short menu under it. Arrow keys, Home and End move through
 * the items; choosing one or Escape closes it and returns focus to the button; Tab
 * or a press outside closes it.
 */
function Menu({ label, text, icon, className, entries, align = "end", marked = false }: MenuProps) {
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const anchor = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const items = menuItems(list.current);
    (items.find((item) => item.getAttribute("aria-checked") === "true") ?? items[0])?.focus();
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !anchor.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  function close() {
    setOpen(false);
    trigger.current?.focus();
  }

  function onKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    const items = menuItems(list.current);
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
    <div ref={anchor} className="spaces-menu-anchor">
      <button
        ref={trigger}
        type="button"
        className={className}
        aria-label={text === undefined ? label : undefined}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        data-marked={marked ? true : undefined}
        onClick={() => setOpen((value) => !value)}
      >
        {text}
        {icon}
      </button>
      {open ? (
        <div
          ref={list}
          id={menuId}
          role="menu"
          aria-label={label}
          tabIndex={-1}
          className="spaces-menu"
          data-align={align}
          onKeyDown={onKeyDown}
        >
          {entries.map((entry) => {
            const choose = () => {
              close();
              entry.onSelect();
            };
            return entry.checked === undefined ? (
              <button
                key={entry.id ?? entry.label}
                type="button"
                role="menuitem"
                tabIndex={-1}
                data-danger={entry.danger ? true : undefined}
                onClick={choose}
              >
                <span>{entry.label}</span>
              </button>
            ) : (
              <button
                key={entry.id ?? entry.label}
                type="button"
                role="menuitemradio"
                aria-checked={entry.checked}
                tabIndex={-1}
                onClick={choose}
              >
                <CheckGlyph />
                <span>{entry.label}</span>
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

/** A library card: the title names it, its space and age describe it. */
function PageCard({ row, onOpen }: { row: Row; onOpen: () => void }) {
  const titleId = useId();
  const metaId = useId();
  return (
    <button
      type="button"
      className="spaces-card"
      data-page={row.page.id}
      aria-labelledby={titleId}
      aria-describedby={metaId}
      onClick={onOpen}
    >
      <PageIcon />
      <span className="spaces-card-text">
        <span id={titleId} className="spaces-card-title">
          {row.page.title}
        </span>
        <span id={metaId} className="spaces-card-meta">
          {row.space} · {row.age}
        </span>
      </span>
    </button>
  );
}

type InlineInputProps = {
  label: string;
  className: string;
  defaultValue?: string;
  maxLength: number;
  onCommit: (value: string) => void;
  onCancel: () => void;
};

/** A name typed in place: Enter or leaving commits, Escape cancels. */
function InlineInput({
  label,
  className,
  defaultValue = "",
  maxLength,
  onCommit,
  onCancel,
}: InlineInputProps) {
  const input = useRef<HTMLInputElement>(null);
  const cancelled = useRef(false);

  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);

  return (
    <input
      ref={input}
      className={className}
      aria-label={label}
      defaultValue={defaultValue}
      maxLength={maxLength}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Enter") {
          event.preventDefault();
          event.currentTarget.blur();
        } else if (event.key === "Escape") {
          event.preventDefault();
          cancelled.current = true;
          onCancel();
        }
      }}
      onBlur={(event) => {
        if (!cancelled.current) onCommit(event.currentTarget.value);
      }}
    />
  );
}

function LoadingState({ copy }: { copy: string }) {
  return (
    <div className="spaces-loading" role="status">
      <PageIcon />
      <span>{copy}</span>
    </div>
  );
}

function LoadFailure({ copy, onRetry }: { copy: string; onRetry: () => void }) {
  return (
    <div className="spaces-failure" role="alert">
      <PageIcon />
      <p>{copy}</p>
      <button type="button" className={buttonQuiet} onClick={onRetry}>
        Try again
      </button>
    </div>
  );
}

type ConfirmDialogProps = { question: string; onConfirm: () => void; onClose: () => void };

/** A native modal: focus stays inside, the view behind it is inert, Escape cancels. */
function ConfirmDialog({ question, onConfirm, onClose }: ConfirmDialogProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const node = dialog.current;
    if (!node) return;
    const previous = document.activeElement;
    if (typeof node.showModal === "function") node.showModal();
    else node.setAttribute("open", "");
    return () => {
      if (typeof node.close === "function") node.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);

  return (
    <dialog
      ref={dialog}
      className="spaces-dialog"
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <h2 id={titleId}>{question}</h2>
      <div className="spaces-dialog-actions">
        <button type="button" className={buttonQuiet} onClick={onClose}>
          Cancel
        </button>
        <button type="button" className={`${buttonPrimary} spaces-danger`} onClick={onConfirm}>
          Delete
        </button>
      </div>
    </dialog>
  );
}

function PageIcon() {
  return (
    <span className="spaces-page-icon">
      <PageGlyph />
    </span>
  );
}

function TemplateGlyph({ id }: { id: PageTemplateId }) {
  switch (id) {
    case "guide":
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="m2 9 10-5 10 5-10 5L2 9Z" />
          <path d="M6 11v5c0 1.5 2.7 3 6 3s6-1.5 6-3v-5M22 9v6" />
        </svg>
      );
    case "todo":
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="m4 7 2 2 3-4M4 16l2 2 3-4M13 7h7M13 16h7" />
        </svg>
      );
    case "tracker":
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M3 20h18M6 20v-8M12 20V5M18 20v-5" />
        </svg>
      );
    case "weekly":
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M5 5h14v15H5V5ZM5 10h14M9 3v4M15 3v4" />
        </svg>
      );
    case "meeting":
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M4 5h16v11H9l-5 4V5ZM8 9h8M8 12h5" />
        </svg>
      );
    case "reading":
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M3 5c3-1 6-1 9 1 3-2 6-2 9-1v14c-3-1-6-1-9 1-3-2-6-2-9-1V5ZM12 6v14" />
        </svg>
      );
  }
}

function ChevronGlyph() {
  return (
    <svg className="spaces-chevron" viewBox="0 0 24 24" aria-hidden="true">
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
    <svg className="spaces-more" viewBox="0 0 24 24" aria-hidden="true">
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
    <svg className="spaces-back-glyph" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M19 12H5M11 6l-6 6 6 6" />
    </svg>
  );
}

function CheckGlyph() {
  return (
    <svg className="spaces-check" viewBox="0 0 24 24" aria-hidden="true">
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
