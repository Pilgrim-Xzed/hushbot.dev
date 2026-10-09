import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { beforeEach, expect, test, vi } from "vitest";
import { flush } from "./test-solid";
import { WorkspaceMailbox } from "./WorkspaceMailbox";

const mail = vi.hoisted(() => ({
  get: vi.fn(),
  create: vi.fn(),
  assign: vi.fn(),
  availableInboxes: vi.fn(),
  threads: vi.fn(),
  thread: vi.fn(),
}));
vi.mock("./lib/rpc", () => ({ rpc: { agentMail: mail } }));
const mailbox = { id: "a".repeat(64), address: "workspace@agentmail.example" };
const first = {
  id: "one",
  subject: "Campaign ideas",
  preview: "A little direction",
  participants: ["studio@example.invalid"],
  updatedAt: "2026-10-08T10:00:00.000Z",
  unread: true,
};
const second = {
  ...first,
  id: "two",
  subject: "Weekly digest",
  participants: ["reports@example.invalid"],
  unread: false,
};
const message = {
  id: "message-one",
  from: "studio@example.invalid",
  to: [mailbox.address],
  text: "Make room for a quiet start.",
  createdAt: first.updatedAt,
};
beforeEach(() => {
  vi.resetAllMocks();
  mail.get.mockResolvedValue({ available: true, mailbox });
  mail.threads.mockResolvedValue({ threads: [first, second] });
  mail.thread.mockResolvedValue({ messages: [message] });
  mail.availableInboxes.mockResolvedValue({ inboxes: [] });
  mail.create.mockResolvedValue({ mailbox });
});

test("workspace inbox needs no bot, loads a full reader, searches and filters available unread flags", async () => {
  render(() => <WorkspaceMailbox />);
  expect(await screen.findByText(message.text)).toBeTruthy();
  expect(mail.get).toHaveBeenCalledExactlyOnceWith();
  expect(mail.threads).toHaveBeenCalledExactlyOnceWith({});
  expect(mail.thread).toHaveBeenCalledExactlyOnceWith({ threadId: first.id });
  expect(screen.queryByRole("combobox")).toBeNull();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByRole("button", { name: /compose|send|delete/i })).toBeNull();
  const inbox = within(screen.getByRole("complementary", { name: "Inbox" }));
  fireEvent.click(inbox.getByRole("button", { name: "Unread" }));
  expect(inbox.queryByText(second.subject)).toBeNull();
  fireEvent.click(inbox.getByRole("button", { name: "All mail" }));
  fireEvent.input(screen.getByRole("searchbox"), { target: { value: "reports" } });
  expect(inbox.queryByText(first.subject)).toBeNull();
  expect(inbox.getByText(second.subject)).toBeTruthy();
  fireEvent.click(inbox.getByRole("button", { name: /Weekly digest/ }));
  await waitFor(() => expect(mail.thread).toHaveBeenLastCalledWith({ threadId: second.id }));
  expect(document.querySelector(".mailbox-client")?.getAttribute("data-reader-open")).toBe("true");
  fireEvent.click(screen.getByRole("button", { name: "← Back to inbox" }));
  expect(document.querySelector(".mailbox-client")?.hasAttribute("data-reader-open")).toBe(false);
});

test("mail renders hostile content as escaped text and pagination deduplicates conversations", async () => {
  const hostile = '<img src="https://tracker.example/pixel"><script>alert(1)</script>';
  mail.threads
    .mockResolvedValueOnce({ threads: [first], nextCursor: "next" })
    .mockResolvedValueOnce({ threads: [first, second] });
  mail.thread.mockResolvedValue({
    messages: [{ ...message, text: hostile }],
    nextCursor: "earlier",
  });
  const view = render(() => <WorkspaceMailbox />);
  expect((await screen.findByText(hostile)).textContent).toBe(hostile);
  expect(
    view.container.querySelector(
      ".mailbox-reader img, .mailbox-reader script, .mailbox-reader iframe",
    ),
  ).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Load more mail" }));
  await screen.findByText(second.subject);
  expect(mail.threads).toHaveBeenLastCalledWith({ cursor: "next" });
  expect(
    within(screen.getByRole("complementary", { name: "Inbox" })).getAllByRole("listitem"),
  ).toHaveLength(2);
  fireEvent.click(screen.getByRole("button", { name: "Load earlier messages" }));
  await waitFor(() =>
    expect(mail.thread).toHaveBeenLastCalledWith({ threadId: first.id, cursor: "earlier" }),
  );
});

