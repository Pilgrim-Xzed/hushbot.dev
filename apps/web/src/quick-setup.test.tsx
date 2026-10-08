import type { Bot, Me, Subscription, SystemStatus } from "@hush/contracts";
import { ORPCError } from "@orpc/client";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { QuickSetup } from "./screens/QuickSetup";

const mocks = vi.hoisted(() => ({
  me: vi.fn(),
  subscribe: vi.fn(),
  list: vi.fn(),
  create: vi.fn(),
  workspaceAssistant: vi.fn(),
  systemStatus: vi.fn(),
  computerStatus: vi.fn(),
  start: vi.fn(),
  allowLocal: vi.fn(),
}));

vi.mock("./lib/rpc", () => ({
  rpc: {
    auth: { me: mocks.me },
    billing: { subscribe: mocks.subscribe },
    bots: {
      list: mocks.list,
      create: mocks.create,
      workspaceAssistant: mocks.workspaceAssistant,
    },
    system: { status: mocks.systemStatus },
    computer: {
      status: mocks.computerStatus,
      start: mocks.start,
      allowLocal: mocks.allowLocal,
    },
  },
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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
const BOT: Bot = {
  id: "test-created-bot",
  name: "My bot",
  description: "",
  character: "hush",
  computerType: "confidential",
  createdAt: CREATED_AT,
};
const ASSISTANT: Bot = {
  ...BOT,
  id: "test-workspace-assistant",
  name: "Hush",
  computerType: "container",
  isWorkspaceAssistant: true,
};
const SYSTEM: SystemStatus = {
  modelConnected: false,
  privateModelConnected: false,
  model: null,
  computers: { confidential: "e2b", cloud: "e2b", container: "docker", host: "none" },
};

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
  mocks.list.mockResolvedValue({ bots: [] });
  mocks.create.mockResolvedValue({ bot: BOT });
  mocks.workspaceAssistant.mockResolvedValue({ bot: ASSISTANT });
  mocks.systemStatus.mockResolvedValue(SYSTEM);
  mocks.computerStatus.mockResolvedValue({ status: { state: "running" } });
  mocks.start.mockResolvedValue({ status: { state: "running" } });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function renderSetup(me: Me = ME, chooseBot = true) {
  const onComplete = vi.fn();
  const onSubscriptionChange = vi.fn();
  let unmount = () => {};
  await act(async () => {
    ({ unmount } = render(
      <QuickSetup me={me} onComplete={onComplete} onSubscriptionChange={onSubscriptionChange} />,
    ));
  });
  if (chooseBot) continueToBot();
  return { onComplete, onSubscriptionChange, unmount };
}

function continueToBot() {
  fireEvent.click(screen.getByRole("button", { name: /^Continue with / }));
}

async function submit() {
  await act(async () => {
    fireEvent.submit(screen.getByRole("form", { name: "Finish setup" }));
  });
}

/** The line under a computer choice. */
function hintOf(name: string) {
  const radio = screen.getByRole("radio", { name });
  return document.getElementById(radio.getAttribute("aria-describedby") ?? "")?.textContent;
}

function expectNoComputerGrant() {
  expect(mocks.allowLocal).not.toHaveBeenCalled();
}

test("mount and selection only read availability; billing and computers wait for submission", async () => {
  const props = await renderSetup(ME, false);
  expect(mocks.systemStatus).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1 }));
  expect(screen.queryByRole("textbox", { name: "Name" })).toBeNull();
  expect(screen.queryByRole("group", { name: "Computer" })).toBeNull();
  expect(screen.getByText("$49 USD for 1 month · No auto-renewal")).toBeTruthy();
  fireEvent.click(screen.getByRole("radio", { name: "Top Secret" }));
  fireEvent.click(screen.getByRole("button", { name: "Yearly" }));
  expect(screen.getByText("$1,490 USD for 1 year · No auto-renewal")).toBeTruthy();
  continueToBot();
  expect(screen.getByRole<HTMLInputElement>("radio", { name: "Confidential" }).checked).toBe(true);
  expect(hintOf("Confidential")).toBe("Private model, own cloud computer");
  expect(screen.getByRole("heading", { name: "Set up your bot." })).toBe(document.activeElement);
  expect(screen.getByText("$1,490 USD for 1 year · No auto-renewal")).toBeTruthy();
  expect(screen.queryByRole("group", { name: "Plan" })).toBeNull();
  expect(mocks.me).not.toHaveBeenCalled();
  expect(mocks.subscribe).not.toHaveBeenCalled();
  expect(mocks.create).not.toHaveBeenCalled();
  expect(mocks.workspaceAssistant).not.toHaveBeenCalled();
  expect(mocks.computerStatus).not.toHaveBeenCalled();
  expect(mocks.start).not.toHaveBeenCalled();
  expectNoComputerGrant();
  expect(props.onComplete).not.toHaveBeenCalled();
});

