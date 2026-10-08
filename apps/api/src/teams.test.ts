import type { appContract } from "@hush/contracts";
import { createMemoryRepos, hashTeamInvite } from "@hush/core";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { ContractRouterClient } from "@orpc/contract";
import type { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { createApp } from "./app.js";

function connect(app: Hono) {
  let cookie: string | undefined;
  const link = new RPCLink({
    url: "http://hush.test/rpc",
    fetch: async (input, init) => {
      const request = new Request(input, init);
      if (cookie) request.headers.set("cookie", cookie);
      const response = await app.request(request);
      const setCookie = response.headers.getSetCookie().at(-1);
      if (setCookie !== undefined) cookie = setCookie.split(";", 1)[0];
      return response;
    },
  });
  const client: ContractRouterClient<typeof appContract> = createORPCClient(link);
  return client;
}

async function setup() {
  let at = new Date("2026-02-01T00:00:00Z");
  const repos = createMemoryRepos();
  const app = createApp({
    repos,
    now: () => new Date(at),
    secureCookies: false,
    scheduleTickMs: 0,
    runtime: null,
    computers: null,
    localComputers: null,
    model: null,
  });
  const owner = connect(app);
  const member = connect(app);
  const outsider = connect(app);
  const anonymous = connect(app);
  for (const client of [owner, member, outsider]) await client.auth.onboard();
  const { team } = await owner.teams.create({ name: "Example team" });
  return {
    repos,
    owner,
    member,
    outsider,
    anonymous,
    team,
    setTime: (next: Date) => {
      at = next;
    },
  };
}

describe("team API", () => {
  it("requires authentication on every membership and invitation procedure", async () => {
    const { anonymous, team } = await setup();
    const calls = [
      () => anonymous.teams.list(),
      () => anonymous.teams.get({ teamId: team.id }),
      () => anonymous.teams.rename({ teamId: team.id, name: "Changed" }),
      () => anonymous.teams.createInvite({ teamId: team.id }),
      () => anonymous.teams.revokeInvite({ teamId: team.id, inviteId: team.id }),
      () => anonymous.teams.join({ token: "x".repeat(43) }),
      () => anonymous.teams.removeMember({ teamId: team.id, memberId: team.id }),
      () => anonymous.teams.leave({ teamId: team.id }),
    ];
    for (const call of calls) await expect(call()).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });

  it("joins anonymously with one-use credentials and returns only scoped metadata", async () => {
    const { repos, owner, member, outsider, team } = await setup();
    const { token, invite } = await owner.teams.createInvite({ teamId: team.id });
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const stored = await repos.teams.listInvites(team.id, new Date(invite.createdAt));
    expect(stored[0]?.tokenHash).toBe(hashTeamInvite(token));
    expect(JSON.stringify(stored)).not.toContain(token);
    const before = await owner.teams.get({ teamId: team.id });
    expect(before.invites).toEqual([invite]);
    expect(JSON.stringify(before)).not.toContain(token);
    expect(JSON.stringify(before)).not.toContain(hashTeamInvite(token));
    const joined = await member.teams.join({ token });
    expect(joined.team).toMatchObject({ id: team.id, role: "member", memberCount: 2 });
    expect(await member.teams.list()).toEqual({ teams: [joined.team] });
    const detail = await member.teams.get({ teamId: team.id });
    expect(detail.members).toHaveLength(2);
    expect(detail.members.filter((m) => m.isYou)).toHaveLength(1);
    expect(detail.invites).toEqual([]);
    const ownerId = (await owner.auth.me()).userId;
    const memberId = (await member.auth.me()).userId;
    expect(JSON.stringify(detail)).not.toContain(ownerId);
    expect(JSON.stringify(detail)).not.toContain(memberId);
    for (const row of detail.members)
      expect(Object.keys(row).sort()).toEqual(["id", "isYou", "joinedAt", "role"]);
    await expect(outsider.teams.join({ token })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(outsider.teams.get({ teamId: team.id })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    expect(await outsider.teams.list()).toEqual({ teams: [] });
    expect((await owner.teams.get({ teamId: team.id })).invites).toEqual([]);
  });

  it("rejects expiry, revoked credentials and malformed tokens without echoing their values", async () => {
    const { owner, member, team, setTime } = await setup();
    const expired = await owner.teams.createInvite({ teamId: team.id });
    setTime(new Date(expired.invite.expiresAt));
    const error = await member.teams.join({ token: expired.token }).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: "NOT_FOUND" });
    expect(JSON.stringify(error)).not.toContain(expired.token);
    const revoked = await owner.teams.createInvite({ teamId: team.id });
    await owner.teams.revokeInvite({ teamId: team.id, inviteId: revoked.invite.id });
    await expect(member.teams.join({ token: revoked.token })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    const malformed = "fake-invalid-credential";
    const invalid = await member.teams.join({ token: malformed }).catch((e: unknown) => e);
    expect(invalid).toMatchObject({ code: "BAD_REQUEST" });
    expect(JSON.stringify(invalid)).not.toContain(malformed);
    expect((await owner.teams.get({ teamId: team.id })).invites).toEqual([]);
  });

  it("enforces owner actions, member removal and leaving while protecting the owner", async () => {
    const { owner, member, outsider, team } = await setup();
    const first = await owner.teams.createInvite({ teamId: team.id });
    await expect(owner.teams.join({ token: first.token })).rejects.toMatchObject({
      code: "CONFLICT",
    });
    await member.teams.join({ token: first.token });
    const next = await owner.teams.createInvite({ teamId: team.id });
    await expect(member.teams.join({ token: next.token })).rejects.toMatchObject({
      code: "CONFLICT",
    });
    const memberId = (await member.teams.get({ teamId: team.id })).members.find((m) => m.isYou)!.id;
    for (const [client, code] of [
      [member, "FORBIDDEN"],
      [outsider, "NOT_FOUND"],
    ] as const) {
      await expect(client.teams.rename({ teamId: team.id, name: "Changed" })).rejects.toMatchObject(
        { code },
      );
      await expect(client.teams.createInvite({ teamId: team.id })).rejects.toMatchObject({ code });
      await expect(
        client.teams.revokeInvite({ teamId: team.id, inviteId: next.invite.id }),
      ).rejects.toMatchObject({ code });
      await expect(client.teams.removeMember({ teamId: team.id, memberId })).rejects.toMatchObject({
        code,
      });
    }
    await expect(owner.teams.leave({ teamId: team.id })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(
      owner.teams.removeMember({ teamId: team.id, memberId: team.id }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect((await owner.teams.rename({ teamId: team.id, name: "  Quiet team  " })).team.name).toBe(
      "Quiet team",
    );
    expect((await member.teams.get({ teamId: team.id })).team.name).toBe("Quiet team");
    await owner.teams.removeMember({ teamId: team.id, memberId });
    await expect(member.teams.get({ teamId: team.id })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await member.teams.join({ token: next.token });
    await member.teams.leave({ teamId: team.id });
    expect(await member.teams.list()).toEqual({ teams: [] });
  });

  it("does not switch the member's private team, share bots/chat or inherit billing", async () => {
    const { repos, owner, member, team } = await setup();
    const { team: own } = await member.teams.create({ name: "Private member workspace" });
    await owner.billing.subscribe({ planId: "top_secret", term: "month" });
    expect((await owner.auth.me()).subscription).not.toBeNull();
    const ownerId = (await owner.auth.me()).userId;
    const botId = "00000000-0000-4000-8000-000000000001";
    await repos.bots.create({
      id: botId,
      userId: ownerId,
      name: "Private bot",
      description: "",
      character: "hush",
      computerType: "container",
      createdAt: new Date("2026-02-01T00:00:00Z"),
    });
    const { token } = await owner.teams.createInvite({ teamId: team.id });
    await member.teams.join({ token });
    const me = await member.auth.me();
    expect(me.team).toEqual(own);
    expect(me.subscription).toBeNull();
    expect(await member.bots.list()).toEqual({ bots: [] });
    await expect(member.chat.get({ botId })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect((await owner.bots.list()).bots.map((b) => b.id)).toEqual([botId]);
  });
});
