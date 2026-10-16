import type { BootProgress, ComputerControl, ComputerState } from "@hush/contracts";
import { BOT_CONTROL } from "@hush/contracts";
import { ORPCError } from "@orpc/client";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { createSignal, mergeProps, untrack } from "solid-js";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ComputerResizeHandle, ComputerSidePanel } from "./ComputerPanel";
import type { ComputerPointer } from "./lib/chat-state";
import { HOVER_INTERVAL_MS } from "./lib/computer-input";
import { COMPUTER_SHARE_DEFAULT } from "./lib/computer-share";
import { FRAME_INTERVAL_MS, RECONNECT_MIN_MS } from "./lib/computer-stream";
import { Keyed } from "./lib/solid";
import { renderWithProps } from "./test-solid";

const OWNER_CONTROL: ComputerControl = { holder: "owner", request: null };

function handlers() {
  return {
    onClose: vi.fn(),
    onStart: vi.fn(),
    onStop: vi.fn(),
    onInput: vi.fn(async () => {}),
    onTakeOver: vi.fn(async () => {}),
    onReturnControl: vi.fn(async () => {}),
    onPlans: vi.fn(),
  };
}

type HarnessProps = {
  state?: ComputerState | null;
  progress?: BootProgress | null;
  open?: boolean;
  runActive?: boolean;
  control?: ComputerControl;
  pointer?: ComputerPointer | null;
  locked?: boolean;
  callbacks: ReturnType<typeof handlers>;
};

/** Stands in for Home: the control state follows the handoff calls like the server would. */
function Harness(rawProps: HarnessProps) {
  const props = mergeProps(
    {
      state: "running" as ComputerState | null,
      progress: null,
      open: true,
      runActive: false,
      control: BOT_CONTROL,
      pointer: null,
      locked: false,
    },
    rawProps,
  );
  // The initial control only; from then on the handoffs drive it.
  const [control, setControl] = createSignal(untrack(() => props.control));
  return (
    <ComputerSidePanel
      botId="test-bot"
      botName="Archive"
      state={props.state}
      progress={props.progress}
      control={control()}
      pointer={props.pointer}
      open={props.open}
      locked={props.locked}
      runActive={props.runActive}
      {...props.callbacks}
      onTakeOver={async () => {
        await props.callbacks.onTakeOver();
        setControl(OWNER_CONTROL);
      }}
      onReturnControl={async () => {
        await props.callbacks.onReturnControl();
        setControl(BOT_CONTROL);
      }}
    />
  );
}

/** The bar's sentence; its bot name is a nested element, which text queries skip. */
const barText = (root: ParentNode = document) =>
  root.querySelector(".computer-bar-text")?.textContent ?? null;

const STREAM_TYPE = "multipart/x-mixed-replace; boundary=hushframe";
const encoder = new TextEncoder();

/** One part in the control server's framing. */
function part(payload: number[]): Uint8Array {
  const head = encoder.encode(
    `--hushframe\r\nContent-Type: image/jpeg\r\nContent-Length: ${payload.length}\r\n\r\n`,
  );
  const bytes = new Uint8Array(head.length + payload.length + 2);
  bytes.set(head);
  bytes.set(payload, head.length);
  bytes.set(encoder.encode("\r\n"), head.length + payload.length);
  return bytes;
}

type ScreenConnection = { url: string; cancelled: boolean; send(): void; end(): void };

/**
 * The screen's network and pixels: fetch answers with a stream the test
 * drives (or a queued refusal), and jsdom gets the bitmap decoder and 2D
 * context it lacks. Every frame decodes to a 1280x800 desktop.
 */
function stubScreen() {
  const connections: ScreenConnection[] = [];
  const refusals: number[] = [];
  const fetch = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
    const status = refusals.shift();
    if (status !== undefined) return new Response(null, { status });
    let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
    const connection: ScreenConnection = {
      url: String(input),
      cancelled: false,
      send: () => controller?.enqueue(part([0xff, 0xd8, 0xff, 0xd9])),
      end: () => controller?.close(),
    };
    connections.push(connection);
    const body = new ReadableStream<Uint8Array>({
      start: (streamController) => {
        controller = streamController;
      },
      cancel: () => {
        connection.cancelled = true;
      },
    });
    return new Response(body, { headers: { "content-type": STREAM_TYPE } });
  });
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) =>
    /\/frame(?:\?|$)/.test(String(input))
      ? Promise.resolve(new Response(null, { status: 501 }))
      : fetch(input, init),
  );
  vi.stubGlobal(
    "createImageBitmap",
    vi.fn(async () => ({ width: 1280, height: 800, close: vi.fn() })),
  );
  const drawImage = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
    () => ({ drawImage }) as unknown as RenderingContext,
  );
  return { fetch, connections, refusals, drawImage };
}

let stream: ReturnType<typeof stubScreen>;

/** Lets the stream reader, the decode and Solid's updates run. */
async function settle() {
  for (let turn = 0; turn < 30; turn += 1) await Promise.resolve();
}

async function advance(ms: number) {
  vi.advanceTimersByTime(ms);
  await settle();
}

/** Sends a frame on the latest connection and lets it draw. */
async function sendFrame() {
  await settle();
  stream.connections.at(-1)?.send();
  await settle();
}

const canvas = () => screen.getByRole<HTMLCanvasElement>("img", { name: "Computer screen" });
const pill = () => screen.getByRole("status");

function layOut(element: HTMLElement) {
  // jsdom lays nothing out: give the canvas a rendered box.
  element.getBoundingClientRect = () => ({ left: 0, top: 0, width: 320, height: 200 }) as DOMRect;
}

