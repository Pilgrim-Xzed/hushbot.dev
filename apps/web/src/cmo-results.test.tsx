import type { MarketingFeed, MarketingItem, CmoResults as Results } from "@hush/contracts";
import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CmoFeed } from "./CmoFeed";
import { CmoResults } from "./CmoResults";
import styles from "./cmo-results.css?raw";
import { createCmoSpaceData } from "./lib/cmo-space-data";
import { setTimeZonePreference } from "./lib/time-zone";
import {
  BOT,
  GOOGLE,
  NOW,
  PAGE_BODIES,
  REVIEW,
  ROLE_PAGES,
  results,
  SPACE,
  weeklyFeed,
} from "./test-weekly";
import tokens from "./tokens.css?raw";

const rpc = vi.hoisted(() => ({
  feed: { get: vi.fn() },
  grants: { list: vi.fn() },
  connections: { list: vi.fn() },
  autopilot: { get: vi.fn() },
  marketingSpace: { get: vi.fn(), results: vi.fn() },
  pages: { list: vi.fn(), get: vi.fn() },
}));
vi.mock("./lib/rpc", () => ({ rpc }));

/** A shipped article the Library holds, so What worked can open it. */
const SHIPPED: MarketingItem = {
  id: "item-article",
  botId: BOT.id,
  kind: "article",
  channel: "cms",
  status: "published",
  path: "api",
  destinationId: "conn-wp:site",
  title: "How we plan a launch week",
  body: "Every launch starts with the same page.",
  bodyHash: "a".repeat(64),
  checks: [],
  metrics: [],
  version: 2,
  publishedAt: "2026-10-06T10:00:00.000Z",
  createdAt: "2026-10-06T09:00:00.000Z",
  updatedAt: "2026-10-06T10:00:00.000Z",
};

