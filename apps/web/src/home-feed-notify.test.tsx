import type { Bot, BotEvent, ChatPreview, Message } from "@hush/contracts";
import { BOT_CONTROL } from "@hush/contracts";
import { ORPCError } from "@orpc/client";
import { cleanup, render, screen, waitFor, within } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { dateLabel } from "./lib/autopilot";
import { noteNeedsYou } from "./lib/notify";
import { effectiveTimeZone } from "./lib/time-zone";
import { Home } from "./screens/Home";
import {
  AUTOPILOT_ON,
  MANDATE_ARTICLES,
  MANDATE_X,
  ROW_ARTICLES_ON,
  ROW_X_ON,
} from "./test-autopilot";
import { FEED_NOW } from "./test-marketing";
import { flush } from "./test-solid";
import type { TestStream } from "./test-stream";
import { createTestStream, delivered } from "./test-stream";
import { HOME_PROPS } from "./test-support";

const rpc = vi.hoisted(() => ({
  bots: { list: vi.fn() },
  chat: { get: vi.fn(), send: vi.fn(), stop: vi.fn(), previews: vi.fn() },
  events: { subscribe: vi.fn() },
  computer: { status: vi.fn(), start: vi.fn(), returnControl: vi.fn() },
  system: { status: vi.fn() },
  skills: { list: vi.fn() },
  schedules: { list: vi.fn() },
  spaces: { list: vi.fn() },
  pages: { all: vi.fn() },
  agentMail: { get: vi.fn() },
  agentCards: { status: vi.fn(), list: vi.fn(), ensureSandbox: vi.fn() },
  feed: { get: vi.fn() },
  grants: { list: vi.fn() },
  connections: { list: vi.fn() },
  autopilot: { get: vi.fn() },
}));
vi.mock("./lib/rpc", () => ({ rpc }));

const SCOUT: Bot = {
  id: "test-scout",
  name: "Scout",
  description: "A helpful bot.",
  character: "scout",
  createdAt: "2026-01-01T00:00:00.000Z",
};
const CMO: Bot = {
  ...SCOUT,
  id: "test-cmo",
  name: "CMO",
  templateId: "cmo",
  templateSetup: "ready",
  templateSpaceId: "test-space",
};
const CMO_TASK: Bot = { ...SCOUT, id: "test-cmo-task", name: "Social", parentBotId: CMO.id };

const preview = (bot: Bot): ChatPreview => ({
  botId: bot.id,
  message: null,
  run: null,
  control: BOT_CONTROL,
});

/** Noon on the device's own clock: daytime in the zone the Feed counts in. */
const NOON = new Date(2026, 9, 12, 12, 0, 0);

let stream: TestStream;
const shown: { title: string; options: NotificationOptions; close: () => void }[] = [];
class FakeNotification {
  static permission: NotificationPermission = "granted";
  onclick: (() => void) | null = null;
  close = vi.fn();
  constructor(title: string, options: NotificationOptions) {
    shown.push({ title, options, close: this.close });
    instances.push(this);
  }
}
const instances: FakeNotification[] = [];

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  shown.length = 0;
  instances.length = 0;
  window.history.replaceState(null, "", "/");
  vi.setSystemTime(NOON);
  vi.stubGlobal(
    "fetch",
    vi.fn(() => new Promise<Response>(() => {})),
  );
  FakeNotification.permission = "granted";
  vi.stubGlobal("Notification", FakeNotification);
  noteNeedsYou(CMO.id, 0);
  stream = createTestStream();
  rpc.bots.list.mockResolvedValue({ bots: [SCOUT, CMO, CMO_TASK] });
  rpc.chat.get.mockResolvedValue({ messages: [], cursor: 0, run: null, live: null });
  rpc.chat.previews.mockResolvedValue({ previews: [SCOUT, CMO, CMO_TASK].map(preview) });
  rpc.events.subscribe.mockImplementation(async () => stream);
  rpc.computer.status.mockResolvedValue({ status: { state: "unavailable" }, control: BOT_CONTROL });
  rpc.system.status.mockResolvedValue({
    modelConnected: true,
    model: "local-test",
    computers: { cloud: "none", host: "none" },
  });
  rpc.skills.list.mockResolvedValue({ skills: [] });
  rpc.schedules.list.mockResolvedValue({ schedules: [] });
  rpc.spaces.list.mockResolvedValue({ spaces: [] });
  rpc.pages.all.mockResolvedValue({ pages: [] });
  rpc.agentMail.get.mockResolvedValue({ available: false, mailbox: null });
  rpc.agentCards.status.mockResolvedValue({
    available: false,
    mode: null,
    connected: false,
    setupConfigured: false,
    onboardingStatus: null,
  });
  rpc.feed.get.mockResolvedValue(structuredClone(FEED_NOW));
  // An API from before autopilot, unless a test says otherwise.
  rpc.autopilot.get.mockRejectedValue(new ORPCError("NOT_FOUND", { status: 404 }));
  rpc.grants.list.mockResolvedValue({ grants: [] });
  rpc.connections.list.mockResolvedValue({ connections: [], destinations: [] });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const emit = (botId: string, event: BotEvent) =>
  delivered(stream.push({ kind: "event", botId, event }));