beforeEach(() => {
  stream = stubScreen();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test("an unavailable computer remains discoverable without offering fake start or control actions", () => {
  const callbacks = handlers();
  render(() => <Harness state="unavailable" callbacks={callbacks} />);

  expect(screen.getByText("No computer connected")).toBeTruthy();
  expect(screen.queryByText("This workspace has no computer provider.")).toBeNull();
  expect(screen.queryByRole("button", { name: "Start" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Take over" })).toBeNull();
  expect(screen.queryByRole("img", { name: "Computer screen" })).toBeNull();
  expect(callbacks.onStart).not.toHaveBeenCalled();
  expect(callbacks.onInput).not.toHaveBeenCalled();
});

test("an opening's refusal reads as the plan's; a retry's failure as retryable", async () => {
  const callbacks = handlers();
  callbacks.onStart
    .mockRejectedValueOnce(
      new ORPCError("SUBSCRIPTION_REQUIRED", { status: 402, data: { reason: "no_subscription" } }),
    )
    .mockRejectedValueOnce(new Error("Offline start failure"));
  render(() => <Harness state="off" callbacks={callbacks} />);

  // The opening consumed the 402.
  await settle();
  expect(callbacks.onStart).toHaveBeenCalledOnce();
  expect(screen.getByRole("alert").textContent).toBe("Subscribe to start the computer.See plans");

  fireEvent.click(screen.getByRole("button", { name: "Start" }));
  await settle();
  expect(callbacks.onStart).toHaveBeenCalledTimes(2);
  expect(screen.queryByText("Subscribe to start the computer.")).toBeNull();
  expect(screen.getByRole("alert").textContent).toBe("Couldn’t start the computer. Try again.");
});

test("an opening's pending start is visible and cannot be submitted again before it settles", async () => {
  const callbacks = handlers();
  let finish: () => void = () => {};
  callbacks.onStart.mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  const { setProps } = renderWithProps(Harness, { state: "off", open: false, callbacks });
  expect(callbacks.onStart).not.toHaveBeenCalled();
  setProps({ open: true });
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Starting…" }).disabled).toBe(true);
  expect(callbacks.onStart).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole("button", { name: "Starting…" }));
  expect(callbacks.onStart).toHaveBeenCalledOnce();
  finish();
  await settle();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Start" }).disabled).toBe(false);
});

test("opening on an off or failed computer starts it once; later states never do", async () => {
  const callbacks = handlers();
  callbacks.onStart.mockRejectedValue(new Error("Offline start failure"));
  const { setProps } = renderWithProps<HarnessProps>(Harness, {
    state: null,
    open: false,
    callbacks,
  });
  setProps({ open: true });
  await settle();
  // An unknown state is not the opening's answer yet.
  expect(callbacks.onStart).not.toHaveBeenCalled();
  setProps({ state: "off" });
  await settle();
  expect(callbacks.onStart).toHaveBeenCalledOnce();
  expect(screen.getByRole("alert").textContent).toBe("Couldn’t start the computer. Try again.");
  setProps({ state: "error" });
  await settle();
  expect(callbacks.onStart).toHaveBeenCalledOnce();
  setProps({ state: "running" });
  await settle();
  // An idle stop, then a failure, with the pane left open.
  setProps({ state: "off" });
  await settle();
  expect(callbacks.onStart).toHaveBeenCalledOnce();
  setProps({ state: "error" });
  await settle();
  expect(callbacks.onStart).toHaveBeenCalledOnce();
  // Closing and reopening is a fresh opening.
  setProps({ open: false });
  setProps({ open: true });
  await settle();
  expect(callbacks.onStart).toHaveBeenCalledTimes(2);
});

test("a plan unlocking, or the local tab, never starts the computer", async () => {
  const callbacks = handlers();
  const { setProps } = renderWithProps(Harness, { state: "off", locked: true, callbacks });
  await settle();
  expect(callbacks.onStart).not.toHaveBeenCalled();
  setProps({ locked: false });
  await settle();
  expect(callbacks.onStart).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Start" }));
  expect(callbacks.onStart).toHaveBeenCalledOnce();
  cleanup();

  const local = handlers();
  render(() => (
    <ComputerSidePanel
      botId="test-bot"
      botName="Archive"
      surface="local"
      localAvailable
      localLabel="This device"
      state="off"
      control={BOT_CONTROL}
      pointer={null}
      open
      runActive={false}
      {...local}
    />
  ));
  await settle();
  expect(local.onStart).not.toHaveBeenCalled();
});

test.each(["off", "error"] as const)(
  "a locked %s computer cannot start and offers plans",
  async (state) => {
    const callbacks = handlers();
    render(() => <Harness state={state} locked callbacks={callbacks} />);
    const start = screen.getByRole<HTMLButtonElement>("button", { name: "Start" });
    expect(start.disabled).toBe(true);
    fireEvent.click(start);
    expect(callbacks.onStart).not.toHaveBeenCalled();
    expect(screen.getByText("Subscribe to start the computer.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "See plans" }));
    expect(callbacks.onPlans).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "Expand computer" }));
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Start" }).disabled).toBe(true);
  },
);

test("a locked running computer remains readable but cannot take over or receive input", async () => {
  const callbacks = handlers();
  render(() => <Harness locked callbacks={callbacks} />);
  await sendFrame();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Take over" }).disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Take over" }));
  fireEvent.keyDown(canvas(), { key: "a" });
  expect(callbacks.onTakeOver).not.toHaveBeenCalled();
  expect(callbacks.onInput).not.toHaveBeenCalled();
});

test("losing coverage still allows returning already-held computer control", async () => {
  const callbacks = handlers();
  render(() => <Harness locked control={OWNER_CONTROL} callbacks={callbacks} />);
  const release = screen.getByRole<HTMLButtonElement>("button", { name: "Return control" });
  expect(release.disabled).toBe(false);
  fireEvent.click(release);
  await settle();
  expect(callbacks.onReturnControl).toHaveBeenCalledOnce();
  expect(callbacks.onTakeOver).not.toHaveBeenCalled();
});

const BOOT_STEPS: BootProgress["steps"] = [
  { id: "reserve", weight: 2, expectedMs: 1_000 },
  { id: "boot", weight: 24, expectedMs: 18_000 },
  { id: "pull", weight: 50, expectedMs: 40_000 },
  { id: "start", weight: 18, expectedMs: 14_000 },
  { id: "verify", weight: 6, expectedMs: 4_000 },
];
const BOOT_STARTED_AT = "2026-01-01T00:00:00.000Z";
// Each report is a fresh object graph, as parsing a server event yields.
const bootAt = (active: number, stepStartedAt: string): BootProgress => ({
  steps: BOOT_STEPS.map((step) => ({ ...step })),
  active,
  stepStartedAt,
  startedAt: BOOT_STARTED_AT,
});
const bootSteps = () =>
  within(screen.getByRole("list"))
    .getAllByRole("listitem")
    .map((step) => step.textContent);

