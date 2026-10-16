import type { ComputerFrameMeta } from "@hush/contracts";
import { COMPUTER_FRAME_MAX_BYTES } from "@hush/contracts";
import { fireEvent, render } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { renderWithProps } from "../test-solid";
import type {
  ComputerFrame,
  ComputerStreamOptions,
  ComputerSurface,
  DecodedFrame,
} from "./computer-stream";
import {
  ComputerStreamError,
  computerFrameWidth,
  createComputerStream,
  createMultipartParser,
  FRAME_HELD_DEADLINE_MS,
  FRAME_INTERVAL_MS,
  FRAME_REQUEST_TIMEOUT_MS,
  FRAME_UNCHANGED_MIN_MS,
  FRAME_WAIT_MS,
  multipartBoundary,
  openComputerStream,
  RECONNECT_MIN_MS,
  STALL_MS,
} from "./computer-stream";

const BOUNDARY = "hushframe";
const STREAM_TYPE = `multipart/x-mixed-replace; boundary=${BOUNDARY}`;
const encoder = new TextEncoder();

function join(...chunks: Uint8Array[]): Uint8Array {
  const joined = new Uint8Array(chunks.reduce((size, chunk) => size + chunk.length, 0));
  let offset = 0;
  for (const chunk of chunks) {
    joined.set(chunk, offset);
    offset += chunk.length;
  }
  return joined;
}

/** One part in the control server's framing: headers, payload, line end. */
function part(
  payload: number[],
  {
    length = true,
    type = "image/jpeg",
    screen = "",
  }: { length?: boolean; type?: string; screen?: string } = {},
): Uint8Array {
  const headers = [
    `Content-Type: ${type}`,
    ...(length ? [`Content-Length: ${payload.length}`] : []),
    ...(screen ? [`X-Screen-Size: ${screen}`] : []),
  ];
  return join(
    encoder.encode(`--${BOUNDARY}\r\n${headers.join("\r\n")}\r\n\r\n`),
    Uint8Array.from(payload),
    encoder.encode("\r\n"),
  );
}

const close = () => encoder.encode(`--${BOUNDARY}--\r\n`);
const payloads = (frames: ComputerFrame[]) => frames.map((frame) => [...frame.bytes]);

// Payloads carry line ends and dashes, so a scan must not end them early.
const FIRST = [0xff, 0xd8, 0x0d, 0x0a, 0x2d, 0x2d, 0x00, 0xd9];
const SECOND = [0x89, 0x50, 0x4e, 0x47];
const THIRD = [0x2d];

test("a part with Content-Length completes the moment its last byte lands", () => {
  const parser = createMultipartParser(BOUNDARY);
  const first = part(FIRST);
  expect(parser.push(first.subarray(0, first.length - 3))).toEqual([]);
  // No next boundary needed: the declared length ends the frame.
  expect(parser.push(first.subarray(first.length - 3))).toEqual([
    { bytes: Uint8Array.from(FIRST), type: "image/jpeg" },
  ]);
});

test("frames come out the same however the bytes are split, with or without Content-Length", () => {
  for (const length of [true, false]) {
    const stream = join(
      encoder.encode("preamble\r\n"),
      part(FIRST, { length }),
      part(SECOND, { length, type: "image/png" }),
      part(THIRD, { length }),
      close(),
    );
    const expected = [FIRST, SECOND, THIRD];

    const whole = createMultipartParser(BOUNDARY).push(stream);
    expect(payloads(whole)).toEqual(expected);
    expect(whole.map((frame) => frame.type)).toEqual(["image/jpeg", "image/png", "image/jpeg"]);

    const byteParser = createMultipartParser(BOUNDARY);
    const byByte = [...stream].flatMap((byte) => byteParser.push(Uint8Array.of(byte)));
    expect(payloads(byByte)).toEqual(expected);

    for (let cut = 0; cut <= stream.length; cut += 1) {
      const parser = createMultipartParser(BOUNDARY);
      const frames = [
        ...parser.push(stream.subarray(0, cut)),
        ...parser.push(stream.subarray(cut)),
      ];
      expect(payloads(frames)).toEqual(expected);
    }
  }
});

test("without Content-Length a frame ends where the next boundary begins", () => {
  const parser = createMultipartParser(BOUNDARY);
  expect(parser.push(part(FIRST, { length: false }))).toEqual([]);
  expect(payloads(parser.push(encoder.encode(`--${BOUNDARY}`)))).toEqual([FIRST]);
});

test("Content-Length carries a payload that contains the boundary itself", () => {
  const tricky = [...encoder.encode(`\r\n--${BOUNDARY}\r\n\r\n`), 0x01];
  const parser = createMultipartParser(BOUNDARY);
  expect(payloads(parser.push(join(part(tricky), part(SECOND))))).toEqual([tricky, SECOND]);
});

test("malformed parts are skipped and the parser resyncs on the next boundary", () => {
  const badLength = join(
    encoder.encode(`--${BOUNDARY}\r\nContent-Type: image/jpeg\r\nContent-Length: abc\r\n\r\n`),
    Uint8Array.from(FIRST),
    encoder.encode("\r\n"),
  );
  const empty = part([]);
  const endlessHeaders = encoder.encode(`--${BOUNDARY}\r\nX-Junk: ${"a".repeat(9_000)}\r\n`);
  const stream = join(
    badLength,
    empty,
    encoder.encode("garbage between parts"),
    endlessHeaders,
    part(SECOND),
    close(),
    part(THIRD),
  );
  // A bad length falls back to the boundary scan; an empty part and an endless
  // header block yield nothing; anything after the close delimiter is ignored.
  for (const size of [stream.length, 1_024, 7]) {
    const parser = createMultipartParser(BOUNDARY);
    const frames: ComputerFrame[] = [];
    for (let offset = 0; offset < stream.length; offset += size) {
      frames.push(...parser.push(stream.subarray(offset, offset + size)));
    }
    expect(payloads(frames)).toEqual([FIRST, SECOND]);
  }
});

test("a scaled-down frame names the size of the screen it shows; a bad size is ignored", () => {
  const parser = createMultipartParser(BOUNDARY);
  const frames = parser.push(
    join(
      part(FIRST, { screen: "1920x1200" }),
      part(SECOND, { screen: "0x1200" }),
      part(THIRD, { screen: "99999x1" }),
      part(FIRST, { screen: "1920 x 1200" }),
      part(SECOND),
    ),
  );
  expect(frames.map((frame) => frame.screen)).toEqual([
    { width: 1920, height: 1200 },
    undefined,
    undefined,
    undefined,
    undefined,
  ]);
  expect(payloads(frames)).toEqual([FIRST, SECOND, THIRD, FIRST, SECOND]);
});

test("only a multipart content type has a boundary", () => {
  expect(multipartBoundary(STREAM_TYPE)).toBe(BOUNDARY);
  expect(multipartBoundary('multipart/x-mixed-replace; boundary="quoted frame"')).toBe(
    "quoted frame",
  );
  expect(multipartBoundary("application/json")).toBeNull();
  expect(multipartBoundary(null)).toBeNull();
});

