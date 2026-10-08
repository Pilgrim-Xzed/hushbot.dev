import { describe, expect, it } from "vitest";
import { resolveBillingProvider } from "./billing.js";

describe("resolveBillingProvider", () => {
  it("defaults to the local provider", async () => {
    for (const env of [{}, { HUSH_BILLING: "" }, { HUSH_BILLING: "local" }]) {
      const provider = resolveBillingProvider(env);
      expect(provider.id).toBe("local");
      expect(
        await provider.checkout({ teamId: "team-1", planId: "classified", term: "month" }),
      ).toEqual({ status: "complete" });
    }
  });

  it("fails fast on an unknown provider", () => {
    expect(() => resolveBillingProvider({ HUSH_BILLING: "stripe" })).toThrow(
      "Unknown HUSH_BILLING",
    );
  });
});
