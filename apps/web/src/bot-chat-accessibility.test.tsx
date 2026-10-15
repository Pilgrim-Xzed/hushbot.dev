import type { Bot, ChatPreview, Message, Run } from "@hush/contracts";
import { BOT_CONTROL } from "@hush/contracts";
import { cleanup, render, screen, within } from "@solidjs/testing-library";
import { expect, test } from "vitest";
import { BotChatItem } from "./BotChatItem";

const BOT: Bot = {
  id: "verify-bot",
  name: "Scout",
  description: "Finds things.",
  character: "lens",
  createdAt: "2026-01-01T00:00:00.000Z",
};

const todayNoon = "2026-01-01T12:00:00.000Z";

const reply: Message = {
  id: "verify-reply",
  seq: 5,
  role: "bot",
  blocks: [{ kind: "text", text: "Fresh findings." }],
  runId: "run-done",
  createdAt: todayNoon,
};

const userMessage: Message = {
  id: "verify-user",
  seq: 6,
  role: "user",
  blocks: [{ kind: "text", text: "Please dig deeper." }],
  runId: "run-live",
  createdAt: todayNoon,
};

const runningRun: Run = { id: "run-live", status: "running", createdAt: todayNoon };

const previewWith = (message: Message | null, run: Run | null): ChatPreview => ({
  botId: BOT.id,
  message,
  run,
  control: BOT_CONTROL,
});

const renderRow = (props: Partial<Parameters<typeof BotChatItem>[0]> = {}) =>
  render(() => (
    <nav aria-label="Bots">
      <BotChatItem
        bot={BOT}
        selected={false}
        preview={previewWith(reply, null)}
        story={[]}
        statusUnseen={false}
        unread={3}
        onSelect={() => {}}
        onOpenStatus={() => {}}
        onOpenComputer={() => {}}
        {...props}
      />
    </nav>
  ));

test("bot rows keep a stable name and describe the latest message and unread count", () => {
  renderRow();
  const button = screen.getByRole("button", {
    name: BOT.name,
    description: /Latest:.*Fresh findings\. 3 unread/,
  });
  expect(within(button).getByText("Fresh findings.")).toBeTruthy();
  expect(within(button).getByText("3").getAttribute("aria-label")).toBe("3 unread");
  expect(screen.getByRole("button", { name: "Scout’s computer" })).toBeTruthy();
});

test("drafts and running state are exposed without changing the bot name", () => {
  const { unmount } = renderRow({ draft: "half-typed question" });
  expect(
    screen.getByRole("button", {
      name: BOT.name,
      description: "Draft: half-typed question",
    }),
  ).toBeTruthy();
  unmount();
  renderRow({ preview: previewWith(userMessage, runningRun), unread: 0 });
  expect(
    screen.getByRole("button", {
      name: BOT.name,
      description: /Working…/,
    }),
  ).toBeTruthy();
});

test("a parent describes background task activity", () => {
  renderRow({ activeTasks: 2, unread: 0 });
  expect(
    screen.getByRole("button", {
      name: BOT.name,
      description: /2 tasks working/,
    }),
  ).toBeTruthy();
});

test("a settled run that left a question reads Needs you where a receipt would go; the intro question does not", () => {
  const asked: Message = {
    ...reply,
    id: "verify-asking",
    blocks: [
      { kind: "text", id: "t1", text: "Which first?", status: "done" },
      { kind: "question", id: "q1", question: "Which first?", options: [{ label: "Notes" }] },
    ],
  };
  const done: Run = { id: "run-done", status: "done", createdAt: todayNoon };
  const view = renderRow({ unread: 0, preview: previewWith(asked, done) });
  const row = () => screen.getByRole("button", { name: "Scout" });
  expect(within(row()).getByText("Needs you")).toBeTruthy();
  expect(within(row()).queryByRole("img", { name: /Sent|Read/ })).toBeNull();
  expect(row().querySelector(".bot-chat-preview")?.getAttribute("data-needs-you")).toBe("true");
  view.unmount();

  // Still working on it: the row says so instead.
  renderRow({ unread: 0, preview: previewWith(asked, runningRun) });
  expect(within(row()).queryByText("Needs you")).toBeNull();
  expect(within(row()).getByText("Working…")).toBeTruthy();
  cleanup();

  // A new bot's opening question invites; it needs nobody.
  const intro: Message = {
    ...asked,
    blocks: [
      { kind: "text", id: "intro", text: "Hi.", status: "done" },
      {
        kind: "question",
        id: "intro-question",
        question: "Help with?",
        options: [{ label: "Notes" }],
      },
    ],
  };
  renderRow({ unread: 0, preview: previewWith(intro, done) });
  expect(within(row()).queryByText("Needs you")).toBeNull();
});
