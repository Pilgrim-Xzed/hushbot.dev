import type { Bot, ChatPreview, Message, SystemStatus } from "@hush/contracts";
import { BOT_CONTROL, MESSAGE_TEXT_MAX_LENGTH } from "@hush/contracts";
import { ORPCError } from "@orpc/client";
import { fireEvent, render, screen } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { PET_POLL_ACTIVE_MS, PET_POLL_MS } from "./lib/pet";
import { HAPPY_BOOP_MS, HAPPY_REPLY_MS, OOPS_MS, SLEEPY_AFTER_MS } from "./lib/pet-expression";
import { Pet } from "./Pet";
import { ENTITLED_ME, FakeChannel } from "./test-support";

const bots = vi.hoisted(() => ({ list: vi.fn() }));
const chat = vi.hoisted(() => ({ previews: vi.fn(), send: vi.fn() }));
const system = vi.hoisted(() => ({ status: vi.fn() }));
const auth = vi.hoisted(() => ({ me: vi.fn() }));
vi.mock("./lib/rpc", () => ({ rpc: { bots, chat, system, auth } }));

const NO_COMPUTERS: SystemStatus["computers"] = {
  cloud: "none",
  host: "none",
  egress: false,
};

const ARCHIVE: Bot = {
  id: "test-archive-bot",
  name: "Archive",
  description: "Keeps useful notes.",
  character: "lens",
  createdAt: "2026-01-01T00:00:00.000Z",
};
const FIELD: Bot = {
  id: "test-field-bot",
  name: "Field notes",
  description: "Keeps research together.",
  character: "patch",
  createdAt: "2026-01-02T00:00:00.000Z",
};

const NEEDS_YOU: ChatPreview["control"] = { holder: "bot", request: { reason: "Sign in" } };

const message = (seq: number, createdAt: string): Message => ({
  id: `message-${seq}-${createdAt}`,
  seq,
  role: "bot",
  blocks: [{ kind: "text", text: "Sample reply." }],
  createdAt,
});

const preview = (botId: string, overrides: Partial<ChatPreview> = {}): ChatPreview => ({
  botId,
  message: null,
  run: null,
  control: BOT_CONTROL,
  ...overrides,
});

const RUNNING = {
  id: "run-live",
  status: "running",
  createdAt: "2026-01-03T00:00:00.000Z",
} as const;

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  bots.list.mockResolvedValue({ bots: [ARCHIVE, FIELD] });
  chat.previews.mockResolvedValue({ previews: [preview(ARCHIVE.id), preview(FIELD.id)] });
  chat.send.mockResolvedValue({ runId: "run-sent" });
  system.status.mockResolvedValue({
    modelConnected: true,
    model: "test/model",
    computers: NO_COMPUTERS,
  });
  auth.me.mockResolvedValue(ENTITLED_ME);
  window.hushPet = { resize: vi.fn(), open: vi.fn() };
});