const completed = (botId: string, seq: number) =>
  emit(botId, { type: "run.completed", seq, runId: `run-${seq}` });

async function mount(focused: boolean) {
  vi.spyOn(document, "hasFocus").mockReturnValue(focused);
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  expect(await screen.findByRole("heading", { name: SCOUT.name })).toBeTruthy();
  await waitFor(() => expect(rpc.events.subscribe).toHaveBeenCalled());
  await flush(10);
}

test("a CMO run that leaves more posts needing the owner notifies once a day, counts only", async () => {
  localStorage.setItem("hush.feed.notify", "1");
  await mount(false);
  // A sub task's run counts for its CMO.
  await completed(CMO_TASK.id, 1);
  await waitFor(() => expect(shown).toHaveLength(1));
  expect(rpc.feed.get).toHaveBeenCalledExactlyOnceWith({ botId: CMO.id });
  expect(shown[0]).toMatchObject({
    title: "Hush",
    options: { body: "5 posts need you", tag: "hush-feed" },
  });
  // Another run the same day says nothing more, even with more waiting.
  rpc.feed.get.mockResolvedValue({
    ...structuredClone(FEED_NOW),
    needsYou: [...FEED_NOW.needsYou!, { ...FEED_NOW.needsYou![0]!, id: "item-more" }],
  });
  await completed(CMO.id, 2);
  await waitFor(() => expect(rpc.feed.get).toHaveBeenCalledTimes(2));
  await flush(10);
  expect(shown).toHaveLength(1);

  // Its click brings Hush forward on that CMO's Feed.
  vi.spyOn(window, "focus").mockImplementation(() => {});
  instances[0]?.onclick?.();
  expect(await screen.findByRole("heading", { name: "Feed" })).toBeTruthy();
  expect(instances[0]?.close).toHaveBeenCalledOnce();
});

test("nothing is asked or shown while Hush is focused, when off, or for another bot", async () => {
  localStorage.setItem("hush.feed.notify", "1");
  await mount(true);
  await completed(CMO.id, 1);
  await flush(10);
  expect(rpc.feed.get).not.toHaveBeenCalled();
  expect(shown).toHaveLength(0);
});

test("a switch left off, or a run of another bot, asks nothing", async () => {
  await mount(false);
  await completed(CMO.id, 1);
  localStorage.setItem("hush.feed.notify", "1");
  await completed(SCOUT.id, 2);
  await flush(10);
  expect(rpc.feed.get).not.toHaveBeenCalled();
  expect(shown).toHaveLength(0);
});

test("a switch left on after notifications were refused in system settings asks nothing", async () => {
  localStorage.setItem("hush.feed.notify", "1");
  FakeNotification.permission = "denied";
  await mount(false);
  await completed(CMO.id, 1);
  await flush(10);
  expect(rpc.feed.get).not.toHaveBeenCalled();
  expect(shown).toHaveLength(0);
});

test("posts the owner saw cleared in the Feed don't hide the next ones", async () => {
  localStorage.setItem("hush.feed.notify", "1");
  await mount(false);
  await completed(CMO.id, 1);
  await waitFor(() => expect(shown).toHaveLength(1));
  // The owner opens the Feed from it and clears everything.
  rpc.feed.get.mockResolvedValue({ ...structuredClone(FEED_NOW), needsYou: [], waiting: [] });
  vi.spyOn(window, "focus").mockImplementation(() => {});
  instances[0]?.onclick?.();
  expect(await screen.findByText("Nothing needs you.")).toBeTruthy();
  // The next day one new post waits: fewer than the first notification said, still news.
  vi.setSystemTime(new Date(2026, 9, 13, 12, 0, 0));
  rpc.feed.get.mockResolvedValue({
    ...structuredClone(FEED_NOW),
    needsYou: [FEED_NOW.needsYou![0]!],
  });
  await completed(CMO.id, 2);
  await waitFor(() => expect(shown).toHaveLength(2));
  expect(shown[1]?.options.body).toBe("1 post needs you");
});

