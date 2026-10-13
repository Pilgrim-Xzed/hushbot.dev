import { describe, expect, it } from "vitest";
import {
  ITEM_NEEDS,
  MARKETING_NEEDS,
  MarketingNeedCodeSchema,
  marketingNeedLabel,
} from "./marketing-needs.js";

describe("hold codes", () => {
  it("lists the item codes, then the card-entry holds", () => {
    expect(ITEM_NEEDS).toEqual([
      "first_post",
      "sensitive",
      "check",
      "budget",
      "paused",
      "missed",
      "stopped",
    ]);
    expect(MARKETING_NEEDS).toEqual([
      ...ITEM_NEEDS,
      "no_mandate",
      "reply",
      "new_channel",
      "not_connected",
      "by_hand",
    ]);
  });

  it("labels each chip, and shows none for no_mandate, by_hand or an unknown code", () => {
    expect(
      Object.fromEntries(MARKETING_NEEDS.map((code) => [code, marketingNeedLabel(code)])),
    ).toEqual({
      first_post: "First post",
      sensitive: "Sensitive",
      check: "Check this",
      budget: "Over the fee limit",
      paused: "Autopilot paused",
      missed: "Missed its time",
      stopped: "You stopped it",
      no_mandate: null,
      reply: "Reply",
      new_channel: "New channel",
      not_connected: "Not connected",
      by_hand: null,
    });
    for (const code of ["later_code", "constructor", "__proto__", "toString", "", "FIRST_POST"]) {
      expect(marketingNeedLabel(code), code).toBeNull();
    }
  });

  it("takes any code of the shape on the wire, so a newer code never fails an older reader", () => {
    for (const code of [...MARKETING_NEEDS, "later_code", "a", "x".repeat(32)]) {
      expect(MarketingNeedCodeSchema.safeParse(code).success, code).toBe(true);
    }
    for (const code of ["", "First", "first-post", "first post", "x".repeat(33), 3, null]) {
      expect(MarketingNeedCodeSchema.safeParse(code).success, String(code)).toBe(false);
    }
  });
});
