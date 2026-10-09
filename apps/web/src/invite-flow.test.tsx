import type { Me, TeamSummary } from "@hush/contracts";
import { ORPCError } from "@orpc/client";
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "./App";
import { disarmSignedOut } from "./lib/auth-events";
import { FakeChannel } from "./test-support";

const auth = vi.hoisted(() => ({
  me: vi.fn(),
  login: vi.fn(),
  logout: vi.fn(),
  onboard: vi.fn(),
  confirmBackup: vi.fn(),
}));
const teams = vi.hoisted(() => ({ join: vi.fn(), create: vi.fn() }));
const bots = vi.hoisted(() => ({ list: vi.fn(), workspaceAssistant: vi.fn() }));
const billing = vi.hoisted(() => ({ subscribe: vi.fn() }));
vi.mock("./lib/rpc", () => ({ rpc: { auth, teams, bots, billing } }));
vi.mock("./screens/Home", () => ({
  Home: (props: { me: Me; initialArea?: string; onSignOut: () => void }) => (
    <main aria-label="Test home">
      <p>{props.me.userId}</p>
      <p>{props.initialArea === "team" ? "Team area" : "Bots area"}</p>
      <input aria-label="Draft" />
      <button type="button" onClick={() => props.onSignOut()}>
        Sign out
      </button>
    </main>
  ),
}));

vi.mock("./screens/QuickSetup", () => ({
  QuickSetup: (props: { me: Me }) => (
    <main aria-label="Test quick setup">
      <p>{props.me.team?.name}</p>
    </main>
  ),
}));

// Public test fixtures only; invitation/account credentials are intentionally fake.
const TOKEN = "A".repeat(43);
const NEXT_TOKEN = "B".repeat(43);
const ACCOUNT_NUMBER = "0123-4567-89AB-CDEF-GHJK-MNPQ";
const CREATED_AT = "2026-01-01T00:00:00.000Z";
const ME: Me = {
  userId: "test-account-a",
  createdAt: CREATED_AT,
  backupConfirmed: true,
  team: { id: "test-owned-team-a", name: "Private workspace", createdAt: CREATED_AT },
  subscription: null,
};
const OTHER_ME: Me = {
  ...ME,
  userId: "test-account-b",
  team: { id: "test-owned-team-b", name: "Another workspace", createdAt: CREATED_AT },
};
const JOINED_TEAM: TeamSummary = {
  id: "test-joined-team",
  name: "Shared ideas",
  createdAt: CREATED_AT,
  role: "member",
  memberCount: 2,
};

/** Lets every pending promise settle, as React's async `act` did. */
function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function startWithInvite(token = TOKEN) {
  window.history.replaceState(null, "", `/#invite=${token}`);
  render(() => <App />);
}

function navigateToInvite(token = TOKEN) {
  const oldURL = window.location.href;
  window.history.replaceState(null, "", `/#invite=${token}`);
  window.dispatchEvent(new HashChangeEvent("hashchange", { oldURL, newURL: window.location.href }));
}

async function switchAccount(me: Me) {
  auth.me.mockResolvedValue(me);
  const otherTab = new BroadcastChannel("hush-auth");
  otherTab.postMessage("changed");
  await settle();
  otherTab.close();
}

beforeEach(() => {
  vi.resetAllMocks();
  disarmSignedOut();
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState(null, "", "/");
  FakeChannel.open = [];
  vi.stubGlobal("BroadcastChannel", FakeChannel);
  auth.me.mockResolvedValue(ME);
  auth.login.mockResolvedValue({ ok: true });
  auth.logout.mockResolvedValue({ ok: true });
  auth.confirmBackup.mockResolvedValue({ ok: true });
  auth.onboard.mockResolvedValue({ accountNumber: ACCOUNT_NUMBER });
  teams.join.mockResolvedValue({ team: JOINED_TEAM });
  teams.create.mockResolvedValue({ team: ME.team });
  bots.list.mockResolvedValue({ bots: [{ id: "existing-bot" }] });
  bots.workspaceAssistant.mockResolvedValue({
    bot: {
      id: "workspace-assistant",
      name: "Hush",
      description: "Your workspace assistant",
      character: "hush",
      computerType: "container",
      createdAt: CREATED_AT,
      isWorkspaceAssistant: true,
    },
  });
});