type FakeConnection = {
  url: string;
  init: RequestInit | undefined;
  cancelled: boolean;
  send(payload: number[], screen?: string): void;
  end(): void;
};

/** A fetch whose stream bodies the test drives; queued statuses refuse requests first. */
function fakeServer() {
  const connections: FakeConnection[] = [];
  const refusals: number[] = [];
  const legacyFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const status = refusals.shift();
    if (status !== undefined) {
      return new Response(JSON.stringify({ error: "off" }), {
        status,
        headers: { "content-type": "application/json" },
      });
    }
    let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
    const connection: FakeConnection = {
      url: String(input),
      init,
      cancelled: false,
      send: (payload, screen) => controller?.enqueue(part(payload, { screen })),
      end: () => controller?.close(),
    };
    const body = new ReadableStream<Uint8Array>({
      start: (streamController) => {
        controller = streamController;
      },
      cancel: () => {
        connection.cancelled = true;
      },
    });
    connections.push(connection);
    return new Response(body, { headers: { "content-type": STREAM_TYPE } });
  });
  const fetchImpl: typeof fetch = (input, init) =>
    /\/frame(?:\?|$)/.test(String(input))
      ? Promise.resolve(new Response(null, { status: 501 }))
      : legacyFetch(input, init);
  return { fetchImpl, legacyFetch, connections, refusals };
}

/** Stands in for createImageBitmap and the 2D context, which jsdom lacks. */
function fakeDecoder() {
  const drawn: number[][] = [];
  const closed: number[][] = [];
  const decode = vi.fn(
    async (frame: ComputerFrame): Promise<DecodedFrame> => ({
      width: 1280,
      height: 800,
      drawTo: () => drawn.push([...frame.bytes]),
      close: () => closed.push([...frame.bytes]),
    }),
  );
  return { decode, drawn, closed };
}

/** The surface rides along with the stream options, as the panel's props carry it. */
type ScreenOptions = ComputerStreamOptions & { surface?: ComputerSurface };

function Screen(props: { botId: string; options: ScreenOptions }) {
  const { status, setCanvas, screen, refresh } = createComputerStream(
    () => ({ botId: props.botId, surface: props.options.surface ?? "own", enabled: true }),
    props.options,
  );
  const size = () => (screen() ? `${screen()?.width}x${screen()?.height}` : undefined);
  return <canvas ref={setCanvas} data-status={status()} data-screen={size()} onClick={refresh} />;
}

/** Mounts a screen whose bot or options a test can change with `setProps`. */
const show = (props: { botId: string; options: ScreenOptions }) => renderWithProps(Screen, props);

const canvasOf = () => document.querySelector("canvas") as HTMLCanvasElement;
const statusOf = () => canvasOf().getAttribute("data-status");
const screenOf = () => canvasOf().getAttribute("data-screen");

/** Lets the stream reader, the decode and Solid's updates run. */
async function settle() {
  for (let turn = 0; turn < 30; turn += 1) await Promise.resolve();
}

async function advance(ms: number) {
  vi.advanceTimersByTime(ms);
  await settle();
}

function setVisibility(state: DocumentVisibilityState) {
  Object.defineProperty(document, "visibilityState", { value: state, configurable: true });
  document.dispatchEvent(new Event("visibilitychange"));
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  // The own property shadowed the prototype accessor; dropping it restores jsdom's.
  Reflect.deleteProperty(document, "visibilityState");
});

test("the stream is a same-origin, uncached fetch that resolves when its body ends", async () => {
  const server = fakeServer();
  const frames: ComputerFrame[] = [];
  const controller = new AbortController();
  const done = openComputerStream({
    url: "/computers/test-bot/stream",
    signal: controller.signal,
    onFrame: (frame) => frames.push(frame),
    fetchImpl: server.fetchImpl,
  });
  await settle();
  const [connection] = server.connections;
  expect(connection?.url).toBe("/computers/test-bot/stream");
  expect(connection?.init).toMatchObject({
    credentials: "include",
    cache: "no-store",
    signal: controller.signal,
  });
  connection?.send(FIRST);
  connection?.end();
  await expect(done).resolves.toBeUndefined();
  expect(payloads(frames)).toEqual([FIRST]);

  server.refusals.push(404);
  const refused = openComputerStream({
    url: "/computers/test-bot/stream",
    signal: controller.signal,
    onFrame: () => {},
    fetchImpl: server.fetchImpl,
  });
  await expect(refused).rejects.toBeInstanceOf(ComputerStreamError);
  await expect(refused).rejects.toMatchObject({ status: 404 });

  // Aborting cancels the body, which closes the connection.
  const open = openComputerStream({
    url: "/computers/test-bot/stream",
    signal: controller.signal,
    onFrame: () => {},
    fetchImpl: server.fetchImpl,
  });
  await settle();
  controller.abort();
  await expect(open).resolves.toBeUndefined();
  expect(server.connections.at(-1)?.cancelled).toBe(true);
});

test("the first frame makes the screen live, drawn at its own size and then closed", async () => {
  const server = fakeServer();
  const decoder = fakeDecoder();
  show({ botId: "test-bot", options: { ...server, ...decoder } });
  await settle();

  expect(statusOf()).toBe("connecting");
  expect(server.legacyFetch).toHaveBeenCalledOnce();
  expect(server.connections[0]?.url).toBe("/computers/test-bot/stream");
  // A canvas with no frame is blank, not the default 300x150 box.
  expect([canvasOf().width, canvasOf().height]).toEqual([0, 0]);

  server.connections[0]?.send(FIRST);
  await settle();
  expect(statusOf()).toBe("live");
  expect([canvasOf().width, canvasOf().height]).toEqual([1280, 800]);
  expect(decoder.drawn).toEqual([FIRST]);
  expect(decoder.closed).toEqual([FIRST]);
});

test("a scaled-down frame is drawn at its own size and names the screen it shows, for pointer input", async () => {
  const server = fakeServer();
  const decoder = fakeDecoder();
  show({ botId: "test-bot", options: { ...server, ...decoder } });
  await settle();

  // The bitmap is 1280x800; the screen it shows is 1920x1200.
  server.connections[0]?.send(FIRST, "1920x1200");
  await settle();
  expect([canvasOf().width, canvasOf().height]).toEqual([1280, 800]);
  expect(screenOf()).toBe("1920x1200");
  expect(decoder.drawn).toEqual([FIRST]);

  // A frame that names no screen is its own size, as from an older server.
  server.connections[0]?.send(SECOND);
  await settle();
  expect([canvasOf().width, canvasOf().height]).toEqual([1280, 800]);
  expect(screenOf()).toBe("1280x800");
});

