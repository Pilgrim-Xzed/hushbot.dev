import type { AgentCard, Bot, CreateAgentCardResult } from "@hush/contracts";
import { ORPCError } from "@orpc/client";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { AgentResources } from "./AgentResources";
import { ComputerAccount } from "./ComputerAccount";
import { ConnectApps } from "./ConnectApps";
import { useWorkspaceCards } from "./lib/workspace-cards";

const rpc = vi.hoisted(() => ({
  agentMail: {
    get: vi.fn(),
    create: vi.fn(),
    assign: vi.fn(),
    availableInboxes: vi.fn(),
    threads: vi.fn(),
    thread: vi.fn(),
  },
  agentCards: {
    status: vi.fn(),
    ensureSandbox: vi.fn(),
    setup: vi.fn(),
    refreshSetup: vi.fn(),
    continueSetup: vi.fn(),
    list: vi.fn(),
    create: vi.fn(),
    assign: vi.fn(),
  },
}));
vi.mock("./lib/rpc", () => ({ rpc }));
const ROOT: Bot = {
  id: "resources-root",
  name: "Scout",
  character: "scout",
  computerType: "container",
  description: "",
  createdAt: "2026-01-01T00:00:00.000Z",
};
const OTHER: Bot = { ...ROOT, id: "resources-other", name: "Archive" };
const CHILD: Bot = {
  ...ROOT,
  id: "resources-child",
  parentBotId: ROOT.id,
  name: "Instagram",
  task: "Plan posts.",
};
const STATUS = {
  available: true,
  mode: "sandbox",
  setupConfigured: true,
  connected: true,
  onboardingStatus: "completed",
};
const CARD: AgentCard = {
  id: "test-card",
  last4: "4242",
  expiry: "12/29",
  limitCents: 2500,
  balanceCents: 2500,
  status: "open",
  type: "single_use",
  assignedBotIds: [ROOT.id],
  testMode: true,
};
const EMPTY_RESULT = { card: null, gate: null, actionUrl: null, retryAfterSeconds: null };
const bots = [CHILD, ROOT, OTHER];
const OWNER = "resource-test-account";
function ResourceHarness({ onClose = vi.fn() }: { onClose?: () => void }) {
  const cards = useWorkspaceCards(OWNER);
  return (
    <>
      <ComputerAccount
        bot={ROOT}
        bots={bots}
        model={cards}
        onCards={() => {}}
        onMailbox={() => {}}
      />
      <AgentResources bots={bots} cards={cards} onClose={onClose} />
    </>
  );
}
const renderResources = () => render(<ResourceHarness />);

beforeEach(() => {
  vi.resetAllMocks();
  sessionStorage.clear();
  rpc.agentMail.get.mockResolvedValue({ available: true, mailbox: null });
  rpc.agentMail.create.mockResolvedValue({
    mailbox: { id: "inbox-one", address: "scout@agentmail.example" },
  });
  rpc.agentMail.threads.mockResolvedValue({ threads: [] });
  rpc.agentMail.thread.mockResolvedValue({ messages: [] });
  rpc.agentMail.availableInboxes.mockResolvedValue({ inboxes: [] });
  rpc.agentCards.status.mockResolvedValue(STATUS);
  rpc.agentCards.ensureSandbox.mockResolvedValue({ card: CARD });
  rpc.agentCards.list.mockResolvedValue({ cards: [] });
  rpc.agentCards.refreshSetup.mockResolvedValue(STATUS);
  rpc.agentCards.create.mockResolvedValue({ ...EMPTY_RESULT, card: CARD });
  rpc.agentCards.assign.mockResolvedValue({ ok: true });
});
afterEach(cleanup);

test("Connect apps routes agent resources to a task's parent without connecting a browser app", () => {
  const onResources = vi.fn();
  const onConnect = vi.fn();
  render(
    <ConnectApps
      bots={bots}
      selectedBotId={CHILD.id}
      onResources={onResources}
      onConnect={onConnect}
      onClose={vi.fn()}
      onCreateBot={vi.fn()}
    />,
  );
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "agent email" } });
  expect(screen.getAllByRole("listitem")).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Manage Agent email" }));
  expect(onResources).toHaveBeenCalledExactlyOnceWith(ROOT.id, "mailbox");
  expect(onConnect).not.toHaveBeenCalled();
});

test("unconfigured cards stay disabled and do not fetch account data", async () => {
  rpc.agentCards.status.mockResolvedValue({ ...STATUS, available: false, connected: false });
  renderResources();
  await screen.findByText("Agentcard needs to be configured for this workspace.");
  expect(rpc.agentCards.list).not.toHaveBeenCalled();
  expect(rpc.agentCards.setup).not.toHaveBeenCalled();
});

