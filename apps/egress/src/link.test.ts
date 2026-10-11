import { Duplex, duplexPair } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Frame, FrameReader, LinkStream, Mux, MuxOptions } from "./link.js";
import {
  createFrameReader,
  createMux,
  encodeFrame,
  FRAME,
  GOAWAY,
  HEADER_BYTES,
  MAX_PAYLOAD,
} from "./link.js";
import { encodeAddress } from "./socks.js";

const WINDOW = 65_536;
const ADDRESS = encodeAddress({ atyp: 3, host: "example.com", port: 443 });

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

const u32 = (value: number): Buffer => {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32BE(value);
  return bytes;
};

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** The far end of a link, as the owner's desktop sees it. */
interface Desktop {
  side: Duplex;
  frames: Frame[];
  send(type: number, stream: number, payload?: Buffer): void;
}

function desktopOn(side: Duplex): Desktop {
  const reader = createFrameReader();
  const frames: Frame[] = [];
  side.on("data", (chunk: Buffer) => {
    reader.push(chunk);
    for (let frame = reader.next(); frame; frame = reader.next()) frames.push(frame);
  });
  side.on("error", () => {});
  return {
    side,
    frames,
    send: (type, stream, payload) => side.write(encodeFrame(type, stream, payload)),
  };
}

/** The first frame matching, once it has arrived. */
function frameWhere(desktop: Desktop, match: (frame: Frame) => boolean): Promise<Frame> {
  return vi.waitFor(() => {
    const found = desktop.frames.find(match);
    if (!found) throw new Error("no such frame yet");
    return found;
  });
}

const dataOf = (desktop: Desktop, stream: number): Buffer =>
  Buffer.concat(
    desktop.frames
      .filter((f) => f.type === FRAME.DATA && f.stream === stream)
      .map((f) => f.payload),
  );

const sumOf = (frames: Frame[], type: number, stream: number): number =>
  frames
    .filter((f) => f.type === type && f.stream === stream)
    .reduce(
      (total, f) => total + (type === FRAME.WINDOW ? f.payload.readUInt32BE(0) : f.payload.length),
      0,
    );

interface Setup {
  mux: Mux;
  link: Duplex;
  desktop: Desktop;
  linkFrames: Frame[];
  closed: () => boolean;
}

function setup(overrides: Partial<MuxOptions> = {}): Setup {
  const [link, far] = duplexPair();
  const desktop = desktopOn(far);
  const linkFrames: Frame[] = [];
  let closed = false;
  link.on("error", () => {});
  const mux = createMux(link, createFrameReader(), {
    window: WINDOW,
    maxStreams: 64,
    queueBytes: 256 * 1024,
    openTimeoutMs: 1_000,
    onLinkFrame: (frame) => {
      linkFrames.push(frame);
      return frame.type === FRAME.REAUTH;
    },
    onClose: () => {
      closed = true;
    },
    ...overrides,
  });
  cleanups.push(() => {
    link.destroy();
    far.destroy();
  });
  return { mux, link, desktop, linkFrames, closed: () => closed };
}

/** Opens a stream and has the desktop answer OPENED. */
async function opened(context: Setup): Promise<{ id: number; stream: LinkStream }> {
  const seen = new Set(context.desktop.frames);
  const pending = context.mux.open(ADDRESS, new AbortController().signal);
  const open = await frameWhere(context.desktop, (f) => f.type === FRAME.OPEN && !seen.has(f));
  context.desktop.send(FRAME.OPENED, open.stream);
  const stream = await pending;
  if (typeof stream === "number") throw new Error(`refused ${stream}`);
  return { id: open.stream, stream };
}

/** Opens stream `id` while the desktop is not reading: it answers OPENED without seeing OPEN. */
async function openedUnread(
  context: Setup,
  id: number,
): Promise<{ id: number; stream: LinkStream }> {
  const pending = context.mux.open(ADDRESS, new AbortController().signal);
  context.desktop.send(FRAME.OPENED, id);
  const stream = await pending;
  if (typeof stream === "number") throw new Error(`refused ${stream}`);
  return { id, stream };
}

/** A client attached to a stream; `browser` is its far end. */
function attached(stream: LinkStream, highWaterMark?: number): Duplex {
  const [client, browser] = duplexPair(highWaterMark ? { highWaterMark } : {});
  browser.on("error", () => {});
  // A socket pair's ends close together, as a TCP connection's do.
  client.once("close", () => browser.destroy());
  browser.once("close", () => client.destroy());
  cleanups.push(() => browser.destroy());
  stream.attach(client, Buffer.alloc(0));
  return browser;
}

