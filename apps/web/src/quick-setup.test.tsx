import type { Bot, Me, Subscription } from "@hush/contracts";
import { ORPCError } from "@orpc/client";
import { fireEvent, render, screen } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { QuickSetup } from "./screens/QuickSetup";

const mocks = vi.hoisted(() => ({
  me: vi.fn(),
  subscribe: vi.fn(),
  create: vi.fn(),
  workspaceAssistant: vi.fn(),
  systemStatus: vi.fn(),
  initializeEgress: vi.fn(),
}));

vi.mock("./lib/rpc", () => ({
  rpc: {
    auth: { me: mocks.me },
    billing: { subscribe: mocks.subscribe },
    bots: { create: mocks.create, workspaceAssistant: mocks.workspaceAssistant },
    system: { status: mocks.systemStatus },
    computer: { initializeEgress: mocks.initializeEgress },
  },
}));

const CREATED_AT = "2026-01-01T00:00:00.000Z";
const ACTIVE: Subscription = {
  planId: "classified",
  term: "month",
  status: "active",
  currentPeriodEnd: "2099-01-01T00:00:00.000Z",
};
const ME: Me = {
  userId: "test-user",
  createdAt: CREATED_AT,
  backupConfirmed: true,
  team: { id: "test-team", name: "Quiet Harbor", createdAt: CREATED_AT },
  subscription: null,
};
const ASSISTANT: Bot = {
  id: "test-workspace-assistant",
  name: "Hush",
  description: "",
  character: "hush",
  createdAt: CREATED_AT,
  isWorkspaceAssistant: true,
};

/** Lets every pending request step settle, as a wrapped React act did. */
function settle() {
  return new Promise<void>((resolve) => setTimeout(resolve, 0));
}

function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  let reject: (reason: Error) => void = () => {};
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.me.mockResolvedValue(ME);
  mocks.subscribe.mockResolvedValue({ subscription: ACTIVE, checkout: { status: "complete" } });
  mocks.workspaceAssistant.mockResolvedValue({ bot: ASSISTANT });
});

afterEach(() => {
  delete (window as { hushDesktop?: unknown }).hushDesktop;
  vi.restoreAllMocks();
});

async function renderSetup(me: Me = ME) {
  const onComplete = vi.fn();
  const onSubscriptionChange = vi.fn();
  const { unmount } = render(() => (
    <QuickSetup me={me} onComplete={onComplete} onSubscriptionChange={onSubscriptionChange} />
  ));
  await settle();
  return { onComplete, onSubscriptionChange, unmount };
}

async function submit() {
  fireEvent.submit(screen.getByRole("form", { name: "Finish setup" }));
  await settle();
}

function button(name: string) {
  return screen.getByRole<HTMLButtonElement>("button", { name });
}

/** Opens the new bot's chat: completion without a bot. */
function expectNewBotChat(onComplete: ReturnType<typeof vi.fn>) {
  expect(onComplete).toHaveBeenCalledExactlyOnceWith(undefined);
}

function expectNoBotWork() {
  expect(mocks.create).not.toHaveBeenCalled();
  expect(mocks.systemStatus).not.toHaveBeenCalled();
}

test("one screen offers the plan; mount and selection wait for an explicit submission", async () => {
  const props = await renderSetup();
  expect(
    screen.getByRole("heading", { level: 1, name: "Ready for your first message." }),
  ).toBeTruthy();
  expect(screen.getByText("Choose a plan, then say hello.")).toBeTruthy();
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(screen.getByText("$49 USD for 1 month · No auto-renewal")).toBeTruthy();
  expect(button("Subscribe & open chat").disabled).toBe(false);
  fireEvent.click(screen.getByRole("radio", { name: "Top Secret" }));
  fireEvent.click(button("Yearly"));
  expect(screen.getByText("$1,490 USD for 1 year · No auto-renewal")).toBeTruthy();
  await settle();
  expect(mocks.me).not.toHaveBeenCalled();
  expect(mocks.subscribe).not.toHaveBeenCalled();
  expect(mocks.workspaceAssistant).not.toHaveBeenCalled();
  expectNoBotWork();
  expect(props.onSubscriptionChange).not.toHaveBeenCalled();
  expect(props.onComplete).not.toHaveBeenCalled();
});

test("explicit submission reconciles, subscribes once and blocks duplicate submissions", async () => {
  const purchase = deferred<{ subscription: Subscription; checkout: { status: "complete" } }>();
  mocks.subscribe.mockReturnValue(purchase.promise);
  const props = await renderSetup();
  const form = screen.getByRole("form", { name: "Finish setup" });
  fireEvent.submit(form);
  fireEvent.submit(form);
  await settle();
  expect(mocks.me).toHaveBeenCalledOnce();
  expect(mocks.subscribe).toHaveBeenCalledExactlyOnceWith({ planId: "classified", term: "month" });
  expect(mocks.me.mock.invocationCallOrder[0]).toBeLessThan(
    mocks.subscribe.mock.invocationCallOrder[0] ?? 0,
  );
  expect(button("Confirming your plan…").disabled).toBe(true);
  expect(button("Set up later").disabled).toBe(true);
  expect(screen.getByRole("group", { name: "Plan" }).hasAttribute("disabled")).toBe(true);
  expect(props.onComplete).not.toHaveBeenCalled();
  purchase.resolve({ subscription: ACTIVE, checkout: { status: "complete" } });
  await settle();
  expect(mocks.subscribe).toHaveBeenCalledOnce();
  expect(props.onSubscriptionChange).toHaveBeenLastCalledWith(ACTIVE);
  expectNewBotChat(props.onComplete);
  expect(mocks.workspaceAssistant).not.toHaveBeenCalled();
  expectNoBotWork();
});

