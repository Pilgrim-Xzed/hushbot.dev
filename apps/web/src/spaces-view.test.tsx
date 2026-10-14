import type { Bot, Page, PageSummary, Space } from "@hush/contracts";
import { PAGE_SEARCH_QUERY_MAX_LENGTH } from "@hush/contracts";
import { ORPCError } from "@orpc/client";
import { cleanup, fireEvent, screen, within } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { PAGE_TEMPLATES } from "./lib/page-templates";
import { AUTOSAVE_DELAY_MS, SEARCH_DELAY_MS, SpacesView } from "./SpacesView";
import spacesStyles from "./spaces.css?raw";
import { renderWithProps } from "./test-solid";

const spaces = vi.hoisted(() => ({
  list: vi.fn(),
  create: vi.fn(),
  rename: vi.fn(),
  delete: vi.fn(),
}));
const pages = vi.hoisted(() => ({
  list: vi.fn(),
  all: vi.fn(),
  search: vi.fn(),
  get: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  move: vi.fn(),
  delete: vi.fn(),
}));
// A CMO's Library reads its ledger; these answer as an empty one.
const ledger = vi.hoisted(() => ({
  feed: { get: vi.fn() },
  grants: { list: vi.fn() },
  connections: { list: vi.fn() },
  autopilot: { get: vi.fn() },
  marketingSpace: { get: vi.fn() },
}));
vi.mock("./lib/rpc", () => ({ rpc: { spaces, pages, ...ledger } }));
const pagesRpc = pages;

// Fake ids and sample content only.
const HOUR = 3_600_000;
const NOW = Date.now();
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const SPACE: Space = {
  id: "test-space",
  name: "Recipes",
  pageCount: 3,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};
const OTHER_SPACE: Space = { ...SPACE, id: "test-other-space", name: "Trips", pageCount: 1 };
const LAYOUT_KEY = "hush-pages-layout";
const TEMPLATES_KEY = "hush-page-templates-hidden";

function summary(
  id: string,
  title: string,
  parentId: string | null,
  position: number,
  overrides: Partial<PageSummary> = {},
): PageSummary {
  return {
    id,
    spaceId: SPACE.id,
    parentId,
    title,
    position,
    revision: 1,
    updatedBy: "owner",
    updatedAt: ago(5 * HOUR),
    ...overrides,
  };
}

const SOUP = summary("test-soup", "Soup", null, 0, { revision: 3, updatedAt: ago(2 * HOUR) });
const STOCK = summary("test-stock", "Stock", SOUP.id, 0, { updatedAt: ago(3 * HOUR) });
const BREAD = summary("test-bread", "Bread", null, 1, { updatedBy: "bot", updatedAt: ago(HOUR) });
const MAP = summary("test-map", "Map", null, 0, {
  spaceId: OTHER_SPACE.id,
  updatedBy: "bot",
  updatedAt: ago(26 * HOUR),
});
// Out of order on purpose: the library lists the most recently edited first.
const PAGES = [SOUP, MAP, STOCK, BREAD];
const LOCATION = { spaceId: SPACE.id };

/** The server's copy of a page: its summary plus a body. */
function stored(pageId: string): Page {
  const page = PAGES.find((entry) => entry.id === pageId) ?? SOUP;
  return { ...page, body: `${page.title} notes` };
}

function limitReached(limit: string) {
  return new ORPCError("LIMIT_REACHED", { status: 409, data: { limit } });
}

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  // Existing editor/library regressions deliberately use the saved list preference.
  localStorage.setItem(LAYOUT_KEY, "list");
  // Gallery preview loading is covered separately; these pages remain offscreen.
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    },
  );
  let created = 0;
  spaces.list.mockResolvedValue({ spaces: [SPACE, OTHER_SPACE] });
  spaces.create.mockImplementation(async ({ name }) => ({
    space: { ...SPACE, id: "test-new-space", name, pageCount: 0 },
  }));
  spaces.rename.mockImplementation(async ({ spaceId, name }) => ({
    space: { ...SPACE, id: spaceId, name },
  }));
  spaces.delete.mockResolvedValue({ ok: true });
  pages.all.mockResolvedValue({ pages: PAGES });
  pages.search.mockResolvedValue({ pages: [] });
  pages.get.mockImplementation(async ({ pageId }) => ({ page: stored(pageId) }));
  pages.create.mockImplementation(async ({ spaceId, parentId, title, body }) => {
    created += 1;
    const page = summary(`test-new-page-${created}`, title, parentId ?? null, 9, {
      spaceId,
      updatedAt: new Date().toISOString(),
    });
    return { page: { ...page, body: body ?? "" } };
  });
  pages.update.mockImplementation(async ({ pageId, revision, title, body }) => {
    const page = stored(pageId);
    return {
      page: {
        ...page,
        revision: revision + 1,
        title: title ?? page.title,
        body: body ?? page.body,
        updatedBy: "owner",
        updatedAt: new Date().toISOString(),
      },
    };
  });
  pages.delete.mockResolvedValue({ ok: true });
  ledger.feed.get.mockResolvedValue({
    waiting: [],
    shipped: [],
    runsToday: 0,
    runsCap: 40,
    editFreeRate: null,
    needsYou: [],
    goingOut: [],
  });
  ledger.grants.list.mockResolvedValue({ grants: [] });
  ledger.connections.list.mockResolvedValue({ connections: [], destinations: [] });
  ledger.autopilot.get.mockRejectedValue(new Error("older API"));
  ledger.marketingSpace.get.mockResolvedValue({
    spaceId: "test-cmo-space",
    drafts: [],
    articles: [],
    archived: [],
    runs: [],
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  localStorage.clear();
});

/** Settle chained async work (library → page → save) without advancing timers. */
async function flushAsyncWork(rounds = 10) {
  for (let round = 0; round < rounds; round += 1) await Promise.resolve();
}

async function advance(ms: number) {
  await vi.advanceTimersByTimeAsync(ms);
  await flushAsyncWork();
}

async function renderView(changes = 0) {
  const onCount = vi.fn();
  const view = renderWithProps(SpacesView, { changes, onCount });
  await flushAsyncWork();
  /** Changes the `changes` prop in place, as the React test's rerender did. */
  const rerender = async (next: number) => {
    view.setProps({ changes: next });
    await flushAsyncWork();
  };
  return { ...view, onCount, rerender };
}

function folder(): HTMLSelectElement {
  return screen.getByRole<HTMLSelectElement>("combobox", { name: "Space" });
}

function folderOption(name: string): HTMLOptionElement {
  const label = name === "All" ? "All spaces" : name;
  const option = [...folder().options].find(
    (item) => item.label.replace(/ \(\d+\)$/, "") === label,
  );
  if (!option) throw new Error(`Missing folder ${name}`);
  return option;
}

function chooseSpace(name: string) {
  fireEvent.change(folder(), { target: { value: folderOption(name).value } });
}

function selectedSpace(): string {
  const name = folder().selectedOptions[0]?.label.replace(/ \(\d+\)$/, "") ?? "";
  return name === "All spaces" ? "All" : name;
}

function table() {
  return within(screen.getByRole("table"));
}

/** The library's rows, top to bottom, by page title. */
function rows(): string[] {
  return table()
    .getAllByRole("button")
    .filter((button) => button.classList.contains("spaces-open"))
    .map((button) => button.textContent ?? "");
}

function pageButton(title: string) {
  return (
    screen.queryByRole("button", { name: `Preview ${title}` }) ??
    screen.getByRole("button", { name: title })
  );
}

function spaceCards(): string[] {
  return within(screen.getByRole("region", { name: "Spaces" }))
    .getAllByRole("button")
    .map((button) => button.getAttribute("aria-label")?.replace("Open space ", "") ?? "");
}

function editFilter(value: "anyone" | "bot" | "owner") {
  fireEvent.change(screen.getByRole("combobox", { name: "Edited by" }), {
    target: { value },
  });
}

function globalSearch() {
  fireEvent.change(screen.getByRole("combobox", { name: "Search scope" }), {
    target: { value: "all" },
  });
}

/** Every cell of one library row. */
function cells(title: string): string[] {
  const row = pageButton(title).closest("tr");
  return [...(row?.querySelectorAll("td") ?? [])].map((cell) => cell.textContent ?? "");
}

function crumbs() {
  return within(screen.getByRole("navigation", { name: "Breadcrumb" }));
}

function subpages() {
  return within(screen.getByRole("region", { name: "Subpages" }));
}

async function openRow(title: string) {
  if (!screen.queryByRole("table")) chooseSpace("Recipes");
  if (
    !screen.queryByRole("button", { name: title }) &&
    !screen.queryByRole("button", { name: `Preview ${title}` })
  ) {
    const page = PAGES.find((page) => page.title === title);
    if (page?.spaceId === OTHER_SPACE.id) chooseSpace("Trips");
    else if (page?.parentId === SOUP.id)
      fireEvent.click(screen.getByRole("button", { name: "Open folder Soup" }));
  }
  fireEvent.click(pageButton(title));
  await flushAsyncWork();
  // Editor regressions opt in; every existing document otherwise opens in Preview.
  const edit = screen.queryByRole("button", { name: "Edit" });
  if (edit?.getAttribute("aria-pressed") === "false") fireEvent.click(edit);
}

async function choose(menu: string, item: string, role: "menuitem" | "menuitemradio" = "menuitem") {
  fireEvent.click(screen.getByRole("button", { name: menu }));
  fireEvent.click(screen.getByRole(role, { name: item }));
  await flushAsyncWork();
}

function field(name: string): HTMLInputElement | HTMLTextAreaElement {
  const element = screen.getByRole("textbox", { name });
  if (!(element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement)) {
    throw new Error(`${name} is not a text field`);
  }
  return element;
}

function type(name: string, value: string) {
  fireEvent.input(field(name), { target: { value } });
}

function searchBox(): HTMLInputElement {
  return screen.getByRole<HTMLInputElement>("searchbox", { name: "Search pages" });
}

async function back() {
  fireEvent.click(screen.getByRole("button", { name: "Back to pages" }));
  await flushAsyncWork();
}

// The library

test("a new device shows only real Space folders before browsing direct children", async () => {
  localStorage.removeItem(LAYOUT_KEY);
  await renderView();
  expect(screen.getByRole("button", { name: "Grid view" }).getAttribute("aria-pressed")).toBe(
    "true",
  );
  expect(screen.queryByRole("table")).toBeNull();
  expect(spaceCards()).toEqual(["Trips", "Recipes"]);
  for (const title of ["Bread", "Stock", "Map"])
    expect(screen.queryByRole("button", { name: title })).toBeNull();
  expect(pages.get).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Open space Trips" }));
  expect(selectedSpace()).toBe("Trips");
  expect(screen.getByRole("button", { name: "Map" })).toBeTruthy();
  chooseSpace("Recipes");
  expect(screen.queryByRole("button", { name: "Map" })).toBeNull();
  expect(screen.getByRole("button", { name: "Open folder Soup" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Bread" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Stock" })).toBeNull();
  expect(pages.get).not.toHaveBeenCalled();
  expect(spaces.list).toHaveBeenCalledOnce();
  expect(pages.all).toHaveBeenCalledOnce();
  expect(pages.create).not.toHaveBeenCalled();
});

test("a gallery refresh recognizes a new revision even when the title and timestamp are unchanged", async () => {
  localStorage.removeItem(LAYOUT_KEY);
  const { rerender } = await renderView();
  chooseSpace("Recipes");
  const card = () => screen.getByRole("button", { name: "Bread" });
  expect(within(card()).getByText("v1")).toBeTruthy();
  pages.all.mockResolvedValue({
    pages: PAGES.map((page) => (page.id === BREAD.id ? { ...page, revision: 2 } : page)),
  });
  await rerender(1);
  expect(within(card()).queryByText("v1")).toBeNull();
  expect(within(card()).getByText("v2")).toBeTruthy();
  expect(pages.get).not.toHaveBeenCalled();
  expect(pages.update).not.toHaveBeenCalled();
});

