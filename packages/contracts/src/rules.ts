import * as z from "zod";
import { Id, IsoDate } from "./domain.js";

/**
 * Owner rules: short rules of the form "When a bot wants to <action>, it
 * should <allow | ask>". They belong to the account, not a bot or team, so
 * every bot the owner has follows them, task sessions included. Rule text is
 * user content: never logged or evented.
 */
export const RULES_PER_ACCOUNT_MAX = 20;
export const RULE_ACTION_MAX_LENGTH = 120;

/** What a bot does when the action comes up: go ahead, or ask its owner first. */
export const RULE_POLICIES = ["allow", "ask"] as const;
export const RulePolicySchema = z.enum(RULE_POLICIES);
export type RulePolicy = z.infer<typeof RulePolicySchema>;

/** Raw action input; trimmed. Rule text is user content: never logged. */
export const RuleActionInput = z.string().trim().min(1).max(RULE_ACTION_MAX_LENGTH);

/** Wire rule — never carries userId. */
export const RuleSchema = z.object({
  id: Id,
  action: z.string(),
  policy: RulePolicySchema,
  createdAt: IsoDate,
});
export type Rule = z.infer<typeof RuleSchema>;

export const CreateRuleInput = z.object({ action: RuleActionInput, policy: RulePolicySchema });
export type CreateRuleInput = z.input<typeof CreateRuleInput>;
