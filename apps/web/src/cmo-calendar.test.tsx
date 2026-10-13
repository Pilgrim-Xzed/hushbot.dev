import type { MarketingItem } from "@hush/contracts";
import { fireEvent, render, screen, within } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CmoCalendar } from "./CmoCalendar";
import styles from "./cmo-calendar.css?raw";
import type { CmoSpaceData } from "./lib/cmo-space-data";
import { createCmoSpaceData } from "./lib/cmo-space-data";
import type { CmoView } from "./lib/cmo-space-view";
import { setTimeZonePreference } from "./lib/time-zone";
import { SpacesView } from "./SpacesView";
import {
  AUTOPILOT,
  answerCmoRpc,
  at,
  CMO_BOT,
  CMO_SPACE,
  cmoRpcMock,
  FAILED,
  feedOf,
  ledgerItem,
  NOW,
  SHIPPED_ARTICLE,
  SHIPPED_X,
  spaceOf,
  TIMED_ARTICLE,
} from "./test-cmo-space";
import { flush } from "./test-solid";

const rpc = vi.hoisted(() => ({}) as ReturnType<typeof cmoRpcMock>);
vi.mock("./lib/rpc", () => ({ rpc }));

/** The runs ahead the Space read lists: one tonight, one tomorrow, one already past. */
const RUNS = [
  { slot: "social", name: "Social", at: at(-30) },
  { slot: "social", name: "Social", at: at(400) },
  { slot: "measure", name: "Measure", at: at(1500) },
];

beforeEach(() => {
  vi.resetAllMocks();
  Object.assign(rpc, cmoRpcMock());
  answerCmoRpc(rpc);
  rpc.marketingSpace.get.mockImplementation(async () => spaceOf({ runs: RUNS }));
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  setTimeZonePreference("UTC");
  localStorage.clear();
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    },
  );
});

afterEach(() => {
  setTimeZonePreference(null);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
});

type Options = {
  modelConnected?: boolean;
  /** Absent: the host offers no way to switch views. */
  onView?: ((view: CmoView) => void) | null;
  selected?: string | null;
};

/** The Calendar over the Space's own data store, as CmoSpaceHome mounts it. */
async function renderCalendar(options: Options = {}) {
  const onOpen = vi.fn();
  const onView = options.onView === undefined ? vi.fn() : options.onView;
  let data!: CmoSpaceData;
  const view = render(() => {
    data = createCmoSpaceData(() => CMO_BOT.id);
    return (
      <CmoCalendar
        data={data}
        selected={options.selected ?? null}
        onOpen={onOpen}
        modelConnected={options.modelConnected ?? true}
        onView={onView ?? undefined}
      />
    );
  });
  await flush(30);
  return { view, data, onOpen, onView };
}

const calendar = () => {
  const element = document.querySelector<HTMLElement>(".cmo-calendar");
  if (!element) throw new Error("No calendar");
  return element;
};
/** A day's column by its heading ("Mon 12"). */
const day = (label: string) => {
  const found = [...calendar().querySelectorAll<HTMLElement>(".cmo-day")].find((element) =>
    element.querySelector(".cmo-day-name [aria-hidden]")?.textContent?.startsWith(label),
  );
  if (!found) throw new Error(`No day ${label}`);
  return found;
};
/** What a day shows, in order: an item's time and title, a run's line. */
const lines = (label: string) =>
  [...day(label).querySelectorAll<HTMLElement>(".cmo-entry, .cmo-run")].map((entry) =>
    entry.classList.contains("cmo-run")
      ? (entry.textContent ?? "").trim()
      : `${entry.querySelector("time")?.textContent} ${entry.querySelector(".cmo-entry-title")?.textContent}`,
  );
const entryOf = (id: string) => {
  const found = [...calendar().querySelectorAll<HTMLElement>(".cmo-entry")].find(
    (entry) => entry.querySelector(".cmo-entry-title")?.textContent === id,
  );
  if (!found) throw new Error(`No entry ${id}`);
  return found;
};
const heading = () => within(calendar()).getByRole("heading", { level: 2 });