test("card setup exposes an explicit hosted link and refreshes only after owner action", async () => {
  rpc.agentCards.status.mockResolvedValue({
    ...STATUS,
    mode: "production",
    connected: false,
    onboardingStatus: null,
  });
  rpc.agentCards.setup.mockResolvedValue({ url: "https://agentcard.example/setup" });
  renderResources();
  fireEvent.click(await screen.findByRole("button", { name: "Set up Agentcard" }));
  const link = await screen.findByRole<HTMLAnchorElement>("link", {
    name: "Continue on Agentcard ↗",
  });
  expect(link.href).toBe("https://agentcard.example/setup");
  expect(link.target).toBe("_blank");
  expect(link.rel).toBe("noopener noreferrer");
  expect(rpc.agentCards.refreshSetup).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "I completed setup" }));
  await screen.findByRole("button", { name: "New card" });
  expect(rpc.agentCards.refreshSetup).toHaveBeenCalledOnce();
});

test("unsafe provider setup links cannot become clickable links", async () => {
  rpc.agentCards.status.mockResolvedValue({ ...STATUS, mode: "production", connected: false });
  rpc.agentCards.setup.mockResolvedValue({ url: "javascript:alert(1)" });
  renderResources();
  fireEvent.click(await screen.findByRole("button", { name: "Set up Agentcard" }));
  await screen.findByRole("alert");
  expect(screen.queryByRole("link")).toBeNull();
});

test("card creation validates cents, reviews limits, and issues only after explicit confirmation", async () => {
  renderResources();
  fireEvent.click(await screen.findByRole("button", { name: "New card" }));
  const amount = screen.getByRole("textbox", { name: "Card limit (USD)" });
  fireEvent.change(amount, { target: { value: "0.99" } });
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Review card" }).disabled).toBe(
    true,
  );
  fireEvent.change(amount, { target: { value: "40.25" } });
  fireEvent.click(screen.getByRole("radio", { name: /Multiple use/ }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Scout" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Archive" }));
  expect(screen.queryByRole("checkbox", { name: "Instagram" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Review card" }));
  expect(screen.getByText("$40.25 USD")).toBeTruthy();
  expect(screen.getByText("Creates a test card. No real funds are used.")).toBeTruthy();
  expect(rpc.agentCards.create).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Create test card" }));
  await screen.findByText("Test card ending 4242 created.");
  expect(rpc.agentCards.create).toHaveBeenCalledExactlyOnceWith({
    botIds: [OTHER.id, ROOT.id].sort(),
    amountCents: 4025,
    type: "multi_use",
    clientNonce: expect.any(String),
  });
});

test("an uncertain card request retains its nonce across dialog reopening", async () => {
  rpc.agentCards.create.mockRejectedValueOnce(new Error("offline"));
  let view = renderResources();
  fireEvent.click(await screen.findByRole("button", { name: "New card" }));
  fireEvent.click(screen.getByRole("button", { name: "Review card" }));
  fireEvent.click(screen.getByRole("button", { name: "Create test card" }));
  await screen.findByRole("alert");
  const original = rpc.agentCards.create.mock.calls[0]?.[0];
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Edit details" }).disabled).toBe(
    true,
  );
  view.unmount();
  view = renderResources();
  fireEvent.click(await screen.findByRole("button", { name: "Retry card request" }));
  await screen.findByText("Test card ending 4242 created.");
  expect(rpc.agentCards.create).toHaveBeenLastCalledWith(original);
  view.unmount();
});

test("card requests block repeat issuance, bot switching and dialog dismissal until settled", async () => {
  let resolve!: (value: CreateAgentCardResult) => void;
  rpc.agentCards.create.mockImplementation(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  const onClose = vi.fn();
  render(<ResourceHarness onClose={onClose} />);
  fireEvent.click(await screen.findByRole("button", { name: "New card" }));
  fireEvent.click(screen.getByRole("button", { name: "Review card" }));
  fireEvent.click(screen.getByRole("button", { name: "Create test card" }));
  fireEvent.click(screen.getByRole("button", { name: "Creating…" }));
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  expect(onClose).not.toHaveBeenCalled();
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Close agent resources" }).disabled,
  ).toBe(true);
  expect(rpc.agentCards.create).toHaveBeenCalledOnce();
  await act(async () => resolve({ ...EMPTY_RESULT, card: CARD }));
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Close agent resources" }).disabled,
  ).toBe(false);
});