test("an open Feed reads again when its CMO's task session finishes a run, and the notice still counts it", async () => {
  localStorage.setItem("hush.feed.notify", "1");
  await mount(false);
  await completed(CMO.id, 1);
  await waitFor(() => expect(shown).toHaveLength(1));
  vi.spyOn(window, "focus").mockImplementation(() => {});
  instances[0]?.onclick?.();
  expect(await screen.findByRole("heading", { name: "Feed" })).toBeTruthy();
  await waitFor(() => expect(rpc.feed.get).toHaveBeenCalledTimes(2));
  // The next day a task session leaves one more post. The open Feed reads it first, though
  // nobody is looking; the notification's last look was taken before, so it still says so.
  vi.setSystemTime(new Date(2026, 9, 13, 12, 0, 0));
  const more = {
    ...structuredClone(FEED_NOW),
    needsYou: [...FEED_NOW.needsYou!, { ...FEED_NOW.needsYou![0]!, id: "item-more" }],
  };
  let release = () => {};
  rpc.feed.get.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = () => resolve(more);
      }),
  );
  rpc.feed.get.mockResolvedValue(more);
  await completed(CMO_TASK.id, 2);
  await waitFor(() => expect(rpc.feed.get).toHaveBeenCalledTimes(4));
  expect(rpc.feed.get).toHaveBeenLastCalledWith({ botId: CMO.id });
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Needs you" }).querySelector("span")?.textContent,
    ).toBe("6"),
  );
  release();
  await waitFor(() => expect(shown).toHaveLength(2));
  expect(shown[1]?.options.body).toBe("6 posts need you");
});

/* Autopilot's notices: a pause, a run stopped on the computer, a mandate about to end. */

/** Noon on the device's clock, 12 October; the X mandate paused at ten, articles ending in 2 days. */
const AUTOPILOT_NEEDS = () => ({
  ...structuredClone(AUTOPILOT_ON),
  rows: [
    {
      ...structuredClone(ROW_X_ON),
      state: "paused" as const,
      mandate: {
        ...MANDATE_X,
        pausedAt: "2026-10-12T10:00:00.000Z",
        pauseReason: "refused" as const,
      },
    },
    {
      ...structuredClone(ROW_ARTICLES_ON),
      mandate: { ...MANDATE_ARTICLES, expiresAt: new Date(2026, 9, 14, 12, 0, 0).toISOString() },
    },
  ],
  blocked: [
    { slot: "content" as const, outcome: "human_check" as const, at: "2026-10-12T09:00:00.000Z" },
  ],
});

test("autopilot's notices come one per run, pause first, then a stopped run, an ending mandate, then posts", async () => {
  localStorage.setItem("hush.feed.notify", "1");
  rpc.autopilot.get.mockResolvedValue(AUTOPILOT_NEEDS());
  await mount(false);
  for (const seq of [1, 2, 3, 4, 5]) {
    await completed(CMO.id, seq);
    await waitFor(() => expect(rpc.autopilot.get).toHaveBeenCalledTimes(seq));
    await flush(10);
  }
  const ends = dateLabel(new Date(2026, 9, 14, 12, 0, 0).toISOString(), {
    timeZone: effectiveTimeZone(),
    now: NOON,
  });
  expect(shown.map((entry) => entry.options.body)).toEqual([
    "Paused X: X refused a post.",
    "Content stopped at a human check on the computer.",
    `Articles autopilot ends ${ends}.`,
    // The posts stayed news while autopilot spoke first.
    "5 posts need you",
  ]);
  expect(shown.slice(0, 3).every((entry) => entry.options.tag === "hush-autopilot")).toBe(true);
  expect(rpc.autopilot.get).toHaveBeenLastCalledWith({ botId: CMO.id });
  expect(JSON.parse(localStorage.getItem("hush.autopilot.seen") ?? "[]")).toHaveLength(3);
});

test("an autopilot notice opens the CMO's Feed", async () => {
  localStorage.setItem("hush.feed.notify", "1");
  rpc.autopilot.get.mockResolvedValue(AUTOPILOT_NEEDS());
  await mount(false);
  await completed(CMO_TASK.id, 1);
  await waitFor(() => expect(shown).toHaveLength(1));
  vi.spyOn(window, "focus").mockImplementation(() => {});
  instances[0]?.onclick?.();
  expect(await screen.findByRole("heading", { name: "Feed" })).toBeTruthy();
});

