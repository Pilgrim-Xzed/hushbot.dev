import { randomUUID } from "node:crypto";
import type { RulePolicy, Rule as WireRule } from "@hush/contracts";
import { RULES_PER_ACCOUNT_MAX, RuleActionInput, RulePolicySchema } from "@hush/contracts";
import type { ChatDeps } from "./chat.js";
import type { OwnerRule } from "./domain.js";
import { LimitReachedError } from "./errors.js";

export type RuleDeps = Pick<ChatDeps, "repos" | "now" | "locks">;

/** Wire rule — never carries userId. */
export function wireRule(rule: OwnerRule): WireRule {
  return {
    id: rule.id,
    action: rule.action,
    policy: rule.policy,
    createdAt: rule.createdAt.toISOString(),
  };
}

/** The owner's rules in the order they were set. */
export async function listRules(
  deps: Pick<RuleDeps, "repos">,
  userId: string,
): Promise<OwnerRule[]> {
  return deps.repos.rules.listByUser(userId);
}

/**
 * Adds a rule, counted and inserted in one step under the owner's `user:` key
 * (the one bot creation holds), so concurrent creates cannot pass the cap.
 * Throws LimitReachedError("rules").
 */
export async function createRule(
  deps: RuleDeps,
  input: { userId: string; action: string; policy: RulePolicy },
): Promise<OwnerRule> {
  const action = RuleActionInput.safeParse(input.action);
  const policy = RulePolicySchema.safeParse(input.policy);
  if (!action.success || !policy.success) throw new Error("Invalid rule");
  return deps.locks.withLock(`user:${input.userId}`, async () => {
    const count = await deps.repos.rules.countByUser(input.userId);
    if (count >= RULES_PER_ACCOUNT_MAX) throw new LimitReachedError("rules");
    const rule: OwnerRule = {
      id: randomUUID(),
      userId: input.userId,
      action: action.data,
      policy: policy.data,
      createdAt: deps.now(),
    };
    await deps.repos.rules.create(rule);
    return rule;
  });
}

/** A no-op for a missing rule or another account's. */
export async function deleteRule(
  deps: Pick<RuleDeps, "repos">,
  userId: string,
  id: string,
): Promise<void> {
  await deps.repos.rules.delete(userId, id);
}
