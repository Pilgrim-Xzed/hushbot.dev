import { describe, expect, it } from "vitest";
import { CMO_BROWSER_CHANNELS } from "./cmo-slots.js";
import {
  findSocialPlatform,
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
      expect(platform.cadence.follows).toBeLessThanOrEqual(5);
      expect(platform.cadence.gapMinutes).toBeGreaterThanOrEqual(0);
      expect(platform.sheet.length).toBeGreaterThan(0);
      expect(platform.sheet.join(" ")).not.toMatch(/password|verification code/i);
    }
    expect(findSocialPlatform("reddit")?.cadence.follows).toBe(0);
    expect(findSocialPlatform("mail")).toBeNull();
  });

  it("renders a bounded sheet for the selected platforms only", () => {
    const sheet = socialSheet(["x", "discord"]);
    expect(sheet.startsWith("X: ")).toBe(true);
    expect(sheet).toContain("\nDiscord: ");
    expect(sheet).not.toContain("Reddit");
    for (const paragraph of sheet.split("\n"))
      expect(paragraph.length).toBeLessThanOrEqual(SOCIAL_SHEET_MAX_LENGTH + 12);
    expect(socialSheet([])).toBe("");
  });
});
