import { createHash, createHmac, timingSafeEqual } from "node:crypto";

/** A machine id as the API sends it; the proxy login's username. */
export const MACHINE_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;

/**
 * A machine's password at the proxy: hex HMAC-SHA256 under the egress secret.
 * The prefix keeps the egress secret from ever minting anything else. The
 * API derives the same value (packages/adapters, egressPasswordFor), so the
 * proxy holds no list of machines and no secret ever enters a sandbox.
 */
export function egressPasswordFor(secret: string, machineId: string): string {
  return createHmac("sha256", secret).update(`hush-egress-v1:${machineId}`).digest("hex");
}

/** Whether an RFC 1929 login is a machine's. */
export type LoginCheck = (username: string, password: Buffer) => boolean;

/**
 * Stateless: the expected password is recomputed for whatever username
 * arrives and compared over SHA-256 digests in constant time, so neither the
 * length nor the content of a guess shows in the timing.
 */
export function createLoginCheck(secret: string): LoginCheck {
  return (username, password) => {
    const expected = createHash("sha256").update(egressPasswordFor(secret, username)).digest();
    const given = createHash("sha256").update(password).digest();
    return timingSafeEqual(expected, given) && MACHINE_ID_PATTERN.test(username);
  };
}
