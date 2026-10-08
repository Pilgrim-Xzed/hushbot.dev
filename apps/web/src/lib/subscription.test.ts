import { findPlan } from "@hush/contracts";
import { ORPCError } from "@orpc/client";
import { expect, test } from "vitest";
import { activePlan, botsLine, computersLine, subscriptionRefusal } from "./subscription";

const END = "2099-01-01T00:00:00.000Z";

test("only an active subscription names a plan", () => {
  expect(activePlan({ subscription: null })).toBeNull();
  expect(
    activePlan({
      subscription: {
        planId: "classified",
        term: "month",
        status: "expired",
        currentPeriodEnd: END,
      },
    }),
  ).toBeNull();
  expect(
    activePlan({
      subscription: { planId: "top_secret", term: "year", status: "active", currentPeriodEnd: END },
    })?.name,
  ).toBe("Top Secret");
});

test("a plan refusal carries its reason; everything else is not a refusal", () => {
  const refusal = (reason: unknown) =>
    new ORPCError("SUBSCRIPTION_REQUIRED", { status: 402, data: { reason } });
  expect(subscriptionRefusal(refusal("bot_limit"))).toBe("bot_limit");
  expect(subscriptionRefusal(refusal("expired"))).toBe("expired");
  expect(subscriptionRefusal(refusal("made_up"))).toBe("no_subscription");
  expect(subscriptionRefusal(new ORPCError("UNAUTHORIZED"))).toBeNull();
  expect(subscriptionRefusal(new Error("SUBSCRIPTION_REQUIRED"))).toBeNull();
  expect(subscriptionRefusal(null)).toBeNull();
});

test("plan lines read naturally", () => {
  expect(botsLine(findPlan("restricted"))).toBe("1 bot");
  expect(botsLine(findPlan("classified"))).toBe("5 bots");
  expect(botsLine(findPlan("top_secret"))).toBe("20 bots");
  expect(computersLine(findPlan("restricted"))).toBe("Cloud and local computers");
  expect(computersLine(findPlan("classified"))).toBe("Cloud, local and confidential computers");
});
