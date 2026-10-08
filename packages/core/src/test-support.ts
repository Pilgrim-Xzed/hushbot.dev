import type { PlanId } from "@hush/contracts";
import type { Repos } from "./repos.js";

/** Far enough ahead that fixed-clock tests never reach it. */
const FAR_FUTURE = new Date("2100-01-01T00:00:00.000Z");

/**
 * Test-only: gives a user a team on an active plan so gated actions pass.
 * Not exported from the package entry point.
 */
export async function seedEntitlement(
  repos: Repos,
  userId: string,
  options: { planId?: PlanId; currentPeriodEnd?: Date } = {},
): Promise<{ teamId: string }> {
  const teamId = `team-${userId}`;
  const createdAt = new Date("2026-01-01T00:00:00.000Z");
  await repos.teams.create({ id: teamId, ownerId: userId, name: "Night Shift", createdAt });
  await repos.subscriptions.save({
    teamId,
    planId: options.planId ?? "top_secret",
    term: "month",
    provider: "local",
    currentPeriodEnd: options.currentPeriodEnd ?? FAR_FUTURE,
    createdAt,
    updatedAt: createdAt,
  });
  return { teamId };
}