test("a stalled stream reconnects; frames keep it alive", async () => {
  const server = fakeServer();
  show({ botId: "test-bot", options: { ...server, ...fakeDecoder() } });
  await settle();
  server.connections[0]?.send(FIRST);
  await settle();

  // Each frame rearms the watchdog.
  await advance(STALL_MS - 1_000);
  server.connections[0]?.send(SECOND);
  await settle();
  await advance(STALL_MS - 1);
  expect(statusOf()).toBe("live");
  expect(server.connections[0]?.cancelled).toBe(false);

  await advance(1);
  expect(statusOf()).toBe("reconnecting");
  expect(server.connections[0]?.cancelled).toBe(true);
  expect(server.legacyFetch).toHaveBeenCalledOnce();
  await advance(RECONNECT_MIN_MS);
  expect(server.legacyFetch).toHaveBeenCalledTimes(2);
  server.connections[1]?.send(THIRD);
  await settle();
  expect(statusOf()).toBe("live");
});

test("a frame request has a bounded capture deadline, not the legacy keepalive deadline", async () => {
  const fetchImpl = vi.fn(() => new Promise<Response>(() => {}));
  show({ botId: "test-bot", options: { fetchImpl, ...fakeDecoder() } });
  await advance(STALL_MS);
  expect(fetchImpl).toHaveBeenCalledOnce();
  await advance(FRAME_REQUEST_TIMEOUT_MS - STALL_MS);
  // Nothing was drawn yet, so it is still connecting rather than reconnecting.
  expect(statusOf()).toBe("connecting");
  await advance(RECONNECT_MIN_MS);
  expect(fetchImpl).toHaveBeenCalledTimes(2);
});

test("an ended stream reconnects after the first backoff", async () => {
  const server = fakeServer();
  show({ botId: "test-bot", options: { ...server, ...fakeDecoder() } });
  await settle();
  server.connections[0]?.send(FIRST);
  await settle();
  server.connections[0]?.end();
  await settle();

  expect(statusOf()).toBe("reconnecting");
  await advance(RECONNECT_MIN_MS - 1);
  expect(server.legacyFetch).toHaveBeenCalledOnce();
  await advance(1);
  expect(server.legacyFetch).toHaveBeenCalledTimes(2);
});

test("a refused stream asks for a status re-check once per streak and keeps backing off", async () => {
  const server = fakeServer();
  const onScreenError = vi.fn();
  server.refusals.push(404, 404, 409);
  show({
    botId: "test-bot",
    options: { ...server, ...fakeDecoder(), onScreenError },
  });
  await settle();
  expect(statusOf()).toBe("offline");
  expect(onScreenError).toHaveBeenCalledOnce();

  // Each retry waits twice as long; the streak notifies only once.
  await advance(RECONNECT_MIN_MS);
  expect(server.legacyFetch).toHaveBeenCalledTimes(2);
  await advance(RECONNECT_MIN_MS * 2 - 1);
  expect(server.legacyFetch).toHaveBeenCalledTimes(2);
  await advance(1);
  expect(server.legacyFetch).toHaveBeenCalledTimes(3);
  expect(onScreenError).toHaveBeenCalledOnce();
  await advance(RECONNECT_MIN_MS * 4);
  expect(server.legacyFetch).toHaveBeenCalledTimes(4);

  // A frame ends the streak: the next refusal notifies again, after the first delay.
  server.connections[0]?.send(FIRST);
  await settle();
  expect(statusOf()).toBe("live");
  server.refusals.push(404);
  server.connections[0]?.end();
  await settle();
  expect(statusOf()).toBe("reconnecting");
  await advance(RECONNECT_MIN_MS);
  expect(statusOf()).toBe("offline");
  expect(onScreenError).toHaveBeenCalledTimes(2);
});

test("unmounting aborts the stream, and an answer that lands later is cancelled at once", async () => {
  const server = fakeServer();
  const view = show({ botId: "test-bot", options: { ...server, ...fakeDecoder() } });
  await settle();
  view.unmount();
  await settle();
  expect(server.connections[0]?.cancelled).toBe(true);
  await advance(RECONNECT_MIN_MS * 20);
  expect(server.legacyFetch).toHaveBeenCalledOnce();

  let answer: ((response: Response) => void) | undefined;
  const cancel = vi.fn();
  const late = show({
    botId: "test-bot",
    options: {
      fetchImpl: () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
      ...fakeDecoder(),
    },
  });
  await settle();
  late.unmount();
  answer?.(
    new Response(new ReadableStream<Uint8Array>({ cancel }), {
      headers: { "content-type": STREAM_TYPE },
    }),
  );
  await settle();
  expect(cancel).toHaveBeenCalledOnce();
});

test("a hidden tab pauses the legacy stream and resumes without reporting a failure", async () => {
  const server = fakeServer();
  const fetchImpl = vi.fn(server.fetchImpl);
  show({ botId: "test-bot", options: { fetchImpl, ...fakeDecoder() } });
  await settle();
  server.connections[0]?.send(FIRST);
  await settle();

  setVisibility("hidden");
  await settle();
  expect(statusOf()).toBe("paused");
  expect(server.connections[0]?.cancelled).toBe(true);
  await advance(STALL_MS * 2);
  expect(server.legacyFetch).toHaveBeenCalledOnce();

  setVisibility("visible");
  await settle();
  expect(statusOf()).toBe("live");
  expect(server.legacyFetch).toHaveBeenCalledTimes(2);
  // A visibility pause does not re-probe a known legacy transport.
  expect(fetchImpl).toHaveBeenCalledTimes(3);
  // The same bot's last frame stays on the canvas until the next one.
  expect(canvasOf().width).toBe(1280);
});

test("a bot change aborts the old stream and starts the new bot on a blank canvas", async () => {
  const server = fakeServer();
  const options = { ...server, ...fakeDecoder() };
  const view = show({ botId: "bot-a", options });
  await settle();
  server.connections[0]?.send(FIRST);
  await settle();
  expect(canvasOf().width).toBe(1280);
  const canvas = canvasOf();

  view.setProps({ botId: "bot-b", options });
  await settle();
  expect(server.connections[0]?.cancelled).toBe(true);
  expect(server.connections[1]?.url).toBe("/computers/bot-b/stream");
  expect(canvasOf()).toBe(canvas);
  expect([canvas.width, canvas.height]).toEqual([0, 0]);
  expect(statusOf()).toBe("connecting");
});