/** A socket end whose writes complete only when released, each one recorded. */
function heldWrites(): { side: Duplex; writes: Buffer[]; release(): void } {
  const writes: Buffer[] = [];
  let pending: (() => void) | null = null;
  const side = new Duplex({
    read() {},
    write(chunk: Buffer, _encoding, callback) {
      writes.push(chunk);
      pending = callback;
    },
  });
  side.on("error", () => {});
  cleanups.push(() => side.destroy());
  return {
    side,
    writes,
    release: () => {
      const done = pending;
      pending = null;
      done?.();
    },
  };
}

describe("link frames", () => {
  it("encodes the shared vectors", () => {
    // The same vectors are asserted in apps/desktop, which keeps its own codec.
    expect(encodeFrame(FRAME.OPEN, 1, ADDRESS).toString("hex")).toBe(
      "0300000001000f030b6578616d706c652e636f6d01bb",
    );
    expect(encodeFrame(FRAME.WINDOW, 5, u32(65_536)).toString("hex")).toBe(
      "0700000005000400010000",
    );
    expect(encodeAddress({ atyp: 1, host: "93.184.216.34", port: 80 }).toString("hex")).toBe(
      "015db8d8220050",
    );
    expect(
      encodeAddress({ atyp: 4, host: "2606:4700:0:0:0:0:0:1111", port: 443 }).toString("hex"),
    ).toBe("042606470000000000000000000000111101bb");
  });

  it("reads frames split anywhere, and refuses an oversized one", () => {
    const frames = [
      encodeFrame(FRAME.PING, 0, Buffer.alloc(8, 7)),
      encodeFrame(FRAME.DATA, 3, Buffer.alloc(MAX_PAYLOAD, 1)),
      encodeFrame(FRAME.CLOSE, 3),
    ];
    const wire = Buffer.concat(frames);
    for (const step of [1, 5, 4096, wire.length]) {
      const reader = createFrameReader();
      const out: Frame[] = [];
      for (let at = 0; at < wire.length; at += step) {
        reader.push(wire.subarray(at, at + step));
        for (let frame = reader.next(); frame; frame = reader.next()) out.push(frame);
      }
      expect(
        out.map((f) => encodeFrame(f.type, f.stream, f.payload)),
        String(step),
      ).toEqual(frames);
    }
    const reader = createFrameReader();
    const header = Buffer.alloc(HEADER_BYTES);
    header.writeUInt16BE(MAX_PAYLOAD + 1, 5);
    reader.push(header);
    expect(() => reader.next()).toThrow();
    expect(() => encodeFrame(FRAME.DATA, 1, Buffer.alloc(MAX_PAYLOAD + 1))).toThrow();
  });
});

