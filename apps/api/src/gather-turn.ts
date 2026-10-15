import { createHmac } from "node:crypto";
import type { GatherIceServer } from "@hush/contracts";

export interface GatherTurnConfig {
  url: string;
  secret: string;
}

export const GATHER_TURN_TTL_SECONDS = 15 * 60;

/** Operator configuration only; there is no default relay or discovery request. */
export function resolveGatherTurn(
  env: Record<string, string | undefined>,
): GatherTurnConfig | null {
  const url = env.HUSH_GATHER_TURN_URL?.trim();
  const secret = env.HUSH_GATHER_TURN_SECRET?.trim();
  if (!url && !secret) return null;
  const invalid = () =>
    new Error("Configure a valid HUSH_GATHER_TURN_URL and HUSH_GATHER_TURN_SECRET together.");
  if (!url || url.length > 2_048 || !secret || secret.length < 32 || secret.length > 512)
    throw invalid();
  const match = /^(turns?):([^/?#@\s]+)(?:\?transport=(udp|tcp))?$/.exec(url);
  if (!match) throw invalid();
  try {
    const host = new URL(`https://${match[2]}`);
    if (!host.hostname || host.username || host.password || host.pathname !== "/") throw invalid();
  } catch {
    throw invalid();
  }
  if (match[1] === "turns" && match[3] === "udp") throw invalid();
  return { url, secret };
}

/** coturn REST credentials name only the ephemeral peer, never an account or membership. */
export function gatherIceServers(
  config: GatherTurnConfig | null,
  participantId: string,
  now: Date,
): GatherIceServer[] {
  if (!config) return [];
  const username = `${Math.floor(now.getTime() / 1_000) + GATHER_TURN_TTL_SECONDS}:${participantId}`;
  const credential = createHmac("sha1", config.secret).update(username).digest("base64");
  return [{ urls: [config.url], username, credential }];
}
