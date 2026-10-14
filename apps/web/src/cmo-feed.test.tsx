import type { Bot, MarketingFeed, MarketingItem } from "@hush/contracts";
import { ORPCError } from "@orpc/client";
import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { CmoFeed } from "./CmoFeed";
import styles from "./cmo-feed.css?raw";
import { cmoBrand } from "./lib/cmo-brand";
import { clockLabel } from "./lib/feed";
import { needsYouNoted, noteNeedsYou } from "./lib/notify";
import { formatNextRun } from "./lib/schedule-format";
import { effectiveTimeZone } from "./lib/time-zone";
import {
  AUTOPILOT_ON,
  MANDATE_X,
  QUEUED_ARTICLE,
  QUEUED_X,
  SHIPPED_ARTICLE,
  SHIPPED_AUTOPILOT_THREAD,
  SHIPPED_AUTOPILOT_X,
} from "./test-autopilot";
import {
  CONNECTIONS,
  DESTINATION_LINKEDIN,
  DESTINATIONS,
  FEED,
  FEED_DELIVERING,
  FEED_FAILED_API,
  FEED_NOW,
  FEED_PUBLISHED_API,
  FEED_SHIPPED,
  FEED_WAITING,
  GOING_OUT_X,
  GRANT_DRAFTS,
  PROPOSED_LINKEDIN,
  PROPOSED_X,
  SHIPPED_THREAD_INCOMPLETE,
} from "./test-marketing";
import { renderWithProps } from "./test-solid";

const feed = vi.hoisted(() => ({ get: vi.fn() }));
const items = vi.hoisted(() => ({
  markPosted: vi.fn(),
  dismiss: vi.fn(),
  retry: vi.fn(),
  approve: vi.fn(),
  edit: vi.fn(),
  stop: vi.fn(),
  postNow: vi.fn(),
  takeDown: vi.fn(),
}));
const grants = vi.hoisted(() => ({ list: vi.fn(), revoke: vi.fn() }));
const connections = vi.hoisted(() => ({ list: vi.fn() }));
const autopilot = vi.hoisted(() => ({ get: vi.fn(), pause: vi.fn() }));

vi.mock("./lib/rpc", () => ({ rpc: { feed, items, grants, connections, autopilot } }));

const BOT: Bot = {
  id: "test-cmo",
  name: "CMO",
  description: "Runs marketing.",
  character: "hush",
  templateId: "cmo",
  createdAt: "2026-01-01T00:00:00.000Z",
};

/** Mounts the feed and waits for its first read to land. */
async function renderFeed() {
  render(() => <CmoFeed bot={BOT} />);
  await screen.findByLabelText("Feed summary");
}

const strip = () => within(screen.getByLabelText("Feed summary"));
const stat = (term: string) =>
  term === "Needs you" || term === "Shipped"
    ? screen
        .getByRole("button", { name: term === "Shipped" ? "History" : term })
        .querySelector("span")?.textContent
    : strip().getByText(term).nextElementSibling?.textContent;
const openControls = () => {
  const button = screen.getByRole("button", { name: "Feed controls" });
  if (button.getAttribute("aria-expanded") === "false") fireEvent.click(button);
};
/** Follow the queue navigation before testing the existing exact-version actions. */
const openView = (name: "Needs you" | "Going out" | "History") => {
  const button = screen.getByRole("button", { name });
  if (button.getAttribute("aria-pressed") === "false") fireEvent.click(button);
  const region = screen.getByRole("region", { name });
  for (const review of within(region).queryAllByRole("button", { name: /^Review / })) {
    if (review.getAttribute("aria-expanded") === "false") fireEvent.click(review);
  }
  return region;
};
const waitingRegion = () => within(openView("Needs you"));
const shippedRegion = () => within(openView("History"));
const receipts = () =>
  shippedRegion()
    .getAllByRole("listitem")
    .filter((row) => row.classList.contains("cmo-feed-receipt"));

function sample(overrides: Partial<MarketingFeed> = {}): MarketingFeed {
  return structuredClone({ ...FEED, ...overrides });
}

beforeEach(() => {
  vi.resetAllMocks();
  // An API from before autopilot: the card stays hidden.
  autopilot.get.mockRejectedValue(new ORPCError("NOT_FOUND", { status: 404 }));
  feed.get.mockResolvedValue(sample());
  grants.list.mockResolvedValue({ grants: [] });
  connections.list.mockResolvedValue({ connections: CONNECTIONS, destinations: DESTINATIONS });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** Pins the clock (only the clock) where a row's words depend on what is still ahead. */
const pinClock = (iso: string) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(iso));
};

test("the strip counts what needs you, what shipped, today's runs and the edit-free rate", async () => {
  render(() => <CmoFeed bot={BOT} />);
  expect(screen.getByRole("heading", { name: "Feed" })).toBeTruthy();
  expect(screen.getByRole("status").textContent).toBe("Loading feed…");
  await screen.findByLabelText("Feed summary");
  expect(feed.get).toHaveBeenCalledExactlyOnceWith({ botId: BOT.id });
  expect(stat("Needs you")).toBe("2");
  expect(stat("Shipped")).toBe("2");
  expect(stat("Runs today")).toBe("3 of 40");
  expect(stat("Edit-free")).toBe("75%");
});

test("an edit-free rate is a dash until anything was authorized", async () => {
  feed.get.mockResolvedValue(sample({ editFreeRate: null, waiting: [], shipped: [] }));
  await renderFeed();
  expect(stat("Edit-free")).toBe("—");
  expect(waitingRegion().getByText("Nothing needs you.")).toBeTruthy();
  expect(shippedRegion().getByText("Nothing yet.")).toBeTruthy();
});

test("an older API's waiting copy groups by channel, previewed, with its rule, and copies the body", async () => {
  const writeText = vi.fn(async () => {});
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
  await renderFeed();
  const waiting = waitingRegion();
  expect(waiting.getByRole("button", { name: "Review Launch post" })).toBeTruthy();
  expect(waiting.getByRole("button", { name: "Review Reply in r/sample" })).toBeTruthy();
  const post = within(waiting.getByRole("listitem", { name: "Launch post" }));
  expect(post.getByRole("figure", { name: "X post preview" })).toBeTruthy();
  expect(post.getByText("One brief, one launch.")).toBeTruthy();
  // Without a brand from the API, the placeholder author.
  expect(post.getByText("Your brand")).toBeTruthy();
  // The owner posts it: X's composer, not a Post button.
  expect(post.getByRole("link", { name: "Open X" })).toBeTruthy();
  expect(post.queryByRole("button", { name: "Post" })).toBeNull();
  const reply = within(waiting.getByRole("listitem", { name: "Reply in r/sample" }));
  // A reply answers a thread: Reddit draws it as a comment.
  expect(reply.getByRole("figure", { name: "Reddit comment preview in r/sample" })).toBeTruthy();
  expect(reply.getByText("No self-promotion in the first line.")).toBeTruthy();
  // An old reply carries no thread id: nothing to open, only the copy.
  expect(reply.queryByRole("link")).toBeNull();

  fireEvent.click(post.getByRole("button", { name: "Copy Launch post" }));
  await waitFor(() =>
    expect(post.getByRole("button", { name: "Copy Launch post" }).textContent).toBe("Copied"),
  );
  expect(writeText).toHaveBeenCalledExactlyOnceWith("One brief, one launch.");
});

test("I posted it sends the link with the item's version and moves it to Shipped", async () => {
  const posted = {
    ...FEED_WAITING[0]!,
    status: "published" as const,
    remoteId: "1234567890",
    publishedAt: "2026-10-11T10:00:00.000Z",
    version: 2,
  };
  items.markPosted.mockResolvedValue({ item: posted });
  await renderFeed();
  const post = within(waitingRegion().getByRole("listitem", { name: "Launch post" }));
  fireEvent.click(post.getByRole("button", { name: "I posted it" }));
  const submit = post.getByRole<HTMLButtonElement>("button", { name: "Save" });
  expect(submit.disabled).toBe(true);
  fireEvent.input(post.getByRole("textbox", { name: "Link to Launch post" }), {
    target: { value: "https://x.com/sample/status/1234567890" },
  });
  expect(submit.disabled).toBe(false);
  fireEvent.click(submit);

  await waitFor(() =>
    expect(waitingRegion().queryByRole("listitem", { name: "Launch post" })).toBeNull(),
  );
  expect(items.markPosted).toHaveBeenCalledExactlyOnceWith({
    botId: BOT.id,
    id: "item-x",
    url: "https://x.com/sample/status/1234567890",
    version: 1,
  });
  const first = receipts()[0]!;
  expect(first.textContent).toContain("Launch post");
  expect(within(first).getByRole("link", { name: "Open" }).getAttribute("href")).toBe(
    "https://x.com/i/status/1234567890",
  );
  expect(stat("Needs you")).toBe("1");
  expect(stat("Shipped")).toBe("3");
});

