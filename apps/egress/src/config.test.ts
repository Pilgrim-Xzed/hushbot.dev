import { describe, expect, it } from "vitest";
import {
  DEFAULT_TLS_CERT,
  DEFAULT_TLS_KEY,
  resolveEgressConfig,
  resolveEgressSecret,
  resolveListenPort,
  resolvePorts,
  resolvePublicIp,
} from "./config.js";

const SECRET = "fake-egress-secret-for-tests-0123456789";

/** Every resolver error names its variable and never echoes what it was given. */
function failure(resolve: () => unknown, value: string): string {
  try {
    resolve();
  } catch (error) {
    const message = (error as Error).message;
    expect(message).not.toContain(value);
    return message;
  }
  throw new Error("expected a failure");
}

describe("egress config", () => {
  it("needs only the secret, and defaults the rest", () => {
    const config = resolveEgressConfig({ HUSH_EGRESS_SECRET: SECRET });
    expect(config).toEqual({
      secret: SECRET,
      certPath: DEFAULT_TLS_CERT,
      keyPath: DEFAULT_TLS_KEY,
      listenHost: "127.0.0.1",
      listenPort: 8443,
      publicIp: null,
      ports: new Set([80, 443]),
    });
  });

  it("reads every variable", () => {
    const config = resolveEgressConfig({
      HUSH_EGRESS_SECRET: SECRET,
      HUSH_EGRESS_TLS_CERT: "/tmp/cert.pem",
      HUSH_EGRESS_TLS_KEY: "/tmp/key.pem",
      HUSH_EGRESS_LISTEN_HOST: "0.0.0.0",
      HUSH_EGRESS_LISTEN_PORT: "9443",
      HUSH_EGRESS_PUBLIC_IP: "192.0.2.10",
      HUSH_EGRESS_PORTS: "80, 443,8443",
    });
    expect(config).toEqual({
      secret: SECRET,
      certPath: "/tmp/cert.pem",
      keyPath: "/tmp/key.pem",
      listenHost: "0.0.0.0",
      listenPort: 9443,
      publicIp: "192.0.2.10",
      ports: new Set([80, 443, 8443]),
    });
  });

  it("refuses a missing or short secret without echoing it", () => {
    expect(() => resolveEgressSecret({})).toThrow("HUSH_EGRESS_SECRET is not set");
    expect(() => resolveEgressSecret({ HUSH_EGRESS_SECRET: "  " })).toThrow(
      "HUSH_EGRESS_SECRET is not set",
    );
    const short = "short-secret-value";
    expect(failure(() => resolveEgressSecret({ HUSH_EGRESS_SECRET: short }), short)).toContain(
      "HUSH_EGRESS_SECRET",
    );
  });

  it("refuses malformed ports, addresses and allowlists by name", () => {
    for (const value of ["abc", "0", "70000", "-1", "443x"]) {
      expect(failure(() => resolveListenPort({ HUSH_EGRESS_LISTEN_PORT: value }), value)).toContain(
        "HUSH_EGRESS_LISTEN_PORT",
      );
    }
    for (const value of ["not-an-ip", "34.19.49.85:443"]) {
      expect(failure(() => resolvePublicIp({ HUSH_EGRESS_PUBLIC_IP: value }), value)).toContain(
        "HUSH_EGRESS_PUBLIC_IP",
      );
    }
    for (const value of ["80,ssh", "80,,443", "0", "99999"]) {
      expect(failure(() => resolvePorts({ HUSH_EGRESS_PORTS: value }), value)).toContain(
        "HUSH_EGRESS_PORTS",
      );
    }
  });
});