test("only the latest frame is decoded while a decode runs, and every bitmap is closed", async () => {
  const server = fakeServer();
  const drawn: number[][] = [];
  const closed: number[][] = [];
  const finish: (() => void)[] = [];
  const decode = vi.fn(
    (frame: ComputerFrame) =>
      new Promise<DecodedFrame>((resolve) => {
        finish.push(() =>
          resolve({
            width: 1280,
            height: 800,
            drawTo: () => drawn.push([...frame.bytes]),
            close: () => closed.push([...frame.bytes]),
          }),
        );
      }),
  );
  const view = show({ botId: "test-bot", options: { ...server, decode } });
  await settle();

  for (const payload of [[1], [2], [3], [4]]) server.connections[0]?.send(payload);
  await settle();
  expect(decode).toHaveBeenCalledOnce();
  finish[0]?.();
  await settle();
  // Frames 2 and 3 were replaced while frame 1 decoded.
  expect(decode).toHaveBeenCalledTimes(2);
  expect([...(decode.mock.calls[1]?.[0].bytes ?? [])]).toEqual([4]);
  finish[1]?.();
  await settle();
  expect(drawn).toEqual([[1], [4]]);
  expect(closed).toEqual([[1], [4]]);

  // A frame still decoding at unmount is closed, never drawn.
  server.connections[0]?.send([5]);
  await settle();
  view.unmount();
  finish[2]?.();
  await settle();
  expect(drawn).toEqual([[1], [4]]);
  expect(closed).toEqual([[1], [4], [5]]);
});

test("an undecodable frame is skipped and the next one goes live", async () => {
  const server = fakeServer();
  const decoder = fakeDecoder();
  decoder.decode.mockRejectedValueOnce(new Error("Offline test failure"));
  show({ botId: "test-bot", options: { ...server, ...decoder } });
  await settle();
  server.connections[0]?.send(FIRST);
  await settle();
  expect(statusOf()).toBe("connecting");
  server.connections[0]?.send(SECOND);
  await settle();
  expect(statusOf()).toBe("live");
  expect(decoder.drawn).toEqual([SECOND]);
});

type FrameRequest = {
  url: URL;
  init: RequestInit | undefined;
  answer(response: Response): void;
};

