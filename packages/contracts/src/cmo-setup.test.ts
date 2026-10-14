import { describe, expect, it } from "vitest";
import { cmoSetupInstruction, SendMessageInput, TextBlockSchema } from "./chat.js";

const input = { botId: "bot-a", text: "A fictional planning tool.", clientNonce: "setup-a" };

describe("CMO creation intent", () => {
  it.each(["review", "autopilot"] as const)(
    "preserves %s without granting approval",
    (setupIntent) => {
      expect(SendMessageInput.parse({ ...input, setupIntent })).toEqual({ ...input, setupIntent });
      expect(SendMessageInput.safeParse({ ...input, setupIntent, autoApprove: true }).success).toBe(
        false,
      );
      expect(
        SendMessageInput.safeParse({
          ...input,
          setupIntent,
          answering: { blockId: "q1", selected: [] },
        }).success,
      ).toBe(false);
      expect(
        TextBlockSchema.parse({
          kind: "text",
          text: cmoSetupInstruction(setupIntent),
          cmoSetupIntent: setupIntent,
        }).cmoSetupIntent,
      ).toBe(setupIntent);
    },
  );

  it("accepts a canonical website with setup intent, but refuses mismatched URLs", () => {
    expect(
      SendMessageInput.safeParse({
        ...input,
        text: "https://example.com/",
        site: "example.com",
        setupIntent: "autopilot",
      }).success,
    ).toBe(true);
    expect(
      SendMessageInput.safeParse({ ...input, site: "example.com", setupIntent: "autopilot" })
        .success,
    ).toBe(false);
  });

  it("keeps older messages compatible and refuses invented modes", () => {
    expect(SendMessageInput.parse(input)).toEqual(input);
    expect(
      SendMessageInput.safeParse({ ...input, setupIntent: "publish-everything" }).success,
    ).toBe(false);
  });
});
