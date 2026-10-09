import type { Bot, Message } from "@hush/contracts";
import { fireEvent, render, screen, within } from "@solidjs/testing-library";
import { afterEach, expect, test, vi } from "vitest";
import { ChatThread } from "./ChatThread";
import type { BotChat } from "./lib/workspace-store";
import { emptyBotChat } from "./lib/workspace-store";
import { flush, renderWithProps } from "./test-solid";

const bot: Bot = {
  id: "sample-bot",
  name: "Archive",
  description: "Organizes sample notes.",
  character: "lens",
  computerType: "confidential",
  createdAt: "2026-10-03T12:00:00.000Z",
};
const user: Message = {
  id: "message-user",
  seq: 1,
  role: "user",
  blocks: [{ kind: "text", text: "Sort these sample notes." }],
  runId: "sample-run",
  createdAt: "2026-10-03T12:00:00.000Z",
};
const reply: Message = {
  id: "message-reply",
  seq: 2,
  role: "bot",
  blocks: [{ kind: "text", text: "The sample notes are sorted." }],
  runId: "sample-run",
  createdAt: "2026-10-03T12:00:10.000Z",
};

const chatWith = (fields: Partial<BotChat>): BotChat => ({ ...emptyBotChat(), ...fields });
/** Past the gesture gate: scroll events now count as the reader's own. */
const settle = () => vi.advanceTimersByTime(300);

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("copy is explicit, preserves source text, and confirms success without copying tool activity", async () => {
  vi.useFakeTimers();
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  const formatted: Message = {
    ...reply,
    blocks: [
      { kind: "text", text: "**Sample result**" },
      { kind: "steps", steps: [{ label: "Read sample notes", count: 1 }], durationMs: 1_000 },
      { kind: "text", text: "```ts\nconst sorted = true;\n```" },
    ],
  };
  render(() => <ChatThread bot={bot} chat={chatWith({ messages: [user, formatted] })} />);
  expect(writeText).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Copy response" }));
  await flush(2);
  expect(writeText).toHaveBeenCalledExactlyOnceWith(
    "**Sample result**\n```ts\nconst sorted = true;\n```",
  );
  expect(screen.getByRole("status").textContent).toBe("Copied");
  vi.advanceTimersByTime(2_000);
  expect(screen.queryByRole("status")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Copy message" }));
  await flush(2);
  expect(writeText).toHaveBeenLastCalledWith("Sort these sample notes.");
});

test("clipboard denial shows safe feedback and allows a retry", async () => {
  const writeText = vi.fn().mockRejectedValueOnce(new Error("Sample browser denial"));
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  render(() => <ChatThread bot={bot} chat={chatWith({ messages: [reply] })} />);
  const copy = screen.getByRole("button", { name: "Copy response" });
  fireEvent.click(copy);
  await flush(2);
  expect(screen.getByRole("status").textContent).toBe("Couldn’t copy. Select the text to copy it.");
  expect(screen.queryByText("Sample browser denial")).toBeNull();
  writeText.mockResolvedValueOnce(undefined);
  fireEvent.click(copy);
  await flush(2);
  expect(screen.getByRole("status").textContent).toBe("Copied");
  expect(writeText).toHaveBeenCalledTimes(2);
});

test("an unavailable clipboard gives selectable-text guidance", async () => {
  vi.stubGlobal("navigator", {});
  render(() => <ChatThread bot={bot} chat={chatWith({ messages: [reply] })} />);
  fireEvent.click(screen.getByRole("button", { name: "Copy response" }));
  await flush(2);
  expect(screen.getByRole("status").textContent).toBe("Couldn’t copy. Select the text to copy it.");
});

test("stored bubbles include server timestamps, day separators, and factual delivery receipts", () => {
  const nextDay: Message = {
    ...user,
    id: "message-next",
    seq: 3,
    runId: "another-run",
    createdAt: "2026-10-05T12:00:00.000Z",
  };
  const messages = [user, reply, nextDay];
  render(() => <ChatThread bot={bot} chat={chatWith({ messages })} />);
  const thread = screen.getByRole("log", { name: "Conversation with Archive" });

  expect(thread.querySelectorAll(".thread-day")).toHaveLength(2);
  expect(
    [...thread.querySelectorAll(".msg-time")].map((time) => time.getAttribute("datetime")),
  ).toEqual(messages.map((message) => message.createdAt));
  const outgoing = screen.getAllByRole("article", { name: "Your message" });
  expect(within(outgoing[0]!).getByText("Read")).toBeTruthy();
  expect(within(outgoing[1]!).getByText("Sent")).toBeTruthy();
  expect(
    screen.getByRole("article", { name: "Archive's message" }).querySelector(".msg-bubble")
      ?.textContent,
  ).toBe("The sample notes are sorted.");
});

test("only bot replies recorded as privately inferred carry the shield", () => {
  const confidential: Message = { ...reply, inference: "confidential" };
  const standard: Message = { ...reply, id: "message-standard", seq: 3, inference: "standard" };
  const unrecorded: Message = { ...reply, id: "message-unrecorded", seq: 4 };
  // A user message never claims it, whatever it carries.
  const userFlagged: Message = {
    ...user,
    id: "message-user-flagged",
    seq: 5,
    inference: "confidential",
  };
  render(() => (
    <ChatThread
      bot={bot}
      chat={chatWith({
        messages: [user, confidential, standard, unrecorded, userFlagged],
        run: { id: "another-run", status: "running", createdAt: user.createdAt },
      })}
    />
  ));

  expect(screen.getAllByRole("img", { name: "Private inference" })).toHaveLength(1);
  const [marked, ...plain] = screen.getAllByRole("article", { name: "Archive's message" });
  const mark = within(marked!).getByRole("img", { name: "Private inference" });
  expect(mark.getAttribute("title")).toBe("Private inference");
  expect(mark.closest(".msg-meta")).toBeTruthy();
  // The reply's text is untouched.
  expect(marked!.querySelector(".msg-bubble")?.textContent).toBe("The sample notes are sorted.");
  expect(plain).toHaveLength(2);
  for (const article of plain) expect(within(article).queryByRole("img")).toBeNull();
  for (const article of screen.getAllByRole("article", { name: "Your message" })) {
    expect(within(article).queryByRole("img")).toBeNull();
  }
  // A reply still being written has no recorded runtime yet.
  expect(
    within(screen.getByRole("article", { name: "Archive's response" })).queryByRole("img"),
  ).toBeNull();
});

test("assistant replies render safe markdown while user text stays literal", () => {
  const instruction: Message = {
    ...user,
    blocks: [{ kind: "text", text: "Keep **this** exactly as written." }],
  };
  const formatted: Message = {
    ...reply,
    blocks: [
      {
        kind: "text",
        text: "## The plan\n\n- Read the notes\n- Keep them local\n\n```ts\nconst result = 1;\n```\n\n![A diagram](https://example.com/remote.png)",
      },
    ],
  };
  const { setProps } = renderWithProps(ChatThread, {
    bot,
    chat: chatWith({ messages: [instruction, formatted] }),
  });
  const assistant = screen.getByRole("article", { name: "Archive's message" });
  expect(within(assistant).getByRole("heading", { name: "The plan" })).toBeTruthy();
  expect(within(assistant).getAllByRole("listitem")).toHaveLength(2);
  expect(assistant.querySelector("pre code")?.textContent).toBe("const result = 1;");
  expect(assistant.querySelector(".msg-bubble img")).toBeNull();
  expect(within(assistant).getByText("A diagram")).toBeTruthy();
  expect(screen.getByText("Keep **this** exactly as written.")).toBeTruthy();

  // A reply still streaming renders the same safe markdown as it arrives.
  const shell: Message = { ...reply, blocks: [] };
  setProps({
    chat: chatWith({
      messages: [instruction, shell],
      run: { id: "sample-run", status: "running", createdAt: user.createdAt },
      live: {
        runId: "sample-run",
        message: {
          ...shell,
          blocks: [
            {
              kind: "text",
              id: "t1",
              text: "A **clear** reply.\n\n```ts\nconst pending = 2;",
              status: "streaming",
            },
          ],
        },
      },
    }),
  });
  const streaming = screen.getByRole("article", { name: "Archive's message" });
  expect(screen.queryByRole("article", { name: "Archive's response" })).toBeNull();
  expect(within(streaming).queryByRole("status")).toBeNull();
  expect(streaming.querySelector(".msg-bubble .markdown strong")?.textContent).toBe("clear");
  expect(streaming.querySelector("pre code")?.textContent).toBe("const pending = 2;");
  expect(streaming.querySelector(".msg-bubble img")).toBeNull();
});

test("queued and active work use only a compact accessible indicator until a reply arrives", () => {
  const queued = chatWith({
    messages: [user],
    run: { id: "sample-run", status: "queued", createdAt: user.createdAt },
  });
  const { setProps } = renderWithProps(ChatThread, { bot, chat: queued });
  expect(screen.getByRole("status").textContent).toBe("Queued");
  expect(screen.getAllByText("Queued")).toHaveLength(2);
  expect(screen.queryByText("Read")).toBeNull();

  const shell: Message = { ...reply, blocks: [] };
  const active: BotChat = {
    ...queued,
    run: { ...queued.run!, status: "running" },
    live: {
      runId: "sample-run",
      message: {
        ...shell,
        blocks: Array.from({ length: 8 }, (_, index) => ({
          kind: "tool" as const,
          id: `tool-${index}`,
          name: `sample_step_${index}`,
          callId: `call-${index}`,
          status: "complete" as const,
        })),
      },
    },
  };
  // Before `message.created` delivers the reply, only the indicator shows.
  setProps({ chat: active });

  expect(screen.getByRole("status").textContent).toBe("Thinking");
  expect(screen.queryByText(/sample step 7/)).toBeNull();
  expect(screen.queryByText("8 steps")).toBeNull();
  expect(screen.queryByRole("listitem")).toBeNull();
  expect(screen.getByRole("article", { name: "Archive's response" })).toBeTruthy();

  setProps({
    chat: {
      ...active,
      live: {
        runId: "sample-run",
        message: {
          ...shell,
          blocks: [
            { kind: "tool", id: "tool-1", name: "shell", callId: "call-1", status: "running" },
          ],
        },
      },
    },
  });
  expect(screen.getByRole("status").textContent).toBe("Running a command");
  expect(screen.queryByText("shell")).toBeNull();
  expect(screen.queryByText("Read")).toBeNull();
});

test("a cancelled run shows Stopped without implying an unread message was read", () => {
  render(() => (
    <ChatThread
      bot={bot}
      chat={chatWith({
        messages: [user],
        run: { id: "sample-run", status: "cancelled", createdAt: user.createdAt },
      })}
    />
  ));

  expect(screen.getByText("Sent")).toBeTruthy();
  expect(screen.getByText("Stopped")).toBeTruthy();
  expect(screen.getByRole("status").textContent).toBe("Response stopped.");
  expect(screen.queryByText("Read")).toBeNull();
  expect(screen.queryByRole("article", { name: "Archive's response" })).toBeNull();
});

test("a failed run says so once it has settled", () => {
  render(() => (
    <ChatThread
      bot={bot}
      chat={chatWith({
        messages: [user],
        run: { id: "sample-run", status: "failed", error: "Sample", createdAt: user.createdAt },
      })}
    />
  ));
  expect(screen.getByRole("status").textContent).toBe("Something went wrong.");
  expect(screen.getByText("Reply failed")).toBeTruthy();
  expect(screen.queryByText("Sample")).toBeNull();
});

test("a schedule's instruction reads Scheduled with its time, never as sent or read by the owner", () => {
  const scheduled: Message = { ...user, scheduleId: "sample-schedule" };
  render(() => (
    <ChatThread
      bot={bot}
      chat={chatWith({
        messages: [scheduled, reply],
        run: { id: "sample-run", status: "cancelled", createdAt: user.createdAt },
      })}
    />
  ));

  expect(screen.queryByRole("article", { name: "Your message" })).toBeNull();
  const instruction = screen.getByRole("article", { name: "Scheduled message" });
  expect(instruction.querySelector(".msg-bubble")?.textContent).toBe("Sort these sample notes.");
  const time = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" }).format(
    new Date(scheduled.createdAt),
  );
  expect(instruction.querySelector(".msg-meta")?.textContent).toBe(`Scheduled · ${time}`);
  expect(instruction.querySelector(".msg-time")?.getAttribute("datetime")).toBe(
    scheduled.createdAt,
  );
  // The reply follows as usual; the instruction claims neither delivery nor the run's state.
  expect(screen.getByRole("article", { name: "Archive's message" })).toBeTruthy();
  expect(screen.queryByText("Read")).toBeNull();
  expect(screen.queryByText("Sent")).toBeNull();
  expect(screen.queryByText("Stopped")).toBeNull();
});

