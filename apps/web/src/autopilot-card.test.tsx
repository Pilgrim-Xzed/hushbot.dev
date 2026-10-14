import type { AutopilotRow, AutopilotView } from "@hush/contracts";
import { ORPCError } from "@orpc/client";
import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { AutopilotCard } from "./AutopilotCard";
import { dateLabel, quietLine } from "./lib/autopilot";
import { clockLabel } from "./lib/feed";
import { effectiveTimeZone } from "./lib/time-zone";
import {
  AUTOPILOT_NOW,
  AUTOPILOT_OFF,
  AUTOPILOT_ON,
  AUTOPILOT_PAUSED,
  MANDATE_X,
  ROW_ARTICLES_OFF,
  ROW_X_OFF,
  ROW_X_ON,
} from "./test-autopilot";
import { DESTINATIONS } from "./test-marketing";

const autopilot = vi.hoisted(() => ({
  get: vi.fn(),
  allow: vi.fn(),
  set: vi.fn(),
  pause: vi.fn(),
  resume: vi.fn(),
  turnOff: vi.fn(),
}));
vi.mock("./lib/rpc", () => ({ rpc: { autopilot } }));

const BOT_ID = "test-cmo";
const NOW = AUTOPILOT_NOW;

type Handlers = {
  modelConnected?: boolean;
  onOpenConnections?: () => void;
  onOpenComputer?: () => void;
  onOpenPlans?: () => void;
};

/** Mounts the card over a view it replaces with whatever an action returns, as the Feed does. */
function renderCard(initial: AutopilotView, handlers: Handlers = {}) {
  const [view, setView] = createSignal(structuredClone(initial));
  const onView = vi.fn((next: AutopilotView) => setView(next));
  render(() => (
    <AutopilotCard
      botId={BOT_ID}
      view={view()}
      now={NOW}
      modelConnected={handlers.modelConnected ?? true}
      destinations={DESTINATIONS}
      onView={onView}
      onOpenConnections={handlers.onOpenConnections}
      onOpenComputer={handlers.onOpenComputer}
      onOpenPlans={handlers.onOpenPlans}
    />
  ));
  return { onView, view };
}

const card = () => within(screen.getByRole("region", { name: /^Autopilot/ }));
const row = (scope: string) =>
  document.querySelector<HTMLElement>(`.autopilot-row[data-scope="${scope}"]`)!;
const rowText = (scope: string) => row(scope).querySelector(".autopilot-row-text")?.textContent;
const at = (iso: string) => clockLabel(iso, { timeZone: effectiveTimeZone(), now: NOW });
const day = (iso: string) => dateLabel(iso, { timeZone: effectiveTimeZone(), now: NOW });

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

test("off: what turning it on means, each channel's defaults, what never goes out, Turn on", () => {
  renderCard(AUTOPILOT_OFF);
  expect(card().getByRole("heading", { level: 3 }).textContent).toBe("Autopilot");
  const lines = [...document.querySelectorAll(".autopilot-card p")].map((p) => p.textContent);
  expect(lines).toEqual([
    "Posts go out on their own within your limits. Each waits in Going out first, so you can stop it.",
    "LinkedIn, Reddit and Hacker News always wait for you.",
    "Never on its own: replies, messages, likes, follows and ads.",
  ]);
  expect(row("x_posts").textContent).toBe("X2 a day · waits 2 h · fees up to $5");
  expect(row("cms_publish").textContent).toBe("Articles on Morrow blog1 a day · live · waits 4 h");
  expect(card().queryByRole("button", { name: "Pause publishing" })).toBeNull();
  expect(card().getByRole("button", { name: "Turn on" })).toBeTruthy();
});