test("creation is explicit and switching changes the shared workspace inbox", async () => {
  mail.get.mockResolvedValue({ available: true, mailbox: null });
  mail.availableInboxes.mockResolvedValue({
    inboxes: [
      { ...mailbox, active: true },
      { id: "b".repeat(64), address: "other@agentmail.example", active: false },
    ],
  });
  mail.assign.mockResolvedValue({
    mailbox: { id: "b".repeat(64), address: "other@agentmail.example" },
  });
  render(() => <WorkspaceMailbox />);
  fireEvent.click(await screen.findByRole("button", { name: "Create mailbox" }));
  await screen.findByText(message.text);
  expect(mail.create).toHaveBeenCalledExactlyOnceWith();
  fireEvent.click(screen.getByRole("button", { name: /workspace@agentmail.example/ }));
  expect(
    (
      await screen.findByRole<HTMLButtonElement>("button", {
        name: /workspace@agentmail.exampleCurrent/,
      })
    ).disabled,
  ).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: /other@agentmail.exampleConnect/ }));
  await waitFor(() =>
    expect(mail.assign).toHaveBeenCalledExactlyOnceWith({ inboxId: "b".repeat(64) }),
  );
  expect(mail.availableInboxes).toHaveBeenCalledExactlyOnceWith();
  expect(mail.create).toHaveBeenCalledOnce();
});

test("unconfigured mail is honest and opening it does not provision or load messages", async () => {
  mail.get.mockResolvedValue({ available: false, mailbox: null });
  render(() => <WorkspaceMailbox />);
  expect(
    (await screen.findByRole<HTMLButtonElement>("button", { name: "Not connected" })).disabled,
  ).toBe(true);
  expect(mail.create).not.toHaveBeenCalled();
  expect(mail.threads).not.toHaveBeenCalled();
});

test("does not invent unread filters when provider has no unread flags and ignores late thread responses", async () => {
  mail.threads.mockResolvedValue({
    threads: [
      { ...first, unread: undefined },
      { ...second, unread: undefined },
    ],
  });
  let finish!: (value: { messages: (typeof message)[] }) => void;
  mail.thread
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    )
    .mockResolvedValueOnce({
      messages: [{ ...message, id: "second-message", text: "Second conversation" }],
    });
  render(() => <WorkspaceMailbox />);
  fireEvent.click(await screen.findByRole("button", { name: /Weekly digest/ }));
  expect(await screen.findByText("Second conversation")).toBeTruthy();
  finish({ messages: [message] });
  await flush(5);
  expect(screen.queryByText(message.text)).toBeNull();
  expect(screen.queryByRole("button", { name: "Unread" })).toBeNull();
});

test("failed mailbox loads retry on request and inbox refresh keeps requests bounded", async () => {
  mail.get.mockRejectedValueOnce(new Error("offline"));
  render(() => <WorkspaceMailbox />);
  fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
  await screen.findByText(message.text);
  mail.threads.mockImplementation(() => new Promise(() => {}));
  fireEvent.click(screen.getByRole("button", { name: "Refresh inbox" }));
  fireEvent.click(screen.getByRole("button", { name: "Refresh inbox" }));
  expect(mail.threads).toHaveBeenCalledTimes(2);
  expect(mail.create).not.toHaveBeenCalled();
});
