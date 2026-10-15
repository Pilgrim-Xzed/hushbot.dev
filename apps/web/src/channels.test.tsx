import type { Bot, Channel, ChannelMessage, Me, TeamMember, TeamSummary } from "@hush/contracts";
import { CHANNEL_MESSAGES_PAGE_SIZE } from "@hush/contracts";
import { ORPCError } from "@orpc/client";
import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ChannelSidebar } from "./ChannelSidebar";
import { ChannelView } from "./ChannelView";
import { CreateChannelDialog } from "./CreateChannelDialog";
import { flush, renderWithProps } from "./test-solid";

const api = vi.hoisted(() => ({
  teams: { list: vi.fn() },
  channels: { list: vi.fn(), create: vi.fn(), get: vi.fn(), messages: vi.fn(), send: vi.fn() },
}));
vi.mock("./lib/rpc", () => ({ rpc: api }));
const CREATED = "2026-01-01T12:00:00.000Z";
const TEAM: TeamSummary = {
  id: "workspace-one",
  name: "Paper Kites",
  role: "owner",
  memberCount: 2,
  createdAt: CREATED,
};
const JOINED: TeamSummary = { ...TEAM, id: "workspace-two", name: "Quiet Studio", role: "member" };
const ME: Me = {
  userId: "opaque-account",
  backupConfirmed: true,
  createdAt: CREATED,
  team: TEAM,
  subscription: null,
};
const MEMBERS: TeamMember[] = [
  { id: "member-one", role: "owner", isYou: true, joinedAt: CREATED },
  { id: "member-two", role: "member", isYou: false, joinedAt: CREATED },
];
const BOT: Bot = {
  id: "bot-one",
  name: "Archive",
  description: "Sorts sample notes.",
  character: "lens",
  createdAt: CREATED,
};
const GENERAL: Channel = {
  id: "general-one",
  teamId: TEAM.id,
  name: "general",
  visibility: "public",
  createdAt: CREATED,
};
const PRIVATE: Channel = {
  ...GENERAL,
  id: "planning-one",
  name: "planning",
  visibility: "private",
};
const JOINED_CHANNEL: Channel = { ...GENERAL, id: "general-two", teamId: JOINED.id };
const MESSAGE: ChannelMessage = {
  id: "message-one",
  channelId: GENERAL.id,
  authorMemberId: MEMBERS[0]!.id,
  seq: 1,
  text: "A sample update.",
  createdAt: CREATED,
};
const list = (team = TEAM, channels = [GENERAL, PRIVATE]) => ({
  team,
  channels,
  members: MEMBERS,
  bots: team.id === TEAM.id ? [BOT] : [],
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  vi.resetAllMocks();
  api.teams.list.mockResolvedValue({ teams: [TEAM, JOINED] });
  api.channels.list.mockImplementation(async ({ teamId }) =>
    teamId === JOINED.id ? list(JOINED, [JOINED_CHANNEL]) : list(),
  );
  api.channels.create.mockResolvedValue({ channel: PRIVATE });
  api.channels.get.mockImplementation(async ({ channelId }) => ({
    channel: channelId === PRIVATE.id ? PRIVATE : GENERAL,
    members: MEMBERS,
    bots: [BOT],
  }));
  api.channels.messages.mockResolvedValue({ messages: [MESSAGE] });
  api.channels.send.mockResolvedValue({
    message: { ...MESSAGE, id: "message-sent", seq: 2, text: "Next update." },
  });
});
afterEach(() => {
  vi.useRealTimers();
});

