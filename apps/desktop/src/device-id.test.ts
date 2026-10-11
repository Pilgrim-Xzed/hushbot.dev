import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  formatStoredDeviceId,
  loadDeviceId,
  MAX_DEVICE_BYTES,
  parseDeviceId,
  parseStoredDeviceId,
} from "./device-id.js";

const ID = "3f2b8c1e-9a4d-4e7b-8c2f-1d5e6a7b8c9d";

describe("device id", () => {
  it("accepts only a lowercase UUID v4", () => {
    expect(parseDeviceId(ID)).toBe(ID);
    expect(parseDeviceId(randomUUID())).not.toBeNull();
    for (const raw of [
      ID.toUpperCase(),
      "3f2b8c1e-9a4d-1e7b-8c2f-1d5e6a7b8c9d",
      "my-macbook.local",
      "",
      null,
      1,
      {},
    ]) {
      expect(parseDeviceId(raw)).toBeNull();
    }
  });

  it("stores the id and nothing else, and reads it back", () => {
    const text = formatStoredDeviceId(ID);
    expect(Object.keys(JSON.parse(text))).toEqual(["id"]);
    expect(text.length).toBeLessThanOrEqual(MAX_DEVICE_BYTES);
    expect(parseStoredDeviceId(text)).toBe(ID);
    expect(parseStoredDeviceId(`{"id":"${ID}","host":"x"}`)).toBe(ID);
    for (const bad of [null, "", "not json", "null", `"${ID}"`, "[]", '{"id":"x"}']) {
      expect(parseStoredDeviceId(bad)).toBeNull();
    }
  });

  it("keeps a stored id and creates, writes and returns one only when there is none", () => {
    const writes: string[] = [];
    const write = (text: string) => {
      writes.push(text);
      return true;
    };
    expect(loadDeviceId(() => formatStoredDeviceId(ID), write, randomUUID)).toBe(ID);
    expect(writes).toEqual([]);
    const created = loadDeviceId(
      () => null,
      write,
      () => ID,
    );
    expect(created).toBe(ID);
    expect(writes).toEqual([formatStoredDeviceId(ID)]);
    // A file that cannot be written still yields an id for this run.
    expect(
      loadDeviceId(
        () => "garbage",
        () => false,
        () => ID,
      ),
    ).toBe(ID);
  });
});
