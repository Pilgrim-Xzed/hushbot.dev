import type { GatherRoom, GatherSignal } from "@hush/contracts";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { flush } from "../test-solid";
import type { GatherCall } from "./gather-call";
import { createGatherCall, GATHER_POLL_MS, GATHER_REQUEST_TIMEOUT_MS } from "./gather-call";

const rpc = vi.hoisted(() => ({
  gather: { join: vi.fn(), poll: vi.fn(), signal: vi.fn(), leave: vi.fn() },
}));
vi.mock("./rpc", () => ({ rpc }));

const SELF = {
  id: "participant-a",
  memberId: "member-a",
  muted: false,
  joinedAt: "2026-01-01T00:00:00.000Z",
};
const PEER = { ...SELF, id: "participant-z", memberId: "member-z" };
const ROOM: GatherRoom = {
  id: "test-room",
  channelId: "test-channel",
  participants: [SELF, PEER],
  bots: [],
  replies: [],
};

class FakePeer {
  static instances: FakePeer[] = [];
  onicecandidate: ((event: RTCPeerConnectionIceEvent) => void) | null = null;
  ontrack: ((event: RTCTrackEvent) => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;
  connectionState = "new";
  localDescription: RTCSessionDescriptionInit | null = null;
  remoteDescription: RTCSessionDescriptionInit | null = null;
  steps: string[] = [];
  addTrack = vi.fn();
  close = vi.fn(() => {
    this.connectionState = "closed";
  });
  createOffer = vi.fn(async () => ({ type: "offer" as const, sdp: "test-offer" }));
  createAnswer = vi.fn(async () => ({ type: "answer" as const, sdp: "test-answer" }));
  setLocalDescription = vi.fn(async (description: RTCSessionDescriptionInit) => {
    this.localDescription = description;
  });
  setRemoteDescription = vi.fn(async (description: RTCSessionDescriptionInit) => {
    this.steps.push("description");
    this.remoteDescription = description;
  });
  addIceCandidate = vi.fn(async (_candidate: RTCIceCandidateInit) => {
    this.steps.push("candidate");
  });
  constructor(readonly configuration: RTCConfiguration) {
    FakePeer.instances.push(this);
  }
}

let active: GatherCall[] = [];
let track: { enabled: boolean; onended: (() => void) | null; stop: ReturnType<typeof vi.fn> };
let media: { getTracks: () => (typeof track)[]; getAudioTracks: () => (typeof track)[] };
let getUserMedia: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  FakePeer.instances = [];
  track = { enabled: true, onended: null, stop: vi.fn() };
  media = { getTracks: () => [track], getAudioTracks: () => [track] };
  getUserMedia = vi.fn().mockResolvedValue(media);
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
  vi.stubGlobal("RTCPeerConnection", FakePeer);
  rpc.gather.join.mockResolvedValue({ room: ROOM, participantId: SELF.id, iceServers: [] });
  rpc.gather.poll.mockResolvedValue({ room: ROOM, signals: [], cursor: 0, iceServers: [] });
  rpc.gather.signal.mockResolvedValue({ ok: true });
  rpc.gather.leave.mockResolvedValue({ ok: true });
});