describe("CmoCalendar", () => {
  it("shows the reader's week, Monday first: what went out, goes out and waits, and the runs ahead", async () => {
    await renderCalendar();
    expect(heading().textContent).toMatch(/^Oct 12\s–\s18$/u);
    const days = [...calendar().querySelectorAll(".cmo-day-name [aria-hidden]")].map(
      (name) => name.textContent,
    );
    expect(days).toEqual(["Mon 12", "Tue 13", "Wed 14", "Thu 15", "Fri 16", "Sat 17", "Sun 18"]);
    expect(day("Mon 12").dataset.today).toBe("true");
    expect(within(day("Mon 12")).getByRole("heading", { level: 3 }).textContent).toContain(
      "Monday, October 12, today",
    );
    expect(lines("Mon 12")).toEqual([
      `9:30 AM ${FAILED.title}`,
      `2:30 PM ${AUTOPILOT.title}`,
      `5:50 PM ${TIMED_ARTICLE.title}`,
      "7:30 PM Social run",
    ]);
    expect(lines("Tue 13")).toEqual(["1:50 PM Measure run"]);
    // Each entry's state is its fill and edge, and a word for a screen reader.
    expect(entryOf(AUTOPILOT.title).dataset.state).toBe("going");
    expect(entryOf(FAILED.title).dataset.status).toBe("failed");
    // A failed send says so in words too, never by its red alone.
    expect(entryOf(FAILED.title).querySelector(".cmo-entry-flag")?.textContent).toBe("Failed");
    expect(entryOf(AUTOPILOT.title).querySelector(".cmo-entry-flag")).toBeNull();
    const going = within(entryOf(AUTOPILOT.title)).getByRole("button");
    expect(going.textContent).toContain(", Goes out 2:30 PM");
    expect(within(calendar()).queryByText("Nothing this week.")).toBeNull();
    // Today is here: no way back to it to offer.
    expect(within(calendar()).queryByRole("button", { name: "Today" })).toBeNull();
  });

  it("a scheduled autopilot item sits at its scheduledFor; a returned paused one counts in {n} need you (X11)", async () => {
    const returned: MarketingItem = ledgerItem({
      id: "returned-x",
      title: "Paused before it went",
      grantId: "grant-x",
      proposedHash: "f".repeat(64),
      needs: "paused",
    });
    const queued = {
      ...AUTOPILOT,
      id: "queued-x",
      title: "Queued for Thursday",
      scheduledFor: at(60 * 72),
    };
    rpc.feed.get.mockImplementation(async () =>
      feedOf({ needsYou: [returned], goingOut: [AUTOPILOT, queued] }),
    );
    const { onView } = await renderCalendar();
    expect(lines("Mon 12")).toContain(`2:30 PM ${AUTOPILOT.title}`);
    expect(lines("Thu 15")).toEqual([`12:50 PM Queued for Thursday`]);
    expect(entryOf("Queued for Thursday").dataset.state).toBe("going");
    // The returned post has no time: it isn't on any day, and it counts.
    expect(calendar().textContent).not.toContain(returned.title);
    const needs = within(calendar()).getByRole("button", { name: "1 needs you" });
    fireEvent.click(needs);
    expect(onView).toHaveBeenCalledExactlyOnceWith("library");
  });

  it("opens the Library's Needs you from what waits with no time", async () => {
    const { data, onView } = await renderCalendar();
    // The proposal, the stopped post and the handoff carry no time.
    fireEvent.click(within(calendar()).getByRole("button", { name: "3 need you" }));
    expect(data.filter()).toEqual({ status: "needs", channel: "all" });
    expect(onView).toHaveBeenCalledWith("library");
  });

  it("says how many need you as words alone where the host can't switch views", async () => {
    await renderCalendar({ onView: null });
    expect(within(calendar()).queryByRole("button", { name: "3 need you" })).toBeNull();
    expect(within(calendar()).getByText("3 need you")).toBeTruthy();
  });

  it("opens an entry in the item pane by its Library key, and marks the open one", async () => {
    const { onOpen } = await renderCalendar({ selected: `item:${AUTOPILOT.id}` });
    const open = within(entryOf(AUTOPILOT.title)).getByRole("button");
    expect(open.getAttribute("aria-current")).toBe("true");
    expect(open.dataset.item).toBe(`item:${AUTOPILOT.id}`);
    fireEvent.click(within(entryOf(TIMED_ARTICLE.title)).getByRole("button"));
    expect(onOpen).toHaveBeenCalledExactlyOnceWith(`item:${TIMED_ARTICLE.id}`);
  });

  it("moves a week either way, as far as the data reaches, and back to today", async () => {
    await renderCalendar();
    const previous = within(calendar()).getByRole("button", { name: "Previous week" });
    const next = within(calendar()).getByRole("button", { name: "Next week" });
    fireEvent.click(previous);
    expect(heading().textContent).toMatch(/^Oct 5\s–\s11$/u);
    expect(previous.hasAttribute("disabled")).toBe(true);
    // At the edge, focus moves to the way back.
    expect(document.activeElement).toBe(next);
    // Last week: what shipped, at when it went out, and whether it is still up.
    expect(lines("Sun 11")).toEqual([`6:00 PM ${SHIPPED_X.title}`]);
    expect(lines("Fri 9")).toEqual([`9:00 AM ${SHIPPED_ARTICLE.title}`]);
    expect(
      entryOf(SHIPPED_X.title).querySelector<HTMLElement>(".cmo-entry-dot")?.dataset.check,
    ).toBe("live");
    expect(within(entryOf(SHIPPED_X.title)).getByRole("button").textContent).toContain(
      `${SHIPPED_X.title}, Posted · Live`,
    );
    expect(
      entryOf(SHIPPED_ARTICLE.title).querySelector<HTMLElement>(".cmo-entry-dot")?.dataset.check,
    ).toBe("removed");
    expect(within(entryOf(SHIPPED_ARTICLE.title)).getByRole("button").textContent).toContain(
      ", Published · Removed",
    );
    expect(day("Mon 5").dataset.empty).toBe("true");

    const today = within(calendar()).getByRole("button", { name: "Today" });
    fireEvent.click(today);
    expect(heading().textContent).toMatch(/^Oct 12\s–\s18$/u);
    expect(document.activeElement).toBe(heading());

    fireEvent.click(next);
    fireEvent.click(next);
    expect(heading().textContent).toMatch(/^Oct 26\s–\sNov 1$/u);
    expect(next.hasAttribute("disabled")).toBe(true);
    expect(document.activeElement).toBe(previous);
    expect(within(calendar()).getByText("Nothing this week.")).toBeTruthy();
    expect(calendar().querySelector(".cmo-week")?.getAttribute("data-empty")).toBe("true");
  });

  it("opens a site fix on its day as its page's fixes, as the Library lists it", async () => {
    const fix = ledgerItem({
      id: "shipped-fix",
      kind: "fix",
      channel: "site",
      status: "published",
      path: "handoff",
      destinationId: undefined,
      title: "title on https://example.com/pricing/",
      body: "title on https://example.com/pricing/: Pricing → Example Co pricing",
      url: "https://example.com/pricing/",
      fix: { kind: "title", before: "Pricing", after: "Example Co pricing" },
      publishedAt: at(-120),
    });
    rpc.feed.get.mockImplementation(async () => feedOf({ shipped: [fix] }));
    const { onOpen } = await renderCalendar();
    const open = within(entryOf(fix.title)).getByRole("button");
    expect(open.dataset.item).toBe("fixes:https://example.com/pricing");
    fireEvent.click(open);
    expect(onOpen).toHaveBeenCalledExactlyOnceWith("fixes:https://example.com/pricing");
  });

  it("shows no runs without a model, and says so", async () => {
    await renderCalendar({ modelConnected: false });
    expect(within(calendar()).getByText("No model connected.")).toBeTruthy();
    expect(calendar().querySelector(".cmo-run")).toBeNull();
    expect(lines("Mon 12")).toContain(`2:30 PM ${AUTOPILOT.title}`);
  });

  it("shows no runs while the plan has ended, and says it needs one", async () => {
    rpc.marketingSpace.get.mockImplementation(async () =>
      spaceOf({ runs: RUNS, runsBlocked: "needs_plan" }),
    );
    await renderCalendar();
    expect(within(calendar()).getByText("Needs a plan")).toBeTruthy();
    expect(calendar().querySelector(".cmo-run")).toBeNull();
  });

  it("still shows the ledger on an API without the Space read, with no runs", async () => {
    rpc.marketingSpace.get.mockRejectedValue(new Error("older API"));
    await renderCalendar();
    expect(lines("Mon 12")).toEqual([
      `9:30 AM ${FAILED.title}`,
      `2:30 PM ${AUTOPILOT.title}`,
      `5:50 PM ${TIMED_ARTICLE.title}`,
    ]);
  });

  it("loads, and says when the ledger couldn't be read", async () => {
    let fail = true;
    rpc.feed.get.mockImplementation(async () => {
      if (fail) throw new Error("offline");
      return feedOf();
    });
    await renderCalendar();
    const failure = within(calendar()).getByRole("alert");
    expect(failure.textContent).toContain("Couldn’t load the calendar.");
    fail = false;
    fireEvent.click(within(failure).getByRole("button", { name: "Try again" }));
    await flush(30);
    expect(lines("Mon 12")).toContain(`2:30 PM ${AUTOPILOT.title}`);

    rpc.feed.get.mockImplementation(() => new Promise(() => {}));
    await renderCalendar();
    expect(screen.getByText("Loading the calendar…")).toBeTruthy();
  });
});

