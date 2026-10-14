import type { SeoBinding } from "@hush/contracts";
import { describe, expect, it } from "vitest";
import { createProviderRegistry } from "./integrations/registry.js";
import { createTestRepoProvider } from "./integrations/test-support.js";
import { encodeConnectionToken } from "./integrations/token-blob.js";
import { createBotLocks } from "./locks.js";
import { createMemoryRepos } from "./memory.js";
import { createMemoryVault } from "./secret-vault.js";
import type { SeoDeps } from "./seo.js";
import { openSeoPullRequest, prepareSeoChange } from "./seo.js";

const NOW = new Date("2026-10-13T12:00:00Z");
const SHA = "a".repeat(40);
const document = (head: string, body = "Product") =>
  `<html><head>${head}</head><body>${body}</body></html>`;
async function fixture(before: string) {
  const repos = createMemoryRepos();
  const vault = createMemoryVault();
  await repos.bots.create({
    id: "bot",
    userId: "owner",
    name: "CMO",
    description: "",
    character: "hush",
    createdAt: NOW,
  });
  const secret = await vault.put(
    encodeConnectionToken({ accessToken: "fictional-test-token" }),
    "connection",
  );
  await repos.connections.create({
    id: "connection",
    botId: "bot",
    userId: "owner",
    provider: "fake",
    kind: "token",
    status: "connected",
    scopes: [],
    secretId: secret.id,
    destinations: [],
    lastVerifiedAt: NOW,
    revokedAt: null,
    version: 1,
    createdAt: NOW,
    updatedAt: NOW,
  });
  const binding: SeoBinding = {
    botId: "bot",
    connectionId: "connection",
    repoId: "1",
    fullName: "fake/site",
    baseBranch: "main",
    siteRoot: "",
    siteUrl: "https://example.com/",
    autopilot: { enabled: true, weeklyPrCap: 1 },
    version: 1,
    createdAt: NOW.toISOString(),
    updatedAt: NOW.toISOString(),
  };
  await repos.seo.saveBinding({ userId: "owner", data: binding }, null);
  let writes = 0;
  const provider = {
    ...createTestRepoProvider({ vault, now: () => NOW }),
    seo: {
      async readSource() {
        return {
          sourceSha: SHA,
          paths: ["index.html"],
          truncated: false,
          files: [{ path: "index.html", content: before }],
        };
      },
      async commitFiles() {
        writes += 1;
        throw new Error("An unsafe change reached a repository mutation");
      },
      async inspectPullRequest(): Promise<never> {
        throw new Error("Unused");
      },
    },
  };
  const deps: SeoDeps = {
    repos,
    vault,
    locks: createBotLocks(),
    now: () => NOW,
    providers: createProviderRegistry({ repo: { fake: provider } }),
  };
  const prepare = (content: string) =>
    prepareSeoChange(deps, "owner", {
      botId: "bot",
      sourceSha: SHA,
      title: "Improve metadata",
      summary: "Update the product title.",
      files: [{ path: "index.html", content }],
      expectations: [],
    });
  return { deps, prepare, writes: () => writes };
}

const attacks = [
  {
    name: "title event attributes",
    before: document("<title>Before</title>"),
    after: document('<title onmouseover="run()">After</title>'),
  },
  {
    name: "title attributes containing a tag terminator",
    before: document('<title onclick=">old()">Before</title>'),
    after: document('<title onclick=">run()">After</title>'),
  },
  {
    name: "metadata inside executable strings",
    before: document('<title>Page</title><script>const x="<title>Before</title>"</script>'),
    after: document('<title>Page</title><script>const x="<title>";run();//</title>"</script>'),
  },
  {
    name: "fake head metadata in srcdoc",
    before: '<iframe srcdoc="<head><title>Before</title></head>"></iframe>',
    after: '<iframe srcdoc="<head><title>" onload="run()</title></head>"></iframe>',
  },
  {
    name: "fake description inside an attribute",
    before: document(
      "<title>Page</title><div data-x=\"<meta name='description' content='Before'>\"></div>",
    ),
    after: document(
      "<title>Page</title><div data-x=\"<meta name='description' content='After'>\"></div>",
    ),
  },
  {
    name: "metadata inside comments",
    before: document("<title>Page</title><!-- <title>Before</title> -->"),
    after: document("<title>Page</title><!-- <title>After</title> -->"),
  },
  {
    name: "template expressions",
    before: document('<title>{{ "Before" }}</title>'),
    after: document("<title>{{ execute() }}</title>"),
  },
  {
    name: "dollar template expressions",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: Tests a literal template injection.
    before: document('<title>${"Before"}</title>'),
    // biome-ignore lint/suspicious/noTemplateCurlyInString: Tests a literal template injection.
    after: document("<title>${execute()}</title>"),
  },
  {
    name: "duplicate titles",
    before: document("<title>Before</title><title>Other</title>"),
    after: document("<title>After</title><title>Other</title>"),
  },
  {
    name: "unclosed head",
    before: "<head><title>Before</title>",
    after: "<head><title>After</title>",
  },
];

describe("SEO unattended metadata boundaries", () => {
  it.each(attacks)("requires owner review for $name", async ({ before, after }) => {
    const f = await fixture(before);
    const change = await f.prepare(after);
    expect(change.risk).toBe("review_required");
    await expect(
      openSeoPullRequest(f.deps, "owner", {
        botId: "bot",
        changeId: change.id,
        expectedVersion: change.version,
        authority: "autopilot",
      }),
    ).rejects.toThrow();
    expect(f.writes()).toBe(0);
  });
  it("still permits literal static title and description value changes", async () => {
    const f = await fixture(
      document('<title>Before</title><meta name="description" content="Before text">'),
    );
    const change = await f.prepare(
      document('<title>After</title><meta name="description" content="After text">'),
    );
    expect(change.risk).toBe("routine");
  });
});
