import type { Page, PageSummary, Space } from "@hush/contracts";
import { PAGE_SEARCH_QUERY_MAX_LENGTH } from "@hush/contracts";
import { ORPCError } from "@orpc/client";
import { fireEvent, screen, within } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { PAGE_TEMPLATES } from "./lib/page-templates";
import { AUTOSAVE_DELAY_MS, SEARCH_DELAY_MS, SpacesView } from "./SpacesView";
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
vi.mock("./lib/rpc", () => ({ rpc: { spaces, pages } }));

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
});

afterEach(() => {
  vi.restoreAllMocks();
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
    .map((button) => button.textContent ?? "");
}

/** Every cell of one library row. */
function cells(title: string): string[] {
  const row = table().getByRole("button", { name: title }).closest("tr");
  return [...(row?.querySelectorAll("td") ?? [])].map((cell) => cell.textContent ?? "");
}

function crumbs() {
  return within(screen.getByRole("navigation", { name: "Breadcrumb" }));
}

function subpages() {
  return within(screen.getByRole("region", { name: "Subpages" }));
}

async function openRow(title: string) {
  fireEvent.click(table().getByRole("button", { name: title }));
  await flushAsyncWork();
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

test("the library lists every page under All, most recently edited first", async () => {
  const { onCount } = await renderView();

  expect(spaces.list).toHaveBeenCalledWith({});
  expect(pages.all).toHaveBeenCalledWith({});
  expect(pages.list).not.toHaveBeenCalled();
  expect(onCount).toHaveBeenLastCalledWith(2);
  expect(screen.getByRole("heading", { name: "Spaces", level: 1 })).toBeTruthy();
  expect(selectedSpace()).toBe("All");
  expect(folderOption("All").selected).toBe(true);
  expect(folderOption("Recipes").selected).toBe(false);
  expect(
    table()
      .getAllByRole("columnheader")
      .map((header) => header.textContent),
  ).toEqual(["Name", "Space", "Edited by", "Last activity"]);
  expect(rows()).toEqual(["Bread", "Soup", "Stock", "Map"]);
  expect(cells("Bread")).toEqual(["Bread", "Recipes", "Bot", "1h"]);
  expect(cells("Soup")).toEqual(["Soup", "Recipes", "You", "2h"]);
  expect(cells("Map")).toEqual(["Map", "Trips", "Bot", "1d"]);
  // A subpage is its own row, with its parent beside it.
  expect(cells("Stock")[0]).toBe("StockSoup");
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
  expect(rows()).toHaveLength(4);
  // Space options belong to a space, never to All.
  expect(screen.queryByRole("button", { name: "Space options" })).toBeNull();
});

test("the filter lists pages by who edited them last", async () => {
  await renderView();
  const filter = screen.getByRole("button", { name: "Filter" });
  expect(filter.getAttribute("aria-haspopup")).toBe("menu");

  fireEvent.click(filter);
  expect(filter.getAttribute("aria-expanded")).toBe("true");
  const menu = within(screen.getByRole("menu", { name: "Filter" }));
  expect(
    menu.getAllByRole("menuitemradio").map((item) => item.getAttribute("aria-checked")),
  ).toEqual(["true", "false", "false"]);
  expect(document.activeElement).toBe(
    menu.getByRole("menuitemradio", { name: "Edited by anyone" }),
  );
  fireEvent.click(menu.getByRole("menuitemradio", { name: "Edited by bots" }));
  expect(screen.queryByRole("menu")).toBeNull();
  expect(document.activeElement).toBe(filter);
  expect(filter.hasAttribute("data-marked")).toBe(true);
  expect(rows()).toEqual(["Bread", "Map"]);

  await choose("Filter", "Edited by you", "menuitemradio");
  expect(rows()).toEqual(["Soup", "Stock"]);
  chooseSpace("Trips");
  expect(screen.getByText("No pages match.")).toBeTruthy();

  await choose("Filter", "Edited by anyone", "menuitemradio");
  expect(filter.hasAttribute("data-marked")).toBe(false);
  expect(rows()).toEqual(["Map"]);
});

test("menus move with the arrow keys and close on Escape, back on their button", async () => {
  await renderView();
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
  expect(screen.getByRole("button", { name: "List view" }).getAttribute("aria-pressed")).toBe(
    "true",
  );

  fireEvent.click(screen.getByRole("button", { name: "Grid view" }));
  expect(screen.getByRole("button", { name: "Grid view" }).getAttribute("aria-pressed")).toBe(
    "true",
  );
  expect(screen.queryByRole("table")).toBeNull();
  const card = screen.getByRole("button", { name: "Soup" });
  expect(card.getAttribute("aria-describedby")).toBeTruthy();
  expect(document.getElementById(card.getAttribute("aria-describedby") ?? "")?.textContent).toBe(
    "Recipes · 2h",
  );
  expect(localStorage.getItem(LAYOUT_KEY)).toBe("grid");

  first.unmount();
  await renderView();
  expect(screen.getByRole("button", { name: "Grid view" }).getAttribute("aria-pressed")).toBe(
    "true",
  );
  fireEvent.click(screen.getByRole("button", { name: "List view" }));
  expect(localStorage.getItem(LAYOUT_KEY)).toBe("list");
  expect(rows()).toHaveLength(4);
});

test("blocked storage keeps the list and the templates, and the toggles still work", async () => {
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
    throw new Error("Storage blocked in this test");
  });
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("Storage blocked in this test");
  });
  await renderView();

  expect(screen.getByRole("table")).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Start with a template" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Grid view" }));
  expect(screen.queryByRole("table")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Hide templates" }));
  expect(screen.queryByRole("heading", { name: "Start with a template" })).toBeNull();
});