test("explicit submission confirms billing before creation and blocks duplicate submissions", async () => {
  const purchase = deferred<{ subscription: Subscription; checkout: { status: "complete" } }>();
  mocks.subscribe.mockReturnValue(purchase.promise);
  const props = await renderSetup();
  fireEvent.change(screen.getByRole("textbox", { name: "Name" }), {
    target: { value: "  Research  " },
  });
  await act(async () => {
    const form = screen.getByRole("form", { name: "Finish setup" });
    fireEvent.submit(form);
    fireEvent.submit(form);
  });
  expect(mocks.subscribe).toHaveBeenCalledExactlyOnceWith({ planId: "classified", term: "month" });
  expect(mocks.create).not.toHaveBeenCalled();
  expect(mocks.start).not.toHaveBeenCalled();
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Confirming your plan…" }).disabled,
  ).toBe(true);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Set up later" }).disabled).toBe(
    true,
  );
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Change plan" }).disabled).toBe(
    true,
  );
  await act(async () => {
    purchase.resolve({ subscription: ACTIVE, checkout: { status: "complete" } });
  });
  expect(mocks.create).toHaveBeenCalledExactlyOnceWith({
    name: "Research",
    description: "",
    character: "hush",
    computerType: "confidential",
  });
  expect(props.onSubscriptionChange).toHaveBeenLastCalledWith(ACTIVE);
  expect(props.onComplete).toHaveBeenCalledExactlyOnceWith(BOT);
  expectNoComputerGrant();
});

test("an active plan keeps its paid term and opens chat without buying again", async () => {
  const me: Me = { ...ME, subscription: { ...ACTIVE, term: "year" } };
  mocks.me.mockResolvedValue(me);
  const props = await renderSetup(me, false);
  expect(screen.getByRole("button", { name: "Yearly" }).getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Monthly" }).disabled).toBe(true);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Yearly" }).disabled).toBe(true);
  continueToBot();
  expect(
    screen.getByText("$490 USD for 1 year · Current plan, no new purchase · No auto-renewal"),
  ).toBeTruthy();
  expect(screen.getByRole("button", { name: "Create bot & open chat" })).toBeTruthy();
  await submit();
  expect(mocks.subscribe).not.toHaveBeenCalled();
  expect(mocks.create).toHaveBeenCalledOnce();
  expect(props.onComplete).toHaveBeenCalledExactlyOnceWith(BOT);
});

test("a lost checkout result is reconciled from the current subscription before retrying", async () => {
  mocks.subscribe.mockRejectedValueOnce(new Error("Checkout response lost"));
  const props = await renderSetup();
  await submit();
  expect(mocks.create).not.toHaveBeenCalled();
  expect(screen.getByRole("alert").textContent).toMatch(/completed steps will be kept/);
  mocks.me.mockResolvedValue({ ...ME, subscription: ACTIVE });
  await submit();
  expect(mocks.subscribe).toHaveBeenCalledOnce();
  expect(mocks.create).toHaveBeenCalledOnce();
  expect(props.onComplete).toHaveBeenCalledExactlyOnceWith(BOT);
});

test("creation opens chat immediately without querying or starting the computer", async () => {
  const unavailable = deferred<{ status: { state: "running" } }>();
  mocks.computerStatus.mockReturnValue(unavailable.promise);
  mocks.start.mockReturnValue(unavailable.promise);
  const props = await renderSetup();
  await submit();
  expect(props.onComplete).toHaveBeenCalledExactlyOnceWith(BOT);
  expect(mocks.computerStatus).not.toHaveBeenCalled();
  expect(mocks.start).not.toHaveBeenCalled();
  expect(screen.queryByRole("region", { name: "Computer startup" })).toBeNull();
  expect(screen.queryByRole("progressbar")).toBeNull();
  expectNoComputerGrant();
});

