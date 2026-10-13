import { describe, expect, it } from "vitest";
import { createMemoryVault } from "../secret-vault.js";
import {
  canConnectInBrowser,
  canConnectWithToken,
  connectableProviders,
  connectionAdapter,
  createProviderRegistry,
  labelReader,
} from "./registry.js";
import {
  createTestCmsPublisher,
  createTestOAuthClient,
  createTestProviders,
  createTestSocialPublisher,
} from "./test-support.js";

const now = () => new Date("2026-10-11T12:00:00.000Z");

describe("provider registry", () => {
  it("offers nothing on a first run", () => {
    const registry = createProviderRegistry();
    expect(connectableProviders(registry)).toEqual([]);
    expect(connectionAdapter(registry, "fake")).toBeNull();
    expect(labelReader(registry, "x")).toBeNull();
  });

  it("lists a browser provider only with both its client and an adapter", () => {
    const vault = createMemoryVault();
    const oauthOnly = createProviderRegistry({
      oauth: { x: createTestOAuthClient({ now, provider: "x" }) },
    });
    expect(connectableProviders(oauthOnly)).toEqual([]);
    expect(canConnectInBrowser(oauthOnly, "x")).toBe(false);
    const adapterOnly = createProviderRegistry({
      social: { x: createTestSocialPublisher({ vault, now }) },
    });
    expect(connectableProviders(adapterOnly)).toEqual([]);
    const both = createProviderRegistry({ oauth: oauthOnly.oauth, social: adapterOnly.social });
    expect(connectableProviders(both)).toEqual(["x"]);
    expect(canConnectWithToken(both, "x")).toBe(false);
  });

  it("lists a token provider with just its adapter, and wordpress either way", () => {
    const vault = createMemoryVault();
    const cms = createTestCmsPublisher({ vault, now });
    const registry = createProviderRegistry({ cms: { webflow: cms, wordpress: cms } });
    expect(connectableProviders(registry)).toEqual(["wordpress", "webflow"]);
    expect(canConnectWithToken(registry, "webflow")).toBe(true);
    expect(canConnectInBrowser(registry, "webflow")).toBe(false);
    expect(canConnectInBrowser(registry, "wordpress")).toBe(false);
    registry.oauth.wordpress = createTestOAuthClient({ now, provider: "wordpress" });
    expect(canConnectInBrowser(registry, "wordpress")).toBe(true);
  });

  it("reads a label from the first adapter configured for the provider", async () => {
    const vault = createMemoryVault();
    const { registry, social } = createTestProviders({ vault, now });
    expect(connectableProviders(registry)).toEqual(["fake"]);
    const ref = await vault.put(JSON.stringify({ accessToken: "t" }), "c1");
    await expect(labelReader(registry, "fake")?.(ref)).resolves.toBe("@fake-account");
    expect(social.calls).toEqual(["t"]);
  });
});