test("an empty library offers a page and keeps templates behind an explicit disclosure", async () => {
  pages.all.mockResolvedValue({ pages: [] });
  await renderView();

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
  expect(screen.getByText("No pages yet.")).toBeTruthy();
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

  let resolvePage: ((value: { page: Page }) => void) | undefined;
  pages.get.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolvePage = resolve;
      }),
  );
  fireEvent.click(table().getByRole("button", { name: "Soup" }));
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
  await choose("Filter", "Edited by bots", "menuitemradio");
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
  expect(rows()).toHaveLength(4);
  expect(onCount).toHaveBeenLastCalledWith(2);
});

// Templates and new pages

test("a template becomes a page in the selected space, or else in the first space", async () => {
  await renderView();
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
  expect(rows()[0]).toBe("To-do list");
  chooseSpace("Trips");
  fireEvent.click(screen.getByRole("button", { name: "Meeting notes" }));
  await flushAsyncWork();
  expect(pages.create).toHaveBeenLastCalledWith(
    expect.objectContaining({ spaceId: OTHER_SPACE.id, parentId: null, title: "Meeting notes" }),
  );
  expect(crumbs().getByRole("button", { name: "Trips" })).toBeTruthy();
});

test("a workspace without spaces gets a Notes space for its first page", async () => {
  spaces.list.mockResolvedValue({ spaces: [] });
  pages.all.mockResolvedValue({ pages: [] });
  const { onCount } = await renderView();
  expect(onCount).toHaveBeenLastCalledWith(0);
  expect([...folder().options].map((option) => option.label)).toEqual(["All spaces (0)"]);

  fireEvent.click(screen.getByRole("button", { name: "Start with a template" }));
  fireEvent.click(screen.getByRole("button", { name: "Reading list" }));
  await flushAsyncWork();

  expect(spaces.create).toHaveBeenCalledWith({ name: "Notes" });
  expect(pages.create).toHaveBeenCalledWith(
    expect.objectContaining({ spaceId: "test-new-space", title: "Reading list" }),
  );
  expect(onCount).toHaveBeenLastCalledWith(1);
  expect(crumbs().getByRole("button", { name: "Notes" })).toBeTruthy();
});