test("a link for another channel is refused on the row, and the item stays", async () => {
  items.markPosted.mockRejectedValue(new ORPCError("BAD_REQUEST", { status: 400 }));
  await renderFeed();
  const post = within(waitingRegion().getByRole("listitem", { name: "Launch post" }));
  fireEvent.click(post.getByRole("button", { name: "I posted it" }));
  fireEvent.input(post.getByRole("textbox", { name: "Link to Launch post" }), {
    target: { value: "https://example.com/not-x" },
  });
  fireEvent.click(post.getByRole("button", { name: "Save" }));
  expect((await post.findByRole("alert")).textContent).toBe("That link is not for this channel.");
  expect(waitingRegion().getByRole("listitem", { name: "Launch post" })).toBeTruthy();
});

test("a stale version reloads the feed", async () => {
  items.dismiss.mockRejectedValue(new ORPCError("CONFLICT", { status: 409 }));
  feed.get.mockResolvedValueOnce(sample()).mockResolvedValueOnce(sample({ waiting: [] }));
  await renderFeed();
  const post = within(waitingRegion().getByRole("listitem", { name: "Launch post" }));
  fireEvent.click(post.getByRole("button", { name: "Not now" }));
  await waitFor(() => expect(feed.get).toHaveBeenCalledTimes(2));
  expect(await waitingRegion().findByText("Nothing needs you.")).toBeTruthy();
  // The row the reload took away can't carry the words: the toast does.
  expect(document.querySelector(".cmo-feed-toast")?.textContent).toBe(
    "That changed elsewhere. Showing the latest.",
  );
});

test("Not now dismisses the item with its version", async () => {
  items.dismiss.mockResolvedValue({ item: { ...FEED_WAITING[1]!, status: "skipped", version: 2 } });
  await renderFeed();
  const reply = within(waitingRegion().getByRole("listitem", { name: "Reply in r/sample" }));
  fireEvent.click(reply.getByRole("button", { name: "Not now" }));
  await waitFor(() =>
    expect(waitingRegion().queryByRole("listitem", { name: "Reply in r/sample" })).toBeNull(),
  );
  expect(items.dismiss).toHaveBeenCalledExactlyOnceWith({
    botId: BOT.id,
    id: "item-reddit",
    version: 1,
  });
  expect(waitingRegion().queryByRole("heading", { name: "Reddit" })).toBeNull();
  expect(waitingRegion().getByRole("listitem", { name: "Launch post" })).toBeTruthy();
});

test("receipts show the channel, when it went out, liveness ticks, metrics and a link", async () => {
  await renderFeed();
  const hn = shippedRegion().getByText("Show HN: Morrow").closest("li")!;
  const when = clockLabel(FEED_SHIPPED[0]!.publishedAt!, {
    timeZone: effectiveTimeZone(),
    now: new Date(),
  });
  expect(within(hn).getByText("Hacker News")).toBeTruthy();
  expect(within(hn).getByText(when)).toBeTruthy();
  const checks = within(hn).getByRole("list", { name: "Liveness checks" });
  expect(
    within(checks)
      .getAllByRole("listitem")
      .map((tick) => tick.getAttribute("data-state")),
  ).toEqual(["live", "removed"]);
  expect(within(hn).getByText("hn · 12 points · 3 comments")).toBeTruthy();
  expect(within(hn).getByRole("link", { name: "Open" }).getAttribute("href")).toBe(
    "https://news.ycombinator.com/item?id=12345",
  );
  // A failed site fix says so and opens its own page.
  const fix = shippedRegion().getByText("Title on /pricing").closest("li")!;
  expect(within(fix).getByText("Failed")).toBeTruthy();
  expect(within(fix).getByRole("link", { name: "Open" }).getAttribute("href")).toBe(
    "https://example.com/pricing",
  );
});

test("every time in the feed reads on one clock: today's alone, another day's with its date", async () => {
  // Every time within the same half hour after noon UTC: one day in any zone.
  pinClock("2026-10-12T12:10:00.000Z");
  const today = {
    ...FEED_SHIPPED[0]!,
    publishedAt: "2026-10-12T12:00:00.000Z",
    checks: [{ at: "2026-10-12T12:05:00.000Z", state: "live" as const }],
  };
  grants.list.mockResolvedValue({
    grants: [{ ...GRANT_DRAFTS, expiresAt: "2026-10-12T12:30:00.000Z" }],
  });
  const earlier = {
    ...FEED_SHIPPED[0]!,
    id: "item-hn-earlier",
    title: "Show HN: earlier",
    publishedAt: "2026-10-09T12:00:00.000Z",
    checks: [],
  };
  feed.get.mockResolvedValue(sample({ shipped: [today, earlier] }));
  await renderFeed();
  const options = { timeZone: effectiveTimeZone(), now: new Date() };
  // Another day's time carries its date, as the schedules write it.
  const before = within(shippedRegion().getByRole("listitem", { name: "Show HN: earlier" }));
  const dated = clockLabel(earlier.publishedAt, options);
  expect(dated).toBe(formatNextRun(new Date(earlier.publishedAt), options));
  expect(before.getByText(dated)).toBeTruthy();
  const hn = within(shippedRegion().getByText("Show HN: Morrow").closest("li")!);
  const posted = clockLabel(today.publishedAt, options);
  // The receipt's time is the app's 12-hour time; today it needs no date.
  expect(posted).toMatch(/^\d{1,2}:\d{2}\s(AM|PM|am|pm)$/);
  expect(hn.getByText(posted)).toBeTruthy();
  const tick = hn.getByRole("list", { name: "Liveness checks" }).querySelector("li");
  expect(tick?.getAttribute("title")).toBe(`Live · ${clockLabel(today.checks[0]!.at, options)}`);
  openControls();
  const grant = within(screen.getByRole("region", { name: "Standing grants" }));
  expect(grant.getByText(`Until ${clockLabel("2026-10-12T12:30:00.000Z", options)}`)).toBeTruthy();
});

test("the feed's brand is the one the CMO's chats preview as, without another read", async () => {
  const bot = { ...BOT, id: "test-cmo-brand" };
  feed.get.mockResolvedValue(current());
  render(() => <CmoFeed bot={bot} />);
  await screen.findByLabelText("Feed summary");
  expect(cmoBrand(bot.id)).toEqual(FEED_NOW.brand);
  expect(feed.get).toHaveBeenCalledExactlyOnceWith({ botId: bot.id });
});

test("a failed load offers Try again", async () => {
  feed.get.mockRejectedValueOnce(new Error("offline"));
  render(() => <CmoFeed bot={BOT} />);
  const failure = await screen.findByRole("alert");
  expect(within(failure).getByText("Couldn’t load the feed.")).toBeTruthy();
  fireEvent.click(within(failure).getByRole("button", { name: "Try again" }));
  expect(await screen.findByLabelText("Feed summary")).toBeTruthy();
  expect(feed.get).toHaveBeenCalledTimes(2);
});

test("a receipt opens only a web address: a site item on another scheme has no link", async () => {
  const shipped = structuredClone(FEED_SHIPPED);
  shipped[1]!.url = "javascript:alert(1)";
  feed.get.mockResolvedValue(sample({ shipped }));
  await renderFeed();
  const fix = shippedRegion().getByText("Title on /pricing").closest("li")!;
  expect(within(fix).queryByRole("link", { name: "Open" })).toBeNull();
  expect(within(fix).getByText("Failed")).toBeTruthy();
});

const sendingRegion = () => openView("Going out");

test("an adapter's items read in Going out with their destination, apart from the owner's copy", async () => {
  feed.get.mockResolvedValue(
    sample({ waiting: [...FEED_WAITING, FEED_DELIVERING], shipped: FEED_SHIPPED }),
  );
  await renderFeed();
  // Delivering is neither waiting on the owner nor shipped: its own section, and not in the count.
  expect(stat("Needs you")).toBe("2");
  expect(waitingRegion().queryByRole("listitem", { name: "Launch thread" })).toBeNull();
  const thread = within(within(sendingRegion()).getByRole("listitem", { name: "Launch thread" }));
  expect(thread.getByText("Sending…")).toBeTruthy();
  expect(thread.getByText("To X account")).toBeTruthy();
  expect(thread.queryByRole("button", { name: "I posted it" })).toBeNull();
  expect(thread.queryByRole("button", { name: "Not now" })).toBeNull();
  expect(thread.queryByRole("button", { name: "Retry" })).toBeNull();
});

