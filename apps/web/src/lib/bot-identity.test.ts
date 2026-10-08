import { expect, test } from "vitest";
import { botModelConnected } from "./bot-identity";

test("a Confidential bot is ready only on the private model; every other bot on the standard one", () => {
  const standardOnly = { modelConnected: true, privateModelConnected: false };
  const privateOnly = { modelConnected: false, privateModelConnected: true };

  expect(botModelConnected(standardOnly, { computerType: "confidential" })).toBe(false);
  expect(botModelConnected(privateOnly, { computerType: "confidential" })).toBe(true);
  for (const computerType of ["cloud", "container"] as const) {
    expect(botModelConnected(standardOnly, { computerType })).toBe(true);
    expect(botModelConnected(privateOnly, { computerType })).toBe(false);
  }
  expect(botModelConnected(null, { computerType: "cloud" })).toBe(false);
});
