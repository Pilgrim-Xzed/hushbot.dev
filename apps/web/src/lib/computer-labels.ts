import type { BootStepId, ComputerState } from "@hush/contracts";
import type { EgressBotLink } from "./desktop";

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

/** The switch that routes a bot's browser through its owner's Mac. */
export const EGRESS_SWITCH_LABEL = "Through your Mac";

/** How the routing reads: off speaks to consent; on, the bot's link says how it is going. */
export type EgressLine = "off" | EgressBotLink;

export const EGRESS_LABELS: Record<EgressLine, string> = {
  off: "All bots · Sites will see your Mac’s address.",
  connecting: COMPUTER_CONNECTING_LABEL,
  connected: "Mac connected · Default for all bots",
  offline: "Browsing paused · Connection unavailable",
  replaced: "In use on another Mac",
  elsewhere: "On another Mac",
};

/**
 * The line for a bot's routing: the switch's state, then how this Mac
 * carries the bot. A link not known yet reads as connecting.
 */
export function egressLine(on: boolean, link: EgressBotLink | null): EgressLine {
  if (!on) return "off";
  return link ?? "connecting";
}
