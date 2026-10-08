import type { Team, TeamInvite, TeamMember, TeamRepo } from "@hush/core";
import { createMemoryRepos } from "@hush/core";
import { describe, expect, it } from "vitest";
import type { PrismaClient } from "./generated/client.js";
import { createPrismaRepos } from "./repos.js";

const at = new Date("2026-02-01T00:00:00Z");
const team: Team = { id: "team-a", ownerId: "owner", name: "Example team", createdAt: at };
function invite(id = "invite-a", teamId = team.id): TeamInvite {
  return {
    id,
    teamId,
    tokenHash: `hash-${id}`,
    createdAt: at,
    expiresAt: new Date(at.getTime() + 1000),
    revokedAt: null,
    usedAt: null,
  };
}

/** Offline Prisma boundary fixture: conditional predicates, uniqueness and transaction rollback. */
function createTeamPrisma() {
  const teams: Team[] = [];
  const members: TeamMember[] = [];
  const invites: TeamInvite[] = [];
  const hooks: { beforeClaim?: () => void; insertError?: Error & { code?: string } } = {};
  type InviteWhere = Partial<
    Pick<TeamInvite, "id" | "teamId" | "tokenHash" | "usedAt" | "revokedAt">
  > & { expiresAt?: { gt: Date } };
  function matchesInvite(row: TeamInvite, where: InviteWhere) {
    return Object.entries(where).every(([key, value]) =>
      key === "expiresAt"
        ? row.expiresAt > (value as { gt: Date }).gt
        : row[key as keyof TeamInvite] === value,
    );
  }
  const unique = () => Object.assign(new Error("Unique constraint"), { code: "P2002" });
  const client = {
    team: {
      create: async ({ data }: { data: Team }) => {
        if (teams.some((row) => row.id === data.id || row.ownerId === data.ownerId)) throw unique();
        teams.push({ ...data });
        return { ...data };
      },
      findUnique: async ({ where }: { where: { id?: string; ownerId?: string } }) => {
        const row = teams.find((t) => (where.id ? t.id === where.id : t.ownerId === where.ownerId));
        return row ? { ...row } : null;
      },
      findMany: async ({
        where,
      }: {
        where: { OR: [{ ownerId: string }, { members: { some: { userId: string } } }] };
      }) =>
        teams
          .filter(
            (t) =>
              t.ownerId === where.OR[0].ownerId ||
              members.some(
                (m) => m.teamId === t.id && m.userId === where.OR[1].members.some.userId,
              ),
          )
          .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id))
          .map((t) => ({ ...t })),
      updateMany: async ({
        where,
        data,
      }: {
        where: { id: string; ownerId: string };
        data: { name: string };
      }) => {
        const row = teams.find((t) => t.id === where.id && t.ownerId === where.ownerId);
        if (!row) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      },
    },
    teamMember: {
      findMany: async ({ where }: { where: { teamId: string } }) =>
        members
          .filter((m) => m.teamId === where.teamId)
          .sort((a, b) => a.joinedAt.getTime() - b.joinedAt.getTime() || a.id.localeCompare(b.id))
          .map((m) => ({ ...m })),
      findUnique: async ({
        where,
      }: {
        where: { teamId_userId: { teamId: string; userId: string } };
      }) => {
        const row = members.find(
          (m) => m.teamId === where.teamId_userId.teamId && m.userId === where.teamId_userId.userId,
        );
        return row ? { ...row } : null;
      },
      create: async ({ data }: { data: TeamMember }) => {
        if (hooks.insertError) {
          const error = hooks.insertError;
          delete hooks.insertError;
          throw error;
        }
        if (
          members.some(
            (m) => m.id === data.id || (m.teamId === data.teamId && m.userId === data.userId),
          )
        )
          throw unique();
        members.push({ ...data });
        return { ...data };
      },
      deleteMany: async ({
        where,
      }: {
        where: { teamId: string; id?: string; userId?: string };
      }) => {
        const index = members.findIndex(
          (m) =>
            m.teamId === where.teamId && (where.id ? m.id === where.id : m.userId === where.userId),
        );
        if (index < 0) return { count: 0 };
        members.splice(index, 1);
        return { count: 1 };
      },
    },
    teamInvite: {
      create: async ({ data }: { data: TeamInvite }) => {
        if (invites.some((i) => i.id === data.id || i.tokenHash === data.tokenHash)) throw unique();
        invites.push({ ...data });
        return { ...data };
      },
      findUnique: async ({ where }: { where: { tokenHash: string } }) => {
        const row = invites.find((i) => i.tokenHash === where.tokenHash);
        return row ? { ...row } : null;
      },
      findMany: async ({ where }: { where: InviteWhere }) =>
        invites
          .filter((i) => matchesInvite(i, where))
          .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id))
          .map((i) => ({ ...i })),
      updateMany: async ({
        where,
        data,
      }: {
        where: InviteWhere;
        data: Partial<Pick<TeamInvite, "usedAt" | "revokedAt">>;
      }) => {
        if (data.usedAt) {
          hooks.beforeClaim?.();
          delete hooks.beforeClaim;
        }
        const rows = invites.filter((i) => matchesInvite(i, where));
        for (const row of rows) Object.assign(row, data);
        return { count: rows.length };
      },
    },
  };
  let queue: Promise<unknown> = Promise.resolve();
  const prisma = {
    ...client,
    $transaction: <T>(work: (tx: typeof client) => Promise<T>): Promise<T> => {
      const run = queue.then(async () => {
        const savedMembers = members.map((m) => ({ ...m }));
        const savedInvites = invites.map((i) => ({ ...i }));
        try {
          return await work(client);
        } catch (error) {
          members.splice(0, members.length, ...savedMembers);
          invites.splice(0, invites.length, ...savedInvites);
          throw error;
        }
      });
      queue = run.catch(() => undefined);
      return run;
    },
  } as unknown as PrismaClient;
  return { prisma, members, invites, hooks };
}