afterEach(() => {
  cleanup();
  disarmSignedOut();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
  localStorage.clear();
  sessionStorage.clear();
});

test("a signed-in invitation is removed from the URL and joins only after an explicit action", async () => {
  startWithInvite();
  const join = await screen.findByRole("button", { name: "Join team" });
  expect(window.location.hash).toBe("");
  expect(window.location.href).not.toContain(TOKEN);
  expect(teams.join).not.toHaveBeenCalled();
  expect(document.body.textContent).not.toContain(TOKEN);
  expect(localStorage.length).toBe(0);
  expect(sessionStorage.length).toBe(0);
  fireEvent.click(join);
  expect(await screen.findByRole("heading", { name: "You’re in." })).toBeTruthy();
  expect(teams.join).toHaveBeenCalledExactlyOnceWith({ token: TOKEN });
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  expect(await screen.findByText("Team area")).toBeTruthy();
  expect(screen.getByText(ME.userId)).toBeTruthy();
  expect(teams.create).not.toHaveBeenCalled();
});

test("a guest invitation survives login without storing the token or joining automatically", async () => {
  auth.me.mockRejectedValueOnce(new ORPCError("UNAUTHORIZED")).mockResolvedValue(ME);
  startWithInvite();
  fireEvent.click(await screen.findByRole("button", { name: "I have a number" }));
  expect(window.location.hash).toBe("");
  fireEvent.input(screen.getByLabelText("Account number"), { target: { value: ACCOUNT_NUMBER } });
  fireEvent.click(screen.getByRole("button", { name: "Unlock" }));
  const join = await screen.findByRole("button", { name: "Join team" });
  expect(auth.login).toHaveBeenCalledExactlyOnceWith({ accountNumber: ACCOUNT_NUMBER });
  expect(teams.join).not.toHaveBeenCalled();
  expect(localStorage.length).toBe(0);
  expect(sessionStorage.length).toBe(0);
  fireEvent.click(join);
  await screen.findByRole("heading", { name: "You’re in." });
  expect(teams.join).toHaveBeenCalledExactlyOnceWith({ token: TOKEN });
});

test("an account without a confirmed backup must unlock before accepting", async () => {
  auth.me.mockResolvedValueOnce({ ...ME, backupConfirmed: false }).mockResolvedValue(ME);
  startWithInvite();
  const number = await screen.findByLabelText("Account number");
  expect(screen.queryByRole("button", { name: "Join team" })).toBeNull();
  expect(teams.join).not.toHaveBeenCalled();
  fireEvent.input(number, { target: { value: ACCOUNT_NUMBER } });
  fireEvent.click(screen.getByRole("button", { name: "Unlock" }));
  expect(await screen.findByRole("button", { name: "Join team" })).toBeTruthy();
  expect(teams.join).not.toHaveBeenCalled();
});

test("accepting a membership opens compact setup for a new account's separate workspace", async () => {
  auth.me.mockResolvedValue({ ...ME, team: null });
  startWithInvite();
  fireEvent.click(await screen.findByRole("button", { name: "Join team" }));
  expect(teams.create).not.toHaveBeenCalled();
  expect(bots.workspaceAssistant).not.toHaveBeenCalled();
  await screen.findByRole("heading", { name: "You’re in." });
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  expect(await screen.findByRole("main", { name: "Test quick setup" })).toBeTruthy();
  expect(screen.queryByLabelText("Workspace name")).toBeNull();
  expect(teams.create).toHaveBeenCalledExactlyOnceWith({ name: "My workspace" });
  expect(bots.workspaceAssistant).not.toHaveBeenCalled();
  expect(billing.subscribe).not.toHaveBeenCalled();
});

