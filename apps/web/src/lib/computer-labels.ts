import type { BootStepId, ComputerState } from "@hush/contracts";

/** The one set of visible computer state words, shared by every surface. */
export const COMPUTER_STATE_LABELS: Record<ComputerState, string> = {
  unavailable: "Not connected",
  off: "Off",
  starting: "Starting…",
  running: "Running",
  error: "Something went wrong.",
};

/** A state not known yet, and a screen waiting on its first frame. */
export const COMPUTER_CONNECTING_LABEL = "Connecting…";

/** A screen getting its stream back; its last frame stays, dimmed. */
export const COMPUTER_RECONNECTING_LABEL = "Reconnecting…";

/** Null is a state not known yet: never shown as "Not connected". */
export function computerStateLabel(state: ComputerState | null): string {
  return state === null ? COMPUTER_CONNECTING_LABEL : COMPUTER_STATE_LABELS[state];
}

/** Boot steps as the starting panel lists them; only the ids cross the wire. */
export const BOOT_STEP_LABELS: Record<BootStepId, string> = {
  reserve: "Reserving a machine",
  boot: "Booting the machine",
  pull: "Pulling computer image",
  start: "Starting desktop",
  verify: "Checking the connection",
};
