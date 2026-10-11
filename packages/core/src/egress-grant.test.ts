import { describe, expect, it } from "vitest";
import { botScreen, sharedMachineId } from "./computer.js";
import type { Bot, EgressGrant, WorkspaceEgressGrant } from "./domain.js";
import {
  effectiveEgressGrant,
  egressGrantBotId,
  egressGrantState,
  egressRoutesFor,
  isEgressGrantActive,
} from "./egress-grant.js";
import { createMemoryRepos } from "./memory.js";

const createdAt = new Date("2026-01-02T03:04:05.000Z");

const grant = (over: Partial<EgressGrant> = {}): EgressGrant => ({
  botId: "b1",
  linkId: "00000000-0000-4000-8000-000000000001",
  deviceId: "device-1",
  createdAt,
  revokedAt: null,
  ...over,
});

const workspaceGrant = (over: Partial<WorkspaceEgressGrant> = {}): WorkspaceEgressGrant => ({
  userId: "u1",
  linkId: "00000000-0000-4000-8000-000000000002",
  deviceId: "device-1",
  createdAt,
  revokedAt: null,
  ...over,
});

const bot = (id: string, over: Partial<Bot> = {}): Bot => ({
  id,
  userId: "u1",
  name: id,
  description: "",
  character: "hush",
  createdAt,
  ...over,
});

describe("isEgressGrantActive", () => {
  it("is active only when a grant exists and is not revoked", () => {
    expect(isEgressGrantActive(null)).toBe(false);
    expect(isEgressGrantActive(grant())).toBe(true);
    expect(isEgressGrantActive(grant({ revokedAt: new Date() }))).toBe(false);
  });
});

describe("egressGrantState", () => {
  it("reports on with the grant's time, and never a device or link id", () => {
    expect(egressGrantState(grant())).toEqual({ on: true, since: "2026-01-02T03:04:05.000Z" });
    expect(egressGrantState(null)).toEqual({ on: false, since: null });
    expect(egressGrantState(grant({ revokedAt: new Date() }))).toEqual({ on: false, since: null });
    const wire = egressGrantState(grant());
    expect(Object.keys(wire).sort()).toEqual(["on", "since"]);
    expect(JSON.stringify(wire)).not.toContain("device-1");
    expect(JSON.stringify(wire)).not.toContain(grant().linkId);
  });
});

describe("egressGrantBotId", () => {
  it("is the bot itself, or a task session's parent", () => {
    expect(egressGrantBotId(bot("b1"))).toBe("b1");
    expect(egressGrantBotId(bot("s1", { parentBotId: "b1" }))).toBe("b1");
  });
});

