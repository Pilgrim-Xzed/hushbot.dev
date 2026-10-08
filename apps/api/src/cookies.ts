const CLEARED_EXPIRY = "Thu, 01 Jan 1970 00:00:00 GMT";

export interface SessionCookieOptions {
  name: string;
  secure: boolean;
}

/**
 * `__Host-` pins a secure cookie to this exact host and path. Plain http has
 * no such prefix, so the dev cookie carries the API port instead: parallel
 * local stacks on 127.0.0.1 then never overwrite each other's session.
 */
export function sessionCookieName(secure: boolean, port: number): string {
  return secure ? "__Host-hush_session" : `hush_session_${port}`;
}

/** The value of the cookie with exactly this name; empty values count as absent. */
export function readSessionToken(
  cookieHeader: string | undefined,
  name: string,
): string | undefined {
  if (!cookieHeader) return undefined;
  for (const part of cookieHeader.split(";")) {
    const pair = part.trim();
    if (!pair.startsWith(`${name}=`)) continue;
    const value = pair.slice(name.length + 1);
    return value.length > 0 ? value : undefined;
  }
  return undefined;
}

function serialize(options: SessionCookieOptions, value: string, attributes: string[]): string {
  const parts = [`${options.name}=${value}`, "Path=/", ...attributes, "HttpOnly", "SameSite=Lax"];
  if (options.secure) parts.push("Secure");
  return parts.join("; ");
}

/** Expires with the session itself: both Expires and Max-Age, from the session's real end. */
export function sessionCookie(
  options: SessionCookieOptions,
  token: string,
  expiresAt: Date,
  now: Date,
): string {
  const maxAge = Math.max(0, Math.floor((expiresAt.getTime() - now.getTime()) / 1000));
  return serialize(options, token, [`Expires=${expiresAt.toUTCString()}`, `Max-Age=${maxAge}`]);
}

export function clearedSessionCookie(options: SessionCookieOptions): string {
  return serialize(options, "", [`Expires=${CLEARED_EXPIRY}`, "Max-Age=0"]);
}