test("never at night, nor while Hush is focused, and nothing is marked seen", async () => {
  localStorage.setItem("hush.feed.notify", "1");
  rpc.autopilot.get.mockResolvedValue(AUTOPILOT_NEEDS());
  vi.setSystemTime(new Date(2026, 9, 12, 22, 0, 0));
  await mount(false);
  await completed(CMO.id, 1);
  await waitFor(() => expect(rpc.autopilot.get).toHaveBeenCalledOnce());
  await flush(10);
  expect(shown).toHaveLength(0);
  expect(localStorage.getItem("hush.autopilot.seen")).toBeNull();
});

/* The private sign-in's reminder: the hold's bot says the owner has been away a quarter hour. */

const HOLD = {
  id: "hold-one",
  botId: CMO.id,
  appId: "linkedin" as const,
  startedAt: "2026-10-12T11:40:00.000Z",
};
const reminded = (botId: string, seq: number) =>
  emit(botId, {
    type: "computer.control",
    surface: "own",
    seq,
    control: { holder: "owner", request: null, signIn: HOLD, notice: "sign-in-idle" },
  });

test("a sign-in reminder notifies once in the background and opens that bot's computer", async () => {
  localStorage.setItem("hush.feed.notify", "1");
  await mount(false);
  // Every owner bot announces the reminder; only the hold's bot speaks for it.
  await reminded(SCOUT.id, 1);
  await reminded(CMO.id, 1);
  await flush(10);
  expect(shown).toHaveLength(1);
  expect(shown[0]).toMatchObject({
    title: "Hush",
    options: { body: "Bots are waiting on your sign-in", tag: "hush-sign-in" },
  });
  expect(rpc.feed.get).not.toHaveBeenCalled();

  // Its click brings Hush forward on the hold's bot with the computer open.
  vi.spyOn(window, "focus").mockImplementation(() => {});
  instances[0]?.onclick?.();
  expect(await screen.findByRole("heading", { name: CMO.name })).toBeTruthy();
  expect(screen.getByRole("complementary", { name: "Computer" })).toBeTruthy();
  expect(instances[0]?.close).toHaveBeenCalledOnce();
});

test("a sign-in reminder says nothing while Hush is focused, with the switch off, or from the local screen", async () => {
  await mount(true);
  await reminded(CMO.id, 1);
  localStorage.setItem("hush.feed.notify", "1");
  await reminded(CMO.id, 2);
  vi.spyOn(document, "hasFocus").mockReturnValue(false);
  localStorage.removeItem("hush.feed.notify");
  await reminded(CMO.id, 3);
  // The hold is an own-screen matter: a local control event never carries it to the owner.
  localStorage.setItem("hush.feed.notify", "1");
  await emit(CMO.id, {
    type: "computer.control",
    surface: "local",
    seq: 4,
    control: { holder: "owner", request: null, signIn: HOLD, notice: "sign-in-idle" },
  });
  await flush(10);
  expect(shown).toHaveLength(0);
});

/** A reply of Scout's that ended on a question for the owner. */
const askedForHelp = (seq: number): Message => ({
  id: `scout-asking-${seq}`,
  seq,
  role: "bot",
  runId: `run-${seq}`,
  createdAt: "2026-10-12T11:50:00.000Z",
  blocks: [
    { kind: "text", id: "t1", text: "Which first?", status: "done" },
    { kind: "question", id: "q1", question: "Which first?", options: [{ label: "Notes" }] },
  ],
});

test("a bot that stops to ask notifies once in the background and opens its chat", async () => {
  localStorage.setItem("hush.feed.notify", "1");
  await mount(false);
  await emit(SCOUT.id, { type: "message.created", seq: 1, message: askedForHelp(1) });
  await completed(SCOUT.id, 1);
  await flush(10);
  expect(shown).toHaveLength(1);
  expect(shown[0]).toMatchObject({
    title: "Hush",
    options: { body: `${SCOUT.name} needs you`, tag: `hush-needs-you:${SCOUT.id}` },
  });
  // The same question again is not news; a later one is.
  await emit(SCOUT.id, { type: "message.updated", seq: 2, message: askedForHelp(1) });
  await flush(10);
  expect(shown).toHaveLength(1);
  await emit(SCOUT.id, { type: "message.created", seq: 3, message: askedForHelp(3) });
  await completed(SCOUT.id, 3);
  await flush(10);
  expect(shown).toHaveLength(2);

  vi.spyOn(window, "focus").mockImplementation(() => {});
  instances[0]?.onclick?.();
  expect(await screen.findByRole("heading", { name: SCOUT.name })).toBeTruthy();
  expect(instances[0]?.close).toHaveBeenCalledOnce();
});

