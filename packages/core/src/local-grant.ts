import type { LocalGrantState } from "@hush/contracts";
import type { LocalComputerGrant } from "./domain.js";

/** A grant lets a bot use the owner's own machine while it exists and is unrevoked. */
export function isLocalGrantActive(grant: LocalComputerGrant | null): boolean {
  return grant !== null && grant.revokedAt === null;
}

/**
 * The grant as the owner sees it on the wire. Carries no device id or hostname —
 * only whether the bot is connected to this account's machine and since when.
 */
export function localGrantState(grant: LocalComputerGrant | null): LocalGrantState {
  return isLocalGrantActive(grant)
    ? { connected: true, since: (grant as LocalComputerGrant).createdAt.toISOString() }
    : { connected: false, since: null };
}