test("starts from Cloud when the server has no private model for Confidential", async () => {
  // A cloud backend without a private model leaves Confidential off.
  mocks.systemStatus.mockResolvedValue({
    ...SYSTEM,
    computers: { ...SYSTEM.computers, confidential: "none" },
  });
  await renderSetup();
  expect(screen.getByRole<HTMLInputElement>("radio", { name: "Cloud" }).checked).toBe(true);
  expect(hintOf("Confidential")).toBe("Not configured on this server");
  expect(hintOf("Cloud")).toBe("Shared cloud computer");
  expect(screen.queryByText(/this computer can’t start yet/)).toBeNull();
  await submit();
  expect(mocks.create).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ computerType: "cloud" }),
  );
});

test("missing providers stay explicit and never delay entry to the saved bot's chat", async () => {
  mocks.systemStatus.mockResolvedValue({
    ...SYSTEM,
    computers: { ...SYSTEM.computers, confidential: "none", cloud: "none" },
  });
  const props = await renderSetup();
  expect(screen.getByRole<HTMLInputElement>("radio", { name: "Confidential" }).checked).toBe(true);
  expect(hintOf("Confidential")).toBe("Not configured on this server");
  expect(hintOf("Cloud")).toBe("Not configured on this server");
  expect(
    screen.getByText(
      "Not configured on this server. You can finish setup, but this computer can’t start yet.",
    ),
  ).toBeTruthy();
  expect(screen.getByRole("button", { name: "Subscribe & open chat" })).toBeTruthy();
  await submit();
  expect(props.onComplete).toHaveBeenCalledExactlyOnceWith(BOT);
  expect(mocks.computerStatus).not.toHaveBeenCalled();
  expect(mocks.start).not.toHaveBeenCalled();
  expect(screen.queryByRole("progressbar")).toBeNull();
});

test("completion is delivered once and late submissions do not purchase or create again", async () => {
  const props = await renderSetup();
  await submit();
  await submit();
  expect(mocks.me).toHaveBeenCalledOnce();
  expect(mocks.subscribe).toHaveBeenCalledOnce();
  expect(mocks.create).toHaveBeenCalledOnce();
  expect(props.onComplete).toHaveBeenCalledExactlyOnceWith(BOT);
  expect(mocks.computerStatus).not.toHaveBeenCalled();
  expect(mocks.start).not.toHaveBeenCalled();
});

test("a creation completed after leaving setup cannot reopen the old account's chat", async () => {
  const creation = deferred<{ bot: Bot }>();
  mocks.create.mockReturnValue(creation.promise);
  const props = await renderSetup();
  await submit();
  expect(mocks.create).toHaveBeenCalledOnce();
  expect(props.onComplete).not.toHaveBeenCalled();
  props.unmount();
  await act(async () => {
    creation.resolve({ bot: BOT });
  });
  expect(props.onComplete).not.toHaveBeenCalled();
  expect(mocks.computerStatus).not.toHaveBeenCalled();
  expect(mocks.start).not.toHaveBeenCalled();
});

test("switching to a restricted plan replaces an unsupported computer before submission", async () => {
  mocks.subscribe.mockResolvedValue({
    subscription: { ...ACTIVE, planId: "restricted", term: "year" },
    checkout: { status: "complete" },
  });
  await renderSetup(ME, false);
  fireEvent.click(screen.getByRole("radio", { name: "Restricted" }));
  fireEvent.click(screen.getByRole("button", { name: "Yearly" }));
  continueToBot();
  const computers = within(screen.getByRole("group", { name: "Computer" }));
  expect(computers.getByRole<HTMLInputElement>("radio", { name: "Cloud" }).checked).toBe(true);
  expect(computers.getByRole<HTMLInputElement>("radio", { name: "Confidential" }).disabled).toBe(
    true,
  );
  expect(computers.getAllByRole("radio").map((option) => option.getAttribute("value"))).toEqual([
    "confidential",
    "cloud",
    "container",
  ]);
  await submit();
  expect(mocks.subscribe).toHaveBeenCalledExactlyOnceWith({ planId: "restricted", term: "year" });
  expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({ computerType: "cloud" }));
});