test("new messages follow the bottom, respect scrolling up, and resume when the reader returns", () => {
  vi.useFakeTimers();
  const chat = chatWith({ messages: [user] });
  const { setProps } = renderWithProps(ChatThread, { bot, chat });
  const scroller = screen.getByRole("log");
  let height = 1_000;
  Object.defineProperties(scroller, {
    scrollHeight: { get: () => height, configurable: true },
    clientHeight: { value: 400, configurable: true },
  });

  settle();
  scroller.scrollTop = 600;
  fireEvent.scroll(scroller);
  height = 1_200;
  setProps({ chat: { ...chat, messages: [...chat.messages, reply] } });
  expect(scroller.scrollTop).toBe(1_200);

  settle();
  scroller.scrollTop = 200;
  fireEvent.scroll(scroller);
  height = 1_400;
  setProps({
    chat: { ...chat, messages: [...chat.messages, reply, { ...reply, id: "second-reply" }] },
  });
  expect(scroller.scrollTop).toBe(200);

  scroller.scrollTop = 1_000;
  fireEvent.scroll(scroller);
  height = 1_600;
  setProps({
    chat: { ...chat, messages: [...chat.messages, reply, { ...reply, id: "third-reply" }] },
  });
  expect(scroller.scrollTop).toBe(1_600);

  settle();
  scroller.scrollTop = 200;
  fireEvent.scroll(scroller);
  setProps({ bot: { ...bot, id: "another-bot" }, chat });
  expect(scroller.scrollTop).toBe(1_600);
});