afterEach(() => {
  delete window.hushPet;
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** Settle chained answers (previews → bots, status) without moving the clock. */
async function flush(rounds = 6) {
  for (let round = 0; round < rounds; round += 1) {
    // Each round lets one answer land and the call it chains settle.
    for (let turn = 0; turn < 4; turn += 1) await Promise.resolve();
  }
}

async function advance(ms: number) {
  await vi.advanceTimersByTimeAsync(ms);
  await flush();
}

function mascot(container: HTMLElement): string | null {
  return container.querySelector(".pet-mascot")?.getAttribute("src") ?? null;
}

/** The mascot's current expression. */
function face(container: HTMLElement): string | undefined {
  return container.querySelector<HTMLElement>(".pet-stage")?.dataset.expression;
}

function bridge() {
  const pet = window.hushPet;
  if (!pet) throw new Error("Bridge missing");
  return pet as { resize: ReturnType<typeof vi.fn>; open: ReturnType<typeof vi.fn> };
}

test("signed out is the mascot alone, and the pill appears once a sign-in lands", async () => {
  vi.useFakeTimers();
  chat.previews.mockRejectedValueOnce(new ORPCError("UNAUTHORIZED"));
  const { container } = render(() => <Pet />);
  await flush();

  expect(mascot(container)).toBe("/assets/hush.png");
  expect(screen.queryAllByRole("button")).toHaveLength(0);
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(bots.list).not.toHaveBeenCalled();

  // Polling continues while signed out: a sign-in in the main window shows up.
  await advance(PET_POLL_MS);
  expect(chat.previews).toHaveBeenCalledTimes(2);
  expect(bots.list).toHaveBeenCalledOnce();
  expect(system.status).toHaveBeenCalledOnce();
  expect(screen.getByRole("button", { name: `Message ${FIELD.name}` })).toBeTruthy();
  expect(screen.getByRole("button", { name: `Call ${FIELD.name}` })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Notifications" })).toBeTruthy();

  // A draft never outlives the session.
  fireEvent.click(screen.getByRole("button", { name: `Message ${FIELD.name}` }));
  fireEvent.input(screen.getByRole("textbox", { name: `Message ${FIELD.name}` }), {
    target: { value: "Half-written" },
  });
  chat.previews.mockRejectedValueOnce(new ORPCError("UNAUTHORIZED"));
  await advance(PET_POLL_MS);
  expect(screen.queryAllByRole("button")).toHaveLength(0);
  expect(screen.queryByRole("textbox")).toBeNull();

  await advance(PET_POLL_MS);
  expect(bots.list).toHaveBeenCalledTimes(2);
  fireEvent.click(screen.getByRole("button", { name: `Message ${FIELD.name}` }));
  expect(
    screen.getByRole<HTMLInputElement>("textbox", { name: `Message ${FIELD.name}` }).value,
  ).toBe("");
});

test("a sign-in or sign-out in the main window is heard at once", async () => {
  vi.useFakeTimers();
  FakeChannel.open = [];
  vi.stubGlobal("BroadcastChannel", FakeChannel);
  const main = new FakeChannel("hush-auth");
  const { container } = render(() => <Pet />);
  await flush();
  expect(screen.getByRole("button", { name: `Message ${FIELD.name}` })).toBeTruthy();

  chat.previews.mockRejectedValueOnce(new ORPCError("UNAUTHORIZED"));
  main.postMessage("changed");
  await flush();
  expect(chat.previews).toHaveBeenCalledTimes(2);
  expect(mascot(container)).toBe("/assets/hush.png");
  expect(screen.queryAllByRole("button")).toHaveLength(0);

  main.postMessage("changed");
  await flush();
  expect(chat.previews).toHaveBeenCalledTimes(3);
  expect(screen.getByRole("button", { name: `Message ${FIELD.name}` })).toBeTruthy();
  main.close();
});

test("other failures keep the last state and polling carries on", async () => {
  vi.useFakeTimers();
  render(() => <Pet />);
  await flush();
  expect(screen.getByRole("button", { name: `Message ${FIELD.name}` })).toBeTruthy();

  chat.previews.mockRejectedValueOnce(new Error("Offline test failure"));
  await advance(PET_POLL_MS);
  expect(chat.previews).toHaveBeenCalledTimes(2);
  expect(screen.getByRole("button", { name: `Message ${FIELD.name}` })).toBeTruthy();

  await advance(PET_POLL_MS);
  expect(chat.previews).toHaveBeenCalledTimes(3);
});

test("the pill follows the most recent bot and polls sooner while a reply is on its way", async () => {
  vi.useFakeTimers();
  render(() => <Pet />);
  await flush();
  // Nobody has talked yet: the newest bot is the most recent.
  expect(screen.getByRole("button", { name: `Call ${FIELD.name}` })).toBeTruthy();

  chat.previews.mockResolvedValue({
    previews: [
      preview(ARCHIVE.id, { message: message(2, "2026-02-01T00:00:00.000Z"), run: RUNNING }),
      preview(FIELD.id),
    ],
  });
  await advance(PET_POLL_MS);
  expect(screen.getByRole("button", { name: `Call ${ARCHIVE.name}` })).toBeTruthy();
  expect(screen.getByRole("button", { name: `Message ${ARCHIVE.name}` })).toBeTruthy();
  expect(bots.list).toHaveBeenCalledOnce();

  await advance(PET_POLL_ACTIVE_MS);
  expect(chat.previews).toHaveBeenCalledTimes(3);
});

test("a bot the pet has not met reloads the bot list", async () => {
  vi.useFakeTimers();
  bots.list.mockResolvedValueOnce({ bots: [ARCHIVE] });
  chat.previews.mockResolvedValueOnce({ previews: [preview(ARCHIVE.id)] });
  render(() => <Pet />);
  await flush();
  expect(screen.getByRole("button", { name: `Call ${ARCHIVE.name}` })).toBeTruthy();

  await advance(PET_POLL_MS);
  expect(bots.list).toHaveBeenCalledTimes(2);
  expect(screen.getByRole("button", { name: `Call ${FIELD.name}` })).toBeTruthy();

  await advance(PET_POLL_MS);
  expect(bots.list).toHaveBeenCalledTimes(2);
});

test("the pencil sends to the most recent bot, then folds away and refreshes", async () => {
  localStorage.setItem("hush-chat-seen", JSON.stringify({ [FIELD.id]: 3, [ARCHIVE.id]: 0 }));
  chat.previews.mockResolvedValue({
    previews: [
      preview(ARCHIVE.id),
      preview(FIELD.id, { message: message(3, "2026-02-01T00:00:00.000Z") }),
    ],
  });
  render(() => <Pet />);
  const pencil = await screen.findByRole("button", { name: `Message ${FIELD.name}` });
  await flush();
  fireEvent.click(pencil);

  const input = screen.getByRole<HTMLInputElement>("textbox", { name: `Message ${FIELD.name}` });
  expect(document.activeElement).toBe(input);
  expect(input.placeholder).toBe(`Message ${FIELD.name}…`);
  // Only the input and its send button show while it is open.
  expect(screen.queryByRole("button", { name: `Call ${FIELD.name}` })).toBeNull();
  const send = screen.getByRole<HTMLButtonElement>("button", { name: "Send message" });
  expect(send.disabled).toBe(true);

  fireEvent.input(input, { target: { value: "  Pick up the notes.  " } });
  expect(send.disabled).toBe(false);
  const polls = chat.previews.mock.calls.length;
  fireEvent.keyDown(input, { key: "Enter" });
  await flush();

  expect(chat.send).toHaveBeenCalledExactlyOnceWith({
    botId: FIELD.id,
    text: "Pick up the notes.",
    clientNonce: expect.any(String),
    questions: true,
  });
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: `Message ${FIELD.name}` }),
  );
  // Refreshed at once, not on the next tick.
  expect(chat.previews.mock.calls.length).toBe(polls + 1);
  // The owner's own message (the next seq) is already seen: it never lights the bell.
  expect(JSON.parse(localStorage.getItem("hush-chat-seen") ?? "{}")).toEqual({
    [FIELD.id]: 4,
    [ARCHIVE.id]: 0,
  });

  fireEvent.click(screen.getByRole("button", { name: `Message ${FIELD.name}` }));
  expect(
    screen.getByRole<HTMLInputElement>("textbox", { name: `Message ${FIELD.name}` }).value,
  ).toBe("");
});