afterEach(() => {
  for (const call of active) call.leave();
  active = [];
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function makeCall() {
  const onRoom = vi.fn();
  const onError = vi.fn();
  const onEnded = vi.fn();
  const onRemoteStream = vi.fn();
  const call = createGatherCall({
    channelId: ROOM.channelId,
    onRoom,
    onError,
    onEnded,
    onRemoteStream,
  });
  active.push(call);
  return { call, onRoom, onError, onEnded, onRemoteStream };
}

test("Join alone opens the microphone and negotiates direct audio without a public relay", async () => {
  const { call, onRoom } = makeCall();
  expect(getUserMedia).not.toHaveBeenCalled();
  expect(rpc.gather.join).not.toHaveBeenCalled();
  await call.join();
  await flush(10);
  expect(getUserMedia).toHaveBeenCalledExactlyOnceWith({
    audio: { echoCancellation: true, noiseSuppression: true },
    video: false,
  });
  expect(onRoom).toHaveBeenCalledWith(ROOM, SELF.id);
  const peer = FakePeer.instances[0]!;
  expect(peer.configuration).toEqual({ iceServers: [] });
  expect(peer.addTrack).toHaveBeenCalledWith(track, media);
  expect(rpc.gather.signal).toHaveBeenCalledWith({
    channelId: ROOM.channelId,
    roomId: ROOM.id,
    participantId: SELF.id,
    toParticipantId: PEER.id,
    signal: { kind: "offer", sdp: "test-offer" },
  });
});

test("mute takes effect immediately and the next heartbeat publishes it", async () => {
  const { call, onRoom } = makeCall();
  await call.join();
  call.setMuted(true);
  expect(track.enabled).toBe(false);
  expect(onRoom.mock.lastCall?.[0].participants[0].muted).toBe(true);
  await vi.advanceTimersByTimeAsync(GATHER_POLL_MS);
  expect(rpc.gather.poll).toHaveBeenCalledWith(expect.objectContaining({ muted: true }));
  call.setMuted(false);
  expect(track.enabled).toBe(true);
});

test("only one peer offers, and candidates arriving before its offer wait for the description", async () => {
  rpc.gather.join.mockResolvedValue({ room: ROOM, participantId: PEER.id, iceServers: [] });
  const signals: GatherSignal[] = [
    {
      seq: 1,
      fromParticipantId: SELF.id,
      signal: { kind: "ice", candidate: "test-candidate", sdpMid: "0", sdpMLineIndex: 0 },
    },
    { seq: 2, fromParticipantId: SELF.id, signal: { kind: "offer", sdp: "test-incoming-offer" } },
  ];
  rpc.gather.poll.mockResolvedValue({ room: ROOM, signals, cursor: 2, iceServers: [] });
  const { call } = makeCall();
  await call.join();
  expect(FakePeer.instances[0]!.createOffer).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(GATHER_POLL_MS);
  const peer = FakePeer.instances[0]!;
  expect(peer.steps).toEqual(["description", "candidate"]);
  expect(rpc.gather.signal).toHaveBeenCalledWith(
    expect.objectContaining({ signal: { kind: "answer", sdp: "test-answer" } }),
  );
});

test("leaving releases tracks and peers immediately, ignores late signals, and leaves only once", async () => {
  const { call, onEnded, onRemoteStream } = makeCall();
  await call.join();
  call.leave();
  call.leave();
  expect(track.stop).toHaveBeenCalledOnce();
  expect(FakePeer.instances[0]!.close).toHaveBeenCalledOnce();
  expect(onRemoteStream).toHaveBeenCalledWith(PEER.id, null);
  expect(onEnded).toHaveBeenCalledOnce();
  expect(rpc.gather.leave).toHaveBeenCalledExactlyOnceWith({
    channelId: ROOM.channelId,
    roomId: ROOM.id,
    participantId: SELF.id,
  });
  await vi.advanceTimersByTimeAsync(GATHER_POLL_MS * 3);
  expect(rpc.gather.poll).not.toHaveBeenCalled();
});

test("cancelling microphone permission cannot join later or retain the returned microphone", async () => {
  let grant!: (value: typeof media) => void;
  getUserMedia.mockImplementation(
    () =>
      new Promise((resolve) => {
        grant = resolve;
      }),
  );
  const { call } = makeCall();
  const joining = call.join();
  call.leave();
  grant(media);
  await joining;
  expect(track.stop).toHaveBeenCalledOnce();
  expect(rpc.gather.join).not.toHaveBeenCalled();
});

test("a server join finishing after Leave is immediately revoked", async () => {
  let complete!: (value: { room: GatherRoom; participantId: string; iceServers: [] }) => void;
  rpc.gather.join.mockImplementation(
    () =>
      new Promise((resolve) => {
        complete = resolve;
      }),
  );
  const { call, onRoom } = makeCall();
  const joining = call.join();
  await flush(3);
  call.leave();
  expect(track.stop).toHaveBeenCalledOnce();
  complete({ room: ROOM, participantId: SELF.id, iceServers: [] });
  await joining;
  expect(rpc.gather.leave).toHaveBeenCalledOnce();
  expect(onRoom).not.toHaveBeenCalled();
  expect(FakePeer.instances).toHaveLength(0);
});

test("a refused heartbeat stops audio and closes the room instead of keeping a stale membership", async () => {
  rpc.gather.poll.mockRejectedValue(new Error("unavailable"));
  const { call, onError, onEnded } = makeCall();
  await call.join();
  await vi.advanceTimersByTimeAsync(GATHER_POLL_MS);
  expect(track.stop).toHaveBeenCalledOnce();
  expect(FakePeer.instances[0]!.close).toHaveBeenCalledOnce();
  expect(onEnded).toHaveBeenCalledOnce();
  expect(onError).toHaveBeenCalledWith("Gather disconnected. Join again to continue.");
});

test("departed peers are disconnected and a removed self membership releases the microphone", async () => {
  const { call, onRemoteStream } = makeCall();
  await call.join();
  rpc.gather.poll.mockResolvedValue({
    room: { ...ROOM, participants: [SELF] },
    signals: [],
    cursor: 0,
    iceServers: [],
  });
  await vi.advanceTimersByTimeAsync(GATHER_POLL_MS);
  expect(onRemoteStream).toHaveBeenCalledWith(PEER.id, null);
  expect(track.stop).not.toHaveBeenCalled();
  rpc.gather.poll.mockResolvedValue({
    room: { ...ROOM, participants: [] },
    signals: [],
    cursor: 0,
    iceServers: [],
  });
  await vi.advanceTimersByTimeAsync(GATHER_POLL_MS);
  expect(track.stop).toHaveBeenCalledOnce();
});

test("only server-supplied self-hosted relay configuration reaches the browser", async () => {
  const iceServers = [
    {
      urls: ["turn:relay.example.test:3478"],
      username: "test-participant",
      credential: "fake-credential",
    },
  ];
  rpc.gather.join.mockResolvedValue({ room: ROOM, participantId: SELF.id, iceServers });
  const { call } = makeCall();
  await call.join();
  expect(FakePeer.instances[0]!.configuration).toEqual({ iceServers });
});

test("a hanging heartbeat cannot keep audio alive and its late response cannot restore the call", async () => {
  let complete!: (value: {
    room: GatherRoom;
    signals: GatherSignal[];
    cursor: number;
    iceServers: [];
  }) => void;
  rpc.gather.poll.mockImplementation(
    () =>
      new Promise((resolve) => {
        complete = resolve;
      }),
  );
  const { call, onRoom, onEnded } = makeCall();
  await call.join();
  await vi.advanceTimersByTimeAsync(GATHER_POLL_MS + GATHER_REQUEST_TIMEOUT_MS);
  expect(track.stop).toHaveBeenCalledOnce();
  expect(FakePeer.instances[0]!.close).toHaveBeenCalledOnce();
  expect(onEnded).toHaveBeenCalledOnce();
  complete({ room: ROOM, signals: [], cursor: 0, iceServers: [] });
  await flush(10);
  expect(onRoom).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(GATHER_POLL_MS * 3);
  expect(rpc.gather.poll).toHaveBeenCalledOnce();
});

test("a hanging server join releases its microphone and revokes a membership returned after timeout", async () => {
  let complete!: (value: { room: GatherRoom; participantId: string; iceServers: [] }) => void;
  rpc.gather.join.mockImplementation(
    () =>
      new Promise((resolve) => {
        complete = resolve;
      }),
  );
  const { call, onRoom, onEnded } = makeCall();
  const joining = call.join();
  await flush(3);
  await vi.advanceTimersByTimeAsync(GATHER_REQUEST_TIMEOUT_MS);
  expect(track.stop).toHaveBeenCalledOnce();
  expect(onEnded).toHaveBeenCalledOnce();
  complete({ room: ROOM, participantId: SELF.id, iceServers: [] });
  await joining;
  expect(onRoom).not.toHaveBeenCalled();
  expect(rpc.gather.leave).toHaveBeenCalledOnce();
});

test("candidate queues stay bounded across heartbeat batches and a bad peer is not recreated", async () => {
  rpc.gather.join.mockResolvedValue({ room: ROOM, participantId: PEER.id, iceServers: [] });
  const signals: GatherSignal[] = Array.from({ length: 128 }, (_, index) => ({
    seq: index + 1,
    fromParticipantId: SELF.id,
    signal: { kind: "ice", candidate: `test-candidate-${index}`, sdpMid: "0", sdpMLineIndex: 0 },
  }));
  rpc.gather.poll.mockResolvedValue({ room: ROOM, signals, cursor: 128, iceServers: [] });
  const { call, onError } = makeCall();
  await call.join();
  await vi.advanceTimersByTimeAsync(GATHER_POLL_MS);
  expect(FakePeer.instances[0]!.close).not.toHaveBeenCalled();
  rpc.gather.poll.mockResolvedValue({
    room: ROOM,
    signals: [{ ...signals[0], seq: 129 }],
    cursor: 129,
    iceServers: [],
  });
  await vi.advanceTimersByTimeAsync(GATHER_POLL_MS);
  expect(FakePeer.instances[0]!.close).toHaveBeenCalledOnce();
  expect(onError).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(GATHER_POLL_MS * 3);
  expect(FakePeer.instances).toHaveLength(1);
});