test("opening a bot workspace filters by its id and saves the page being left", async () => {
  const view = renderWithProps<Parameters<typeof SpacesView>[0]>(SpacesView, { changes: 0 });
  await flushAsyncWork();
  await openRow("Soup");
  type("Page", "Keep this unsaved draft.");
  view.setProps({ openSpace: { spaceId: OTHER_SPACE.id } });
  await flushAsyncWork();
  expect(selectedSpace()).toBe("Trips");
  expect(rows()).toEqual(["Map"]);
  expect(pages.update).toHaveBeenCalledWith({
    spaceId: SPACE.id,
    pageId: SOUP.id,
    revision: SOUP.revision,
    body: "Keep this unsaved draft.",
  });

  // Reopening the same bot's workspace resets an unrelated filter chosen meanwhile.
  chooseSpace("Recipes");
  view.setProps({ openSpace: { spaceId: OTHER_SPACE.id } });
  expect(selectedSpace()).toBe("Trips");
});

test("a request for a page of a bot's workspace opens that page", async () => {
  const view = renderWithProps<Parameters<typeof SpacesView>[0]>(SpacesView, { changes: 0 });
  await flushAsyncWork();
  view.setProps({ openSpace: { spaceId: SPACE.id, pageId: BREAD.id } });
  await flushAsyncWork();
  expect(pages.get).toHaveBeenCalledExactlyOnceWith({ spaceId: SPACE.id, pageId: BREAD.id });
  expect(await screen.findByText("Bread notes")).toBeTruthy();
});

test("the overview lists Spaces; a Space lists its direct children with folders first", async () => {
  const { onCount } = await renderView();
  expect(spaces.list).toHaveBeenCalledWith({});
  expect(pages.all).toHaveBeenCalledWith({});
  expect(pages.list).not.toHaveBeenCalled();
  expect(onCount).toHaveBeenLastCalledWith(2);
  expect(screen.getByRole("heading", { name: "Spaces", level: 1 })).toBeTruthy();
  expect(selectedSpace()).toBe("All");
  expect(folderOption("All").selected).toBe(true);
  expect(spaceCards()).toEqual(["Trips", "Recipes"]);
  expect(screen.queryByRole("table")).toBeNull();
  chooseSpace("Recipes");
  expect(
    table()
      .getAllByRole("columnheader")
      .map((header) => header.textContent),
  ).toEqual(["Name", "Edited by", "Last activity"]);
  expect(rows()).toEqual(["Soup", "Bread"]);
  expect(cells("Bread")).toEqual(["Bread", "Bot", "1h"]);
  expect(cells("Soup")).toEqual(["Soup1 pagePreview", "You", "2h"]);
  fireEvent.click(screen.getByRole("button", { name: "Open folder Soup" }));
  expect(rows()).toEqual(["Stock"]);
  expect(pages.get).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Preview folder" })).toBeTruthy();
});

test("a deleted bot workspace never falls back to another product's pages", async () => {
  renderWithProps(SpacesView, { changes: 0, openSpace: { spaceId: "deleted-marketing-space" } });
  await flushAsyncWork();
  expect(screen.getByRole("alert").textContent).toBe("This workspace is no longer available.");
  expect(screen.queryByRole("table")).toBeNull();
  expect(screen.queryByRole("button", { name: "New" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "All spaces" }));
  expect(spaceCards()).toEqual(["Trips", "Recipes"]);
});

test("the workspace library needs no bot or count callback and preserves a draft across rerenders", async () => {
  vi.useFakeTimers();
  const view = renderWithProps(SpacesView, { changes: 0 });
  await flushAsyncWork();
  await openRow("Soup");
  type("Page", "Still writing across the workspace.");
  const editor = field("Page");

  view.setProps({ changes: 0 });
  await flushAsyncWork();

  // The same editor stays mounted with its text; nothing was fetched or saved again.
  expect(field("Page")).toBe(editor);
  expect(field("Page").value).toBe("Still writing across the workspace.");
  expect(spaces.list).toHaveBeenCalledExactlyOnceWith({});
  expect(pages.all).toHaveBeenCalledExactlyOnceWith({});
  expect(pages.get).toHaveBeenCalledExactlyOnceWith({ spaceId: SPACE.id, pageId: SOUP.id });
  expect(pages.update).not.toHaveBeenCalled();
  await advance(AUTOSAVE_DELAY_MS);
  expect(pages.update).toHaveBeenCalledExactlyOnceWith({
    spaceId: SPACE.id,
    pageId: SOUP.id,
    revision: 3,
    body: "Still writing across the workspace.",
  });
});

test("the folder selector narrows the library while the canvas title stays Spaces", async () => {
  await renderView();

  chooseSpace("Trips");
  expect(selectedSpace()).toBe("Trips");
  expect(folderOption("Trips").selected).toBe(true);
  expect(folderOption("All").selected).toBe(false);
  expect(rows()).toEqual(["Map"]);

  chooseSpace("All");
  expect(selectedSpace()).toBe("All");
  expect(spaceCards()).toHaveLength(2);
  // Space options belong to a space, never to All.
  expect(screen.queryByRole("button", { name: "Space options" })).toBeNull();
});

test("the editor filter narrows direct children and resets on another Space", async () => {
  await renderView();
  chooseSpace("Recipes");
  const filter = screen.getByRole<HTMLSelectElement>("combobox", { name: "Edited by" });
  expect(filter.value).toBe("anyone");
  editFilter("bot");
  expect(filter.value).toBe("bot");
  expect(rows()).toEqual(["Bread"]);
  editFilter("owner");
  expect(rows()).toEqual(["Soup"]);
  chooseSpace("Trips");
  expect(filter.value).toBe("anyone");
  expect(rows()).toEqual(["Map"]);
  expect(pages.create).not.toHaveBeenCalled();
  expect(pages.update).not.toHaveBeenCalled();
});

test("menus move with the arrow keys and close on Escape, back on their button", async () => {
  await renderView();
  chooseSpace("Recipes");
  const button = screen.getByRole("button", { name: "New" });

  fireEvent.click(button);
  const menu = screen.getByRole("menu", { name: "New" });
  const [newPage, newSpace, fromTemplate] = within(menu).getAllByRole("menuitem");
  expect(document.activeElement).toBe(newPage);
  fireEvent.keyDown(menu, { key: "ArrowDown" });
  expect(document.activeElement).toBe(newSpace);
  fireEvent.keyDown(menu, { key: "ArrowDown" });
  expect(document.activeElement).toBe(fromTemplate);
  fireEvent.keyDown(menu, { key: "ArrowDown" });
  expect(document.activeElement).toBe(newPage);
  fireEvent.keyDown(menu, { key: "ArrowUp" });
  expect(document.activeElement).toBe(fromTemplate);
  fireEvent.keyDown(menu, { key: "Home" });
  expect(document.activeElement).toBe(newPage);
  fireEvent.keyDown(menu, { key: "Escape" });

  expect(screen.queryByRole("menu")).toBeNull();
  expect(button.getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(button);
  expect(pages.create).not.toHaveBeenCalled();
});

test("grid or list is remembered on this device as one word", async () => {
  const first = await renderView();
  chooseSpace("Recipes");
  expect(screen.getByRole("button", { name: "List view" }).getAttribute("aria-pressed")).toBe(
    "true",
  );

  fireEvent.click(screen.getByRole("button", { name: "Grid view" }));
  expect(screen.getByRole("button", { name: "Grid view" }).getAttribute("aria-pressed")).toBe(
    "true",
  );
  expect(screen.queryByRole("table")).toBeNull();
  const card = screen.getByRole("button", { name: "Bread" });
  expect(card.getAttribute("aria-describedby")).toBeTruthy();
  expect(document.getElementById(card.getAttribute("aria-describedby") ?? "")?.textContent).toMatch(
    /^Bot · 1h\s*v1$/,
  );
  expect(within(card).getByText("Recipes")).toBeTruthy();
  expect(localStorage.getItem(LAYOUT_KEY)).toBe("grid");

  first.unmount();
  await renderView();
  chooseSpace("Recipes");
  expect(screen.getByRole("button", { name: "Grid view" }).getAttribute("aria-pressed")).toBe(
    "true",
  );
  fireEvent.click(screen.getByRole("button", { name: "List view" }));
  expect(localStorage.getItem(LAYOUT_KEY)).toBe("list");
  expect(rows()).toEqual(["Soup", "Bread"]);
});

test("blocked storage keeps the default gallery and templates, and layout toggles still work", async () => {
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
    throw new Error("Storage blocked in this test");
  });
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("Storage blocked in this test");
  });
  await renderView();
  chooseSpace("Recipes");

  expect(screen.queryByRole("table")).toBeNull();
  expect(screen.getByRole("button", { name: "Grid view" }).getAttribute("aria-pressed")).toBe(
    "true",
  );
  expect(screen.getByRole("heading", { name: "Start with a template" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "List view" }));
  expect(screen.getByRole("table")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Hide templates" }));
  expect(screen.queryByRole("heading", { name: "Start with a template" })).toBeNull();
});

test("an empty library offers a page and keeps templates behind an explicit disclosure", async () => {
  pages.all.mockResolvedValue({ pages: [] });
  await renderView();
  chooseSpace("Recipes");

  const templates = within(screen.getByRole("region", { name: "Start with a template" }));
  const disclosure = templates.getByRole("button", { name: "Start with a template" });
  expect(disclosure.getAttribute("aria-expanded")).toBe("false");
  expect(templates.queryByRole("button", { name: PAGE_TEMPLATES[0]?.name })).toBeNull();
  expect(screen.getByRole("button", { name: "Create a page" })).toBeTruthy();
  fireEvent.click(disclosure);
  expect(disclosure.getAttribute("aria-expanded")).toBe("true");
  expect(
    templates
      .getAllByRole("button")
      .slice(2)
      .map((button) => button.textContent),
  ).toEqual(PAGE_TEMPLATES.map((template) => template.name));
  expect(screen.getByText("This folder is empty.")).toBeTruthy();
  expect(screen.queryByRole("table")).toBeNull();
});

test("loading the library or a document announces progress until its content arrives", async () => {
  let resolveLibrary: ((value: { pages: PageSummary[] }) => void) | undefined;
  pages.all.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolveLibrary = resolve;
      }),
  );
  await renderView();
  expect(screen.getByRole("status").textContent).toContain("Loading pages…");
  resolveLibrary?.({ pages: [SOUP] });
  await flushAsyncWork();
  expect(screen.queryByText("Loading pages…")).toBeNull();
  chooseSpace("Recipes");

  let resolvePage: ((value: { page: Page }) => void) | undefined;
  pages.get.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolvePage = resolve;
      }),
  );
  fireEvent.click(pageButton("Soup"));
  await flushAsyncWork();
  expect(screen.getByRole("status").textContent).toContain("Opening page…");
  resolvePage?.({ page: stored(SOUP.id) });
  await flushAsyncWork();
  expect(screen.queryByText("Opening page…")).toBeNull();
  expect(field("Page title").value).toBe("Soup");
});