test("words from the pencil answer the bot's open question in the owner's own words", async () => {
  const asking: Message = {
    ...message(3, "2026-02-01T00:00:00.000Z"),
    blocks: [
      { kind: "text", text: "Happy to help." },
      {
        kind: "question",
        id: "question-1",
        question: "Where should we start?",
        options: [{ label: "Quick summary" }, { label: "Deep dive" }],
      },
    ],
  };
  chat.previews.mockResolvedValue({
    previews: [preview(ARCHIVE.id), preview(FIELD.id, { message: asking })],
  });
  render(() => <Pet />);
  fireEvent.click(await screen.findByRole("button", { name: `Message ${FIELD.name}` }));
  const input = screen.getByRole<HTMLInputElement>("textbox", { name: `Message ${FIELD.name}` });
  fireEvent.input(input, { target: { value: "Only the risks" } });
  fireEvent.keyDown(input, { key: "Enter" });
  await flush();

  expect(chat.send).toHaveBeenCalledExactlyOnceWith({
    botId: FIELD.id,
    text: "Only the risks",
    clientNonce: expect.any(String),
    answering: { blockId: "question-1", selected: [] },
    questions: true,
  });
});

test("a send never hides replies that were already waiting, nor counts itself", async () => {
  localStorage.setItem("hush-chat-seen", JSON.stringify({ [FIELD.id]: 1 }));
  chat.previews.mockResolvedValue({
    previews: [preview(FIELD.id, { message: message(3, "2026-02-01T00:00:00.000Z") })],
  });
  bots.list.mockResolvedValue({ bots: [FIELD] });
  // The owner's message takes the next seq.
  chat.send.mockImplementation(async () => {
    chat.previews.mockResolvedValue({
      previews: [preview(FIELD.id, { message: message(4, "2026-02-02T00:00:00.000Z") })],
    });
    return { runId: "run-sent" };
  });
  render(() => <Pet />);
  expect(await screen.findByRole("button", { name: "Notifications, 2" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: `Message ${FIELD.name}` }));
  await flush();
  const input = screen.getByRole("textbox", { name: `Message ${FIELD.name}` });
  fireEvent.input(input, { target: { value: "Thanks." } });
  fireEvent.keyDown(input, { key: "Enter" });
  await flush();

  expect(chat.send).toHaveBeenCalledOnce();
  expect(JSON.parse(localStorage.getItem("hush-chat-seen") ?? "{}")).toEqual({ [FIELD.id]: 1 });
  // The two waiting replies still count; the owner's own message does not.
  expect(screen.getByRole("button", { name: "Notifications, 2" })).toBeTruthy();
});