test("a scheduled human check notifies like a question", async () => {
  localStorage.setItem("hush.feed.notify", "1");
  await mount(false);
  // The reply has words and no card: its own run says it waits on the owner.
  await emit(SCOUT.id, {
    type: "message.created",
    seq: 1,
    message: {
      ...askedForHelp(1),
      blocks: [{ kind: "text", id: "t1", text: "A check is on screen.", status: "done" }],
    },
  });
  await emit(SCOUT.id, {
    type: "run.completed",
    seq: 2,
    runId: "run-1",
    outcome: "awaiting_input",
    reason: "human_check",
  });
  await flush(10);
  expect(shown).toHaveLength(1);
  expect(shown[0]).toMatchObject({
    title: "Hush",
    options: { body: `${SCOUT.name} needs you`, tag: `hush-needs-you:${SCOUT.id}` },
  });
});

test("a card a stopped run left on screen is no news when a silent occurrence follows", async () => {
  localStorage.setItem("hush.feed.notify", "1");
  await mount(false);
  // The owner stopped the run as its question arrived: the card stays, but nothing waited.
  await emit(SCOUT.id, { type: "run.started", seq: 1, runId: "run-2" });
  await emit(SCOUT.id, { type: "message.created", seq: 2, message: askedForHelp(2) });
  await emit(SCOUT.id, {
    type: "run.cancelled",
    seq: 3,
    runId: "run-2",
    outcome: "stopped",
    reason: "owner_stop",
  });
  await flush(10);
  expect(shown).toHaveLength(0);

  // A scheduled occurrence with nothing to say, long after: the card scan finds the old card.
  const silent = {
    runId: "run-silent",
    outcome: "nothing_due" as const,
    createdAt: "2026-10-12T11:55:00.000Z",
  };
  await emit(SCOUT.id, {
    type: "message.created",
    seq: 4,
    message: {
      ...silent,
      id: "silent-prompt",
      seq: 4,
      role: "user",
      scheduleId: "schedule-sample",
      blocks: [{ kind: "text", text: "Check the sample notes." }],
    },
  });
  await emit(SCOUT.id, {
    type: "message.created",
    seq: 5,
    message: { ...silent, id: "silent-reply", seq: 5, role: "bot", blocks: [] },
  });
  await emit(SCOUT.id, {
    type: "run.completed",
    seq: 6,
    runId: "run-silent",
    outcome: "achieved",
    reason: "silent",
  });
  // Anything that reads the rows again later (here a new bot) finds the old card on screen.
  await delivered(
    stream.push({ kind: "bot", bot: { ...SCOUT, id: "test-newcomer", name: "Newcomer" } }),
  );
  await flush(10);
  const row = within(screen.getByRole("navigation", { name: "Bots" })).getByRole("button", {
    name: SCOUT.name,
  });
  expect(row.textContent).toContain("Needs you");
  expect(shown).toHaveLength(0);
});

test("a bot that stops to ask says nothing while Hush is focused, with the switch off, or at night", async () => {
  await mount(true);
  localStorage.setItem("hush.feed.notify", "1");
  await emit(SCOUT.id, { type: "message.created", seq: 1, message: askedForHelp(1) });
  await completed(SCOUT.id, 1);
  await flush(10);
  expect(shown).toHaveLength(0);
  cleanup();

  localStorage.removeItem("hush.feed.notify");
  await mount(false);
  await emit(SCOUT.id, { type: "message.created", seq: 1, message: askedForHelp(1) });
  await completed(SCOUT.id, 1);
  await flush(10);
  expect(shown).toHaveLength(0);
  cleanup();

  localStorage.setItem("hush.feed.notify", "1");
  vi.setSystemTime(new Date(2026, 9, 12, 23, 0, 0));
  await mount(false);
  await emit(SCOUT.id, { type: "message.created", seq: 1, message: askedForHelp(1) });
  await completed(SCOUT.id, 1);
  await flush(10);
  expect(shown).toHaveLength(0);
});
