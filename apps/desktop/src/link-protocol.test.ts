import { once } from "node:events";
import type { AddressInfo, Server, Socket } from "node:net";
import { connect, createServer } from "node:net";
import { Duplex } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import type { TokenBucket } from "./link-limits.js";
import { createTokenBucket, UPLOAD_BURST_BYTES, UPLOAD_BYTES_PER_SECOND } from "./link-limits.js";
import type { Frame, Mux } from "./link-protocol.js";
import {
  createFrameReader,
  createMux,
  decodeDestination,
  encodeFrame,
  encodeHello,
  encodeNameDestination,
  encodeReauth,
  encodeWindow,
  FRAME,
  MAX_PAYLOAD,
  RELAY_ALPN,
  WINDOW_BYTES,
  WRITE_HIGH_WATER,
} from "./link-protocol.js";

/** The vectors the relay's tests pin too (apps/egress); the two copies must agree on them. */
const OPEN_VECTOR = "0300000001000f030b6578616d706c652e636f6d01bb";
const WINDOW_VECTOR = "0700000005000400010000";
const CREDENTIALS = {
  link: "00000000-0000-4000-8000-000000000001",
  exp: 1_800_000_000,
  password: "cae751b5017b14cfb161c77ee8aa02033be7a944bfcf73a1b56299aec63a126f",
};

describe("frames", () => {
  it("encodes the shared vectors byte for byte", () => {
    expect(RELAY_ALPN).toBe("hush-relay/1");
    const open = encodeFrame(FRAME.OPEN, 1, encodeNameDestination("example.com", 443));
    expect(open.toString("hex")).toBe(OPEN_VECTOR);
    expect(encodeWindow(5, 65_536).toString("hex")).toBe(WINDOW_VECTOR);
  });

  it("decodes them back, whole or a byte at a time", () => {
    const bytes = Buffer.from(OPEN_VECTOR + WINDOW_VECTOR, "hex");
    const expected = [
      { type: FRAME.OPEN, stream: 1, payload: encodeNameDestination("example.com", 443) },
      { type: FRAME.WINDOW, stream: 5, payload: Buffer.from("00010000", "hex") },
    ];
    expect(createFrameReader()(bytes)).toEqual(expected);
    const read = createFrameReader();
    const frames: Frame[] = [];
    for (const byte of bytes) frames.push(...(read(Buffer.from([byte])) ?? []));
    expect(frames).toEqual(expected);
  });

  it("carries the HELLO and REAUTH JSON the relay checks", () => {
    const hello = encodeHello(CREDENTIALS);
    expect(hello.subarray(0, 5).toString("hex")).toBe("0100000000");
    expect(hello.readUInt16BE(5)).toBe(hello.length - 7);
    expect(hello.subarray(7).toString()).toBe(
      `{"v":1,"link":"${CREDENTIALS.link}","exp":1800000000,"password":"${CREDENTIALS.password}"}`,
    );
    const reauth = encodeReauth(CREDENTIALS);
    expect(reauth.readUInt8(0)).toBe(13);
    expect(reauth.subarray(7).toString()).toBe(
      `{"exp":1800000000,"password":"${CREDENTIALS.password}"}`,
    );
  });

  it("never writes or reads a payload over 16384 bytes", () => {
    expect(() => encodeFrame(FRAME.DATA, 1, Buffer.alloc(MAX_PAYLOAD + 1))).toThrow(RangeError);
    expect(encodeFrame(FRAME.DATA, 1, Buffer.alloc(MAX_PAYLOAD)).length).toBe(MAX_PAYLOAD + 7);
    const read = createFrameReader();
    const header = Buffer.from("06000000014001", "hex");
    expect(read(header)).toBeNull();
    // Broken for good: what follows is never parsed as frames.
    expect(read(encodeFrame(FRAME.PING, 0, Buffer.alloc(8)))).toBeNull();
    expect(createFrameReader()(encodeFrame(FRAME.CLOSE, 9))).toEqual([
      { type: FRAME.CLOSE, stream: 9, payload: Buffer.alloc(0) },
    ]);
  });
});

