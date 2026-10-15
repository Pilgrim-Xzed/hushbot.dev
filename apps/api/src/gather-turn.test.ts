import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { GATHER_TURN_TTL_SECONDS, gatherIceServers, resolveGatherTurn } from "./gather-turn.js";

const secret = "fictional-test-relay-secret-with-enough-entropy";

describe("self-hosted Gather relay", () => {
  it("makes no relay the default and never requires configuration", () => {
    expect(resolveGatherTurn({})).toBeNull();
    expect(gatherIceServers(null, "sample-peer", new Date())).toEqual([]);
  });
  it("validates paired configuration with fixed errors that never repeat secret or URL", () => {
    for (const env of [
      { HUSH_GATHER_TURN_URL: "turn:relay.example.test:3478" },
      { HUSH_GATHER_TURN_SECRET: secret },
      { HUSH_GATHER_TURN_URL: "https://relay.example.test", HUSH_GATHER_TURN_SECRET: secret },
      {
        HUSH_GATHER_TURN_URL: "turn:login:password@relay.example.test",
        HUSH_GATHER_TURN_SECRET: secret,
      },
      { HUSH_GATHER_TURN_URL: "turn:relay.example.test:99999", HUSH_GATHER_TURN_SECRET: secret },
      {
        HUSH_GATHER_TURN_URL: "turns:relay.example.test?transport=udp",
        HUSH_GATHER_TURN_SECRET: secret,
      },
    ]) {
      const error = (() => {
        try {
          resolveGatherTurn(env);
        } catch (error) {
          return error;
        }
      })();
      expect(error).toBeInstanceOf(Error);
      expect(String(error)).not.toContain(secret);
      expect(String(error)).not.toContain("relay.example.test");
    }
  });
  it("generates deterministic expiring credentials containing only an ephemeral peer id", () => {
    const config = resolveGatherTurn({
      HUSH_GATHER_TURN_URL: "turns:relay.example.test:5349?transport=tcp",
      HUSH_GATHER_TURN_SECRET: secret,
    });
    const now = new Date("2026-01-02T00:00:00.000Z");
    const servers = gatherIceServers(config, "sample-peer", now);
    const username = `${now.getTime() / 1_000 + GATHER_TURN_TTL_SECONDS}:sample-peer`;
    expect(servers).toEqual([
      {
        urls: ["turns:relay.example.test:5349?transport=tcp"],
        username,
        credential: createHmac("sha1", secret).update(username).digest("base64"),
      },
    ]);
    expect(JSON.stringify(servers)).not.toContain(secret);
    expect(gatherIceServers(config, "sample-other-peer", now)).not.toEqual(servers);
  });
});
