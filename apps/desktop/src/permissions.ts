import { isSameOrigin } from "./url-policy.js";

/**
 * Deny by default. The app origin may write the clipboard, show notifications
 * and use the microphone (the composer's dictation); nothing may use the
 * camera, location, or anything else, and no other origin gets anything.
 * Pure, so the session handlers in main.ts stay one line each.
 */
export const RENDERER_PERMISSIONS: ReadonlySet<string> = new Set([
  "clipboard-sanitized-write",
  "notifications",
  "media",
]);

export function permissionAllowed(
  permission: string,
  requestingUrl: string | undefined,
  appUrl: string,
  mediaTypes: readonly string[] = [],
): boolean {
  if (!RENDERER_PERMISSIONS.has(permission)) return false;
  if (requestingUrl === undefined || !isSameOrigin(requestingUrl, appUrl)) return false;
  if (permission !== "media") return true;
  return mediaTypes.length > 0 && mediaTypes.every((type) => type === "audio");
}