test("empty filters and searches offer direct recovery without creating or changing a page", async () => {
  vi.useFakeTimers();
  pages.all.mockResolvedValue({ pages: [SOUP] });
  await renderView();
  chooseSpace("Recipes");
  editFilter("bot");
  expect(screen.getByText("No pages match.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Clear filter" }));
  expect(rows()).toEqual(["Soup"]);
  expect(document.activeElement).toBe(searchBox());

  fireEvent.input(searchBox(), { target: { value: "no matching page" } });
  await advance(SEARCH_DELAY_MS);
  fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
  expect(searchBox().value).toBe("");
  expect(rows()).toEqual(["Soup"]);
  expect(document.activeElement).toBe(searchBox());
  expect(pages.create).not.toHaveBeenCalled();
  expect(pages.update).not.toHaveBeenCalled();
});

test("a failed load offers Try again, and counts only once the spaces are known", async () => {
  pages.all.mockRejectedValueOnce(new Error("Offline test failure"));
  spaces.list.mockRejectedValueOnce(new Error("Offline test failure"));
  const { onCount } = await renderView();

  const failure = screen.getByRole("alert");
  expect(failure.textContent).toContain("Couldn’t load pages.");
  expect(onCount).not.toHaveBeenCalled();
  fireEvent.click(within(failure).getByRole("button", { name: "Try again" }));
  await flushAsyncWork();

  expect(screen.queryByRole("alert")).toBeNull();
  expect(spaceCards()).toHaveLength(2);
  expect(onCount).toHaveBeenLastCalledWith(2);
});

// Templates and new pages

test("a template becomes a page in the selected space, or else in the first space", async () => {
  await renderView();
  chooseSpace("Recipes");
  const todo = PAGE_TEMPLATES.find((template) => template.name === "To-do list");

  fireEvent.click(screen.getByRole("button", { name: "Start with a template" }));
  fireEvent.click(screen.getByRole("button", { name: "To-do list" }));
  await flushAsyncWork();
  expect(pages.create).toHaveBeenCalledWith({
    ...LOCATION,
    parentId: null,
    title: "To-do list",
    body: todo?.body,
  });
  expect(pages.get).not.toHaveBeenCalled();
  expect(field("Page title").value).toBe("To-do list");
  // A template opens as it reads; its tasks are read-only boxes.
  expect(screen.getByRole("button", { name: "Preview" }).getAttribute("aria-pressed")).toBe("true");
  expect(screen.getAllByRole("checkbox").length).toBeGreaterThan(0);
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Back to pages" }));

  await back();
  expect(rows()).toEqual(["Soup", "To-do list", "Bread"]);
  chooseSpace("Trips");
  fireEvent.click(screen.getByRole("button", { name: "Meeting notes" }));
  await flushAsyncWork();
  expect(pages.create).toHaveBeenLastCalledWith(
    expect.objectContaining({ spaceId: OTHER_SPACE.id, parentId: null, title: "Meeting notes" }),
  );
  expect(crumbs().getByRole("button", { name: "Trips" })).toBeTruthy();
});

test("an empty workspace creates a Space before its first page", async () => {
  spaces.list.mockResolvedValue({ spaces: [] });
  pages.all.mockResolvedValue({ pages: [] });
  const { onCount } = await renderView();
  expect(onCount).toHaveBeenLastCalledWith(0);
  expect([...folder().options].map((option) => option.label)).toEqual(["All spaces (0)"]);

  expect(screen.getByText("No spaces yet.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Create a space" }));
  expect(field("Space name").value).toBe("Notes");
  fireEvent.keyDown(field("Space name"), { key: "Enter" });
  await flushAsyncWork();
  fireEvent.click(screen.getByRole("button", { name: "Create a page" }));
  await flushAsyncWork();

  expect(spaces.create).toHaveBeenCalledWith({ name: "Notes" });
  expect(pages.create).toHaveBeenCalledWith(
    expect.objectContaining({ spaceId: "test-new-space", title: "Untitled" }),
  );
  expect(onCount).toHaveBeenLastCalledWith(1);
  expect(crumbs().getByRole("button", { name: "Notes" })).toBeTruthy();
});

test("hidden templates stay hidden on this device and can be reached from New", async () => {
  const first = await renderView();
  chooseSpace("Recipes");

  fireEvent.click(screen.getByRole("button", { name: "Hide templates" }));
  await flushAsyncWork();
  expect(screen.queryByRole("heading", { name: "Start with a template" })).toBeNull();
  expect(document.activeElement).toBe(folder());
  expect(localStorage.getItem(TEMPLATES_KEY)).toBe("1");

  first.unmount();
  await renderView();
  chooseSpace("Recipes");
  expect(screen.queryByRole("heading", { name: "Start with a template" })).toBeNull();
  expect(rows()).toEqual(["Soup", "Bread"]);

  await choose("New", "From template");
  expect(
    screen.getByRole("button", { name: "Start with a template" }).getAttribute("aria-expanded"),
  ).toBe("true");
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Your guide to pages" }));
  expect(pages.create).not.toHaveBeenCalled();
});

test("New page makes an Untitled page in the open space, its title ready to type over", async () => {
  await renderView();
  chooseSpace("Trips");

  await choose("New", "New page");

  expect(pages.create).toHaveBeenCalledWith({
    spaceId: OTHER_SPACE.id,
    parentId: null,
    title: "Untitled",
  });
  const title = field("Page title") as HTMLInputElement;
  expect(title.value).toBe("Untitled");
  expect(document.activeElement).toBe(title);
  expect([title.selectionStart, title.selectionEnd]).toEqual([0, "Untitled".length]);
  expect(screen.getByRole("button", { name: "Edit" }).getAttribute("aria-pressed")).toBe("true");
  expect(crumbs().getByText("Untitled").getAttribute("aria-current")).toBe("page");
});

test("New space is named beside the folder selector, Notes until changed; Escape or a blank name makes none", async () => {
  const { onCount } = await renderView();

  await choose("New", "New space");
  const name = field("Space name");
  expect(name.value).toBe("Notes");
  expect(document.activeElement).toBe(name);
  fireEvent.keyDown(name, { key: "Escape" });
  expect(screen.queryByRole("textbox", { name: "Space name" })).toBeNull();

  await choose("New", "New space");
  type("Space name", "   ");
  fireEvent.blur(field("Space name"));
  await flushAsyncWork();
  expect(spaces.create).not.toHaveBeenCalled();

  await choose("New", "New space");
  type("Space name", " Errands ");
  fireEvent.keyDown(field("Space name"), { key: "Enter" });
  await flushAsyncWork();

  expect(spaces.create).toHaveBeenCalledWith({ name: "Errands" });
  expect(folderOption("Errands").selected).toBe(true);
  expect(document.activeElement).toBe(folder());
  expect(selectedSpace()).toBe("Errands");
  expect(onCount).toHaveBeenLastCalledWith(3);
  // A space just made has nothing in it.
  expect(screen.getByText("This folder is empty.")).toBeTruthy();
});

// Space options

test("Rename space edits the selected folder in place; Escape keeps the name, a refusal puts it back", async () => {
  await renderView();
  chooseSpace("Recipes");

  await choose("Space options", "Rename space");
  expect(field("Space name").value).toBe("Recipes");
  expect(document.activeElement).toBe(field("Space name"));
  fireEvent.keyDown(field("Space name"), { key: "Escape" });
  expect(selectedSpace()).toBe("Recipes");

  await choose("Space options", "Rename space");
  type("Space name", " Kitchen ");
  fireEvent.keyDown(field("Space name"), { key: "Enter" });
  await flushAsyncWork();
  expect(spaces.rename).toHaveBeenCalledOnce();
  expect(spaces.rename).toHaveBeenCalledWith({ ...LOCATION, name: "Kitchen" });
  expect(selectedSpace()).toBe("Kitchen");
  expect(folderOption("Kitchen")).toBeTruthy();
  expect(
    within(screen.getByRole("navigation", { name: "Folder breadcrumb" })).getByText("Kitchen"),
  ).toBeTruthy();

  spaces.rename.mockRejectedValueOnce(new Error("Offline test failure"));
  await choose("Space options", "Rename space");
  type("Space name", "Pantry");
  fireEvent.blur(field("Space name"));
  await flushAsyncWork();
  expect(selectedSpace()).toBe("Kitchen");
  expect(screen.getByRole("alert").textContent).toBe("Something went wrong.");
});

test("Delete space asks first, then shows All without it", async () => {
  const { onCount } = await renderView();
  chooseSpace("Recipes");

  await choose("Space options", "Delete space");
  const dialog = screen.getByRole("dialog", { name: "Delete this space and all its pages?" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(spaces.delete).not.toHaveBeenCalled();

  await choose("Space options", "Delete space");
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete" }));
  await flushAsyncWork();

  expect(spaces.delete).toHaveBeenCalledWith(LOCATION);
  expect(selectedSpace()).toBe("All");
  expect([...folder().options].some((option) => option.label.startsWith("Recipes ("))).toBe(false);
  expect(spaceCards()).toEqual(["Trips"]);
  expect(onCount).toHaveBeenLastCalledWith(1);
  expect(document.activeElement).toBe(folder());
});

test("deleting the current space closes its dirty document and cancels the pending autosave", async () => {
  vi.useFakeTimers();
  await renderView();
  chooseSpace("Recipes");
  await openRow("Soup");
  type("Page", "This draft belongs only to the deleted collection.");
  await choose("Space options", "Delete space");
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete" }));
  await flushAsyncWork();
  expect(spaces.delete).toHaveBeenCalledExactlyOnceWith(LOCATION);
  expect(screen.queryByRole("region", { name: "Document" })).toBeNull();
  expect(selectedSpace()).toBe("All");
  expect(spaceCards()).toEqual(["Trips"]);
  await advance(AUTOSAVE_DELAY_MS * 2);
  expect(pages.update).not.toHaveBeenCalled();
  expect(spaceCards()).toEqual(["Trips"]);
});

test("a delayed autosave response cannot restore a page from a deleted collection", async () => {
  vi.useFakeTimers();
  await renderView();
  chooseSpace("Recipes");
  await openRow("Soup");
  let resolveSave: ((value: { page: Page }) => void) | undefined;
  pages.update.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolveSave = resolve;
      }),
  );
  type("Page", "Saved just before collection deletion.");
  fireEvent.blur(field("Page"));
  await flushAsyncWork();
  expect(pages.update).toHaveBeenCalledOnce();
  await choose("Space options", "Delete space");
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete" }));
  await flushAsyncWork();
  resolveSave?.({
    page: { ...stored(SOUP.id), revision: 4, body: "Saved just before collection deletion." },
  });
  await flushAsyncWork();
  expect(spaces.delete).toHaveBeenCalledExactlyOnceWith(LOCATION);
  expect(screen.queryByRole("region", { name: "Document" })).toBeNull();
  expect(spaceCards()).toEqual(["Trips"]);
  expect(screen.queryByRole("button", { name: "Soup" })).toBeNull();
  await advance(AUTOSAVE_DELAY_MS * 2);
  expect(pages.update).toHaveBeenCalledOnce();
});

// Search

test("search runs after a pause, lists matches, and Escape brings the library back", async () => {
  vi.useFakeTimers();
  await renderView();
  expect(searchBox().maxLength).toBe(PAGE_SEARCH_QUERY_MAX_LENGTH);
  pages.search.mockResolvedValueOnce({ pages: [STOCK, SOUP] });

  fireEvent.input(searchBox(), { target: { value: " soup " } });
  await advance(SEARCH_DELAY_MS - 1);
  expect(pages.search).not.toHaveBeenCalled();
  await advance(1);
  expect(pages.search).toHaveBeenCalledWith({ query: "soup" });
  expect(rows()).toEqual(["Soup", "Stock"]);
  // Templates step aside while searching.
  expect(screen.queryByRole("heading", { name: "Start with a template" })).toBeNull();

  // Choosing another Space clears global search and shows only that Space.
  chooseSpace("Trips");
  expect(searchBox().value).toBe("");
  expect(rows()).toEqual(["Map"]);
  chooseSpace("All");

  fireEvent.input(searchBox(), { target: { value: "zzz" } });
  await advance(SEARCH_DELAY_MS);
  expect(screen.getByText("No pages match.")).toBeTruthy();

  fireEvent.keyDown(searchBox(), { key: "Escape" });
  expect(searchBox().value).toBe("");
  expect(spaceCards()).toHaveLength(2);
  expect(screen.queryByRole("heading", { name: "Start with a template" })).toBeNull();
  expect(pages.search).toHaveBeenCalledTimes(2);
});

