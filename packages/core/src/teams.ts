import { createHash, randomBytes, randomUUID } from "node:crypto";
import type {
  TeamInvite as WireTeamInvite,
  TeamMember as WireTeamMember,
  TeamSummary as WireTeamSummary,
} from "@hush/contracts";
import { TeamInviteTokenSchema, TeamNameInput } from "@hush/contracts";
import type { Team, TeamInvite } from "./domain.js";
import type { Repos } from "./repos.js";
import { TeamExistsError } from "./repos.js";

export interface TeamDeps {
  repos: Repos;
  now: () => Date;
}

/** Thrown when an action needs the caller's team and they have none yet. */
export class NoTeamError extends Error {
  constructor() {
    super("No team");
    this.name = "NoTeamError";
  }
}

/**
 * Creates the owner's team (one per owner). The name is user content: it is
 * trimmed and bounded but never logged or echoed in errors.
 */
export async function createTeam(
  deps: TeamDeps,
  input: { ownerId: string; name: string },
): Promise<Team> {
  const parsed = TeamNameInput.safeParse(input.name);
  if (!parsed.success) throw new Error("Invalid team name");
  if (await deps.repos.teams.findByOwnerId(input.ownerId)) throw new TeamExistsError();
  const team: Team = {
    id: randomUUID(),
    ownerId: input.ownerId,
    name: parsed.data,
    createdAt: deps.now(),
  };
  // The repo enforces one team per owner too, closing the check-then-create race.
  await deps.repos.teams.create(team);
  return team;
}

export async function getTeamForUser(
  deps: Pick<TeamDeps, "repos">,
  userId: string,
): Promise<Team | null> {
  return deps.repos.teams.findByOwnerId(userId);
}

/** The same response for an absent, expired, revoked or consumed invitation. */
export class TeamNotFoundError extends Error {
  constructor() {
    super("Team or invitation unavailable");
    this.name = "TeamNotFoundError";
  }
}
export class TeamForbiddenError extends Error {
  constructor() {
    super("Team action not allowed");
    this.name = "TeamForbiddenError";
  }
}
export class TeamMemberExistsError extends Error {
  constructor() {
    super("Already a team member");
    this.name = "TeamMemberExistsError";
  }
}

