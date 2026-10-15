import type { GatherRoom, GatherSignal } from "@hush/contracts";
import { GATHER_SIGNAL_LIMIT } from "@hush/contracts";
import { rpc } from "./rpc";

/** Every heartbeat rechecks channel access before the call continues. */
export const GATHER_POLL_MS = 1_000;
export const GATHER_REQUEST_TIMEOUT_MS = 10_000;

type Peer = {
  connection: RTCPeerConnection;
  candidates: RTCIceCandidateInit[];
  work: Promise<void>;
};

type GatherCallOptions = {
  channelId: string;
  onRoom: (room: GatherRoom, participantId: string) => void;
  onRemoteStream: (participantId: string, stream: MediaStream | null) => void;
  onError: (message: string) => void;
  onEnded: () => void;
};

export type GatherCall = {
  /** Called only from Join: this is the only path that opens the microphone. */
  join: () => Promise<void>;
  setMuted: (muted: boolean) => void;
  /** Releases media synchronously, even while permission or join is pending. */
  leave: () => void;
};

/** Ephemeral audio mesh. No external discovery, relay, recording, or transcription service. */
export function createGatherCall(options: GatherCallOptions): GatherCall {
  const peers = new Map<string, Peer>();
  const failedPeers = new Set<string>();
  let local: MediaStream | null = null;
  let target: { channelId: string; roomId: string; participantId: string } | null = null;
  let room: GatherRoom | null = null;
  let closed = false;
  let starting = false;
  let muted = false;
  let iceServers: RTCIceServer[] = [];
  let cursor = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let watchdog: ReturnType<typeof setTimeout> | undefined;

  const removePeer = (id: string) => {
    const peer = peers.get(id);
    if (!peer) return;
    peers.delete(id);
    peer.connection.onicecandidate = null;
    peer.connection.ontrack = null;
    peer.connection.onconnectionstatechange = null;
    peer.connection.close();
    options.onRemoteStream(id, null);
  };
  const leave = () => {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    clearTimeout(watchdog);
    for (const track of local?.getTracks() ?? []) {
      track.onended = null;
      track.stop();
    }
    local = null;
    for (const id of peers.keys()) removePeer(id);
    if (target) void rpc.gather.leave(target).catch(() => {});
    options.onEnded();
  };
  const fail = (message: string) => {
    if (closed) return;
    leave();
    options.onError(message);
  };
  const send = async (id: string, signal: GatherSignal["signal"]) => {
    if (closed || !target || !peers.has(id)) return;
    await rpc.gather.signal({ ...target, toParticipantId: id, signal });
  };
  const enqueue = (id: string, peer: Peer, operation: () => Promise<void>) => {
    peer.work = peer.work
      .then(async () => {
        if (!closed && peers.get(id) === peer) await operation();
      })
      .catch(() => {
        if (closed || peers.get(id) !== peer) return;
        failedPeers.add(id);
        removePeer(id);
        options.onError("A teammate couldn’t connect. Leave and join again.");
      });
    return peer.work;
  };
  const addPeer = (id: string) => {
    // Relays come only from this self-hosted server; there is no public-service fallback.
    const connection = new RTCPeerConnection({ iceServers });
    const peer: Peer = { connection, candidates: [], work: Promise.resolve() };
    peers.set(id, peer);
    for (const track of local?.getAudioTracks() ?? []) connection.addTrack(track, local!);
    connection.onicecandidate = (event) => {
      if (!event.candidate || closed) return;
      const candidate = event.candidate;
      void send(id, {
        kind: "ice",
        candidate: candidate.candidate,
        sdpMid: candidate.sdpMid,
        sdpMLineIndex: candidate.sdpMLineIndex,
      }).catch(() => {
        // The next heartbeat removes departed peers and revalidates our membership.
      });
    };
    connection.ontrack = (event) => {
      if (closed || peers.get(id) !== peer) return;
      options.onRemoteStream(id, event.streams[0] ?? new MediaStream([event.track]));
    };
    connection.onconnectionstatechange = () => {
      if (connection.connectionState !== "failed" || closed) return;
      failedPeers.add(id);
      removePeer(id);
      options.onError("A teammate couldn’t connect. Leave and join again.");
    };
    // Exactly one side offers, including when both people joined between heartbeats.
    if (target && target.participantId.localeCompare(id) < 0) {
      void enqueue(id, peer, async () => {
        const offer = await connection.createOffer();
        if (closed || peers.get(id) !== peer) return;
        await connection.setLocalDescription(offer);
        if (connection.localDescription?.sdp)
          await send(id, { kind: "offer", sdp: connection.localDescription.sdp });
      });
    }
    return peer;
  };
  const reconcile = (next: GatherRoom) => {
    if (closed || !target) return;
    if (
      next.id !== target.roomId ||
      !next.participants.some((p) => p.id === target?.participantId)
    ) {
      fail("You’ve left this Gather. Join again to continue.");
      return;
    }
    room = next;
    const present = new Set(next.participants.map((participant) => participant.id));
    for (const id of peers.keys()) if (!present.has(id)) removePeer(id);
    for (const id of failedPeers) if (!present.has(id)) failedPeers.delete(id);
    for (const participant of next.participants) {
      if (
        participant.id !== target.participantId &&
        !peers.has(participant.id) &&
        !failedPeers.has(participant.id)
      )
        addPeer(participant.id);
    }
    options.onRoom(next, target.participantId);
  };
  const receive = async ({ fromParticipantId: id, signal }: GatherSignal) => {
    const peer = peers.get(id);
    if (!peer) return;
    await enqueue(id, peer, async () => {
      const connection = peer.connection;
      if (signal.kind === "ice") {
        const candidate = {
          candidate: signal.candidate,
          sdpMid: signal.sdpMid,
          sdpMLineIndex: signal.sdpMLineIndex,
        };
        if (connection.remoteDescription) await connection.addIceCandidate(candidate);
        else {
          if (peer.candidates.length >= GATHER_SIGNAL_LIMIT)
            throw new Error("Too many pending candidates");
          peer.candidates.push(candidate);
        }
        return;
      }
      await connection.setRemoteDescription({ type: signal.kind, sdp: signal.sdp });
      if (closed || peers.get(id) !== peer) return;
      for (const candidate of peer.candidates.splice(0))
        await connection.addIceCandidate(candidate);
      if (signal.kind === "offer") {
        const answer = await connection.createAnswer();
        if (closed || peers.get(id) !== peer) return;
        await connection.setLocalDescription(answer);
        if (connection.localDescription?.sdp)
          await send(id, { kind: "answer", sdp: connection.localDescription.sdp });
      }
    });
  };
  const poll = async () => {
    if (closed || !target) return;
    watchdog = setTimeout(
      () => fail("Gather disconnected. Join again to continue."),
      GATHER_REQUEST_TIMEOUT_MS,
    );
    try {
      const result = await rpc.gather.poll({ ...target, after: cursor, muted });
      if (closed) return;
      iceServers = result.iceServers ?? iceServers;
      reconcile(result.room);
      for (const signal of result.signals) {
        if (closed) return;
        await receive(signal);
      }
      cursor = result.cursor;
      if (!closed) timer = setTimeout(() => void poll(), GATHER_POLL_MS);
    } catch {
      // A refused heartbeat must stop audio immediately; a retry starts a fresh membership.
      fail("Gather disconnected. Join again to continue.");
    } finally {
      clearTimeout(watchdog);
    }
  };
  return {
    async join() {
      if (closed || starting || target) return;
      starting = true;
      try {
        if (!navigator.mediaDevices?.getUserMedia || typeof RTCPeerConnection === "undefined")
          throw new Error("unavailable");
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true },
          video: false,
        });
        if (closed) {
          for (const track of stream.getTracks()) track.stop();
          return;
        }
        local = stream;
        for (const track of stream.getAudioTracks()) {
          track.enabled = !muted;
          track.onended = () => fail("Microphone disconnected. Join again to continue.");
        }
        watchdog = setTimeout(
          () => fail("Couldn’t join Gather. Try again."),
          GATHER_REQUEST_TIMEOUT_MS,
        );
        const result = await rpc.gather.join({
          channelId: options.channelId,
          clientNonce: crypto.randomUUID(),
        });
        target = {
          channelId: options.channelId,
          roomId: result.room.id,
          participantId: result.participantId,
        };
        iceServers = result.iceServers ?? [];
        if (closed) {
          void rpc.gather.leave(target).catch(() => {});
          return;
        }
        reconcile(result.room);
        if (!closed) timer = setTimeout(() => void poll(), GATHER_POLL_MS);
      } catch (error) {
        if (closed) return;
        const blocked = error instanceof DOMException && error.name === "NotAllowedError";
        fail(
          blocked ? "Allow microphone access to join Gather." : "Couldn’t join Gather. Try again.",
        );
      } finally {
        clearTimeout(watchdog);
        starting = false;
      }
    },
    setMuted(next) {
      if (closed) return;
      muted = next;
      for (const track of local?.getAudioTracks() ?? []) track.enabled = !muted;
      if (room && target)
        options.onRoom(
          {
            ...room,
            participants: room.participants.map((participant) =>
              participant.id === target?.participantId ? { ...participant, muted } : participant,
            ),
          },
          target.participantId,
        );
    },
    leave,
  };
}
