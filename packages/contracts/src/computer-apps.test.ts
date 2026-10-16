import { describe, expect, it } from "vitest";
import { COMPUTER_APPS, ComputerAppIdSchema, OpenComputerAppInput } from "./computer-apps.js";

describe("computer app destinations", () => {
  it("has one public, credential-free HTTPS destination per supported app", () => {
    expect(COMPUTER_APPS.map((app) => app.id)).toEqual([
      "gmail",
      "google-calendar",
      "google-drive",
      "slack",
      "discord",
      "notion",
      "github",
      "linkedin",
      "x",
      "reddit",
      "youtube",
      "instagram",
      "facebook",
      "tiktok",
      "google-analytics",
      "google-search-console",
      "wordpress",
      "webflow",
      "shopify",
      "hubspot",
      "canva",
      "buffer",
      "framer",
      "wix",
      "sanity",
      "ghost",
      "substack",
      "medium",
      "threads",
      "hackernews",
    ]);
    for (const app of COMPUTER_APPS) {
      expect(ComputerAppIdSchema.parse(app.id)).toBe(app.id);
      expect(app.name).not.toBe("");
      expect(app.description).not.toBe("");
      expect(app.category).not.toBe("");
      const url = new URL(app.url);
      expect(url.protocol).toBe("https:");
      expect(url.username + url.password + url.search + url.hash).toBe("");
      expect(app.url).toMatch(/^https:\/\/[a-z.-]+\/[a-z/-]*$/);
    }
  });

  it("accepts only a bot and catalog identifier, never shell text, URLs or local surfaces", () => {
    expect(OpenComputerAppInput.parse({ botId: "test-bot", appId: "gmail" })).toEqual({
      botId: "test-bot",
      appId: "gmail",
    });
    for (const input of [
      { botId: "", appId: "gmail" },
      { botId: "test-bot", appId: "unknown" },
      { botId: "test-bot", appId: "gmail; touch /tmp/unsafe" },
      { botId: "test-bot", appId: "https://example.test/" },
      { botId: "test-bot", appId: "gmail", url: "https://example.test/" },
      { botId: "test-bot", appId: "gmail", command: "echo unsafe" },
      { botId: "test-bot", appId: "gmail", surface: "local" },
    ]) {
      expect(OpenComputerAppInput.safeParse(input).success).toBe(false);
    }
  });
});