test("workspace cards can be assigned to several roots and left workspace-only", async () => {
  rpc.agentCards.list.mockResolvedValue({ cards: [{ ...CARD, assignedBotIds: [] }] });
  renderResources();
  expect(screen.queryByRole("combobox")).toBeNull();
  fireEvent.click(await screen.findByRole("button", { name: "Assign bots to card 4242" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Scout" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Archive" }));
  fireEvent.click(screen.getByRole("button", { name: "Save assignment" }));
  await waitFor(() =>
    expect(rpc.agentCards.assign).toHaveBeenCalledExactlyOnceWith({
      cardId: CARD.id,
      botIds: [ROOT.id, OTHER.id].sort(),
    }),
  );
  await screen.findByText("Across 1 assigned card");
  fireEvent.click(screen.getByRole("button", { name: "Assign bots to card 4242" }));
  fireEvent.click(screen.getByRole("button", { name: "Keep workspace only" }));
  fireEvent.click(screen.getByRole("button", { name: "Save assignment" }));
  await waitFor(() =>
    expect(rpc.agentCards.assign).toHaveBeenLastCalledWith({ cardId: CARD.id, botIds: [] }),
  );
  expect(screen.getAllByText("Workspace only").length).toBeGreaterThan(0);
});

test("a previously confirmed request resumes after an app-window reload without a new nonce", async () => {
  const pending = {
    botIds: [OTHER.id],
    amountCents: 3200,
    type: "single_use",
    clientNonce: "reload-stable-request",
  };
  sessionStorage.setItem(`hush.pending-workspace-card.${OWNER}`, JSON.stringify(pending));
  rpc.agentCards.create.mockResolvedValue({
    ...EMPTY_RESULT,
    card: { ...CARD, assignedBotIds: [OTHER.id] },
  });
  renderResources();
  fireEvent.click(await screen.findByRole("button", { name: "Retry card request" }));
  await screen.findByText("Test card ending 4242 created.");
  expect(rpc.agentCards.create).toHaveBeenCalledExactlyOnceWith(pending);
  expect(sessionStorage.getItem(`hush.pending-workspace-card.${OWNER}`)).toBeNull();
});

