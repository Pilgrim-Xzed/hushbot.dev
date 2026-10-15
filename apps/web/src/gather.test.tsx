import type { Bot, Channel, GatherRoom, TeamMember, TeamSummary } from "@hush/contracts";
import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Gather } from "./Gather";
import type { GatherCall } from "./lib/gather-call";
import { createGatherCall } from "./lib/gather-call";
import { speakLocally } from "./lib/local-speech";
import { flush } from "./test-solid";
import { ENTITLED_ME } from "./test-support";

const rpc = vi.hoisted(() => ({
  teams: { list: vi.fn() },
  channels: { list: vi.fn(), get: vi.fn() },
  gather: { status: vi.fn(), ask: vi.fn() },
}));
vi.mock("./lib/rpc", () => ({ rpc }));
vi.mock("./lib/gather-call", () => ({ createGatherCall: vi.fn() }));
vi.mock("./lib/local-speech", () => ({ speakLocally: vi.fn() }));

const TEAM: TeamSummary = { ...ENTITLED_ME.team!, role: "owner", memberCount: 2 };
const CHANNEL: Channel = {
  id: "test-channel",
  teamId: TEAM.id,
  name: "workshop",
  visibility: "private",
  createdAt: TEAM.createdAt,
};
const MEMBER: TeamMember = {
  id: "test-member",
  role: "owner",
  isYou: true,
  joinedAt: TEAM.createdAt,
};
const BOT: Bot = {
  id: "test-bot",
  name: "Scout",
  character: "scout",
  description: "A helpful bot.",
  createdAt: TEAM.createdAt,
};
const OTHER_BOT: Bot = { ...BOT, id: "test-other-bot", name: "Lens", character: "lens" };
const ROOM: GatherRoom = {
  id: "test-room",
  channelId: CHANNEL.id,
  participants: [
    { id: "test-participant", memberId: MEMBER.id, muted: false, joinedAt: TEAM.createdAt },
  ],
  bots: [],
  replies: [],
};

let calls: GatherCall[];
let options: Parameters<typeof createGatherCall>[0][];

beforeEach(() => {
  vi.resetAllMocks();
  calls = [];
  options = [];
  rpc.teams.list.mockResolvedValue({ teams: [TEAM] });
  rpc.channels.list.mockResolvedValue({
    team: TEAM,
    channels: [CHANNEL],
    members: [MEMBER],
    bots: [BOT, OTHER_BOT],
  });
  rpc.channels.get.mockResolvedValue({
    channel: CHANNEL,
    members: [MEMBER],
    bots: [BOT, OTHER_BOT],
  });
  rpc.gather.status.mockResolvedValue({ room: null });
  rpc.gather.ask.mockResolvedValue({
    room: {
      ...ROOM,
      bots: [
        {
          botId: BOT.id,
          name: BOT.name,
          askedByMemberId: MEMBER.id,
          status: "running",
          question: "What next?",
        },
      ],
    },
  });
  vi.mocked(createGatherCall).mockImplementation((callbacks) => {
    options.push(callbacks);
    const call = {
      join: vi.fn(async () => callbacks.onRoom(ROOM, "test-participant")),
      setMuted: vi.fn(),
      leave: vi.fn(() => callbacks.onEnded()),
    };
    calls.push(call);
    return call;
  });
  vi.mocked(speakLocally).mockReturnValue(vi.fn());
});

afterEach(() => {
  vi.restoreAllMocks();
});

function mount() {
  const onTeams = vi.fn();
  return { ...render(() => <Gather me={ENTITLED_ME} bots={[BOT]} onTeams={onTeams} />), onTeams };
}

async function join() {
  const button = await screen.findByRole<HTMLButtonElement>("button", { name: "Join Gather" });
  await waitFor(() => expect(button.disabled).toBe(false));
  fireEvent.click(button);
  await screen.findByRole("button", { name: "Leave" });
}

test("selecting a channel shows a room without capturing audio until Join", async () => {
  mount();
  const button = await screen.findByRole<HTMLButtonElement>("button", { name: "Join Gather" });
  await waitFor(() => expect(button.disabled).toBe(false));
  expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Gather workspace" }).value).toBe(
    TEAM.id,
  );
  expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Gather channel" }).value).toBe(
    CHANNEL.id,
  );
  expect(createGatherCall).not.toHaveBeenCalled();
  await join();
  expect(createGatherCall).toHaveBeenCalledOnce();
  expect(calls[0]!.join).toHaveBeenCalledOnce();
  expect(screen.getByText("You’re here")).toBeTruthy();
  expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Gather channel" }).disabled).toBe(
    true,
  );
});