/** Every response is explicit: no automatic producer can build a queue of frames. */
function frameServer() {
  const requests: FrameRequest[] = [];
  const fetchImpl = vi.fn(
    (input: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((answer) => {
        requests.push({ url: new URL(String(input), "http://localhost"), init, answer });
      }),
  );
  return { requests, fetchImpl };
}

const fullMeta = (revision = "first"): ComputerFrameMeta => ({
  revision,
  width: 640,
  height: 400,
  screen: { width: 1280, height: 800 },
});

function frameResponse(meta: unknown, bytes = Uint8Array.of(1), type = "image/jpeg") {
  return new Response(bytes, {
    headers: { "content-type": type, "x-hush-frame": JSON.stringify(meta) },
  });
}

function decodedFrame(width = 640, height = 400) {
  return { width, height, drawTo: vi.fn(), close: vi.fn() };
}

function frameDecoder() {
  const images: ReturnType<typeof decodedFrame>[] = [];
  const decode = vi.fn(async () => {
    const image = decodedFrame();
    images.push(image);
    return image;
  });
  return { decode, images };
}

test("capture widths follow the pane in four bounded tiers", () => {
  expect(
    [0, 390, 640, 641, 960, 961, 1440, 1800, 1801, 4000].map((width) => computerFrameWidth(width)),
  ).toEqual([640, 640, 640, 960, 960, 1440, 1440, 1440, 1920, 1920]);
  // A docked pane on a retina laptop stays at 1440; only a view a 1440 frame
  // would stretch by a quarter gets the screen's own width.
  expect(
    [300, 390, 480, 640, 721, 900, 901, 1200].map((width) => computerFrameWidth(width, 2)),
  ).toEqual([640, 960, 960, 1440, 1440, 1440, 1920, 1920]);
  // An API from before the 1920 tier caps every view at 1440.
  expect(computerFrameWidth(4000, 1, 1440)).toBe(1440);
});

test("frame requests wait for both the response and paint before acknowledging a revision", async () => {
  const server = frameServer();
  const image = decodedFrame();
  let finishDecode: ((image: DecodedFrame) => void) | undefined;
  const decode = vi.fn(
    () =>
      new Promise<DecodedFrame>((resolve) => {
        finishDecode = resolve;
      }),
  );
  show({
    botId: "opaque/bot",
    options: { ...server, decode, surface: "local" },
  });
  await settle();
  const request = server.requests[0];
  expect(request?.url.pathname).toBe("/computers/opaque%2Fbot/frame");
  expect(request?.url.searchParams.toString()).toBe("maxWidth=640&waitMs=10000&surface=local");
  expect(request?.init).toMatchObject({ credentials: "include", cache: "no-store" });
  await advance(1000);
  expect(server.fetchImpl).toHaveBeenCalledOnce();
  request?.answer(frameResponse(fullMeta()));
  await settle();
  expect(decode).toHaveBeenCalledOnce();
  await advance(1000);
  expect(server.fetchImpl).toHaveBeenCalledOnce();
  expect(statusOf()).toBe("connecting");
  finishDecode?.(image);
  await settle();
  expect(image.drawTo).toHaveBeenCalledWith(canvasOf());
  expect(image.close).toHaveBeenCalledOnce();
  expect([canvasOf().width, canvasOf().height]).toEqual([640, 400]);
  expect(screenOf()).toBe("1280x800");
  expect(statusOf()).toBe("live");
  await advance(0);
  expect(server.requests[1]?.url.searchParams.get("after")).toBe("first");
});

test("a delta paints just its native-coordinate region and advances the next request's base", async () => {
  const server = frameServer();
  const full = decodedFrame();
  const patch = decodedFrame(100, 50);
  const decode = vi.fn().mockResolvedValueOnce(full).mockResolvedValueOnce(patch);
  show({ botId: "test-bot", options: { ...server, decode } });
  server.requests[0]?.answer(frameResponse(fullMeta()));
  await settle();
  await advance(FRAME_INTERVAL_MS - 1);
  expect(server.fetchImpl).toHaveBeenCalledOnce();
  await advance(1);
  server.requests[1]?.answer(
    frameResponse(
      {
        ...fullMeta("second"),
        patch: { base: "first", x: 10, y: 20, width: 100, height: 50 },
      },
      Uint8Array.of(2),
      "image/png",
    ),
  );
  await settle();
  expect(patch.drawTo).toHaveBeenCalledWith(canvasOf(), {
    x: 10,
    y: 20,
    width: 100,
    height: 50,
  });
  expect(full.close).toHaveBeenCalledOnce();
  expect(patch.close).toHaveBeenCalledOnce();
  expect([canvasOf().width, canvasOf().height]).toEqual([640, 400]);
  await advance(FRAME_INTERVAL_MS);
  expect(server.requests[2]?.url.searchParams.get("after")).toBe("second");
});

test.each([
  ["wrong base", { patch: { base: "missing", x: 10, y: 20, width: 100, height: 50 } }],
  ["out of bounds", { patch: { base: "first", x: 600, y: 20, width: 100, height: 50 } }],
  [
    "encoded dimensions changed",
    { width: 639, patch: { base: "first", x: 10, y: 20, width: 100, height: 50 } },
  ],
  [
    "native dimensions changed",
    {
      screen: { width: 1400, height: 800 },
      patch: { base: "first", x: 10, y: 20, width: 100, height: 50 },
    },
  ],
])(
  "a delta with %s never decodes or paints and requests a full replacement",
  async (_name, invalid) => {
    const server = frameServer();
    const decoder = frameDecoder();
    show({ botId: "test-bot", options: { ...server, ...decoder } });
    server.requests[0]?.answer(frameResponse(fullMeta()));
    await settle();
    await advance(FRAME_INTERVAL_MS);
    server.requests[1]?.answer(frameResponse({ ...fullMeta("second"), ...invalid }));
    await settle();
    expect(decoder.decode).toHaveBeenCalledOnce();
    expect(statusOf()).toBe("reconnecting");
    await advance(FRAME_UNCHANGED_MIN_MS);
    expect(server.requests[2]?.url.searchParams.has("after")).toBe(false);
    server.requests[2]?.answer(frameResponse(fullMeta("replacement")));
    await settle();
    expect(statusOf()).toBe("live");
    await advance(FRAME_INTERVAL_MS);
    expect(server.requests[3]?.url.searchParams.get("after")).toBe("replacement");
  },
);

test("a patch cannot establish the first frame, even if it has valid bounds", async () => {
  const server = frameServer();
  const decoder = frameDecoder();
  show({ botId: "test-bot", options: { ...server, ...decoder } });
  server.requests[0]?.answer(
    frameResponse({
      ...fullMeta(),
      patch: { base: "unknown", x: 0, y: 0, width: 100, height: 50 },
    }),
  );
  await settle();
  expect(decoder.decode).not.toHaveBeenCalled();
  expect([canvasOf().width, canvasOf().height]).toEqual([0, 0]);
  await advance(FRAME_UNCHANGED_MIN_MS);
  expect(server.requests[1]?.url.searchParams.has("after")).toBe(false);
});

test.each(["full", "patch"])(
  "a %s bitmap must have its declared encoded dimensions",
  async (kind) => {
    const server = frameServer();
    const wrong = decodedFrame(101, 50);
    const decode = vi.fn().mockResolvedValueOnce(decodedFrame()).mockResolvedValueOnce(wrong);
    show({ botId: "test-bot", options: { ...server, decode } });
    server.requests[0]?.answer(frameResponse(fullMeta()));
    await settle();
    await advance(FRAME_INTERVAL_MS);
    const meta =
      kind === "patch"
        ? {
            ...fullMeta("second"),
            patch: { base: "first", x: 10, y: 20, width: 100, height: 50 },
          }
        : fullMeta("second");
    server.requests[1]?.answer(frameResponse(meta));
    await settle();
    expect(wrong.drawTo).not.toHaveBeenCalled();
    expect(wrong.close).toHaveBeenCalledOnce();
    await advance(FRAME_UNCHANGED_MIN_MS);
    expect(server.requests[2]?.url.searchParams.has("after")).toBe(false);
  },
);

test("a server can replace an expired delta base with a complete frame", async () => {
  const server = frameServer();
  const decoder = frameDecoder();
  show({ botId: "test-bot", options: { ...server, ...decoder } });
  server.requests[0]?.answer(frameResponse(fullMeta()));
  await settle();
  await advance(FRAME_INTERVAL_MS);
  server.requests[1]?.answer(frameResponse(fullMeta("replacement")));
  await settle();
  expect(decoder.images[1]?.drawTo).toHaveBeenCalledWith(canvasOf());
  await advance(FRAME_INTERVAL_MS);
  expect(server.requests[2]?.url.searchParams.get("after")).toBe("replacement");
});

test("unchanged frames retain the acknowledgment and back off to at most 250ms", async () => {
  const server = frameServer();
  show({ botId: "test-bot", options: { ...server, ...frameDecoder() } });
  server.requests[0]?.answer(frameResponse(fullMeta()));
  await settle();
  await advance(FRAME_INTERVAL_MS);
  let index = 1;
  for (const delay of [100, 150, 225, 250, 250]) {
    expect(server.requests[index]?.url.searchParams.get("after")).toBe("first");
    server.requests[index]?.answer(new Response(null, { status: 204 }));
    await settle();
    await advance(delay - 1);
    expect(server.requests).toHaveLength(index + 1);
    await advance(1);
    index += 1;
    expect(server.requests).toHaveLength(index + 1);
  }
  expect(statusOf()).toBe("live");
});

test("accepted input wakes an idle frame request immediately and resets idle pacing", async () => {
  const server = frameServer();
  show({ botId: "test-bot", options: { ...server, ...frameDecoder() } });
  server.requests[0]?.answer(frameResponse(fullMeta()));
  await settle();
  await advance(FRAME_INTERVAL_MS);
  for (let index = 1; index <= 3; index += 1) {
    server.requests[index]?.answer(new Response(null, { status: 204 }));
    await settle();
    await advance([100, 150, 225][index - 1] ?? 0);
  }
  server.requests[4]?.answer(new Response(null, { status: 204 }));
  await settle();
  expect(server.requests).toHaveLength(5);
  fireEvent.click(canvasOf());
  expect(server.requests).toHaveLength(6);
  expect(server.requests[5]?.url.searchParams.get("after")).toBe("first");
  server.requests[5]?.answer(new Response(null, { status: 204 }));
  await settle();
  await advance(FRAME_UNCHANGED_MIN_MS - 1);
  expect(server.requests).toHaveLength(6);
  await advance(1);
  expect(server.requests).toHaveLength(7);
});

test("repeated wake signals during fetch and decode coalesce into one following request", async () => {
  const server = frameServer();
  const image = decodedFrame();
  let finish: ((image: DecodedFrame) => void) | undefined;
  const decode = vi.fn(
    () =>
      new Promise<DecodedFrame>((resolve) => {
        finish = resolve;
      }),
  );
  show({ botId: "test-bot", options: { ...server, decode } });
  for (let count = 0; count < 10; count += 1) fireEvent.click(canvasOf());
  expect(server.requests).toHaveLength(1);
  server.requests[0]?.answer(frameResponse(fullMeta()));
  await settle();
  for (let count = 0; count < 10; count += 1) fireEvent.click(canvasOf());
  expect(server.requests).toHaveLength(1);
  finish?.(image);
  await settle();
  expect(image.drawTo).toHaveBeenCalledOnce();
  await advance(0);
  expect(server.requests).toHaveLength(2);
  expect(server.requests[1]?.url.searchParams.get("after")).toBe("first");
  await advance(1000);
  expect(server.requests).toHaveLength(2);
});

test("hiding the pane cancels an unfinished body but resumes the painted revision", async () => {
  const server = frameServer();
  const decoder = frameDecoder();
  const cancel = vi.fn();
  show({ botId: "test-bot", options: { ...server, ...decoder } });
  server.requests[0]?.answer(frameResponse(fullMeta()));
  await settle();
  await advance(FRAME_INTERVAL_MS);
  server.requests[1]?.answer(
    new Response(new ReadableStream<Uint8Array>({ cancel }), {
      headers: { "content-type": "image/jpeg", "x-hush-frame": JSON.stringify(fullMeta("second")) },
    }),
  );
  await settle();
  setVisibility("hidden");
  await settle();
  expect(server.requests[1]?.init?.signal?.aborted).toBe(true);
  expect(cancel).toHaveBeenCalledOnce();
  expect(statusOf()).toBe("paused");
  await advance(FRAME_REQUEST_TIMEOUT_MS * 2);
  expect(server.requests).toHaveLength(2);
  expect(statusOf()).toBe("paused");
  setVisibility("visible");
  await settle();
  expect(server.requests[2]?.url.searchParams.get("after")).toBe("first");
  expect(statusOf()).toBe("live");
  server.requests[2]?.answer(new Response(null, { status: 204 }));
  await settle();
  expect(statusOf()).toBe("live");
  expect(decoder.decode).toHaveBeenCalledOnce();
  expect([canvasOf().width, canvasOf().height]).toEqual([640, 400]);
  await advance(FRAME_UNCHANGED_MIN_MS);
  expect(server.requests[3]?.url.searchParams.get("after")).toBe("first");
});

test("a late background decode never paints or acknowledges an unpainted revision", async () => {
  const server = frameServer();
  const first = decodedFrame();
  const late = decodedFrame();
  const patch = decodedFrame(100, 50);
  let finish: ((image: DecodedFrame) => void) | undefined;
  const decode = vi
    .fn()
    .mockResolvedValueOnce(first)
    .mockImplementationOnce(
      () =>
        new Promise<DecodedFrame>((resolve) => {
          finish = resolve;
        }),
    )
    .mockResolvedValueOnce(patch);
  show({ botId: "test-bot", options: { ...server, decode } });
  server.requests[0]?.answer(frameResponse(fullMeta()));
  await settle();
  await advance(FRAME_INTERVAL_MS);
  server.requests[1]?.answer(frameResponse(fullMeta("unpainted")));
  await settle();
  setVisibility("hidden");
  await settle();
  finish?.(late);
  await settle();
  expect(late.drawTo).not.toHaveBeenCalled();
  expect(late.close).toHaveBeenCalledOnce();
  await advance(FRAME_REQUEST_TIMEOUT_MS * 2);
  expect(server.requests).toHaveLength(2);
  setVisibility("visible");
  await settle();
  expect(server.requests[2]?.url.searchParams.get("after")).toBe("first");
  server.requests[2]?.answer(
    frameResponse(
      {
        ...fullMeta("resumed"),
        patch: { base: "first", x: 10, y: 20, width: 100, height: 50 },
      },
      Uint8Array.of(2),
      "image/png",
    ),
  );
  await settle();
  expect(patch.drawTo).toHaveBeenCalledWith(canvasOf(), {
    x: 10,
    y: 20,
    width: 100,
    height: 50,
  });
  await advance(FRAME_INTERVAL_MS);
  expect(server.requests[3]?.url.searchParams.get("after")).toBe("resumed");
});

test("a failed resume is still a real failure and reconnects with a full frame", async () => {
  const server = frameServer();
  show({ botId: "test-bot", options: { ...server, ...frameDecoder() } });
  server.requests[0]?.answer(frameResponse(fullMeta()));
  await settle();
  setVisibility("hidden");
  await settle();
  setVisibility("visible");
  await settle();
  expect(server.requests[1]?.url.searchParams.get("after")).toBe("first");
  server.requests[1]?.answer(new Response(null, { status: 500 }));
  await settle();
  expect(statusOf()).toBe("reconnecting");
  await advance(RECONNECT_MIN_MS);
  expect(server.requests[2]?.url.searchParams.has("after")).toBe(false);
  server.requests[2]?.answer(frameResponse(fullMeta("recovered")));
  await settle();
  expect(statusOf()).toBe("live");
});

test.each(["bot", "surface"])(
  "a hidden %s change immediately blanks the old screen and never reuses its revision",
  async (change) => {
    const server = frameServer();
    const decoder = frameDecoder();
    const view = show({ botId: "bot-a", options: { ...server, ...decoder } });
    server.requests[0]?.answer(frameResponse(fullMeta()));
    await settle();
    await advance(FRAME_INTERVAL_MS);
    setVisibility("hidden");
    await settle();
    view.setProps({
      botId: change === "bot" ? "bot-b" : "bot-a",
      options: { ...server, ...decoder, surface: change === "surface" ? "local" : "own" },
    });
    await settle();
    expect([canvasOf().width, canvasOf().height]).toEqual([0, 0]);
    expect(server.requests[1]?.init?.signal?.aborted).toBe(true);
    const cancel = vi.fn();
    server.requests[1]?.answer(new Response(new ReadableStream<Uint8Array>({ cancel })));
    await settle();
    expect(cancel).toHaveBeenCalledOnce();
    await advance(FRAME_REQUEST_TIMEOUT_MS * 2);
    expect(server.requests).toHaveLength(2);
    setVisibility("visible");
    await settle();
    expect(statusOf()).toBe("connecting");
    expect(server.requests[2]?.url.searchParams.has("after")).toBe(false);
    expect(server.requests[2]?.url.pathname).toBe(
      `/computers/${change === "bot" ? "bot-b" : "bot-a"}/frame`,
    );
    expect(server.requests[2]?.url.searchParams.get("surface")).toBe(
      change === "surface" ? "local" : null,
    );
    expect(decoder.decode).toHaveBeenCalledOnce();
  },
);

test("replacing the canvas aborts the old capture and requires a new full frame", async () => {
  const server = frameServer();
  const decoder = frameDecoder();
  let replaceCanvas: ((canvas: HTMLCanvasElement) => void) | undefined;
  render(() => {
    const stream = createComputerStream(
      () => ({ botId: "test-bot", surface: "own", enabled: true }),
      { ...server, ...decoder },
    );
    replaceCanvas = stream.setCanvas;
    return <canvas ref={stream.setCanvas} />;
  });
  server.requests[0]?.answer(frameResponse(fullMeta()));
  await settle();
  await advance(FRAME_INTERVAL_MS);
  const replacement = document.createElement("canvas");
  canvasOf().replaceWith(replacement);
  replaceCanvas?.(replacement);
  await settle();
  expect(server.requests[1]?.init?.signal?.aborted).toBe(true);
  expect([replacement.width, replacement.height]).toEqual([0, 0]);
  expect(server.requests[2]?.url.searchParams.has("after")).toBe(false);
  server.requests[1]?.answer(frameResponse(fullMeta("late")));
  await settle();
  expect(decoder.decode).toHaveBeenCalledOnce();
});

test("an initially hidden viewer does no work and a disposed pause never resumes", async () => {
  setVisibility("hidden");
  const server = frameServer();
  const view = show({ botId: "test-bot", options: { ...server, ...frameDecoder() } });
  await advance(FRAME_REQUEST_TIMEOUT_MS * 2);
  expect(server.requests).toHaveLength(0);
  expect(statusOf()).toBe("paused");
  expect([canvasOf().width, canvasOf().height]).toEqual([0, 0]);
  setVisibility("visible");
  await settle();
  expect(server.requests).toHaveLength(1);
  expect(server.requests[0]?.url.searchParams.has("after")).toBe(false);
  setVisibility("hidden");
  await settle();
  view.unmount();
  setVisibility("visible");
  await advance(FRAME_REQUEST_TIMEOUT_MS * 2);
  expect(server.requests).toHaveLength(1);
  expect(server.requests[0]?.init?.signal?.aborted).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
});

test.each(["bot", "surface"])(
  "a %s change prevents a late decode from painting",
  async (change) => {
    const server = frameServer();
    const image = decodedFrame();
    let finish: ((image: DecodedFrame) => void) | undefined;
    const decode = vi.fn(
      () =>
        new Promise<DecodedFrame>((resolve) => {
          finish = resolve;
        }),
    );
    const view = show({ botId: "bot-a", options: { ...server, decode } });
    server.requests[0]?.answer(frameResponse(fullMeta()));
    await settle();
    view.setProps({
      botId: change === "bot" ? "bot-b" : "bot-a",
      options: { ...server, decode, surface: change === "surface" ? "local" : "own" },
    });
    await settle();
    finish?.(image);
    await settle();
    expect(server.requests[0]?.init?.signal?.aborted).toBe(true);
    expect(image.drawTo).not.toHaveBeenCalled();
    expect(image.close).toHaveBeenCalledOnce();
    expect(server.requests[1]?.url.searchParams.has("after")).toBe(false);
    expect(server.requests[1]?.url.pathname).toBe(
      `/computers/${change === "bot" ? "bot-b" : "bot-a"}/frame`,
    );
    expect(server.requests[1]?.url.searchParams.get("surface")).toBe(
      change === "surface" ? "local" : null,
    );
    expect([canvasOf().width, canvasOf().height]).toEqual([0, 0]);
  },
);

test("pane resize restarts only on a capture tier change and discards the old response", async () => {
  const server = frameServer();
  const decoder = frameDecoder();
  let width = 390;
  let resize: (() => void) | undefined;
  const disconnect = vi.fn();
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    () => ({ width }) as DOMRect,
  );
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        resize = callback;
      }
      observe() {}
      disconnect = disconnect;
    },
  );
  const view = show({ botId: "test-bot", options: { ...server, ...decoder } });
  server.requests[0]?.answer(frameResponse(fullMeta()));
  await settle();
  await advance(FRAME_INTERVAL_MS);
  width = 600;
  resize?.();
  expect(server.requests).toHaveLength(2);
  width = 800;
  resize?.();
  expect(server.requests[1]?.init?.signal?.aborted).toBe(true);
  expect(server.requests[2]?.url.searchParams.toString()).toBe("maxWidth=960&waitMs=10000");
  const cancel = vi.fn();
  server.requests[1]?.answer(new Response(new ReadableStream<Uint8Array>({ cancel })));
  await settle();
  expect(cancel).toHaveBeenCalledOnce();
  expect(decoder.decode).toHaveBeenCalledOnce();
  width = 1600;
  resize?.();
  expect(server.requests[3]?.url.searchParams.toString()).toBe("maxWidth=1440&waitMs=10000");
  width = 2000;
  resize?.();
  expect(server.requests[4]?.url.searchParams.toString()).toBe("maxWidth=1920&waitMs=10000");
  view.unmount();
  expect(disconnect).toHaveBeenCalledOnce();
});