describe("decodeDestination", () => {
  it("reads every SOCKS5 address type as the browser sent it", () => {
    expect(decodeDestination(encodeNameDestination("example.com", 443))).toEqual({
      atyp: 3,
      host: "example.com",
      port: 443,
    });
    expect(decodeDestination(Buffer.from("015db8d8220050", "hex"))).toEqual({
      atyp: 1,
      host: "93.184.216.34",
      port: 80,
    });
    expect(
      decodeDestination(Buffer.from(`04${"26064700000000000000000000001111"}01bb`, "hex")),
    ).toEqual({ atyp: 4, host: "2606:4700:0:0:0:0:0:1111", port: 443 });
  });

  it("refuses anything malformed", () => {
    for (const hex of [
      "",
      "01",
      "015db8d82200",
      "015db8d8220050ff",
      "0300",
      "030b6578616d706c652e636f6d01",
      "02000000000050",
      `04${"00".repeat(15)}01bb`,
    ]) {
      expect(decodeDestination(Buffer.from(hex, "hex")), hex).toBeNull();
    }
    for (const name of ["exa mple.com", "-example.com", "a..b", "x/y"]) {
      expect(decodeDestination(encodeNameDestination(name, 443)), name).toBeNull();
    }
  });
});

/** A link socket that records frames in wire order and can stop accepting writes. */
function fakeLink() {
  const frames: Frame[] = [];
  const read = createFrameReader();
  let blocked = false;
  const held: (() => void)[] = [];
  const socket = new Duplex({
    read() {},
    write(chunk: Buffer, _encoding, callback) {
      frames.push(...(read(chunk) ?? []));
      if (blocked) held.push(() => callback());
      else callback();
    },
  });
  return {
    socket,
    frames,
    block() {
      blocked = true;
    },
    unblock() {
      blocked = false;
      for (const release of held.splice(0)) release();
    },
  };
}

const UNLIMITED: TokenBucket = { take: () => true, waitMs: () => 0 };

