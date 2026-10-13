import { describe, expect, it } from "vitest";
import {
  DeliveryError,
  deliveryReasonOf,
  MandateRefusedError,
  MarketingAutopilotConflictError,
  PartialPublishError,
  partialPublishOf,
  TakeDownError,
} from "./errors.js";

const AT = new Date("2026-10-12T12:00:00.000Z");

describe("partial threads", () => {
  it("carry the head's receipt and the replies sent after it", () => {
    const error = new PartialPublishError("1700000000000000001", AT, ["1700000000000000002"]);
    expect(error).toBeInstanceOf(DeliveryError);
    expect(deliveryReasonOf(error)).toBe("provider");
    expect(error.message).toBe("Part of a thread failed");
    expect(partialPublishOf(error)).toEqual({
      remoteId: "1700000000000000001",
      at: AT,
      parts: ["1700000000000000002"],
    });
  });

  it("name no replies when an adapter gives none, and drop entries that aren't ids", () => {
    expect(partialPublishOf(new PartialPublishError("1", AT))?.parts).toEqual([]);
    const forged = { name: "PartialPublishError", remoteId: "1", at: AT, parts: ["2", 3, null] };
    expect(partialPublishOf(forged)?.parts).toEqual(["2"]);
    expect(partialPublishOf({ ...forged, parts: "2" })?.parts).toEqual([]);
    expect(partialPublishOf({ ...forged, at: new Date(Number.NaN) })).toBeNull();
    expect(partialPublishOf(new DeliveryError("provider"))).toBeNull();
  });
});

describe("autopilot errors", () => {
  it("carry fixed words and codes only", () => {
    const takeDown = new TakeDownError("auth");
    expect(takeDown.reason).toBe("auth");
    expect(takeDown.message).toBe("Take down failed: auth");
    expect(takeDown.name).toBe("TakeDownError");
    // Not a delivery failure: a take down never marks an item or a connection by it.
    expect(new TakeDownError("provider")).not.toBeInstanceOf(DeliveryError);
    expect(new MandateRefusedError().message).toBe("Mandate refused");
    expect(new MandateRefusedError().name).toBe("MandateRefusedError");
    expect(new MarketingAutopilotConflictError().message).toBe("Autopilot changed");
    expect(new MarketingAutopilotConflictError().name).toBe("MarketingAutopilotConflictError");
  });
});