test("sending follows the composer's rules", async () => {
  system.status.mockResolvedValue({
    modelConnected: false,
    model: null,
    computers: NO_COMPUTERS,
  });
  chat.previews.mockResolvedValue({
    previews: [preview(ARCHIVE.id), preview(FIELD.id, { run: RUNNING })],
  });
  const { unmount } = render(() => <Pet />);
  fireEvent.click(await screen.findByRole("button", { name: `Message ${FIELD.name}` }));
  await flush();
  const input = screen.getByRole("textbox", { name: `Message ${FIELD.name}` });
  const send = () => screen.getByRole<HTMLButtonElement>("button", { name: "Send message" });

  // No model and a reply under way: nothing sends, even on Enter.
  fireEvent.input(input, { target: { value: "Next question" } });
  expect(send().disabled).toBe(true);
  fireEvent.keyDown(input, { key: "Enter" });
  unmount();

  system.status.mockResolvedValue({
    modelConnected: true,
    model: "test/model",
    computers: NO_COMPUTERS,
  });
  render(() => <Pet />);
  fireEvent.click(await screen.findByRole("button", { name: `Message ${FIELD.name}` }));
  await flush();
  const next = screen.getByRole("textbox", { name: `Message ${FIELD.name}` });
  fireEvent.input(next, { target: { value: "Next question" } });
  // Still running: the bot answers one message at a time.
  expect(send().disabled).toBe(true);
  fireEvent.input(next, { target: { value: "   " } });
  expect(send().disabled).toBe(true);
  // An IME composition's Enter picks a candidate; it never sends.
  fireEvent.keyDown(next, { key: "Enter", keyCode: 229 });
  expect(chat.send).not.toHaveBeenCalled();
});

test("no connected model means no send, even with nothing running", async () => {
  system.status.mockResolvedValue({
    modelConnected: false,
    model: null,
    computers: NO_COMPUTERS,
  });
  render(() => <Pet />);
  fireEvent.click(await screen.findByRole("button", { name: `Message ${FIELD.name}` }));
  await flush();
  const input = screen.getByRole("textbox", { name: `Message ${FIELD.name}` });
  fireEvent.input(input, { target: { value: "Next question" } });
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Send message" }).disabled).toBe(
    true,
  );
  fireEvent.keyDown(input, { key: "Enter" });
  await flush();
  expect(chat.send).not.toHaveBeenCalled();
});

test("an oversized or blank draft never sends", async () => {
  render(() => <Pet />);
  fireEvent.click(await screen.findByRole("button", { name: `Message ${FIELD.name}` }));
  await flush();
  const input = screen.getByRole<HTMLInputElement>("textbox", { name: `Message ${FIELD.name}` });
  const send = screen.getByRole<HTMLButtonElement>("button", { name: "Send message" });
  expect(input.maxLength).toBe(MESSAGE_TEXT_MAX_LENGTH);
  fireEvent.input(input, { target: { value: "a".repeat(MESSAGE_TEXT_MAX_LENGTH + 1) } });
  expect(send.disabled).toBe(true);
  fireEvent.input(input, { target: { value: "a".repeat(MESSAGE_TEXT_MAX_LENGTH) } });
  expect(send.disabled).toBe(false);
});

test("Esc folds the input away and the pencil brings the draft back", async () => {
  render(() => <Pet />);
  fireEvent.click(await screen.findByRole("button", { name: `Message ${FIELD.name}` }));
  const input = screen.getByRole("textbox", { name: `Message ${FIELD.name}` });
  fireEvent.input(input, { target: { value: "Keep this" } });
  fireEvent.keyDown(input, { key: "Escape" });

  expect(screen.queryByRole("textbox")).toBeNull();
  const pencil = screen.getByRole("button", { name: `Message ${FIELD.name}` });
  expect(document.activeElement).toBe(pencil);
  fireEvent.click(pencil);
  expect(
    screen.getByRole<HTMLInputElement>("textbox", { name: `Message ${FIELD.name}` }).value,
  ).toBe("Keep this");
  expect(chat.send).not.toHaveBeenCalled();
});

