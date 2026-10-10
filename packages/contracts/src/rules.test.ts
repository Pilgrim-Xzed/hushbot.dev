import { describe, expect, it } from "vitest";
import type * as z from "zod";
import {
  appContract,
  CreateRuleInput,
  LIMITS,
  limitErrors,
  RULE_ACTION_MAX_LENGTH,
  RULE_POLICIES,
  RULES_PER_ACCOUNT_MAX,
  RuleActionInput,
  RulePolicySchema,
  RuleSchema,
} from "./index.js";

/** The zod input schema a contract procedure validates with. */
function inputOf(procedure: unknown) {
  return (procedure as { "~orpc": { inputSchema: z.ZodType } })["~orpc"].inputSchema;
}

/** The zod output schema a contract procedure validates with. */
function outputOf(procedure: unknown) {
  return (procedure as { "~orpc": { outputSchema: z.ZodType } })["~orpc"].outputSchema;
}

/** The typed errors a contract procedure declares. */
function errorMap(procedure: unknown) {
  return (procedure as { "~orpc": { errorMap: unknown } })["~orpc"].errorMap;
}

const rule = {
  id: "rule-1",
  action: "send an email",
  policy: "ask",
  createdAt: "2026-03-01T00:00:00.000Z",
};

describe("owner rules", () => {
  it("caps rules per account and the length of an action", () => {
    expect(RULES_PER_ACCOUNT_MAX).toBe(20);
    expect(RULE_ACTION_MAX_LENGTH).toBe(120);
  });

  it("trims an action and refuses an empty or overlong one", () => {
    expect(RuleActionInput.parse("  post on social media  ")).toBe("post on social media");
    expect(RuleActionInput.safeParse("   ").success).toBe(false);
    expect(RuleActionInput.safeParse("a".repeat(RULE_ACTION_MAX_LENGTH)).success).toBe(true);
    expect(RuleActionInput.safeParse("a".repeat(RULE_ACTION_MAX_LENGTH + 1)).success).toBe(false);
  });

  it("knows only the allow and ask policies", () => {
    expect(RULE_POLICIES).toEqual(["allow", "ask"]);
    for (const policy of RULE_POLICIES) expect(RulePolicySchema.parse(policy)).toBe(policy);
    expect(RulePolicySchema.safeParse("deny").success).toBe(false);
    expect(RulePolicySchema.safeParse("").success).toBe(false);
  });

  it("builds a create input from a trimmed action and a policy", () => {
    expect(CreateRuleInput.parse({ action: " spend money ", policy: "allow" })).toEqual({
      action: "spend money",
      policy: "allow",
    });
    expect(CreateRuleInput.safeParse({ action: "spend money" }).success).toBe(false);
    expect(CreateRuleInput.safeParse({ action: "", policy: "ask" }).success).toBe(false);
  });

  it("puts no account on the wire rule", () => {
    expect(RuleSchema.parse(rule)).toEqual(rule);
    expect(RuleSchema.safeParse({ ...rule, policy: "maybe" }).success).toBe(false);
    expect(RuleSchema.safeParse({ ...rule, createdAt: "yesterday" }).success).toBe(false);
    expect(Object.keys(RuleSchema.shape)).toEqual(["id", "action", "policy", "createdAt"]);
  });

  it("declares list, create and delete, with only create capped", () => {
    expect(inputOf(appContract.rules.list).parse({})).toEqual({});
    expect(outputOf(appContract.rules.list).parse({ rules: [rule] })).toEqual({ rules: [rule] });
    expect(inputOf(appContract.rules.create)).toBe(CreateRuleInput);
    expect(outputOf(appContract.rules.create).parse({ rule })).toEqual({ rule });
    expect(errorMap(appContract.rules.create)).toEqual(limitErrors);
    expect(inputOf(appContract.rules.delete).parse({ ruleId: "rule-1" })).toEqual({
      ruleId: "rule-1",
    });
    expect(outputOf(appContract.rules.delete).parse({ ok: true })).toEqual({ ok: true });
    expect(LIMITS).toContain("rules");
    expect(limitErrors.LIMIT_REACHED.data.parse({ limit: "rules" })).toEqual({ limit: "rules" });
  });
});