test("Set up later opens the persistent assistant without billing, creation, or computer grants", async () => {
  const assistant = deferred<{ bot: Bot }>();
  mocks.workspaceAssistant.mockReturnValue(assistant.promise);
  const props = await renderSetup(ME, false);
  const skip = screen.getByRole("button", { name: "Set up later" });
  const requirement = document.getElementById(skip.getAttribute("aria-describedby") ?? "");
  expect(requirement?.textContent).toBe(
    "A subscription is required to send messages and start computers.",
  );
  await act(async () => {
    fireEvent.click(skip);
    fireEvent.click(skip);
  });
  expect(mocks.workspaceAssistant).toHaveBeenCalledOnce();
  await act(async () => {
    assistant.resolve({ bot: ASSISTANT });
  });
  expect(props.onComplete).toHaveBeenCalledExactlyOnceWith(ASSISTANT);
  expect(mocks.me).not.toHaveBeenCalled();
  expect(mocks.subscribe).not.toHaveBeenCalled();
  expect(mocks.create).not.toHaveBeenCalled();
  expect(mocks.start).not.toHaveBeenCalled();
  expect(mocks.computerStatus).not.toHaveBeenCalled();
  expectNoComputerGrant();
});

test.each(["javascript:alert(1)", "file:///test-checkout", "not a URL"])(
  "rejects invalid checkout destination %s before creating a bot",
  async (url) => {
    mocks.subscribe.mockResolvedValue({
      subscription: null,
      checkout: { status: "redirect", url },
    });
    const props = await renderSetup();
    await submit();
    expect(screen.getByRole("alert").textContent).toMatch(/Couldn’t finish setup/);
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.start).not.toHaveBeenCalled();
    expect(props.onComplete).not.toHaveBeenCalled();
  },
);

test.each([null, { ...ACTIVE, status: "expired" }, { ...ACTIVE, planId: "restricted" }])(
  "does not create when completed checkout fails to confirm the selected plan: %j",
  async (subscription) => {
    mocks.subscribe.mockResolvedValue({ subscription, checkout: { status: "complete" } });
    const props = await renderSetup();
    await submit();
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(mocks.create).not.toHaveBeenCalled();
    expect(props.onComplete).not.toHaveBeenCalled();
  },
);

test("a lost creation response recovers the new bot and ignores existing or parent matches", async () => {
  const existing = { ...BOT, id: "test-older-bot" };
  const parent = { ...BOT, id: "test-parent", isWorkspaceAssistant: true };
  mocks.list
    .mockResolvedValueOnce({ bots: [existing] })
    .mockResolvedValue({ bots: [existing, parent, BOT] });
  mocks.create.mockRejectedValueOnce(new Error("Create response lost"));
  const props = await renderSetup();
  await submit();
  expect(screen.getByRole("alert")).toBeTruthy();
  expect(screen.getByRole("group", { name: "Your bot" }).hasAttribute("disabled")).toBe(true);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Set up later" }).disabled).toBe(
    true,
  );
  mocks.me.mockResolvedValue({ ...ME, subscription: ACTIVE });
  await submit();
  expect(mocks.subscribe).toHaveBeenCalledOnce();
  expect(mocks.create).toHaveBeenCalledOnce();
  expect(mocks.computerStatus).not.toHaveBeenCalled();
  expect(mocks.start).not.toHaveBeenCalled();
  expect(props.onComplete).toHaveBeenCalledExactlyOnceWith(BOT);
});

test("an uncertain creation only rechecks empty results until the original bot appears", async () => {
  mocks.create.mockRejectedValueOnce(new Error("Create response lost before commit"));
  const props = await renderSetup();
  await submit();
  expect(mocks.create).toHaveBeenCalledOnce();
  mocks.me.mockResolvedValue({ ...ME, subscription: ACTIVE });

  // The original request may still be committing when this first read returns empty.
  await submit();
  expect(mocks.create).toHaveBeenCalledOnce();
  expect(mocks.subscribe).toHaveBeenCalledOnce();
  expect(mocks.computerStatus).not.toHaveBeenCalled();
  expect(props.onComplete).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Open workspace" })).toBeTruthy();
  expect(screen.getByRole("group", { name: "Your bot" }).hasAttribute("disabled")).toBe(true);

  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Check setup" }));
  });
  expect(mocks.list).toHaveBeenCalledTimes(3);
  expect(mocks.create).toHaveBeenCalledOnce();
  expect(mocks.subscribe).toHaveBeenCalledOnce();
  expect(props.onComplete).not.toHaveBeenCalled();

  mocks.list.mockResolvedValue({ bots: [BOT] });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Check setup" }));
  });
  expect(mocks.list).toHaveBeenCalledTimes(4);
  expect(mocks.create).toHaveBeenCalledOnce();
  expect(mocks.subscribe).toHaveBeenCalledOnce();
  expect(mocks.computerStatus).not.toHaveBeenCalled();
  expect(mocks.start).not.toHaveBeenCalled();
  expect(props.onComplete).toHaveBeenCalledExactlyOnceWith(BOT);
});