test("a failed send keeps the draft, and retrying the same text reuses its key", async () => {
  chat.send.mockRejectedValueOnce(new ORPCError("CONFLICT"));
  render(() => <Pet />);
  fireEvent.click(await screen.findByRole("button", { name: `Message ${FIELD.name}` }));
  await flush();
  const input = screen.getByRole<HTMLInputElement>("textbox", { name: `Message ${FIELD.name}` });
  fireEvent.input(input, { target: { value: "Try again" } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await flush();

  expect(input.value).toBe("Try again");
  expect(input.getAttribute("aria-invalid")).toBe("true");
  fireEvent.keyDown(input, { key: "Enter" });
  await flush();

  expect(chat.send).toHaveBeenCalledTimes(2);
  const [first, second] = chat.send.mock.calls.map(([call]) => call.clientNonce as string);
  expect(second).toBe(first);
  expect(screen.queryByRole("textbox")).toBeNull();
});

test("the waveform opens the Call dialog for the most recent bot; nothing else happens", async () => {
  render(() => <Pet />);
  fireEvent.click(await screen.findByRole("button", { name: `Call ${FIELD.name}` }));
  expect(bridge().open).toHaveBeenCalledExactlyOnceWith({ view: "call", botId: FIELD.id });
  expect(chat.send).not.toHaveBeenCalled();
});

test("the bell counts unread replies plus bots that need you, and leads to the right chat", async () => {
  localStorage.setItem("hush-chat-seen", JSON.stringify({ [ARCHIVE.id]: 1, [FIELD.id]: 2 }));
  chat.previews.mockResolvedValue({
    previews: [
      preview(ARCHIVE.id, { message: message(4, "2026-02-01T00:00:00.000Z") }),
      preview(FIELD.id, { message: message(2, "2026-01-05T00:00:00.000Z"), control: NEEDS_YOU }),
    ],
  });
  const { container } = render(() => <Pet />);
  const bell = await screen.findByRole("button", { name: "Notifications, 4" });
  expect(container.querySelector(".pet-badge")?.textContent).toBe("4");

  // The bot that needs you comes first, with its computer shown by the main window.
  fireEvent.click(bell);
  expect(bridge().open).toHaveBeenLastCalledWith({ view: "chat", botId: FIELD.id });

  // The main window read Archive: its storage write clears that part of the count.
  localStorage.setItem("hush-chat-seen", JSON.stringify({ [ARCHIVE.id]: 4, [FIELD.id]: 2 }));
  window.dispatchEvent(new StorageEvent("storage", { key: "hush-chat-seen" }));
  expect(screen.getByRole("button", { name: "Notifications, 1" })).toBeTruthy();
});

test("the bell leads to the newest unread chat, or just the app", async () => {
  vi.useFakeTimers();
  localStorage.setItem("hush-chat-seen", JSON.stringify({ [ARCHIVE.id]: 1, [FIELD.id]: 2 }));
  chat.previews.mockResolvedValue({
    previews: [
      preview(ARCHIVE.id, { message: message(4, "2026-02-01T00:00:00.000Z") }),
      preview(FIELD.id, { message: message(2, "2026-02-02T00:00:00.000Z") }),
    ],
  });
  const { container } = render(() => <Pet />);
  await flush();
  fireEvent.click(screen.getByRole("button", { name: "Notifications, 3" }));
  expect(bridge().open).toHaveBeenLastCalledWith({ view: "chat", botId: ARCHIVE.id });

  localStorage.setItem("hush-chat-seen", JSON.stringify({ [ARCHIVE.id]: 4, [FIELD.id]: 2 }));
  // Each tick re-reads the marks too, in case a storage event never came.
  await advance(PET_POLL_MS);
  const bell = screen.getByRole("button", { name: "Notifications" });
  expect(container.querySelector(".pet-badge")).toBeNull();
  fireEvent.click(bell);
  expect(bridge().open).toHaveBeenLastCalledWith({ view: "chat" });
});

test("the mascot plays the working loop only while a reply runs, and stays still under reduced motion", async () => {
  vi.useFakeTimers();
  let reduced = false;
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(prefers-reduced-motion: reduce)" && reduced,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  chat.previews.mockResolvedValue({
    previews: [preview(ARCHIVE.id), preview(FIELD.id, { run: RUNNING })],
  });
  const first = render(() => <Pet />);
  await flush();
  expect(mascot(first.container)).toBe("/assets/hush-working.gif");

  chat.previews.mockResolvedValue({ previews: [preview(ARCHIVE.id), preview(FIELD.id)] });
  await advance(PET_POLL_ACTIVE_MS);
  expect(mascot(first.container)).toBe("/assets/hush.png");
  first.unmount();

  reduced = true;
  chat.previews.mockResolvedValue({
    previews: [preview(ARCHIVE.id), preview(FIELD.id, { run: RUNNING })],
  });
  const second = render(() => <Pet />);
  await flush();
  expect(mascot(second.container)).toBe("/assets/hush.png");
});

test("the window is told the content's whole-pixel size, once per change", async () => {
  let observed: (() => void) | undefined;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        observed = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
  const { container } = render(() => <Pet />);
  const root = container.firstElementChild as HTMLElement;
  let box = { width: 131.2, height: 100.01 };
  root.getBoundingClientRect = () => box as DOMRect;

  observed?.();
  observed?.();
  expect(bridge().resize).toHaveBeenCalledExactlyOnceWith(132, 101);
  box = { width: 336, height: 132 };
  observed?.();
  expect(bridge().resize).toHaveBeenLastCalledWith(336, 132);
  expect(bridge().resize).toHaveBeenCalledTimes(2);
  await flush();
});