test("Going out lists what an adapter holds, each item once, and Needs you counts only the owner's", async () => {
  pinClock("2026-10-12T08:00:00.000Z");
  const scheduled: MarketingItem = {
    ...FEED_DELIVERING,
    id: "item-scheduled",
    status: "scheduled",
    scheduledFor: "2026-10-12T09:00:00.000Z",
    title: "Follow-up post",
  };
  // The server lists an in-flight item among what waits; a stale shipped copy reads once.
  feed.get.mockResolvedValue(
    sample({ waiting: [...FEED_WAITING, FEED_DELIVERING, scheduled], shipped: [FEED_DELIVERING] }),
  );
  await renderFeed();
  expect(stat("Needs you")).toBe(String(FEED_WAITING.length));
  const rows = await within(sendingRegion()).findAllByRole("listitem");
  expect(rows.map((row) => row.getAttribute("aria-label"))).toEqual([
    "Launch thread",
    "Follow-up post",
  ]);
  const later = within(rows[1]!);
  const when = clockLabel("2026-10-12T09:00:00.000Z", {
    timeZone: effectiveTimeZone(),
    now: new Date(),
  });
  expect(later.getByText(`Goes out ${when}`)).toBeTruthy();
});

test("a published api item carries its receipt link and a failed one says why, with Retry", async () => {
  feed.get.mockResolvedValue(sample({ shipped: [FEED_PUBLISHED_API, FEED_FAILED_API] }));
  await renderFeed();
  const post = within(shippedRegion().getByRole("listitem", { name: "Launch post" }));
  expect(post.getByText("Posted")).toBeTruthy();
  expect(post.getByText("To X account")).toBeTruthy();
  expect(post.getByRole("link", { name: "Open" }).getAttribute("href")).toBe(
    "https://x.com/i/status/1234567890",
  );
  expect(post.queryByRole("button", { name: "Retry" })).toBeNull();
  const guide = within(shippedRegion().getByRole("listitem", { name: "Launch guide" }));
  expect(guide.getByText("Failed")).toBeTruthy();
  expect(guide.getByText("Rate limited")).toBeTruthy();
  expect(guide.getByText("To Morrow blog")).toBeTruthy();
  expect(guide.getByRole("button", { name: "Retry" })).toBeTruthy();
});

test("Retry queues a failed api item again with its version and moves it to Going out", async () => {
  feed.get.mockResolvedValue(sample({ shipped: [FEED_FAILED_API] }));
  items.retry.mockResolvedValue({
    item: { ...FEED_FAILED_API, status: "authorized", failure: undefined, version: 3 },
  });
  await renderFeed();
  fireEvent.click(
    within(shippedRegion().getByRole("listitem", { name: "Launch guide" })).getByRole("button", {
      name: "Retry",
    }),
  );
  await waitFor(() =>
    expect(shippedRegion().queryByRole("listitem", { name: "Launch guide" })).toBeNull(),
  );
  expect(items.retry).toHaveBeenCalledExactlyOnceWith({
    botId: BOT.id,
    id: "item-failed",
    version: 2,
  });
  const guide = within(within(sendingRegion()).getByRole("listitem", { name: "Launch guide" }));
  expect(guide.getByText("Sending…")).toBeTruthy();
  expect(guide.queryByText("Rate limited")).toBeNull();
  expect(shippedRegion().getByText("Nothing yet.")).toBeTruthy();
});

test("a stale retry reloads the feed and says so on the row", async () => {
  feed.get.mockResolvedValue(sample({ shipped: [FEED_FAILED_API] }));
  items.retry.mockRejectedValue(new ORPCError("CONFLICT", { status: 409 }));
  await renderFeed();
  const guide = within(shippedRegion().getByRole("listitem", { name: "Launch guide" }));
  fireEvent.click(guide.getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(feed.get).toHaveBeenCalledTimes(2));
});

test("standing grants list what they let out, where, today's use and their end, and revoke", async () => {
  const ended = {
    ...GRANT_DRAFTS,
    id: "grant-old",
    createdAt: "2026-08-01T08:00:00.000Z",
    expiresAt: "2026-08-31T08:00:00.000Z",
    usedToday: 0,
  };
  const gone = { ...GRANT_DRAFTS, id: "grant-gone", revokedAt: "2026-10-10T09:00:00.000Z" };
  grants.list.mockResolvedValue({ grants: [GRANT_DRAFTS, ended, gone] });
  grants.revoke.mockResolvedValue({
    grant: { ...GRANT_DRAFTS, revokedAt: "2026-10-11T09:00:00.000Z" },
  });
  await renderFeed();
  openControls();
  const region = within(screen.getByRole("region", { name: "Standing grants" }));
  expect(grants.list).toHaveBeenCalledExactlyOnceWith({ botId: BOT.id });
  const rows = region.getAllByRole("listitem");
  expect(rows).toHaveLength(2);
  const active = within(rows[0]!);
  expect(active.getByText("Drafts")).toBeTruthy();
  expect(active.getByText("To Morrow blog")).toBeTruthy();
  expect(active.getByText("2 of 5 today")).toBeTruthy();
  const until = clockLabel(GRANT_DRAFTS.expiresAt, {
    timeZone: effectiveTimeZone(),
    now: new Date(),
  });
  expect(active.getByText(`Until ${until}`)).toBeTruthy();
  const expired = within(rows[1]!);
  expect(expired.getByText("Expired")).toBeTruthy();
  expect(expired.queryByRole("button", { name: "Revoke" })).toBeNull();

  fireEvent.click(active.getByRole("button", { name: "Revoke" }));
  // The revoked grant leaves; the ended one stays as history.
  await waitFor(() => expect(region.getAllByRole("listitem")).toHaveLength(1));
  expect(grants.revoke).toHaveBeenCalledExactlyOnceWith({ botId: BOT.id, id: "grant-drafts" });
  expect(within(region.getByRole("listitem")).getByText("Expired")).toBeTruthy();
});

test("the feed still reads when grants and connections cannot be listed", async () => {
  grants.list.mockRejectedValue(new Error("offline"));
  connections.list.mockRejectedValue(new Error("offline"));
  feed.get.mockResolvedValue(sample({ shipped: [FEED_PUBLISHED_API] }));
  await renderFeed();
  expect(screen.queryByRole("region", { name: "Standing grants" })).toBeNull();
  // Without names, a destination reads by its target id.
  expect(
    within(shippedRegion().getByRole("listitem", { name: "Launch post" })).getByText("To me"),
  ).toBeTruthy();
});

/* The current API: proposals one tap sends, going out, and the brand. */

const current = (overrides: Partial<MarketingFeed> = {}): MarketingFeed =>
  structuredClone({ ...FEED_NOW, ...overrides });
const goingRegion = () => within(openView("Going out"));
const toast = () => document.querySelector(".cmo-feed-toast");

test("a current API's sections: Needs you by channel as the posts will look, Going out, Shipped", async () => {
  pinClock("2026-10-12T08:00:00.000Z");
  feed.get.mockResolvedValue(current());
  connections.list.mockResolvedValue({
    connections: CONNECTIONS,
    destinations: [...DESTINATIONS, DESTINATION_LINKEDIN],
  });
  await renderFeed();
  expect(stat("Needs you")).toBe("5");
  expect(stat("Shipped")).toBe("3");
  expect(stat("Runs today")).toBe("5 of 40");
  expect(stat("Edit-free")).toBe("86%");
  const needs = waitingRegion();
  // Each queue row names its channel; filters are built from real ledger channels.
  expect(
    within(screen.getByRole("combobox", { name: "Channel" }))
      .getAllByRole("option")
      .map((option) => option.textContent),
  ).toEqual(["All channels", "X", "LinkedIn", "CMS", "Reddit", "Hacker News", "Site"]);
  const x = within(needs.getByRole("listitem", { name: PROPOSED_X.title }));
  expect(x.getByRole("figure", { name: /^X thread preview, \d posts$/ })).toBeTruthy();
  expect(x.getAllByText("Example Co").length).toBeGreaterThan(0);
  expect(x.getByRole("button", { name: "Post" })).toBeTruthy();
  expect(needs.getByRole("button", { name: "Publish" })).toBeTruthy();
  expect(needs.getByRole("link", { name: "Open r/SaaS" })).toBeTruthy();
  expect(needs.getByRole("link", { name: "Open thread" })).toBeTruthy();
  // Going out says when; it is not counted as needing the owner.
  const going = within(goingRegion().getByRole("listitem", { name: GOING_OUT_X.title }));
  const when = clockLabel(GOING_OUT_X.scheduledFor!, {
    timeZone: effectiveTimeZone(),
    now: new Date(),
  });
  expect(going.getByText(`Goes out ${when}`)).toBeTruthy();
  expect(waitingRegion().queryByRole("listitem", { name: GOING_OUT_X.title })).toBeNull();
  // A thread whose second post failed: the head is the receipt.
  const thread = within(
    shippedRegion().getByRole("listitem", { name: SHIPPED_THREAD_INCOMPLETE.title }),
  );
  expect(thread.getByText("Posted · thread incomplete")).toBeTruthy();
  expect(thread.getByText("x · 1204 views · 31 likes")).toBeTruthy();
  expect(thread.getByRole("link", { name: "Open" }).getAttribute("href")).toBe(
    "https://x.com/i/status/1234567891",
  );
  expect(thread.queryByRole("button", { name: "Retry" })).toBeNull();
});

