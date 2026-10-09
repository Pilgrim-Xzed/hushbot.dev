import type { Me, TeamInvite, TeamMember, TeamSummary } from "@hush/contracts";
import { fireEvent, screen, waitFor, within } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { TeamView } from "./TeamView";
import { flush, renderWithProps } from "./test-solid";

const teams = vi.hoisted(() => ({
  list: vi.fn(),
  get: vi.fn(),
  rename: vi.fn(),
  createInvite: vi.fn(),
  revokeInvite: vi.fn(),
  removeMember: vi.fn(),
  leave: vi.fn(),
}));
vi.mock("./lib/rpc", () => ({ rpc: { teams } }));

const CREATED = "2026-01-01T00:00:00.000Z";
const OWNED: TeamSummary = {
  id: "team-owned",
  name: "Paper Kites",
  createdAt: CREATED,
  role: "owner",
  memberCount: 2,
};
const JOINED: TeamSummary = {
  id: "team-joined",
  name: "Quiet Studio",
  createdAt: CREATED,
  role: "member",
  memberCount: 2,
};
const ME: Me = {
  userId: "opaque-account",
  createdAt: CREATED,
  backupConfirmed: true,
  team: OWNED,
  subscription: null,
};
const MEMBERS: TeamMember[] = [
  { id: "membership-owner", role: "owner", joinedAt: CREATED, isYou: true },
  { id: "membership-other", role: "member", joinedAt: CREATED, isYou: false },
];
const INVITE: TeamInvite = {
  id: "invite-one",
  createdAt: CREATED,
  expiresAt: "2099-01-08T00:00:00.000Z",
};
const FRESH: TeamInvite = { ...INVITE, id: "invite-new" };
const TOKEN = "a".repeat(43);

function renderView(overrides: Partial<Parameters<typeof TeamView>[0]> = {}) {
  const props = { me: ME, onChanged: vi.fn(), ...overrides };
  return { ...renderWithProps(TeamView, props), ...props };
}

async function loadedOwner() {
  await screen.findByRole("button", { name: "Create invite" });
}

