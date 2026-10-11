/**
 * The one API call the shell makes on its own: `computer.egressLink`, which
 * hands this install short-lived credentials for the links of the bots routed
 * through it. A plain oRPC POST (`{"json": input}` in, `{"json": output}`
 * out) through the window session, so the session cookie and the API's
 * request guard work as they do for the renderer: the app origin, a JSON
 * body, no cross-site fetch metadata. Pure, with the fetch injected; the
 * answer is held in memory, its credentials handed to the link child and its
 * bot ids kept in main to say which bots this Mac carries; never stored,
 * logged or shown.
 */

export const EGRESS_LINK_PATH = "/rpc/computer/egressLink";
/** More links than any owner has bots on one machine; a larger answer is not ours. */
export const MAX_LINKS = 64;
const MAX_RESPONSE_BYTES = 64 * 1024;
const FETCH_TIMEOUT_MS = 15_000;

/** Where the relay listens and the SHA-256 of its certificate, which the link pins. */
export type RelayAddress = { host: string; port: number; fingerprint: string };
/** One bot's link: its id, the deadline in unix seconds, and the password for it. */
export type LinkCredential = { link: string; exp: number; password: string };
/** A link as the API names it: with the owner's bot it carries, which only main keeps. */
export type GrantedLink = LinkCredential & { botId: string; botIds?: string[] };

export type EgressLinkResult =
  | { kind: "links"; relay: RelayAddress | null; links: GrantedLink[] }
  /** The session is gone (signed out): hold no link. */
  | { kind: "unauthorized" }
  /** Offline, a server error or an answer that is not ours: try again later. */
  | { kind: "failed" };

export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

const HOST = /^[A-Za-z0-9.:-]{1,253}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** An opaque id, safe as an object key. */
const BOT_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

export function isLinkId(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseRelay(raw: unknown): RelayAddress | null {
  if (!isRecord(raw)) return null;
  const { host, port, fingerprint } = raw;
  if (typeof host !== "string" || !HOST.test(host)) return null;
  if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65_535) return null;
  if (typeof fingerprint !== "string" || !HEX64.test(fingerprint)) return null;
  return { host, port, fingerprint };
}

/** The credential alone: anything else on the item is dropped. */
function parseLink(raw: unknown): LinkCredential | null {
  if (!isRecord(raw)) return null;
  const { link, exp, password } = raw;
  if (!isLinkId(link)) return null;
  if (typeof exp !== "number" || !Number.isSafeInteger(exp) || exp <= 0) return null;
  if (typeof password !== "string" || !HEX64.test(password)) return null;
  return { link, exp, password };
}

function parseGrantedLink(raw: unknown): GrantedLink | null {
  const link = parseLink(raw);
  if (!link || !isRecord(raw)) return null;
  const { botId, botIds } = raw;
  if (typeof botId !== "string" || !BOT_ID.test(botId)) return null;
  if (botIds === undefined) return { botId, ...link };
  if (
    !Array.isArray(botIds) ||
    botIds.length === 0 ||
    botIds.length > 512 ||
    !botIds.every((id) => typeof id === "string" && BOT_ID.test(id)) ||
    !botIds.includes(botId)
  )
    return null;
  return { botId, botIds: [...new Set(botIds)], ...link };
}

/**
 * At most MAX_LINKS well-formed items with distinct link ids. Strict (null when
 * any item is not) for main's own messages; lenient for the API's answer, where
 * one odd item is skipped so every other bot this Mac carries still connects.
 */
function parseList<T extends LinkCredential>(
  raw: unknown,
  parse: (item: unknown) => T | null,
  lenient = false,
): T[] | null {
  if (!Array.isArray(raw) || raw.length > MAX_LINKS) return null;
  const links: T[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const link = parse(item);
    if (!link || seen.has(link.link)) {
      if (lenient) continue;
      return null;
    }
    seen.add(link.link);
    links.push(link);
  }
  return links;
}

/** Credentials as main hands them to the link child. */
export function parseLinks(raw: unknown): LinkCredential[] | null {
  return parseList(raw, parseLink);
}

/** The procedure's output inside oRPC's envelope; null for anything else. */
export function parseEgressLink(
  body: unknown,
): { relay: RelayAddress | null; links: GrantedLink[] } | null {
  if (!isRecord(body) || !isRecord(body.json)) return null;
  const { relay: rawRelay, links: rawLinks } = body.json;
  const relay = rawRelay === null ? null : parseRelay(rawRelay);
  const links = parseList(rawLinks, parseGrantedLink, true);
  if ((rawRelay !== null && relay === null) || links === null) return null;
  return { relay, links };
}

/** The POST for this install's links, on the app origin. */
export function egressLinkRequest(
  appOrigin: string,
  deviceId: string,
): { url: string; init: RequestInit } {
  return {
    url: `${appOrigin}${EGRESS_LINK_PATH}`,
    init: {
      method: "POST",
      headers: { "content-type": "application/json", origin: appOrigin },
      body: JSON.stringify({ json: { deviceId } }),
      credentials: "include",
      cache: "no-store",
      redirect: "error",
    },
  };
}

/** The body as text, or null past `max` bytes. */
async function readCapped(response: Response, max: number): Promise<string | null> {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** Asks the API for this install's links. Never throws. */
export async function fetchEgressLink(
  fetch: Fetch,
  appOrigin: string,
  deviceId: string,
): Promise<EgressLinkResult> {
  const { url, init } = egressLinkRequest(appOrigin, deviceId);
  try {
    const response = await fetch(url, { ...init, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (response.status === 401) return { kind: "unauthorized" };
    // An API without the procedure has no relay either.
    if (response.status === 404) return { kind: "links", relay: null, links: [] };
    if (!response.ok) return { kind: "failed" };
    const text = await readCapped(response, MAX_RESPONSE_BYTES);
    const parsed = text === null ? null : parseEgressLink(JSON.parse(text));
    return parsed ? { kind: "links", ...parsed } : { kind: "failed" };
  } catch {
    return { kind: "failed" };
  }
}

/** Prepare the pet's first message without handing it a device id or credentials. */
export async function prepareEgress(
  fetch: Fetch,
  appOrigin: string,
  deviceId: string,
): Promise<boolean> {
  const { init } = egressLinkRequest(appOrigin, deviceId);
  const post = async (path: string, body: unknown): Promise<unknown> => {
    const response = await fetch(`${appOrigin}/rpc/${path}`, {
      ...init,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) return null;
    const text = await readCapped(response, MAX_RESPONSE_BYTES);
    return text === null ? null : JSON.parse(text);
  };
  try {
    const status = await post("system/status", { json: {} });
    if (!isRecord(status) || !isRecord(status.json) || !isRecord(status.json.computers)) {
      return false;
    }
    const enabled = status.json.computers.egress;
    if (enabled === false) return true;
    if (enabled !== true) return false;
    const result = await post("computer/initializeEgress", { json: { deviceId } });
    return isRecord(result) && isRecord(result.json) && result.json.ok === true;
  } catch {
    return false;
  }
}

/** The API's session cookie (`__Host-hush_session`, or `hush_session_<port>` on plain http). */
export function isSessionCookie(name: string): boolean {
  return name === "__Host-hush_session" || /^hush_session_\d{1,5}$/.test(name);
}