test("moving between pixel densities refreshes the capture tier even when CSS width stays fixed", async () => {
  const server = frameServer();
  vi.stubGlobal("devicePixelRatio", 2);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
    width: 640,
  } as DOMRect);
  show({ botId: "test-bot", options: { ...server, ...frameDecoder() } });
  expect(server.requests[0]?.url.searchParams.get("maxWidth")).toBe("1440");
  server.requests[0]?.answer(frameResponse(fullMeta()));
  await settle();
  vi.stubGlobal("devicePixelRatio", 1);
  window.dispatchEvent(new Event("resize"));
  expect(server.requests[1]?.url.searchParams.toString()).toBe("maxWidth=640&waitMs=10000");
});

test("a stalled frame request aborts and reconnects without the old revision", async () => {
  const server = frameServer();
  show({ botId: "test-bot", options: { ...server, ...frameDecoder() } });
  server.requests[0]?.answer(frameResponse(fullMeta()));
  await settle();
  await advance(FRAME_INTERVAL_MS);
  await advance(FRAME_REQUEST_TIMEOUT_MS);
  expect(server.requests[1]?.init?.signal?.aborted).toBe(true);
  expect(statusOf()).toBe("reconnecting");
  await advance(RECONNECT_MIN_MS);
  expect(server.requests[2]?.url.searchParams.has("after")).toBe(false);
});