test("an empty Feed says nothing needs you", async () => {
  feed.get.mockResolvedValue(
    current({ needsYou: [], goingOut: [], waiting: [], shipped: [], editFreeRate: null }),
  );
  await renderFeed();
  expect(waitingRegion().getByText("Nothing needs you.")).toBeTruthy();
  expect(screen.queryByRole("region", { name: "Going out" })).toBeNull();
  expect(shippedRegion().getByText("Nothing yet.")).toBeTruthy();
  expect(stat("Needs you")).toBe("0");
});

test("Post approves with the version, says Sending. and moves the post to Going out", async () => {
  feed.get.mockResolvedValue(current());
  items.approve.mockResolvedValue({
    item: {
      ...PROPOSED_X,
      status: "authorized",
      approvedAt: "2026-10-12T08:00:00.000Z",
      version: 2,
    },
  });
  await renderFeed();
  const x = within(waitingRegion().getByRole("listitem", { name: PROPOSED_X.title }));
  fireEvent.click(x.getByRole("button", { name: "Post" }));
  await waitFor(() =>
    expect(waitingRegion().queryByRole("listitem", { name: PROPOSED_X.title })).toBeNull(),
  );
  expect(items.approve).toHaveBeenCalledExactlyOnceWith({
    botId: BOT.id,
    id: PROPOSED_X.id,
    version: 1,
  });
  expect(toast()?.textContent).toBe("Sending.");
  expect(toast()?.getAttribute("role")).toBe("status");
  const going = within(goingRegion().getByRole("listitem", { name: PROPOSED_X.title }));
  expect(going.getByText("Sending…")).toBeTruthy();
  expect(stat("Needs you")).toBe("4");
});

test("a post whose account went away comes back to post by hand, and says so", async () => {
  feed.get.mockResolvedValue(current());
  items.approve.mockResolvedValue({
    item: {
      ...PROPOSED_X,
      status: "waiting",
      path: "handoff",
      destinationId: undefined,
      version: 2,
    },
  });
  await renderFeed();
  const row = () => within(waitingRegion().getByRole("listitem", { name: PROPOSED_X.title }));
  fireEvent.click(row().getByRole("button", { name: "Post" }));
  // The row is drawn afresh for the item the server returned.
  await waitFor(() => expect(row().getByText("X isn’t connected. Post it yourself.")).toBeTruthy());
  expect(row().getByRole("link", { name: "Open X" })).toBeTruthy();
  expect(row().queryByRole("button", { name: "Post" })).toBeNull();
  expect(toast()?.textContent).toBe("");
});

test("Edit saves the new body with the version, in place, and says Saved.", async () => {
  feed.get.mockResolvedValue(current());
  items.edit.mockImplementation(async (input: { body: string }) => ({
    item: { ...PROPOSED_X, body: input.body, bodyHash: "b".repeat(64), version: 2 },
  }));
  await renderFeed();
  const row = () => within(waitingRegion().getByRole("listitem", { name: PROPOSED_X.title }));
  fireEvent.click(row().getByRole("button", { name: "Edit" }));
  fireEvent.input(row().getByRole("textbox", { name: "Edit post" }), {
    target: { value: "One page per launch. That is the trick." },
  });
  fireEvent.click(row().getByRole("button", { name: "Save" }));
  await waitFor(() => expect(row().queryByRole("textbox", { name: "Edit post" })).toBeNull());
  expect(items.edit).toHaveBeenCalledExactlyOnceWith({
    botId: BOT.id,
    id: PROPOSED_X.id,
    version: 1,
    body: "One page per launch. That is the trick.",
  });
  expect(toast()?.textContent).toBe("Saved.");
  expect(row().getByText("One page per launch. That is the trick.")).toBeTruthy();
  // The row the server returned anew is the same row: focus is back on its Edit.
  expect(document.activeElement).toBe(row().getByRole("button", { name: "Edit" }));
  expect(row().getByText("To X · About $0.02")).toBeTruthy();
  // Still first in its group: an edit keeps its place.
  const names = waitingRegion()
    .getAllByRole("listitem")
    .map((item) => item.getAttribute("aria-label"));
  expect(names[0]).toBe(PROPOSED_X.title);
});

test("a stale approve says it changed elsewhere and shows the latest", async () => {
  feed.get.mockResolvedValueOnce(current()).mockResolvedValueOnce(current());
  items.approve.mockRejectedValue(new ORPCError("CONFLICT", { status: 409 }));
  await renderFeed();
  const row = within(waitingRegion().getByRole("listitem", { name: PROPOSED_X.title }));
  fireEvent.click(row.getByRole("button", { name: "Post" }));
  await waitFor(() => expect(feed.get).toHaveBeenCalledTimes(2));
  expect(
    (
      await within(waitingRegion().getByRole("listitem", { name: PROPOSED_X.title })).findByRole(
        "alert",
      )
    ).textContent,
  ).toBe("That changed elsewhere. Showing the latest.");
});

test("a refused approve or edit reads in fixed words, never the server's text", async () => {
  feed.get.mockResolvedValue(current());
  items.approve.mockRejectedValue(
    new ORPCError("BAD_REQUEST", { status: 400, message: "secret body text" }),
  );
  items.edit.mockRejectedValue(new ORPCError("NOT_FOUND", { status: 404 }));
  await renderFeed();
  const row = within(waitingRegion().getByRole("listitem", { name: PROPOSED_X.title }));
  fireEvent.click(row.getByRole("button", { name: "Post" }));
  expect((await row.findByRole("alert")).textContent).toBe("That item can’t change that way.");
  fireEvent.click(row.getByRole("button", { name: "Edit" }));
  fireEvent.input(row.getByRole("textbox", { name: "Edit post" }), {
    target: { value: "A new body." },
  });
  fireEvent.click(row.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(row.getByRole("alert").textContent).toBe("Something went wrong."));
  // The editor stays, with what was typed.
  expect(row.getByRole<HTMLTextAreaElement>("textbox", { name: "Edit post" }).value).toBe(
    "A new body.",
  );
  expect(document.body.textContent).not.toContain("secret body text");
});

test("Not now on a proposal dismisses it with its version", async () => {
  feed.get.mockResolvedValue(current());
  items.dismiss.mockResolvedValue({ item: { ...PROPOSED_X, status: "skipped", version: 2 } });
  await renderFeed();
  const row = within(waitingRegion().getByRole("listitem", { name: PROPOSED_X.title }));
  fireEvent.click(row.getByRole("button", { name: "Not now" }));
  await waitFor(() =>
    expect(waitingRegion().queryByRole("listitem", { name: PROPOSED_X.title })).toBeNull(),
  );
  expect(items.dismiss).toHaveBeenCalledExactlyOnceWith({
    botId: BOT.id,
    id: PROPOSED_X.id,
    version: 1,
  });
  expect(stat("Needs you")).toBe("4");
});

test("an article's Edit page opens its Space page", async () => {
  feed.get.mockResolvedValue(current());
  const onOpenPage = vi.fn();
  render(() => <CmoFeed bot={BOT} onOpenPage={onOpenPage} />);
  await screen.findByLabelText("Feed summary");
  fireEvent.click(waitingRegion().getByRole("button", { name: "Edit page" }));
  expect(onOpenPage).toHaveBeenCalledExactlyOnceWith("page-article");
});

/* Notify me: asked for only when turned on; refused in system settings, it says so. */

function stubNotification(permission: NotificationPermission, answer = permission) {
  const requestPermission = vi.fn(async () => {
    Notification.permission = answer;
    return answer;
  });
  const Notification = { permission, requestPermission } as unknown as {
    permission: NotificationPermission;
    requestPermission: typeof requestPermission;
  };
  vi.stubGlobal("Notification", Notification);
  return requestPermission;
}

const notifySwitch = () => screen.getByRole<HTMLInputElement>("switch");

test("without notifications in this runtime there is no switch", async () => {
  vi.stubGlobal("Notification", undefined);
  await renderFeed();
  expect(screen.queryByRole("switch")).toBeNull();
});

test("Notify me asks for permission only when turned on, and remembers the choice here", async () => {
  localStorage.removeItem("hush.feed.notify");
  const ask = stubNotification("default", "granted");
  await renderFeed();
  const toggle = screen.getByRole<HTMLInputElement>("switch", { name: "Notify me" });
  expect(toggle.checked).toBe(false);
  expect(ask).not.toHaveBeenCalled();
  fireEvent.click(toggle);
  await waitFor(() => expect(notifySwitch().checked).toBe(true));
  expect(ask).toHaveBeenCalledOnce();
  expect(localStorage.getItem("hush.feed.notify")).toBe("1");
  fireEvent.click(notifySwitch());
  await waitFor(() => expect(notifySwitch().checked).toBe(false));
  expect(localStorage.getItem("hush.feed.notify")).toBeNull();
  expect(ask).toHaveBeenCalledOnce();
});