describe("link streams", () => {
  it("opens a stream with the address as received, and passes the desktop's refusals on", async () => {
    const context = setup();
    const first = context.mux.open(ADDRESS, new AbortController().signal);
    const open = await frameWhere(context.desktop, (f) => f.type === FRAME.OPEN);
    expect(open.stream).toBe(1);
    expect(open.payload).toEqual(ADDRESS);
    context.desktop.send(FRAME.REFUSED, 1, Buffer.from([5]));
    expect(await first).toBe(5);
    // A refusal can never read as success, nor as a code SOCKS does not have.
    for (const [id, code, reply] of [
      [2, 0, 1],
      [3, 9, 1],
      [4, 4, 4],
    ] as const) {
      const pending = context.mux.open(ADDRESS, new AbortController().signal);
      await frameWhere(context.desktop, (f) => f.type === FRAME.OPEN && f.stream === id);
      context.desktop.send(FRAME.REFUSED, id, Buffer.from([code]));
      expect(await pending).toBe(reply);
    }
    expect((await opened(context)).id).toBe(5);
    expect(context.closed()).toBe(false);
  });

  it("answers 0x06 to an OPEN left unanswered, and resets it", async () => {
    const context = setup({ openTimeoutMs: 50 });
    expect(await context.mux.open(ADDRESS, new AbortController().signal)).toBe(6);
    await frameWhere(context.desktop, (f) => f.type === FRAME.RESET && f.stream === 1);
    // A late answer is ignored; the link carries on.
    context.desktop.send(FRAME.OPENED, 1);
    expect((await opened(context)).id).toBe(2);
    expect(context.closed()).toBe(false);
  });

  it("gives up an OPEN whose client left", async () => {
    const context = setup();
    const gone = new AbortController();
    const pending = context.mux.open(ADDRESS, gone.signal);
    await frameWhere(context.desktop, (f) => f.type === FRAME.OPEN);
    gone.abort();
    expect(await pending).toBe(1);
    await frameWhere(context.desktop, (f) => f.type === FRAME.RESET && f.stream === 1);
  });

  it("refuses past its stream cap with 0x01 and frees the slot when a stream ends", async () => {
    const context = setup({ maxStreams: 1 });
    const { id, stream } = await opened(context);
    expect(await context.mux.open(ADDRESS, new AbortController().signal)).toBe(1);
    const browser = attached(stream);
    browser.end();
    context.desktop.send(FRAME.CLOSE, id);
    await frameWhere(context.desktop, (f) => f.type === FRAME.CLOSE && f.stream === id);
    expect((await opened(context)).id).toBe(id + 1);
  });

  it("answers 0x03 to waiting OPENs when the link goes, and to any after", async () => {
    const context = setup();
    const pending = context.mux.open(ADDRESS, new AbortController().signal);
    await frameWhere(context.desktop, (f) => f.type === FRAME.OPEN);
    context.desktop.side.destroy();
    expect(await pending).toBe(3);
    await vi.waitFor(() => expect(context.closed()).toBe(true));
    expect(await context.mux.open(ADDRESS, new AbortController().signal)).toBe(3);
  });

  it("pumps both ways and half-closes in order, holding what arrives before the client", async () => {
    const context = setup();
    const pending = context.mux.open(ADDRESS, new AbortController().signal);
    await frameWhere(context.desktop, (f) => f.type === FRAME.OPEN);
    context.desktop.side.write(
      Buffer.concat([
        encodeFrame(FRAME.OPENED, 1),
        encodeFrame(FRAME.DATA, 1, Buffer.from("banner ")),
      ]),
    );
    const stream = await pending;
    if (typeof stream === "number") throw new Error("refused");
    const [client, browser] = duplexPair();
    const received: Buffer[] = [];
    browser.on("data", (chunk: Buffer) => received.push(chunk));
    const ended = new Promise((resolve) => browser.once("end", resolve));
    stream.attach(client, Buffer.from("early "));
    browser.end("request");
    await frameWhere(context.desktop, (f) => f.type === FRAME.CLOSE && f.stream === 1);
    expect(dataOf(context.desktop, 1).toString()).toBe("early request");
    const closeAt = context.desktop.frames.findIndex((f) => f.type === FRAME.CLOSE);
    expect(context.desktop.frames.slice(closeAt).some((f) => f.type === FRAME.DATA)).toBe(false);
    context.desktop.send(FRAME.DATA, 1, Buffer.from("response"));
    context.desktop.send(FRAME.CLOSE, 1);
    await ended;
    expect(Buffer.concat(received).toString()).toBe("banner response");
    expect(context.desktop.frames.some((f) => f.type === FRAME.RESET)).toBe(false);
  });

  it("resets the stream when the client aborts, and cuts the client on RESET", async () => {
    const context = setup();
    const first = await opened(context);
    attached(first.stream).destroy();
    await frameWhere(context.desktop, (f) => f.type === FRAME.RESET && f.stream === first.id);
    const second = await opened(context);
    const browser = attached(second.stream);
    const closed = new Promise((resolve) => browser.once("close", resolve));
    context.desktop.send(FRAME.RESET, second.id);
    await closed;
    expect(context.closed()).toBe(false);
  });
});

