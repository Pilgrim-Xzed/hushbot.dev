import { describe, expect, it } from "vitest";
import { createMemoryRepos } from "./memory.js";
import {
  createTeam,
  createTeamInvite,
  getTeamDetails,
  getTeamForUser,
  hashTeamInvite,
  joinTeam,
  leaveTeam,
  listTeams,
  removeTeamMember,
  renameTeam,
  revokeTeamInvite,
  TEAM_INVITE_TTL_MS,
  TeamForbiddenError,
  TeamMemberExistsError,
  TeamNotFoundError,
} from "./teams.js";

async function setup() {
  let at = new Date("2026-02-01T00:00:00Z");
  const deps = { repos: createMemoryRepos(), now: () => new Date(at) };
  const team = await createTeam(deps, { ownerId: "owner", name: "Example team" });
  const owner = { userId: "owner", teamId: team.id };
  const member = { userId: "member", teamId: team.id };
  return {
    deps,
    team,
    owner,
    member,
    setTime: (next: Date) => {
      at = next;
    },
  };
}

describe("anonymous team membership", () => {
  it("stores only a hash and returns the invitation credential once, outside metadata", async () => {
    const { deps, owner } = await setup();
    const first = await createTeamInvite(deps, owner);
    const second = await createTeamInvite(deps, owner);
    expect(first.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(second.token).not.toBe(first.token);
    const stored = await deps.repos.teams.listInvites(owner.teamId, deps.now());
    expect(stored.find((i) => i.id === first.invite.id)?.tokenHash).toBe(
      hashTeamInvite(first.token),
    );
    expect(JSON.stringify(stored)).not.toContain(first.token);
    expect(new Date(first.invite.expiresAt).getTime() - deps.now().getTime()).toBe(
      TEAM_INVITE_TTL_MS,
    );
    const detail = await getTeamDetails(deps, owner);
    expect(detail.invites).toEqual(
      [first.invite, second.invite].sort((a, b) => a.id.localeCompare(b.id)),
    );
    for (const invite of detail.invites)
      expect(Object.keys(invite).sort()).toEqual(["createdAt", "expiresAt", "id"]);
    expect(JSON.stringify(detail)).not.toContain(first.token);
    expect(JSON.stringify(detail)).not.toContain(hashTeamInvite(first.token));
  });

  it("lists owned and joined teams without changing the account's own team or exposing user ids", async () => {
    const { deps, owner, member } = await setup();
    const own = await createTeam(deps, { ownerId: member.userId, name: "My private workspace" });
    const { token } = await createTeamInvite(deps, owner);
    expect(await joinTeam(deps, { userId: member.userId, token })).toMatchObject({
      id: owner.teamId,
      role: "member",
      memberCount: 2,
    });
    expect(await getTeamForUser(deps, member.userId)).toEqual(own);
    const teams = await listTeams(deps, member.userId);
    expect(teams).toHaveLength(2);
    expect(teams.find((t) => t.id === own.id)).toMatchObject({ role: "owner", memberCount: 1 });
    const detail = await getTeamDetails(deps, member);
    expect(detail.invites).toEqual([]);
    expect(detail.members).toEqual([
      { id: owner.teamId, role: "owner", joinedAt: deps.now().toISOString(), isYou: false },
      { id: expect.any(String), role: "member", joinedAt: deps.now().toISOString(), isYou: true },
    ]);
    for (const row of detail.members)
      expect(Object.keys(row).sort()).toEqual(["id", "isYou", "joinedAt", "role"]);
    expect(detail.members[1]?.id).not.toBe(member.userId);
  });

  it("uses the same unavailable error for expired, revoked, used, unknown and malformed credentials", async () => {
    const { deps, owner, member, setTime } = await setup();
    const expired = await createTeamInvite(deps, owner);
    setTime(new Date(expired.invite.expiresAt));
    await expect(
      joinTeam(deps, { userId: member.userId, token: expired.token }),
    ).rejects.toBeInstanceOf(TeamNotFoundError);
    const revoked = await createTeamInvite(deps, owner);
    await revokeTeamInvite(deps, { ...owner, inviteId: revoked.invite.id });
    const used = await createTeamInvite(deps, owner);
    await joinTeam(deps, { userId: member.userId, token: used.token });
    for (const token of [revoked.token, used.token, "x".repeat(43), "private-invalid-value"]) {
      await expect(joinTeam(deps, { userId: "another", token })).rejects.toThrow(
        "Team or invitation unavailable",
      );
    }
    expect((await getTeamDetails(deps, owner)).invites).toEqual([]);
  });

  it("protects owner actions and hides inaccessible teams", async () => {
    const { deps, owner, member } = await setup();
    const { token } = await createTeamInvite(deps, owner);
    await joinTeam(deps, { userId: member.userId, token });
    const invite = await createTeamInvite(deps, owner);
    for (const actor of [member, { ...owner, userId: "outsider" }]) {
      const ErrorType = actor.userId === "outsider" ? TeamNotFoundError : TeamForbiddenError;
      await expect(renameTeam(deps, { ...actor, name: "Changed" })).rejects.toBeInstanceOf(
        ErrorType,
      );
      await expect(createTeamInvite(deps, actor)).rejects.toBeInstanceOf(ErrorType);
      await expect(
        revokeTeamInvite(deps, { ...actor, inviteId: invite.invite.id }),
      ).rejects.toBeInstanceOf(ErrorType);
      await expect(
        removeTeamMember(deps, { ...actor, memberId: owner.teamId }),
      ).rejects.toBeInstanceOf(ErrorType);
    }
    await expect(getTeamDetails(deps, { ...owner, userId: "outsider" })).rejects.toBeInstanceOf(
      TeamNotFoundError,
    );
    await expect(leaveTeam(deps, owner)).rejects.toBeInstanceOf(TeamForbiddenError);
    await expect(
      removeTeamMember(deps, { ...owner, memberId: owner.teamId }),
    ).rejects.toBeInstanceOf(TeamForbiddenError);
    expect(await renameTeam(deps, { ...owner, name: "  Quiet team  " })).toMatchObject({
      name: "Quiet team",
    });
    expect((await getTeamDetails(deps, member)).invites).toEqual([]);
  });

  it("does not consume invitations when the owner or a current member tries to accept", async () => {
    const { deps, owner, member } = await setup();
    const { token, invite } = await createTeamInvite(deps, owner);
    await expect(joinTeam(deps, { userId: owner.userId, token })).rejects.toBeInstanceOf(
      TeamMemberExistsError,
    );
    await joinTeam(deps, { userId: member.userId, token });
    const next = await createTeamInvite(deps, owner);
    await expect(
      joinTeam(deps, { userId: member.userId, token: next.token }),
    ).rejects.toBeInstanceOf(TeamMemberExistsError);
    expect((await getTeamDetails(deps, owner)).invites.map((i) => i.id)).toEqual([next.invite.id]);
    expect((await getTeamDetails(deps, owner)).invites.map((i) => i.id)).not.toContain(invite.id);
    await joinTeam(deps, { userId: "another", token: next.token });
  });

  it("allows leaving and owner removal, scoped to the team, with a new invitation needed to rejoin", async () => {
    const { deps, owner, member } = await setup();
    const first = await createTeamInvite(deps, owner);
    await joinTeam(deps, { userId: member.userId, token: first.token });
    const memberId = (await getTeamDetails(deps, member)).members.find((m) => m.isYou)?.id;
    expect(memberId).toBeDefined();
    const otherTeam = await createTeam(deps, { ownerId: "other-owner", name: "Other team" });
    await expect(
      removeTeamMember(deps, { userId: "other-owner", teamId: otherTeam.id, memberId: memberId! }),
    ).rejects.toBeInstanceOf(TeamNotFoundError);
    await removeTeamMember(deps, { ...owner, memberId: memberId! });
    await expect(getTeamDetails(deps, member)).rejects.toBeInstanceOf(TeamNotFoundError);
    await expect(
      joinTeam(deps, { userId: member.userId, token: first.token }),
    ).rejects.toBeInstanceOf(TeamNotFoundError);
    const next = await createTeamInvite(deps, owner);
    await joinTeam(deps, { userId: member.userId, token: next.token });
    await leaveTeam(deps, member);
    expect(await listTeams(deps, member.userId)).toEqual([]);
    expect((await getTeamDetails(deps, owner)).team.memberCount).toBe(1);
  });
});