test.each([404, 409, 500])(
  "a %i frame response retries the frame endpoint without silently switching transports",
  async (status) => {
    const server = frameServer();
    const onScreenError = vi.fn();
    show({
      botId: "test-bot",
      options: { ...server, ...frameDecoder(), onScreenError },
    });
    server.requests[0]?.answer(new Response(null, { status }));
    await settle();
    expect(statusOf()).toBe(status === 500 ? "connecting" : "offline");
    expect(onScreenError).toHaveBeenCalledTimes(status === 500 ? 0 : 1);
    await advance(RECONNECT_MIN_MS);
    expect(server.requests[1]?.url.pathname).toBe("/computers/test-bot/frame");
  },
);

test("a 501 falls back, then a restarted desktop can upgrade the same viewer to frames", async () => {
  const server = frameServer();
  show({
    botId: "test-bot",
    options: { ...server, ...frameDecoder(), surface: "local" },
  });
  server.requests[0]?.answer(new Response(null, { status: 501 }));
  await settle();
  expect(server.requests[1]?.url.pathname).toBe("/computers/test-bot/stream");
  expect(server.requests[1]?.url.searchParams.toString()).toBe("surface=local");
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  server.requests[1]?.answer(
    new Response(
      new ReadableStream<Uint8Array>({
        start(value) {
          controller = value;
        },
      }),
      { headers: { "content-type": STREAM_TYPE } },
    ),
  );
  await settle();
  controller?.enqueue(part(FIRST));
  await settle();
  expect(statusOf()).toBe("live");
  controller?.close();
  await settle();
  await advance(RECONNECT_MIN_MS);
  expect(server.requests[2]?.url.pathname).toBe("/computers/test-bot/frame");
  expect(server.requests[2]?.url.searchParams.get("surface")).toBe("local");
  expect(server.requests[2]?.url.searchParams.has("after")).toBe(false);
  server.requests[2]?.answer(frameResponse(fullMeta("upgraded")));
  await settle();
  expect(statusOf()).toBe("live");
  await advance(FRAME_INTERVAL_MS);
  expect(server.requests[3]?.url.searchParams.get("after")).toBe("upgraded");
});