test("skipping an invitation prepares a missing private workspace without joining", async () => {
  auth.me.mockResolvedValue({ ...ME, team: null });
  startWithInvite();
  fireEvent.click(await screen.findByRole("button", { name: "Not now" }));
  await screen.findByRole("main", { name: "Test quick setup" });
  expect(teams.create).toHaveBeenCalledExactlyOnceWith({ name: "My workspace" });
  expect(bots.workspaceAssistant).not.toHaveBeenCalled();
  expect(teams.join).not.toHaveBeenCalled();
  expect(billing.subscribe).not.toHaveBeenCalled();
});

test("a newly created account keeps its invitation through backup before automatic workspace setup", async () => {
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({ matches: true })),
  );
  auth.me.mockRejectedValueOnce(new ORPCError("UNAUTHORIZED"));
  startWithInvite();
  fireEvent.click(await screen.findByRole("button", { name: "New account" }));
  await screen.findByDisplayValue(ACCOUNT_NUMBER);
  auth.me.mockResolvedValue({ ...ME, team: null });
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  await screen.findByRole("button", { name: "Join team" });
  expect(auth.confirmBackup).toHaveBeenCalledOnce();
  expect(auth.onboard).toHaveBeenCalledOnce();
  expect(screen.queryByDisplayValue(ACCOUNT_NUMBER)).toBeNull();
  expect(teams.create).not.toHaveBeenCalled();
  expect(bots.workspaceAssistant).not.toHaveBeenCalled();
  expect(teams.join).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Not now" }));
  await screen.findByRole("main", { name: "Test quick setup" });
  expect(teams.create).toHaveBeenCalledExactlyOnceWith({ name: "My workspace" });
  expect(bots.workspaceAssistant).not.toHaveBeenCalled();
  expect(teams.join).not.toHaveBeenCalled();
  expect(localStorage.length).toBe(0);
  expect(sessionStorage.length).toBe(0);
});

test("a new invitation cannot be dismissed by an earlier preparation response", async () => {
  const pending = deferred<{ team: Me["team"] }>();
  auth.me.mockResolvedValue({ ...ME, team: null });
  teams.create.mockReturnValueOnce(pending.promise);
  render(() => <App />);
  await screen.findByText("Preparing your workspace…");
  navigateToInvite();
  await settle();
  await screen.findByRole("button", { name: "Join team" });
  pending.resolve({ team: ME.team });
  await settle();
  expect(screen.getByRole("button", { name: "Join team" })).toBeTruthy();
  expect(bots.workspaceAssistant).not.toHaveBeenCalled();
  expect(teams.join).not.toHaveBeenCalled();
});

