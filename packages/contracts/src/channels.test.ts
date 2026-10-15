import { describe, expect, it } from "vitest";
import {
  CHANNEL_MESSAGE_MAX_LENGTH,
  CHANNEL_NAME_MAX_LENGTH,
  ChannelMessageSchema,
  ChannelNameInput,
  ChannelSchema,
  CreateChannelInput,
  SendChannelMessageInput,
} from "./channels.js";

describe("channel inputs", () => {
  it("normalizes names and rejects unsupported or excessive names", () => {
    expect(ChannelNameInput.parse("  Launch-Notes ")).toBe("launch-notes");
    expect(ChannelNameInput.parse("x".repeat(CHANNEL_NAME_MAX_LENGTH))).toHaveLength(
      CHANNEL_NAME_MAX_LENGTH,
    );
    for (const name of [
      "",
      "  ",
      "-notes",
      "notes-",
      "two--parts",
      "two parts",
      "#general",
      "x".repeat(CHANNEL_NAME_MAX_LENGTH + 1),
    ]) {
      expect(ChannelNameInput.safeParse(name).success).toBe(false);
    }
  });

  it("defaults participant selections and bounds member and bot input", () => {
    const input = { teamId: "team-a", name: "notes", visibility: "private" };
    expect(CreateChannelInput.parse(input)).toEqual({ ...input, memberIds: [], botIds: [] });
    expect(
      CreateChannelInput.safeParse({ ...input, memberIds: Array(101).fill("member-a") }).success,
    ).toBe(false);
    expect(
      CreateChannelInput.safeParse({ ...input, botIds: Array(101).fill("bot-a") }).success,
    ).toBe(false);
    expect(CreateChannelInput.safeParse({ ...input, visibility: "internet" }).success).toBe(false);
  });

  it("requires a bounded opaque retry nonce and nonempty bounded text", () => {
    const input = {
      channelId: "channel-a",
      text: "  A note\nwith two lines.  ",
      clientNonce: "retry_001",
    };
    expect(SendChannelMessageInput.parse(input).text).toBe("A note\nwith two lines.");
    for (const text of ["", " \n ", "x".repeat(CHANNEL_MESSAGE_MAX_LENGTH + 1)]) {
      expect(SendChannelMessageInput.safeParse({ ...input, text }).success).toBe(false);
    }
    for (const clientNonce of [undefined, "short", "with a space", "x".repeat(129)]) {
      expect(SendChannelMessageInput.safeParse({ ...input, clientNonce }).success).toBe(false);
    }
  });

  it("wire schemas omit account ids, private grants and retry nonces", () => {
    const channel = ChannelSchema.parse({
      id: "channel-a",
      teamId: "team-a",
      name: "notes",
      visibility: "private",
      createdAt: "2026-01-01T00:00:00Z",
      userId: "account-a",
      createdByMemberId: "member-a",
      memberIds: ["member-a"],
      botIds: ["bot-a"],
    });
    expect(Object.keys(channel).sort()).toEqual([
      "createdAt",
      "id",
      "name",
      "teamId",
      "visibility",
    ]);
    const message = ChannelMessageSchema.parse({
      id: "message-a",
      channelId: channel.id,
      seq: 1,
      authorMemberId: "member-a",
      text: "A note",
      createdAt: channel.createdAt,
      userId: "account-a",
      clientNonce: "retry_001",
    });
    expect(message).not.toHaveProperty("userId");
    expect(message).not.toHaveProperty("clientNonce");
  });
});
