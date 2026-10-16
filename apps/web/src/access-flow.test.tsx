import type { Bot, Me } from "@hush/contracts";
import { ORPCError } from "@orpc/client";
import { cleanup, fireEvent, render, screen, within } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "./App";
import { reportUnauthorized } from "./lib/auth-events";
import { PENDING_SENDS_KEY } from "./lib/pending-sends";
import { FakeChannel } from "./test-support";

const auth = vi.hoisted(() => ({
  me: vi.fn(),
  onboard: vi.fn(),
  login: vi.fn(),
  logout: vi.fn(),
  confirmBackup: vi.fn(),
}));
const teams = vi.hoisted(() => ({ create: vi.fn() }));
const bots = vi.hoisted(() => ({ list: vi.fn(), workspaceAssistant: vi.fn() }));
const setup = vi.hoisted(() => ({ render: vi.fn() }));
const billing = vi.hoisted(() => ({ subscribe: vi.fn() }));

vi.mock("./lib/rpc", () => ({ rpc: { auth, teams, bots, billing } }));
vi.mock("./screens/Home", () => ({
  Home: (props: {
    me: Me;
    initialCreating?: boolean;
    initialBotId?: string;
    initialComputerOpen?: boolean;
    onPlans: () => void;
    onSignOut: () => void;
  }) => (
    <main aria-label="Test home">
      {props.initialCreating ? (
        <input aria-label="Bot name" placeholder="Name your bot" />
      ) : (
        <p>Home</p>
      )}
      <p>{props.me.team?.name}</p>
      <p>{props.initialBotId ? `Selected ${props.initialBotId}` : "Default selection"}</p>
      <p>{props.initialComputerOpen ? "Computer sidebar open" : "Computer sidebar closed"}</p>
      <p>{props.me.subscription ? `Plan ${props.me.subscription.planId}` : "No plan"}</p>
      <input aria-label="Draft" />
      <button type="button" onClick={() => props.onPlans()}>
        Plans
      </button>
      <button type="button" onClick={() => props.onSignOut()}>
        Sign out
      </button>
    </main>
  ),
}));

type SetupProps = {
  me: Me;
  onComplete: (bot?: Bot) => void;
  onSubscriptionChange: (subscription: Me["subscription"]) => void;
};
vi.mock("./screens/QuickSetup", () => ({
  QuickSetup: (props: SetupProps) => {
    setup.render(props);
    return (
      <main aria-label="Test quick setup">
        <p>{props.me.team?.name}</p>
        <p>{props.me.subscription ? `Plan ${props.me.subscription.planId}` : "No plan"}</p>
        <button type="button" onClick={() => props.onSubscriptionChange(SUBSCRIPTION)}>
          Apply chosen plan
        </button>
        <button type="button" onClick={() => props.onComplete()}>
          Open chat
        </button>
        <button type="button" onClick={() => props.onComplete(ASSISTANT)}>
          Set up later
        </button>
      </main>
    );
  },
}));

const FAKE_ACCOUNT_NUMBER = "0123-4567-89AB-CDEF-GHJK-MNPQ";
const CREATED_AT = "2026-01-01T00:00:00.000Z";
const TEAM = { id: "test-team", name: "Quiet Harbor", createdAt: CREATED_AT };
const ASSISTANT: Bot = {
  id: "test-hush",
  name: "Hush",
  description: "Your workspace assistant",
  character: "hush",
  createdAt: CREATED_AT,
  isWorkspaceAssistant: true,
};
const SUBSCRIPTION = {
  planId: "classified",
  term: "month",
  status: "active",
  currentPeriodEnd: "2099-01-01T00:00:00.000Z",
} as const;
const NEW_ME: Me = {
  userId: "test-user",
  createdAt: CREATED_AT,
  backupConfirmed: false,
  team: null,
  subscription: null,
};
const SAVED_ME: Me = { ...NEW_ME, backupConfirmed: true };
const TEAM_ME: Me = { ...SAVED_ME, team: TEAM };
const ENTITLED_ME: Me = { ...TEAM_ME, subscription: SUBSCRIPTION };
const EXPIRED_ME: Me = { ...TEAM_ME, subscription: { ...SUBSCRIPTION, status: "expired" } };

/** Lets every pending promise settle, as React's async `act` did. */
function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