const factories: [string, () => TeamRepo][] = [
  ["memory", () => createMemoryRepos().teams],
  ["Prisma (offline boundary)", () => createPrismaRepos(createTeamPrisma().prisma).teams],
];

for (const [label, factory] of factories) {
  describe(`team repository conformance: ${label}`, () => {
    async function setup() {
      const repo = factory();
      await repo.create(team);
      const token = invite();
      await repo.createInvite(token);
      return { repo, token };
    }

    it("rejects duplicate invitation ids and hashes without replacing the original", async () => {
      const { repo, token } = await setup();
      await expect(
        repo.createInvite({ ...token, tokenHash: "different-hash" }),
      ).rejects.toBeInstanceOf(Error);
      await expect(repo.createInvite({ ...token, id: "different-id" })).rejects.toBeInstanceOf(
        Error,
      );
      expect(await repo.listInvites(team.id, at)).toEqual([token]);
    });

    it("claims an invitation once, atomically with membership", async () => {
      const { repo, token } = await setup();
      const results = await Promise.all([
        repo.acceptInvite(token.tokenHash, "member-a", "membership-a", at),
        repo.acceptInvite(token.tokenHash, "member-b", "membership-b", at),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual(["joined", "unavailable"]);
      expect(await repo.listMembers(team.id)).toHaveLength(1);
      expect(await repo.listInvites(team.id, at)).toEqual([]);
      expect(await repo.acceptInvite(token.tokenHash, "member-c", "membership-c", at)).toEqual({
        status: "unavailable",
      });
    });

    it("keeps a losing invitation available when one account accepts two invitations", async () => {
      const { repo, token } = await setup();
      const second = invite("invite-b");
      await repo.createInvite(second);
      const results = await Promise.all([
        repo.acceptInvite(token.tokenHash, "member", "membership-a", at),
        repo.acceptInvite(second.tokenHash, "member", "membership-b", at),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual(["already_member", "joined"]);
      expect(await repo.listMembers(team.id)).toHaveLength(1);
      const [remaining] = await repo.listInvites(team.id, at);
      expect(remaining).toBeDefined();
      expect(
        (await repo.acceptInvite(remaining!.tokenHash, "another", "membership-c", at)).status,
      ).toBe("joined");
    });

    it("rejects expiry at the exact boundary, revocation and unknown hashes", async () => {
      const { repo, token } = await setup();
      expect(await repo.acceptInvite(token.tokenHash, "member", "m", token.expiresAt)).toEqual({
        status: "unavailable",
      });
      expect(await repo.listInvites(team.id, token.expiresAt)).toEqual([]);
      expect(await repo.revokeInvite("other-team", token.id, at)).toBe(false);
      expect(await repo.revokeInvite(team.id, token.id, at)).toBe(true);
      expect(await repo.revokeInvite(team.id, token.id, at)).toBe(false);
      expect(await repo.acceptInvite(token.tokenHash, "member", "m", at)).toEqual({
        status: "unavailable",
      });
      expect(await repo.acceptInvite("unknown", "member", "m", at)).toEqual({
        status: "unavailable",
      });
      expect(await repo.listMembers(team.id)).toEqual([]);
    });

    it("does not consume credentials when the owner or an existing member joins", async () => {
      const { repo, token } = await setup();
      expect(await repo.acceptInvite(token.tokenHash, team.ownerId, "m", at)).toEqual({
        status: "already_member",
      });
      expect(await repo.listInvites(team.id, at)).toHaveLength(1);
      await repo.acceptInvite(token.tokenHash, "member", "m", at);
      const next = invite("invite-b");
      await repo.createInvite(next);
      expect(await repo.acceptInvite(next.tokenHash, "member", "m2", at)).toEqual({
        status: "already_member",
      });
      expect(await repo.listInvites(team.id, at)).toEqual([next]);
      expect(await repo.revokeInvite(team.id, token.id, at)).toBe(false);
    });

    it("lists owned and joined teams and scopes rename/removal/leave by team", async () => {
      const { repo, token } = await setup();
      const own = { ...team, id: "team-b", ownerId: "member" };
      await repo.create(own);
      await repo.acceptInvite(token.tokenHash, "member", "membership", at);
      expect(await repo.listForUser("member")).toEqual([team, own]);
      expect(await repo.findByOwnerId("member")).toEqual(own);
      expect(await repo.listForUser("outsider")).toEqual([]);
      expect(await repo.rename(team.id, "member", "Wrong")).toBeNull();
      expect(await repo.rename(team.id, team.ownerId, "Changed")).toMatchObject({
        name: "Changed",
      });
      expect(await repo.removeMember(own.id, "membership")).toBe(false);
      expect(await repo.leave(own.id, "member")).toBe(false);
      expect(await repo.findMember(team.id, "member")).toMatchObject({ id: "membership" });
      expect(await repo.removeMember(team.id, "membership")).toBe(true);
      expect(await repo.listForUser("member")).toEqual([own]);
      const next = invite("invite-b");
      await repo.createInvite(next);
      await repo.acceptInvite(next.tokenHash, "member", "membership-new", at);
      expect(await repo.leave(team.id, "member")).toBe(true);
      expect(await repo.leave(team.id, "member")).toBe(false);
    });
  });
}

describe("Prisma invitation transaction guards", () => {
  it.each(["revokedAt", "usedAt"] as const)(
    "rechecks %s in the atomic claim after the initial read",
    async (field) => {
      const fixture = createTeamPrisma();
      const repo = createPrismaRepos(fixture.prisma).teams;
      await repo.create(team);
      const token = invite();
      await repo.createInvite(token);
      fixture.hooks.beforeClaim = () => {
        fixture.invites[0]![field] = at;
      };
      expect(await repo.acceptInvite(token.tokenHash, "member", "membership", at)).toEqual({
        status: "unavailable",
      });
      expect(fixture.members).toEqual([]);
    },
  );

  it.each(["P2002", "unavailable"])(
    "rolls back consumption when the membership insert fails (%s)",
    async (code) => {
      const fixture = createTeamPrisma();
      const repo = createPrismaRepos(fixture.prisma).teams;
      await repo.create(team);
      const token = invite();
      await repo.createInvite(token);
      fixture.hooks.insertError = Object.assign(new Error("Database insert failed"), { code });
      if (code === "P2002")
        expect(await repo.acceptInvite(token.tokenHash, "member", "m", at)).toEqual({
          status: "already_member",
        });
      else
        await expect(repo.acceptInvite(token.tokenHash, "member", "m", at)).rejects.toThrow(
          "Database insert failed",
        );
      expect(fixture.members).toEqual([]);
      expect(await repo.listInvites(team.id, at)).toEqual([token]);
      expect((await repo.acceptInvite(token.tokenHash, "other", "m2", at)).status).toBe("joined");
    },
  );
});
