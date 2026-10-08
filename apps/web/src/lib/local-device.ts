import { useCallback, useState } from "react";

const DEVICE_ID_KEY = "hush.deviceId";

declare global {
  interface Window {
    /** Optionally set by the desktop shell's preload; the hostname never leaves the device. */
    hushHost?: { hostname?: string };
  }
}

function randomId(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return `dev-${Math.random().toString(36).slice(2)}-${Date.now().toString(36)}`;
  }
}

/**
 * A stable, opaque id for this device — never a hostname or any other PII. It
 * is the only thing sent when granting a bot access to this machine, and lives
 * only in this device's localStorage.
 */
export function localDeviceId(): string {
  try {
    const existing = localStorage.getItem(DEVICE_ID_KEY);
    if (existing) return existing;
    const id = randomId();
    localStorage.setItem(DEVICE_ID_KEY, id);
    return id;
  } catch {
    // Private windows or blocked storage: a per-session id still grants one device.
    return randomId();
  }
}

/** The human label for this machine, rendered on-device only and never sent to the API. */
export function localDeviceLabel(): string {
  const hostname = window.hushHost?.hostname?.trim();
  return hostname && hostname.length > 0 ? hostname : "This computer";
}

/**
 * The device's label (for display) plus a lazy `ensureDeviceId`. Nothing is
 * written to storage until the owner actually grants access — so merely opening
 * a bot never creates a device id.
 */
export function useLocalDevice(): { ensureDeviceId: () => string; label: string } {
  const [label] = useState(() => localDeviceLabel());
  const ensureDeviceId = useCallback(() => localDeviceId(), []);
  return { ensureDeviceId, label };
}
