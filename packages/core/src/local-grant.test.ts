import { describe, expect, it } from "vitest";
import type { Computer, ComputerProvider } from "./computer.js";
import { localComputerFor } from "./computer.js";
import type { LocalComputerGrant } from "./domain.js";
import { isLocalGrantActive, localGrantState } from "./local-grant.js";

const grant = (over: Partial<LocalComputerGrant> = {}): LocalComputerGrant => ({
  botId: "b1",
  deviceId: "device-1",
  createdAt: new Date("2026-01-02T03:04:05.000Z"),
  revokedAt: null,
  ...over,
});

describe("isLocalGrantActive", () => {
  it("is active only when a grant exists and is not revoked", () => {
    expect(isLocalGrantActive(null)).toBe(false);
    expect(isLocalGrantActive(grant())).toBe(true);
    expect(isLocalGrantActive(grant({ revokedAt: new Date() }))).toBe(false);
  });
});

describe("localGrantState", () => {
  it("reports connected with the grant's time, and never a device id or hostname", () => {
    expect(localGrantState(grant())).toEqual({
      connected: true,
      since: "2026-01-02T03:04:05.000Z",
    });
    expect(localGrantState(null)).toEqual({ connected: false, since: null });
    expect(localGrantState(grant({ revokedAt: new Date() }))).toEqual({
      connected: false,
      since: null,
    });
    const wire = localGrantState(grant());
    expect(Object.keys(wire).sort()).toEqual(["connected", "since"]);
  });
});

describe("localComputerFor", () => {
  const computer = {} as Computer;
  const host: ComputerProvider = { kind: "host", computer: () => computer };

  it("resolves the host only when it is present AND the grant is active", () => {
    expect(localComputerFor(host, true)).toBe(computer);
    expect(localComputerFor(host, false)).toBeNull();
    expect(localComputerFor(null, true)).toBeNull();
    expect(localComputerFor(null, false)).toBeNull();
  });
});