test("a late search answer never replaces a newer one, and a failed search says so", async () => {
  vi.useFakeTimers();
  await renderView();
  const held: Array<(value: { pages: PageSummary[] }) => void> = [];
  pages.search.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        held.push(resolve);
      }),
  );
  pages.search.mockResolvedValueOnce({ pages: [MAP] });

  fireEvent.input(searchBox(), { target: { value: "s" } });
  await advance(SEARCH_DELAY_MS);
  fireEvent.input(searchBox(), { target: { value: "map" } });
  await advance(SEARCH_DELAY_MS);
  expect(rows()).toEqual(["Map"]);
  held[0]?.({ pages: [SOUP] });
  await flushAsyncWork();
  expect(rows()).toEqual(["Map"]);

  pages.search.mockRejectedValueOnce(new Error("Offline test failure"));
  fireEvent.input(searchBox(), { target: { value: "bread" } });
  await advance(SEARCH_DELAY_MS);
  expect(screen.getByRole("alert").textContent).toContain("Couldn’t search pages.");
  pages.search.mockResolvedValueOnce({ pages: [BREAD] });
  fireEvent.click(within(screen.getByRole("alert")).getByRole("button", { name: "Try again" }));
  await flushAsyncWork();
  expect(pages.search).toHaveBeenLastCalledWith({ query: "bread" });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(rows()).toEqual(["Bread"]);
});

test("folder browsing reads no bodies, and Preview folder saves its draft before navigating up", async () => {
  vi.useFakeTimers();
  await renderView();
  chooseSpace("Recipes");
  fireEvent.click(screen.getByRole("button", { name: "Open folder Soup" }));
  expect(rows()).toEqual(["Stock"]);
  expect(pages.get).not.toHaveBeenCalled();
  const navigation = within(screen.getByRole("navigation", { name: "Folder breadcrumb" }));
  expect(navigation.getByText("Soup").getAttribute("aria-current")).toBe("page");
  fireEvent.click(screen.getByRole("button", { name: "Preview folder" }));
  await flushAsyncWork();
  expect(field("Page title").value).toBe("Soup");
  expect(screen.getByRole("button", { name: "Preview" }).getAttribute("aria-pressed")).toBe("true");
  expect(rows()).toEqual(["Stock"]);
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  type("Page", "Folder introduction, kept while navigating.");
  fireEvent.click(navigation.getByRole("button", { name: "Recipes" }));
  await flushAsyncWork();
  expect(rows()).toEqual(["Soup", "Bread"]);
  expect(screen.queryByRole("region", { name: "Document" })).toBeNull();
  expect(pages.get).toHaveBeenCalledExactlyOnceWith({ ...LOCATION, pageId: SOUP.id });
  expect(pages.update).toHaveBeenCalledExactlyOnceWith({
    ...LOCATION,
    pageId: SOUP.id,
    revision: SOUP.revision,
    body: "Folder introduction, kept while navigating.",
  });
});

test("folder title search includes descendants only, while All spaces also reads body matches", async () => {
  vi.useFakeTimers();
  const duplicate = { ...MAP, title: "Stock" };
  pages.all.mockResolvedValue({
    pages: [...PAGES.filter((page) => page.id !== MAP.id), duplicate],
  });
  pages.get.mockImplementation(async ({ pageId }) => ({
    page: { ...(pageId === MAP.id ? duplicate : stored(pageId)), body: "Fictional body" },
  }));
  await renderView();
  chooseSpace("Recipes");
  fireEvent.click(screen.getByRole("button", { name: "Open folder Soup" }));
  fireEvent.input(searchBox(), { target: { value: "stock" } });
  await advance(SEARCH_DELAY_MS);
  expect(rows()).toEqual(["Stock"]);
  expect(pages.search).not.toHaveBeenCalled();
  fireEvent.click(pageButton("Stock"));
  await flushAsyncWork();
  expect(pages.get).toHaveBeenLastCalledWith({ ...LOCATION, pageId: STOCK.id });
  await back();
  pages.search.mockResolvedValueOnce({ pages: [duplicate] });
  globalSearch();
  await advance(SEARCH_DELAY_MS);
  expect(pages.search).toHaveBeenCalledExactlyOnceWith({ query: "stock" });
  expect(rows()).toEqual(["Stock", "Stock"]);
  // Equal titles from different Spaces remain separate records and open by their own IDs.
  const foreign = table()
    .getAllByRole("row")
    .find((row) => within(row).queryByRole("cell", { name: "Trips" }));
  expect(foreign).toBeTruthy();
  fireEvent.click(within(foreign as HTMLElement).getByRole("button", { name: "Stock" }));
  await flushAsyncWork();
  expect(pages.get).toHaveBeenLastCalledWith({ spaceId: OTHER_SPACE.id, pageId: MAP.id });
});