test("a scroll right after the transcript moved itself is not the reader leaving", () => {
  vi.useFakeTimers();
  const chat = chatWith({ messages: [user] });
  const { setProps } = renderWithProps(ChatThread, { bot, chat });
  const scroller = screen.getByRole("log");
  let height = 1_000;
  Object.defineProperties(scroller, {
    scrollHeight: { get: () => height, configurable: true },
    clientHeight: { value: 400, configurable: true },
  });

  // The browser settles a programmatic scroll with events of its own, within the gate.
  vi.advanceTimersByTime(100);
  scroller.scrollTop = 200;
  fireEvent.scroll(scroller);
  expect(screen.queryByRole("button", { name: "Return to latest message" })).toBeNull();
  height = 1_200;
  setProps({ chat: { ...chat, messages: [...chat.messages, reply] } });
  expect(scroller.scrollTop).toBe(1_200);

  // Past the gate the same gesture is the reader's.
  settle();
  scroller.scrollTop = 200;
  fireEvent.scroll(scroller);
  expect(screen.getByRole("button", { name: "Return to latest message" })).toBeTruthy();
  height = 1_400;
  setProps({
    chat: { ...chat, messages: [...chat.messages, reply, { ...reply, id: "second-reply" }] },
  });
  expect(scroller.scrollTop).toBe(200);

  // Reaching the end again counts at once, gate or not.
  scroller.scrollTop = 1_000;
  fireEvent.scroll(scroller);
  expect(screen.queryByRole("button", { name: "Return to latest message" })).toBeNull();
});