test("Mute affects the current call and leaving the view releases the room", async () => {
  const view = mount();
  await join();
  fireEvent.click(screen.getByRole("button", { name: "Mute microphone" }));
  expect(calls[0]!.setMuted).toHaveBeenCalledWith(true);
  expect(
    screen.getByRole("button", { name: "Unmute microphone" }).getAttribute("aria-pressed"),
  ).toBe("true");
  view.unmount();
  expect(calls[0]!.leave).toHaveBeenCalledOnce();
});

test("only owned channel bots can be invited, and asking is an explicit shared action", async () => {
  mount();
  await join();
  const select = within(screen.getByRole("combobox", { name: "Bot to ask" }));
  expect(select.getByRole("option", { name: BOT.name })).toBeTruthy();
  expect(select.queryByRole("option", { name: OTHER_BOT.name })).toBeNull();
  expect(screen.getByText("Question and answer are shared in this Gather.")).toBeTruthy();
  expect(rpc.gather.ask).not.toHaveBeenCalled();
  fireEvent.input(screen.getByRole("textbox", { name: "Question for the bot" }), {
    target: { value: "What next?" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Ask bot" }));
  await waitFor(() =>
    expect(rpc.gather.ask).toHaveBeenCalledExactlyOnceWith({
      channelId: CHANNEL.id,
      roomId: ROOM.id,
      participantId: "test-participant",
      botId: BOT.id,
      text: "What next?",
      clientNonce: expect.any(String),
    }),
  );
  expect(await screen.findByRole("region", { name: `Question for ${BOT.name}` })).toBeTruthy();
  expect(screen.getByText("What next?")).toBeTruthy();
});

test("a failed bot question keeps its draft and nonce for a retry", async () => {
  rpc.gather.ask.mockRejectedValueOnce(new Error("offline"));
  mount();
  await join();
  const input = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Question for the bot" });
  fireEvent.input(input, { target: { value: "What next?" } });
  fireEvent.click(screen.getByRole("button", { name: "Ask bot" }));
  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(input.value).toBe("What next?");
  const first = rpc.gather.ask.mock.calls[0]![0];
  fireEvent.click(screen.getByRole("button", { name: "Ask bot" }));
  await waitFor(() => expect(rpc.gather.ask).toHaveBeenCalledTimes(2));
  expect(rpc.gather.ask.mock.calls[1]![0]).toEqual(first);
});

test("a late bot response cannot rejoin or refill a room after Leave", async () => {
  let answer!: (value: { room: GatherRoom }) => void;
  rpc.gather.ask.mockImplementation(
    () =>
      new Promise((resolve) => {
        answer = resolve;
      }),
  );
  mount();
  await join();
  fireEvent.input(screen.getByRole("textbox", { name: "Question for the bot" }), {
    target: { value: "What next?" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Ask bot" }));
  fireEvent.click(screen.getByRole("button", { name: "Leave" }));
  answer({
    room: {
      ...ROOM,
      replies: [
        { id: "test-reply", botId: BOT.id, text: "A late answer", createdAt: TEAM.createdAt },
      ],
    },
  });
  await flush(5);
  expect(screen.queryByText("A late answer")).toBeNull();
  expect(screen.getByRole("button", { name: "Join Gather" })).toBeTruthy();
  expect(calls[0]!.leave).toHaveBeenCalledOnce();
  await join();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Ask bot" }).disabled).toBe(false);
});

test("shared bot answers can be read locally and leaving cancels playback", async () => {
  const cancel = vi.fn();
  vi.mocked(speakLocally).mockReturnValue(cancel);
  mount();
  await join();
  options[0]!.onRoom(
    {
      ...ROOM,
      replies: [
        {
          id: "test-reply",
          botId: BOT.id,
          text: "Try a smaller step.",
          question: "What next?",
          createdAt: TEAM.createdAt,
        },
      ],
    },
    "test-participant",
  );
  expect(screen.getByText("What next?")).toBeTruthy();
  expect(screen.getByText("Try a smaller step.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Read aloud" }));
  expect(speakLocally).toHaveBeenCalledWith(
    "Try a smaller step.",
    expect.any(Function),
    expect.any(Function),
  );
  fireEvent.click(screen.getByRole("button", { name: "Leave" }));
  expect(cancel).toHaveBeenCalledOnce();
  expect(screen.queryByText("Try a smaller step.")).toBeNull();
});

test("an empty workspace offers setup and never creates an audio call", async () => {
  rpc.teams.list.mockResolvedValue({ teams: [] });
  const { onTeams } = mount();
  fireEvent.click(await screen.findByRole("button", { name: "Set up a workspace" }));
  expect(onTeams).toHaveBeenCalledOnce();
  expect(createGatherCall).not.toHaveBeenCalled();
});
