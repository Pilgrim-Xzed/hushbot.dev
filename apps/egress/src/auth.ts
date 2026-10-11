import { createHash, createHmac, timingSafeEqual } from "node:crypto";

/** A machine id as the API sends it; the proxy login's username. */
export const MACHINE_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;

/** An owner link's id: the UUID the API mints each time an owner turns the route on. */
export const LINK_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A sandbox login with this username prefix asks for the owner's link, not the proxy's address. */
export const LINK_LOGIN_PREFIX = "link:";

const PASSWORD_PATTERN = /^[0-9a-f]{64}$/;

const hmac = (secret: string, message: string): string =>
  createHmac("sha256", secret).update(message).digest("hex");

/**
 * A machine's password at the proxy: hex HMAC-SHA256 under the egress secret.
 * The prefix keeps the egress secret from ever minting anything else. The
 * API derives the same value (packages/adapters, egressPasswordFor), so the
 * proxy holds no list of machines and no secret ever enters a sandbox.
 */
export function egressPasswordFor(secret: string, machineId: string): string {
  return hmac(secret, `hush-egress-v1:${machineId}`);
}

/** What a sandbox presents, as `link:<linkId>`, to browse through the owner's link. */
export function relaySandboxPasswordFor(secret: string, linkId: string): string {
  return hmac(secret, `hush-relay-sandbox-v1:${linkId}`);
}

/** What the owner's desktop presents in HELLO and REAUTH; good until `exp` (unix seconds). */
export function relayDesktopPasswordFor(secret: string, linkId: string, exp: number): string {
  return hmac(secret, `hush-relay-desktop-v1:${linkId}:${exp}`);
}

/**
 * Compared over SHA-256 digests in constant time, so neither the length nor
 * the content of a guess shows in the timing.
 */
function matches(expected: string, given: Buffer | string): boolean {
  return timingSafeEqual(
    createHash("sha256").update(expected).digest(),
    createHash("sha256").update(given).digest(),
  );
}

/** Whether an RFC 1929 login is a machine's. */
export type LoginCheck = (username: string, password: Buffer) => boolean;

/**
 * Stateless: the expected password is recomputed for whatever username
 * arrives, so the proxy needs no list of who may log in.
 */
export function createLoginCheck(secret: string): LoginCheck {
  return (username, password) =>
    matches(egressPasswordFor(secret, username), password) && MACHINE_ID_PATTERN.test(username);
}

/** The same for a sandbox's `link:<linkId>` login, under its own prefix. */
export function createLinkLoginCheck(secret: string): LoginCheck {
  return (username, password) => {
    const linkId = username.slice(LINK_LOGIN_PREFIX.length);
    return (
      matches(relaySandboxPasswordFor(secret, linkId), password) &&
      username.startsWith(LINK_LOGIN_PREFIX) &&
      LINK_ID_PATTERN.test(linkId)
    );
  };
}

/** Whether a desktop's credential is genuine; whether `exp` has passed is the caller's to check. */
export type DesktopCheck = (linkId: string, exp: number, password: string) => boolean;

export function createDesktopCheck(secret: string): DesktopCheck {
  return (linkId, exp, password) =>
    Number.isSafeInteger(exp) &&
    LINK_ID_PATTERN.test(linkId) &&
    PASSWORD_PATTERN.test(password) &&
    matches(relayDesktopPasswordFor(secret, linkId, exp), password);
}