test("a funding gate reports the next step without issuing again or losing the reviewed request", async () => {
  rpc.agentCards.status.mockResolvedValue({ ...STATUS, mode: "production" });
  rpc.agentCards.create.mockResolvedValueOnce({ ...EMPTY_RESULT, gate: "insufficient_balance" });
  renderResources();
  fireEvent.click(await screen.findByRole("button", { name: "New card" }));
  fireEvent.click(screen.getByRole("button", { name: "Review card" }));
  expect(screen.getByText(/Creating this card reserves/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Create card" }));
  await screen.findByText(
    "Your Agentcard balance is too low. Add funds in Agentcard, then try again.",
  );
  expect(rpc.agentCards.create).toHaveBeenCalledOnce();
  expect(rpc.agentCards.continueSetup).not.toHaveBeenCalled();
  const reviewed = rpc.agentCards.create.mock.calls[0]?.[0];
  fireEvent.click(screen.getByRole("button", { name: "Retry card request" }));
  await screen.findByText("Test card ending 4242 created.");
  expect(rpc.agentCards.create).toHaveBeenLastCalledWith(reviewed);
});

test("configured credentials without hosted setup cannot activate cards or promise a connected account", async () => {
  rpc.agentCards.status.mockResolvedValue({
    ...STATUS,
    connected: false,
    mode: "production",
    setupConfigured: false,
    onboardingStatus: null,
  });
  renderResources();
  await screen.findByRole("heading", { name: "Agentcard setup pending" });
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Setup unavailable" }).disabled,
  ).toBe(true);
  expect(screen.queryByRole("button", { name: "Set up Agentcard" })).toBeNull();
  expect(screen.queryByRole("button", { name: "New card" })).toBeNull();
  expect(screen.queryByRole("link")).toBeNull();
  expect(rpc.agentCards.setup).not.toHaveBeenCalled();
  expect(rpc.agentCards.list).not.toHaveBeenCalled();
  expect(rpc.agentCards.create).not.toHaveBeenCalled();
});

test("sandbox starts once, shows preparation, then shares a workspace card with the sidebar", async () => {
  rpc.agentCards.status.mockResolvedValue({
    ...STATUS,
    setupConfigured: false,
    connected: false,
    onboardingStatus: null,
  });
  let finish!: (result: { card: AgentCard }) => void;
  rpc.agentCards.ensureSandbox.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const card = { ...CARD, assignedBotIds: [], limitCents: 10000, balanceCents: 10000 };
  rpc.agentCards.list.mockResolvedValue({ cards: [card] });
  renderResources();
  await screen.findByText("Preparing your test card…");
  expect(screen.getByText("Preparing sandbox card…")).toBeTruthy();
  expect(rpc.agentCards.list).not.toHaveBeenCalled();
  expect(rpc.agentCards.ensureSandbox).toHaveBeenCalledOnce();
  await act(async () => finish({ card }));
  await screen.findByText("1 workspace card available");
  expect(
    within(screen.getByRole("region", { name: "Scout account" })).queryByText("$100.00"),
  ).toBeNull();
  expect(screen.queryByRole("combobox")).toBeNull();
  expect(rpc.agentCards.list).toHaveBeenCalledOnce();
  expect(rpc.agentCards.ensureSandbox).toHaveBeenCalledOnce();
  expect(rpc.agentCards.status).toHaveBeenCalledOnce();
});

test("failed sandbox preparation never loops and retries only on an explicit click", async () => {
  rpc.agentCards.status.mockResolvedValue({ ...STATUS, connected: false });
  rpc.agentCards.ensureSandbox.mockRejectedValueOnce(new Error("unavailable"));
  renderResources();
  await screen.findByRole("alert");
  expect(rpc.agentCards.ensureSandbox).toHaveBeenCalledOnce();
  expect(rpc.agentCards.create).not.toHaveBeenCalled();
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Try again" }));
  await screen.findByRole("button", { name: "New card" });
  expect(rpc.agentCards.ensureSandbox).toHaveBeenCalledTimes(2);
});

test("production and missing configuration never auto-provision or issue cards", async () => {
  rpc.agentCards.status.mockResolvedValue({
    ...STATUS,
    mode: "production",
    connected: false,
    setupConfigured: false,
  });
  const view = renderResources();
  await screen.findByRole("button", { name: "Setup unavailable" });
  expect(rpc.agentCards.ensureSandbox).not.toHaveBeenCalled();
  expect(rpc.agentCards.create).not.toHaveBeenCalled();
  view.unmount();
  rpc.agentCards.status.mockResolvedValue({
    ...STATUS,
    mode: null,
    available: false,
    connected: false,
  });
  renderResources();
  await screen.findByRole("button", { name: "Not connected" });
  expect(rpc.agentCards.ensureSandbox).not.toHaveBeenCalled();
});

test("creating a workspace-only card reviews an empty assignment without granting all bots", async () => {
  renderResources();
  fireEvent.click(await screen.findByRole("button", { name: "New card" }));
  fireEvent.click(screen.getByRole("button", { name: "Review card" }));
  expect(screen.getByText("Workspace only")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Create test card" }));
  await screen.findByText("Test card ending 4242 created.");
  expect(rpc.agentCards.create).toHaveBeenCalledExactlyOnceWith({
    botIds: [],
    amountCents: 2500,
    type: "single_use",
    clientNonce: expect.any(String),
  });
});

test("provider sandbox setup pending never implies an issued card", async () => {
  rpc.agentCards.status.mockResolvedValue({ ...STATUS, connected: false });
  rpc.agentCards.ensureSandbox.mockRejectedValue(new ORPCError("SANDBOX_VERIFICATION_PENDING"));
  renderResources();
  await screen.findByText(
    "Agentcard hasn’t approved sandbox verification yet. No card has been issued.",
  );
  expect(screen.getByRole("heading", { name: "Sandbox verification pending" })).toBeTruthy();
  expect(screen.getByRole("region", { name: "Scout account" }).textContent).toContain(
    "Sandbox verification pending",
  );
  expect(rpc.agentCards.list).not.toHaveBeenCalled();
  expect(screen.queryByText(/4242/)).toBeNull();
});

test("a pending default card does not hide existing cards in a connected sandbox", async () => {
  rpc.agentCards.status.mockResolvedValue(STATUS);
  rpc.agentCards.ensureSandbox.mockRejectedValue(new ORPCError("SANDBOX_VERIFICATION_PENDING"));
  rpc.agentCards.list.mockResolvedValue({ cards: [CARD] });
  renderResources();
  await screen.findByText("Test card ···· 4242");
  expect(
    screen.getByText(
      "Agentcard hasn’t approved sandbox verification yet. No card has been issued.",
    ),
  ).toBeTruthy();
  expect(rpc.agentCards.list).toHaveBeenCalledOnce();
  expect(rpc.agentCards.ensureSandbox).toHaveBeenCalledOnce();
});

test("sandbox payment setup pending is distinct from verification and transport failures", async () => {
  rpc.agentCards.status.mockResolvedValue({ ...STATUS, connected: false });
  rpc.agentCards.ensureSandbox.mockRejectedValue(new ORPCError("SANDBOX_PAYMENT_PENDING"));
  renderResources();
  await screen.findByRole("heading", { name: "Sandbox payment setup pending" });
  expect(screen.queryByRole("heading", { name: "Sandbox verification pending" })).toBeNull();
  expect(screen.queryByText(/4242/)).toBeNull();
  expect(rpc.agentCards.list).not.toHaveBeenCalled();
});