test("a previous global response cannot flash during the next query's debounce", async () => {
  vi.useFakeTimers();
  let complete: ((value: { pages: PageSummary[] }) => void) | undefined;
  pages.search.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        complete = resolve;
      }),
  );
  await renderView();
  fireEvent.input(searchBox(), { target: { value: "soup" } });
  await advance(SEARCH_DELAY_MS);
  fireEvent.input(searchBox(), { target: { value: "bread" } });
  complete?.({ pages: [STOCK] });
  await flushAsyncWork();
  expect(screen.queryByRole("button", { name: "Stock" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Open folder Soup" })).toBeNull();
  expect(pages.search).toHaveBeenCalledTimes(1);
  pages.search.mockResolvedValueOnce({ pages: [] });
  await advance(SEARCH_DELAY_MS);
  // Even an empty body search keeps an exact title match from the summary index.
  expect(rows()).toEqual(["Bread"]);
  expect(pages.search).toHaveBeenLastCalledWith({ query: "bread" });
});

test("pagination bounds mounted rows and resets when sorting, filtering or searching", async () => {
  vi.useFakeTimers();
  const many = Array.from({ length: 30 }, (_, index) =>
    summary(`many-${index}`, `Note ${index + 1}`, null, index, {
      updatedBy: index % 2 === 0 ? "owner" : "bot",
      updatedAt: ago(index * HOUR),
    }),
  );
  pages.all.mockResolvedValue({ pages: many });
  spaces.list.mockResolvedValue({ spaces: [{ ...SPACE, pageCount: 30 }] });
  await renderView();
  chooseSpace("Recipes");
  const pagination = () => within(screen.getByRole("navigation", { name: "Library pages" }));
  expect(rows()).toHaveLength(24);
  expect(rows()[0]).toBe("Note 1");
  expect(pagination().getByText("1–24 of 30")).toBeTruthy();
  expect(pagination().getByRole<HTMLButtonElement>("button", { name: "Previous" }).disabled).toBe(
    true,
  );
  fireEvent.click(pagination().getByRole("button", { name: "Next" }));
  expect(rows()).toEqual(["Note 25", "Note 26", "Note 27", "Note 28", "Note 29", "Note 30"]);
  expect(pagination().getByRole<HTMLButtonElement>("button", { name: "Next" }).disabled).toBe(true);
  fireEvent.change(screen.getByRole("combobox", { name: "Sort items" }), {
    target: { value: "name" },
  });
  expect(rows()).toHaveLength(24);
  expect(rows()[0]).toBe("Note 1");
  fireEvent.click(pagination().getByRole("button", { name: "Next" }));
  editFilter("bot");
  expect(rows()).toHaveLength(15);
  expect(rows()[0]).toBe("Note 2");
  expect(screen.queryByRole("navigation", { name: "Library pages" })).toBeNull();
  editFilter("anyone");
  fireEvent.click(pagination().getByRole("button", { name: "Next" }));
  fireEvent.input(searchBox(), { target: { value: "Note 1" } });
  await advance(SEARCH_DELAY_MS);
  expect(rows()).toEqual([
    "Note 1",
    "Note 10",
    "Note 11",
    "Note 12",
    "Note 13",
    "Note 14",
    "Note 15",
    "Note 16",
    "Note 17",
    "Note 18",
    "Note 19",
  ]);
  expect(pages.search).not.toHaveBeenCalled();
  expect(pages.get).not.toHaveBeenCalled();
});

// The page view

test("each gallery document opens as formatted Preview and explicit Edit keeps the same pane", async () => {
  localStorage.removeItem(LAYOUT_KEY);
  const body = "## Audience\n\nBuilt for **small teams**.";
  pages.get.mockImplementation(async ({ pageId }) => ({
    page: pageId === SOUP.id ? { ...stored(pageId), body } : stored(pageId),
  }));
  await renderView();
  chooseSpace("Recipes");
  const card = pageButton("Soup");
  fireEvent.click(card);
  await flushAsyncWork();
  const pane = screen.getByRole("region", { name: "Document" });
  const title = field("Page title");
  expect(screen.getByRole("button", { name: "Preview" }).getAttribute("aria-pressed")).toBe("true");
  expect(screen.queryByRole("textbox", { name: "Page" })).toBeNull();
  expect(within(pane).getByRole("heading", { name: "Audience" })).toBeTruthy();
  expect(within(pane).getByText("small teams").tagName).toBe("STRONG");
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  expect(screen.getByRole("region", { name: "Document" })).toBe(pane);
  expect(field("Page title")).toBe(title);
  expect(pageButton("Soup")).toBe(card);
  expect(field("Page").value).toBe(body);
  expect(pages.get).toHaveBeenCalledExactlyOnceWith({ ...LOCATION, pageId: SOUP.id });
  expect(pages.update).not.toHaveBeenCalled();

  // Choosing Edit is local to the open document; the next one opens ready to read.
  await back();
  fireEvent.click(screen.getByRole("button", { name: "Bread" }));
  await flushAsyncWork();
  expect(screen.getByRole("button", { name: "Preview" }).getAttribute("aria-pressed")).toBe("true");
  expect(screen.queryByRole("textbox", { name: "Page" })).toBeNull();
  expect(
    within(screen.getByRole("region", { name: "Document" })).getByText("Bread notes"),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  expect(field("Page").value).toBe("Bread notes");
});

test("changing and closing documents preserves the mounted library, search and selected collection", async () => {
  vi.useFakeTimers();
  await renderView();
  chooseSpace("Recipes");
  globalSearch();
  pages.search.mockResolvedValue({ pages: [SOUP, BREAD] });
  const search = searchBox();
  fireEvent.input(search, { target: { value: "sample notes" } });
  await advance(SEARCH_DELAY_MS);
  const library = screen.getByRole("table");
  await openRow("Soup");
  const pane = screen.getByRole("region", { name: "Document" });
  expect(screen.getByRole("table")).toBe(library);
  expect(searchBox()).toBe(search);
  type("Page", "Keep these edits while selecting another result.");
  await openRow("Bread");
  expect(screen.getByRole("region", { name: "Document" })).toBe(pane);
  expect(field("Page title").value).toBe("Bread");
  expect(pages.update).toHaveBeenCalledExactlyOnceWith({
    ...LOCATION,
    pageId: SOUP.id,
    revision: SOUP.revision,
    body: "Keep these edits while selecting another result.",
  });
  await back();
  expect(screen.queryByRole("region", { name: "Document" })).toBeNull();
  expect(screen.getByRole("table")).toBe(library);
  expect(searchBox()).toBe(search);
  expect(search.value).toBe("sample notes");
  expect(selectedSpace()).toBe("Recipes");
  expect(rows()).toEqual(["Soup", "Bread"]);
  expect(pages.search).toHaveBeenCalledExactlyOnceWith({ query: "sample notes" });
  expect(document.activeElement).toBe(table().getByRole("button", { name: "Bread" }));
});

test("expanding and collapsing a document preserves its editor, unsaved draft and revision", async () => {
  vi.useFakeTimers();
  await renderView();
  await openRow("Soup");
  const pane = screen.getByRole("region", { name: "Document" });
  const editor = field("Page");
  type("Page", "A draft that spans both pane sizes.");
  fireEvent.click(screen.getByRole("button", { name: "Expand document" }));
  expect(field("Page")).toBe(editor);
  expect(editor.value).toBe("A draft that spans both pane sizes.");
  expect(screen.getByRole("region", { name: "Document" })).toBe(pane);
  fireEvent.click(screen.getByRole("button", { name: "Collapse document" }));
  expect(field("Page")).toBe(editor);
  expect(screen.getByRole("button", { name: "Expand document" })).toBeTruthy();
  expect(pages.get).toHaveBeenCalledExactlyOnceWith({ ...LOCATION, pageId: SOUP.id });
  await advance(AUTOSAVE_DELAY_MS);
  expect(pages.update).toHaveBeenCalledExactlyOnceWith({
    ...LOCATION,
    pageId: SOUP.id,
    revision: SOUP.revision,
    body: "A draft that spans both pane sizes.",
  });
});

test("a failed save while closing a document is restored after another selection", async () => {
  vi.useFakeTimers();
  await renderView();
  await openRow("Soup");
  pages.update.mockRejectedValueOnce(new Error("Offline test failure"));
  type("Page", "Unsaved text survives closing.");
  await back();
  expect(pages.update).toHaveBeenCalledOnce();
  await openRow("Bread");
  expect(field("Page").value).toBe("Bread notes");
  fireEvent.click(pageButton("Soup"));
  await flushAsyncWork();
  expect(screen.getByRole("button", { name: "Preview" }).getAttribute("aria-pressed")).toBe("true");
  expect(screen.queryByRole("textbox", { name: "Page" })).toBeNull();
  expect(
    within(screen.getByRole("region", { name: "Document" })).getByText(
      "Unsaved text survives closing.",
    ),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  expect(field("Page").value).toBe("Unsaved text survives closing.");
  await advance(AUTOSAVE_DELAY_MS);
  expect(pages.update).toHaveBeenCalledTimes(2);
  expect(pages.update).toHaveBeenLastCalledWith({
    ...LOCATION,
    pageId: SOUP.id,
    revision: SOUP.revision,
    body: "Unsaved text survives closing.",
  });
  expect(screen.getByRole("status").textContent).toBe("Saved");
});

test("a conflicted draft survives expand, close and reopen until the owner chooses a revision", async () => {
  vi.useFakeTimers();
  await renderView();
  await openRow("Soup");
  const theirs: Page = {
    ...stored(SOUP.id),
    revision: 4,
    body: "The bot's newer notes",
    updatedBy: "bot",
  };
  pages.update.mockRejectedValueOnce(new ORPCError("CONFLICT", { status: 409 }));
  pages.get.mockImplementation(async ({ pageId }) => ({
    page: pageId === SOUP.id ? theirs : stored(pageId),
  }));
  type("Page", "My unresolved draft.");
  await advance(AUTOSAVE_DELAY_MS);
  const editor = field("Page");
  expect(screen.getByRole("alert").textContent).toContain("A bot changed this page.");
  fireEvent.click(screen.getByRole("button", { name: "Expand document" }));
  fireEvent.click(screen.getByRole("button", { name: "Collapse document" }));
  expect(field("Page")).toBe(editor);
  await back();
  await openRow("Bread");
  await openRow("Soup");
  expect(field("Page").value).toBe("My unresolved draft.");
  expect(screen.getByRole("alert").textContent).toContain("A bot changed this page.");
  await advance(AUTOSAVE_DELAY_MS * 2);
  expect(pages.update).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole("button", { name: "Keep mine" }));
  await flushAsyncWork();
  expect(pages.update).toHaveBeenLastCalledWith({
    ...LOCATION,
    pageId: SOUP.id,
    revision: 4,
    body: "My unresolved draft.",
  });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(field("Page").value).toBe("My unresolved draft.");
});

test("a page opens beside the mounted library, with a breadcrumb and its subpages", async () => {
  await renderView();
  chooseSpace("Recipes");

  const library = screen.getByRole("table");
  await openRow("Soup");
  expect(pages.get).toHaveBeenCalledWith({ ...LOCATION, pageId: SOUP.id });
  expect(screen.getByRole("table")).toBe(library);
  expect(screen.getByRole("region", { name: "Document" })).toBeTruthy();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Back to pages" }));
  expect(
    crumbs()
      .getAllByRole("listitem")
      .map((item) => item.textContent),
  ).toEqual(["All", "Recipes", "Soup"]);
  expect(crumbs().getByText("Soup").getAttribute("aria-current")).toBe("page");
  expect(field("Page title").value).toBe("Soup");
  expect(field("Page").value).toBe("Soup notes");
  expect(subpages().getByRole("button", { name: "Stock" })).toBeTruthy();

  fireEvent.click(subpages().getByRole("button", { name: "Stock" }));
  await flushAsyncWork();
  expect(
    crumbs()
      .getAllByRole("listitem")
      .map((item) => item.textContent),
  ).toEqual(["All", "Recipes", "Soup", "Stock"]);
  expect(screen.getByRole("button", { name: "Preview" }).getAttribute("aria-pressed")).toBe("true");
  expect(
    within(screen.getByRole("region", { name: "Document" })).getByText("Stock notes"),
  ).toBeTruthy();
  expect(subpages().queryAllByRole("listitem")).toHaveLength(0);

  fireEvent.click(crumbs().getByRole("button", { name: "Soup" }));
  await flushAsyncWork();
  expect(field("Page title").value).toBe("Soup");
  expect(screen.getByRole("button", { name: "Preview" }).getAttribute("aria-pressed")).toBe("true");

  // The space's crumb goes back to the library on that space.
  fireEvent.click(crumbs().getByRole("button", { name: "Recipes" }));
  await flushAsyncWork();
  expect(selectedSpace()).toBe("Recipes");
  expect(rows()).toEqual(["Soup", "Bread"]);
});

test("Back to pages returns to its selected folder, focus on the page's row", async () => {
  await renderView();
  chooseSpace("Recipes");

  await openRow("Bread");
  await back();

  expect(selectedSpace()).toBe("Recipes");
  expect(document.activeElement).toBe(table().getByRole("button", { name: "Bread" }));

  await openRow("Soup");
  fireEvent.click(crumbs().getByRole("button", { name: "All" }));
  await flushAsyncWork();
  expect(selectedSpace()).toBe("All");
});

test("the status line says who edited the page last", async () => {
  await renderView();

  await openRow("Bread");
  expect(screen.getByRole("status").textContent).toMatch(/^Edited by a bot · /);
  await back();
  await openRow("Soup");
  expect(screen.getByRole("status").textContent).toMatch(/^Edited by you · /);
});

test("edits autosave after a pause, each save sending the revision it was made on", async () => {
  vi.useFakeTimers();
  await renderView();
  await openRow("Soup");

  type("Page", "Salt first.");
  expect(screen.getByRole("status").textContent).toBe("Saving…");
  await advance(AUTOSAVE_DELAY_MS - 1);
  expect(pages.update).not.toHaveBeenCalled();
  await advance(1);
  expect(pages.update).toHaveBeenCalledWith({
    ...LOCATION,
    pageId: SOUP.id,
    revision: 3,
    body: "Salt first.",
  });
  expect(screen.getByRole("status").textContent).toBe("Saved");

  type("Page", "Salt first. Pepper last.");
  type("Page title", "Soups ");
  expect(crumbs().getByText("Soups").getAttribute("aria-current")).toBe("page");
  await advance(AUTOSAVE_DELAY_MS);
  expect(pages.update).toHaveBeenCalledTimes(2);
  expect(pages.update).toHaveBeenLastCalledWith({
    ...LOCATION,
    pageId: SOUP.id,
    revision: 4,
    title: "Soups",
    body: "Salt first. Pepper last.",
  });
  expect(screen.getByRole("status").textContent).toBe("Saved");

  // The library shows the saved page first, under its new title.
  await back();
  expect(rows()).toEqual(["Soups", "Bread"]);
  expect(cells("Soups")[2]).toBe("now");
});

test("a blank title is never saved and comes back on leaving the field", async () => {
  vi.useFakeTimers();
  await renderView();
  await openRow("Soup");

  type("Page title", "  ");
  fireEvent.blur(field("Page title"));
  await advance(AUTOSAVE_DELAY_MS);

  expect(pages.update).not.toHaveBeenCalled();
  expect(field("Page title").value).toBe("Soup");
});

test("leaving the editor, the page or the view saves at once", async () => {
  vi.useFakeTimers();
  const view = await renderView();
  await openRow("Soup");

  type("Page", "One");
  fireEvent.blur(field("Page"));
  await flushAsyncWork();
  expect(pages.update).toHaveBeenCalledTimes(1);

  type("Page", "Two");
  fireEvent.click(subpages().getByRole("button", { name: "Stock" }));
  await flushAsyncWork();
  expect(pages.update).toHaveBeenCalledTimes(2);
  expect(pages.update).toHaveBeenLastCalledWith(
    expect.objectContaining({ pageId: SOUP.id, revision: 4, body: "Two" }),
  );
  // The save landed before the next page was read.
  const saved = pages.update.mock.invocationCallOrder[1] ?? Number.POSITIVE_INFINITY;
  const read = pages.get.mock.invocationCallOrder.at(-1) ?? 0;
  expect(saved).toBeLessThan(read);
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  expect(field("Page").value).toBe("Stock notes");

  type("Page", "Three");
  await back();
  expect(pages.update).toHaveBeenCalledTimes(3);
  expect(pages.update).toHaveBeenLastCalledWith(
    expect.objectContaining({ pageId: STOCK.id, revision: 1, body: "Three" }),
  );

  await openRow("Bread");
  type("Page", "Four");
  view.unmount();
  await flushAsyncWork();
  expect(pages.update).toHaveBeenCalledTimes(4);
  expect(pages.update).toHaveBeenLastCalledWith(
    expect.objectContaining({ pageId: BREAD.id, revision: 1, body: "Four" }),
  );
});

test("a refused save shows the bot's edit; Keep mine saves on top of it", async () => {
  vi.useFakeTimers();
  await renderView();
  await openRow("Soup");
  const theirs: Page = { ...stored(SOUP.id), revision: 4, body: "Theirs", updatedBy: "bot" };
  pages.update.mockRejectedValueOnce(new ORPCError("CONFLICT", { status: 409 }));
  pages.get.mockResolvedValueOnce({ page: theirs });

  type("Page", "Mine");
  await advance(AUTOSAVE_DELAY_MS);
  const conflict = screen.getByRole("alert");
  expect(conflict.textContent).toContain("A bot changed this page.");
  expect(field("Page").value).toBe("Mine");
  expect(screen.queryByRole("status")).toBeNull();

  // Nothing saves while the conflict is open.
  type("Page", "Mine, and more");
  await advance(AUTOSAVE_DELAY_MS * 2);
  expect(pages.update).toHaveBeenCalledOnce();

  fireEvent.click(within(conflict).getByRole("button", { name: "Keep mine" }));
  await flushAsyncWork();
  expect(pages.update).toHaveBeenLastCalledWith({
    ...LOCATION,
    pageId: SOUP.id,
    revision: 4,
    body: "Mine, and more",
  });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByRole("status").textContent).toBe("Saved");
});

test("Load theirs replaces the owner's text and saves nothing", async () => {
  vi.useFakeTimers();
  await renderView();
  await openRow("Soup");
  const theirs: Page = { ...stored(SOUP.id), revision: 4, body: "Theirs", updatedBy: "bot" };
  pages.update.mockRejectedValueOnce(new ORPCError("CONFLICT", { status: 409 }));
  pages.get.mockResolvedValueOnce({ page: theirs });

  type("Page", "Mine");
  await advance(AUTOSAVE_DELAY_MS);
  fireEvent.click(within(screen.getByRole("alert")).getByRole("button", { name: "Load theirs" }));
  await advance(AUTOSAVE_DELAY_MS);

  expect(field("Page").value).toBe("Theirs");
  expect(pages.update).toHaveBeenCalledOnce();
  expect(screen.getByRole("status").textContent).toMatch(/^Edited by a bot · /);
});

test("an owner revision conflict does not falsely attribute the edit to a bot", async () => {
  vi.useFakeTimers();
  await renderView();
  await openRow("Soup");
  pages.update.mockRejectedValueOnce(new ORPCError("CONFLICT", { status: 409 }));
  pages.get.mockResolvedValueOnce({
    page: {
      ...stored(SOUP.id),
      revision: 4,
      body: "Another workspace session",
      updatedBy: "owner",
    },
  });

  type("Page", "My unsaved draft");
  await advance(AUTOSAVE_DELAY_MS);

  expect(screen.getByRole("alert").textContent).toContain("This page changed elsewhere.");
  expect(screen.queryByText("A bot changed this page.")).toBeNull();
  expect(field("Page").value).toBe("My unsaved draft");
});

test("a save that fails otherwise says so and retries with the next edit", async () => {
  vi.useFakeTimers();
  await renderView();
  await openRow("Soup");
  pages.update.mockRejectedValueOnce(new Error("Offline test failure"));

  type("Page", "Mine");
  await advance(AUTOSAVE_DELAY_MS);
  expect(screen.getByRole("status").textContent).toBe("Something went wrong.");
  type("Page", "Mine again");
  expect(screen.getByRole("status").textContent).toBe("Saving…");
  await advance(AUTOSAVE_DELAY_MS);

  expect(pages.update).toHaveBeenLastCalledWith(
    expect.objectContaining({ revision: 3, body: "Mine again" }),
  );
  expect(screen.getByRole("status").textContent).toBe("Saved");
});

test("Preview renders the page's safe markdown, or says it is empty", async () => {
  await renderView();
  await openRow("Soup");
  const editButton = screen.getByRole("button", { name: "Edit" });
  const previewButton = screen.getByRole("button", { name: "Preview" });
  expect(editButton.getAttribute("aria-pressed")).toBe("true");
  expect(previewButton.getAttribute("aria-pressed")).toBe("false");

  type(
    "Page",
    "# Stock\n\nSalt **first**.\n\n<img src=x onerror=alert(1)> ![cat](https://example.com/c.png)",
  );
  fireEvent.click(previewButton);
  expect(previewButton.getAttribute("aria-pressed")).toBe("true");
  expect(editButton.getAttribute("aria-pressed")).toBe("false");
  expect(screen.queryByRole("textbox", { name: "Page" })).toBeNull();
  expect(screen.getByRole("heading", { level: 2, name: "Stock" })).toBeTruthy();
  expect(screen.getByText("first").tagName).toBe("STRONG");
  expect(document.querySelector("img")).toBeNull();
  expect(screen.getByText(/<img src=x onerror=alert\(1\)> cat/)).toBeTruthy();

  fireEvent.click(editButton);
  type("Page", " \n ");
  fireEvent.click(previewButton);
  expect(screen.getByText("Nothing here yet.")).toBeTruthy();
});

test("Add subpage, from the page's menu or its Subpages, makes an Untitled page under it", async () => {
  await renderView();
  await openRow("Soup");

  await choose("Page options", "Add subpage");
  expect(pages.create).toHaveBeenCalledWith({
    ...LOCATION,
    parentId: SOUP.id,
    title: "Untitled",
  });
  expect(document.activeElement).toBe(field("Page title"));
  expect(
    crumbs()
      .getAllByRole("listitem")
      .map((item) => item.textContent),
  ).toEqual(["All", "Recipes", "Soup", "Untitled"]);

  fireEvent.click(subpages().getByRole("button", { name: "Add subpage" }));
  await flushAsyncWork();
  expect(pages.create).toHaveBeenLastCalledWith({
    ...LOCATION,
    parentId: "test-new-page-1",
    title: "Untitled",
  });

  fireEvent.click(crumbs().getByRole("button", { name: "Soup" }));
  await flushAsyncWork();
  expect(
    subpages()
      .getAllByRole("button")
      .map((button) => button.textContent),
  ).toEqual(["Stock", "Untitled", "Add subpage"]);
});

test("Delete page asks first, then removes it with its subpages and goes back to the library", async () => {
  const { onCount } = await renderView();
  await openRow("Soup");

  await choose("Page options", "Delete page");
  const dialog = screen.getByRole("dialog", { name: "Delete this page and its subpages?" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(pages.delete).not.toHaveBeenCalled();

  await choose("Page options", "Delete page");
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete" }));
  await flushAsyncWork();

  expect(pages.delete).toHaveBeenCalledWith({ ...LOCATION, pageId: SOUP.id });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(rows()).toEqual(["Bread"]);
  expect(onCount).toHaveBeenLastCalledWith(2);
});

test("deleting a subpage opens its parent", async () => {
  await renderView();
  await openRow("Stock");

  await choose("Page options", "Delete page");
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete" }));
  await flushAsyncWork();

  expect(field("Page title").value).toBe("Soup");
  expect(subpages().queryByRole("button", { name: "Stock" })).toBeNull();
});

test("a failed delete keeps the page and says so", async () => {
  await renderView();
  await openRow("Soup");
  pages.delete.mockRejectedValueOnce(new Error("Offline test failure"));

  await choose("Page options", "Delete page");
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete" }));
  await flushAsyncWork();

  expect(screen.getByRole("status").textContent).toBe("Something went wrong.");
  expect(field("Page title").value).toBe("Soup");
});

test("a page that fails to load offers Try again", async () => {
  await renderView();
  pages.get.mockRejectedValueOnce(new Error("Offline test failure"));

  await openRow("Soup");
  const failure = screen.getByRole("alert");
  expect(failure.textContent).toContain("Couldn’t load this page.");
  expect(screen.queryByRole("button", { name: "Page options" })).toBeNull();
  fireEvent.click(within(failure).getByRole("button", { name: "Try again" }));
  await flushAsyncWork();

  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  expect(field("Page").value).toBe("Soup notes");
});

// Limits

test("a write the server caps reads as that limit", async () => {
  await renderView();
  chooseSpace("Recipes");

  spaces.create.mockRejectedValueOnce(limitReached("spaces"));
  await choose("New", "New space");
  fireEvent.keyDown(field("Space name"), { key: "Enter" });
  await flushAsyncWork();
  expect(screen.getByRole("status").textContent).toBe("This workspace has 20 spaces.");

  pages.create.mockRejectedValueOnce(limitReached("pages"));
  fireEvent.click(screen.getByRole("button", { name: "Start with a template" }));
  fireEvent.click(screen.getByRole("button", { name: "Weekly update" }));
  await flushAsyncWork();
  expect(screen.queryByText("This workspace has 20 spaces.")).toBeNull();
  expect(screen.getByRole("status").textContent).toBe("This space is full.");

  await openRow("Soup");
  pages.create.mockRejectedValueOnce(limitReached("depth"));
  fireEvent.click(subpages().getByRole("button", { name: "Add subpage" }));
  await flushAsyncWork();
  expect(subpages().getByText("Pages nest 4 deep.")).toBeTruthy();

  pages.create.mockRejectedValueOnce(new Error("Offline test failure"));
  await choose("Page options", "Add subpage");
  expect(subpages().getByRole("alert").textContent).toBe("Something went wrong.");
});

test("caps already reached are told without asking the server", async () => {
  const full = Array.from({ length: 20 }, (_, index) => ({
    ...SPACE,
    id: `test-space-${index}`,
    name: `Space ${index}`,
    pageCount: index === 1 ? 200 : 0,
  }));
  spaces.list.mockResolvedValue({ spaces: full });
  pages.all.mockResolvedValue({ pages: [] });
  await renderView();

  await choose("New", "New space");
  expect(screen.getByText("This workspace has 20 spaces.")).toBeTruthy();
  expect(screen.queryByRole("textbox", { name: "Space name" })).toBeNull();
  chooseSpace("Space 1");
  await choose("New", "New page");
  expect(screen.getByText("This space is full.")).toBeTruthy();
  expect(spaces.create).not.toHaveBeenCalled();
  expect(pages.create).not.toHaveBeenCalled();
});

test("a page four deep takes no subpage", async () => {
  const chain = [
    summary("test-1", "One", null, 0),
    summary("test-2", "Two", "test-1", 0),
    summary("test-3", "Three", "test-2", 0),
    summary("test-4", "Four", "test-3", 0),
  ];
  pages.all.mockResolvedValue({ pages: chain });
  pages.get.mockImplementation(async ({ pageId }) => ({
    page: { ...(chain.find((page) => page.id === pageId) ?? SOUP), body: "" },
  }));
  await renderView();

  chooseSpace("Recipes");
  for (const title of ["One", "Two", "Three"])
    fireEvent.click(screen.getByRole("button", { name: `Open folder ${title}` }));
  await openRow("Four");
  expect(
    crumbs()
      .getAllByRole("listitem")
      .map((item) => item.textContent),
  ).toEqual(["All", "Recipes", "One", "Two", "Three", "Four"]);
  await choose("Page options", "Add subpage");

  expect(subpages().getByText("Pages nest 4 deep.")).toBeTruthy();
  expect(pages.create).not.toHaveBeenCalled();
});

// Workspace changes from any bot

test("a workspace change refetches the library and the open page", async () => {
  const { onCount, rerender } = await renderView();
  await openRow("Soup");
  const botCopy: Page = { ...stored(SOUP.id), revision: 4, body: "Bot notes", updatedBy: "bot" };
  const third: Space = { ...SPACE, id: "test-third-space", name: "Garden", pageCount: 0 };
  spaces.list.mockResolvedValue({ spaces: [SPACE, OTHER_SPACE, third] });
  pages.get.mockResolvedValue({ page: botCopy });

  await rerender(0);
  expect(spaces.list).toHaveBeenCalledOnce();
  await rerender(1);

  expect(spaces.list).toHaveBeenCalledTimes(2);
  expect(pages.all).toHaveBeenCalledTimes(2);
  expect(pages.get).toHaveBeenCalledTimes(2);
  expect(field("Page").value).toBe("Bot notes");
  expect(screen.getByRole("status").textContent).toMatch(/^Edited by a bot · /);
  expect(onCount).toHaveBeenLastCalledWith(3);
  await back();
  expect(folderOption("Garden")).toBeTruthy();
});

test("a workspace change runs the open search again", async () => {
  vi.useFakeTimers();
  const { rerender } = await renderView();
  pages.search.mockResolvedValue({ pages: [SOUP] });
  fireEvent.input(searchBox(), { target: { value: "soup" } });
  await advance(SEARCH_DELAY_MS);
  expect(rows()).toEqual(["Soup"]);

  pages.search.mockResolvedValue({ pages: [SOUP, BREAD] });
  await rerender(1);

  expect(pages.search).toHaveBeenCalledTimes(2);
  expect(rows()).toEqual(["Soup", "Bread"]);
});

test("a workspace change never replaces unsaved text: the conflict shows instead", async () => {
  vi.useFakeTimers();
  const { rerender } = await renderView();
  await openRow("Soup");
  type("Page", "Mine");
  pages.get.mockResolvedValue({
    page: { ...stored(SOUP.id), revision: 4, body: "Bot notes", updatedBy: "bot" },
  });

  await rerender(1);
  await advance(AUTOSAVE_DELAY_MS);

  expect(screen.getByRole("alert").textContent).toContain("A bot changed this page.");
  expect(field("Page").value).toBe("Mine");
  expect(pages.update).not.toHaveBeenCalled();
});

test("a page or space the bot deleted closes to the library", async () => {
  const { rerender } = await renderView();
  await openRow("Soup");
  pages.all.mockResolvedValue({ pages: [BREAD, MAP] });
  pages.get.mockRejectedValue(new ORPCError("NOT_FOUND", { status: 404 }));

  await rerender(1);
  expect(screen.queryByRole("textbox", { name: "Page" })).toBeNull();
  expect(rows()).toEqual(["Bread"]);

  pages.get.mockImplementation(async ({ pageId }) => ({ page: stored(pageId) }));
  await openRow("Map");
  spaces.list.mockResolvedValue({ spaces: [SPACE] });
  pages.all.mockResolvedValue({ pages: [BREAD] });
  await rerender(2);
  expect(screen.queryByRole("textbox", { name: "Page" })).toBeNull();
  expect([...folder().options].some((option) => option.label.startsWith("Trips ("))).toBe(false);
  expect(spaceCards()).toEqual(["Recipes"]);
});

test.each(["page", "space"] as const)(
  "an expanded document removed by an external %s deletion restores the mounted library",
  async (deleted) => {
    const { rerender } = await renderView();
    chooseSpace("Recipes");
    const library = document.querySelector(".spaces-library");
    await openRow("Soup");
    fireEvent.click(screen.getByRole("button", { name: "Expand document" }));
    const layout = library?.closest(".spaces-layout");
    expect(layout?.hasAttribute("data-expanded")).toBe(true);
    if (deleted === "space") {
      spaces.list.mockResolvedValue({ spaces: [OTHER_SPACE] });
      pages.all.mockResolvedValue({ pages: [MAP] });
    } else {
      pages.all.mockResolvedValue({ pages: [BREAD, MAP] });
      pages.get.mockRejectedValueOnce(new ORPCError("NOT_FOUND", { status: 404 }));
    }
    await rerender(1);
    expect(screen.queryByRole("region", { name: "Document" })).toBeNull();
    expect(document.querySelector(".spaces-library")).toBe(library);
    expect(layout?.hasAttribute("data-expanded")).toBe(false);
    expect(layout?.hasAttribute("data-open")).toBe(false);
    if (deleted === "space") expect(spaceCards()).toEqual(["Trips"]);
    else expect(rows()).toEqual(["Bread"]);
  },
);

test("the folder keeps showing the chosen space when a refresh reorders or drops spaces", async () => {
  const { rerender } = await renderView();
  chooseSpace("Trips");
  expect(rows()).toEqual(["Map"]);

  // A bot made a space that sorts first: the options shift by one position.
  const alpha: Space = { ...SPACE, id: "test-alpha-space", name: "Alpha", pageCount: 0 };
  spaces.list.mockResolvedValue({ spaces: [alpha, SPACE, OTHER_SPACE] });
  await rerender(1);
  expect([...folder().options].map((option) => option.label)).toEqual([
    "All spaces (3)",
    "Alpha (0)",
    "Recipes (3)",
    "Trips (1)",
  ]);
  expect(folder().value).toBe(OTHER_SPACE.id);
  expect(selectedSpace()).toBe("Trips");
  expect(folderOption("All").selected).toBe(false);
  expect(rows()).toEqual(["Map"]);

  // Another window deleted the space before it: the chosen one moves up.
  spaces.list.mockResolvedValue({ spaces: [OTHER_SPACE] });
  await rerender(2);
  expect([...folder().options].map((option) => option.label)).toEqual([
    "All spaces (1)",
    "Trips (1)",
  ]);
  expect(folder().value).toBe(OTHER_SPACE.id);
  expect(selectedSpace()).toBe("Trips");
  expect(rows()).toEqual(["Map"]);

  // The chosen space itself went: the folder falls back to All.
  spaces.list.mockResolvedValue({ spaces: [SPACE] });
  await rerender(3);
  expect(folder().value).toBe("");
  expect(selectedSpace()).toBe("All");
  expect(spaceCards()).toEqual(["Recipes"]);
});

// A CMO's product Space

const CMO_SPACE: Space = {
  ...SPACE,
  id: "test-cmo-space",
  name: "Example Co · Marketing",
  pageCount: 0,
};

/** A product Space as the API lists it: sections and fixed pages carry their role. */
function cmoPages(extra: PageSummary[] = []): PageSummary[] {
  const at = (
    id: string,
    title: string,
    parentId: string | null,
    position: number,
    role?: string,
  ) =>
    summary(id, title, parentId, position, {
      spaceId: CMO_SPACE.id,
      updatedBy: "bot",
      ...(role ? { role: role as PageSummary["role"] } : {}),
    });
  return [
    at("cmo-strategy", "Strategy", null, 0, "strategy"),
    at("cmo-channels", "Channels", null, 1, "channels"),
    at("cmo-content", "Content", null, 2, "content"),
    at("cmo-measure", "Measure", null, 3, "measure"),
    at("cmo-brief", "Product brief", "cmo-strategy", 0, "brief"),
    at("cmo-voice", "Voice", "cmo-strategy", 1, "voice"),
    at("cmo-campaign", "Campaign", "cmo-strategy", 2, "campaign"),
    at("cmo-competitors", "Competitors", "cmo-strategy", 3, "competitors"),
    at("cmo-search", "Search", "cmo-channels", 0, "search"),
    at("cmo-geo", "AI visibility", "cmo-channels", 1, "geo"),
    at("cmo-communities", "Communities", "cmo-channels", 2, "communities"),
    at("cmo-social", "Social", "cmo-channels", 3, "social"),
    at("cmo-creators", "Creators", "cmo-channels", 4, "creators"),
    at("cmo-media", "Media", "cmo-content", 0, "media"),
    at("cmo-fixes", "Fixes", "cmo-content", 1, "fixes"),
    at("cmo-results", "Results", "cmo-measure", 0, "results"),
    at("cmo-site", "Site snapshot", "cmo-measure", 1, "site"),
    at("cmo-experiments", "Experiments", "cmo-measure", 2, "experiments"),
    at("cmo-article", "Articles/Example guide", "cmo-media", 0),
    at("cmo-part", "Example part", "cmo-article", 0),
    ...extra,
  ];
}

async function renderCmo(pages: PageSummary[] = cmoPages()) {
  const space = { ...CMO_SPACE, pageCount: pages.length };
  spaces.list.mockResolvedValue({ spaces: [SPACE, space] });
  const listed = [...PAGES, ...pages];
  pagesRpc.all.mockResolvedValue({ pages: listed });
  pagesRpc.get.mockImplementation(async ({ pageId }: { pageId: string }) => {
    const found = listed.find((entry) => entry.id === pageId) ?? SOUP;
    return { page: { ...found, body: `${found.title} notes` } };
  });
  const view = await renderView();
  chooseSpace("Example Co · Marketing");
  await flushAsyncWork();
  return view;
}

/** Follow folders to a CMO page, then preview that page's own document. */
async function openCmoPage(title: string) {
  chooseSpace("Example Co · Marketing");
  const listed = cmoPages();
  const page = listed.find((page) => page.title === title);
  const parents: PageSummary[] = [];
  let parentId = page?.parentId;
  while (parentId) {
    const parent = listed.find((page) => page.id === parentId);
    if (!parent) break;
    parents.unshift(parent);
    parentId = parent.parentId;
  }
  for (const parent of parents)
    fireEvent.click(screen.getByRole("button", { name: `Open folder ${parent.title}` }));
  fireEvent.click(pageButton(title));
  await flushAsyncWork();
}

test("a CMO Space browses real section folders instead of exposing every descendant", async () => {
  await renderCmo(
    cmoPages([
      summary("cmo-owner", "Owner notes", "cmo-strategy", 4, { spaceId: CMO_SPACE.id }),
      summary("cmo-loose", "Loose page", null, 4, { spaceId: CMO_SPACE.id }),
    ]),
  );
  expect(rows()).toEqual(["Channels", "Content", "Measure", "Strategy", "Loose page"]);
  expect(screen.queryByRole("button", { name: "Product brief" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Open folder Strategy" }));
  expect(rows()).toEqual(["Product brief", "Campaign", "Competitors", "Owner notes", "Voice"]);
  expect(screen.queryByRole("columnheader", { name: "Space" })).toBeNull();
  expect(screen.queryByRole("region", { name: "Start with a template" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Open folder Soup" })).toBeNull();
  expect(pages.get).not.toHaveBeenCalled();
});

test("a CMO Space's folder cards count direct children and distinguish Preview", async () => {
  localStorage.setItem(LAYOUT_KEY, "grid");
  await renderCmo();
  const content = screen.getByRole("button", { name: "Open folder Content" });
  expect(content.textContent).toContain("2 pages");
  fireEvent.click(content);
  const media = screen.getByRole("button", { name: "Open folder Media" });
  expect(media.textContent).toContain("1 page");
  expect(screen.getByRole("button", { name: "Preview Media" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Fixes" }).textContent).not.toContain("pages");
});

test("New page in a section creates inside that folder and opens in Edit", async () => {
  await renderCmo();
  fireEvent.click(screen.getByRole("button", { name: "Open folder Measure" }));
  await choose("New", "New page");
  expect(pagesRpc.create).toHaveBeenCalledWith({
    spaceId: CMO_SPACE.id,
    parentId: "cmo-measure",
    title: "Untitled",
  });
  expect(field("Page title").value).toBe("Untitled");
  expect(screen.getByRole("button", { name: "Edit" }).getAttribute("aria-pressed")).toBe("true");
});

test("a CMO tab offers no template and cannot delete its Space", async () => {
  await renderCmo();
  fireEvent.click(screen.getByRole("button", { name: "New" }));
  expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
    "New page",
    "New space",
  ]);
  fireEvent.click(screen.getByRole("button", { name: "New" }));
  fireEvent.click(screen.getByRole("button", { name: "Space options" }));
  expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Rename space"]);
});

test("a fixed page keeps its title and place; other pages move between sections", async () => {
  await renderCmo();
  await openCmoPage("Voice");
  const title = field("Page title");
  expect(title.readOnly).toBe(true);
  expect(title.getAttribute("aria-readonly")).toBe("true");
  fireEvent.click(screen.getByRole("button", { name: "Page options" }));
  expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Add subpage"]);
  fireEvent.click(screen.getByRole("button", { name: "Page options" }));

  // An article sits under Media: it opens from Media's subpages.
  await openCmoPage("Media");
  fireEvent.click(subpages().getByRole("button", { name: "Articles/Example guide" }));
  await flushAsyncWork();
  expect(field("Page title").readOnly).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Page options" }));
  expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
    "Add subpage",
    "Move to Strategy",
    "Move to Channels",
    "Move to Content",
    "Move to Measure",
    "Delete page",
  ]);
  fireEvent.click(screen.getByRole("button", { name: "Page options" }));
  const moved = cmoPages().map((page) =>
    page.id === "cmo-article" ? { ...page, parentId: "cmo-strategy", position: 4 } : page,
  );
  pagesRpc.move.mockResolvedValueOnce({ pages: moved });
  await choose("Page options", "Move to Strategy");
  expect(pagesRpc.move).toHaveBeenCalledWith({
    spaceId: CMO_SPACE.id,
    pageId: "cmo-article",
    parentId: "cmo-strategy",
    index: 4,
  });
  expect(crumbs().getByRole("button", { name: "Strategy" })).toBeTruthy();
  expect(crumbs().queryByRole("button", { name: "Media" })).toBeNull();
  // Filed directly in Strategy now: that section is no longer offered.
  fireEvent.click(screen.getByRole("button", { name: "Page options" }));
  expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
    "Add subpage",
    "Move to Channels",
    "Move to Content",
    "Move to Measure",
    "Delete page",
  ]);
  fireEvent.click(screen.getByRole("button", { name: "Page options" }));
  // A refused move says why, in the page's own words.
  pagesRpc.move.mockRejectedValueOnce(limitReached("depth"));
  await choose("Page options", "Move to Measure");
  expect(subpages().getByText("Pages nest 4 deep.")).toBeTruthy();
});

test("a CMO Space nearly full says how full it is", async () => {
  const filler = Array.from({ length: 160 }, (_, index) =>
    summary(`cmo-fill-${index}`, `Example ${index}`, "cmo-media", index + 1, {
      spaceId: CMO_SPACE.id,
    }),
  );
  await renderCmo(cmoPages(filler));
  expect(screen.getByText("This Space holds 180 of 200 pages.")).toBeTruthy();
});

test("selecting a CMO resets the prior Space's editor filter and searches its descendant titles", async () => {
  vi.useFakeTimers();
  const listed = cmoPages();
  spaces.list.mockResolvedValue({ spaces: [SPACE, { ...CMO_SPACE, pageCount: listed.length }] });
  pagesRpc.all.mockResolvedValue({ pages: [...PAGES, ...listed] });
  await renderView();
  chooseSpace("Recipes");
  editFilter("owner");
  chooseSpace("Example Co · Marketing");
  await flushAsyncWork();
  expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Edited by" }).value).toBe(
    "anyone",
  );
  expect(rows()).toHaveLength(4);
  fireEvent.input(searchBox(), { target: { value: "voice" } });
  await advance(SEARCH_DELAY_MS);
  expect(rows()).toEqual(["Voice"]);
  expect(pagesRpc.search).not.toHaveBeenCalled();
});

test("a CMO Space not yet in its sections (its upgrade failed) is listed flat", async () => {
  // Fixed pages carry their role, but no section exists yet: nothing to group by.
  const flat = cmoPages()
    .filter((page) => !["strategy", "channels", "content", "measure"].includes(page.role ?? ""))
    .map((page) => (page.role ? { ...page, parentId: null } : page));
  await renderCmo(flat);
  expect(screen.queryByRole("button", { name: "Open folder Strategy" })).toBeNull();
  expect(rows()).toContain("Voice");
  expect(screen.getByRole("button", { name: "Open folder Media" })).toBeTruthy();
  // Still the CMO's Space: no templates, and it cannot be deleted from here.
  expect(screen.queryByRole("region", { name: "Start with a template" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Space options" }));
  expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Rename space"]);
});

test("without roles (an older API) the CMO Space is the ordinary flat list", async () => {
  const plain = cmoPages().map(({ role: _role, ...page }) => page);
  await renderCmo(plain);
  expect(screen.getByRole("button", { name: "Open folder Strategy" })).toBeTruthy();
  expect(rows()).toContain("Strategy");
  fireEvent.click(screen.getByRole("button", { name: "Open folder Content" }));
  expect(screen.getByRole("button", { name: "Open folder Media" })).toBeTruthy();
  expect(screen.getByRole("combobox", { name: "Edited by" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Space options" }));
  expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toContain("Delete space");
});

// A ready CMO's marketing views

const CMO_BOT: Bot = {
  id: "test-cmo",
  name: "CMO",
  description: "Runs marketing.",
  character: "hush",
  templateId: "cmo",
  templateSetup: "ready",
  templateSpaceId: CMO_SPACE.id,
  createdAt: "2026-01-01T00:00:00.000Z",
};
const CMO_VIEW_KEY = "hush-cmo-view";

/** Spaces on the CMO's Space, its CMO named, so its marketing views are offered. */
async function renderCmoViews(
  openSpace: { spaceId: string; view?: "pages" | "library" } = { spaceId: CMO_SPACE.id },
) {
  const listed = cmoPages();
  spaces.list.mockResolvedValue({
    spaces: [SPACE, { ...CMO_SPACE, pageCount: listed.length }],
  });
  pagesRpc.all.mockResolvedValue({ pages: [...PAGES, ...listed] });
  pagesRpc.get.mockImplementation(async ({ pageId }: { pageId: string }) => {
    const found = [...PAGES, ...listed].find((entry) => entry.id === pageId) ?? SOUP;
    return { page: { ...found, body: `${found.title} notes` } };
  });
  const view = renderWithProps(SpacesView, { changes: 0, openSpace, cmoBots: [CMO_BOT] });
  await flushAsyncWork(20);
  return view;
}

const marketingViews = () => within(screen.getByRole("group", { name: "Marketing views" }));

test("a CMO's Space offers Pages and its Library, remembered on this device as one word", async () => {
  await renderCmoViews();
  expect(
    marketingViews()
      .getAllByRole("button")
      .map((button) => button.textContent),
  ).toEqual(["Pages", "Library"]);
  // Pages first, its sections as before, and no ledger read for it.
  expect(marketingViews().getByRole("button", { name: "Pages" }).getAttribute("aria-pressed")).toBe(
    "true",
  );
  expect(screen.getByRole("button", { name: "Open folder Strategy" })).toBeTruthy();
  expect(screen.getByRole("combobox", { name: "Edited by" })).toBeTruthy();
  expect(ledger.feed.get).not.toHaveBeenCalled();
  expect(ledger.marketingSpace.get).not.toHaveBeenCalled();

  fireEvent.click(marketingViews().getByRole("button", { name: "Library" }));
  await flushAsyncWork(20);
  expect(localStorage.getItem(CMO_VIEW_KEY)).toBe("library");
  expect(ledger.feed.get).toHaveBeenCalledWith({ botId: CMO_BOT.id });
  expect(ledger.marketingSpace.get).toHaveBeenCalledWith({ botId: CMO_BOT.id });
  expect(screen.getByText("Drafts and posts show up here.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Open folder Strategy" })).toBeNull();
  // The grid and list tools still lay the Library out.
  expect(screen.getByRole("button", { name: "Grid view" })).toBeTruthy();
  cleanup();

  // The next visit opens where the owner left it.
  await renderCmoViews();
  expect(
    marketingViews().getByRole("button", { name: "Library" }).getAttribute("aria-pressed"),
  ).toBe("true");
});

test("a request can open the CMO's Library, and other Spaces have no marketing views", async () => {
  await renderCmoViews({ spaceId: CMO_SPACE.id, view: "library" });
  expect(
    marketingViews().getByRole("button", { name: "Library" }).getAttribute("aria-pressed"),
  ).toBe("true");
  expect(screen.getByText("Drafts and posts show up here.")).toBeTruthy();
  chooseSpace("Recipes");
  await flushAsyncWork();
  expect(screen.queryByRole("group", { name: "Marketing views" })).toBeNull();
  expect(screen.getByRole("combobox", { name: "Edited by" })).toBeTruthy();
});

test("search in the CMO Library filters content without searching page bodies", async () => {
  vi.useFakeTimers();
  await renderCmoViews({ spaceId: CMO_SPACE.id, view: "library" });
  const search = screen.getByRole<HTMLInputElement>("searchbox", { name: "Search content" });
  fireEvent.input(search, { target: { value: "voice" } });
  await advance(SEARCH_DELAY_MS);
  expect(
    marketingViews().getByRole("button", { name: "Library" }).getAttribute("aria-pressed"),
  ).toBe("true");
  expect(pagesRpc.search).not.toHaveBeenCalled();
  expect(screen.queryByRole("table")).toBeNull();
  fireEvent.keyDown(search, { key: "Escape" });
  expect(search.value).toBe("");
  expect(marketingViews().getByRole("button", { name: "Library" })).toBeTruthy();
});

test("blocked storage keeps Pages first, and the views still switch", async () => {
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
    throw new Error("blocked");
  });
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("blocked");
  });
  await renderCmoViews();
  expect(marketingViews().getByRole("button", { name: "Pages" }).getAttribute("aria-pressed")).toBe(
    "true",
  );
  fireEvent.click(marketingViews().getByRole("button", { name: "Library" }));
  await flushAsyncWork(20);
  expect(screen.getByText("Drafts and posts show up here.")).toBeTruthy();
});

const POST_PAGE = [
  "Notes for the week.",
  "",
  '```post channel="x" title="Day 2: the brief template" status="approved" id="0123456789abcdef"',
  "Day 2 of launch week: the one-page brief template.",
  "```",
  "",
  '```post channel="x" stray',
  "Not a post block: a stray token.",
  "```",
].join("\n");

test("a post block on a CMO Space page previews as the post, and stays text in Edit", async () => {
  await renderCmoViews();
  pagesRpc.get.mockImplementation(async ({ pageId }: { pageId: string }) => {
    const found = cmoPages().find((entry) => entry.id === pageId) ?? SOUP;
    return { page: { ...found, body: POST_PAGE } };
  });
  await openCmoPage("Campaign");
  const block = document.querySelector<HTMLElement>(".spaces-preview .cmo-post-block");
  if (!block) throw new Error("No post block");
  expect(within(block).getByRole("figure", { name: "X post preview" })).toBeTruthy();
  expect(within(block).getByText("Approved").classList).toContain("marketing-badge");
  expect(
    within(block).getByText("Day 2 of launch week: the one-page brief template."),
  ).toBeTruthy();
  // A block that breaks the grammar is code, as any other fence.
  const code = [...document.querySelectorAll(".spaces-preview pre code")].map(
    (element) => element.textContent,
  );
  expect(code).toEqual(["Not a post block: a stray token."]);
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  expect(field("Page").value).toContain('```post channel="x" title="Day 2: the brief template"');
  expect(document.querySelector(".cmo-post-block")).toBeNull();
});

test("a post block outside a CMO's Space stays code", async () => {
  pagesRpc.get.mockResolvedValue({ page: { ...SOUP, body: POST_PAGE } });
  await renderView();
  await openRow("Soup");
  fireEvent.click(screen.getByRole("button", { name: "Preview" }));
  expect(document.querySelector(".cmo-post-block")).toBeNull();
  expect(document.querySelectorAll(".spaces-preview pre code")).toHaveLength(2);
});

test("the page's markdown styles stop at a post block's edge", () => {
  // Every markdown rule sits inside the one scope that ends at a post block, so a
  // post previews in its own type (checked in Chromium: the figure keeps its own margins).
  const scope = "@scope (.markdown) to (.cmo-post-block) {";
  const start = spacesStyles.indexOf(scope);
  expect(start).toBeGreaterThan(-1);
  let depth = 0;
  let end = start + scope.length - 1;
  for (; end < spacesStyles.length; end += 1) {
    if (spacesStyles[end] === "{") depth += 1;
    if (spacesStyles[end] === "}") depth -= 1;
    if (depth === 0) break;
  }
  const inside = spacesStyles.slice(start, end + 1);
  const outside = spacesStyles.slice(0, start) + spacesStyles.slice(end + 1);
  expect(outside).not.toMatch(/\.markdown[\s>:.{,[]/);
  expect(inside).toMatch(/:scope h2/);
  expect(inside).toMatch(/:scope pre/);
});