test.each([
  ["bad revision", { ...fullMeta(), revision: "unsafe value" }, "image/jpeg"],
  ["oversized capture", { ...fullMeta(), width: 960 }, "image/jpeg"],
  ["unsupported encoding", fullMeta(), "text/html"],
])("%s is rejected before image decoding", async (_name, meta, type) => {
  const server = frameServer();
  const decoder = frameDecoder();
  show({ botId: "test-bot", options: { ...server, ...decoder } });
  server.requests[0]?.answer(frameResponse(meta, Uint8Array.of(1), type));
  await settle();
  expect(decoder.decode).not.toHaveBeenCalled();
  await advance(FRAME_UNCHANGED_MIN_MS);
  expect(server.requests[1]?.url.searchParams.has("after")).toBe(false);
});

test.each(["declared", "actual"])(
  "an oversized %s frame body is cancelled before decoding",
  async (kind) => {
    const server = frameServer();
    const decoder = frameDecoder();
    const cancel = vi.fn();
    show({ botId: "test-bot", options: { ...server, ...decoder } });
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        if (kind === "actual") controller.enqueue(new Uint8Array(COMPUTER_FRAME_MAX_BYTES + 1));
      },
      cancel,
    });
    server.requests[0]?.answer(
      new Response(body, {
        headers: {
          "content-type": "image/jpeg",
          "x-hush-frame": JSON.stringify(fullMeta()),
          ...(kind === "declared"
            ? { "content-length": String(COMPUTER_FRAME_MAX_BYTES + 1) }
            : {}),
        },
      }),
    );
    await settle();
    expect(decoder.decode).not.toHaveBeenCalled();
    expect(cancel).toHaveBeenCalledOnce();
    await advance(FRAME_UNCHANGED_MIN_MS);
    expect(server.requests[1]?.url.searchParams.has("after")).toBe(false);
  },
);

test("a failed paint is never acknowledged", async () => {
  const server = frameServer();
  const image = decodedFrame();
  image.drawTo.mockImplementation(() => {
    throw new Error("Offline paint failure");
  });
  const decode = vi.fn().mockResolvedValue(image);
  show({ botId: "test-bot", options: { ...server, decode } });
  server.requests[0]?.answer(frameResponse(fullMeta()));
  await settle();
  expect(image.close).toHaveBeenCalledOnce();
  expect(statusOf()).toBe("connecting");
  await advance(RECONNECT_MIN_MS);
  expect(server.requests[1]?.url.searchParams.has("after")).toBe(false);
});

test("a held request the computer answered unchanged is asked again at once", async () => {
  const server = frameServer();
  show({ botId: "test-bot", options: { ...server, ...frameDecoder() } });
  expect(server.requests[0]?.url.searchParams.get("waitMs")).toBe(String(FRAME_WAIT_MS));
  server.requests[0]?.answer(frameResponse(fullMeta()));
  await settle();
  await advance(FRAME_INTERVAL_MS);
  for (let index = 1; index <= 3; index += 1) {
    expect(server.requests[index]?.url.searchParams.get("after")).toBe("first");
    server.requests[index]?.answer(
      new Response(null, { status: 204, headers: { "x-hush-frame-waited": "1" } }),
    );
    await settle();
    expect(server.requests).toHaveLength(index + 1);
    await advance(0);
    expect(server.requests).toHaveLength(index + 2);
  }
  expect(statusOf()).toBe("live");
  // A computer from before holds answers at once, without the header: pace as before.
  server.requests[4]?.answer(new Response(null, { status: 204 }));
  await settle();
  await advance(FRAME_UNCHANGED_MIN_MS - 1);
  expect(server.requests).toHaveLength(5);
  await advance(1);
  expect(server.requests).toHaveLength(6);
});

test("a held request gets the hold's deadline only once the computer has shown it holds", async () => {
  const server = frameServer();
  show({ botId: "test-bot", options: { ...server, ...frameDecoder() } });
  server.requests[0]?.answer(frameResponse(fullMeta()));
  await settle();
  await advance(FRAME_INTERVAL_MS);
  // No hold seen yet: the capture's own deadline.
  await advance(FRAME_REQUEST_TIMEOUT_MS - 1);
  expect(server.requests[1]?.init?.signal?.aborted).toBe(false);
  server.requests[1]?.answer(
    new Response(null, { status: 204, headers: { "x-hush-frame-waited": "1" } }),
  );
  await settle();
  await advance(0);
  await advance(FRAME_HELD_DEADLINE_MS - 1);
  expect(server.requests[2]?.init?.signal?.aborted).toBe(false);
  await advance(1);
  expect(server.requests[2]?.init?.signal?.aborted).toBe(true);
  expect(FRAME_HELD_DEADLINE_MS).toBeLessThan(FRAME_REQUEST_TIMEOUT_MS);
});

test("the screen has no size until a frame shows it, then names the desktop for pointer input", async () => {
  const server = frameServer();
  show({ botId: "test-bot", options: { ...server, ...frameDecoder() } });
  expect(screenOf()).toBeNull();
  server.requests[0]?.answer(frameResponse(fullMeta()));
  await settle();
  expect([canvasOf().width, canvasOf().height]).toEqual([640, 400]);
  expect(screenOf()).toBe("1280x800");
});

test("an API from before the 1920 tier refuses it once; the viewer then asks for 1440", async () => {
  const server = frameServer();
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
    width: 2000,
  } as DOMRect);
  show({ botId: "test-bot", options: { ...server, ...frameDecoder() } });
  expect(server.requests[0]?.url.searchParams.toString()).toBe("maxWidth=1920&waitMs=10000");
  server.requests[0]?.answer(new Response(null, { status: 400 }));
  await settle();
  await advance(0);
  expect(server.requests).toHaveLength(2);
  expect(server.requests[1]?.url.searchParams.toString()).toBe("maxWidth=1440&waitMs=10000");
  expect(statusOf()).toBe("connecting");
  server.requests[1]?.answer(frameResponse(fullMeta()));
  await settle();
  expect(statusOf()).toBe("live");
  await advance(FRAME_INTERVAL_MS);
  expect(server.requests[2]?.url.searchParams.get("maxWidth")).toBe("1440");
  // A pane resize keeps the cap.
  window.dispatchEvent(new Event("resize"));
  expect(server.requests).toHaveLength(3);
  // A refusal at 1440 is a real failure, reported and retried with backoff.
  server.requests[2]?.answer(new Response(null, { status: 400 }));
  await settle();
  expect(statusOf()).toBe("reconnecting");
  await advance(RECONNECT_MIN_MS);
  expect(server.requests).toHaveLength(4);
  expect(server.requests[3]?.url.searchParams.get("maxWidth")).toBe("1440");
});
