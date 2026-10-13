import type { MarketingFeed } from "@hush/contracts";
import { createMemo, createRoot } from "solid-js";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { flush } from "../test-solid";
import { CMO_BRAND_RETRY_MS, cmoBrand, rememberCmoBrand, withCmoBrand } from "./cmo-brand";

const feed = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("./rpc", () => ({ rpc: { feed } }));

const BRAND = { product: "Example Co", siteUrl: "https://example.com" };
const feedWith = (brand?: MarketingFeed["brand"]): MarketingFeed => ({
  waiting: [],
  shipped: [],
  runsToday: 0,
  runsCap: 40,
  editFreeRate: null,
  ...(brand ? { brand } : {}),
});

/** The cache lives for the session: each test asks under a CMO of its own. */
let count = 0;
const nextCmo = () => `test-cmo-${++count}`;

beforeEach(() => {
  feed.get.mockReset();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-12T08:00:00.000Z"));
});

afterEach(() => {
  vi.useRealTimers();
});

test("reads the CMO's brand from its Feed once a session, and previews update when it lands", async () => {
  const cmo = nextCmo();
  feed.get.mockResolvedValue(feedWith(BRAND));
  // A preview's author follows the brand as a memo would.
  const seen = createRoot((dispose) => ({
    product: createMemo(() => cmoBrand(cmo)?.product),
    dispose,
  }));
  expect(seen.product()).toBeUndefined();
  await flush(3);
  expect(seen.product()).toBe("Example Co");
  // Kept: later previews, in any chat, ask nothing more.
  vi.setSystemTime(new Date("2026-10-13T08:00:00.000Z"));
  expect(cmoBrand(cmo)).toEqual(BRAND);
  expect(feed.get).toHaveBeenCalledExactlyOnceWith({ botId: cmo });
  seen.dispose();
});

test("asks once while a read is on its way, whatever the number of previews", async () => {
  const cmo = nextCmo();
  feed.get.mockResolvedValue(feedWith(BRAND));
  for (let index = 0; index < 5; index += 1) cmoBrand(cmo);
  await flush(3);
  expect(feed.get).toHaveBeenCalledOnce();
});

test("a brand missing its product is read again only after a while", async () => {
  const cmo = nextCmo();
  feed.get.mockResolvedValueOnce(feedWith({ siteUrl: BRAND.siteUrl }));
  feed.get.mockResolvedValueOnce(feedWith(BRAND));
  cmoBrand(cmo);
  await flush(3);
  expect(cmoBrand(cmo)).toEqual({ siteUrl: BRAND.siteUrl });
  expect(feed.get).toHaveBeenCalledOnce();
  vi.setSystemTime(Date.now() + CMO_BRAND_RETRY_MS);
  cmoBrand(cmo);
  await flush(3);
  expect(cmoBrand(cmo)).toEqual(BRAND);
  expect(feed.get).toHaveBeenCalledTimes(2);
});

test("a failed read leaves the placeholder and waits before asking again", async () => {
  const cmo = nextCmo();
  feed.get.mockRejectedValueOnce(new Error("offline"));
  expect(cmoBrand(cmo)).toBeUndefined();
  await flush(3);
  expect(cmoBrand(cmo)).toBeUndefined();
  expect(feed.get).toHaveBeenCalledOnce();
  feed.get.mockResolvedValueOnce(feedWith(BRAND));
  vi.setSystemTime(Date.now() + CMO_BRAND_RETRY_MS);
  cmoBrand(cmo);
  await flush(3);
  expect(cmoBrand(cmo)).toEqual(BRAND);
});

test("an older API without a brand leaves nothing behind", async () => {
  const cmo = nextCmo();
  feed.get.mockResolvedValue(feedWith());
  cmoBrand(cmo);
  await flush(3);
  expect(cmoBrand(cmo)).toBeUndefined();
});

test("a brand the Feed handed over needs no read", () => {
  const cmo = nextCmo();
  rememberCmoBrand(cmo, BRAND);
  expect(cmoBrand(cmo)).toEqual(BRAND);
  rememberCmoBrand(cmo, undefined);
  expect(cmoBrand(cmo)).toEqual(BRAND);
  expect(feed.get).not.toHaveBeenCalled();
});

test("fills only what the conversation lacks", () => {
  expect(withCmoBrand({}, BRAND)).toEqual(BRAND);
  expect(withCmoBrand({ product: "Own Co", pitch: "One page." }, BRAND)).toEqual({
    product: "Own Co",
    pitch: "One page.",
    siteUrl: BRAND.siteUrl,
  });
  expect(withCmoBrand({ siteUrl: "https://example.org/" }, BRAND)).toEqual({
    product: "Example Co",
    siteUrl: "https://example.org/",
  });
  expect(withCmoBrand({ product: "  " }, BRAND)).toEqual(BRAND);
  const own = { product: "Own Co", siteUrl: "https://example.org/" };
  expect(withCmoBrand(own, BRAND)).toBe(own);
  expect(withCmoBrand({}, undefined)).toEqual({});
});