async function until(predicate: () => boolean, ms = 2000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const data = (frames: Frame[], stream?: number) =>
  frames.filter((f) => f.type === FRAME.DATA && (stream === undefined || f.stream === stream));
const bytes = (frames: Frame[]) => frames.reduce((sum, frame) => sum + frame.payload.length, 0);

describe("mux", () => {
  const servers: Server[] = [];
  const sockets: Socket[] = [];
  afterEach(() => {
    for (const socket of sockets.splice(0)) socket.destroy();
    for (const server of servers.splice(0)) server.close();
  });

  /** A connected loopback pair: `near` is what the mux holds, `far` plays the site. */
  async function pair(): Promise<{ near: Socket; far: Socket }> {
    const server = createServer({ allowHalfOpen: true });
    servers.push(server);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const accepted = once(server, "connection");
    const near = connect({
      port: (server.address() as AddressInfo).port,
      host: "127.0.0.1",
      allowHalfOpen: true,
    });
    await once(near, "connect");
    const [far] = (await accepted) as [Socket];
    for (const socket of [near, far]) socket.on("error", () => {});
    sockets.push(near, far);
    return { near, far };
  }

  function setup(toRelay: TokenBucket = UNLIMITED, toSite: TokenBucket = UNLIMITED) {
    const link = fakeLink();
    let violations = 0;
    const mux: Mux = createMux({
      socket: link.socket,
      toRelay,
      toSite,
      onViolation: () => {
        violations += 1;
      },
    });
    return { link, mux, violations: () => violations };
  }

  async function opened(mux: Mux, id: number) {
    const { near, far } = await pair();
    mux.open(id, () => {});
    expect(mux.attach(id, near)).toBe(true);
    return { near, far };
  }

  it("answers OPENED, then sends no more than the window until the relay gives credit back", async () => {
    const { link, mux } = setup();
    const { far } = await opened(mux, 1);
    far.write(Buffer.alloc(100_000, 7));
    await until(() => bytes(data(link.frames, 1)) === WINDOW_BYTES);
    expect(link.frames[0]).toEqual({ type: FRAME.OPENED, stream: 1, payload: Buffer.alloc(0) });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(bytes(data(link.frames, 1))).toBe(WINDOW_BYTES);
    for (const frame of data(link.frames))
      expect(frame.payload.length).toBeLessThanOrEqual(MAX_PAYLOAD);
    mux.receive({ type: FRAME.WINDOW, stream: 1, payload: Buffer.from("00010000", "hex") });
    await until(() => bytes(data(link.frames, 1)) === 100_000);
  });

  it("sends control frames first, then DATA round-robin, and stops at the high-water mark", async () => {
    let open = false;
    const { link, mux } = setup({ take: () => open, waitMs: () => 5 });
    const sites = await Promise.all([1, 2, 3, 4, 5].map((id) => opened(mux, id)));
    for (const { far } of sites) far.write(Buffer.alloc(60_000, 1));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(data(link.frames)).toHaveLength(0);
    link.block();
    open = true;
    await until(() => link.socket.writableLength >= WRITE_HIGH_WATER - MAX_PAYLOAD);
    await new Promise((resolve) => setTimeout(resolve, 20));
    // Everything written so far sits in the socket: at most one frame past the mark.
    expect(link.socket.writableLength).toBeLessThan(WRITE_HIGH_WATER + MAX_PAYLOAD + 7);
    mux.control(encodeFrame(FRAME.PING, 0, Buffer.alloc(8, 9)));
    const before = link.frames.length;
    link.unblock();
    await until(() => bytes(data(link.frames)) === 5 * 60_000);
    const order = data(link.frames).map((frame) => frame.stream);
    expect(order.slice(0, 10)).toEqual([1, 2, 3, 4, 5, 1, 2, 3, 4, 5]);
    // The PING went out ahead of the DATA that was still waiting.
    const after = link.frames.slice(before);
    const ping = after.findIndex((frame) => frame.type === FRAME.PING);
    expect(ping).toBeGreaterThan(-1);
    const queuedData = link.frames.slice(before + ping + 1).filter((f) => f.type === FRAME.DATA);
    expect(queuedData.length).toBeGreaterThan(0);
  });

  it("sends CLOSE only after the stream's last byte, and half-closes the site on the relay's CLOSE", async () => {
    const { link, mux } = setup();
    const { far } = await opened(mux, 1);
    far.end(Buffer.alloc(70_000, 3));
    await until(() => bytes(data(link.frames, 1)) === WINDOW_BYTES);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(link.frames.some((frame) => frame.type === FRAME.CLOSE)).toBe(false);
    mux.receive({ type: FRAME.WINDOW, stream: 1, payload: Buffer.from("00010000", "hex") });
    await until(() => link.frames.some((frame) => frame.type === FRAME.CLOSE));
    const last = link.frames.at(-1);
    expect(last).toEqual({ type: FRAME.CLOSE, stream: 1, payload: Buffer.alloc(0) });
    expect(bytes(data(link.frames, 1))).toBe(70_000);
    expect(mux.size).toBe(1);
    const ended = once(far, "end");
    mux.receive({ type: FRAME.CLOSE, stream: 1, payload: Buffer.alloc(0) });
    await ended;
    expect(mux.size).toBe(0);
  });

  it("delivers the relay's bytes and gives the credit back as the site takes them", async () => {
    const { link, mux } = setup();
    const { far } = await opened(mux, 1);
    let received = 0;
    far.on("data", (chunk: Buffer) => {
      received += chunk.length;
    });
    for (let i = 0; i < 4; i += 1) {
      mux.receive({ type: FRAME.DATA, stream: 1, payload: Buffer.alloc(MAX_PAYLOAD, i) });
    }
    await until(() => received === WINDOW_BYTES);
    const windows = () => link.frames.filter((frame) => frame.type === FRAME.WINDOW);
    await until(
      () => windows().reduce((sum, f) => sum + f.payload.readUInt32BE(0), 0) === WINDOW_BYTES,
    );
    for (const frame of windows()) expect(frame.stream).toBe(1);
  });

  it("resets a stream sent more than a window plus a frame, and drops the link the second time", async () => {
    const { link, mux, violations } = setup();
    for (const id of [1, 2]) {
      const { near } = await opened(mux, id);
      // A site that takes nothing: its buffer is full, so no byte is acknowledged.
      near.cork();
      near.write(Buffer.alloc(near.writableHighWaterMark));
      for (let i = 0; i < 5; i += 1) {
        mux.receive({ type: FRAME.DATA, stream: id, payload: Buffer.alloc(MAX_PAYLOAD) });
      }
      expect(link.frames.some((f) => f.type === FRAME.RESET && f.stream === id)).toBe(false);
      expect(mux.has(id)).toBe(true);
      mux.receive({ type: FRAME.DATA, stream: id, payload: Buffer.alloc(1) });
      expect(link.frames.some((f) => f.type === FRAME.RESET && f.stream === id)).toBe(true);
      expect(mux.has(id)).toBe(false);
      expect(near.destroyed).toBe(true);
    }
    expect(violations()).toBe(1);
  });

  it("resets on the relay's RESET, refuses a failed dial, and aborts a dial the relay gave up on", async () => {
    const { link, mux } = setup();
    const { far } = await opened(mux, 1);
    const ended = once(far.resume(), "end");
    mux.receive({ type: FRAME.RESET, stream: 1, payload: Buffer.alloc(0) });
    await ended;
    expect(mux.size).toBe(0);
    expect(link.frames.filter((frame) => frame.type === FRAME.RESET)).toHaveLength(0);

    const aborted: number[] = [];
    mux.open(2, () => aborted.push(2));
    mux.receive({ type: FRAME.RESET, stream: 2, payload: Buffer.alloc(0) });
    mux.open(3, () => aborted.push(3));
    // DATA before OPENED breaks the protocol: the dial stops and the relay hears RESET.
    mux.receive({ type: FRAME.DATA, stream: 3, payload: Buffer.alloc(1) });
    expect(aborted).toEqual([2, 3]);
    expect(link.frames.at(-1)).toEqual({ type: FRAME.RESET, stream: 3, payload: Buffer.alloc(0) });

    mux.open(4, () => {});
    mux.refuse(4, 2);
    expect(link.frames.at(-1)).toEqual({
      type: FRAME.REFUSED,
      stream: 4,
      payload: Buffer.from([2]),
    });
    expect(mux.size).toBe(0);
    const late = await pair();
    expect(mux.attach(2, late.near)).toBe(false);
  });

  it("paces DATA to the relay by its bucket", async () => {
    let open = false;
    let asked = 0;
    const { link, mux } = setup({
      take: () => open,
      waitMs: () => {
        asked += 1;
        return 10;
      },
    });
    const { far } = await opened(mux, 1);
    far.write(Buffer.alloc(1000));
    await until(() => asked > 0);
    expect(data(link.frames)).toHaveLength(0);
    open = true;
    await until(() => bytes(data(link.frames, 1)) === 1000);
  });

  it("paces the relay's bytes to the site by their own bucket, holding their credit back", async () => {
    let allowance = 0;
    const toSite: TokenBucket = {
      take(n) {
        if (allowance < n) return false;
        allowance -= n;
        return true;
      },
      waitMs: () => 5,
    };
    const { link, mux } = setup(UNLIMITED, toSite);
    const { far } = await opened(mux, 1);
    let received = 0;
    far.on("data", (chunk: Buffer) => {
      received += chunk.length;
    });
    const windows = () =>
      link.frames
        .filter((frame) => frame.type === FRAME.WINDOW)
        .reduce((sum, frame) => sum + frame.payload.readUInt32BE(0), 0);
    // The first window too: nothing reaches the site, and no credit goes back, before the bucket allows.
    for (let i = 0; i < 4; i += 1) {
      mux.receive({ type: FRAME.DATA, stream: 1, payload: Buffer.alloc(MAX_PAYLOAD, i) });
    }
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(received).toBe(0);
    expect(windows()).toBe(0);
    // Two frames' worth: two frames written, and their credit given back.
    allowance = 2 * MAX_PAYLOAD;
    await until(() => received === 2 * MAX_PAYLOAD);
    await until(() => windows() === 2 * MAX_PAYLOAD);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(received).toBe(2 * MAX_PAYLOAD);
    expect(windows()).toBe(2 * MAX_PAYLOAD);
    // The relay's CLOSE waits behind the held bytes, which still arrive whole.
    mux.receive({ type: FRAME.CLOSE, stream: 1, payload: Buffer.alloc(0) });
    const ended = once(far, "end");
    allowance = 2 * MAX_PAYLOAD;
    await ended;
    expect(received).toBe(4 * MAX_PAYLOAD);
  });

  it("holds what a bot uploads to the 8 Mbit/s bucket, round-robin across streams", async () => {
    let clock = 0;
    const bucket = createTokenBucket(UPLOAD_BYTES_PER_SECOND, UPLOAD_BURST_BYTES, () => clock);
    // The second's burst is already spent.
    expect(bucket.take(UPLOAD_BURST_BYTES)).toBe(true);
    const { mux } = setup(UNLIMITED, bucket);
    const sites = await Promise.all([1, 2].map((id) => opened(mux, id)));
    const received = [0, 0];
    sites.forEach(({ far }, i) => {
      far.on("data", (chunk: Buffer) => {
        received[i] = (received[i] ?? 0) + chunk.length;
      });
    });
    for (const id of [1, 2]) {
      for (let i = 0; i < 2; i += 1) {
        mux.receive({ type: FRAME.DATA, stream: id, payload: Buffer.alloc(MAX_PAYLOAD) });
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(received).toEqual([0, 0]);
    // 33 ms at 1 MB/s is two frames: one for each stream, not two for the first.
    clock += 33;
    await until(() => received[0] === MAX_PAYLOAD && received[1] === MAX_PAYLOAD);
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(received).toEqual([MAX_PAYLOAD, MAX_PAYLOAD]);
    clock += 33;
    await until(() => received[0] === 2 * MAX_PAYLOAD && received[1] === 2 * MAX_PAYLOAD);
  });

  it("ends every stream with the link", async () => {
    const { mux } = setup();
    const { far } = await opened(mux, 1);
    let aborted = false;
    mux.open(2, () => {
      aborted = true;
    });
    const ended = once(far.resume(), "end");
    mux.destroy();
    await ended;
    expect(aborted).toBe(true);
    expect(mux.size).toBe(0);
    mux.open(3, () => {});
    expect(mux.size).toBe(0);
  });
});