test("the chosen plan and term are the ones purchased", async () => {
  mocks.subscribe.mockResolvedValue({
    subscription: { ...ACTIVE, planId: "restricted", term: "year" },
    checkout: { status: "complete" },
  });
  const props = await renderSetup();
  fireEvent.click(screen.getByRole("radio", { name: "Restricted" }));
  fireEvent.click(button("Yearly"));
  await submit();
  expect(mocks.subscribe).toHaveBeenCalledExactlyOnceWith({ planId: "restricted", term: "year" });
  expectNewBotChat(props.onComplete);
});

test("an active plan keeps its paid term and opens chat without buying again", async () => {
  const me: Me = { ...ME, subscription: { ...ACTIVE, term: "year" } };
  mocks.me.mockResolvedValue(me);
  const props = await renderSetup(me);
  expect(button("Yearly").getAttribute("aria-pressed")).toBe("true");
  expect(button("Monthly").disabled).toBe(true);
  expect(button("Yearly").disabled).toBe(true);
  expect(
    screen.getByText("$490 USD for 1 year · Current plan, no new purchase · No auto-renewal"),
  ).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Subscribe & open chat" })).toBeNull();
  await submit();
  expect(mocks.me).toHaveBeenCalledOnce();
  expect(mocks.subscribe).not.toHaveBeenCalled();
  expectNewBotChat(props.onComplete);
  expectNoBotWork();
});

test("a lost checkout result is reconciled from the account before retrying", async () => {
  mocks.subscribe.mockRejectedValueOnce(new Error("Checkout response lost"));
  const props = await renderSetup();
  await submit();
  expect(screen.getByRole("alert").textContent).toBe("Couldn’t finish setup. Try again.");
  expect(props.onComplete).not.toHaveBeenCalled();
  expect(button("Subscribe & open chat").disabled).toBe(false);
  // The purchase went through; only its response was lost.
  mocks.me.mockResolvedValue({ ...ME, subscription: ACTIVE });
  await submit();
  expect(mocks.me).toHaveBeenCalledTimes(2);
  expect(mocks.subscribe).toHaveBeenCalledOnce();
  expect(props.onSubscriptionChange).toHaveBeenLastCalledWith(ACTIVE);
  expectNewBotChat(props.onComplete);
});

test("a subscription refusal asks to check the selection and unlocks the choices", async () => {
  mocks.subscribe.mockRejectedValueOnce(
    new ORPCError("SUBSCRIPTION_REQUIRED", { status: 402, data: { reason: "no_team" } }),
  );
  const props = await renderSetup();
  await submit();
  expect(screen.getByRole("alert").textContent).toBe(
    "Your plan couldn’t be applied. Check your selection and try again.",
  );
  expect(screen.getByRole("group", { name: "Plan" }).hasAttribute("disabled")).toBe(false);
  expect(button("Set up later").disabled).toBe(false);
  expect(props.onComplete).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("radio", { name: "Restricted" }));
  expect(screen.getByText("$19 USD for 1 month · No auto-renewal")).toBeTruthy();
  expect(mocks.subscribe).toHaveBeenCalledOnce();
});

test.each(["javascript:alert(1)", "file:///test-checkout", "not a URL"])(
  "rejects invalid checkout destination %s",
  async (url) => {
    mocks.subscribe.mockResolvedValue({
      subscription: null,
      checkout: { status: "redirect", url },
    });
    const props = await renderSetup();
    await submit();
    expect(screen.getByRole("alert").textContent).toBe("Couldn’t finish setup. Try again.");
    expect(props.onComplete).not.toHaveBeenCalled();
    expectNoBotWork();
  },
);

test.each([null, { ...ACTIVE, status: "expired" }, { ...ACTIVE, planId: "restricted" }])(
  "does not open chat when a completed checkout fails to confirm the chosen plan: %j",
  async (subscription) => {
    mocks.subscribe.mockResolvedValue({ subscription, checkout: { status: "complete" } });
    const props = await renderSetup();
    await submit();
    expect(screen.getByRole("alert")).toBeTruthy();
    // Only the reconciled account's own answer was reported.
    expect(props.onSubscriptionChange).toHaveBeenCalledExactlyOnceWith(null);
    expect(props.onComplete).not.toHaveBeenCalled();
  },
);