test("Latest returns focus to the transcript and resumes following without jumping while reading", () => {
  vi.useFakeTimers();
  const chat = chatWith({
    messages: [user],
    run: { id: "sample-run", status: "running", createdAt: user.createdAt },
  });
  const { setProps } = renderWithProps(ChatThread, { bot, chat });
  const scroller = screen.getByRole("log");
  let height = 1_000;
  Object.defineProperties(scroller, {
    scrollHeight: { get: () => height, configurable: true },
    clientHeight: { value: 400, configurable: true },
  });
  expect(screen.queryByRole("button", { name: "Return to latest message" })).toBeNull();
  settle();
  scroller.scrollTop = 200;
  fireEvent.scroll(scroller);
  const latest = screen.getByRole("button", { name: "Return to latest message" });
  expect(latest.getAttribute("aria-controls")).toBe(scroller.id);

  height = 1_200;
  setProps({
    chat: {
      ...chat,
      messages: [...chat.messages, reply],
      run: { ...chat.run!, status: "done" },
    },
  });
  expect(scroller.scrollTop).toBe(200);
  latest.focus();
  fireEvent.click(latest);
  expect(scroller.scrollTop).toBe(1_200);
  expect(document.activeElement).toBe(scroller);
  expect(screen.queryByRole("button", { name: "Return to latest message" })).toBeNull();

  height = 1_400;
  setProps({
    chat: {
      ...chat,
      messages: [...chat.messages, reply, { ...reply, id: "next-reply" }],
      run: { ...chat.run!, status: "done" },
    },
  });
  expect(scroller.scrollTop).toBe(1_400);
  settle();
  scroller.scrollTop = 200;
  fireEvent.scroll(scroller);
  expect(screen.getByRole("button", { name: "Return to latest message" })).toBeTruthy();
  setProps({ bot: { ...bot, id: "another-bot" }, chat });
  expect(screen.queryByRole("button", { name: "Return to latest message" })).toBeNull();
});