test("a refusal leaves Notify me off and says where to change it", async () => {
  localStorage.removeItem("hush.feed.notify");
  stubNotification("default", "denied");
  await renderFeed();
  fireEvent.click(screen.getByRole("switch", { name: "Notify me" }));
  const off = await screen.findByRole<HTMLInputElement>("switch", {
    name: "Off in system settings",
  });
  expect(off.checked).toBe(false);
  expect(off.disabled).toBe(true);
  expect(localStorage.getItem("hush.feed.notify")).toBeNull();
});

test("a switch turned on before reads on while permission holds", async () => {
  localStorage.setItem("hush.feed.notify", "1");
  stubNotification("granted");
  await renderFeed();
  expect(notifySwitch().checked).toBe(true);
  localStorage.removeItem("hush.feed.notify");
});

test("the Feed's styles take colors, type, spacing and radii from the tokens, and leave previews alone", () => {
  expect(styles).not.toMatch(/#[0-9a-f]{3,8}\b/i);
  expect(styles).not.toMatch(/rgb\(|hsl\(/);
  expect(styles).not.toMatch(/arial|helvetica|system-ui|sans-serif|monospace/i);
  // Every font shorthand is a type-scale size in a role face.
  for (const [, value] of styles.matchAll(/\bfont: ([^;]+);/g))
    expect(value).toMatch(
      /var\(--type-[a-z]+-size\) \/ var\(--type-[a-z]+-leading\) var\(--font(?:-sans|-display)?\)$/,
    );
  expect(styles).toMatch(/\.cmo-feed-group > h4 \{/);
  expect(styles).toMatch(/:where\(:not\(\.post-preview \*\)\)/);
});

test("a refused Post reloads the feed, since the refusal may have moved the item on", async () => {
  // An article whose page changed goes stale as approve refuses it: gone on the reload.
  const stale = current();
  stale.needsYou = stale.needsYou?.filter((item) => item.id !== PROPOSED_X.id);
  feed.get.mockResolvedValueOnce(current()).mockResolvedValueOnce(stale);
  items.approve.mockRejectedValue(new ORPCError("BAD_REQUEST", { status: 400 }));
  await renderFeed();
  const row = within(waitingRegion().getByRole("listitem", { name: PROPOSED_X.title }));
  fireEvent.click(row.getByRole("button", { name: "Post" }));
  await waitFor(() => expect(feed.get).toHaveBeenCalledTimes(2));
  await waitFor(() =>
    expect(waitingRegion().queryByRole("listitem", { name: PROPOSED_X.title })).toBeNull(),
  );
  expect(toast()?.textContent).toBe("That item can’t change that way.");
  expect(stat("Needs you")).toBe("4");
});

test("a refused edit leaves the feed as it is", async () => {
  feed.get.mockResolvedValue(current());
  items.edit.mockRejectedValue(new ORPCError("BAD_REQUEST", { status: 400 }));
  await renderFeed();
  const row = within(waitingRegion().getByRole("listitem", { name: PROPOSED_X.title }));
  fireEvent.click(row.getByRole("button", { name: "Edit" }));
  fireEvent.input(row.getByRole("textbox", { name: "Edit post" }), {
    target: { value: "A new body." },
  });
  fireEvent.click(row.getByRole("button", { name: "Save" }));
  expect((await row.findByRole("alert")).textContent).toBe("That item can’t change that way.");
  expect(feed.get).toHaveBeenCalledOnce();
});

test("an open editor keeps what was typed while other rows move and the feed reloads", async () => {
  feed.get.mockResolvedValue(current());
  items.dismiss.mockResolvedValue({
    item: { ...PROPOSED_LINKEDIN, status: "skipped", version: 2 },
  });
  items.approve.mockRejectedValue(new ORPCError("CONFLICT", { status: 409 }));
  await renderFeed();
  const x = within(waitingRegion().getByRole("listitem", { name: PROPOSED_X.title }));
  fireEvent.click(x.getByRole("button", { name: "Edit" }));
  const box = x.getByRole<HTMLTextAreaElement>("textbox", { name: "Edit post" });
  fireEvent.input(box, { target: { value: "Typed, not saved yet." } });
  // Another row leaves Needs you.
  const linkedin = within(waitingRegion().getByRole("listitem", { name: PROPOSED_LINKEDIN.title }));
  fireEvent.click(linkedin.getByRole("button", { name: "Not now" }));
  await waitFor(() =>
    expect(waitingRegion().queryByRole("listitem", { name: PROPOSED_LINKEDIN.title })).toBeNull(),
  );
  expect(box.isConnected).toBe(true);
  expect(box.value).toBe("Typed, not saved yet.");
  // Another row's stale Publish reloads everything.
  fireEvent.click(waitingRegion().getByRole("button", { name: "Publish" }));
  await waitFor(() => expect(feed.get).toHaveBeenCalledTimes(2));
  await waitFor(() =>
    expect(waitingRegion().getByRole("listitem", { name: PROPOSED_LINKEDIN.title })).toBeTruthy(),
  );
  expect(box.isConnected).toBe(true);
  expect(box.value).toBe("Typed, not saved yet.");
});

test("the Feed notes how many posts the owner has seen need them", async () => {
  noteNeedsYou(BOT.id, 0);
  feed.get.mockResolvedValue(current());
  items.dismiss.mockResolvedValue({ item: { ...PROPOSED_X, status: "skipped", version: 2 } });
  await renderFeed();
  expect(needsYouNoted(BOT.id)).toBe(5);
  const row = within(waitingRegion().getByRole("listitem", { name: PROPOSED_X.title }));
  fireEvent.click(row.getByRole("button", { name: "Not now" }));
  await waitFor(() => expect(needsYouNoted(BOT.id)).toBe(4));
});

test("an approved post that carries a time says when it goes out, and Sending… once due", async () => {
  pinClock("2026-10-12T08:00:00.000Z");
  const at = "2026-10-12T10:30:00.000Z";
  feed.get.mockResolvedValue(current({ needsYou: [{ ...PROPOSED_X, scheduledFor: at }] }));
  // Approve keeps the proposal's time: authorized, waiting for it.
  items.approve.mockResolvedValue({
    item: { ...PROPOSED_X, scheduledFor: at, status: "authorized", version: 2 },
  });
  await renderFeed();
  const when = clockLabel(at, { timeZone: effectiveTimeZone(), now: new Date() });
  const row = within(waitingRegion().getByRole("listitem", { name: PROPOSED_X.title }));
  fireEvent.click(row.getByRole("button", { name: `Post at ${when}` }));
  const going = within(
    await within(openView("Going out")).findByRole("listitem", {
      name: PROPOSED_X.title,
    }),
  );
  expect(going.getByText(`Goes out ${when}`)).toBeTruthy();
  expect(going.queryByText("Sending…")).toBeNull();
});

test("a held post past its time reads Sending…", async () => {
  pinClock("2026-10-12T16:00:00.000Z");
  feed.get.mockResolvedValue(current());
  await renderFeed();
  const going = within(goingRegion().getByRole("listitem", { name: GOING_OUT_X.title }));
  expect(going.getByText("Sending…")).toBeTruthy();
  expect(going.queryByText(/^Goes out/)).toBeNull();
});

test("a draft the blog keeps under the drafts grant reads CMS draft", async () => {
  const draft: MarketingItem = {
    ...FEED_FAILED_API,
    id: "item-cms-draft",
    status: "draft",
    failure: undefined,
    grantId: GRANT_DRAFTS.id,
    title: "Launch notes",
  };
  feed.get.mockResolvedValue(current({ shipped: [draft] }));
  await renderFeed();
  const row = within(shippedRegion().getByRole("listitem", { name: "Launch notes" }));
  expect(row.getByText("CMS draft")).toBeTruthy();
  expect(row.queryByText("Draft")).toBeNull();
  expect(row.queryByRole("button", { name: "Retry" })).toBeNull();
});

test("the Feed reads again when a run of its CMO completed", async () => {
  const { setProps } = renderWithProps(CmoFeed, { bot: BOT, epoch: 0 });
  await screen.findByLabelText("Feed summary");
  expect(feed.get).toHaveBeenCalledTimes(1);
  expect(stat("Needs you")).toBe("2");
  feed.get.mockResolvedValue(current());
  setProps({ epoch: 1 });
  await waitFor(() => expect(stat("Needs you")).toBe("5"));
  expect(feed.get).toHaveBeenCalledTimes(2);
  expect(feed.get).toHaveBeenLastCalledWith({ botId: BOT.id });
});

/* Autopilot in the Feed: the card, Going out you can stop, receipts that say who let them out. */

const autopilotRegion = () => {
  openControls();
  return screen.getByRole("region", { name: /^Autopilot/ });
};

test("an older API has no Autopilot card; the Feed reads as before", async () => {
  await renderFeed();
  expect(autopilot.get).toHaveBeenCalledExactlyOnceWith({ botId: BOT.id });
  expect(screen.queryByRole("region", { name: /^Autopilot/ })).toBeNull();
  expect(screen.getByRole("region", { name: "Needs you" })).toBeTruthy();
});

test("the Autopilot card sits above the sections", async () => {
  autopilot.get.mockResolvedValue(structuredClone(AUTOPILOT_ON));
  feed.get.mockResolvedValue(current());
  await renderFeed();
  const card = await waitFor(autopilotRegion);
  const needs = screen.getByRole("region", { name: "Needs you" });
  expect(card.compareDocumentPosition(needs) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(within(card).getByRole("heading", { level: 3 }).textContent).toBe("Autopilot · On");
});

test("the card reads again with the ledger when a run of its CMO completed", async () => {
  autopilot.get.mockResolvedValue(structuredClone(AUTOPILOT_ON));
  const { setProps } = renderWithProps(CmoFeed, { bot: BOT, epoch: 0 });
  await screen.findByLabelText("Feed summary");
  expect(autopilot.get).toHaveBeenCalledTimes(1);
  setProps({ epoch: 1 });
  await waitFor(() => expect(autopilot.get).toHaveBeenCalledTimes(2));
});

test("without a model the card says queued posts still go out", async () => {
  autopilot.get.mockResolvedValue(structuredClone(AUTOPILOT_ON));
  render(() => <CmoFeed bot={BOT} modelConnected={false} />);
  const card = await waitFor(autopilotRegion);
  expect(
    within(card).getByText(
      "No model is connected, so nothing new is written. Queued posts still go out.",
    ),
  ).toBeTruthy();
});

test("an autopilot post in Going out shows as it will post, with Stop, Edit and Post now", async () => {
  pinClock("2026-10-12T12:00:00.000Z");
  feed.get.mockResolvedValue(current({ goingOut: [QUEUED_X, GOING_OUT_X] }));
  await renderFeed();
  const going = within(goingRegion().getByRole("listitem", { name: QUEUED_X.title }));
  expect(going.getByRole("figure", { name: "X post preview" })).toBeTruthy();
  const when = clockLabel(QUEUED_X.scheduledFor!, {
    timeZone: effectiveTimeZone(),
    now: new Date(),
  });
  expect(going.getByText(`Goes out ${when} · in 2 h 30 m`)).toBeTruthy();
  for (const name of ["Stop", "Edit", "Post now"])
    expect(going.getByRole("button", { name })).toBeTruthy();
  // The owner's approved post with a time keeps its receipt: no Stop.
  const approved = within(goingRegion().getByRole("listitem", { name: GOING_OUT_X.title }));
  expect(approved.queryByRole("button", { name: "Stop" })).toBeNull();
  expect(approved.getByText(/^Goes out /)).toBeTruthy();
});

test("Stop moves the post to Needs you, held You stopped it, and says so", async () => {
  pinClock("2026-10-12T12:00:00.000Z");
  feed.get.mockResolvedValue(current({ goingOut: [QUEUED_X] }));
  const stopped: MarketingItem = {
    ...QUEUED_X,
    status: "proposed",
    needs: "stopped",
    stoppedAt: "2026-10-12T12:00:00.000Z",
    scheduledFor: undefined,
    version: 2,
  };
  items.stop.mockResolvedValue({ item: stopped });
  await renderFeed();
  const going = within(goingRegion().getByRole("listitem", { name: QUEUED_X.title }));
  fireEvent.click(going.getByRole("button", { name: "Stop" }));
  const held = within(await waitingRegion().findByRole("listitem", { name: QUEUED_X.title }));
  expect(held.getByText("You stopped it")).toBeTruthy();
  expect(held.getByRole("button", { name: "Post" })).toBeTruthy();
  expect(items.stop).toHaveBeenCalledExactlyOnceWith({
    botId: BOT.id,
    id: QUEUED_X.id,
    version: 1,
  });
  expect(screen.queryByRole("region", { name: "Going out" })).toBeNull();
  expect(toast()?.textContent).toBe("Stopped. It’s in Needs you.");
});

test("Edit keeps an autopilot post in Going out with its time, and says when it goes", async () => {
  pinClock("2026-10-12T12:00:00.000Z");
  feed.get.mockResolvedValue(current({ goingOut: [QUEUED_X] }));
  items.edit.mockImplementation(async (input: { body: string }) => ({
    item: { ...QUEUED_X, body: input.body, version: 2 },
  }));
  await renderFeed();
  const row = () => within(goingRegion().getByRole("listitem", { name: QUEUED_X.title }));
  fireEvent.click(row().getByRole("button", { name: "Edit" }));
  fireEvent.input(row().getByRole("textbox", { name: "Edit post" }), {
    target: { value: "Proof first." },
  });
  fireEvent.click(row().getByRole("button", { name: "Save" }));
  await waitFor(() => expect(row().queryByRole("textbox")).toBeNull());
  const when = clockLabel(QUEUED_X.scheduledFor!, {
    timeZone: effectiveTimeZone(),
    now: new Date(),
  });
  expect(toast()?.textContent).toBe(`Saved. It goes out ${when}.`);
  expect(row().getByRole("button", { name: "Stop" })).toBeTruthy();
});

test("Post now sends it as the owner's approval: a receipt, Sending…", async () => {
  pinClock("2026-10-12T12:00:00.000Z");
  feed.get.mockResolvedValue(current({ goingOut: [QUEUED_X] }));
  items.postNow.mockResolvedValue({
    item: {
      ...QUEUED_X,
      status: "authorized",
      approvedAt: "2026-10-12T12:00:00.000Z",
      scheduledFor: undefined,
      version: 2,
    },
  });
  await renderFeed();
  fireEvent.click(
    within(goingRegion().getByRole("listitem", { name: QUEUED_X.title })).getByRole("button", {
      name: "Post now",
    }),
  );
  await waitFor(() => expect(toast()?.textContent).toBe("Sending."));
  const row = within(goingRegion().getByRole("listitem", { name: QUEUED_X.title }));
  expect(row.getByText("Sending…")).toBeTruthy();
  expect(row.queryByRole("button", { name: "Stop" })).toBeNull();
});

test("keyboard: focus follows the row through Stop, Publish now and Take down", async () => {
  pinClock("2026-10-12T12:00:00.000Z");
  feed.get.mockResolvedValue(
    current({ goingOut: [QUEUED_X, QUEUED_ARTICLE], shipped: [SHIPPED_AUTOPILOT_X] }),
  );
  items.stop.mockResolvedValue({
    item: {
      ...QUEUED_X,
      status: "proposed",
      needs: "stopped",
      scheduledFor: undefined,
      version: 2,
    },
  });
  items.postNow.mockResolvedValue({
    item: {
      ...QUEUED_ARTICLE,
      status: "authorized",
      approvedAt: "2026-10-12T12:00:00.000Z",
      scheduledFor: undefined,
      version: 2,
    },
  });
  items.takeDown.mockResolvedValue({
    item: {
      ...SHIPPED_AUTOPILOT_X,
      status: "removed",
      takenDownAt: "2026-10-12T12:00:00.000Z",
      version: 2,
    },
  });
  await renderFeed();
  /** Presses a row's button from the keyboard: it has focus, then it activates. */
  const press = (button: HTMLElement) => {
    button.focus();
    fireEvent.click(button);
  };

  // Stop: the button is gone with the row, which now stands in Needs you; focus is on it there.
  press(
    within(goingRegion().getByRole("listitem", { name: QUEUED_X.title })).getByRole("button", {
      name: "Stop",
    }),
  );
  await waitFor(() => expect(stat("Needs you")).toBe("6"));
  await waitFor(() =>
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Going out" })),
  );
  expect(waitingRegion().getByRole("listitem", { name: QUEUED_X.title })).toBeTruthy();

  // Publish now: the post becomes its receipt, in place; focus is on the receipt.
  press(
    within(goingRegion().getByRole("listitem", { name: QUEUED_ARTICLE.title })).getByRole(
      "button",
      { name: "Publish now" },
    ),
  );
  await waitFor(() =>
    expect(document.activeElement).toBe(
      goingRegion().getByRole("listitem", { name: QUEUED_ARTICLE.title }),
    ),
  );
  expect(
    goingRegion()
      .getByRole("listitem", { name: QUEUED_ARTICLE.title })
      .classList.contains("cmo-feed-receipt"),
  ).toBe(true);

  // Take down: Cancel has focus in the dialog; once deleted, focus is on the receipt it leaves.
  press(
    within(shippedRegion().getByRole("listitem", { name: SHIPPED_AUTOPILOT_X.title })).getByRole(
      "button",
      { name: "Take down" },
    ),
  );
  const dialog = within(screen.getByRole("dialog", { name: "Delete this post from X?" }));
  expect(document.activeElement).toBe(dialog.getByRole("button", { name: "Cancel" }));
  press(dialog.getByRole("button", { name: "Delete" }));
  const receipt = shippedRegion().getByRole("listitem", { name: SHIPPED_AUTOPILOT_X.title });
  await waitFor(() =>
    expect(within(receipt).queryByRole("button", { name: "Take down" })).toBeNull(),
  );
  expect(document.activeElement).toBe(receipt);
});

test("a receipt says who let it out: autopilot, you, or nothing for a draft or the owner's copy", async () => {
  const draft: MarketingItem = {
    ...FEED_FAILED_API,
    id: "item-cms-draft",
    status: "draft",
    failure: undefined,
    grantId: GRANT_DRAFTS.id,
    title: "Launch notes",
    publishedAt: "2026-10-11T09:00:00.000Z",
  };
  feed.get.mockResolvedValue(
    current({ shipped: [SHIPPED_AUTOPILOT_X, SHIPPED_ARTICLE, draft, ...FEED_SHIPPED] }),
  );
  await renderFeed();
  const options = { timeZone: effectiveTimeZone(), now: new Date() };
  const meta = (title: string) =>
    shippedRegion().getByRole("listitem", { name: title }).querySelector(".cmo-feed-receipt-meta")
      ?.textContent;
  expect(meta(SHIPPED_AUTOPILOT_X.title)).toContain(
    `${clockLabel(SHIPPED_AUTOPILOT_X.publishedAt!, options)} · autopilot`,
  );
  expect(meta(SHIPPED_ARTICLE.title)).toContain(
    `${clockLabel(SHIPPED_ARTICLE.publishedAt!, options)} · you approved`,
  );
  expect(meta("Launch notes")).not.toMatch(/autopilot|you approved/);
  expect(meta("Show HN: Morrow")).not.toMatch(/autopilot|you approved/);
});

test("Take down asks first, by kind: a post, a thread, an article", async () => {
  feed.get.mockResolvedValue(
    current({ shipped: [SHIPPED_AUTOPILOT_X, SHIPPED_AUTOPILOT_THREAD, SHIPPED_ARTICLE] }),
  );
  await renderFeed();
  const cases: [string, string, string, string][] = [
    [SHIPPED_AUTOPILOT_X.title, "Delete this post from X?", "It can’t be restored.", "Delete"],
    [
      SHIPPED_AUTOPILOT_THREAD.title,
      "Delete this thread from X?",
      "It can’t be restored.",
      "Delete",
    ],
    [
      SHIPPED_ARTICLE.title,
      "Unpublish this article?",
      "It goes back to draft on Morrow blog.",
      "Unpublish",
    ],
  ];
  for (const [title, question, body, confirm] of cases) {
    const row = within(shippedRegion().getByRole("listitem", { name: title }));
    fireEvent.click(row.getByRole("button", { name: "Take down" }));
    const dialog = within(screen.getByRole("dialog", { name: question }));
    expect(dialog.getByText(body)).toBeTruthy();
    expect(dialog.getByRole("button", { name: confirm })).toBeTruthy();
    // The safe choice has focus.
    expect(document.activeElement).toBe(dialog.getByRole("button", { name: "Cancel" }));
    fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  }
  expect(items.takeDown).not.toHaveBeenCalled();
});

test("Delete takes the post down: it reads Taken down, with no Take down left", async () => {
  feed.get.mockResolvedValue(current({ shipped: [SHIPPED_AUTOPILOT_X] }));
  const taken = "2026-10-12T12:05:00.000Z";
  items.takeDown.mockResolvedValue({
    item: { ...SHIPPED_AUTOPILOT_X, status: "removed", takenDownAt: taken, version: 2 },
  });
  await renderFeed();
  fireEvent.click(
    within(shippedRegion().getByRole("listitem", { name: SHIPPED_AUTOPILOT_X.title })).getByRole(
      "button",
      { name: "Take down" },
    ),
  );
  fireEvent.click(
    within(screen.getByRole("dialog", { name: "Delete this post from X?" })).getByRole("button", {
      name: "Delete",
    }),
  );
  // The row is drawn anew for the item the server returned.
  const row = () =>
    within(shippedRegion().getByRole("listitem", { name: SHIPPED_AUTOPILOT_X.title }));
  const when = clockLabel(taken, { timeZone: effectiveTimeZone(), now: new Date() });
  await waitFor(() => expect(row().getByText(`Taken down ${when}`)).toBeTruthy());
  expect(items.takeDown).toHaveBeenCalledExactlyOnceWith({
    botId: BOT.id,
    id: SHIPPED_AUTOPILOT_X.id,
    version: SHIPPED_AUTOPILOT_X.version,
  });
  expect(row().queryByRole("button", { name: "Take down" })).toBeNull();
  // The post is gone: nothing to open.
  expect(row().queryByRole("link", { name: "Open" })).toBeNull();
});

test("a failed take down says why by its reason, in fixed words", async () => {
  feed.get.mockResolvedValue(current({ shipped: [SHIPPED_AUTOPILOT_X, SHIPPED_ARTICLE] }));
  items.takeDown
    .mockRejectedValueOnce(
      new ORPCError("TAKE_DOWN_FAILED", { status: 502, data: { reason: "auth" }, message: "x" }),
    )
    .mockRejectedValueOnce(
      new ORPCError("TAKE_DOWN_FAILED", { status: 502, data: { reason: "provider" } }),
    );
  await renderFeed();
  const takeDown = async (title: string, confirm: string) => {
    fireEvent.click(
      within(shippedRegion().getByRole("listitem", { name: title })).getByRole("button", {
        name: "Take down",
      }),
    );
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: confirm }));
    await waitFor(() => expect(items.takeDown).toHaveBeenCalled());
  };
  await takeDown(SHIPPED_AUTOPILOT_X.title, "Delete");
  await waitFor(() => expect(toast()?.textContent).toBe("Reconnect X to take it down."));
  await takeDown(SHIPPED_ARTICLE.title, "Unpublish");
  await waitFor(() => expect(toast()?.textContent).toBe("Couldn’t take it down. Try again."));
  // Still there to try again.
  expect(
    within(shippedRegion().getByRole("listitem", { name: SHIPPED_ARTICLE.title })).getByRole(
      "button",
      { name: "Take down" },
    ),
  ).toBeTruthy();
});

test("no Take down on a CMS that can't unpublish, nor on a thread with only its head kept", async () => {
  connections.list.mockResolvedValue({
    connections: CONNECTIONS,
    destinations: DESTINATIONS.map((destination) =>
      destination.kind === "cms" ? { ...destination, provider: "shopify" as const } : destination,
    ),
  });
  feed.get.mockResolvedValue(
    current({
      shipped: [SHIPPED_ARTICLE, { ...SHIPPED_AUTOPILOT_THREAD, remoteParts: undefined }],
    }),
  );
  await renderFeed();
  await waitFor(() => expect(connections.list).toHaveBeenCalled());
  expect(shippedRegion().queryByRole("button", { name: "Take down" })).toBeNull();
});

test("standing grants list card grants only, never an autopilot mandate", async () => {
  grants.list.mockResolvedValue({ grants: [GRANT_DRAFTS, MANDATE_X] });
  await renderFeed();
  await screen.findByLabelText("Feed summary");
  openControls();
  const region = within(await screen.findByRole("region", { name: "Standing grants" }));
  expect(region.getAllByRole("listitem")).toHaveLength(1);
  expect(region.getByText("Drafts")).toBeTruthy();
  expect(region.queryByText("X autopilot")).toBeNull();
});

test("the narrow layout stacks a row's name and button over its words, and the sheet's selects", () => {
  const narrow = styles.slice(styles.indexOf("@container feed (width < 520px)"));
  expect(narrow).toMatch(/\.autopilot-row \{\s*grid-template-columns: minmax\(0, 1fr\) auto;/);
  expect(narrow).toMatch(/\.autopilot-row-text \{\s*grid-column: 1 \/ -1;/);
  expect(styles).toMatch(/@media \(width < 520px\) \{[^}]*\.autopilot-sheet-head/);
  expect(styles).toMatch(/\.autopilot-select select \{\s*inline-size: 100%;/);
  // Every row and sheet block can shrink: nothing forces the Feed wider than its stage.
  for (const rule of [".autopilot-card {", ".autopilot-choices {", ".autopilot-channel {"])
    expect(styles.slice(styles.indexOf(rule), styles.indexOf("}", styles.indexOf(rule)))).toMatch(
      /min-inline-size: 0;/,
    );
});

test("an open editor on an autopilot post in Going out keeps what was typed through a reload", async () => {
  pinClock("2026-10-12T12:00:00.000Z");
  feed.get.mockResolvedValue(current({ goingOut: [QUEUED_X] }));
  await renderFeed();
  const row = () => within(goingRegion().getByRole("listitem", { name: QUEUED_X.title }));
  fireEvent.click(row().getByRole("button", { name: "Edit" }));
  const box = row().getByRole<HTMLTextAreaElement>("textbox", { name: "Edit post" });
  fireEvent.input(box, { target: { value: "Typed, not saved yet." } });
  // The window comes back: the ledger reads anew, every row a new object.
  window.dispatchEvent(new Event("focus"));
  await waitFor(() => expect(feed.get).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(row().getByRole("button", { name: "Save" })).toBeTruthy());
  expect(box.isConnected).toBe(true);
  expect(box.value).toBe("Typed, not saved yet.");
});

test("a large queue starts bounded, searches beyond the first page, and loads more on demand", async () => {
  const proposals = Array.from({ length: 30 }, (_, index) => ({
    ...PROPOSED_X,
    id: `proposal-${index}`,
    title: `Proposal ${index + 1}`,
    body: index === 24 ? "A distinctive product detail." : `Launch idea ${index + 1}.`,
  }));
  feed.get.mockResolvedValue(
    current({ needsYou: proposals, waiting: [], goingOut: [], shipped: [] }),
  );
  await renderFeed();
  const queue = () => within(screen.getByRole("region", { name: "Needs you" }));
  expect(queue().getAllByRole("listitem")).toHaveLength(12);
  expect(queue().queryByRole("figure")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /Show more/ }));
  expect(queue().getAllByRole("listitem")).toHaveLength(24);
  const search = screen.getByRole("searchbox", { name: "Search feed" });
  fireEvent.input(search, { target: { value: "distinctive" } });
  expect(queue().getAllByRole("listitem")).toHaveLength(1);
  expect(queue().getByRole("listitem", { name: "Proposal 25" })).toBeTruthy();
  fireEvent.click(queue().getByRole("button", { name: "Review Proposal 25" }));
  expect(queue().getByRole("figure", { name: "X post preview" })).toBeTruthy();
  fireEvent.input(search, { target: { value: "no such draft" } });
  expect(queue().getByText("No matching items.")).toBeTruthy();
  fireEvent.click(queue().getByRole("button", { name: "Clear filters" }));
  expect(queue().getAllByRole("listitem")).toHaveLength(12);
  expect(feed.get).toHaveBeenCalledTimes(1);
  expect(items.approve).not.toHaveBeenCalled();
});

test("an unfinished edit survives folding, channel filters and history without changing the approved version", async () => {
  feed.get.mockResolvedValue(current());
  items.edit.mockResolvedValue({
    item: { ...PROPOSED_X, body: "Owner's exact new copy.", version: 2 },
  });
  await renderFeed();
  const row = waitingRegion().getByRole("listitem", { name: PROPOSED_X.title });
  fireEvent.click(within(row).getByRole("button", { name: "Edit" }));
  const editor = within(row).getByRole<HTMLTextAreaElement>("textbox", { name: "Edit post" });
  fireEvent.input(editor, { target: { value: "Owner's exact new copy." } });
  fireEvent.click(within(row).getByRole("button", { name: `Review ${PROPOSED_X.title}` }));
  fireEvent.change(screen.getByRole("combobox", { name: "Channel" }), {
    target: { value: "linkedin" },
  });
  fireEvent.click(screen.getByRole("button", { name: "History" }));
  expect(screen.queryByRole("textbox", { name: "Edit post" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Needs you" }));
  fireEvent.change(screen.getByRole("combobox", { name: "Channel" }), { target: { value: "all" } });
  fireEvent.click(within(row).getByRole("button", { name: `Review ${PROPOSED_X.title}` }));
  expect(within(row).getByRole("textbox", { name: "Edit post" })).toBe(editor);
  expect(editor.value).toBe("Owner's exact new copy.");
  expect(items.edit).not.toHaveBeenCalled();
  expect(items.approve).not.toHaveBeenCalled();
  fireEvent.click(within(row).getByRole("button", { name: "Save" }));
  await waitFor(() =>
    expect(items.edit).toHaveBeenCalledExactlyOnceWith({
      botId: BOT.id,
      id: PROPOSED_X.id,
      version: PROPOSED_X.version,
      body: "Owner's exact new copy.",
    }),
  );
});

test("a handoff link survives a view change before its explicit receipt is saved", async () => {
  await renderFeed();
  const row = waitingRegion().getByRole("listitem", { name: "Launch post" });
  fireEvent.click(within(row).getByRole("button", { name: "I posted it" }));
  const input = within(row).getByRole<HTMLInputElement>("textbox", { name: "Link to Launch post" });
  fireEvent.input(input, { target: { value: "https://x.com/example/status/1234567890" } });
  fireEvent.click(screen.getByRole("button", { name: "History" }));
  fireEvent.click(screen.getByRole("button", { name: "Needs you" }));
  expect(within(row).getByRole("textbox", { name: "Link to Launch post" })).toBe(input);
  expect(input.value).toBe("https://x.com/example/status/1234567890");
  expect(items.markPosted).not.toHaveBeenCalled();
});

test("history filters receipts and reveals the exact stored copy without an external action", async () => {
  feed.get.mockResolvedValue(current({ shipped: [FEED_PUBLISHED_API, FEED_FAILED_API] }));
  await renderFeed();
  fireEvent.click(screen.getByRole("button", { name: "History" }));
  fireEvent.change(screen.getByRole("combobox", { name: "Status" }), {
    target: { value: "failed" },
  });
  const history = within(screen.getByRole("region", { name: "History" }));
  expect(history.getAllByRole("listitem")).toHaveLength(1);
  fireEvent.click(history.getByRole("button", { name: `View ${FEED_FAILED_API.title}` }));
  expect(history.getByText(FEED_FAILED_API.body)).toBeTruthy();
  expect(history.getByText(`Version ${FEED_FAILED_API.version}`)).toBeTruthy();
  expect(history.getByRole("button", { name: "Retry" })).toBeTruthy();
  expect(items.retry).not.toHaveBeenCalled();
});

test("paused and blocked automation remains visible while its settings are folded", async () => {
  autopilot.get.mockResolvedValue({
    ...structuredClone(AUTOPILOT_ON),
    settings: { ...AUTOPILOT_ON.settings, pausedAt: "2026-10-12T12:00:00.000Z" },
  });
  await renderFeed();
  const controls = screen.getByRole("button", { name: "Feed controls" });
  expect(controls.getAttribute("aria-expanded")).toBe("false");
  expect(controls.textContent).toContain("Autopilot paused");
  expect(controls.hasAttribute("data-attention")).toBe(true);
  expect(screen.queryByRole("region", { name: /^Autopilot/ })).toBeNull();
  fireEvent.click(controls);
  expect(screen.getByRole("region", { name: /^Autopilot/ })).toBeTruthy();
});

test.each(["view", "search"])(
  "a pending edit does not steal focus after the owner moves to another %s",
  async (destination) => {
    let saved!: (value: { item: MarketingItem }) => void;
    items.edit.mockImplementation(
      () =>
        new Promise((resolve) => {
          saved = resolve;
        }),
    );
    feed.get.mockResolvedValue(current());
    await renderFeed();
    const row = waitingRegion().getByRole("listitem", { name: PROPOSED_X.title });
    fireEvent.click(within(row).getByRole("button", { name: "Edit" }));
    const editor = within(row).getByRole<HTMLTextAreaElement>("textbox", { name: "Edit post" });
    fireEvent.input(editor, { target: { value: "Revised launch copy." } });
    const save = within(row).getByRole("button", { name: "Save" });
    save.focus();
    fireEvent.click(save);
    const next =
      destination === "view"
        ? screen.getByRole("button", { name: "History" })
        : screen.getByRole("searchbox", { name: "Search feed" });
    next.focus();
    if (destination === "view") fireEvent.click(next);
    else fireEvent.input(next, { target: { value: "Launch" } });
    saved({ item: { ...PROPOSED_X, body: "Revised launch copy.", version: 2 } });
    await waitFor(() => expect(editor.isConnected).toBe(false));
    expect(document.activeElement).toBe(next);
    expect(items.edit).toHaveBeenCalledExactlyOnceWith({
      botId: BOT.id,
      id: PROPOSED_X.id,
      version: PROPOSED_X.version,
      body: "Revised launch copy.",
    });
  },
);

test("removing a channel's last item keeps its selected filter visible and recoverable", async () => {
  feed.get.mockResolvedValue(
    current({ needsYou: [PROPOSED_X, PROPOSED_LINKEDIN], goingOut: [], shipped: [], waiting: [] }),
  );
  items.dismiss.mockResolvedValue({ item: { ...PROPOSED_X, status: "skipped", version: 2 } });
  await renderFeed();
  const channel = screen.getByRole<HTMLSelectElement>("combobox", { name: "Channel" });
  fireEvent.change(channel, { target: { value: "x" } });
  const row = waitingRegion().getByRole("listitem", { name: PROPOSED_X.title });
  fireEvent.click(within(row).getByRole("button", { name: "Not now" }));
  await screen.findByText("No matching items.");
  expect(channel.value).toBe("x");
  expect(channel.selectedOptions[0]?.textContent).toBe("X");
  fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
  expect(channel.value).toBe("all");
  expect(screen.getByRole("listitem", { name: PROPOSED_LINKEDIN.title })).toBeTruthy();
});