test("query parameters never become invitation credentials", async () => {
  window.history.replaceState(null, "", `/?invite=${TOKEN}`);
  render(() => <App />);
  expect(await screen.findByRole("main", { name: "Test home" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Join team" })).toBeNull();
  expect(teams.join).not.toHaveBeenCalled();
});

test("a transient join failure retries the same invitation", async () => {
  teams.join
    .mockRejectedValueOnce(new Error("Offline test failure"))
    .mockResolvedValue({ team: JOINED_TEAM });
  startWithInvite();
  fireEvent.click(await screen.findByRole("button", { name: "Join team" }));
  expect((await screen.findByRole("alert")).textContent).toBe("Couldn’t join the team. Try again.");
  fireEvent.click(screen.getByRole("button", { name: "Join team" }));
  expect(await screen.findByRole("heading", { name: "You’re in." })).toBeTruthy();
  expect(teams.join.mock.calls).toEqual([[{ token: TOKEN }], [{ token: TOKEN }]]);
  expect(screen.queryByRole("alert")).toBeNull();
});

test.each(["NOT_FOUND", "CONFLICT", "BAD_REQUEST"] as const)(
  "an unavailable invitation reports a safe message for %s",
  async (code) => {
    teams.join.mockRejectedValue(new ORPCError(code));
    startWithInvite();
    fireEvent.click(await screen.findByRole("button", { name: "Join team" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "This invitation is no longer available. Ask for a new link.",
    );
    expect(document.body.textContent).not.toContain(TOKEN);
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    expect(await screen.findByRole("main", { name: "Test home" })).toBeTruthy();
  },
);

test("a pending join blocks duplicate requests and cannot be dismissed", async () => {
  const pending = deferred<{ team: TeamSummary }>();
  teams.join.mockReturnValue(pending.promise);
  startWithInvite();
  const join = await screen.findByRole<HTMLButtonElement>("button", { name: "Join team" });
  fireEvent.click(join);
  fireEvent.click(join);
  expect(teams.join).toHaveBeenCalledOnce();
  expect(join.disabled).toBe(true);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Not now" }).disabled).toBe(true);
  pending.resolve({ team: JOINED_TEAM });
  await settle();
  expect(await screen.findByRole("heading", { name: "You’re in." })).toBeTruthy();
});

test("a same-page invitation is captured after mount and keeps the existing draft on cancel", async () => {
  render(() => <App />);
  const draft = await screen.findByRole<HTMLInputElement>("textbox", { name: "Draft" });
  fireEvent.input(draft, { target: { value: "Unsent private thought" } });
  navigateToInvite();
  await settle();
  expect(await screen.findByRole("button", { name: "Join team" })).toBeTruthy();
  expect(window.location.hash).toBe("");
  expect(teams.join).not.toHaveBeenCalled();
  expect(draft.isConnected).toBe(true);
  expect(screen.queryByRole("textbox", { name: "Draft" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Not now" }));
  expect(await screen.findByRole("textbox", { name: "Draft" })).toBe(draft);
  expect(draft.value).toBe("Unsent private thought");
});

test("a new invitation in the same tab resets old success and submits the new token", async () => {
  startWithInvite();
  fireEvent.click(await screen.findByRole("button", { name: "Join team" }));
  await screen.findByRole("heading", { name: "You’re in." });
  navigateToInvite(NEXT_TOKEN);
  await settle();
  expect(await screen.findByRole("button", { name: "Join team" })).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "You’re in." })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Join team" }));
  await screen.findByRole("heading", { name: "You’re in." });
  expect(teams.join).toHaveBeenLastCalledWith({ token: NEXT_TOKEN });
});

test("a cross-account change discards invitation success from the previous account", async () => {
  startWithInvite();
  fireEvent.click(await screen.findByRole("button", { name: "Join team" }));
  await screen.findByRole("heading", { name: "You’re in." });
  await switchAccount(OTHER_ME);
  expect(await screen.findByRole("button", { name: "Join team" })).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "You’re in." })).toBeNull();
  expect(document.body.textContent).not.toContain(JOINED_TEAM.name);
  fireEvent.click(screen.getByRole("button", { name: "Not now" }));
  expect(await screen.findByText(OTHER_ME.userId)).toBeTruthy();
});

test("a join response from the previous account cannot mark the new account as joined", async () => {
  const pending = deferred<{ team: TeamSummary }>();
  teams.join.mockReturnValue(pending.promise);
  startWithInvite();
  fireEvent.click(await screen.findByRole("button", { name: "Join team" }));
  await switchAccount(OTHER_ME);
  expect(await screen.findByRole("button", { name: "Join team" })).toBeTruthy();
  pending.resolve({ team: JOINED_TEAM });
  await settle();
  expect(screen.queryByRole("heading", { name: "You’re in." })).toBeNull();
  expect(document.body.textContent).not.toContain(JOINED_TEAM.name);
});

test("a cross-account change discards the previous account's draft", async () => {
  render(() => <App />);
  const oldDraft = await screen.findByRole<HTMLInputElement>("textbox", { name: "Draft" });
  fireEvent.input(oldDraft, { target: { value: "Only account A can see this" } });
  await switchAccount(OTHER_ME);
  await waitFor(() => expect(screen.getByText(OTHER_ME.userId)).toBeTruthy());
  const newDraft = screen.getByRole<HTMLInputElement>("textbox", { name: "Draft" });
  expect(newDraft).not.toBe(oldDraft);
  expect(newDraft.value).toBe("");
  expect(oldDraft.isConnected).toBe(false);
});
