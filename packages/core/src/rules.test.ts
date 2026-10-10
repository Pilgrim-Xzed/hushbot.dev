import { RULES_PER_ACCOUNT_MAX } from "@hush/contracts";
import { describe, expect, it } from "vitest";
import { LimitReachedError } from "./errors.js";
import { createBotLocks } from "./locks.js";
import { createMemoryRepos } from "./memory.js";
import { createRule, deleteRule, listRules, wireRule } from "./rules.js";

const START = Date.parse("2026-01-02T03:04:05.000Z");

/** A clock that ticks a second per read, so rules never share a creation time. */
function setup() {
  let ms = START;
  const now = () => {
    ms += 1_000;
    return new Date(ms);
  };
  return { repos: createMemoryRepos(), now, locks: createBotLocks() };
}

describe("owner rules", () => {
  it("creates, lists in order and deletes an account's rules", async () => {
    const deps = setup();
    const ask = await createRule(deps, {
      userId: "user-1",
      action: "  send an email ",
      policy: "ask",
    });
    const allow = await createRule(deps, {
      userId: "user-1",
      action: "read the news",
      policy: "allow",
    });
    expect(ask).toEqual({
      id: expect.any(String),
      userId: "user-1",
      action: "send an email",
      policy: "ask",
      createdAt: new Date(START + 1_000),
    });
    expect(await listRules(deps, "user-1")).toEqual([ask, allow]);
    expect(wireRule(ask)).toEqual({
      id: ask.id,
      action: "send an email",
      policy: "ask",
      createdAt: "2026-01-02T03:04:06.000Z",
    });
    await deleteRule(deps, "user-1", ask.id);
    expect(await listRules(deps, "user-1")).toEqual([allow]);
  });

  it("keeps rules per account: another account sees none and cannot delete them", async () => {
    const deps = setup();
    const rule = await createRule(deps, { userId: "user-1", action: "spend money", policy: "ask" });
    expect(await listRules(deps, "user-2")).toEqual([]);
    await deleteRule(deps, "user-2", rule.id);
    await deleteRule(deps, "user-1", "missing");
    expect(await listRules(deps, "user-1")).toEqual([rule]);
  });

  it("refuses an invalid rule before touching the store", async () => {
    const deps = setup();
    await expect(
      createRule(deps, { userId: "user-1", action: "   ", policy: "ask" }),
    ).rejects.toThrow("Invalid rule");
    await expect(
      createRule(deps, { userId: "user-1", action: "x", policy: "deny" as "ask" }),
    ).rejects.toThrow("Invalid rule");
    expect(await listRules(deps, "user-1")).toEqual([]);
  });

  it("caps rules per account, counting concurrent creates in one step", async () => {
    const deps = setup();
    const results = await Promise.allSettled(
      Array.from({ length: RULES_PER_ACCOUNT_MAX + 2 }, (_, index) =>
        createRule(deps, { userId: "user-1", action: `rule ${index}`, policy: "allow" }),
      ),
    );
    const refused = results.filter((result) => result.status === "rejected");
    expect(refused).toHaveLength(2);
    for (const result of refused) {
      expect(result.reason).toBeInstanceOf(LimitReachedError);
      expect((result.reason as LimitReachedError).limit).toBe("rules");
    }
    expect(await listRules(deps, "user-1")).toHaveLength(RULES_PER_ACCOUNT_MAX);
    // Another account has its own cap.
    await createRule(deps, { userId: "user-2", action: "rule", policy: "allow" });
  });
});
