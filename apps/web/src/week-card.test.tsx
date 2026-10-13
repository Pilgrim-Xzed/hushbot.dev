import type { WeeklyReview } from "@hush/contracts";
import { fireEvent, render, screen, within } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CmoFeed } from "./CmoFeed";
import styles from "./cmo-feed.css?raw";
import { weekRange } from "./lib/cmo-results";
import { setTimeZonePreference } from "./lib/time-zone";
import { AUTOPILOT_ON } from "./test-autopilot";
import { BOT, LAST_MONDAY, NOW, REVIEW, weeklyFeed } from "./test-weekly";
import { WeekCard } from "./WeekCard";

const feed = vi.hoisted(() => ({ get: vi.fn() }));
const grants = vi.hoisted(() => ({ list: vi.fn() }));
const connections = vi.hoisted(() => ({ list: vi.fn() }));
const autopilot = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("./lib/rpc", () => ({ rpc: { feed, grants, connections, autopilot } }));

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  setTimeZonePreference("UTC");
  feed.get.mockImplementation(async () => weeklyFeed());
  grants.list.mockResolvedValue({ grants: [] });
  connections.list.mockResolvedValue({ connections: [], destinations: [] });
  autopilot.get.mockRejectedValue(new Error("older API"));
});

afterEach(() => {
  setTimeZonePreference(null);
  vi.useRealTimers();
});

const card = () => within(screen.getByRole("region", { name: /^(This week|Latest review)/ }));
const line = (term: string) => card().getByText(term, { selector: "dt" }).nextElementSibling;

describe("WeekCard", () => {
  it("says last week by channel, what was tried and learned, and this week's plan (A§2.8)", () => {
    render(() => <WeekCard feed={weeklyFeed()} now={NOW} />);
    const heading = screen.getByRole("heading", { level: 3 });
    expect(heading.textContent).toBe(`This week · review of ${weekRange(LAST_MONDAY)}`);
    const channels = within(card().getByRole("list", { name: "Last week by channel" }))
      .getAllByRole("listitem")
      .map((item) => item.textContent);
    expect(channels).toEqual([
      "X 12 out · 2.9% engaged · 4,210 views",
      "LinkedIn 3 out",
      "Articles 1 out · 85 visits so far",
    ]);
    expect(line("Tried")?.textContent).toBe(
      "Open each post with a question — better, 3.6% vs 2.6%",
    );
    expect(line("Learned")?.textContent).toBe(
      "Questions draw replies; links in the first post don't.",
    );
    expect(line("Now")?.textContent).toBe("Post at 8:30 AM instead of noon on X, until Oct 18");
    expect(line("Plan")?.textContent).toBe(
      "X 14 · LinkedIn 3 · Articles 2 · Topics: setup in 5 minutes, pricing clarity",
    );
    expect(document.querySelector(".week-card-ask")?.textContent).toBe(
      "Your CMO suggests: Allow 3 X posts a day.",
    );
  });

  it("words the verdict, and says too few posts without rates", () => {
    const tried = REVIEW.tried;
    if (!tried) throw new Error("fixture");
    const review: WeeklyReview = { ...REVIEW, tried: { ...tried, verdict: "too_few" } };
    render(() => <WeekCard feed={weeklyFeed({ review })} now={NOW} />);
    expect(line("Tried")?.textContent).toBe("Open each post with a question — too few posts");
    expect(card().getByText("too few posts", { selector: "strong" })).toBeTruthy();
  });

  it("leaves out what the review did not set: no experiment, no ask, no plan", () => {
    const { tried: _tried, ownerAsk: _ask, ...bare } = REVIEW;
    render(() => <WeekCard feed={weeklyFeed({ review: bare, plan: undefined })} now={NOW} />);
    expect(card().queryByText("Tried")).toBeNull();
    expect(card().queryByText("Now")).toBeNull();
    expect(card().queryByText("Plan")).toBeNull();
    expect(card().queryByText(/Your CMO suggests/)).toBeNull();
    expect(line("Learned")?.textContent).toBe(REVIEW.learned);
  });

  it("opens the Results page the review was written to", () => {
    const open = vi.fn();
    render(() => <WeekCard feed={weeklyFeed()} now={NOW} onOpenResults={open} />);
    fireEvent.click(card().getByRole("button", { name: "Open Results" }));
    expect(open).toHaveBeenCalledExactlyOnceWith("page-results");
  });

  it("offers no Open Results without a way to open pages, or a page to open", () => {
    const view = render(() => <WeekCard feed={weeklyFeed()} now={NOW} />);
    expect(card().queryByRole("button")).toBeNull();
    view.unmount();
    const { pageId: _page, ...unfiled } = REVIEW;
    render(() => (
      <WeekCard feed={weeklyFeed({ review: unfiled })} now={NOW} onOpenResults={vi.fn()} />
    ));
    expect(card().queryByRole("button")).toBeNull();
  });

  it("is hidden before the first review, and when the stored review does not parse", () => {
    const view = render(() => <WeekCard feed={weeklyFeed({ review: undefined })} now={NOW} />);
    expect(view.container.innerHTML).toBe("");
    view.unmount();
    const broken = weeklyFeed({ review: { ...REVIEW, learned: "" } });
    const second = render(() => <WeekCard feed={broken} now={NOW} />);
    expect(second.container.innerHTML).toBe("");
  });

  it("says Latest review once the plan's week passed without a newer review", () => {
    render(() => <WeekCard feed={weeklyFeed()} now={new Date("2026-10-21T09:00:00.000Z")} />);
    expect(screen.getByRole("heading", { level: 3 }).textContent).toMatch(/^Latest review · /);
    expect(card().queryByText("Now")).toBeNull();
  });
});