test("ambiguous lost-response recovery creates nothing else and offers the workspace", async () => {
  mocks.list
    .mockResolvedValueOnce({ bots: [] })
    .mockResolvedValue({ bots: [BOT, { ...BOT, id: "test-other-match" }] });
  mocks.create.mockRejectedValueOnce(new Error("Create response lost"));
  const props = await renderSetup();
  await submit();
  mocks.me.mockResolvedValue({ ...ME, subscription: ACTIVE });
  await submit();
  expect(screen.getByRole("alert").textContent).toMatch(/More than one matching bot/);
  expect(screen.getByRole("button", { name: "Open workspace" })).toBeTruthy();
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Create bot & open chat" }).disabled,
  ).toBe(true);
  expect(mocks.create).toHaveBeenCalledOnce();
  expect(mocks.computerStatus).not.toHaveBeenCalled();
  expect(props.onComplete).not.toHaveBeenCalled();
});

test("an explicit creation refusal unlocks choices so the selection can be corrected", async () => {
  mocks.create.mockRejectedValueOnce(new ORPCError("BAD_REQUEST"));
  await renderSetup();
  await submit();
  expect(screen.getByRole("group", { name: "Your bot" }).hasAttribute("disabled")).toBe(false);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Set up later" }).disabled).toBe(
    false,
  );
  fireEvent.click(screen.getByRole("button", { name: "Change plan" }));
  expect(screen.getByRole("group", { name: "Plan" }).hasAttribute("disabled")).toBe(false);
});

test("changing the plan preserves bot details and still requires explicit final submission", async () => {
  const props = await renderSetup();
  fireEvent.change(screen.getByRole("textbox", { name: "Name" }), {
    target: { value: "Research" },
  });
  fireEvent.click(screen.getByRole("radio", { name: "Local container" }));
  fireEvent.click(screen.getByRole("button", { name: "Change plan" }));
  expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1 }));
  expect(screen.queryByRole("textbox", { name: "Name" })).toBeNull();
  fireEvent.click(screen.getByRole("radio", { name: "Restricted" }));
  continueToBot();
  expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Name" }).value).toBe("Research");
  expect(screen.getByRole<HTMLInputElement>("radio", { name: "Local container" }).checked).toBe(
    true,
  );
  expect(screen.getByText("$19 USD for 1 month · No auto-renewal")).toBeTruthy();
  expect(mocks.subscribe).not.toHaveBeenCalled();
  expect(mocks.create).not.toHaveBeenCalled();
  expect(mocks.start).not.toHaveBeenCalled();
  expect(props.onComplete).not.toHaveBeenCalled();
});

test("an account change stops setup before any purchase or creation", async () => {
  mocks.me.mockResolvedValue({ ...ME, userId: "test-other-user" });
  const props = await renderSetup();
  await submit();
  expect(screen.getByRole("alert")).toBeTruthy();
  expect(mocks.subscribe).not.toHaveBeenCalled();
  expect(mocks.create).not.toHaveBeenCalled();
  expect(props.onSubscriptionChange).not.toHaveBeenCalled();
  expect(props.onComplete).not.toHaveBeenCalled();
});

test("availability failure is retryable and blocks setup until the real configuration arrives", async () => {
  mocks.systemStatus.mockRejectedValueOnce(new Error("Unavailable"));
  await renderSetup();
  expect(screen.getByRole("alert").textContent).toMatch(/Couldn’t check available computers/);
  await submit();
  expect(mocks.subscribe).not.toHaveBeenCalled();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  });
  expect(mocks.systemStatus).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Subscribe & open chat" }).disabled,
  ).toBe(false);
  fireEvent.change(screen.getByRole("textbox", { name: "Name" }), { target: { value: "  " } });
  await submit();
  expect(mocks.subscribe).not.toHaveBeenCalled();
});
