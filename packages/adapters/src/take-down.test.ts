import { UNPUBLISH_PROVIDERS } from "@hush/contracts";
import { createMemoryVault } from "@hush/core";
import { describe, expect, it } from "vitest";
import type { FakeCmsPublisher } from "./fake-cms.js";
import { createFakeCmsPublisher } from "./fake-cms.js";
import type { FakeSocialPublisher } from "./fake-social.js";
import { createFakeSocialPublisher } from "./fake-social.js";
import { createGhostCmsPublisher } from "./ghost-cms.js";
import { createStubSafeFetch } from "./publisher-conformance.js";
import { createWebflowCmsPublisher } from "./webflow-cms.js";
import { createWordPressCmsPublisher } from "./wordpress-cms.js";
import { createWordPressComCmsPublisher } from "./wordpress-com-cms.js";
import { createXSocialPublisher } from "./x-social.js";

const vault = createMemoryVault();
const { safeFetch } = createStubSafeFetch();

/**
 * Live articles go only to a provider in UNPUBLISH_PROVIDERS, and Allow
 * refuses one whose adapter can't unpublish. Keyed by that list, so a
 * provider added to it without an adapter that unpublishes fails to compile.
 */
const UNPUBLISHERS: Record<
  (typeof UNPUBLISH_PROVIDERS)[number],
  () => { readonly provider: string; unpublish: FakeCmsPublisher["unpublish"] }
> = {
  wordpress: () => createWordPressCmsPublisher({ vault, safeFetch }),
  wordpress_com: () => createWordPressComCmsPublisher({ vault, safeFetch }),
  ghost: () => createGhostCmsPublisher({ vault, safeFetch }),
  webflow: () => createWebflowCmsPublisher({ vault, safeFetch }),
  fake: () => createFakeCmsPublisher({ vault }),
};

/** X autopilot deletes posts, so every adapter an X mandate can post through can remove one. */
const REMOVERS: Record<
  "x" | "fake",
  () => { readonly provider: string; remove: FakeSocialPublisher["remove"] }
> = {
  x: () => createXSocialPublisher({ vault }),
  fake: () => createFakeSocialPublisher({ vault }),
};

describe("take down", () => {
  it("every UNPUBLISH_PROVIDERS entry has an adapter with unpublish", () => {
    expect(Object.keys(UNPUBLISHERS).sort()).toEqual([...UNPUBLISH_PROVIDERS].sort());
    for (const provider of UNPUBLISH_PROVIDERS) {
      const adapter = UNPUBLISHERS[provider]();
      expect(adapter.provider).toBe(provider);
      expect(adapter.unpublish).toBeTypeOf("function");
    }
  });
  it("every X adapter can remove a post", () => {
    for (const [provider, make] of Object.entries(REMOVERS)) {
      const adapter = make();
      expect(adapter.provider).toBe(provider);
      expect(adapter.remove).toBeTypeOf("function");
    }
  });
});
