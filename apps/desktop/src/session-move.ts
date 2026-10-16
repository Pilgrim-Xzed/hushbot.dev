import type { Cookies } from "electron";
import { isSessionCookie } from "./link-rpc.js";
import { isSameOrigin } from "./url-policy.js";

/** The part of Electron's cookie store a move needs; tests pass a fake. */
export type CookieJar = Pick<Cookies, "get" | "set" | "remove" | "flushStore">;

/**
 * A domain move: the app now lives at `to` and lived at `from`. The session
 * cookie is host-only (`__Host-`), so it moves to the new address inside this
 * app's own cookie jar and never leaves the Mac. A session already at the new
 * address wins. Moved, not copied, so signing out at the new address stays
 * signed out on the next launch. True when the session was carried over.
 */
export async function moveSession(
  jar: CookieJar,
  from: string | undefined,
  to: string,
): Promise<boolean> {
  if (!from || isSameOrigin(from, to)) return false;
  const [cookie] = (await jar.get({ url: from })).filter((c) => isSessionCookie(c.name));
  if (!cookie) return false;
  const signedIn = (await jar.get({ url: to })).some((c) => isSessionCookie(c.name));
  if (!signedIn) {
    await jar.set({
      url: new URL(to).origin,
      name: cookie.name,
      value: cookie.value,
      path: "/",
      secure: cookie.secure,
      httpOnly: cookie.httpOnly,
      sameSite: cookie.sameSite,
      ...(cookie.expirationDate === undefined ? {} : { expirationDate: cookie.expirationDate }),
    });
  }
  await jar.remove(new URL(from).origin, cookie.name);
  await jar.flushStore();
  return !signedIn;
}