test("pane resizing and transcript reflow keep the latest message visible unless the reader scrolls up", () => {
  vi.useFakeTimers();
  const observe = vi.fn();
  const disconnect = vi.fn();
  let resize: (target: Element) => void = () => {};
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe = observe;
      disconnect = disconnect;
      unobserve = vi.fn();

      constructor(callback: ResizeObserverCallback) {
        resize = (target) => callback([{ target } as ResizeObserverEntry], this);
      }
    },
  );
  const chat = chatWith({ messages: [user, reply] });
  const { unmount } = render(() => <ChatThread bot={bot} chat={chat} />);
  const scroller = screen.getByRole("log");
  const content = scroller.querySelector(".thread-content");
  if (!content) throw new Error("The conversation must have a transcript.");

  // Model real scroll clamping: the full-width conversation initially fits.
  let scrollHeight = 500;
  let clientHeight = 563;
  let scrollTop = 0;
  Object.defineProperties(scroller, {
    scrollHeight: { get: () => scrollHeight },
    clientHeight: { get: () => clientHeight },
    scrollTop: {
      get: () => scrollTop,
      set: (value: number) => {
        scrollTop = Math.max(0, Math.min(value, scrollHeight - clientHeight));
      },
    },
  });
  expect(observe).toHaveBeenCalledTimes(2);
  expect(observe).toHaveBeenCalledWith(scroller);
  expect(observe).toHaveBeenCalledWith(content);
  resize(scroller);
  expect(scroller.scrollTop).toBe(0);

  // A computer pane narrows the chat; the same messages now wrap below the fold.
  scrollHeight = 734;
  resize(scroller);
  expect(scroller.scrollTop).toBe(171);

  // Further content reflow also follows the bottom without a new chat snapshot.
  scrollHeight = 1_100;
  resize(content);
  expect(scroller.scrollTop).toBe(537);

  settle();
  scroller.scrollTop = 100;
  fireEvent.scroll(scroller);
  scrollHeight = 1_300;
  clientHeight = 480;
  resize(scroller);
  resize(content);
  expect(scroller.scrollTop).toBe(100);

  // Returning to the end opts back into following future layout changes.
  scroller.scrollTop = 820;
  fireEvent.scroll(scroller);
  scrollHeight = 1_400;
  resize(content);
  expect(scroller.scrollTop).toBe(920);
  clientHeight = 600;
  resize(scroller);
  expect(scroller.scrollTop).toBe(800);

  unmount();
  expect(disconnect).toHaveBeenCalledOnce();
});

test("the reader's own scroll counts even while streaming re-pins faster than the gate", () => {
  vi.useFakeTimers();
  let resize: () => void = () => {};
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();

      constructor(callback: ResizeObserverCallback) {
        resize = () => callback([], this);
      }
    },
  );
  const chat = chatWith({
    messages: [user, reply],
    run: { id: "sample-run", status: "running", createdAt: user.createdAt },
  });
  render(() => <ChatThread bot={bot} chat={chat} />);
  const scroller = screen.getByRole("log");
  let height = 1_000;
  Object.defineProperties(scroller, {
    scrollHeight: { get: () => height, configurable: true },
    clientHeight: { value: 400, configurable: true },
  });

  // Streamed text grows the transcript every frame; each growth re-pins.
  height = 1_016;
  resize();
  vi.advanceTimersByTime(16);
  height = 1_032;
  resize();
  expect(scroller.scrollTop).toBe(1_032);

  // 16 ms later the reader wheels up: theirs, however fresh the last pin.
  vi.advanceTimersByTime(16);
  fireEvent.wheel(scroller, { deltaY: -120 });
  scroller.scrollTop = 200;
  fireEvent.scroll(scroller);
  expect(screen.getByRole("button", { name: "Return to latest message" })).toBeTruthy();

  // The next growth frame leaves them where they are.
  vi.advanceTimersByTime(16);
  height = 1_048;
  resize();
  expect(scroller.scrollTop).toBe(200);

  // Without a gesture, a scroll inside the gate is still the browser settling.
  fireEvent.click(screen.getByRole("button", { name: "Return to latest message" }));
  expect(scroller.scrollTop).toBe(1_048);
  vi.advanceTimersByTime(16);
  scroller.scrollTop = 900;
  fireEvent.scroll(scroller);
  expect(screen.queryByRole("button", { name: "Return to latest message" })).toBeNull();
  height = 1_064;
  resize();
  expect(scroller.scrollTop).toBe(1_064);
});