function chooseTeam(teamId: string) {
  fireEvent.change(screen.getByRole("combobox", { name: "Select team" }), {
    target: { value: teamId },
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  teams.list.mockResolvedValue({ teams: [OWNED, JOINED] });
  teams.get.mockImplementation(async ({ teamId }: { teamId: string }) =>
    teamId === OWNED.id
      ? { team: OWNED, members: MEMBERS, invites: [INVITE] }
      : {
          team: JOINED,
          members: MEMBERS.map((member) => ({ ...member, isYou: member.role === "member" })),
          invites: [],
        },
  );
  teams.rename.mockResolvedValue({ team: { ...OWNED, name: "New Studio" } });
  teams.createInvite.mockResolvedValue({ invite: FRESH, token: TOKEN });
  teams.revokeInvite.mockResolvedValue({ ok: true });
  teams.removeMember.mockResolvedValue({ ok: true });
  teams.leave.mockResolvedValue({ ok: true });
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: vi.fn().mockResolvedValue(undefined) },
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

test("loads owned and joined teams without exposing account or membership IDs", async () => {
  renderView();
  expect(screen.getByRole("status").textContent).toBe("Loading teams…");
  await loadedOwner();
  expect(teams.list).toHaveBeenCalledOnce();
  expect(teams.get).toHaveBeenCalledWith({ teamId: OWNED.id });
  expect(screen.getByRole("heading", { name: "Paper Kites" })).toBeTruthy();
  const chooser = screen.getByRole<HTMLSelectElement>("combobox", { name: "Select team" });
  expect(chooser.value).toBe(OWNED.id);
  expect(
    within(chooser)
      .getAllByRole("option")
      .map((option) => option.textContent),
  ).toEqual([OWNED.name, JOINED.name]);
  expect(screen.queryByRole("navigation", { name: "Your teams" })).toBeNull();
  expect(screen.queryByRole("heading", { name: "Team" })).toBeNull();
  const members = within(screen.getByRole("region", { name: "Members 2" }));
  expect(members.getByText("You")).toBeTruthy();
  expect(members.getByText("Member 2")).toBeTruthy();
  expect(members.getAllByRole("listitem")).toHaveLength(2);
  const invites = within(screen.getByRole("region", { name: "Invitations 1" }));
  expect(screen.getAllByRole("button", { name: "Create invite" })).toHaveLength(1);
  expect(invites.getByRole("button", { name: "Revoke invite 1" })).toBeTruthy();
  const settings = within(screen.getByRole("region", { name: "Team settings" }));
  expect(settings.getByRole("button", { name: "Rename team" })).toBeTruthy();
  expect(settings.queryByRole("button", { name: "Leave team" })).toBeNull();
  expect(document.body.textContent).not.toContain(ME.userId);
  expect(document.body.textContent).not.toContain(MEMBERS[1]?.id);
  expect(screen.queryByLabelText("Invite link")).toBeNull();
  expect(screen.queryByRole("button", { name: "Copy link" })).toBeNull();
});

test("selecting a joined team scopes the management view and removes owner controls", async () => {
  const { onChanged } = renderView();
  await loadedOwner();
  chooseTeam(JOINED.id);
  await screen.findByText("You’re a member of this team.");
  expect(teams.get).toHaveBeenLastCalledWith({ teamId: JOINED.id });
  expect(screen.queryByRole("button", { name: "Rename team" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Create invite" })).toBeNull();
  expect(screen.queryByRole("button", { name: /^Remove / })).toBeNull();
  expect(screen.getByRole("button", { name: "Leave team" })).toBeTruthy();
  expect(onChanged).not.toHaveBeenCalled();
});

test("a just-joined team can be selected without changing the account workspace", async () => {
  renderView({ initialTeamId: JOINED.id });
  await screen.findByText("You’re a member of this team.");
  expect(teams.get).toHaveBeenCalledExactlyOnceWith({ teamId: JOINED.id });
  expect(ME.team?.id).toBe(OWNED.id);
});

test("rename trims the name, keeps an empty name disabled, and updates both views after success", async () => {
  const { onChanged } = renderView();
  await loadedOwner();
  const rename = screen.getByRole("button", { name: "Rename team" });
  fireEvent.click(rename);
  let input = screen.getByRole<HTMLInputElement>("textbox", { name: "Team name" });
  expect(document.activeElement).toBe(input);
  expect(input.maxLength).toBe(48);
  expect(rename.getAttribute("aria-expanded")).toBe("true");
  expect(rename.getAttribute("aria-controls")).toBe(input.closest("form")?.id);
  fireEvent.input(input, { target: { value: "An unsaved name" } });
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(rename.getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(rename);
  expect(teams.rename).not.toHaveBeenCalled();
  fireEvent.click(rename);
  input = screen.getByRole<HTMLInputElement>("textbox", { name: "Team name" });
  expect(input.value).toBe(OWNED.name);
  fireEvent.input(input, { target: { value: "   " } });
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Save name" }).disabled).toBe(true);
  fireEvent.input(input, { target: { value: "  New Studio  " } });
  fireEvent.click(screen.getByRole("button", { name: "Save name" }));
  await screen.findByRole("heading", { name: "New Studio" });
  expect(teams.rename).toHaveBeenCalledExactlyOnceWith({ teamId: OWNED.id, name: "New Studio" });
  expect(screen.getByRole<HTMLOptionElement>("option", { name: "New Studio" }).selected).toBe(true);
  expect(onChanged).toHaveBeenCalledOnce();
  await waitFor(() => expect(document.activeElement).toBe(rename));
});

test("fresh links use only the URL fragment, copy on request, and never enter storage", async () => {
  const storage = vi.spyOn(Storage.prototype, "setItem");
  const oldLocation = window.location.href;
  const { unmount } = renderView();
  await loadedOwner();
  fireEvent.click(screen.getByRole("button", { name: "Create invite" }));
  const input = await screen.findByRole<HTMLInputElement>("textbox", { name: "Invite link" });
  const link = new URL(input.value);
  expect(teams.createInvite).toHaveBeenCalledExactlyOnceWith({ teamId: OWNED.id });
  expect(link.origin).toBe(window.location.origin);
  expect(link.pathname).toBe(window.location.pathname);
  expect(link.search).toBe("");
  expect(link.hash).toBe(`#invite=${TOKEN}`);
  expect(window.location.href).toBe(oldLocation);
  expect(navigator.clipboard.writeText).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Copy link" }));
  await screen.findByText("Link copied.");
  expect(navigator.clipboard.writeText).toHaveBeenCalledExactlyOnceWith(input.value);
  expect(storage).not.toHaveBeenCalled();
  unmount();
  renderView();
  await loadedOwner();
  expect(screen.queryByLabelText("Invite link")).toBeNull();
  expect(document.body.textContent).not.toContain(TOKEN);
});

test("hiding or changing team discards a fresh invite and metadata cannot restore it", async () => {
  renderView();
  await loadedOwner();
  fireEvent.click(screen.getByRole("button", { name: "Create invite" }));
  await screen.findByLabelText("Invite link");
  fireEvent.click(screen.getByRole("button", { name: "Hide link" }));
  expect(screen.queryByLabelText("Invite link")).toBeNull();
  expect(screen.getAllByRole("button", { name: /^Revoke invite/ })).toHaveLength(2);
  fireEvent.click(screen.getByRole("button", { name: "Create invite" }));
  await screen.findByLabelText("Invite link");
  chooseTeam(JOINED.id);
  await screen.findByText("You’re a member of this team.");
  expect(screen.queryByLabelText("Invite link")).toBeNull();
  chooseTeam(OWNED.id);
  await loadedOwner();
  expect(screen.queryByRole("button", { name: "Copy link" })).toBeNull();
});

test("clipboard failure selects the link for manual copying without a false success", async () => {
  vi.mocked(navigator.clipboard.writeText).mockRejectedValue(new Error("clipboard unavailable"));
  renderView();
  await loadedOwner();
  fireEvent.click(screen.getByRole("button", { name: "Create invite" }));
  const input = await screen.findByRole<HTMLInputElement>("textbox", { name: "Invite link" });
  fireEvent.click(screen.getByRole("button", { name: "Copy link" }));
  expect((await screen.findByRole("alert")).textContent).toBe(
    "Couldn’t copy. Select and copy the link above.",
  );
  expect(document.activeElement).toBe(input);
  expect(input.selectionEnd).toBe(input.value.length);
  expect(screen.queryByText("Link copied.")).toBeNull();
});

test("revocation requires confirmation, focuses Cancel, and removes the fresh link only on success", async () => {
  renderView();
  await loadedOwner();
  fireEvent.click(screen.getByRole("button", { name: "Create invite" }));
  await screen.findByLabelText("Invite link");
  const opener = screen.getByRole("button", { name: "Revoke invite 1" });
  opener.focus();
  fireEvent.click(opener);
  let dialog = within(screen.getByRole("dialog", { name: "Revoke this invitation?" }));
  expect(document.activeElement).toBe(dialog.getByRole("button", { name: "Cancel" }));
  expect(teams.revokeInvite).not.toHaveBeenCalled();
  fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
  expect(document.activeElement).toBe(opener);
  expect(screen.getByLabelText("Invite link")).toBeTruthy();
  fireEvent.click(opener);
  dialog = within(screen.getByRole("dialog", { name: "Revoke this invitation?" }));
  fireEvent.click(dialog.getByRole("button", { name: "Revoke invitation" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(teams.revokeInvite).toHaveBeenCalledExactlyOnceWith({
    teamId: OWNED.id,
    inviteId: FRESH.id,
  });
  expect(screen.queryByLabelText("Invite link")).toBeNull();
  expect(screen.getAllByRole("button", { name: /^Revoke invite/ })).toHaveLength(1);
});

test("member removal keeps the confirmation and member on failure, then retries with the opaque membership ID", async () => {
  teams.removeMember.mockRejectedValueOnce(new Error("offline"));
  const { onChanged } = renderView();
  await loadedOwner();
  fireEvent.click(screen.getByRole("button", { name: "Remove Member 2" }));
  const dialog = within(screen.getByRole("dialog", { name: "Remove Member 2?" }));
  expect(teams.removeMember).not.toHaveBeenCalled();
  fireEvent.click(dialog.getByRole("button", { name: "Remove member" }));
  await dialog.findByRole("alert");
  expect(screen.getByText("Member 2")).toBeTruthy();
  expect(onChanged).not.toHaveBeenCalled();
  fireEvent.click(dialog.getByRole("button", { name: "Remove member" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(teams.removeMember).toHaveBeenLastCalledWith({
    teamId: OWNED.id,
    memberId: "membership-other",
  });
  expect(screen.queryByText("Member 2")).toBeNull();
  expect(onChanged).toHaveBeenCalledOnce();
});

test("leaving a joined team requires confirmation and returns to the owned team", async () => {
  const { onChanged } = renderView({ initialTeamId: JOINED.id });
  fireEvent.click(await screen.findByRole("button", { name: "Leave team" }));
  const dialog = within(screen.getByRole("dialog", { name: "Leave Quiet Studio?" }));
  expect(teams.leave).not.toHaveBeenCalled();
  fireEvent.click(dialog.getByRole("button", { name: "Leave team" }));
  await loadedOwner();
  expect(teams.leave).toHaveBeenCalledExactlyOnceWith({ teamId: JOINED.id });
  expect(screen.queryByRole("option", { name: JOINED.name })).toBeNull();
  expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Select team" }).value).toBe(
    OWNED.id,
  );
  expect(onChanged).toHaveBeenCalledOnce();
});

test("loading failures retry without inventing empty membership", async () => {
  teams.list.mockRejectedValueOnce(new Error("offline"));
  teams.get.mockRejectedValueOnce(new Error("offline"));
  renderView();
  expect((await screen.findByRole("alert")).textContent).toContain("Couldn’t load teams.");
  expect(screen.queryByText("No teams yet.")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect((await screen.findByRole("alert")).textContent).toContain("Couldn’t load this team.");
  expect(screen.queryByRole("button", { name: "Create invite" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await loadedOwner();
});

test("pending mutations disable navigation and repeat submissions", async () => {
  let resolve: (value: { invite: TeamInvite; token: string }) => void = () => {};
  teams.createInvite.mockReturnValue(
    new Promise((done) => {
      resolve = done;
    }),
  );
  renderView();
  await loadedOwner();
  const button = screen.getByRole<HTMLButtonElement>("button", { name: "Create invite" });
  fireEvent.click(button);
  fireEvent.click(button);
  expect(button.disabled).toBe(true);
  expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Select team" }).disabled).toBe(
    true,
  );
  expect(teams.createInvite).toHaveBeenCalledOnce();
  resolve({ invite: FRESH, token: TOKEN });
  await waitFor(() => expect(button.disabled).toBe(false));
  expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Select team" }).disabled).toBe(
    false,
  );
  expect(screen.getByLabelText("Invite link")).toBeTruthy();
});

test("an invite response for a previous team never appears in a newly selected team", async () => {
  let resolve: (value: { invite: TeamInvite; token: string }) => void = () => {};
  teams.createInvite.mockReturnValue(
    new Promise((done) => {
      resolve = done;
    }),
  );
  const { setProps } = renderView();
  await loadedOwner();
  fireEvent.click(screen.getByRole("button", { name: "Create invite" }));
  setProps({ initialTeamId: JOINED.id });
  await screen.findByText("You’re a member of this team.");
  resolve({ invite: FRESH, token: TOKEN });
  await waitFor(() => expect(teams.createInvite).toHaveBeenCalledOnce());
  await flush(5);
  expect(screen.queryByLabelText("Invite link")).toBeNull();
  expect(screen.queryByRole("button", { name: "Copy link" })).toBeNull();
  expect(navigator.clipboard.writeText).not.toHaveBeenCalled();
});