test("Turn on opens the consent sheet over both channels", () => {
  renderCard(AUTOPILOT_OFF);
  fireEvent.click(card().getByRole("button", { name: "Turn on" }));
  const sheet = within(screen.getByRole("dialog", { name: "Turn on autopilot" }));
  expect(sheet.getByRole("checkbox", { name: "X" })).toBeTruthy();
  expect(sheet.getByRole("checkbox", { name: "Articles on" })).toBeTruthy();
  fireEvent.click(sheet.getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("a channel with nowhere to post asks to connect it; Connect opens Connections", () => {
  const onOpenConnections = vi.fn();
  renderCard(
    {
      ...AUTOPILOT_OFF,
      rows: [
        { ...ROW_X_OFF, destinations: [] },
        { ...ROW_ARTICLES_OFF, destinations: [] },
      ],
    },
    { onOpenConnections },
  );
  expect(row("x_posts").textContent).toBe("XConnect X firstConnect");
  expect(row("cms_publish").textContent).toBe("ArticlesConnect your blog firstConnect");
  fireEvent.click(within(row("x_posts")).getByRole("button", { name: "Connect" }));
  expect(onOpenConnections).toHaveBeenCalledOnce();
  // Nothing to turn on yet.
  expect(card().queryByRole("button", { name: "Turn on" })).toBeNull();
});

test("on: today's count, the next send on the app's clock and the fees, with Change and Pause", async () => {
  autopilot.pause.mockResolvedValue(structuredClone(AUTOPILOT_PAUSED));
  renderCard(AUTOPILOT_ON);
  expect(card().getByRole("heading", { level: 3 }).textContent).toBe("Autopilot · On");
  expect(rowText("x_posts")).toBe(`1 of 2 today · next ${at(ROW_X_ON.nextAt!)} · $0.21 of $5`);
  expect(rowText("cms_publish")).toBe("0 of 1 today · live on Morrow blog");
  expect(within(row("x_posts")).getByRole("button", { name: "Change" })).toBeTruthy();
  expect(card().getByText(quietLine(AUTOPILOT_ON, effectiveTimeZone()))).toBeTruthy();
  expect(card().queryByText(/always wait for you/)).toBeNull();

  fireEvent.click(card().getByRole("button", { name: "Pause publishing" }));
  await waitFor(() =>
    expect(card().getByRole("heading", { level: 3 }).textContent).toBe("Autopilot · Paused"),
  );
  expect(autopilot.pause).toHaveBeenCalledExactlyOnceWith({ botId: BOT_ID });
  expect(card().getByText("Publishing paused. Nothing goes out on its own.")).toBeTruthy();
});

test("the quiet range names the slots' city when they count in another zone", () => {
  const away = effectiveTimeZone() === "Pacific/Auckland" ? "Europe/Lisbon" : "Pacific/Auckland";
  const view: AutopilotView = {
    ...AUTOPILOT_ON,
    settings: { ...AUTOPILOT_ON.settings, timeZone: away },
  };
  renderCard(view);
  const city = away === "Pacific/Auckland" ? "Auckland" : "Lisbon";
  expect(card().getByText(new RegExp(`^Quiet .+–.+, ${city} time$`))).toBeTruthy();
});

test("the bot paused: the banner, and Resume for the whole bot", async () => {
  autopilot.resume.mockResolvedValue(structuredClone(AUTOPILOT_ON));
  renderCard(AUTOPILOT_PAUSED);
  expect(card().getByText("Publishing paused. Nothing goes out on its own.")).toBeTruthy();
  expect(card().queryByRole("button", { name: "Pause publishing" })).toBeNull();
  fireEvent.click(card().getByRole("button", { name: "Resume publishing" }));
  await waitFor(() =>
    expect(card().getByRole("heading", { level: 3 }).textContent).toBe("Autopilot · On"),
  );
  expect(autopilot.resume).toHaveBeenCalledExactlyOnceWith({ botId: BOT_ID });
});

test("a channel a breaker paused says why, and Resume resumes that channel", async () => {
  const paused: AutopilotRow = {
    ...ROW_X_ON,
    state: "paused",
    mandate: { ...MANDATE_X, pausedAt: "2026-10-12T10:00:00.000Z", pauseReason: "removed" },
  };
  autopilot.resume.mockResolvedValue(structuredClone(AUTOPILOT_ON));
  renderCard({ ...AUTOPILOT_ON, rows: [paused, AUTOPILOT_ON.rows[1]!] });
  expect(rowText("x_posts")).toBe("Paused X: a post was removed.");
  fireEvent.click(within(row("x_posts")).getByRole("button", { name: "Resume" }));
  await waitFor(() => expect(autopilot.resume).toHaveBeenCalledOnce());
  expect(autopilot.resume).toHaveBeenCalledWith({ botId: BOT_ID, scope: "x_posts" });
});

test("every other row state reads in its own words", () => {
  const onOpenConnections = vi.fn();
  const reconnect: AutopilotRow = { ...ROW_X_ON, state: "reconnect", destinations: [] };
  const ending: AutopilotRow = {
    ...AUTOPILOT_ON.rows[1]!,
    mandate: { ...AUTOPILOT_ON.rows[1]!.mandate!, expiresAt: "2026-10-14T09:00:00.000Z" },
  };
  renderCard({ ...AUTOPILOT_ON, rows: [reconnect, ending] }, { onOpenConnections });
  expect(rowText("x_posts")).toBe("Reconnect X, then allow again.");
  fireEvent.click(within(row("x_posts")).getByRole("button", { name: "Reconnect X" }));
  expect(onOpenConnections).toHaveBeenCalledOnce();
  expect(rowText("cms_publish")).toBe(
    `0 of 1 today · live on Morrow blog · Ends ${day("2026-10-14T09:00:00.000Z")}`,
  );
  expect(within(row("cms_publish")).getByRole("button", { name: "Renew" })).toBeTruthy();
});

test("an ended mandate, three Stops and a first post each say so", () => {
  const ended: AutopilotRow = {
    ...ROW_X_ON,
    state: "ended",
    sent30d: 41,
    removed30d: 1,
    mandate: { ...MANDATE_X, expiresAt: "2026-10-10T09:00:00.000Z" },
  };
  const stopped: AutopilotRow = {
    ...ROW_X_ON,
    scope: "cms_publish",
    state: "ended",
    mandate: {
      ...MANDATE_X,
      scope: "cms_publish",
      revokedAt: "2026-10-11T09:00:00.000Z",
      pauseReason: "stops",
    },
  };
  renderCard({ ...AUTOPILOT_OFF, rows: [ended, stopped] });
  expect(rowText("x_posts")).toBe(
    `Ended ${day("2026-10-10T09:00:00.000Z")} · 41 out · 1 removed. Posts wait for you.`,
  );
  expect(within(row("x_posts")).getByRole("button", { name: "Renew" })).toBeTruthy();
  expect(rowText("cms_publish")).toBe("Articles are back to Ask: you stopped 3 this week.");
  expect(within(row("cms_publish")).getByRole("button", { name: "Turn on" })).toBeTruthy();
});

test("a first post waits for the owner's tap", () => {
  renderCard({ ...AUTOPILOT_ON, rows: [{ ...ROW_X_ON, firstPostNeeded: true }] });
  expect(rowText("x_posts")).toBe("Your first post waits for your tap.");
});

test("Change opens the channel's sheet, where it can be turned off", async () => {
  autopilot.turnOff.mockResolvedValue(structuredClone(AUTOPILOT_OFF));
  renderCard(AUTOPILOT_ON);
  fireEvent.click(within(row("x_posts")).getByRole("button", { name: "Change" }));
  const sheet = within(screen.getByRole("dialog", { name: "X autopilot" }));
  fireEvent.click(sheet.getByRole("button", { name: "Turn off X" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(autopilot.turnOff).toHaveBeenCalledExactlyOnceWith({ botId: BOT_ID, scope: "x_posts" });
  expect(card().getByRole("heading", { level: 3 }).textContent).toBe("Autopilot");
});

test("the AI switch sets the line with the settings' version", async () => {
  autopilot.set.mockResolvedValue({
    ...structuredClone(AUTOPILOT_ON),
    settings: { ...AUTOPILOT_ON.settings, discloseAi: true, version: 4 },
  });
  renderCard(AUTOPILOT_ON);
  const toggle = card().getByRole<HTMLInputElement>("switch", {
    name: "Articles end with “Drafted with AI.”",
  });
  expect(toggle.checked).toBe(false);
  fireEvent.click(toggle);
  await waitFor(() => expect(card().getByRole<HTMLInputElement>("switch").checked).toBe(true));
  expect(autopilot.set).toHaveBeenCalledExactlyOnceWith({
    botId: BOT_ID,
    version: 3,
    discloseAi: true,
  });
});

test("no AI switch without an articles row", () => {
  renderCard({ ...AUTOPILOT_ON, rows: [ROW_X_ON] });
  expect(card().queryByRole("switch")).toBeNull();
});

test("a failed action says so; a stale one shows the latest and says it changed", async () => {
  autopilot.pause.mockRejectedValueOnce(new ORPCError("INTERNAL_SERVER_ERROR", { status: 500 }));
  renderCard(AUTOPILOT_ON);
  fireEvent.click(card().getByRole("button", { name: "Pause publishing" }));
  expect((await card().findByRole("alert")).textContent).toBe("Couldn’t save. Try again.");

  autopilot.set.mockRejectedValueOnce(new ORPCError("CONFLICT", { status: 409 }));
  autopilot.get.mockResolvedValueOnce({
    ...structuredClone(AUTOPILOT_ON),
    settings: { ...AUTOPILOT_ON.settings, discloseAi: true, version: 5 },
  });
  fireEvent.click(card().getByRole("switch"));
  await waitFor(() =>
    expect(card().getByRole("alert").textContent).toBe(
      "That changed elsewhere. Showing the latest.",
    ),
  );
  expect(autopilot.get).toHaveBeenCalledExactlyOnceWith({ botId: BOT_ID });
  await waitFor(() => expect(card().getByRole<HTMLInputElement>("switch").checked).toBe(true));
});

test("the earned offer shows at a streak of 10; Not now keeps it away on this device", () => {
  const streak: AutopilotView = {
    ...AUTOPILOT_OFF,
    rows: [{ ...ROW_X_OFF, streak: 10 }, ROW_ARTICLES_OFF],
  };
  renderCard(streak);
  const offer = card().getByText("10 X posts went out as written. Let X post on its own?");
  const box = within(offer.closest(".autopilot-offer") as HTMLElement);
  fireEvent.click(box.getByRole("button", { name: "Not now" }));
  expect(card().queryByText(/went out as written/)).toBeNull();
  expect(localStorage.getItem("hush.autopilot.offer.test-cmo.x_posts")).toBe("1");
});

test("the offer still works when storage throws", () => {
  vi.stubGlobal("localStorage", {
    getItem: () => {
      throw new Error("blocked");
    },
    setItem: () => {
      throw new Error("blocked");
    },
    removeItem: () => {
      throw new Error("blocked");
    },
    clear: () => {},
  });
  renderCard({ ...AUTOPILOT_OFF, rows: [{ ...ROW_X_OFF, streak: 11 }] });
  const offer = card().getByText("11 X posts went out as written. Let X post on its own?");
  const box = within(offer.closest(".autopilot-offer") as HTMLElement);
  fireEvent.click(box.getByRole("button", { name: "Turn on" }));
  expect(screen.getByRole("dialog", { name: "Turn on autopilot" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  fireEvent.click(box.getByRole("button", { name: "Not now" }));
  expect(card().queryByText(/went out as written/)).toBeNull();
});

test("what still needs the owner: no model, a plan that ended, runs stopped on the computer", () => {
  const onOpenComputer = vi.fn();
  const onOpenPlans = vi.fn();
  renderCard(
    {
      ...AUTOPILOT_ON,
      blocked: [
        { slot: "social", outcome: "needs_plan", at: "2026-10-12T09:00:00.000Z" },
        { slot: "content", outcome: "human_check", at: "2026-10-12T09:30:00.000Z" },
        { slot: "communities", outcome: "needs_owner", at: "2026-10-12T10:00:00.000Z" },
      ],
    },
    { modelConnected: false, onOpenComputer, onOpenPlans },
  );
  const notes = [...document.querySelectorAll(".autopilot-notes > li")].map(
    (note) => note.textContent,
  );
  expect(notes).toEqual([
    "No model is connected, so nothing new is written. Queued posts still go out.",
    "Runs are paused: your plan ended.See plans",
    "Content stopped at a human check on the computer.Open computer",
    "Communities stopped: it needs you on the computer.Open computer",
  ]);
  fireEvent.click(card().getByRole("button", { name: "See plans" }));
  expect(onOpenPlans).toHaveBeenCalledOnce();
  fireEvent.click(card().getAllByRole("button", { name: "Open computer" })[0]!);
  expect(onOpenComputer).toHaveBeenCalledOnce();
});

test("work can be paused even without publishing scopes", () => {
  renderCard({ ...AUTOPILOT_OFF, rows: [] });
  expect(card().queryByText(/Posts go out on their own/)).toBeNull();
  expect(card().getByRole("button", { name: "Pause all work" })).toBeTruthy();
  expect(card().queryByRole("button", { name: "Turn on" })).toBeNull();
});

/* Keyboard and screen readers: live updates change words, never the focused control. */

test("focus stays on a row's button through the minute's tick and a new read of the view", () => {
  const [now, setNow] = createSignal(NOW);
  const [view, setView] = createSignal(structuredClone(AUTOPILOT_ON));
  render(() => (
    <AutopilotCard
      botId={BOT_ID}
      view={view()}
      now={now()}
      modelConnected
      destinations={DESTINATIONS}
      onView={setView}
    />
  ));
  const change = within(row("x_posts")).getByRole("button", { name: "Change" });
  change.focus();
  setNow(new Date(NOW.getTime() + 60_000));
  setView({
    ...structuredClone(AUTOPILOT_ON),
    rows: [{ ...ROW_X_ON, sentToday: 2 }, AUTOPILOT_ON.rows[1]!],
  });
  expect(rowText("x_posts")).toContain("2 of 2 today");
  expect(change.isConnected).toBe(true);
  expect(document.activeElement).toBe(change);
});

test("Pause turns into Resume on the same button, which keeps focus", async () => {
  autopilot.pause.mockResolvedValue(structuredClone(AUTOPILOT_PAUSED));
  renderCard(AUTOPILOT_ON);
  const pause = card().getByRole("button", { name: "Pause publishing" });
  pause.focus();
  fireEvent.click(pause);
  await waitFor(() => expect(pause.textContent).toBe("Resume publishing"));
  expect(document.activeElement).toBe(pause);
});

test("Not now on the offer and an Allow from Turn on leave focus on the card, never the page", async () => {
  autopilot.allow.mockResolvedValue(structuredClone(AUTOPILOT_ON));
  renderCard({ ...AUTOPILOT_OFF, rows: [{ ...ROW_X_OFF, streak: 10 }, ROW_ARTICLES_OFF] });
  const heading = card().getByRole("heading", { level: 3 });
  const notNow = card().getByRole("button", { name: "Not now" });
  notNow.focus();
  fireEvent.click(notNow);
  expect(document.activeElement).toBe(heading);

  const turnOn = card().getByRole("button", { name: "Turn on" });
  turnOn.focus();
  fireEvent.click(turnOn);
  const sheet = within(screen.getByRole("dialog", { name: "Turn on autopilot" }));
  fireEvent.click(sheet.getByRole("button", { name: "Allow" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  // Turn on went with the off card: focus lands on the card's heading.
  expect(turnOn.isConnected).toBe(false);
  expect(document.activeElement).toBe(heading);
});

test("full work pause and resume use their explicit scope and preserve a publishing pause", async () => {
  const stopped: AutopilotView = {
    ...structuredClone(AUTOPILOT_PAUSED),
    settings: { ...AUTOPILOT_PAUSED.settings, workPausedAt: NOW.toISOString() },
  };
  autopilot.pause.mockResolvedValue(stopped);
  autopilot.resume.mockResolvedValue(structuredClone(AUTOPILOT_PAUSED));
  renderCard(AUTOPILOT_PAUSED);
  fireEvent.click(card().getByRole("button", { name: "Pause all work" }));
  await waitFor(() => expect(card().getByRole("button", { name: "Resume all work" })).toBeTruthy());
  expect(autopilot.pause).toHaveBeenCalledExactlyOnceWith({ botId: BOT_ID, work: "all" });
  expect(card().getByText(/In-flight actions may finish/)).toBeTruthy();
  expect(
    card().getByRole<HTMLButtonElement>("button", { name: "Resume publishing" }).disabled,
  ).toBe(true);
  expect(card().getByText("Resume all work first.")).toBeTruthy();
  fireEvent.click(card().getByRole("button", { name: "Resume all work" }));
  await waitFor(() => expect(card().getByRole("button", { name: "Pause all work" })).toBeTruthy());
  expect(autopilot.resume).toHaveBeenCalledExactlyOnceWith({ botId: BOT_ID, work: "all" });
  expect(
    card().getByRole<HTMLButtonElement>("button", { name: "Resume publishing" }).disabled,
  ).toBe(false);
});

test("X access targets X publishing rather than a generic connection page", () => {
  const onOpenConnections = vi.fn();
  renderCard(
    { ...AUTOPILOT_OFF, rows: [{ ...ROW_X_OFF, destinations: [] }] },
    { onOpenConnections },
  );
  fireEvent.click(card().getByRole("button", { name: "Connect" }));
  expect(onOpenConnections).toHaveBeenCalledExactlyOnceWith("x");
  expect(autopilot.allow).not.toHaveBeenCalled();
});