test("an account change stops setup before any purchase", async () => {
  mocks.me.mockResolvedValue({ ...ME, userId: "test-other-user", subscription: ACTIVE });
  const props = await renderSetup();
  await submit();
  expect(screen.getByRole("alert").textContent).toBe("Couldn’t finish setup. Try again.");
  expect(mocks.subscribe).not.toHaveBeenCalled();
  expect(props.onSubscriptionChange).not.toHaveBeenCalled();
  expect(props.onComplete).not.toHaveBeenCalled();
});

test("completion is delivered once and late actions do not purchase again", async () => {
  const props = await renderSetup();
  await submit();
  await submit();
  fireEvent.click(button("Open chat"));
  fireEvent.click(button("Set up later"));
  await settle();
  expect(mocks.me).toHaveBeenCalledOnce();
  expect(mocks.subscribe).toHaveBeenCalledOnce();
  expect(mocks.workspaceAssistant).not.toHaveBeenCalled();
  expectNewBotChat(props.onComplete);
});

test("a purchase completed after leaving setup cannot open chat", async () => {
  const purchase = deferred<{ subscription: Subscription; checkout: { status: "complete" } }>();
  mocks.subscribe.mockReturnValue(purchase.promise);
  const props = await renderSetup();
  await submit();
  expect(mocks.subscribe).toHaveBeenCalledOnce();
  props.unmount();
  purchase.resolve({ subscription: ACTIVE, checkout: { status: "complete" } });
  await settle();
  expect(props.onSubscriptionChange).toHaveBeenCalledExactlyOnceWith(null);
  expect(props.onComplete).not.toHaveBeenCalled();
});

test("Set up later opens the workspace assistant without billing", async () => {
  const assistant = deferred<{ bot: Bot }>();
  mocks.workspaceAssistant.mockReturnValue(assistant.promise);
  const props = await renderSetup();
  const skip = button("Set up later");
  const requirement = document.getElementById(skip.getAttribute("aria-describedby") ?? "");
  expect(requirement?.textContent).toBe(
    "A subscription is required to send messages and start computers.",
  );
  fireEvent.click(skip);
  fireEvent.click(skip);
  await settle();
  expect(mocks.workspaceAssistant).toHaveBeenCalledOnce();
  expect(skip.disabled).toBe(true);
  expect(button("Subscribe & open chat").disabled).toBe(true);
  assistant.resolve({ bot: ASSISTANT });
  await settle();
  expect(props.onComplete).toHaveBeenCalledExactlyOnceWith(ASSISTANT);
  expect(mocks.me).not.toHaveBeenCalled();
  expect(mocks.subscribe).not.toHaveBeenCalled();
  expectNoBotWork();
});

test("a failed Set up later stays on setup and can be retried", async () => {
  mocks.workspaceAssistant.mockRejectedValueOnce(new Error("Offline test failure"));
  const props = await renderSetup();
  fireEvent.click(button("Set up later"));
  await settle();
  expect(screen.getByRole("alert").textContent).toBe("Couldn’t open chat. Try again.");
  expect(props.onComplete).not.toHaveBeenCalled();
  fireEvent.click(button("Set up later"));
  await settle();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(props.onComplete).toHaveBeenCalledExactlyOnceWith(ASSISTANT);
});

test("skipping setup on desktop initializes routing before creating the first assistant", async () => {
  const initialization = deferred<{ ok: true }>();
  Object.assign(window, {
    hushDesktop: {
      version: "0.1.0",
      platform: "darwin",
      updater: { subscribe: () => () => {}, check: async () => {}, install: async () => {} },
      whatsNew: async () => null,
      reportTheme: () => {},
      egress: { deviceId: "test-device", subscribe: () => () => {}, sync: async () => {} },
    },
  });
  mocks.systemStatus.mockResolvedValue({
    computers: { cloud: "e2b", host: "none", egress: true },
    modelConnected: true,
    model: "test/model",
  });
  mocks.initializeEgress.mockReturnValueOnce(initialization.promise);
  const props = await renderSetup();
  fireEvent.click(button("Set up later"));
  await settle();
  expect(mocks.initializeEgress).toHaveBeenCalledExactlyOnceWith(
    { deviceId: "test-device" },
    expect.objectContaining({ signal: expect.any(AbortSignal) }),
  );
  expect(mocks.workspaceAssistant).not.toHaveBeenCalled();
  initialization.reject(new Error("Offline"));
  await settle();
  expect(props.onComplete).not.toHaveBeenCalled();
  expect(mocks.workspaceAssistant).not.toHaveBeenCalled();
  expect(screen.getByRole("alert").textContent).toBe("Couldn’t open chat. Try again.");
  mocks.initializeEgress.mockResolvedValue({ ok: true });
  fireEvent.click(button("Set up later"));
  await settle();
  expect(mocks.initializeEgress).toHaveBeenCalledTimes(2);
  expect(mocks.workspaceAssistant).toHaveBeenCalledOnce();
  expect(props.onComplete).toHaveBeenCalledWith(ASSISTANT);
});
