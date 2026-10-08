import { TEAM_NAME_MAX_LENGTH } from "@hush/contracts";
import { describe, expect, it } from "vitest";
import { createMemoryRepos } from "./memory.js";
import { TeamExistsError } from "./repos.js";
import { createTeam, getTeamForUser } from "./teams.js";

const now = () => new Date("2026-02-01T00:00:00.000Z");

function makeDeps() {
  return { repos: createMemoryRepos(), now };
}

describe("createTeam", () => {
  it("creates the owner's team with a trimmed name", async () => {
    const deps = makeDeps();
    const team = await createTeam(deps, { ownerId: "u1", name: "  Quiet Harbor  " });
    expect(team).toMatchObject({ ownerId: "u1", name: "Quiet Harbor", createdAt: now() });
    expect(team.id).not.toBe("");
    expect(await getTeamForUser(deps, "u1")).toEqual(team);
    expect(await deps.repos.teams.findById(team.id)).toEqual(team);
  });

  it("allows one team per owner", async () => {
    const deps = makeDeps();
    const first = await createTeam(deps, { ownerId: "u1", name: "Night Shift" });
    await expect(createTeam(deps, { ownerId: "u1", name: "Paper Lantern" })).rejects.toBeInstanceOf(
      TeamExistsError,
    );
    expect(await getTeamForUser(deps, "u1")).toEqual(first);
    // Another owner may reuse the same name.
    await expect(createTeam(deps, { ownerId: "u2", name: "Night Shift" })).resolves.toMatchObject({
      ownerId: "u2",
    });
  });

  it("relies on the repo to close the check-then-create race", async () => {
    const deps = makeDeps();
    const results = await Promise.allSettled([
      createTeam(deps, { ownerId: "u1", name: "One" }),
      createTeam(deps, { ownerId: "u1", name: "Two" }),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find((result) => result.status === "rejected");
    expect((rejected as PromiseRejectedResult).reason).toBeInstanceOf(TeamExistsError);
  });

  it("rejects empty and overlong names without echoing them", async () => {
    const deps = makeDeps();
    for (const name of ["", "   ", "x".repeat(TEAM_NAME_MAX_LENGTH + 1)]) {
      const error = await createTeam(deps, { ownerId: "u1", name }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toBe("Invalid team name");
    }
    expect(await getTeamForUser(deps, "u1")).toBeNull();
    const longest = await createTeam(deps, {
      ownerId: "u1",
      name: "x".repeat(TEAM_NAME_MAX_LENGTH),
    });
    expect(longest.name).toHaveLength(TEAM_NAME_MAX_LENGTH);
  });
});

describe("getTeamForUser", () => {
  it("returns null without a team", async () => {
    expect(await getTeamForUser(makeDeps(), "u1")).toBeNull();
  });
});
