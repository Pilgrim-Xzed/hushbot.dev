import { describe, expect, it } from "vitest";
import { resolveLocks, resolveRepos } from "./repos.js";

describe("resolveRepos", () => {
  it("defaults to memory repos", async () => {
    const repos = await resolveRepos({});
    const user = {
      id: "user-1",
      accountHash: "fake-hash",
      createdAt: new Date(),
      backupConfirmedAt: null,
    };
    await repos.users.create(user);
    expect(await repos.users.findById("user-1")).toEqual(user);
  });

  it("requires DATABASE_URL in prisma mode", async () => {
    await expect(resolveRepos({ HUSH_REPOS: "prisma" })).rejects.toThrow("DATABASE_URL");
    await expect(resolveLocks({ HUSH_REPOS: "prisma" })).rejects.toThrow("DATABASE_URL");
  });

  it("keeps the no-configuration lock path offline", async () => {
    const locks = await resolveLocks({});
    await expect(locks.withLock("fixture-bot", async () => "done")).resolves.toBe("done");
  });

  it("rejects unknown modes", async () => {
    await expect(resolveRepos({ HUSH_REPOS: "postgres" })).rejects.toThrow("Unknown HUSH_REPOS");
  });
});