test("a starting computer shows its boot: the bar, the step and its timer, the steps checked off", async () => {
  vi.useFakeTimers();
  // The image pull began 23s into the boot; 20s later the bar is at 51%.
  vi.setSystemTime(Date.parse("2026-01-01T00:00:43.000Z"));
  const callbacks = handlers();
  const { setProps } = renderWithProps(Harness, {
    state: "starting",
    progress: bootAt(2, "2026-01-01T00:00:23.000Z"),
    callbacks,
  });

  expect(screen.getByText("Starting your computer")).toBeTruthy();
  expect(screen.getByText("Startup").closest("details")?.open).toBe(false);
  fireEvent.click(screen.getByText("Startup"));
  const bar = screen.getByRole("progressbar", { name: "Pulling computer image" });
  expect(bar.getAttribute("aria-valuemin")).toBe("0");
  expect(bar.getAttribute("aria-valuemax")).toBe("100");
  expect(bar.getAttribute("aria-valuenow")).toBe("51");
  expect(screen.getByText("0:43")).toBeTruthy();
  expect(bootSteps()).toEqual([
    "✓Reserving a machine",
    "✓Booting the machine",
    "•Pulling computer image",
    "○Starting desktop",
    "○Checking the connection",
  ]);
  expect(
    within(screen.getByRole("list"))
      .getAllByRole("listitem")
      .map((step) => step.getAttribute("aria-current")),
  ).toEqual([null, null, "step", null, null]);
  // Booting offers nothing to press and no screen yet.
  expect(screen.queryByRole("button", { name: "Start" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Take over" })).toBeNull();
  expect(screen.queryByRole("img", { name: "Computer screen" })).toBeNull();

  // The timer and the in-step easing tick every second.
  vi.advanceTimersByTime(1_000);
  expect(screen.getByText("0:44")).toBeTruthy();
  expect(bar.getAttribute("aria-valuenow")).toBe("52");

  // A report that would draw less for the same boot never moves the bar back.
  setProps({ progress: bootAt(1, "2026-01-01T00:00:44.000Z") });
  vi.advanceTimersByTime(1_000);
  expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("52");

  // The next step moves it on; an index past the list is held to its last step.
  // The step rows update in place: a fresh report never replaces the list items.
  const stepItems = within(screen.getByRole("list")).getAllByRole("listitem");
  setProps({ progress: bootAt(3, "2026-01-01T00:00:45.000Z") });
  expect(
    screen.getByRole("progressbar", { name: "Starting desktop" }).getAttribute("aria-valuenow"),
  ).toBe("76");
  expect(within(screen.getByRole("list")).getAllByRole("listitem")).toEqual(stepItems);
  expect(stepItems.map((step) => step.getAttribute("aria-current"))).toEqual([
    null,
    null,
    null,
    "step",
    null,
  ]);
  setProps({ progress: bootAt(99, "2026-01-01T00:00:45.000Z") });
  expect(screen.getByRole("progressbar", { name: "Checking the connection" })).toBeTruthy();
  expect(bootSteps().at(-1)).toBe("•Checking the connection");

  // Running replaces the boot with the screen.
  setProps({ state: "running", progress: null });
  expect(screen.queryByRole("progressbar")).toBeNull();
  expect(canvas()).toBeTruthy();
});

test("the boot timer never runs negative on a device clock behind the server", () => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.parse(BOOT_STARTED_AT) - 5_000);
  render(() => (
    <Harness state="starting" progress={bootAt(0, BOOT_STARTED_AT)} callbacks={handlers()} />
  ));
  fireEvent.click(screen.getByText("Startup"));
  expect(screen.getByText("0:00")).toBeTruthy();
  expect(
    screen.getByRole("progressbar", { name: "Reserving a machine" }).getAttribute("aria-valuenow"),
  ).toBe("0");
});

test("a provider that reports no steps gets a moving bar and the state word alone", () => {
  render(() => <Harness state="starting" callbacks={handlers()} />);
  fireEvent.click(screen.getByText("Startup"));
  const bar = screen.getByRole("progressbar", { name: "Starting…" });
  expect(bar.getAttribute("data-indeterminate")).toBe("true");
  expect(bar.hasAttribute("aria-valuenow")).toBe(false);
  expect(screen.queryByRole("list")).toBeNull();
  expect(screen.queryByText(/^\d+:\d\d$/)).toBeNull();
  expect(screen.queryByRole("button", { name: "Start" })).toBeNull();
});

test("normal and expanded screens keep only the toolbar and preserve the live canvas", async () => {
  const { container, setProps } = renderWithProps(ComputerSidePanel, {
    id: "test-computer-panel",
    botId: "test-bot",
    botName: "Archive",
    state: "running",
    control: BOT_CONTROL,
    pointer: null,
    open: true,
    runActive: false,
    ...handlers(),
  });
  await settle();
  const original = canvas();
  const header = container.querySelector<HTMLElement>(".computer-side-head");
  if (!header) throw new Error("Missing computer toolbar");
  expect(screen.getByRole("complementary", { name: "Computer" }).id).toBe("test-computer-panel");
  expect(within(header).getByRole("heading", { name: "Computer" })).toBeTruthy();
  expect(
    screen.getByRole("button", { name: "Take over" }).closest(".computer-controls"),
  ).toBeTruthy();
  expect(within(header).queryByText("Archive")).toBeNull();
  expect(screen.queryByText("Live screen")).toBeNull();
  expect(header.querySelector("img")).toBeNull();
  expect(screen.queryByText("Through your Mac")).toBeNull();
  expect(within(header).getByRole("button", { name: "Close computer" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Expand computer" }));
  expect(canvas()).toBe(original);
  expect(screen.queryByText("Live screen")).toBeNull();
  expect(screen.queryByRole("switch", { name: "Through your Mac" })).toBeNull();
  setProps({ control: OWNER_CONTROL });
  expect(canvas()).toBe(original);
  expect(screen.getByRole("button", { name: "Return control" })).toBeTruthy();
  expect(screen.getByText("Shift Esc")).toBeTruthy();
});

test("the local computer tabs support roving keyboard focus", async () => {
  function LocalHarness() {
    const [surface, setSurface] = createSignal<"own" | "local">("own");
    return (
      <ComputerSidePanel
        botId="test-bot"
        botName="Archive"
        surface={surface()}
        localAvailable
        localLabel="This device"
        onSurfaceChange={setSurface}
        state="off"
        control={BOT_CONTROL}
        pointer={null}
        open
        runActive={false}
        {...handlers()}
      />
    );
  }
  render(() => <LocalHarness />);
  const own = screen.getByRole("tab", { name: "Archive’s computer" });
  const local = screen.getByRole("tab", { name: "This device" });
  own.focus();
  fireEvent.keyDown(own, { key: "ArrowRight" });
  expect(local.getAttribute("aria-selected")).toBe("true");
  expect(local.tabIndex).toBe(0);
  expect(own.tabIndex).toBe(-1);
  expect(document.activeElement).toBe(local);
  fireEvent.keyDown(local, { key: "Home" });
  expect(own.getAttribute("aria-selected")).toBe("true");
  expect(document.activeElement).toBe(own);
});

test("no computer carries a shield: it marks private inference in the chat alone", () => {
  const { container } = render(() => <Harness callbacks={handlers()} />);
  fireEvent.click(screen.getByRole("button", { name: "Expand computer" }));
  expect(container.querySelector(".shield")).toBeNull();
  expect(screen.queryByRole("img", { name: /Confidential/ })).toBeNull();
});

test("the control bar names the holder, relays the bot's request, and waits on a handoff", async () => {
  const callbacks = handlers();
  let finishTakeOver: (() => void) | undefined;
  callbacks.onTakeOver.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finishTakeOver = resolve;
      }),
  );
  render(() => (
    <Harness
      control={{ holder: "bot", request: { reason: "Sign in to the mail account." } }}
      callbacks={callbacks}
    />
  ));

  expect(barText()).toBe("Archive needs you");
  expect(screen.getByText("Sign in to the mail account.")).toBeTruthy();
  expect(screen.getByRole("group", { name: "Desktop preview" })).toBeTruthy();
  const takeOver = screen.getByRole<HTMLButtonElement>("button", { name: "Take over" });
  fireEvent.click(takeOver);
  expect(callbacks.onTakeOver).toHaveBeenCalledOnce();
  expect(takeOver.disabled).toBe(true);
  // A second click while the request resolves must not fire another one.
  fireEvent.click(takeOver);
  expect(callbacks.onTakeOver).toHaveBeenCalledOnce();

  finishTakeOver?.();
  await settle();
  expect(barText()).toBe("You have control");
  expect(screen.queryByText("Sign in to the mail account.")).toBeNull();
  const returnControl = screen.getByRole<HTMLButtonElement>("button", { name: "Return control" });
  expect(returnControl.disabled).toBe(false);
  expect(returnControl.getAttribute("aria-keyshortcuts")).toBe("Shift+Escape");
  expect(screen.getByRole("application", { name: "Desktop" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Expand computer" })).toBeTruthy();

  fireEvent.click(returnControl);
  await waitFor(() => expect(barText()).toBe("Archive has control"));
  expect(callbacks.onReturnControl).toHaveBeenCalledOnce();
  expect(screen.getByRole("button", { name: "Take over" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Expand computer" })).toBeTruthy();

  // A refused handoff leaves the bar as the server last reported it.
  callbacks.onTakeOver.mockRejectedValueOnce(new Error("Offline test failure"));
  fireEvent.click(screen.getByRole("button", { name: "Take over" }));
  await waitFor(() =>
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Take over" }).disabled).toBe(
      false,
    ),
  );
  expect(barText()).toBe("Archive has control");
  expect(screen.getByRole("alert").textContent).toBe("Couldn’t confirm control. Try again.");
});

test("a human check is the site's ask: the bar says so and Take over still hands the bot the result", async () => {
  const callbacks = handlers();
  render(() => (
    <Harness
      control={{
        holder: "bot",
        request: { reason: "Verify you are human", kind: "human-check" },
      }}
      callbacks={callbacks}
    />
  ));

  expect(barText()).toBe("This site wants a human check");
  expect(screen.getByText("Verify you are human")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Take over" }));
  expect(callbacks.onTakeOver).toHaveBeenCalledOnce();
  await waitFor(() => expect(barText()).toBe("You have control"));
  // Handing back resumes the bot: the bar reads as before any request.
  fireEvent.click(screen.getByRole("button", { name: "Return control" }));
  await waitFor(() => expect(barText()).toBe("Archive has control"));
  expect(callbacks.onReturnControl).toHaveBeenCalledOnce();
});

test("inline expansion preserves one canvas and stream, restores focus, and respects owner control", async () => {
  const callbacks = handlers();
  render(() => <Harness callbacks={callbacks} />);
  await sendFrame();
  const originalCanvas = canvas();
  const pane = screen.getByRole("complementary", { name: "Computer" });
  expect(stream.fetch).toHaveBeenCalledOnce();

  fireEvent.click(screen.getByRole("button", { name: "Expand computer" }));
  expect(pane.getAttribute("data-expanded")).toBe("true");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Restore split view" }));
  expect(canvas()).toBe(originalCanvas);
  expect(screen.getAllByRole("img", { name: "Computer screen" })).toHaveLength(1);
  expect(barText(pane)).toBe("Archive has control");
  fireEvent.keyDown(document, { key: "Escape" });
  expect(pane.hasAttribute("data-expanded")).toBe(false);
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Expand computer" }));
  expect(canvas()).toBe(originalCanvas);

  fireEvent.click(screen.getByRole("button", { name: "Expand computer" }));
  fireEvent.click(screen.getByRole("button", { name: "Take over" }));
  const desktop = await screen.findByRole("application", { name: "Desktop" });
  // Focus moves in an effect after the desktop appears.
  await waitFor(() => expect(document.activeElement).toBe(desktop));
  expect(screen.getByRole("button", { name: "Restore split view" })).toBeTruthy();
  fireEvent.keyDown(desktop, { key: "Escape" });
  await waitFor(() =>
    expect(callbacks.onInput).toHaveBeenCalledWith([{ type: "key", keys: "Escape" }]),
  );
  expect(pane.getAttribute("data-expanded")).toBe("true");
  expect(canvas()).toBe(originalCanvas);

  // Shift+Escape hands the desktop back and lands focus on the unchanged control bar.
  fireEvent.keyDown(desktop, { key: "Escape", shiftKey: true });
  expect(callbacks.onReturnControl).toHaveBeenCalledOnce();
  await waitFor(() => expect(screen.queryByRole("button", { name: "Return control" })).toBeNull());
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Take over" }));
  expect(callbacks.onInput).toHaveBeenCalledOnce();
  fireEvent.keyDown(document, { key: "Escape" });
  expect(pane.hasAttribute("data-expanded")).toBe(false);
  await settle();
  expect(canvas()).toBe(originalCanvas);
  expect(stream.fetch).toHaveBeenCalledOnce();
  expect(stream.connections[0]?.cancelled).toBe(false);
  expect([canvas().width, canvas().height]).toEqual([1280, 800]);
});

test("controlled workspace expansion preserves focus and resets when closed or unavailable", async () => {
  const callbacks = handlers();
  const changed = vi.fn();
  function Controlled(rawProps: { open?: boolean; state?: ComputerState }) {
    const props = mergeProps({ open: true, state: "running" as ComputerState }, rawProps);
    const [expanded, setExpanded] = createSignal(false);
    return (
      <>
        <button type="button" onClick={() => setExpanded(true)}>
          Workspace computer view
        </button>
        <ComputerSidePanel
          botId="test-bot"
          botName="Archive"
          state={props.state}
          control={BOT_CONTROL}
          pointer={null}
          open={props.open}
          expanded={expanded()}
          onExpandedChange={(next) => {
            changed(next);
            setExpanded(next);
          }}
          runActive
          localAvailable
          {...callbacks}
        />
      </>
    );
  }
  const { setProps } = renderWithProps(Controlled, {});
  await sendFrame();
  const originalCanvas = canvas();
  const navigation = screen.getByRole("button", { name: "Workspace computer view" });
  navigation.focus();
  fireEvent.click(navigation);
  expect(document.activeElement).toBe(navigation);
  expect(canvas()).toBe(originalCanvas);
  expect(screen.getByRole("tablist", { name: "Computers" })).toBeTruthy();
  expect(
    screen.getByRole("complementary", { name: "Computer" }).getAttribute("data-expanded"),
  ).toBe("true");
  fireEvent.click(screen.getByRole("button", { name: "Stop" }));
  expect(callbacks.onStop).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole("button", { name: "Restore split view" }));
  expect(changed).toHaveBeenLastCalledWith(false);
  expect(canvas()).toBe(originalCanvas);
  await settle();
  expect(stream.fetch).toHaveBeenCalledOnce();

  fireEvent.click(screen.getByRole("button", { name: "Expand computer" }));
  expect(changed).toHaveBeenLastCalledWith(true);
  fireEvent.click(screen.getByRole("button", { name: "Close computer" }));
  expect(callbacks.onClose).toHaveBeenCalledOnce();
  expect(changed).toHaveBeenLastCalledWith(false);

  fireEvent.click(screen.getByRole("button", { name: "Expand computer" }));
  setProps({ open: false });
  expect(screen.queryByRole("complementary", { name: "Computer" })).toBeNull();
  expect(changed).toHaveBeenLastCalledWith(false);
  setProps({ open: undefined });
  expect(screen.getByRole("button", { name: "Expand computer" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Expand computer" }));
  setProps({ state: "unavailable" });
  expect(changed).toHaveBeenLastCalledWith(false);
  expect(screen.queryByRole("button", { name: "Restore split view" })).toBeNull();
});

test("the owner can resize the workspace without releasing control or restarting the screen", async () => {
  const callbacks = handlers();
  render(() => <Harness control={OWNER_CONTROL} callbacks={callbacks} />);
  await sendFrame();
  const originalCanvas = canvas();
  const desktop = screen.getByRole("application", { name: "Desktop" });
  fireEvent.click(screen.getByRole("button", { name: "Expand computer" }));
  expect(screen.getByRole("application", { name: "Desktop" })).toBe(desktop);
  fireEvent.click(screen.getByRole("button", { name: "Restore split view" }));
  expect(screen.getByRole("application", { name: "Desktop" })).toBe(desktop);
  expect(canvas()).toBe(originalCanvas);
  await settle();
  expect(stream.fetch).toHaveBeenCalledOnce();
  expect(callbacks.onReturnControl).not.toHaveBeenCalled();
  expect(callbacks.onInput).not.toHaveBeenCalled();
});

test("refused input hands the desktop back", async () => {
  const callbacks = handlers();
  callbacks.onInput.mockRejectedValueOnce(new ORPCError("CONFLICT"));
  render(() => <Harness control={OWNER_CONTROL} callbacks={callbacks} />);

  const desktop = screen.getByRole("application", { name: "Desktop" });
  fireEvent.keyDown(desktop, { key: "Enter" });
  await waitFor(() => expect(callbacks.onReturnControl).toHaveBeenCalledOnce());
  await waitFor(() => expect(screen.getByRole("button", { name: "Take over" })).toBeTruthy());
  expect(screen.queryByRole("application", { name: "Desktop" })).toBeNull();
});

test("a non-CONFLICT input failure drops the batch but keeps the owner in control", async () => {
  const callbacks = handlers();
  const onScreenError = vi.fn();
  callbacks.onInput
    .mockRejectedValueOnce(new ORPCError("INTERNAL_SERVER_ERROR"))
    .mockRejectedValueOnce(new Error("Offline test failure"));
  render(() => (
    <ComputerSidePanel
      botId="test-bot"
      botName="Archive"
      state="running"
      control={OWNER_CONTROL}
      pointer={null}
      open
      runActive={false}
      {...callbacks}
      onScreenError={onScreenError}
    />
  ));

  const desktop = screen.getByRole("application", { name: "Desktop" });
  fireEvent.keyDown(desktop, { key: "Enter" });
  await waitFor(() => expect(onScreenError).toHaveBeenCalledOnce());
  // A server hiccup and a network blip both keep the desktop with the owner.
  fireEvent.keyDown(desktop, { key: "a" });
  await waitFor(() => expect(onScreenError).toHaveBeenCalledTimes(2));
  expect(callbacks.onReturnControl).not.toHaveBeenCalled();
  expect(screen.getByRole("application", { name: "Desktop" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Return control" })).toBeTruthy();

  // The failed batch is gone: the next key sends only itself.
  fireEvent.keyDown(desktop, { key: "Tab" });
  await waitFor(() =>
    expect(callbacks.onInput).toHaveBeenLastCalledWith([{ type: "key", keys: "Tab" }]),
  );
});

test("the bot's reason stays visible while the owner holds the desktop", () => {
  const callbacks = handlers();
  render(() => (
    <Harness
      control={{ holder: "owner", request: { reason: "Enter the code from your phone." } }}
      callbacks={callbacks}
    />
  ));

  expect(barText()).toBe("You have control");
  expect(screen.getByText("Enter the code from your phone.")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Return control" })).toBeTruthy();
});

test("the live screen streams over fetch, asks for a status re-check when refused, and pauses while hidden", async () => {
  vi.useFakeTimers();
  const callbacks = handlers();
  const onScreenError = vi.fn();
  stream.refusals.push(404, 404);
  render(() => (
    <ComputerSidePanel
      botId="test-bot"
      botName="Archive"
      state="running"
      control={BOT_CONTROL}
      pointer={null}
      open
      runActive={false}
      {...callbacks}
      onScreenError={onScreenError}
    />
  ));
  await settle();
  expect(stream.fetch).toHaveBeenCalledExactlyOnceWith(
    "/computers/test-bot/stream",
    expect.objectContaining({ credentials: "include", cache: "no-store" }),
  );

  // One notice per failure streak; each retry waits longer.
  expect(onScreenError).toHaveBeenCalledOnce();
  await advance(RECONNECT_MIN_MS);
  expect(stream.fetch).toHaveBeenCalledTimes(2);
  expect(onScreenError).toHaveBeenCalledOnce();
  await advance(RECONNECT_MIN_MS * 2 - 1);
  expect(stream.fetch).toHaveBeenCalledTimes(2);
  await advance(1);
  expect(stream.fetch).toHaveBeenCalledTimes(3);
  await sendFrame();
  expect([canvas().width, canvas().height]).toEqual([1280, 800]);
  expect(stream.drawImage).toHaveBeenCalledOnce();

  // Background capture pauses without turning the healthy frame into a warning.
  Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
  try {
    fireEvent(document, new Event("visibilitychange"));
    await settle();
    expect(stream.connections[0]?.cancelled).toBe(true);
    await advance(RECONNECT_MIN_MS * 10);
    expect(stream.fetch).toHaveBeenCalledTimes(3);
    expect(pill().textContent).toBe("");
    expect(canvas().hasAttribute("data-dim")).toBe(false);
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    fireEvent(document, new Event("visibilitychange"));
    await settle();
    expect(stream.fetch).toHaveBeenCalledTimes(4);
    await advance(400);
    expect(pill().textContent).toBe("");
    expect(canvas().hasAttribute("data-dim")).toBe(false);
  } finally {
    // The own property shadowed the prototype accessor; dropping it restores jsdom's.
    Reflect.deleteProperty(document, "visibilityState");
  }
});

test("a connecting screen says so only after 300ms, and a fast first frame never shows it", async () => {
  vi.useFakeTimers();
  render(() => <Harness callbacks={handlers()} />);
  await advance(299);
  expect(pill().textContent).toBe("");
  await advance(1);
  expect(pill().textContent).toBe("Connecting…");
  expect(pill().getAttribute("aria-live")).toBe("polite");
  expect(canvas().hasAttribute("data-dim")).toBe(false);
  await sendFrame();
  expect(pill().textContent).toBe("");

  // A first frame inside the delay: the pill never says anything.
  cleanup();
  render(() => <Harness callbacks={handlers()} />);
  await advance(199);
  expect(pill().textContent).toBe("");
  await sendFrame();
  expect(pill().textContent).toBe("");
  await advance(1_000);
  expect(pill().textContent).toBe("");
});

test("an unknown state that resolves running keeps one pill and its clock", async () => {
  vi.useFakeTimers();
  const callbacks = handlers();
  const { setProps } = renderWithProps<HarnessProps>(Harness, { state: null, callbacks });
  await advance(400);
  const waiting = pill();
  expect(waiting.textContent).toBe("Connecting…");

  // The answer mounts no new screen: the same pill keeps saying it, at once.
  setProps({ state: "running" });
  await settle();
  expect(pill()).toBe(waiting);
  expect(pill().textContent).toBe("Connecting…");
  await sendFrame();
  expect(pill().textContent).toBe("");
});

test("an unknown state keeps the control bar's room so the screen never resizes", () => {
  const { container } = render(() => <Harness state={null} callbacks={handlers()} />);
  const spacer = container.querySelector<HTMLElement>(".computer-bar");
  expect(spacer?.getAttribute("data-placeholder")).toBe("true");
  expect(spacer?.getAttribute("aria-hidden")).toBe("true");
  expect(screen.queryByRole("button", { name: "Take over" })).toBeNull();
});

test("a screen hint connects the screen while the panel still waits for the state", async () => {
  render(() => (
    <ComputerSidePanel
      botId="test-bot"
      botName="Archive"
      state={null}
      screenHint
      control={BOT_CONTROL}
      pointer={null}
      open
      runActive={false}
      {...handlers()}
    />
  ));
  await settle();
  expect(canvas()).toBeTruthy();
  expect(stream.fetch).toHaveBeenCalledOnce();
  const aside = screen.getByRole("complementary", { name: "Computer" });
  expect(aside.querySelector(".computer-side-state")).toBeNull();
  const panel = within(aside);
  expect(panel.queryByText("Running")).toBeNull();
  expect(panel.queryByRole("button", { name: "Take over" })).toBeNull();
  const originalCanvas = canvas();
  fireEvent.click(panel.getByRole("button", { name: "Expand computer" }));
  expect(panel.getByRole("button", { name: "Restore split view" })).toBeTruthy();
  expect(canvas()).toBe(originalCanvas);
  expect(panel.queryByRole("button", { name: "Take over" })).toBeNull();
});

test("a dropped stream keeps this bot's last frame, dimmed, while it reconnects", async () => {
  vi.useFakeTimers();
  const { container } = render(() => (
    <Harness pointer={{ x: 640, y: 400, kind: "move", seq: 1 }} callbacks={handlers()} />
  ));
  const cursorOf = () => container.querySelector(".computer-cursor");
  layOut(canvas());
  await sendFrame();
  expect(cursorOf()).toBeTruthy();

  stream.connections[0]?.end();
  await settle();
  expect(pill().textContent).toBe("Reconnecting…");
  expect(canvas().getAttribute("data-dim")).toBe("true");
  expect(canvas().width).toBe(1280);
  // The bot's cursor shows only over a live frame.
  expect(cursorOf()).toBeNull();

  await advance(RECONNECT_MIN_MS);
  expect(stream.fetch).toHaveBeenCalledTimes(2);
  await sendFrame();
  expect(pill().textContent).toBe("");
  expect(canvas().hasAttribute("data-dim")).toBe(false);
  expect(cursorOf()).toBeTruthy();
});

test("the bot's cursor follows its actions over the live frame and hides under owner control", async () => {
  const callbacks = handlers();
  const move: ComputerPointer = { x: 640, y: 400, kind: "move", seq: 1 };
  const { container, setProps } = renderWithProps<HarnessProps>(Harness, {
    pointer: move,
    callbacks,
  });
  const cursorOf = () => container.querySelector<HTMLElement>(".computer-cursor");

  // Nothing is placed before the first frame gives the screen a size.
  layOut(canvas());
  await settle();
  expect(cursorOf()).toBeNull();
  await sendFrame();
  expect(cursorOf()?.style.transform).toBe("translate(160px, 100px)");
  expect(cursorOf()?.getAttribute("aria-hidden")).toBe("true");
  expect(cursorOf()?.getAttribute("data-kind")).toBe("move");
  expect(container.querySelector(".computer-cursor-ripple")).toBeNull();

  setProps({ pointer: { x: 1280, y: 0, kind: "click", seq: 2 } });
  expect(cursorOf()).toBeNull();
  setProps({ pointer: { x: 0, y: 799, kind: "click", seq: 3 } });
  expect(cursorOf()?.style.transform).toBe("translate(0px, 199.75px)");
  expect(container.querySelector(".computer-cursor-ripple")).toBeTruthy();
  setProps({ pointer: { x: 0, y: 799, kind: "type", seq: 4 } });
  expect(cursorOf()?.getAttribute("data-kind")).toBe("type");
  expect(container.querySelector(".computer-cursor-ripple")).toBeNull();

  setProps({ pointer: null });
  expect(cursorOf()).toBeNull();

  // The owner's own pointer is the cursor while they hold the desktop, and
  // their clicks land through the canvas's letterbox.
  cleanup();
  const owned = render(() => (
    <Harness pointer={move} control={OWNER_CONTROL} callbacks={callbacks} />
  )).container;
  const desktop = screen.getByRole("application", { name: "Desktop" });
  layOut(canvas());
  // No frame yet: the blank canvas maps no desktop pixel.
  fireEvent.mouseDown(desktop, { button: 0, clientX: 160, clientY: 100 });
  await sendFrame();
  expect(owned.querySelector(".computer-cursor")).toBeNull();
  fireEvent.mouseDown(desktop, { button: 0, clientX: 160, clientY: 100 });
  await waitFor(() => expect(callbacks.onInput).toHaveBeenCalledOnce());
  expect(callbacks.onInput).toHaveBeenCalledWith([
    { type: "click", x: 640, y: 400, button: "left" },
  ]);
});

test("a state not known yet reads Connecting, never Not connected", async () => {
  vi.useFakeTimers();
  const callbacks = handlers();
  render(() => <Harness state={null} callbacks={callbacks} />);

  expect(screen.getByRole("complementary", { name: "Computer" })).toBeTruthy();
  expect(screen.queryByText(/Not connected/)).toBeNull();
  expect(screen.queryByText("No computer connected")).toBeNull();
  expect(screen.queryByRole("img", { name: "Computer screen" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Start" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Take over" })).toBeNull();
  expect(stream.fetch).not.toHaveBeenCalled();

  // The screen's place waits with the same delayed pill.
  expect(pill().textContent).toBe("");
  await advance(300);
  expect(pill().textContent).toBe("Connecting…");
});

test("each bot's screen is a fresh canvas: a switch never shows the previous bot's frame", async () => {
  const callbacks = handlers();
  // Home keys the panel by bot id.
  const [botId, setBotId] = createSignal("bot-a");
  render(() => (
    <Keyed by={botId}>
      {(id) => (
        <ComputerSidePanel
          botId={id}
          botName="Archive"
          state="running"
          control={BOT_CONTROL}
          pointer={null}
          open
          runActive={false}
          {...callbacks}
        />
      )}
    </Keyed>
  ));
  await sendFrame();
  const first = canvas();
  expect(first.width).toBe(1280);

  setBotId("bot-b");
  await settle();
  const second = canvas();
  expect(second).not.toBe(first);
  expect([second.width, second.height]).toEqual([0, 0]);
  expect(stream.connections[0]?.cancelled).toBe(true);
  expect(stream.connections.map((connection) => connection.url)).toEqual([
    "/computers/bot-a/stream",
    "/computers/bot-b/stream",
  ]);
});

test("a closed panel renders nothing and reopens as the control state says", () => {
  const callbacks = handlers();
  const { setProps } = renderWithProps(ComputerSidePanel, {
    botId: "test-bot",
    botName: "Archive",
    state: "running" as const,
    pointer: null,
    runActive: false,
    ...callbacks,
    control: OWNER_CONTROL,
    open: true,
  });
  expect(screen.getByRole("button", { name: "Return control" })).toBeTruthy();

  setProps({ open: false });
  expect(screen.queryByRole("complementary", { name: "Computer" })).toBeNull();
  expect(screen.queryByRole("img", { name: "Computer screen" })).toBeNull();
  // Home hands the desktop back on close; the panel simply follows the new holder.
  setProps({ control: BOT_CONTROL, open: true });
  expect(screen.getByRole("button", { name: "Take over" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Return control" })).toBeNull();
  expect(
    screen.getByRole("group", { name: "Desktop preview" }).getAttribute("tabindex"),
  ).toBeNull();
  expect(screen.queryByRole("application", { name: "Desktop" })).toBeNull();
});

test("owner hover forwards the latest position at a bounded rate and ignores pressed-button moves", async () => {
  vi.useFakeTimers();
  const callbacks = handlers();
  render(() => <Harness control={OWNER_CONTROL} callbacks={callbacks} />);
  await sendFrame();
  layOut(canvas());
  const desktop = screen.getByRole("application", { name: "Desktop" });
  fireEvent.mouseMove(desktop, { clientX: 10, clientY: 20, buttons: 0 });
  await settle();
  expect(callbacks.onInput).toHaveBeenCalledWith([{ type: "move", x: 40, y: 80 }]);

  fireEvent.mouseMove(desktop, { clientX: 20, clientY: 30, buttons: 0 });
  fireEvent.mouseMove(desktop, { clientX: 30, clientY: 40, buttons: 0 });
  fireEvent.mouseMove(desktop, { clientX: 40, clientY: 50, buttons: 1 });
  await advance(HOVER_INTERVAL_MS - 1);
  expect(callbacks.onInput).toHaveBeenCalledOnce();
  await advance(1);
  expect(callbacks.onInput).toHaveBeenCalledTimes(2);
  expect(callbacks.onInput).toHaveBeenLastCalledWith([{ type: "move", x: 120, y: 160 }]);

  // The pending hover is discarded as soon as control returns.
  fireEvent.mouseMove(desktop, { clientX: 50, clientY: 60, buttons: 0 });
  fireEvent.click(screen.getByRole("button", { name: "Return control" }));
  await settle();
  await advance(HOVER_INTERVAL_MS);
  const preview = screen.getByRole("group", { name: "Desktop preview" });
  fireEvent.mouseMove(preview, { clientX: 60, clientY: 70, buttons: 0 });
  await settle();
  expect(callbacks.onInput).toHaveBeenCalledTimes(2);
});

test("slow input stays serialized while hover coalesces around ordered typing and clicks", async () => {
  vi.useFakeTimers();
  const callbacks = handlers();
  let finishInput: (() => void) | undefined;
  callbacks.onInput.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finishInput = resolve;
      }),
  );
  render(() => <Harness control={OWNER_CONTROL} callbacks={callbacks} />);
  await sendFrame();
  layOut(canvas());
  const desktop = screen.getByRole("application", { name: "Desktop" });
  fireEvent.mouseMove(desktop, { clientX: 10, clientY: 10, buttons: 0 });
  await settle();
  expect(callbacks.onInput).toHaveBeenCalledOnce();

  fireEvent.mouseMove(desktop, { clientX: 20, clientY: 20, buttons: 0 });
  fireEvent.mouseMove(desktop, { clientX: 30, clientY: 30, buttons: 0 });
  fireEvent.keyDown(desktop, { key: "a" });
  fireEvent.keyDown(desktop, { key: "b" });
  fireEvent.mouseMove(desktop, { clientX: 35, clientY: 35, buttons: 0 });
  fireEvent.mouseDown(desktop, { clientX: 40, clientY: 40, button: 0 });
  fireEvent.mouseMove(desktop, { clientX: 50, clientY: 50, buttons: 0 });
  fireEvent.mouseMove(desktop, { clientX: 60, clientY: 60, buttons: 0 });
  await advance(HOVER_INTERVAL_MS);
  expect(callbacks.onInput).toHaveBeenCalledOnce();

  finishInput?.();
  await settle();
  expect(callbacks.onInput).toHaveBeenCalledTimes(2);
  expect(callbacks.onInput).toHaveBeenLastCalledWith([
    { type: "move", x: 120, y: 120 },
    { type: "type", text: "ab" },
    { type: "click", x: 160, y: 160, button: "left" },
    { type: "move", x: 240, y: 240 },
  ]);
});

test("unmounting a screen drops queued and throttled input after an in-flight request", async () => {
  vi.useFakeTimers();
  const callbacks = handlers();
  let finishInput: (() => void) | undefined;
  callbacks.onInput.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finishInput = resolve;
      }),
  );
  const { unmount } = render(() => <Harness control={OWNER_CONTROL} callbacks={callbacks} />);
  await sendFrame();
  layOut(canvas());
  const desktop = screen.getByRole("application", { name: "Desktop" });
  fireEvent.mouseMove(desktop, { clientX: 10, clientY: 10, buttons: 0 });
  await settle();
  fireEvent.mouseMove(desktop, { clientX: 20, clientY: 20, buttons: 0 });
  fireEvent.keyDown(desktop, { key: "a" });
  fireEvent.mouseMove(desktop, { clientX: 30, clientY: 30, buttons: 0 });
  unmount();
  finishInput?.();
  await settle();
  await advance(HOVER_INTERVAL_MS * 2);
  expect(callbacks.onInput).toHaveBeenCalledOnce();
});

test.each([true, false])(
  "manual input wakes the frame preview only after acceptance (%s)",
  async (accepted) => {
    vi.useFakeTimers();
    const fetchFrame = vi.fn(async () => new Response(null, { status: 204 }));
    fetchFrame.mockResolvedValueOnce(
      new Response(Uint8Array.of(1), {
        headers: {
          "content-type": "image/jpeg",
          "x-hush-frame": JSON.stringify({
            revision: "first",
            width: 640,
            height: 400,
            screen: { width: 1280, height: 800 },
          }),
        },
      }),
    );
    vi.stubGlobal("fetch", fetchFrame);
    vi.stubGlobal(
      "createImageBitmap",
      vi.fn(async () => ({ width: 640, height: 400, close: vi.fn() })),
    );
    const callbacks = handlers();
    let finish: (() => void) | undefined;
    callbacks.onInput.mockImplementationOnce(
      () =>
        new Promise<void>((resolve, reject) => {
          finish = () => (accepted ? resolve() : reject(new Error("Offline input refusal")));
        }),
    );
    render(() => <Harness control={OWNER_CONTROL} callbacks={callbacks} />);
    await settle();
    await advance(FRAME_INTERVAL_MS);
    expect(fetchFrame).toHaveBeenCalledTimes(2);
    fireEvent.keyDown(screen.getByRole("application", { name: "Desktop" }), { key: "a" });
    await settle();
    expect(callbacks.onInput).toHaveBeenCalledOnce();
    expect(fetchFrame).toHaveBeenCalledTimes(2);
    finish?.();
    await settle();
    expect(fetchFrame).toHaveBeenCalledTimes(accepted ? 3 : 2);
  },
);

test("Option+3 on an owner-held screen sends # as text", async () => {
  vi.useFakeTimers();
  const callbacks = handlers();
  render(() => <Harness control={OWNER_CONTROL} callbacks={callbacks} />);
  await sendFrame();
  const desktop = screen.getByRole("application", { name: "Desktop" });
  expect(fireEvent.keyDown(desktop, { key: "#", code: "Digit3", altKey: true })).toBe(false);
  await settle();
  expect(callbacks.onInput).toHaveBeenCalledExactlyOnceWith([{ type: "type", text: "#" }]);
});

test("pasting on an owner-held screen types the clipboard text; ⌘V itself is not forwarded", async () => {
  vi.useFakeTimers();
  const callbacks = handlers();
  render(() => <Harness control={OWNER_CONTROL} callbacks={callbacks} />);
  await sendFrame();
  expect(screen.getByText(/Click the screen to type or paste\./)).toBeTruthy();
  const desktop = screen.getByRole("application", { name: "Desktop" });
  // The host's paste chord stays with the browser, so its paste event fires.
  expect(fireEvent.keyDown(desktop, { key: "v", metaKey: true })).toBe(true);
  expect(fireEvent.keyDown(desktop, { key: "v", ctrlKey: true })).toBe(true);
  await settle();
  expect(callbacks.onInput).not.toHaveBeenCalled();
  const text = "x".repeat(2500);
  expect(fireEvent.paste(desktop, { clipboardData: { getData: () => text } })).toBe(false);
  await settle();
  expect(callbacks.onInput).toHaveBeenCalledExactlyOnceWith([
    { type: "type", text: "x".repeat(1000) },
    { type: "type", text: "x".repeat(1000) },
    { type: "type", text: "x".repeat(500) },
  ]);
});

test("a paste with no text forwards the bot machine's own paste; a watched screen takes none", async () => {
  vi.useFakeTimers();
  const callbacks = handlers();
  render(() => <Harness control={OWNER_CONTROL} callbacks={callbacks} />);
  await sendFrame();
  const desktop = screen.getByRole("application", { name: "Desktop" });
  fireEvent.paste(desktop, { clipboardData: { getData: () => "" } });
  await settle();
  expect(callbacks.onInput).toHaveBeenCalledExactlyOnceWith([{ type: "key", keys: "ctrl+v" }]);

  fireEvent.click(screen.getByRole("button", { name: "Return control" }));
  await settle();
  const preview = screen.getByRole("group", { name: "Desktop preview" });
  expect(fireEvent.paste(preview, { clipboardData: { getData: () => "hello" } })).toBe(true);
  await settle();
  expect(callbacks.onInput).toHaveBeenCalledOnce();
});

test("private sign-in survives close and the release chord; only Done finishes the exact hold", async () => {
  const callbacks = handlers();
  const signIn = {
    id: "hold-one",
    botId: "origin-bot",
    appId: "linkedin" as const,
    requestBlockId: "app-request",
    startedAt: "2026-10-13T00:00:00.000Z",
  };
  const onFinishSignIn = vi.fn(async () => {});
  const view = renderWithProps(ComputerSidePanel, {
    botId: "other-bot",
    botName: "Archive",
    state: "running",
    open: true,
    runActive: false,
    control: { holder: "owner", request: null, signIn },
    pointer: null,
    ...callbacks,
    onFinishSignIn,
  });
  expect(screen.getByText("Private sign-in")).toBeTruthy();
  expect(
    screen.getByText("Press Shift Escape to focus Done. Choose Done to end private sign-in."),
  ).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Return control" })).toBeNull();
  fireEvent.keyDown(document, { key: "Escape", shiftKey: true });
  expect(callbacks.onReturnControl).not.toHaveBeenCalled();
  expect(onFinishSignIn).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Done" }));
  fireEvent.click(screen.getByRole("button", { name: "Close computer" }));
  expect(callbacks.onClose).toHaveBeenCalledOnce();
  expect(onFinishSignIn).not.toHaveBeenCalled();
  view.setProps({ state: "off" });
  fireEvent.click(screen.getByRole("button", { name: "Done" }));
  await Promise.resolve();
  expect(onFinishSignIn).toHaveBeenCalledExactlyOnceWith(signIn);
  expect(callbacks.onReturnControl).not.toHaveBeenCalled();
});

test("shows the reminder line under private sign-in with Done still enabled", async () => {
  const callbacks = handlers();
  const signIn = {
    id: "hold-one",
    botId: "origin-bot",
    appId: "linkedin" as const,
    startedAt: "2026-10-13T00:00:00.000Z",
  };
  const onFinishSignIn = vi.fn(async () => {});
  const view = renderWithProps(ComputerSidePanel, {
    botId: "origin-bot",
    botName: "Archive",
    state: "running",
    open: true,
    runActive: false,
    control: { holder: "owner", request: null, signIn },
    pointer: null,
    ...callbacks,
    onFinishSignIn,
  });
  expect(screen.queryByText("Bots are waiting. Choose Done when you’re signed in.")).toBeNull();
  view.setProps({ control: { holder: "owner", request: null, signIn, notice: "sign-in-idle" } });
  expect(screen.getByText("Private sign-in")).toBeTruthy();
  expect(screen.getByText("Bots are waiting. Choose Done when you’re signed in.")).toBeTruthy();
  const done = screen.getByRole<HTMLButtonElement>("button", { name: "Done" });
  expect(done.disabled).toBe(false);
  fireEvent.click(done);
  await Promise.resolve();
  expect(onFinishSignIn).toHaveBeenCalledExactlyOnceWith(signIn);
  // Input after the reminder clears the line without any other change.
  view.setProps({ control: { holder: "owner", request: null, signIn } });
  expect(screen.queryByText("Bots are waiting. Choose Done when you’re signed in.")).toBeNull();
  expect(screen.getByText("Private sign-in")).toBeTruthy();
});

test("shows why the hold ended under the bot's control bar", () => {
  const callbacks = handlers();
  const view = renderWithProps(ComputerSidePanel, {
    botId: "origin-bot",
    botName: "Archive",
    state: "running",
    open: true,
    runActive: false,
    control: { holder: "bot", request: null, notice: "sign-in-ended" },
    pointer: null,
    ...callbacks,
  });
  expect(barText()).toBe("Archive has control");
  expect(screen.getByText("Sign-in ended after an hour away.")).toBeTruthy();
  expect(screen.queryByText("Private sign-in")).toBeNull();
  expect(screen.getByRole("button", { name: "Take over" })).toBeTruthy();
  // The next transition carries no notice: the line goes with it.
  view.setProps({ control: OWNER_CONTROL });
  expect(screen.queryByText("Sign-in ended after an hour away.")).toBeNull();
  expect(barText()).toBe("You have control");
});

test("the Computer card names what the bot is doing and strips its latest actions, newest last", async () => {
  const { setProps, container } = renderWithProps(ComputerSidePanel, {
    botId: "test-bot",
    botName: "Archive",
    state: "running",
    control: BOT_CONTROL,
    pointer: null,
    open: true,
    runActive: true,
    ...handlers(),
  });
  await settle();
  const head = container.querySelector<HTMLElement>(".computer-side-head");
  expect(head?.querySelector(".computer-side-state")?.textContent).toBe("Running");
  const now = () => container.querySelector(".desk-now");
  const ticks = () =>
    [...container.querySelectorAll(".desk-activity i[data-kind]")].map((tick) =>
      tick.getAttribute("data-kind"),
    );
  expect(now()?.textContent).toBe("Working");
  expect(ticks()).toEqual([]);
  expect(container.querySelector(".desk-activity")).toBeNull();
  setProps({ pointer: { x: 1, y: 1, kind: "move", seq: 1 } });
  setProps({ pointer: { x: 2, y: 2, kind: "click", seq: 2 } });
  expect(ticks()).toEqual(["move", "click"]);
  expect(now()?.textContent).toBe("Clicking");
  expect(now()?.hasAttribute("data-live")).toBe(true);
  // The strip is decoration; the activity label says it in words.
  expect(container.querySelector(".desk-activity")?.getAttribute("aria-hidden")).toBe("true");
  setProps({ runActive: false });
  expect(now()?.textContent).toBe("Idle");
  expect(now()?.hasAttribute("data-live")).toBe(false);
  expect(container.querySelector(".desk-activity")).toBeNull();
});

test("the resize handle grows the computer with the keyboard and resets on double-click", () => {
  const onShare = vi.fn();
  const onShareCommit = vi.fn();
  const onResizing = vi.fn();
  render(() => (
    <div style={{ position: "relative" }}>
      <ComputerResizeHandle
        share={60}
        onShare={onShare}
        onShareCommit={onShareCommit}
        onResizing={onResizing}
      />
    </div>
  ));
  const handle = screen.getByRole("separator", { name: "Resize computer" });
  expect(handle.getAttribute("aria-valuenow")).toBe("60");
  fireEvent.keyDown(handle, { key: "ArrowLeft" });
  expect(onShare).toHaveBeenLastCalledWith(62);
  expect(onShareCommit).toHaveBeenLastCalledWith(62);
  fireEvent.keyDown(handle, { key: "ArrowRight" });
  expect(onShare).toHaveBeenLastCalledWith(58);
  expect(onShareCommit).toHaveBeenLastCalledWith(58);
  fireEvent.doubleClick(handle);
  expect(onShare).toHaveBeenLastCalledWith(COMPUTER_SHARE_DEFAULT);
  expect(onShareCommit).toHaveBeenLastCalledWith(COMPUTER_SHARE_DEFAULT);
  expect(onResizing).not.toHaveBeenCalled();
});

test("the resize handle clamps to the chat's floor and persists only when a gesture ends", () => {
  const onShare = vi.fn();
  const onShareCommit = vi.fn();
  const onResizing = vi.fn();
  const { container } = render(() => (
    <div style={{ position: "relative" }}>
      <ComputerResizeHandle
        share={60}
        onShare={onShare}
        onShareCommit={onShareCommit}
        onResizing={onResizing}
      />
    </div>
  ));
  const workspace = container.firstElementChild as HTMLElement;
  // An 800px workspace keeps 420px of chat: the share caps at 48.
  workspace.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 600 }) as DOMRect;
  const handle = screen.getByRole("separator", { name: "Resize computer" });
  handle.setPointerCapture = vi.fn();
  handle.releasePointerCapture = vi.fn();

  fireEvent.keyDown(handle, { key: "ArrowLeft" });
  expect(onShare).toHaveBeenLastCalledWith(48);
  expect(onShareCommit).toHaveBeenLastCalledWith(48);

  fireEvent.pointerDown(handle, { button: 0, pointerId: 1 });
  expect(onResizing).toHaveBeenLastCalledWith(true);
  fireEvent.pointerMove(handle, { clientX: 0, pointerId: 1 });
  expect(onShare).toHaveBeenLastCalledWith(48);
  // Dragging never persists; only the pointer-up commits the rendered share.
  expect(onShareCommit).toHaveBeenCalledTimes(1);
  fireEvent.pointerUp(handle, { pointerId: 1 });
  expect(onResizing).toHaveBeenLastCalledWith(false);
  expect(onShareCommit).toHaveBeenCalledTimes(2);
  expect(onShareCommit).toHaveBeenLastCalledWith(60);

  fireEvent.doubleClick(handle);
  expect(onShare).toHaveBeenLastCalledWith(COMPUTER_SHARE_DEFAULT);
  expect(onShareCommit).toHaveBeenLastCalledWith(COMPUTER_SHARE_DEFAULT);
});

test("the bot's action asks for the next frame at once instead of at the next poll", async () => {
  vi.useFakeTimers();
  const requests: { url: URL; answer: (response: Response) => void }[] = [];
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) =>
    /\/frame(?:\?|$)/.test(String(input))
      ? new Promise<Response>((answer) => {
          requests.push({ url: new URL(String(input), "http://localhost"), answer });
        })
      : stream.fetch(input, init),
  );
  // Frames come at the pane's own tier: 640 wide for an unlaid-out pane.
  vi.stubGlobal(
    "createImageBitmap",
    vi.fn(async () => ({ width: 640, height: 400, close: vi.fn() })),
  );
  const callbacks = handlers();
  const { setProps } = renderWithProps<HarnessProps>(Harness, { pointer: null, callbacks });
  await settle();
  expect(requests).toHaveLength(1);
  requests[0]?.answer(
    new Response(new Uint8Array([1]), {
      headers: {
        "content-type": "image/jpeg",
        "x-hush-frame": JSON.stringify({
          revision: "first",
          width: 640,
          height: 400,
          screen: { width: 1280, height: 800 },
        }),
      },
    }),
  );
  await settle();
  await advance(FRAME_INTERVAL_MS);
  expect(requests).toHaveLength(2);
  // An unchanged answer from a computer without holds: the viewer backs off...
  requests[1]?.answer(new Response(null, { status: 204 }));
  await settle();
  expect(requests).toHaveLength(2);
  // ...until the bot acts, when the frame is asked for at once.
  setProps({ pointer: { x: 10, y: 10, kind: "click", seq: 1 } });
  await settle();
  expect(requests).toHaveLength(3);
  expect(requests[2]?.url.searchParams.get("after")).toBe("first");
});