describe("link credit", () => {
  it("sends no more than its credit, in frames no larger than the maximum", async () => {
    const context = setup();
    const { id, stream } = await opened(context);
    const browser = attached(stream);
    browser.write(Buffer.alloc(100 * 1024, 1));
    await vi.waitFor(() => expect(dataOf(context.desktop, id).length).toBe(WINDOW));
    await pause(50);
    expect(dataOf(context.desktop, id).length).toBe(WINDOW);
    context.desktop.send(FRAME.WINDOW, id, u32(WINDOW));
    await vi.waitFor(() => expect(dataOf(context.desktop, id).length).toBe(100 * 1024));
    for (const frame of context.desktop.frames.filter((f) => f.type === FRAME.DATA)) {
      expect(frame.payload.length).toBeLessThanOrEqual(MAX_PAYLOAD);
    }
  });

  it("gives credit back in quarter-window batches", async () => {
    const context = setup();
    const { id, stream } = await opened(context);
    const browser = attached(stream);
    browser.resume();
    for (let i = 0; i < 3; i += 1) context.desktop.send(FRAME.DATA, id, Buffer.alloc(4096));
    await pause(50);
    expect(sumOf(context.desktop.frames, FRAME.WINDOW, id)).toBe(0);
    context.desktop.send(FRAME.DATA, id, Buffer.alloc(4096));
    await vi.waitFor(() =>
      expect(sumOf(context.desktop.frames, FRAME.WINDOW, id)).toBe(WINDOW / 4),
    );
  });

  it("gives credit back once a full client drains", async () => {
    const context = setup();
    const { id, stream } = await opened(context);
    const browser = attached(stream, 1024);
    context.desktop.send(FRAME.DATA, id, Buffer.alloc(2048));
    await pause(50);
    expect(sumOf(context.desktop.frames, FRAME.WINDOW, id)).toBe(0);
    browser.resume();
    await vi.waitFor(() => expect(sumOf(context.desktop.frames, FRAME.WINDOW, id)).toBe(2048));
  });

  it("resets a stream sent more than a window and a frame, and drops a link that does it twice", async () => {
    const context = setup();
    const first = await opened(context);
    const second = await opened(context);
    // Nothing is consumed before a client attaches, so nothing is acknowledged.
    for (let i = 0; i < (WINDOW + MAX_PAYLOAD) / MAX_PAYLOAD; i += 1) {
      context.desktop.send(FRAME.DATA, first.id, Buffer.alloc(MAX_PAYLOAD));
    }
    await pause(50);
    expect(context.desktop.frames.some((f) => f.type === FRAME.RESET)).toBe(false);
    context.desktop.send(FRAME.DATA, first.id, Buffer.alloc(1));
    await frameWhere(context.desktop, (f) => f.type === FRAME.RESET && f.stream === first.id);
    expect(context.closed()).toBe(false);
    // Credit beyond the window acknowledges bytes never sent: the second strike.
    context.desktop.send(FRAME.WINDOW, second.id, u32(1));
    await vi.waitFor(() => expect(context.closed()).toBe(true));
  });

  it("writes control frames ahead of queued DATA, taking streams in turn", async () => {
    const context = setup();
    context.desktop.side.pause();
    const streams: { id: number; stream: LinkStream }[] = [];
    for (let id = 1; id <= 8; id += 1) streams.push(await openedUnread(context, id));
    for (const { stream } of streams) attached(stream).write(Buffer.alloc(WINDOW, 2));
    // More than the desktop's buffer and the writer's together: the writer is stuck.
    await pause(50);
    expect(context.link.writableLength).toBeGreaterThan(0);
    context.desktop.send(FRAME.PING, 0, Buffer.alloc(8, 9));
    await pause(20);
    context.desktop.side.resume();
    await vi.waitFor(() =>
      expect(streams.reduce((total, { id }) => total + dataOf(context.desktop, id).length, 0)).toBe(
        8 * WINDOW,
      ),
    );
    const order = context.desktop.frames.filter(
      (f) => f.type === FRAME.DATA || f.type === FRAME.PONG,
    );
    const pong = order.findIndex((f) => f.type === FRAME.PONG);
    const after = order.slice(pong + 1);
    expect(pong).toBeGreaterThan(0);
    expect(after.length).toBeGreaterThan(1);
    expect(after[0]?.stream).not.toBe(after[1]?.stream);
  });

  it("drops a link whose peer stops reading but keeps asking for answers", async () => {
    const context = setup({ queueBytes: 150 });
    context.desktop.side.pause();
    const streams: { id: number; stream: LinkStream }[] = [];
    for (let id = 1; id <= 8; id += 1) streams.push(await openedUnread(context, id));
    for (const { stream } of streams) attached(stream).write(Buffer.alloc(WINDOW, 2));
    await pause(50);
    // Ten 15-byte PONGs fit, even if the first gets out ahead of more DATA.
    for (let i = 0; i < 10; i += 1) context.desktop.send(FRAME.PING, 0, Buffer.alloc(8));
    await pause(20);
    expect(context.closed()).toBe(false);
    for (let i = 0; i < 2; i += 1) context.desktop.send(FRAME.PING, 0, Buffer.alloc(8));
    await vi.waitFor(() => expect(context.closed()).toBe(true));
  });
});