describe("Spaces › Calendar", () => {
  it("opens an entry in the item pane, and Escape brings focus back to it", async () => {
    render(() => (
      <SpacesView
        changes={0}
        openSpace={{ spaceId: CMO_SPACE.id, view: "calendar" }}
        cmoBots={[CMO_BOT]}
      />
    ));
    await flush(30);
    const views = within(screen.getByRole("group", { name: "Marketing views" }));
    expect(views.getByRole("button", { name: "Calendar" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    const open = within(entryOf(AUTOPILOT.title)).getByRole("button");
    fireEvent.click(open);
    await flush(5);
    const pane = document.querySelector<HTMLElement>(".cmo-pane");
    if (!pane) throw new Error("No item pane");
    expect(within(pane).getByRole("heading", { level: 2, name: AUTOPILOT.title })).toBeTruthy();
    expect(within(pane).getByText("Going out · X")).toBeTruthy();
    fireEvent.keyDown(pane, { key: "Escape" });
    await flush(5);
    expect(document.querySelector(".cmo-pane")).toBeNull();
    expect(document.activeElement).toBe(within(entryOf(AUTOPILOT.title)).getByRole("button"));
  });
});

describe("Calendar styles", () => {
  const rule = (selector: string, within = styles) => {
    const start = within.indexOf(`${selector} {`);
    if (start < 0) throw new Error(`No rule ${selector}`);
    return within.slice(start, within.indexOf("}", start) + 1);
  };

  it("take colors from tokens and type from the scale, never a hex or a named face", () => {
    expect(styles).not.toMatch(/#[0-9a-f]{3,8}\b|rgb\(|hsl\(/i);
    expect(styles).not.toMatch(/font-family|arial|helvetica|system-ui|sans-serif|monospace/i);
    for (const [, value] of styles.matchAll(/\bfont: ([^;]+);/g))
      expect(value).toMatch(
        /var\(--type-[a-z]+-size\) \/ var\(--type-[a-z]+-leading\) var\(--font(?:-sans|-display)?\)$/,
      );
    for (const [, value] of styles.matchAll(/\bfont-size: ([^;]+);/g))
      expect(value).toMatch(/^var\(--type-[a-z]+-size\)$/);
    // S§9's fills: going, needs, removed.
    expect(rule('.cmo-entry[data-state="going"] .cmo-entry-open')).toMatch(
      /background: var\(--primary-soft\);/,
    );
    expect(rule('.cmo-entry[data-state="needs"] .cmo-entry-open')).toMatch(
      /background: var\(--warning-soft\);/,
    );
  });

  it("say state by edge and shape too: dashed going out, a ring once removed", () => {
    expect(rule('.cmo-entry[data-state="going"] .cmo-entry-open')).toMatch(/border: 1px dashed/);
    expect(rule('.cmo-entry-dot[data-check="removed"]')).toMatch(/background: transparent;/);
    expect(rule('.cmo-entry-dot[data-check="removed"]')).toMatch(/box-shadow: inset/);
    const forced = styles.slice(styles.indexOf("@media (forced-colors: active)"));
    expect(forced).toMatch(/\.cmo-entry-dot\[data-check="removed"\] \{[^}]*CanvasText/);
  });

  it("become an agenda below 760px of their own width: only days with entries, and today", () => {
    const agenda = styles.slice(
      styles.indexOf("@container calendar (width < 760px)"),
      styles.indexOf("/* A page's fixes in the item pane"),
    );
    expect(agenda.length).toBeGreaterThan(0);
    expect(rule(".cmo-week", agenda)).toMatch(/grid-template-columns: minmax\(0, 1fr\);/);
    expect(rule(".cmo-week > .cmo-day:not([data-today])[data-empty]", agenda)).toMatch(
      /display: none;/,
    );
    expect(rule(".cmo-calendar", styles)).toMatch(/container: calendar \/ inline-size;/);
  });

  it("move only on the motion token, and not at all when motion is reduced", () => {
    expect(rule(".cmo-calendar .cmo-entry-open")).toMatch(/var\(--duration\)/);
    expect(styles).toMatch(
      /@media \(prefers-reduced-motion: reduce\) \{\s*\.cmo-calendar \.cmo-entry-open \{\s*transition: none;/,
    );
  });
});