describe("egressRoutesFor", () => {
  async function owned() {
    const repos = createMemoryRepos();
    await repos.bots.create(bot("b1"));
    await repos.bots.create(bot("b2", { createdAt: new Date(createdAt.getTime() + 1) }));
    await repos.bots.create(
      bot("s1", { parentBotId: "b1", createdAt: new Date(createdAt.getTime() + 2) }),
    );
    await repos.bots.create(bot("x1", { userId: "u2" }));
    return repos;
  }

  it("routes every screen of the owner whose grant, or its parent's, is active", async () => {
    const repos = await owned();
    await repos.egressGrants.upsert(grant({ botId: "b1", linkId: "link-b1" }));
    await repos.egressGrants.upsert(grant({ botId: "x1", linkId: "link-x1" }));
    // Asked from any screen on the machine, the answer covers the whole machine.
    for (const id of ["b1", "b2", "s1"]) {
      const screen = botScreen((await repos.bots.findById(id)) as Bot);
      expect(await egressRoutesFor(repos, screen)).toEqual([
        { screenId: "b1", linkId: "link-b1" },
        { screenId: "s1", linkId: "link-b1" },
      ]);
    }
    expect(await egressRoutesFor(repos, botScreen(bot("x1", { userId: "u2" })))).toEqual([
      { screenId: "x1", linkId: "link-x1" },
    ]);
  });

  it("drops a revoked grant's screens and follows a re-allow's new link", async () => {
    const repos = await owned();
    const screen = botScreen(bot("b2"));
    await repos.egressGrants.upsert(grant({ botId: "b1", linkId: "link-old" }));
    await repos.egressGrants.revoke("b1", new Date());
    expect(await egressRoutesFor(repos, screen)).toEqual([]);
    await repos.egressGrants.upsert(grant({ botId: "b1", linkId: "link-new" }));
    expect(await egressRoutesFor(repos, screen)).toEqual([
      { screenId: "b1", linkId: "link-new" },
      { screenId: "s1", linkId: "link-new" },
    ]);
  });

  it("ignores a task session's own grant: it follows its parent", async () => {
    const repos = await owned();
    await repos.egressGrants.upsert(grant({ botId: "s1", linkId: "link-s1" }));
    expect(await egressRoutesFor(repos, botScreen(bot("b1")))).toEqual([]);
  });

  it("routes existing and future bots and sessions through one workspace link", async () => {
    const repos = await owned();
    const workspace = workspaceGrant();
    await repos.egressGrants.upsertWorkspace(workspace);
    await repos.egressGrants.upsert(grant({ botId: "b2", linkId: "older-bot-link" }));
    await repos.bots.create(bot("future", { createdAt: new Date(createdAt.getTime() + 3) }));
    await repos.bots.create(
      bot("future-session", {
        parentBotId: "future",
        createdAt: new Date(createdAt.getTime() + 4),
      }),
    );
    const routes = await egressRoutesFor(repos, botScreen(bot("future")));
    expect(routes).toEqual(
      ["b1", "b2", "s1", "future", "future-session"].map((screenId) => ({
        screenId,
        linkId: workspace.linkId,
      })),
    );
    expect(await effectiveEgressGrant(repos, bot("b2"))).toEqual(workspace);
    expect(egressGrantState(workspace)).toEqual({
      on: true,
      since: createdAt.toISOString(),
      scope: "workspace",
    });
    expect(await egressRoutesFor(repos, botScreen(bot("x1", { userId: "u2" })))).toEqual([]);
  });

  it("never revives a legacy bot grant after the workspace default is revoked", async () => {
    const repos = await owned();
    await repos.egressGrants.upsert(grant());
    await repos.egressGrants.upsertWorkspace(workspaceGrant());
    const revokedAt = new Date(createdAt.getTime() + 1_000);
    await repos.egressGrants.revokeWorkspace("u1", revokedAt);
    expect(await egressRoutesFor(repos, botScreen(bot("b1")))).toEqual([]);
    expect(egressGrantState(await effectiveEgressGrant(repos, bot("b1")))).toEqual({
      on: false,
      since: null,
      scope: "workspace",
    });
    // The old grant still exists, so this proves workspace precedence.
    expect(isEgressGrantActive(await repos.egressGrants.findByBot("b1"))).toBe(true);
  });

  it("fails closed when the workspace routing choice cannot be read", async () => {
    const repos = await owned();
    repos.egressGrants.findByWorkspace = async () => {
      throw new Error("unavailable");
    };
    await expect(egressRoutesFor(repos, botScreen(bot("b1")))).rejects.toThrow("unavailable");
    await expect(effectiveEgressGrant(repos, bot("b1"))).rejects.toThrow("unavailable");
  });

  it("throws for a screen whose owner it cannot tell or that is on another machine", async () => {
    const repos = await owned();
    await repos.egressGrants.upsert(grant({ botId: "b1", linkId: "link-b1" }));
    const machineId = sharedMachineId("u1");
    await expect(egressRoutesFor(repos, { machineId, screenId: null })).rejects.toThrow(
      "The computer's owner is unknown.",
    );
    await expect(egressRoutesFor(repos, { machineId, screenId: "missing" })).rejects.toThrow(
      "The computer's owner is unknown.",
    );
    // Another owner's bot named on this owner's machine never reads its routes.
    await expect(egressRoutesFor(repos, { machineId, screenId: "x1" })).rejects.toThrow(
      "The computer's owner is unknown.",
    );
  });
});

describe("memory egress grants", () => {
  it("finds a bot's grant, revoked or not, and returns copies", async () => {
    const repos = createMemoryRepos();
    expect(await repos.egressGrants.findByBot("b1")).toBeNull();
    const stored = grant();
    await repos.egressGrants.upsert(stored);
    stored.deviceId = "mutated";
    const found = await repos.egressGrants.findByBot("b1");
    expect(found).toEqual(grant());
    if (found) found.linkId = "mutated";
    expect(await repos.egressGrants.findByBot("b1")).toEqual(grant());

    const revokedAt = new Date("2026-02-01T00:00:00.000Z");
    await repos.egressGrants.revoke("b1", revokedAt);
    // Revoking again keeps the first time; an unknown bot is a no-op.
    await repos.egressGrants.revoke("b1", new Date("2026-03-01T00:00:00.000Z"));
    await repos.egressGrants.revoke("missing", revokedAt);
    expect(await repos.egressGrants.findByBot("b1")).toEqual(grant({ revokedAt }));
    expect(await repos.egressGrants.findByBot("missing")).toBeNull();

    // Re-allowing replaces the link, device and time and clears the revocation.
    const again = grant({ linkId: "link-2", deviceId: "device-2", createdAt: revokedAt });
    await repos.egressGrants.upsert(again);
    expect(await repos.egressGrants.findByBot("b1")).toEqual(again);
  });

  it("lists an owner's active grants only, by creation then bot", async () => {
    const repos = createMemoryRepos();
    await repos.bots.create(bot("b1"));
    await repos.bots.create(bot("b2"));
    await repos.bots.create(bot("b3"));
    await repos.bots.create(bot("x1", { userId: "u2" }));
    const later = new Date(createdAt.getTime() + 1_000);
    await repos.egressGrants.upsert(grant({ botId: "b2", linkId: "l2", createdAt: later }));
    await repos.egressGrants.upsert(grant({ botId: "b3", linkId: "l3" }));
    await repos.egressGrants.upsert(grant({ botId: "b1", linkId: "l1" }));
    await repos.egressGrants.upsert(grant({ botId: "x1", linkId: "lx" }));
    await repos.egressGrants.revoke("b3", later);
    expect((await repos.egressGrants.listActiveByUser("u1")).map((each) => each.linkId)).toEqual([
      "l1",
      "l2",
    ]);
    expect(await repos.egressGrants.listActiveByUser("u2")).toEqual([
      grant({ botId: "x1", linkId: "lx" }),
    ]);
    expect(await repos.egressGrants.listActiveByUser("nobody")).toEqual([]);
  });
});