test("channel sidebar selects only server-listed workspaces and channels", async () => {
  const onSelect = vi.fn();
  const onWorkspaceChange = vi.fn();
  render(() => (
    <ChannelSidebar
      me={ME}
      selectedChannelId={PRIVATE.id}
      onSelect={onSelect}
      onTeams={vi.fn()}
      onWorkspaceChange={onWorkspaceChange}
    />
  ));
  const general = await screen.findByRole("button", { name: "general, public channel" });
  expect(api.channels.list).toHaveBeenCalledWith({ teamId: TEAM.id });
  expect(
    screen.getByRole("button", { name: "planning, private channel" }).getAttribute("aria-current"),
  ).toBe("page");
  fireEvent.click(general);
  expect(onSelect).toHaveBeenCalledWith(GENERAL);
  fireEvent.change(screen.getByRole("combobox", { name: "Channel workspace" }), {
    target: { value: JOINED.id },
  });
  await waitFor(() => expect(api.channels.list).toHaveBeenCalledWith({ teamId: JOINED.id }));
  expect(screen.queryByRole("button", { name: "planning, private channel" })).toBeNull();
  fireEvent.click(await screen.findByRole("button", { name: "general, public channel" }));
  expect(onSelect).toHaveBeenLastCalledWith(JOINED_CHANNEL);
  expect(onWorkspaceChange).toHaveBeenLastCalledWith(JOINED.id);
  expect(document.body.textContent).not.toContain(ME.userId);
});

test("a stale workspace response cannot restore private channels after switching", async () => {
  const old = deferred<ReturnType<typeof list>>();
  api.channels.list.mockImplementation(({ teamId }) =>
    teamId === TEAM.id ? old.promise : Promise.resolve(list(JOINED, [JOINED_CHANNEL])),
  );
  render(() => <ChannelSidebar me={ME} onSelect={vi.fn()} onTeams={vi.fn()} />);
  await screen.findByRole("combobox", { name: "Channel workspace" });
  fireEvent.change(screen.getByRole("combobox", { name: "Channel workspace" }), {
    target: { value: JOINED.id },
  });
  await screen.findByRole("button", { name: "general, public channel" });
  old.resolve(list());
  await flush(4);
  expect(screen.queryByRole("button", { name: "planning, private channel" })).toBeNull();
});

test("channel failures are retryable and a missing workspace opens existing setup", async () => {
  api.channels.list.mockRejectedValueOnce(new Error("offline"));
  const onTeams = vi.fn();
  const view = renderWithProps(ChannelSidebar, {
    me: ME,
    onSelect: vi.fn(),
    onTeams,
    refreshKey: 0,
  });
  fireEvent.click(await screen.findByRole("button", { name: "Retry channels" }));
  await screen.findByRole("button", { name: "general, public channel" });
  api.teams.list.mockResolvedValue({ teams: [] });
  view.setProps({ refreshKey: 1 });
  fireEvent.click(await screen.findByRole("button", { name: "Set up a workspace" }));
  expect(onTeams).toHaveBeenCalledOnce();
  expect(screen.queryByRole("button", { name: "general, public channel" })).toBeNull();
});

test("refreshing workspace options preserves the selected joined workspace", async () => {
  const view = renderWithProps(ChannelSidebar, {
    me: ME,
    onSelect: vi.fn(),
    onTeams: vi.fn(),
    refreshKey: 0,
  });
  await screen.findByRole("button", { name: "planning, private channel" });
  fireEvent.change(screen.getByRole("combobox", { name: "Channel workspace" }), {
    target: { value: JOINED.id },
  });
  await flush(4);
  api.teams.list.mockResolvedValue({ teams: [{ ...TEAM }, { ...JOINED, name: "Renamed studio" }] });
  view.setProps({ refreshKey: 1 });
  await screen.findByRole("option", { name: "Renamed studio" });
  expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Channel workspace" }).value).toBe(
    JOINED.id,
  );
  expect(api.channels.list).toHaveBeenLastCalledWith({ teamId: JOINED.id });
});