test("hidden templates stay hidden on this device and can be reached from New", async () => {
  const first = await renderView();

  fireEvent.click(screen.getByRole("button", { name: "Hide templates" }));
  await flushAsyncWork();
  expect(screen.queryByRole("heading", { name: "Start with a template" })).toBeNull();
  expect(document.activeElement).toBe(folder());
  expect(localStorage.getItem(TEMPLATES_KEY)).toBe("1");

  first.unmount();
  await renderView();
  expect(screen.queryByRole("heading", { name: "Start with a template" })).toBeNull();
  expect(rows()).toHaveLength(4);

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
  expect(screen.getByText("No pages yet.")).toBeTruthy();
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
  expect(cells("Soup")[1]).toBe("Kitchen");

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
  expect(rows()).toEqual(["Map"]);
  expect(onCount).toHaveBeenLastCalledWith(1);
  expect(document.activeElement).toBe(folder());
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

  // Matches follow the open tab.
  chooseSpace("Trips");
  expect(screen.getByText("No pages match.")).toBeTruthy();
  chooseSpace("All");

  fireEvent.input(searchBox(), { target: { value: "zzz" } });
  await advance(SEARCH_DELAY_MS);
  expect(screen.getByText("No pages match.")).toBeTruthy();

  fireEvent.keyDown(searchBox(), { key: "Escape" });
  expect(searchBox().value).toBe("");
  expect(rows()).toHaveLength(4);
  expect(screen.getByRole("heading", { name: "Start with a template" })).toBeTruthy();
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

// The page view

test("a page opens in place of the library, with a breadcrumb and its subpages", async () => {
  await renderView();

  await openRow("Soup");
  expect(pages.get).toHaveBeenCalledWith({ ...LOCATION, pageId: SOUP.id });
  expect(screen.queryByRole("table")).toBeNull();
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
  expect(field("Page").value).toBe("Stock notes");
  expect(subpages().queryAllByRole("listitem")).toHaveLength(0);

  fireEvent.click(crumbs().getByRole("button", { name: "Soup" }));
  await flushAsyncWork();
  expect(field("Page title").value).toBe("Soup");

  // The space's crumb goes back to the library on that space.
  fireEvent.click(crumbs().getByRole("button", { name: "Recipes" }));
  await flushAsyncWork();
  expect(selectedSpace()).toBe("Recipes");
  expect(rows()).toEqual(["Bread", "Soup", "Stock"]);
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
  expect(rows()).toEqual(["Soups", "Bread", "Stock", "Map"]);
  expect(cells("Soups")[3]).toBe("now");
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
  expect(rows()).toEqual(["Bread", "Map"]);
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

  expect(field("Page").value).toBe("Soup notes");
});

// Limits

test("a write the server caps reads as that limit", async () => {
  await renderView();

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
  expect(rows()).toEqual(["Bread", "Soup"]);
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
  expect(rows()).toEqual(["Bread", "Map"]);

  pages.get.mockImplementation(async ({ pageId }) => ({ page: stored(pageId) }));
  await openRow("Map");
  spaces.list.mockResolvedValue({ spaces: [SPACE] });
  pages.all.mockResolvedValue({ pages: [BREAD] });
  await rerender(2);
  expect(screen.queryByRole("textbox", { name: "Page" })).toBeNull();
  expect([...folder().options].some((option) => option.label.startsWith("Trips ("))).toBe(false);
  expect(rows()).toEqual(["Bread"]);
});

test("the folder keeps showing the chosen space when a refresh reorders or drops spaces", async () => {
  const { rerender } = await renderView();
  chooseSpace("Trips");
  expect(rows()).toEqual(["Map"]);

  // A bot made a space that sorts first: the options shift by one position.
  const alpha: Space = { ...SPACE, id: "test-alpha-space", name: "Alpha", pageCount: 0 };
  spaces.list.mockResolvedValue({ spaces: [alpha, SPACE, OTHER_SPACE] });
  await rerender(1);
  expect([...folder().options].map((option) => option.label)).toEqual([
    "All spaces (4)",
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
    "All spaces (4)",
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
  expect(rows()).toHaveLength(4);
});