export const TEAM_INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export function hashTeamInvite(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

async function requireTeam(
  deps: TeamDeps,
  userId: string,
  teamId: string,
  ownerOnly = false,
): Promise<Team> {
  const team = await deps.repos.teams.findById(teamId);
  if (!team) throw new TeamNotFoundError();
  if (team.ownerId === userId) return team;
  if (!(await deps.repos.teams.findMember(teamId, userId))) throw new TeamNotFoundError();
  if (ownerOnly) throw new TeamForbiddenError();
  return team;
}

async function teamSummary(deps: TeamDeps, team: Team, userId: string): Promise<WireTeamSummary> {
  return {
    id: team.id,
    name: team.name,
    createdAt: team.createdAt.toISOString(),
    role: team.ownerId === userId ? "owner" : "member",
    memberCount: 1 + (await deps.repos.teams.listMembers(team.id)).length,
  };
}

function wireInvite(invite: TeamInvite): WireTeamInvite {
  return {
    id: invite.id,
    createdAt: invite.createdAt.toISOString(),
    expiresAt: invite.expiresAt.toISOString(),
  };
}

export async function listTeams(deps: TeamDeps, userId: string): Promise<WireTeamSummary[]> {
  return Promise.all(
    (await deps.repos.teams.listForUser(userId)).map((team) => teamSummary(deps, team, userId)),
  );
}

export async function getTeamDetails(deps: TeamDeps, input: { userId: string; teamId: string }) {
  const team = await requireTeam(deps, input.userId, input.teamId);
  const members: WireTeamMember[] = [
    // The team's own opaque id represents its implicit owner, never the owner's account id.
    {
      id: team.id,
      role: "owner",
      joinedAt: team.createdAt.toISOString(),
      isYou: team.ownerId === input.userId,
    },
    ...(await deps.repos.teams.listMembers(team.id)).map(
      (member): WireTeamMember => ({
        id: member.id,
        role: "member",
        joinedAt: member.joinedAt.toISOString(),
        isYou: member.userId === input.userId,
      }),
    ),
  ];
  return {
    team: {
      id: team.id,
      name: team.name,
      createdAt: team.createdAt.toISOString(),
      role: team.ownerId === input.userId ? ("owner" as const) : ("member" as const),
      memberCount: members.length,
    },
    members,
    invites:
      team.ownerId === input.userId
        ? (await deps.repos.teams.listInvites(team.id, deps.now())).map(wireInvite)
        : [],
  };
}

export async function renameTeam(
  deps: TeamDeps,
  input: { userId: string; teamId: string; name: string },
): Promise<WireTeamSummary> {
  await requireTeam(deps, input.userId, input.teamId, true);
  const parsed = TeamNameInput.safeParse(input.name);
  if (!parsed.success) throw new Error("Invalid team name");
  const team = await deps.repos.teams.rename(input.teamId, input.userId, parsed.data);
  if (!team) throw new TeamNotFoundError();
  return teamSummary(deps, team, input.userId);
}

export async function createTeamInvite(
  deps: TeamDeps,
  input: { userId: string; teamId: string },
): Promise<{ invite: WireTeamInvite; token: string }> {
  await requireTeam(deps, input.userId, input.teamId, true);
  const token = randomBytes(32).toString("base64url");
  const createdAt = deps.now();
  const invite: TeamInvite = {
    id: randomUUID(),
    teamId: input.teamId,
    tokenHash: hashTeamInvite(token),
    createdAt,
    expiresAt: new Date(createdAt.getTime() + TEAM_INVITE_TTL_MS),
    revokedAt: null,
    usedAt: null,
  };
  await deps.repos.teams.createInvite(invite);
  return { invite: wireInvite(invite), token };
}

export async function revokeTeamInvite(
  deps: TeamDeps,
  input: { userId: string; teamId: string; inviteId: string },
): Promise<void> {
  await requireTeam(deps, input.userId, input.teamId, true);
  if (!(await deps.repos.teams.revokeInvite(input.teamId, input.inviteId, deps.now())))
    throw new TeamNotFoundError();
}

export async function joinTeam(
  deps: TeamDeps,
  input: { userId: string; token: string },
): Promise<WireTeamSummary> {
  // Direct callers share the wire boundary; malformed credentials never reach storage or errors.
  if (!TeamInviteTokenSchema.safeParse(input.token).success) throw new TeamNotFoundError();
  const accepted = await deps.repos.teams.acceptInvite(
    hashTeamInvite(input.token),
    input.userId,
    randomUUID(),
    deps.now(),
  );
  if (accepted.status === "unavailable") throw new TeamNotFoundError();
  if (accepted.status === "already_member") throw new TeamMemberExistsError();
  return teamSummary(deps, accepted.team, input.userId);
}

export async function removeTeamMember(
  deps: TeamDeps,
  input: { userId: string; teamId: string; memberId: string },
): Promise<void> {
  const team = await requireTeam(deps, input.userId, input.teamId, true);
  if (input.memberId === team.id) throw new TeamForbiddenError();
  if (!(await deps.repos.teams.removeMember(team.id, input.memberId)))
    throw new TeamNotFoundError();
}

export async function leaveTeam(
  deps: TeamDeps,
  input: { userId: string; teamId: string },
): Promise<void> {
  const team = await requireTeam(deps, input.userId, input.teamId);
  if (team.ownerId === input.userId) throw new TeamForbiddenError();
  if (!(await deps.repos.teams.leave(team.id, input.userId))) throw new TeamNotFoundError();
}
