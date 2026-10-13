import { describe, expect, it } from "vitest";
import type * as z from "zod";
import {
  AppAnswerSchema,
  AppReceiptSchema,
  AppRequestBlockSchema,
  AppRequestInputSchema,
  appAnswerText,
  appRequestText,
  OpenRequestedAppInput,
} from "./app-requests.js";
import { SendMessageInput } from "./chat.js";
import { appContract } from "./rpc.js";

const block = {
  kind: "app" as const,
  id: "request",
  appId: "linkedin" as const,
  reason: "Review the launch destination",
};

describe("contextual browser app requests", () => {
  it("bounds model input to a catalog app and reason, rejecting credentials and invented responses", () => {
    expect(AppRequestInputSchema.parse({ appId: block.appId, reason: block.reason })).toEqual({
      appId: block.appId,
      reason: block.reason,
    });
    for (const change of [
      { appId: "unknown" },
      { reason: "" },
      { reason: "x".repeat(201) },
      { url: "https://example.test" },
      { token: "fixture" },
      { response: { action: "continue" } },
      { id: "model-id" },
    ])
      expect(
        AppRequestInputSchema.safeParse({ appId: block.appId, reason: block.reason, ...change })
          .success,
      ).toBe(false);
  });
  it("serializes owner-ready or skip without connection or execution claims", () => {
    expect(AppRequestBlockSchema.parse(block)).toEqual(block);
    expect(appRequestText(block)).toContain("shared");
    for (const action of ["continue", "skip"] as const) {
      const response = { action };
      expect(AppReceiptSchema.parse({ blockId: block.id, appId: block.appId, response })).toEqual({
        blockId: block.id,
        appId: block.appId,
        response,
      });
      expect(appRequestText({ ...block, response })).toContain(appAnswerText(block, response));
      expect(appAnswerText(block, response)).toContain("does not");
    }
    expect(AppAnswerSchema.safeParse({ blockId: block.id, action: "connected" }).success).toBe(
      false,
    );
    expect(
      AppAnswerSchema.safeParse({ blockId: block.id, action: "continue", appId: "x" }).success,
    ).toBe(false);
  });
  it("opens only by bot and request id, and opts into native requests on send and recovery", () => {
    expect(OpenRequestedAppInput.parse({ botId: "bot", blockId: block.id })).toEqual({
      botId: "bot",
      blockId: block.id,
    });
    for (const change of [{ appId: "x" }, { url: "https://example.test/" }, { surface: "local" }])
      expect(
        OpenRequestedAppInput.safeParse({ botId: "bot", blockId: block.id, ...change }).success,
      ).toBe(false);
    const answer = { blockId: block.id, action: "continue" as const };
    expect(
      SendMessageInput.parse({
        botId: "bot",
        text: "Continue",
        clientNonce: "nonce",
        appRequests: true,
        appAnswer: answer,
      }).appAnswer,
    ).toEqual(answer);
    const input = (appContract.chat.get as unknown as { "~orpc": { inputSchema: z.ZodType } })[
      "~orpc"
    ].inputSchema;
    expect(input.parse({ botId: "bot", appRequests: true })).toEqual({
      botId: "bot",
      appRequests: true,
    });
  });
});