function answer(
  options: { feed?: MarketingFeed; results?: Results; destinations?: (typeof GOOGLE)[] } = {},
) {
  rpc.feed.get.mockImplementation(async () => options.feed ?? weeklyFeed({ shipped: [SHIPPED] }));
  rpc.grants.list.mockResolvedValue({ grants: [] });
  rpc.connections.list.mockResolvedValue({
    connections: [],
    destinations: options.destinations ?? [GOOGLE],
  });
  rpc.autopilot.get.mockRejectedValue(new Error("older API"));
  rpc.marketingSpace.get.mockResolvedValue(structuredClone(SPACE));
  rpc.marketingSpace.results.mockImplementation(async () => options.results ?? results());
  rpc.pages.list.mockResolvedValue({ pages: ROLE_PAGES });
  rpc.pages.get.mockImplementation(async ({ pageId }: { pageId: string }) => {
    const page = ROLE_PAGES.find((entry) => entry.id === pageId);
    if (!page) throw new Error("missing");
    return { page: { ...page, body: PAGE_BODIES[pageId] ?? "" } };
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  setTimeZonePreference("UTC");
  answer();
});

afterEach(() => {
  setTimeZonePreference(null);
  vi.useRealTimers();
});

type Handlers = { onOpen?: (key: string) => void; onOpenPage?: (pageId: string) => void };

/** Space › Results over the Space's own data store, as CmoSpaceHome mounts it. */
function renderResults(handlers: Handlers = {}) {
  return render(() => {
    const data = createCmoSpaceData(() => BOT.id);
    return (
      <CmoResults
        data={data}
        botId={BOT.id}
        onOpen={handlers.onOpen ?? (() => {})}
        onOpenPage={handlers.onOpenPage}
      />
    );
  });
}

const section = (name: string) => within(screen.getByRole("region", { name }));
const figureNamed = (name: string | RegExp) => within(screen.getByRole("figure", { name }));
const stat = (term: string) =>
  within(screen.getByLabelText("Results summary")).getByText(term).nextElementSibling?.textContent;

describe("CmoResults (D1)", () => {
  it("asks for this CMO's twelve weeks with the reader's zone as a fallback only", async () => {
    renderResults();
    expect(screen.getByRole("status").textContent).toBe("Loading results…");
    await screen.findByLabelText("Results summary");
    expect(rpc.marketingSpace.results).toHaveBeenCalledWith({ botId: BOT.id, timeZone: "UTC" });
  });

  it("leads with the weekly review, then the four numbers", async () => {
    renderResults();
    await screen.findByLabelText("Results summary");
    const week = screen.getByRole("region", { name: /^This week/ });
    const strip = screen.getByLabelText("Results summary");
    expect(week.compareDocumentPosition(strip) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(stat("Out this week")).toBe("3");
    expect(stat("Live")).toBe("38");
    expect(stat("Removed")).toBe("1");
    expect(stat("Edit-free")).toBe("75%");
    // In the Space there is no Open Results: this is Results.
    expect(within(week).queryByRole("button")).toBeNull();
  });

  it("draws twelve weekly bars on a round axis, each named, the current week marked", async () => {
    renderResults();
    await screen.findByLabelText("Results summary");
    const chart = figureNamed("41 out in 12 weeks");
    const bars = chart.getAllByRole("listitem");
    expect(bars).toHaveLength(12);
    expect(bars[10]?.textContent).toMatch(/^Week of Oct 5: 9 out/);
    expect(bars[11]?.textContent).toMatch(/^Week of Oct 12 \(this week\): 3 out/);
    // Heights against the axis top (10): 9 → 90%, nothing → 0 with no stub.
    expect(bars[10]?.style.getPropertyValue("--bar")).toBe("90%");
    expect(bars[0]?.hasAttribute("data-zero")).toBe(true);
    expect(bars[11]?.hasAttribute("data-current")).toBe(true);
    expect(bars[10]?.hasAttribute("data-current")).toBe(false);
    // The current week's value rides its cap; the others only on hover and in the table.
    expect(bars[11]?.querySelector(".cmo-bar-value")?.textContent).toBe("3");
    expect(bars[10]?.querySelector(".cmo-bar-value")).toBeNull();
    const ticks = [...(document.querySelector(".cmo-chart-y")?.children ?? [])].map(
      (tick) => tick.textContent,
    );
    expect(ticks).toEqual(["0", "5", "10"]);
    expect(document.querySelector(".cmo-chart-y-title")?.textContent).toBe("Out");
    expect(document.querySelector(".cmo-chart-x-title")?.textContent).toBe("Week of");
  });

  it("has a table under every chart, and the channels beside Out per week", async () => {
    renderResults();
    await screen.findByLabelText("Results summary");
    const out = section("Out per week");
    const table = out.getAllByRole("table")[0];
    if (!table) throw new Error("no table");
    const rows = within(table).getAllByRole("row");
    expect(rows).toHaveLength(13);
    expect(rows[11]?.textContent).toBe("Oct 59");
    const channels = out.getByRole("table", { name: "By channel" });
    expect(
      within(channels)
        .getAllByRole("row")
        .map((row) => row.textContent),
    ).toEqual(["ChannelThis week12 weeks", "X224", "Articles117"]);
  });

  it("lists what brought visits, each a row that opens its pane when the Library holds it", async () => {
    const onOpen = vi.fn();
    renderResults({ onOpen });
    await screen.findByLabelText("Results summary");
    const worked = section("What worked");
    const rows = worked.getAllByRole("listitem");
    expect(rows.map((row) => row.textContent)).toEqual([
      "How we plan a launch weekArticles · 40 visits · 12 clicks",
      "Three launch lessonsX · 20 visits · 18 clicks",
    ]);
    fireEvent.click(await worked.findByRole("button", { name: "How we plan a launch week" }));
    expect(onOpen).toHaveBeenCalledExactlyOnceWith("item:item-article");
    // An item no longer in the Library reads, but opens nothing.
    expect(worked.queryByRole("button", { name: "Three launch lessons" })).toBeNull();
  });

  it("opens a site fix that brought visits as its page's fixes, as the Library lists it", async () => {
    const fix: MarketingItem = {
      ...SHIPPED,
      id: "item-fix",
      kind: "fix",
      channel: "site",
      path: "handoff",
      destinationId: undefined,
      title: "title on https://example.com/pricing",
      body: "title on https://example.com/pricing: Pricing → Example Co pricing",
      url: "https://example.com/pricing",
      fix: { kind: "title", before: "Pricing", after: "Example Co pricing" },
    };
    answer({
      feed: weeklyFeed({ shipped: [SHIPPED, fix] }),
      results: results({
        top: [{ itemId: "item-fix", title: fix.title, channel: "site", clicks: 9, sessions: 30 }],
      }),
    });
    const onOpen = vi.fn();
    renderResults({ onOpen });
    await screen.findByLabelText("Results summary");
    fireEvent.click(await section("What worked").findByRole("button", { name: fix.title }));
    expect(onOpen).toHaveBeenCalledExactlyOnceWith("fixes:https://example.com/pricing");
  });

  it("shows This week from the ledger while the figures load, and when they can't", async () => {
    rpc.marketingSpace.results.mockImplementation(() => new Promise(() => {}));
    const view = renderResults();
    await screen.findByRole("region", { name: /^This week/ });
    expect(screen.getByRole("status").textContent).toBe("Loading results…");
    view.unmount();
    rpc.marketingSpace.results.mockRejectedValue(new Error("offline"));
    renderResults();
    await screen.findByRole("alert");
    expect(screen.getByRole("region", { name: /^This week/ })).toBeTruthy();
  });

  it("says when figures arrive, before any item has them", async () => {
    answer({ results: results({ top: [] }) });
    renderResults();
    await screen.findByLabelText("Results summary");
    expect(
      section("What worked").getByText("Figures arrive a week after something goes out."),
    ).toBeTruthy();
  });

  it("says nothing has gone out yet, and still shows the owner's own search and visits", async () => {
    const quiet = results({
      weeks: results().weeks.map((week) => ({ ...week, out: 0, byChannel: {} })),
      live: 0,
      removed: 0,
      top: [],
      editFreeRate: null,
    });
    answer({ results: quiet });
    renderResults();
    await screen.findByText("Nothing has gone out yet.");
    expect(screen.queryByLabelText("Results summary")).toBeNull();
    expect(screen.queryByRole("region", { name: "Out per week" })).toBeNull();
    expect(screen.queryByRole("region", { name: "What worked" })).toBeNull();
    expect(screen.getByRole("region", { name: "Search and visits" })).toBeTruthy();
  });

  it("says it couldn't load, on a failure or an older API, and Try again reads again", async () => {
    rpc.marketingSpace.results.mockRejectedValueOnce(new Error("older API"));
    renderResults();
    const failure = await screen.findByRole("alert");
    expect(failure.textContent).toContain("Couldn’t load results.");
    fireEvent.click(within(failure).getByRole("button", { name: "Try again" }));
    await screen.findByLabelText("Results summary");
    expect(rpc.marketingSpace.results).toHaveBeenCalledTimes(2);
  });

  it("reads again when the ledger does, and keeps what it shows while it reads", async () => {
    renderResults();
    await screen.findByLabelText("Results summary");
    const before = rpc.marketingSpace.results.mock.calls.length;
    let release: (value: Results) => void = () => {};
    rpc.marketingSpace.results.mockImplementation(
      () => new Promise<Results>((resolve) => (release = resolve)),
    );
    fireEvent(window, new Event("focus"));
    await waitFor(() =>
      expect(rpc.marketingSpace.results.mock.calls.length).toBeGreaterThan(before),
    );
    expect(screen.getByLabelText("Results summary")).toBeTruthy();
    release(results({ live: 40 }));
    await waitFor(() => expect(stat("Live")).toBe("40"));
  });

  it("shows the Experiments and Results pages the review writes, each with Open page", async () => {
    const onOpenPage = vi.fn();
    renderResults({ onOpenPage });
    const pages = await screen.findByRole("region", { name: "Pages" });
    const titles = within(pages)
      .getAllByRole("article")
      .map((page) => page.querySelector("header h3")?.textContent);
    expect(titles).toEqual(["Experiments", "Results"]);
    expect(rpc.pages.list).toHaveBeenCalledWith({ spaceId: SPACE.spaceId });
    expect(within(pages).getByText("Post at 8:30 AM instead of noon (X)")).toBeTruthy();
    const results = within(pages).getByRole("article", { name: "Results" });
    fireEvent.click(within(results).getByRole("button", { name: "Open page" }));
    expect(onOpenPage).toHaveBeenCalledExactlyOnceWith("page-results");
  });

  it("offers no Open page where the host can't open pages", async () => {
    renderResults();
    const pages = await screen.findByRole("region", { name: "Pages" });
    expect(within(pages).queryByRole("button")).toBeNull();
  });
});

describe("Search and visits (D2)", () => {
  const slider = (name: string) => screen.getByRole("slider", { name: `${name} by day` });
  /** The hover card's lines, value first. */
  const tip = (name: string) => {
    const card = slider(name).querySelector(".cmo-line-tip");
    return card ? [...card.children].map((line) => line.textContent).join(" | ") : null;
  };

  it("draws each metric day by day over 90 days on its own scale, broken where a day has no reading", async () => {
    renderResults();
    await screen.findByLabelText("Results summary");
    const clicks = figureNamed("Clicks: 120 in the 7 days to Oct 13");
    figureNamed("Impressions: 4,500 in the 7 days to Oct 13");
    figureNamed("Visits: 260 in the 7 days to Oct 13");
    // Each its own scale: 120 clicks top out at 150, 4,500 impressions at 5,000.
    const ticks = (figure: HTMLElement) =>
      [...(figure.querySelector(".cmo-chart-y")?.children ?? [])].map((tick) => tick.textContent);
    expect(ticks(screen.getByRole("figure", { name: /^Clicks/ }))).toEqual([
      "0",
      "50",
      "100",
      "150",
    ]);
    expect(ticks(screen.getByRole("figure", { name: /^Impressions/ }))).toEqual([
      "0",
      "2K",
      "4K",
      "6K",
    ]);
    // Three unbroken runs (Sep 29, Oct 4, Oct 11–13): a line each, a dot for each
    // reading alone, and one on the newest.
    const plot = slider("Clicks");
    expect(plot.querySelectorAll("path.cmo-line")).toHaveLength(3);
    expect(plot.querySelectorAll(".cmo-line-dot[data-lone]")).toHaveLength(2);
    expect(plot.querySelectorAll(".cmo-line-dot:not([data-lone])")).toHaveLength(1);
    expect(plot.querySelectorAll("path.cmo-line")[2]?.getAttribute("d")).toBe(
      "M87 33.33 L88 30.67 L89 20",
    );
    expect(clicks.getByText("7-day total")).toBeTruthy();
    expect(
      [...screen.getByRole("figure", { name: /^Clicks/ }).querySelectorAll(".cmo-line-x span")].map(
        (tick) => tick.textContent,
      ),
    ).toEqual(["Jul 20", "Aug 17", "Sep 14", "Oct 12"]);
    // A screen reader hears the newest reading in words before anything is chosen.
    expect(plot.getAttribute("aria-valuetext")).toBe("7 days to Oct 13: 120 clicks");
    expect(plot.getAttribute("aria-valuenow")).toBe("4");
    expect(plot.getAttribute("aria-valuemax")).toBe("4");
    // No reading exactly a week before Oct 13: no change is claimed.
    expect(document.querySelector(".cmo-figure-delta")).toBeNull();
    // The table holds every reading, newest first, and only readings.
    const table = section("Search and visits").getByRole("table");
    const rows = within(table).getAllByRole("row");
    expect(rows.map((row) => row.textContent)).toEqual([
      "7 days toClicksImpressionsVisits",
      "Oct 131204,500260",
      "Oct 121044,100255",
      "Oct 111004,000250",
      "Oct 4903,400220",
      "Sep 29803,000200",
    ]);
  });

  it("walks the days from the keyboard, the plot a slider whose value is said in words", async () => {
    renderResults();
    await screen.findByLabelText("Results summary");
    const plot = slider("Clicks");
    expect(tip("Clicks")).toBeNull();
    plot.focus();
    expect(tip("Clicks")).toBe("120 clicks | 7 days to Oct 13");
    fireEvent.keyDown(plot, { key: "ArrowLeft" });
    expect(plot.getAttribute("aria-valuetext")).toBe("7 days to Oct 12: 104 clicks");
    expect(plot.getAttribute("aria-valuenow")).toBe("3");
    expect(tip("Clicks")).toBe("104 clicks | 7 days to Oct 12");
    fireEvent.keyDown(plot, { key: "Home" });
    expect(plot.getAttribute("aria-valuetext")).toBe("7 days to Sep 29: 80 clicks");
    fireEvent.keyDown(plot, { key: "ArrowLeft" });
    expect(plot.getAttribute("aria-valuenow")).toBe("0");
    fireEvent.keyDown(plot, { key: "End" });
    expect(plot.getAttribute("aria-valuetext")).toBe("7 days to Oct 13: 120 clicks");
    fireEvent.keyDown(plot, { key: "ArrowRight" });
    expect(plot.getAttribute("aria-valuenow")).toBe("4");
    plot.blur();
    expect(tip("Clicks")).toBeNull();
  });

  it("finds the reading nearest a pointer's day, and lets go when it leaves", async () => {
    renderResults();
    await screen.findByLabelText("Results summary");
    const plot = slider("Visits");
    // 890px across 89 days: 10px a day from Jul 16.
    vi.spyOn(plot, "getBoundingClientRect").mockReturnValue(
      DOMRect.fromRect({ x: 0, y: 0, width: 890, height: 140 }),
    );
    const move = (clientX: number) => {
      const event = new MouseEvent("pointermove", { bubbles: true, clientX });
      plot.dispatchEvent(event);
    };
    move(882);
    expect(tip("Visits")).toBe("255 visits | 7 days to Oct 12");
    // Oct 1 had no reading: the nearest day that has one answers (Sep 29), never a made-up value.
    move(770);
    expect(tip("Visits")).toBe("200 visits | 7 days to Sep 29");
    plot.dispatchEvent(new MouseEvent("pointerleave"));
    expect(tip("Visits")).toBeNull();
  });

  it("says the change on the week before when that reading exists, and no change in plain ink", async () => {
    const value = results();
    value.series = [
      ...(value.series ?? []),
      { day: "2026-10-06", clicks: 100, impressions: 4500, sessions: 300 },
    ];
    answer({ results: value });
    renderResults();
    await screen.findByLabelText("Results summary");
    const deltas = [...document.querySelectorAll<HTMLElement>(".cmo-figure-delta")].map((node) => [
      node.textContent,
      node.dataset.trend,
    ]);
    expect(deltas).toEqual([
      ["+20.0% vs the week before", "up"],
      ["No change vs the week before", "flat"],
      ["−13.3% vs the week before", "down"],
    ]);
    expect(styles).toMatch(/\.cmo-figure-delta\[data-trend="down"\] \{\s*color: var\(--danger\);/);
    expect(styles).toMatch(/\.cmo-figure-delta\[data-trend="up"\] \{\s*color: var\(--success\);/);
    expect(styles).not.toMatch(/data-trend="flat"/);
  });

  it("says No reading for a figure nobody read, never 0 (R20)", async () => {
    // Search Console alone: clicks and impressions read, visits never.
    const searchOnly = results();
    answer({
      results: {
        ...searchOnly,
        series: searchOnly.series?.map((row) => ({ ...row, sessions: null })),
        top: searchOnly.top.map((item) => ({ ...item, sessions: null })),
      },
    });
    renderResults();
    await screen.findByLabelText("Results summary");
    const visits = figureNamed("Visits: no reading");
    expect(visits.getByText("No reading")).toBeTruthy();
    expect(screen.queryByRole("slider", { name: "Visits by day" })).toBeNull();
    figureNamed("Clicks: 120 in the 7 days to Oct 13");
    const table = section("Search and visits").getByRole("table");
    expect(within(table).getAllByRole("row")[1]?.textContent).toBe("Oct 131204,500—");
    const [first, second] = section("What worked").getAllByRole("listitem");
    expect(first?.textContent).toBe("How we plan a launch weekArticles · 12 clicks");
    // With no visits read, the meter measures clicks rather than standing empty.
    expect(first?.style.getPropertyValue("--share")).toBe(`${(12 / 18) * 100}%`);
    expect(second?.style.getPropertyValue("--share")).toBe("100%");
  });

  it("asks to connect Google without it, and waits for the next Measure run with it", async () => {
    answer({ results: results({ series: undefined }), destinations: [] });
    const view = renderResults();
    await screen.findByLabelText("Results summary");
    const search = section("Search and visits");
    await waitFor(() =>
      expect(search.getByText("Connect Google in Settings to see search and visits.")).toBeTruthy(),
    );
    expect(search.queryByRole("figure")).toBeNull();
    expect(search.queryByRole("slider")).toBeNull();
    view.unmount();
    answer({ results: results({ series: [] }) });
    renderResults();
    await screen.findByLabelText("Results summary");
    await waitFor(() =>
      expect(
        section("Search and visits").getByText(
          "Search and visits show after the next Measure run.",
        ),
      ).toBeTruthy(),
    );
  });
});

describe("This week in both places (X10)", () => {
  /** The card's markup with its generated ids and the Feed-only Open Results set aside. */
  const markup = (root: Element) => {
    const card = root.querySelector(".week-card");
    if (!card) return null;
    const copy = card.cloneNode(true) as Element;
    for (const button of copy.querySelectorAll("button")) button.remove();
    return copy.outerHTML.replace(/ (?:id|aria-labelledby)="[^"]*"/g, "");
  };

  it("(X10) one stored review renders the same This week in the Feed and in Space › Results", async () => {
    const feed = render(() => <CmoFeed bot={BOT} onOpenPage={() => {}} />);
    const space = renderResults();
    await waitFor(() => expect(space.container.querySelector(".week-card")).toBeTruthy());
    await waitFor(() => expect(feed.container.querySelector(".week-card")).toBeTruthy());
    expect(markup(feed.container)).toBe(markup(space.container));
    expect(markup(space.container)).toContain(REVIEW.learned);
    // Only the Feed links out to the Results page.
    expect(
      within(feed.container as HTMLElement).getByRole("button", { name: "Open Results" }),
    ).toBeTruthy();
  });

  it("(X10) once the plan's week has passed, both say Latest review", async () => {
    vi.setSystemTime(new Date("2026-10-21T09:00:00.000Z"));
    const feed = render(() => <CmoFeed bot={BOT} />);
    const space = renderResults();
    await waitFor(() => expect(space.container.querySelector(".week-card")).toBeTruthy());
    await waitFor(() => expect(feed.container.querySelector(".week-card")).toBeTruthy());
    expect(markup(feed.container)).toBe(markup(space.container));
    expect(space.container.querySelector(".week-card h3")?.textContent).toMatch(/^Latest review/);
  });

  it("(X10) an invalid stored review hides This week in both", async () => {
    answer({ feed: weeklyFeed({ review: { ...REVIEW, weekOf: "last week" } as never }) });
    const feed = render(() => <CmoFeed bot={BOT} />);
    const space = renderResults();
    await within(feed.container as HTMLElement).findByLabelText("Feed summary");
    await within(space.container as HTMLElement).findByLabelText("Results summary");
    expect(feed.container.querySelector(".week-card")).toBeNull();
    expect(space.container.querySelector(".week-card")).toBeNull();
  });
});

describe("Results styles", () => {
  it("take colors from the chart aliases and tokens, type from the scale, and never a hex", () => {
    expect(styles).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(styles).not.toMatch(/rgb\(|hsl\(/);
    expect(styles).not.toMatch(/arial|helvetica|system-ui|sans-serif|monospace/i);
    for (const [, value] of styles.matchAll(/\bfont: ([^;]+);/g))
      expect(value).toMatch(
        /var\(--type-[a-z]+-size\) \/ var\(--type-[a-z]+-leading\) var\(--font(?:-sans|-display)?\)$/,
      );
    for (const alias of ["--chart-bar", "--chart-bar-muted", "--chart-grid", "--chart-label"])
      expect(styles).toContain(`var(${alias})`);
    // S§9: aliases of the semantic tokens, no hex of their own.
    const aliases = tokens.slice(
      tokens.indexOf("--chart-bar:"),
      tokens.indexOf("--chart-line:") + 40,
    );
    expect(aliases).toMatch(/--chart-bar: var\(--primary\);/);
    expect(aliases).toMatch(
      /--chart-bar-muted: color-mix\(in srgb, var\(--primary\) 35%, transparent\);/,
    );
    expect(aliases).toMatch(/--chart-grid: var\(--line\);/);
    expect(aliases).toMatch(/--chart-label: var\(--ink-muted\);/);
    expect(aliases).toMatch(/--chart-line: var\(--primary\);/);
    expect(aliases).not.toMatch(/#[0-9a-f]{3,8}\b/i);
  });

  it("keep bars visible in forced colors and every block shrinkable, labels thinning when narrow", () => {
    expect(styles).toMatch(/@media \(forced-colors: active\) \{[\s\S]*forced-color-adjust: none;/);
    expect(styles).toMatch(
      /\.cmo-bars > li\[data-current\] \.cmo-bar,\s*\.cmo-top-meter::before \{\s*background: CanvasText;/,
    );
    for (const rule of [
      ".cmo-results {",
      ".cmo-results-section {",
      ".cmo-chart {",
      ".cmo-bars > li {",
    ])
      expect(styles.slice(styles.indexOf(rule), styles.indexOf("}", styles.indexOf(rule)))).toMatch(
        /min-inline-size: 0;/,
      );
    expect(styles).toMatch(
      /@container chart \(width < 600px\) \{\s*\.cmo-bars > li:nth-last-child\(even\) \.cmo-bar-x/,
    );
    // Hover cards show only for a pointer that hovers; nothing moves.
    expect(styles).toMatch(/@media \(hover: hover\) and \(pointer: fine\)/);
    expect(styles).not.toMatch(/transition|animation/);
  });
});
