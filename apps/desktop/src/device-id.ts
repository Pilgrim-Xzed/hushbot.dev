/**
 * This install's device id: `device.json` in userData holds `{"id": <uuid>}`
 * and nothing else. A random UUID made on first use, never a hostname or
 * anything about the Mac; it names this install to the API when a bot is
 * routed through it ("Through your Mac"), and the shell asks for that
 * install's links with it. Pure, like the other small-file parsers.
 */

/** The device file never needs more than this; anything larger is not ours. */
export const MAX_DEVICE_BYTES = 128;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** A lowercase UUID v4, or null for anything else. */
export function parseDeviceId(raw: unknown): string | null {
  return typeof raw === "string" && UUID.test(raw) ? raw : null;
}

/** The device file's text: the id and nothing else. */
export function formatStoredDeviceId(id: string): string {
  return JSON.stringify({ id });
}

/** The id read back from disk; null for anything else, including no file. */
export function parseStoredDeviceId(text: string | null): string | null {
  if (text === null) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  return parseDeviceId((raw as Record<string, unknown>).id);
}

/**
 * The stored id, or a new one written for next time. A write that fails
 * still returns the new id for this run; the next launch makes another.
 */
export function loadDeviceId(
  read: () => string | null,
  write: (text: string) => boolean,
  create: () => string,
): string {
  const stored = parseStoredDeviceId(read());
  if (stored) return stored;
  const id = create();
  write(formatStoredDeviceId(id));
  return id;
}