beforeEach(() => {
  vi.resetAllMocks();
  sessionStorage.clear();
  FakeChannel.open = [];
  vi.stubGlobal("BroadcastChannel", FakeChannel);
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({ matches: true })),
  );
  auth.me.mockRejectedValue(new ORPCError("UNAUTHORIZED"));
  auth.onboard.mockResolvedValue({ accountNumber: FAKE_ACCOUNT_NUMBER });
  auth.login.mockResolvedValue({ ok: true });
  auth.logout.mockResolvedValue({ ok: true });
  auth.confirmBackup.mockResolvedValue({ ok: true });
  teams.create.mockResolvedValue({ team: TEAM });
  bots.list.mockResolvedValue({ bots: [ASSISTANT] });
  bots.workspaceAssistant.mockResolvedValue({ bot: ASSISTANT });
  billing.subscribe.mockResolvedValue({
    subscription: SUBSCRIPTION,
    checkout: { status: "complete" },
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function signIn(accountNumber = FAKE_ACCOUNT_NUMBER) {
  fireEvent.input(screen.getByLabelText("Account number"), { target: { value: accountNumber } });
  fireEvent.click(screen.getByRole("button", { name: "Unlock" }));
  await settle();
}

/** Another tab of this app, listening on the same channel. */
function otherTab() {
  const channel = new BroadcastChannel("hush-auth");
  const heard: unknown[] = [];
  channel.onmessage = (event) => heard.push(event.data);
  return { channel, heard };
}

test("login and back keep the same theme-aware entrance mounted", async () => {
  render(() => <App />);
  const haveNumber = await screen.findByRole("button", { name: "I have a number" });
  const entrance = screen.getByRole("main");
  const chrome = entrance.querySelector(".setup-chrome");
  expect(chrome).not.toBeNull();
  expect(entrance.hasAttribute("data-theme")).toBe(false);
  expect(screen.getByRole("button", { name: "Switch color theme" })).toBeTruthy();
  expect(screen.queryByText("You were signed out.")).toBeNull();

  fireEvent.click(haveNumber);

  const input = await screen.findByLabelText<HTMLInputElement>("Account number");
  expect(input.type).toBe("password");
  expect(screen.getByRole("main")).toBe(entrance);
  expect(entrance.querySelector(".setup-chrome")).toBe(chrome);
  expect(screen.getByRole("button", { name: "Switch color theme" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "New account" })).toBeNull();
  fireEvent.input(input, { target: { value: FAKE_ACCOUNT_NUMBER } });
  fireEvent.click(screen.getByRole("button", { name: "Show account number" }));
  expect(input.value).toBe(FAKE_ACCOUNT_NUMBER);

  fireEvent.click(screen.getByRole("button", { name: "Back" }));

  expect(await screen.findByRole("button", { name: "New account" })).toBeTruthy();
  expect(screen.getByRole("main")).toBe(entrance);
  expect(entrance.querySelector(".setup-chrome")).toBe(chrome);
  expect(screen.queryByLabelText("Account number")).toBeNull();
  expect(auth.onboard).not.toHaveBeenCalled();
  expect(auth.login).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole("button", { name: "I have a number" }));

  const freshInput = await screen.findByLabelText<HTMLInputElement>("Account number");
  expect(freshInput.value).toBe("");
  expect(freshInput.type).toBe("password");
  expect(screen.getByRole("main")).toBe(entrance);
  expect(entrance.querySelector(".setup-chrome")).toBe(chrome);
});

test("a new account saves its once-only key, prepares a workspace, then explicitly completes quick setup", async () => {
  let finishOnboard: ((value: { accountNumber: string }) => void) | undefined;
  let finishTeam: ((value: { team: typeof TEAM }) => void) | undefined;
  teams.create.mockReturnValueOnce(
    new Promise<{ team: typeof TEAM }>((resolve) => {
      finishTeam = resolve;
    }),
  );
  auth.onboard.mockImplementationOnce(
    () =>
      new Promise<{ accountNumber: string }>((resolve) => {
        finishOnboard = resolve;
      }),
  );
  const tab = otherTab();
  render(() => <App />);
  const newAccount = await screen.findByRole("button", { name: "New account" });
  const entrance = screen.getByRole("main");
  const chrome = entrance.querySelector(".setup-chrome");

  fireEvent.click(newAccount);

  // Setup preserves its shell while replacing only the active form.
  expect(entrance.querySelector(".setup-chrome")).toBe(chrome);
  const pendingInput = screen.getByLabelText<HTMLInputElement>("Account number");
  expect(pendingInput.readOnly).toBe(true);
  expect(pendingInput.value).toBe("");
  expect(screen.getByText("Generating…")).toBeTruthy();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Continue" }).disabled).toBe(true);

  finishOnboard?.({ accountNumber: FAKE_ACCOUNT_NUMBER });
  await settle();

  const readyInput = screen.getByLabelText<HTMLInputElement>("Account number");
  expect(readyInput).toBe(pendingInput);
  expect(readyInput.value).toBe(FAKE_ACCOUNT_NUMBER);
  expect(screen.getByText("Shown once. We can’t recover it for you.")).toBeTruthy();
  expect(screen.getByRole("main")).toBe(entrance);
  expect(entrance.querySelector(".setup-chrome")).toBe(chrome);
  // Other tabs hear that something changed; never what.
  expect(tab.heard).toEqual(["changed"]);

  auth.me.mockResolvedValue(SAVED_ME);
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  await settle();

  // The onboarding session is the session: no second sign-in.
  expect(auth.confirmBackup).toHaveBeenCalledOnce();
  expect(auth.login).not.toHaveBeenCalled();
  expect(screen.getByRole("status").textContent).toBe("Preparing your workspace…");
  expect(screen.queryByRole("main", { name: "Test home" })).toBeNull();
  expect(teams.create).toHaveBeenCalledExactlyOnceWith({ name: "My workspace" });
  expect(bots.workspaceAssistant).not.toHaveBeenCalled();
  expect(screen.queryByDisplayValue(FAKE_ACCOUNT_NUMBER)).toBeNull();
  expect(screen.queryByLabelText("Workspace name")).toBeNull();
  expect(screen.queryByText("Shown once. We can’t recover it for you.")).toBeNull();
  expect(screen.queryByRole("heading", { name: "Choose a plan." })).toBeNull();
  expect(billing.subscribe).not.toHaveBeenCalled();
  expect(auth.onboard).toHaveBeenCalledOnce();
  finishTeam?.({ team: TEAM });
  await settle();
  await screen.findByRole("main", { name: "Test quick setup" });
  expect(screen.queryByRole("main", { name: "Test home" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Set up later" }));
  const home = within(await screen.findByRole("main", { name: "Test home" }));
  expect(home.getByText("Home")).toBeTruthy();
  expect(home.queryByRole("textbox", { name: "Bot name" })).toBeNull();
  expect(home.getByText("Quiet Harbor")).toBeTruthy();
  expect(home.getByText("No plan")).toBeTruthy();
  expect(home.getByText(`Selected ${ASSISTANT.id}`)).toBeTruthy();
  tab.channel.close();
});

test("an invite-only server asks for the access code before revealing the new account", async () => {
  auth.onboard.mockRejectedValueOnce(new ORPCError("FORBIDDEN"));
  render(() => <App />);
  fireEvent.click(await screen.findByRole("button", { name: "New account" }));

  const input = await screen.findByLabelText<HTMLInputElement>("Access code");
  expect(auth.onboard).toHaveBeenNthCalledWith(1);
  const submit = screen.getByRole<HTMLButtonElement>("button", { name: "Continue" });
  expect(submit.disabled).toBe(true);

  auth.onboard.mockRejectedValueOnce(new ORPCError("FORBIDDEN"));
  fireEvent.input(input, { target: { value: "guess" } });
  fireEvent.click(submit);
  await settle();
  expect(screen.getByRole("alert").textContent).toBe("That code didn’t work.");
  expect(screen.queryByText("Shown once. We can’t recover it for you.")).toBeNull();

  fireEvent.input(input, { target: { value: " quiet-harbor-7 " } });
  expect(screen.queryByRole("alert")).toBeNull();
  fireEvent.click(submit);
  await settle();
  expect(auth.onboard).toHaveBeenLastCalledWith({ accessCode: "quiet-harbor-7" });
  expect(screen.getByLabelText<HTMLInputElement>("Account number").value).toBe(FAKE_ACCOUNT_NUMBER);
  expect(screen.getByText("Shown once. We can’t recover it for you.")).toBeTruthy();
});

test("another tab signing in while a code is checked cannot replace the new number", async () => {
  auth.onboard.mockRejectedValueOnce(new ORPCError("FORBIDDEN"));
  const tab = otherTab();
  render(() => <App />);
  fireEvent.click(await screen.findByRole("button", { name: "New account" }));
  const input = await screen.findByLabelText("Access code");

  let finishOnboard: ((value: { accountNumber: string }) => void) | undefined;
  auth.onboard.mockImplementationOnce(
    () =>
      new Promise<{ accountNumber: string }>((resolve) => {
        finishOnboard = resolve;
      }),
  );
  let finishMe: ((value: Me) => void) | undefined;
  auth.me.mockImplementationOnce(
    () =>
      new Promise<Me>((resolve) => {
        finishMe = resolve;
      }),
  );
  fireEvent.input(input, { target: { value: "quiet-harbor-7" } });
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  tab.channel.postMessage("changed");
  await settle();
  finishOnboard?.({ accountNumber: FAKE_ACCOUNT_NUMBER });
  await settle();
  // The other tab's account answers only after this one was created.
  finishMe?.(TEAM_ME);
  await settle();

  expect(screen.getByLabelText<HTMLInputElement>("Account number").value).toBe(FAKE_ACCOUNT_NUMBER);
  expect(screen.queryByRole("main", { name: "Test home" })).toBeNull();
});

test("leaving the access code returns to the welcome choices", async () => {
  auth.onboard.mockRejectedValueOnce(new ORPCError("FORBIDDEN"));
  render(() => <App />);
  fireEvent.click(await screen.findByRole("button", { name: "New account" }));
  await screen.findByLabelText("Access code");
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  expect(await screen.findByRole("button", { name: "New account" })).toBeTruthy();
  expect(screen.queryByLabelText("Access code")).toBeNull();
});

test("preparation retries after backup without generating or confirming the account again", async () => {
  teams.create.mockRejectedValueOnce(new Error("Offline test failure"));
  render(() => <App />);
  fireEvent.click(await screen.findByRole("button", { name: "New account" }));
  await screen.findByDisplayValue(FAKE_ACCOUNT_NUMBER);
  auth.me.mockResolvedValue(SAVED_ME);
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  expect((await screen.findByRole("alert")).textContent).toBe("Couldn’t prepare your workspace.");
  expect(screen.queryByDisplayValue(FAKE_ACCOUNT_NUMBER)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByRole("main", { name: "Test quick setup" });
  expect(teams.create.mock.calls).toEqual([[{ name: "My workspace" }], [{ name: "My workspace" }]]);
  expect(bots.workspaceAssistant).not.toHaveBeenCalled();
  expect(auth.onboard).toHaveBeenCalledOnce();
  expect(auth.confirmBackup).toHaveBeenCalledOnce();
  expect(billing.subscribe).not.toHaveBeenCalled();
});

test("a team creation conflict rereads the owned workspace before quick setup", async () => {
  auth.me.mockResolvedValueOnce(SAVED_ME).mockResolvedValue(TEAM_ME);
  teams.create.mockRejectedValueOnce(new ORPCError("CONFLICT"));
  render(() => <App />);
  const form = await screen.findByRole("main", { name: "Test quick setup" });
  expect(within(form).getByText(TEAM.name)).toBeTruthy();
  expect(auth.me).toHaveBeenCalledTimes(2);
  expect(teams.create).toHaveBeenCalledOnce();
  expect(bots.workspaceAssistant).not.toHaveBeenCalled();
  expect(auth.onboard).not.toHaveBeenCalled();
  expect(auth.confirmBackup).not.toHaveBeenCalled();
});

test("retrying a post-backup account read still opens quick setup in an existing workspace", async () => {
  render(() => <App />);
  fireEvent.click(await screen.findByRole("button", { name: "New account" }));
  await screen.findByDisplayValue(FAKE_ACCOUNT_NUMBER);
  auth.me.mockRejectedValueOnce(new Error("Offline test failure")).mockResolvedValue(TEAM_ME);
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  expect((await screen.findByRole("alert")).textContent).toBe("Can’t reach Hush.");
  expect(screen.queryByDisplayValue(FAKE_ACCOUNT_NUMBER)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByRole("main", { name: "Test quick setup" });
  expect(teams.create).not.toHaveBeenCalled();
  expect(bots.workspaceAssistant).not.toHaveBeenCalled();
  expect(auth.onboard).toHaveBeenCalledOnce();
  expect(auth.confirmBackup).toHaveBeenCalledOnce();
});

test("a slow preparation response cannot reopen the workspace after the session ends", async () => {
  let finish: ((value: { team: typeof TEAM }) => void) | undefined;
  auth.me.mockResolvedValue(SAVED_ME);
  teams.create.mockReturnValueOnce(
    new Promise<{ team: typeof TEAM }>((resolve) => {
      finish = resolve;
    }),
  );
  render(() => <App />);
  await screen.findByText("Preparing your workspace…");
  reportUnauthorized(["teams", "create"]);
  await screen.findByRole("button", { name: "New account" });
  finish?.({ team: TEAM });
  await settle();
  expect(screen.getByText("You were signed out.")).toBeTruthy();
  expect(screen.queryByRole("main", { name: "Test home" })).toBeNull();
  expect(bots.workspaceAssistant).not.toHaveBeenCalled();
});

test("stale setup completion and subscription callbacks cannot replace a newer account", async () => {
  auth.me.mockResolvedValue(SAVED_ME);
  render(() => <App />);
  await screen.findByRole("main", { name: "Test quick setup" });
  const previous = setup.render.mock.lastCall?.[0] as SetupProps;
  const newer = { ...TEAM_ME, userId: "different-account", team: { ...TEAM, name: "Other team" } };
  auth.me.mockResolvedValue(newer);
  const tab = otherTab();
  tab.channel.postMessage("changed");
  await settle();
  const home = await screen.findByRole("main", { name: "Test home" });
  previous.onSubscriptionChange(SUBSCRIPTION);
  previous.onComplete(ASSISTANT);
  previous.onComplete();
  expect(within(home).getByText("Other team")).toBeTruthy();
  expect(within(home).queryByRole("textbox", { name: "Bot name" })).toBeNull();
  expect(within(home).getByText("No plan")).toBeTruthy();
  expect(within(home).getByText("Default selection")).toBeTruthy();
  tab.channel.close();
});

test("a saved account without a workspace prepares it before plan and computer choices", async () => {
  auth.me.mockResolvedValue(SAVED_ME);
  render(() => <App />);
  const form = within(await screen.findByRole("main", { name: "Test quick setup" }));
  expect(form.getByText("No plan")).toBeTruthy();
  expect(teams.create).toHaveBeenCalledExactlyOnceWith({ name: "My workspace" });
  expect(bots.workspaceAssistant).not.toHaveBeenCalled();
  expect(billing.subscribe).not.toHaveBeenCalled();
  expect(auth.onboard).not.toHaveBeenCalled();
  fireEvent.click(form.getByRole("button", { name: "Apply chosen plan" }));
  expect(form.getByText("Plan classified")).toBeTruthy();
  fireEvent.click(form.getByRole("button", { name: "Set up later" }));
  const home = within(await screen.findByRole("main", { name: "Test home" }));
  expect(home.getByText("Plan classified")).toBeTruthy();
  expect(home.getByText(`Selected ${ASSISTANT.id}`)).toBeTruthy();
  expect(home.getByText("Computer sidebar closed")).toBeTruthy();
});

test("finishing setup opens the new bot's chat with the chosen plan", async () => {
  auth.me.mockResolvedValue(TEAM_ME);
  bots.list.mockResolvedValue({ bots: [] });
  render(() => <App />);
  const form = within(await screen.findByRole("main", { name: "Test quick setup" }));
  fireEvent.click(form.getByRole("button", { name: "Apply chosen plan" }));
  fireEvent.click(form.getByRole("button", { name: "Open chat" }));
  const home = within(await screen.findByRole("main", { name: "Test home" }));
  expect(home.getByRole("textbox", { name: "Bot name" }).getAttribute("placeholder")).toBe(
    "Name your bot",
  );
  expect(home.getByText("Default selection")).toBeTruthy();
  expect(home.getByText("Computer sidebar closed")).toBeTruthy();
  expect(home.getByText("Plan classified")).toBeTruthy();
  expect(bots.workspaceAssistant).not.toHaveBeenCalled();
});

test("an existing empty workspace opens the new bot's chat with a plan, else resumes quick setup", async () => {
  auth.me.mockResolvedValue(ENTITLED_ME);
  bots.list.mockResolvedValue({ bots: [] });
  render(() => <App />);
  const home = within(await screen.findByRole("main", { name: "Test home" }));
  expect(home.getByRole("textbox", { name: "Bot name" })).toBeTruthy();
  expect(home.getByText("Plan classified")).toBeTruthy();
  expect(screen.queryByRole("main", { name: "Test quick setup" })).toBeNull();
  cleanup();

  auth.me.mockResolvedValue(EXPIRED_ME);
  render(() => <App />);
  await screen.findByRole("main", { name: "Test quick setup" });
  expect(screen.queryByRole("main", { name: "Test home" })).toBeNull();
  expect(teams.create).not.toHaveBeenCalled();
  expect(billing.subscribe).not.toHaveBeenCalled();
  expect(auth.onboard).not.toHaveBeenCalled();
});

test("failed bot inventory retries instead of inventing an empty workspace", async () => {
  auth.me.mockResolvedValue(TEAM_ME);
  bots.list.mockRejectedValueOnce(new Error("Offline test failure"));
  render(() => <App />);
  await screen.findByRole("alert");
  expect(screen.queryByRole("main", { name: "Test quick setup" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByRole("main", { name: "Test home" });
  expect(bots.list).toHaveBeenCalledTimes(2);
  expect(teams.create).not.toHaveBeenCalled();
});

test("session loss during initial bot inventory leaves loading for the sign-in screen", async () => {
  auth.me.mockResolvedValue(TEAM_ME);
  bots.list.mockImplementationOnce(async () => {
    reportUnauthorized(["bots", "list"]);
    throw new ORPCError("UNAUTHORIZED");
  });
  render(() => <App />);
  await screen.findByRole("button", { name: "New account" });
  expect(screen.getByText("You were signed out.")).toBeTruthy();
  expect(screen.queryByText("Opening Hush…")).toBeNull();
  expect(screen.queryByRole("main", { name: "Test quick setup" })).toBeNull();
});

test("generation retry stays in place and a failed confirmation keeps the newly created key", async () => {
  auth.onboard.mockRejectedValueOnce(new Error("Generation unavailable in test"));
  auth.confirmBackup.mockRejectedValueOnce(new Error("Confirmation unavailable in test"));
  render(() => <App />);
  const newAccount = await screen.findByRole("button", { name: "New account" });
  const entrance = screen.getByRole("main");

  fireEvent.click(newAccount);

  expect((await screen.findByRole("alert")).textContent).toBe(
    "Couldn’t generate a number. Try again.",
  );
  expect(screen.getByRole("main")).toBe(entrance);

  fireEvent.click(screen.getByRole("button", { name: "Try again" }));

  const input = await screen.findByDisplayValue<HTMLInputElement>(FAKE_ACCOUNT_NUMBER);
  expect(auth.onboard).toHaveBeenCalledTimes(2);

  fireEvent.click(screen.getByRole("button", { name: "Continue" }));

  expect((await screen.findByRole("alert")).textContent).toBe(
    "Couldn’t connect. Your number is still here.",
  );
  expect(screen.getByLabelText("Account number")).toBe(input);
  expect(input.value).toBe(FAKE_ACCOUNT_NUMBER);

  auth.me.mockResolvedValue(SAVED_ME);
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  await settle();

  expect(await screen.findByRole("main", { name: "Test quick setup" })).toBeTruthy();
  expect(auth.confirmBackup).toHaveBeenCalledTimes(2);
  expect(screen.queryByDisplayValue(FAKE_ACCOUNT_NUMBER)).toBeNull();
});

test("a returning login opens an existing workspace or prepares a missing one", async () => {
  const tab = otherTab();
  render(() => <App />);
  fireEvent.click(await screen.findByRole("button", { name: "I have a number" }));
  auth.me.mockResolvedValue(ENTITLED_ME);
  await signIn();

  const home = within(await screen.findByRole("main", { name: "Test home" }));
  expect(home.getByText("Home")).toBeTruthy();
  expect(auth.login).toHaveBeenCalledExactlyOnceWith({ accountNumber: FAKE_ACCOUNT_NUMBER });
  expect(auth.onboard).not.toHaveBeenCalled();
  expect(tab.heard).toEqual(["changed"]);

  // Signing out waits for the server, then returns to Welcome without the signed-out line.
  fireEvent.click(home.getByRole("button", { name: "Sign out" }));
  await settle();
  expect(auth.logout).toHaveBeenCalledOnce();
  expect(await screen.findByRole("button", { name: "New account" })).toBeTruthy();
  expect(screen.queryByText("You were signed out.")).toBeNull();
  expect(tab.heard).toEqual(["changed", "changed"]);

  fireEvent.click(screen.getByRole("button", { name: "I have a number" }));
  auth.me.mockResolvedValue(SAVED_ME);
  await signIn();
  expect(await screen.findByRole("main", { name: "Test quick setup" })).toBeTruthy();
  tab.channel.close();
});

test("an unrecognized number stays on Login", async () => {
  auth.login.mockRejectedValueOnce(new ORPCError("UNAUTHORIZED"));
  render(() => <App />);
  fireEvent.click(await screen.findByRole("button", { name: "I have a number" }));
  await signIn();

  expect(screen.getByRole("alert").textContent).toBe("Not recognized. Try again.");
  expect(auth.me).toHaveBeenCalledOnce();
});

test("a busy or unreachable server is not a wrong number", async () => {
  auth.login
    .mockRejectedValueOnce(new ORPCError("TOO_MANY_REQUESTS"))
    .mockRejectedValueOnce(new TypeError("Failed to fetch"));
  render(() => <App />);
  fireEvent.click(await screen.findByRole("button", { name: "I have a number" }));
  await signIn();
  expect(screen.getByRole("alert").textContent).toBe("Too many tries. Wait a minute.");
  await signIn();
  expect(screen.getByRole("alert").textContent).toBe("Can’t reach Hush.");
  expect(auth.me).toHaveBeenCalledOnce();
});

test("an existing session routes by what the account still needs", async () => {
  auth.me.mockResolvedValueOnce(ENTITLED_ME);
  render(() => <App />);
  expect(
    within(await screen.findByRole("main", { name: "Test home" })).getByText("Home"),
  ).toBeTruthy();
  cleanup();

  auth.me.mockResolvedValueOnce(SAVED_ME);
  render(() => <App />);
  expect(await screen.findByRole("main", { name: "Test quick setup" })).toBeTruthy();
  expect(auth.onboard).not.toHaveBeenCalled();
  expect(auth.login).not.toHaveBeenCalled();
});

test("an unconfirmed account resumes by entering its number, or starts over", async () => {
  auth.me.mockResolvedValue(NEW_ME);
  render(() => <App />);
  expect(await screen.findByLabelText("Account number")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Back" })).toBeNull();

  auth.me.mockResolvedValue(SAVED_ME);
  await signIn();
  expect(auth.login).toHaveBeenCalledExactlyOnceWith({ accountNumber: FAKE_ACCOUNT_NUMBER });
  expect(await screen.findByRole("main", { name: "Test quick setup" })).toBeTruthy();
  cleanup();

  auth.me.mockResolvedValue(NEW_ME);
  render(() => <App />);
  const startOver = await screen.findByRole("button", { name: "Start over" });
  fireEvent.click(startOver);
  await settle();
  expect(auth.logout).toHaveBeenCalledOnce();
  expect(await screen.findByRole("button", { name: "New account" })).toBeTruthy();
});

test("an unreachable server offers Try again instead of the welcome", async () => {
  auth.me.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  render(() => <App />);

  expect((await screen.findByRole("alert")).textContent).toBe("Can’t reach Hush.");
  expect(screen.queryByRole("button", { name: "New account" })).toBeNull();

  auth.me.mockResolvedValueOnce(ENTITLED_ME);
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await settle();

  expect(await screen.findByRole("main", { name: "Test home" })).toBeTruthy();
});

test("a refused session signs out once and says so", async () => {
  auth.me.mockResolvedValue(ENTITLED_ME);
  render(() => <App />);
  await screen.findByRole("main", { name: "Test home" });

  // Public procedures answer UNAUTHORIZED for a wrong number, not a lost session.
  reportUnauthorized(["auth", "login"]);
  expect(screen.getByRole("main", { name: "Test home" })).toBeTruthy();

  reportUnauthorized(["bots", "list"]);
  reportUnauthorized(["chat", "previews"]);

  expect((await screen.findByRole("status")).textContent).toBe("You were signed out.");
  expect(screen.getByRole("button", { name: "New account" })).toBeTruthy();
  expect(screen.queryByRole("main", { name: "Test home" })).toBeNull();
});

test("an ended session keeps this tab's unsent words for its owner, and Sign out takes them away", async () => {
  auth.me.mockResolvedValue(ENTITLED_ME);
  const unsent = JSON.stringify({
    userId: ENTITLED_ME.userId,
    sends: {
      "test-bot": {
        nonce: "test-nonce",
        text: "Unsent words",
        options: {},
        startedAt: 1,
        afterSeq: 0,
      },
    },
  });
  sessionStorage.setItem(PENDING_SENDS_KEY, unsent);
  render(() => <App />);
  await screen.findByRole("main", { name: "Test home" });

  // The server ended the session: the same owner signing in again finds them.
  reportUnauthorized(["chat", "send"]);
  expect(await screen.findByRole("button", { name: "I have a number" })).toBeTruthy();
  expect(sessionStorage.getItem(PENDING_SENDS_KEY)).toBe(unsent);

  fireEvent.click(screen.getByRole("button", { name: "I have a number" }));
  await signIn();
  const home = within(await screen.findByRole("main", { name: "Test home" }));
  fireEvent.click(home.getByRole("button", { name: "Sign out" }));
  await settle();
  expect(auth.logout).toHaveBeenCalledOnce();
  expect(await screen.findByRole("button", { name: "New account" })).toBeTruthy();
  expect(sessionStorage.getItem(PENDING_SENDS_KEY)).toBeNull();
});

test("a sign-in or sign-out in another tab re-runs the boot here", async () => {
  render(() => <App />);
  expect(await screen.findByRole("button", { name: "New account" })).toBeTruthy();
  const tab = otherTab();

  auth.me.mockResolvedValue(ENTITLED_ME);
  tab.channel.postMessage("changed");
  await settle();

  expect(await screen.findByRole("main", { name: "Test home" })).toBeTruthy();
  tab.channel.close();
});

test("a sign-out in another tab says so here", async () => {
  auth.me.mockResolvedValueOnce(ENTITLED_ME);
  render(() => <App />);
  expect(await screen.findByRole("main", { name: "Test home" })).toBeTruthy();
  const tab = otherTab();

  // As the rpc interceptor does: the refusal is reported, then thrown.
  auth.me.mockImplementation(async () => {
    reportUnauthorized(["auth", "me"]);
    throw new ORPCError("UNAUTHORIZED");
  });
  tab.channel.postMessage("changed");
  await settle();

  expect((await screen.findByRole("status")).textContent).toBe("You were signed out.");
  expect(screen.getByRole("button", { name: "New account" })).toBeTruthy();
  tab.channel.close();
});

test("plans opened from the workspace keep it, and its drafts, underneath", async () => {
  auth.me.mockResolvedValue(ENTITLED_ME);
  render(() => <App />);
  const draft = await screen.findByLabelText<HTMLInputElement>("Draft");
  fireEvent.input(draft, { target: { value: "Half a thought" } });

  fireEvent.click(screen.getByRole("button", { name: "Plans" }));
  expect(screen.getByRole("heading", { name: "Choose a plan." })).toBeTruthy();
  expect(screen.queryByRole("main", { name: "Test home" })).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  expect(screen.getByRole("main", { name: "Test home" })).toBeTruthy();
  expect(screen.getByLabelText<HTMLInputElement>("Draft")).toBe(draft);
  expect(draft.value).toBe("Half a thought");
});

test("plans from the workspace subscribe and return to it with the new plan", async () => {
  auth.me.mockResolvedValue(TEAM_ME);
  render(() => <App />);
  fireEvent.click(await screen.findByRole("button", { name: "Plans" }));
  fireEvent.click(screen.getByRole("button", { name: /^Yearly/ }));
  fireEvent.click(screen.getByRole("radio", { name: "Top Secret" }));
  fireEvent.click(screen.getByRole("button", { name: "Subscribe to Top Secret" }));
  await settle();

  expect(billing.subscribe).toHaveBeenCalledExactlyOnceWith({ planId: "top_secret", term: "year" });
  const home = within(await screen.findByRole("main", { name: "Test home" }));
  expect(home.getByText("Home")).toBeTruthy();
  expect(home.getByText("Plan classified")).toBeTruthy();
});