describe("link buffers", () => {
  it("writes to its socket one batch at a time, however small the frames", async () => {
    const link = heldWrites();
    createMux(link.side, createFrameReader(), {
      window: WINDOW,
      maxStreams: 64,
      queueBytes: 256 * 1024,
      openTimeoutMs: 1_000,
      onLinkFrame: () => false,
      onClose: () => {},
    });
    // Each PING on its own, as a peer sending one per TLS record would.
    for (let i = 0; i < 1_000; i += 1) link.side.push(encodeFrame(FRAME.PING, 0, Buffer.alloc(8)));
    await pause(20);
    expect(link.writes.map((w) => w.length)).toEqual([15]);
    link.release();
    await pause(20);
    expect(link.writes.map((w) => w.length)).toEqual([15, 999 * 15]);
  });

  it("hands a busy client what arrived meanwhile in one write, however small the frames", async () => {
    const context = setup();
    const { id, stream } = await opened(context);
    const client = heldWrites();
    stream.attach(client.side, Buffer.alloc(0));
    context.desktop.side.write(
      Buffer.concat(
        Array.from({ length: 1_000 }, () => encodeFrame(FRAME.DATA, id, Buffer.from("a"))),
      ),
    );
    await pause(20);
    expect(client.writes.map((w) => w.length)).toEqual([1]);
    client.release();
    await pause(20);
    expect(client.writes.map((w) => w.length)).toEqual([1, 999]);
    expect(Buffer.concat(client.writes).toString()).toBe("a".repeat(1_000));
  });
});

describe("the link itself", () => {
  it("answers PING, hands REAUTH up, and drops the link for anything else on stream 0", async () => {
    const context = setup();
    context.desktop.send(FRAME.PING, 0, Buffer.from("12345678"));
    const pong = await frameWhere(context.desktop, (f) => f.type === FRAME.PONG);
    expect(pong.payload.toString()).toBe("12345678");
    context.desktop.send(FRAME.REAUTH, 0, Buffer.from("{}"));
    await vi.waitFor(() => expect(context.linkFrames.map((f) => f.type)).toEqual([FRAME.REAUTH]));
    expect(context.closed()).toBe(false);
    context.desktop.send(FRAME.HELLO, 0, Buffer.from("{}"));
    await vi.waitFor(() => expect(context.closed()).toBe(true));
  });

  it("drops the link for frames on a stream it never opened", async () => {
    const context = setup();
    context.desktop.send(FRAME.DATA, 1, Buffer.from("unasked"));
    await vi.waitFor(() => expect(context.closed()).toBe(true));
  });

  it("drops the link for a malformed PING", async () => {
    const context = setup();
    context.desktop.send(FRAME.PING, 0, Buffer.alloc(4));
    await vi.waitFor(() => expect(context.closed()).toBe(true));
  });

  it("says why on GOAWAY and ends every stream", async () => {
    const context = setup();
    const { stream } = await opened(context);
    const browser = attached(stream);
    const cut = new Promise((resolve) => browser.once("close", resolve));
    const waiting = context.mux.open(ADDRESS, new AbortController().signal);
    const ended = new Promise((resolve) => context.desktop.side.once("end", resolve));
    context.mux.goaway(GOAWAY.REPLACED);
    expect(await waiting).toBe(3);
    await cut;
    await ended;
    const last = context.desktop.frames.at(-1);
    expect(last?.type).toBe(FRAME.GOAWAY);
    expect(last?.payload).toEqual(Buffer.from([1]));
  });

  it("holds nothing its peer sends while it lingers after GOAWAY", async () => {
    const inner = createFrameReader();
    let held = 0;
    const reader: FrameReader = {
      push(chunk) {
        held += chunk.length;
        inner.push(chunk);
      },
      next() {
        const frame = inner.next();
        if (frame) held -= HEADER_BYTES + frame.payload.length;
        return frame;
      },
    };
    const [link, far] = duplexPair();
    link.on("error", () => {});
    far.on("error", () => {});
    far.resume();
    cleanups.push(() => {
      link.destroy();
      far.destroy();
    });
    const mux = createMux(link, reader, {
      window: WINDOW,
      maxStreams: 64,
      queueBytes: 256 * 1024,
      openTimeoutMs: 1_000,
      onLinkFrame: () => false,
      onClose: () => {},
    });
    mux.goaway(GOAWAY.REPLACED);
    // A peer that does not close, and keeps writing frames many to a chunk.
    const pongs = Buffer.concat(
      Array.from({ length: 1_000 }, () => encodeFrame(FRAME.PONG, 0, Buffer.alloc(8))),
    );
    for (let i = 0; i < 8; i += 1) far.write(pongs);
    await pause(20);
    expect(link.destroyed).toBe(false);
    expect(held).toBe(0);
  });
});