test("in a plain browser the bell opens the app in a new tab", async () => {
  delete window.hushPet;
  const open = vi.spyOn(window, "open").mockReturnValue(null);
  render(() => <Pet />);
  fireEvent.click(await screen.findByRole("button", { name: `Call ${FIELD.name}` }));
  expect(open).toHaveBeenLastCalledWith(`/#view=call&bot=${FIELD.id}`, "_blank", "noopener");
  fireEvent.click(screen.getByRole("button", { name: "Notifications" }));
  expect(open).toHaveBeenLastCalledWith("/#view=chat", "_blank", "noopener");
});

test("a new bot reply cheers for a while; the first load and the owner's own messages do not", async () => {
  vi.useFakeTimers();
  bots.list.mockResolvedValue({ bots: [FIELD] });
  chat.previews.mockResolvedValue({
    previews: [preview(FIELD.id, { message: message(3, "2026-02-01T00:00:00.000Z") })],
  });
  const { container } = render(() => <Pet />);
  await flush();
  expect(face(container)).toBe("idle");

  // The owner wrote (from the main window): never news.
  chat.previews.mockResolvedValue({
    previews: [
      preview(FIELD.id, {
        message: { ...message(4, "2026-02-01T00:01:00.000Z"), role: "user" },
      }),
    ],
  });
  await advance(PET_POLL_MS);
  expect(face(container)).toBe("idle");

  chat.previews.mockResolvedValue({
    previews: [preview(FIELD.id, { message: message(5, "2026-02-01T00:02:00.000Z") })],
  });
  await advance(PET_POLL_MS);
  expect(face(container)).toBe("happy");
  await advance(HAPPY_REPLY_MS - 1);
  expect(face(container)).toBe("happy");
  await advance(1);
  expect(face(container)).toBe("idle");
});

test("a bot that needs you raises the alert for as long as it waits", async () => {
  vi.useFakeTimers();
  chat.previews.mockResolvedValue({
    previews: [preview(ARCHIVE.id), preview(FIELD.id, { control: NEEDS_YOU })],
  });
  const { container } = render(() => <Pet />);
  await flush();
  expect(face(container)).toBe("alert");
  await advance(PET_POLL_MS * 3);
  expect(face(container)).toBe("alert");

  chat.previews.mockResolvedValue({ previews: [preview(ARCHIVE.id), preview(FIELD.id)] });
  await advance(PET_POLL_MS);
  expect(face(container)).toBe("idle");
});