describe("This week in the Feed", () => {
  it("sits under the Autopilot card and over Needs you (A§2.8)", async () => {
    autopilot.get.mockResolvedValue(structuredClone(AUTOPILOT_ON));
    render(() => <CmoFeed bot={BOT} />);
    const week = await screen.findByRole("region", { name: /^This week/ });
    const card = await screen.findByRole("region", { name: /^Autopilot/ });
    const needs = screen.getByRole("region", { name: "Needs you" });
    expect(card.compareDocumentPosition(week) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(week.compareDocumentPosition(needs) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("sits over Needs you, and its Open Results opens the Results page", async () => {
    const open = vi.fn();
    render(() => <CmoFeed bot={BOT} onOpenPage={open} />);
    const week = await screen.findByRole("region", { name: /^This week/ });
    const needs = screen.getByRole("region", { name: "Needs you" });
    expect(week.compareDocumentPosition(needs) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(within(week).getByRole("button", { name: "Open Results" }));
    expect(open).toHaveBeenCalledExactlyOnceWith("page-results");
  });

  it("is absent from a Feed with no review, and from an older API's", async () => {
    feed.get.mockImplementation(async () => weeklyFeed({ review: undefined, plan: undefined }));
    render(() => <CmoFeed bot={BOT} />);
    await screen.findByLabelText("Feed summary");
    expect(screen.queryByRole("region", { name: /^This week/ })).toBeNull();
  });
});

it("styles This week with tokens only, on its own outside the Feed", () => {
  const rules = styles.slice(
    styles.indexOf(".week-card {"),
    styles.indexOf("/* The consent sheet"),
  );
  expect(rules).not.toMatch(/#[0-9a-f]{3,8}\b|rgb\(|hsl\(/i);
  // Type from the role fonts and the scale only.
  expect(rules).not.toMatch(/font-size|font-family/);
  for (const [, value] of rules.matchAll(/\bfont: ([^;]+);/g))
    expect(value).toMatch(
      /var\(--type-[a-z]+-size\) \/ var\(--type-[a-z]+-leading\) var\(--font(?:-sans|-display)?\)$/,
    );
  // Nothing of it hangs off .cmo-feed, so Space › Results draws it the same.
  expect(rules).not.toMatch(/^\.cmo-feed /m);
  expect(rules).toMatch(/\.week-card \{[^}]*min-inline-size: 0;/);
  expect(rules).toMatch(
    /\.week-card-lines \{[^}]*grid-template-columns: fit-content\(8rem\) minmax\(0, 1fr\);/,
  );
});