test("creating a private channel sends selected workspace members and bots, with the creator implicit", async () => {
  const onCreated = vi.fn();
  render(() => (
    <CreateChannelDialog
      team={TEAM}
      members={MEMBERS}
      bots={[BOT]}
      onCreated={onCreated}
      onClose={vi.fn()}
    />
  ));
  expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Channel name" }));
  fireEvent.input(screen.getByRole("textbox", { name: "Channel name" }), {
    target: { value: "Planning" },
  });
  expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Channel name" }).value).toBe(
    "planning",
  );
  fireEvent.click(screen.getByRole("radio", { name: /Private/ }));
  expect(screen.getByRole<HTMLInputElement>("checkbox", { name: "You" }).disabled).toBe(true);
  fireEvent.click(screen.getByRole("checkbox", { name: "Member 2" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Archive" }));
  fireEvent.submit(screen.getByRole("button", { name: "Create channel" }).closest("form")!);
  await waitFor(() => expect(onCreated).toHaveBeenCalledWith(PRIVATE));
  expect(api.channels.create).toHaveBeenCalledWith({
    teamId: TEAM.id,
    name: "planning",
    visibility: "private",
    memberIds: [MEMBERS[1]!.id],
    botIds: [BOT.id],
  });
  expect(document.body.textContent).not.toContain(MEMBERS[1]!.id);
});

test("public creation removes previous private member picks and keeps failures editable", async () => {
  api.channels.create.mockRejectedValueOnce(new ORPCError("CONFLICT"));
  const onClose = vi.fn();
  render(() => (
    <CreateChannelDialog
      team={TEAM}
      members={MEMBERS}
      bots={[]}
      onCreated={vi.fn()}
      onClose={onClose}
    />
  ));
  fireEvent.input(screen.getByRole("textbox", { name: "Channel name" }), {
    target: { value: "project-notes" },
  });
  fireEvent.click(screen.getByRole("radio", { name: /Private/ }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Member 2" }));
  fireEvent.click(screen.getByRole("radio", { name: /Public/ }));
  fireEvent.submit(screen.getByRole("button", { name: "Create channel" }).closest("form")!);
  await screen.findByRole("alert");
  expect(api.channels.create).toHaveBeenCalledWith({
    teamId: TEAM.id,
    name: "project-notes",
    visibility: "public",
    memberIds: [],
    botIds: [],
  });
  expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Channel name" }).value).toBe(
    "project-notes",
  );
  fireEvent(screen.getByRole("dialog"), new Event("cancel", { cancelable: true }));
  expect(onClose).toHaveBeenCalledOnce();
});

test("channel history renders escaped text, anonymous authors, time and bot membership", async () => {
  api.channels.messages.mockResolvedValue({
    messages: [
      MESSAGE,
      {
        ...MESSAGE,
        id: "message-two",
        seq: 2,
        authorMemberId: MEMBERS[1]!.id,
        text: "<img src=x onerror=alert(1)>",
      },
      {
        ...MESSAGE,
        id: "message-old",
        seq: 3,
        authorMemberId: "removed-member",
        text: "A former member's update.",
      },
    ],
  });
  render(() => <ChannelView channel={GENERAL} />);
  await screen.findByText(MESSAGE.text);
  expect(screen.getByRole("article", { name: "Your message" })).toBeTruthy();
  expect(screen.getByRole("article", { name: "Member 2's message" })).toBeTruthy();
  expect(screen.getByRole("article", { name: "Former member's message" })).toBeTruthy();
  expect(screen.getByText("<img src=x onerror=alert(1)>").querySelector("img")).toBeNull();
  expect(
    screen
      .getByText(MESSAGE.text)
      .closest("article")
      ?.querySelector("time")
      ?.getAttribute("datetime"),
  ).toBe(CREATED);
  fireEvent.click(screen.getByRole("button", { name: "3 members" }));
  const members = screen.getByRole("region", { name: "Channel members" });
  expect(within(members).getByText("Archive")).toBeTruthy();
  expect(within(members).getByText("Bot tasks stay in direct chats.")).toBeTruthy();
});

test("history loads every server page before accepting a message", async () => {
  const page = Array.from({ length: CHANNEL_MESSAGES_PAGE_SIZE }, (_, index) => ({
    ...MESSAGE,
    id: `message-${index + 1}`,
    seq: index + 1,
    text: `Update ${index + 1}`,
  }));
  api.channels.messages.mockResolvedValueOnce({ messages: page }).mockResolvedValueOnce({
    messages: [
      { ...MESSAGE, id: "message-last", seq: page.length + 1, text: "The latest update." },
    ],
  });
  render(() => <ChannelView channel={GENERAL} />);
  expect(
    screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message general" }).disabled,
  ).toBe(true);
  await screen.findByText("The latest update.");
  expect(api.channels.messages).toHaveBeenNthCalledWith(2, {
    channelId: GENERAL.id,
    after: CHANNEL_MESSAGES_PAGE_SIZE,
  });
  expect(screen.getAllByRole("article")).toHaveLength(CHANNEL_MESSAGES_PAGE_SIZE + 1);
  expect(
    screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message general" }).disabled,
  ).toBe(false);
});

test("failed sends retain the draft and retry the same nonce, while edited drafts get a new one", async () => {
  api.channels.send
    .mockRejectedValueOnce(new Error("connection ended"))
    .mockRejectedValueOnce(new Error("offline"));
  render(() => <ChannelView channel={GENERAL} />);
  await screen.findByText(MESSAGE.text);
  const input = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message general" });
  fireEvent.input(input, { target: { value: "Next update." } });
  fireEvent.keyDown(input, { key: "Enter" });
  await screen.findByRole("alert");
  const first = api.channels.send.mock.calls[0]![0];
  expect(input.value).toBe("Next update.");
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await waitFor(() => expect(api.channels.send).toHaveBeenCalledTimes(2));
  await flush(3);
  expect(api.channels.send.mock.calls[1]![0]).toEqual(first);
  fireEvent.input(input, { target: { value: "Edited update." } });
  api.channels.send.mockResolvedValueOnce({
    message: { ...MESSAGE, id: "sent", seq: 2, text: "Edited update." },
  });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await screen.findByText("Edited update.");
  expect(api.channels.send.mock.calls[2]![0].clientNonce).not.toBe(first.clientNonce);
  expect(input.value).toBe("");
  expect(document.activeElement).toBe(input);
});

test("Shift Enter and IME composition never send; a confirmed send cannot skip concurrent messages", async () => {
  vi.useFakeTimers();
  render(() => <ChannelView channel={GENERAL} />);
  await flush(10);
  const input = screen.getByRole("textbox", { name: "Message general" });
  fireEvent.input(input, { target: { value: "Next update." } });
  fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
  fireEvent.keyDown(input, { key: "Enter", isComposing: true });
  expect(api.channels.send).not.toHaveBeenCalled();
  api.channels.send.mockResolvedValueOnce({
    message: { ...MESSAGE, id: "sent", seq: 3, text: "Next update." },
  });
  fireEvent.keyDown(input, { key: "Enter" });
  await flush(5);
  api.channels.messages.mockResolvedValue({
    messages: [
      {
        ...MESSAGE,
        id: "concurrent",
        seq: 2,
        authorMemberId: MEMBERS[1]!.id,
        text: "An update from a teammate.",
      },
      { ...MESSAGE, id: "sent", seq: 3, text: "Next update." },
    ],
  });
  await vi.advanceTimersByTimeAsync(5000);
  expect(api.channels.messages).toHaveBeenLastCalledWith({ channelId: GENERAL.id, after: 1 });
  expect(screen.getByText("An update from a teammate.")).toBeTruthy();
  expect(screen.getAllByText("Next update.")).toHaveLength(1);
});

test("switching channel discards stale responses and never sends an old draft into the new channel", async () => {
  const old = deferred<{ messages: ChannelMessage[] }>();
  api.channels.messages.mockReturnValueOnce(old.promise).mockResolvedValue({ messages: [] });
  const view = renderWithProps(ChannelView, { channel: GENERAL });
  await flush(4);
  view.setProps({ channel: PRIVATE });
  await screen.findByText("Private channel");
  expect(
    screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message planning" }).placeholder,
  ).toBe("Message planning");
  old.resolve({ messages: [MESSAGE] });
  await flush(4);
  expect(screen.queryByText(MESSAGE.text)).toBeNull();
  expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message planning" }).value).toBe(
    "",
  );
});

test("a private membership revocation clears messages and the draft, and informs navigation", async () => {
  vi.useFakeTimers();
  const onUnavailable = vi.fn();
  const sending = deferred<{ message: ChannelMessage }>();
  api.channels.send.mockReturnValue(sending.promise);
  render(() => <ChannelView channel={PRIVATE} onUnavailable={onUnavailable} />);
  await flush(10);
  expect(screen.getByText(MESSAGE.text)).toBeTruthy();
  fireEvent.input(screen.getByRole("textbox", { name: "Message planning" }), {
    target: { value: "Unsent private text" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  api.channels.get.mockRejectedValue(new ORPCError("NOT_FOUND"));
  await vi.advanceTimersByTimeAsync(5000);
  expect(screen.queryByText(MESSAGE.text)).toBeNull();
  expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message planning" }).value).toBe(
    "",
  );
  expect(screen.getByRole("alert").textContent).toBe("This channel is no longer available.");
  expect(onUnavailable).toHaveBeenCalledOnce();
  sending.resolve({
    message: { ...MESSAGE, id: "late-send", seq: 2, text: "Unsent private text" },
  });
  await flush(4);
  expect(screen.queryByText("Unsent private text")).toBeNull();
  expect(screen.queryAllByRole("article")).toHaveLength(0);
});

test("a refresh retry cannot strand an in-flight send", async () => {
  vi.useFakeTimers();
  render(() => <ChannelView channel={GENERAL} />);
  await flush(10);
  api.channels.get.mockRejectedValueOnce(new Error("offline"));
  await vi.advanceTimersByTimeAsync(5000);
  const sending = deferred<{ message: ChannelMessage }>();
  api.channels.send.mockReturnValue(sending.promise);
  const input = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message general" });
  fireEvent.input(input, { target: { value: "Next update." } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  const retry = screen.getByRole<HTMLButtonElement>("button", { name: "Try again" });
  expect(retry.disabled).toBe(true);
  fireEvent.click(retry);
  sending.resolve({ message: { ...MESSAGE, id: "sent", seq: 2, text: "Next update." } });
  await flush(4);
  expect(screen.getByText("Next update.")).toBeTruthy();
  expect(input.disabled).toBe(false);
  expect(input.value).toBe("");
});

test("a send that finishes after navigation cannot alter the next channel or its draft", async () => {
  const sending = deferred<{ message: ChannelMessage }>();
  api.channels.send.mockReturnValue(sending.promise);
  const view = renderWithProps(ChannelView, { channel: GENERAL });
  await screen.findByText(MESSAGE.text);
  fireEvent.input(screen.getByRole("textbox", { name: "Message general" }), {
    target: { value: "Next update." },
  });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  api.channels.messages.mockResolvedValue({ messages: [] });
  view.setProps({ channel: PRIVATE });
  await screen.findByText("Private channel");
  const nextDraft = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message planning" });
  fireEvent.input(nextDraft, { target: { value: "A private draft" } });
  sending.resolve({ message: { ...MESSAGE, id: "sent", seq: 2, text: "Next update." } });
  await flush(4);
  expect(screen.queryByText("Next update.")).toBeNull();
  expect(nextDraft.value).toBe("A private draft");
});

test("message loading failures offer a working retry", async () => {
  api.channels.messages.mockRejectedValueOnce(new Error("offline"));
  render(() => <ChannelView channel={GENERAL} />);
  fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
  await screen.findByText(MESSAGE.text);
  expect(screen.queryByRole("alert")).toBeNull();
});
