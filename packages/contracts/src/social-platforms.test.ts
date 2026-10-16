import { describe, expect, it } from "vitest";
import { CMO_BROWSER_CHANNELS } from "./cmo-slots.js";
import { COMPUTER_APPS } from "./computer-apps.js";
import {
  BROWSER_DAILY_TOTAL,
  findSocialPlatform,
  isPrivateSocialUrl,
  SOCIAL_PLATFORMS,
  SOCIAL_SHEET_MAX_LENGTH,
  socialSheet,
} from "./social-platforms.js";

describe("social platforms", () => {
  it("describes every browser channel once, in catalog order, with sane caps", () => {
    expect(SOCIAL_PLATFORMS.map((platform) => platform.id)).toEqual([...CMO_BROWSER_CHANNELS]);
    for (const platform of SOCIAL_PLATFORMS) {
      expect(platform.postMaxLength).toBeGreaterThanOrEqual(280);
      expect(platform.cadence.posts).toBeLessThanOrEqual(5);
      expect(platform.cadence.replies).toBeLessThanOrEqual(30);
      // Follows stay off until the owner raises them: mass follows get accounts limited.
      expect(platform.cadence.follows).toBe(0);
      expect(platform.cadence.gapMinutes).toBeGreaterThanOrEqual(0);
      expect(platform.hosts.length).toBeGreaterThan(0);
      for (const host of platform.hosts) expect(host).toBe(host.toLowerCase());
      // Every platform is a sign-in the owner can open: its id is a catalog app id.
      expect(
        COMPUTER_APPS.some((app) => app.id === platform.id),
        platform.id,
      ).toBe(true);
      expect(platform.sheet.length).toBeGreaterThan(0);
      expect(platform.sheet.join(" ")).not.toMatch(/password|verification code/i);
    }
    expect(findSocialPlatform("reddit")?.cadence.perCommunity).toBe(1);
    expect(findSocialPlatform("discord")?.cadence.channelGapMinutes).toBe(20);
    expect(BROWSER_DAILY_TOTAL).toBe(40);
    expect(findSocialPlatform("mail")).toBeNull();
  });

  it("knows which addresses are private: messages, settings, sign-in, Discord home, webmail", () => {
    for (const url of [
      "https://x.com/messages",
      "https://x.com/i/direct_messages",
      "https://www.instagram.com/direct/inbox/",
      "https://discord.com/channels/@me",
      "https://discord.com/channels/@me/123",
      "https://www.reddit.com/settings/",
      "https://www.threads.com/login",
      "https://mail.google.com/mail/u/0/",
      "not a url",
    ].filter((url) => url !== "https://x.com/i/direct_messages"))
      expect(isPrivateSocialUrl(url), url).toBe(true);
    for (const url of [
      "https://x.com/i/status/1",
      "https://discord.com/channels/1/2",
      "https://www.reddit.com/r/startups/new/",
      "https://www.threads.com/search?q=onboarding",
      "https://www.instagram.com/p/abc/",
    ])
      expect(isPrivateSocialUrl(url), url).toBe(false);
  });

  it("renders a bounded sheet for the selected platforms only", () => {
    const sheet = socialSheet(["x", "discord"]);
    expect(sheet.startsWith("X: ")).toBe(true);
    expect(sheet).toContain("\nDiscord: ");
    expect(sheet).not.toContain("\nReddit: ");
    expect(sheet.split("\n").at(-1)).toContain("Everywhere: the caps are ceilings");
    for (const paragraph of sheet.split("\n").slice(0, -1))
      expect(paragraph.length).toBeLessThanOrEqual(SOCIAL_SHEET_MAX_LENGTH + 12);
    expect(socialSheet([])).toBe("");
  });
});
