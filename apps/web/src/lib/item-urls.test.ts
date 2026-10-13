import { MARKETING_ITEM_CHANNELS, MARKETING_ITEM_PATHS } from "@hush/contracts";
import { expect, test } from "vitest";
import {
  channelName,
  formatCents,
  httpHref,
  itemHref,
  marketingItemUrl,
  pathName,
} from "./item-urls";

test("every channel and path has a name", () => {
  for (const channel of MARKETING_ITEM_CHANNELS) expect(channelName(channel)).toMatch(/\S/);
  for (const path of MARKETING_ITEM_PATHS) expect(pathName(path)).toMatch(/\S/);
  expect(channelName("hacker_news")).toBe("Hacker News");
  expect(pathName("handoff")).toBe("You post it");
});

test("the item URL is the contract's", () => {
  expect(marketingItemUrl({ channel: "x", remoteId: "42" })).toBe("https://x.com/i/status/42");
  expect(marketingItemUrl({ channel: "mail" })).toBeNull();
});

test("an estimate reads in dollars, or not at all", () => {
  expect(formatCents(undefined)).toBeNull();
  expect(formatCents(0)).toBe("$0.00");
  expect(formatCents(1250)).toBe("$12.50");
});

test("a link opens only over http(s); any other scheme the model wrote stays text", () => {
  expect(httpHref("https://example.com/pricing")).toBe("https://example.com/pricing");
  expect(httpHref("http://example.com/")).toBe("http://example.com/");
  expect(httpHref("javascript:alert(1)")).toBeNull();
  expect(httpHref("data:text/html,hi")).toBeNull();
  expect(httpHref("not a url")).toBeNull();
  expect(httpHref(undefined)).toBeNull();
  expect(itemHref({ channel: "x", remoteId: "42" })).toBe("https://x.com/i/status/42");
  expect(itemHref({ channel: "site", url: "https://example.com/pricing" })).toBe(
    "https://example.com/pricing",
  );
  expect(itemHref({ channel: "site", url: "javascript:alert(1)" })).toBeNull();
});