test("a send shows on the mascot, and a failed one says oops before it listens again", async () => {
  vi.useFakeTimers();
  let fail: (error: Error) => void = () => {};
  chat.send.mockImplementation(
    () =>
      new Promise((_resolve, reject) => {
        fail = reject;
      }),
  );
  const { container } = render(() => <Pet />);
  await flush();
  fireEvent.click(screen.getByRole("button", { name: `Message ${FIELD.name}` }));
  expect(face(container)).toBe("listening");
  fireEvent.input(screen.getByRole("textbox", { name: `Message ${FIELD.name}` }), {
    target: { value: "Hello" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  expect(face(container)).toBe("sending");

  fail(new Error("Offline test failure"));
  await flush();
  expect(face(container)).toBe("oops");
  await advance(OOPS_MS);
  expect(face(container)).toBe("listening");
});

test("a feed that keeps failing says oops once, and only signed in", async () => {
  vi.useFakeTimers();
  const { container } = render(() => <Pet />);
  await flush();
  chat.previews.mockRejectedValue(new Error("Offline test failure"));
  await advance(PET_POLL_MS);
  await advance(PET_POLL_MS);
  expect(face(container)).toBe("idle");
  await advance(PET_POLL_MS);
  expect(face(container)).toBe("oops");
  await advance(OOPS_MS);
  expect(face(container)).toBe("idle");
  // The streak goes on; the oops does not repeat.
  await advance(PET_POLL_MS * 2);
  expect(face(container)).toBe("idle");
});

test("after ten quiet minutes it sleeps, and a pointer wakes it", async () => {
  vi.useFakeTimers();
  const { container } = render(() => <Pet />);
  await flush();
  await advance(SLEEPY_AFTER_MS - 1);
  expect(face(container)).toBe("idle");
  await advance(1);
  expect(face(container)).toBe("sleepy");

  const root = container.firstElementChild as HTMLElement;
  fireEvent.pointerEnter(root);
  expect(face(container)).toBe("listening");
  fireEvent.pointerLeave(root);
  expect(face(container)).toBe("idle");
});

test("a running reply keeps it awake", async () => {
  vi.useFakeTimers();
  chat.previews.mockResolvedValue({
    previews: [preview(ARCHIVE.id), preview(FIELD.id, { run: RUNNING })],
  });
  const { container } = render(() => <Pet />);
  await flush();
  await advance(SLEEPY_AFTER_MS - PET_POLL_MS);
  chat.previews.mockResolvedValue({ previews: [preview(ARCHIVE.id), preview(FIELD.id)] });
  await advance(PET_POLL_MS);
  expect(face(container)).toBe("idle");
  await advance(SLEEPY_AFTER_MS - PET_POLL_MS * 2);
  expect(face(container)).toBe("idle");
});

test("dragging the mascot moves the window and dangles it; a press boops it", async () => {
  vi.useFakeTimers();
  const pet = {
    resize: vi.fn(),
    open: vi.fn(),
    dragBy: vi.fn(),
    dragEnd: vi.fn(),
    resetPosition: vi.fn(),
  };
  window.hushPet = pet;
  const { container } = render(() => <Pet />);
  await flush();
  const mascotStage = screen.getByRole("img", { name: "Hush" });
  mascotStage.setPointerCapture = vi.fn();

  fireEvent.pointerDown(mascotStage, { button: 0, pointerId: 1, screenX: 0, screenY: 0 });
  fireEvent.pointerMove(mascotStage, { button: 0, pointerId: 1, screenX: -30, screenY: 12 });
  expect(face(container)).toBe("dangling");
  await advance(16);
  expect(pet.dragBy).toHaveBeenCalledExactlyOnceWith(-30, 12);
  fireEvent.pointerUp(mascotStage, { button: 0, pointerId: 1, screenX: -30, screenY: 12 });
  expect(pet.dragEnd).toHaveBeenCalledOnce();
  expect(face(container)).toBe("idle");

  fireEvent.pointerDown(mascotStage, { button: 0, pointerId: 1, screenX: 0, screenY: 0 });
  fireEvent.pointerUp(mascotStage, { button: 0, pointerId: 1, screenX: 0, screenY: 0 });
  expect(face(container)).toBe("happy");
  await advance(HAPPY_BOOP_MS);
  expect(face(container)).toBe("idle");

  fireEvent.doubleClick(mascotStage);
  expect(pet.resetPosition).toHaveBeenCalledOnce();
  // The pill is no handle.
  const call = screen.getByRole("button", { name: `Call ${FIELD.name}` });
  fireEvent.pointerDown(call, { button: 0, pointerId: 2, screenX: 0, screenY: 0 });
  fireEvent.pointerMove(call, { button: 0, pointerId: 2, screenX: 40, screenY: 0 });
  await advance(16);
  fireEvent.pointerUp(call, { button: 0, pointerId: 2, screenX: 40, screenY: 0 });
  expect(face(container)).toBe("idle");
  expect(pet.dragBy).toHaveBeenCalledOnce();
});

test("a send refused for the plan keeps its draft and stays locked while it is edited", async () => {
  vi.useFakeTimers();
  chat.send.mockRejectedValueOnce(
    new ORPCError("SUBSCRIPTION_REQUIRED", { status: 402, data: { reason: "expired" } }),
  );
  render(() => <Pet />);
  await flush();
  fireEvent.click(screen.getByRole("button", { name: `Message ${FIELD.name}` }));
  await flush();
  const input = screen.getByRole<HTMLInputElement>("textbox", { name: `Message ${FIELD.name}` });
  fireEvent.input(input, { target: { value: "Still here?" } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await flush();

  expect(screen.getByRole("alert").textContent).toBe("Subscribe to send messages.Open Hush");
  expect(input.value).toBe("Still here?");

  // Editing does not override a known refusal.
  fireEvent.input(input, { target: { value: "Still here" } });
  expect(screen.getByRole("alert")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  expect(chat.send).toHaveBeenCalledOnce();
  // A fresh account read can confirm that sending is available again.
  await advance(PET_POLL_MS);
  expect(screen.queryByRole("alert")).toBeNull();
  chat.send.mockRejectedValueOnce(new ORPCError("CONFLICT"));
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await flush();
  expect(screen.queryByText("Subscribe to send messages.")).toBeNull();
  expect(input.getAttribute("aria-invalid")).toBe("true");
});

test.each(["missing", "expired"] as const)(
  "the pet cannot send with a %s subscription",
  async (status) => {
    auth.me.mockResolvedValue({
      ...ENTITLED_ME,
      subscription:
        status === "missing" ? null : { ...ENTITLED_ME.subscription, status: "expired" },
    });
    render(() => <Pet />);
    await flush();
    fireEvent.click(screen.getByRole("button", { name: `Message ${FIELD.name}` }));
    const input = screen.getByRole<HTMLInputElement>("textbox", { name: `Message ${FIELD.name}` });
    fireEvent.input(input, { target: { value: "Save this draft." } });
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Send message" }).disabled).toBe(
      true,
    );
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    expect(chat.send).not.toHaveBeenCalled();
    expect(input.value).toBe("Save this draft.");
    const open = screen.getByRole("button", { name: "Open Hush" });
    fireEvent.blur(input, { relatedTarget: open });
    expect(screen.getByRole("textbox", { name: `Message ${FIELD.name}` })).toBe(input);
    fireEvent.click(open);
    expect(bridge().open).toHaveBeenCalledExactlyOnceWith({ view: "chat", botId: FIELD.id });
  },
);

test("the pet waits for subscription confirmation and fails closed until a later successful read", async () => {
  vi.useFakeTimers();
  let reject: (failure: Error) => void = () => {};
  auth.me.mockImplementationOnce(
    () =>
      new Promise((_resolve, no) => {
        reject = no;
      }),
  );
  render(() => <Pet />);
  await flush();
  fireEvent.click(screen.getByRole("button", { name: `Message ${FIELD.name}` }));
  const input = screen.getByRole<HTMLInputElement>("textbox", { name: `Message ${FIELD.name}` });
  fireEvent.input(input, { target: { value: "Save this draft." } });
  const send = screen.getByRole<HTMLButtonElement>("button", { name: "Send message" });
  expect(send.disabled).toBe(true);
  expect(screen.getByText("Checking your subscription…")).toBeTruthy();
  reject(new Error("Offline account read"));
  await flush();
  expect(screen.getByText("Couldn’t check your subscription.")).toBeTruthy();
  expect(send.disabled).toBe(true);
  fireEvent.keyDown(input, { key: "Enter" });
  expect(chat.send).not.toHaveBeenCalled();
  await advance(PET_POLL_MS);
  expect(send.disabled).toBe(false);
  expect(input.value).toBe("Save this draft.");
});

test("the native pet waits for its connection and preserves a failed draft for retry", async () => {
  let finish: () => void = () => {};
  let fail: (error: Error) => void = () => {};
  const prepareConnection = vi.fn(
    () =>
      new Promise<void>((resolve, reject) => {
        finish = resolve;
        fail = reject;
      }),
  );
  window.hushPet = { resize: vi.fn(), open: vi.fn(), prepareConnection };
  render(() => <Pet />);
  await flush();
  fireEvent.click(screen.getByRole("button", { name: `Message ${FIELD.name}` }));
  const input = screen.getByRole<HTMLInputElement>("textbox", { name: `Message ${FIELD.name}` });
  fireEvent.input(input, { target: { value: "Read my notes." } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await flush();
  expect(prepareConnection).toHaveBeenCalledOnce();
  expect(chat.send).not.toHaveBeenCalled();
  fail(new Error("Connection unavailable"));
  await flush();
  expect(input.value).toBe("Read my notes.");
  expect(input.getAttribute("aria-invalid")).toBe("true");
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await flush();
  finish();
  await flush();
  expect(prepareConnection).toHaveBeenCalledTimes(2);
  expect(chat.send).toHaveBeenCalledOnce();
});

test("an older native pet opens Hush instead of sending without its required connection", async () => {
  system.status.mockResolvedValue({
    modelConnected: true,
    model: "test/model",
    computers: { ...NO_COMPUTERS, egress: true },
  });
  render(() => <Pet />);
  await flush();
  fireEvent.click(screen.getByRole("button", { name: `Message ${FIELD.name}` }));
  const input = screen.getByRole<HTMLInputElement>("textbox", { name: `Message ${FIELD.name}` });
  fireEvent.input(input, { target: { value: "Save this draft." } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await flush();
  expect(chat.send).not.toHaveBeenCalled();
  expect(input.value).toBe("Save this draft.");
  expect(window.hushPet?.open).toHaveBeenCalledWith({ botId: FIELD.id, view: "chat" });
});

test("a pet send waiting on connection is abandoned when the account changes", async () => {
  FakeChannel.open = [];
  vi.stubGlobal("BroadcastChannel", FakeChannel);
  const main = new FakeChannel("hush-auth");
  let finish: () => void = () => {};
  window.hushPet = {
    resize: vi.fn(),
    open: vi.fn(),
    prepareConnection: () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  };
  render(() => <Pet />);
  await flush();
  fireEvent.click(screen.getByRole("button", { name: `Message ${FIELD.name}` }));
  fireEvent.input(screen.getByRole("textbox", { name: `Message ${FIELD.name}` }), {
    target: { value: "Old account task." },
  });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await flush();
  main.postMessage("changed");
  finish();
  await flush();
  expect(chat.send).not.toHaveBeenCalled();
  main.close();
});
