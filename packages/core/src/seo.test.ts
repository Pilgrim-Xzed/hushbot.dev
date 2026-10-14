import { createHash } from "node:crypto";
import type { SeoPrepareInput } from "@hush/contracts";
import { describe, expect, it } from "vitest";
import { autopilotLockKey } from "./autopilot-service.js";
import { DeliveryError } from "./errors.js";
import { createProviderRegistry } from "./integrations/registry.js";
import type { RepoPullInspection, RepoSeoProvider } from "./integrations/repo-provider.js";
import { createTestRepoProvider } from "./integrations/test-support.js";
import { encodeConnectionToken } from "./integrations/token-blob.js";
import { createBotLocks } from "./locks.js";
import { createMemoryRepos } from "./memory.js";
import { deleteSchedule, updateSchedule } from "./schedules.js";
import { createMemoryVault } from "./secret-vault.js";
import type { SeoDeps } from "./seo.js";
import {
  bindSeoRepository,
  configureSeoAutopilot,
  getSeoChange,
  getSeoWorkspace,
  openSeoPullRequest,
  prepareSeoChange,
  readSeoSource,
  refreshSeoChange,
  resumeSeoChange,
  SeoWorkflowError,
} from "./seo.js";
import { executeSeoTool } from "./seo-tools.js";

const ORIGINAL =
  '<!doctype html><html><head><title>Example</title><meta name="description" content="A product"></head><body>Example</body></html>';
const updatedHtml = (title = "Product marketing") =>
  ORIGINAL.replace("<title>Example</title>", `<title>${title}</title>`);
async function fixture() {
  const repos = createMemoryRepos();
  const vault = createMemoryVault();
  const locks = createBotLocks();
  let at = new Date("2026-10-13T12:00:00Z");
  const now = () => at;
  await repos.bots.create({
    id: "bot",
    userId: "owner",
    name: "CMO",
    description: "",
    character: "hush",
    templateId: "cmo",
    createdAt: now(),
  });
  await repos.teams.create({ id: "team", ownerId: "owner", name: "Example", createdAt: now() });
  await repos.subscriptions.save({
    teamId: "team",
    planId: "restricted",
    term: "month",
    provider: "fake",
    currentPeriodEnd: new Date("2027-01-01T00:00:00Z"),
    createdAt: now(),
    updatedAt: now(),
  });
  const secret = await vault.put(
    encodeConnectionToken({ accessToken: "fictional-token" }),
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
    lastVerifiedAt: now(),
    revokedAt: null,
    version: 1,
    createdAt: now(),
    updatedAt: now(),
  });
  let sourceSha = "a".repeat(40);
  let commits = 0;
  let pulls = 0;
  let failAfterPr = false;
  let headSha = "b".repeat(40);
  let baseline: boolean | null = false;
  let observed: RepoPullInspection = {
    state: "open",
    headSha,
    mergeSha: null,
    checks: "pending",
    deployment: null,
  };
  const branches = new Map<string, string>();
  let pauseCommit: (() => Promise<void>) | undefined;
  const seo: RepoSeoProvider = {
    async readSource({ paths }) {
      return {
        sourceSha,
        paths: ["index.html", "package.json", "src/page.tsx"],
        truncated: false,
        files: paths.flatMap((path) =>
          path === "index.html" ? [{ path, content: ORIGINAL }] : [],
        ),
      };
    },
    async commitFiles({ branch, expectedBaseSha, files }) {
      if (pauseCommit) await pauseCommit();
      if (branches.has(branch)) return { headSha: branches.get(branch)! };
      if (expectedBaseSha !== sourceSha) throw new DeliveryError("provider");
      commits++;
      headSha = createHash("sha256").update(JSON.stringify(files)).digest("hex");
      branches.set(branch, headSha);
      observed = { ...observed, headSha };
      return { headSha };
    },
    async inspectPullRequest() {
      return observed;
    },
  };
  const legacy = createTestRepoProvider({ vault, now });
  const provider = {
    ...legacy,
    seo,
    async openPullRequest(input: Parameters<typeof legacy.openPullRequest>[0]) {
      if (pulls === 0) pulls++;
      const receipt = { number: 1, headSha: branches.get(input.head)!, fullName: "fake/site" };
      if (failAfterPr) {
        failAfterPr = false;
        throw new DeliveryError("network");
      }
      return receipt;
    },
  };
  const deps: SeoDeps = {
    repos,
    vault,
    locks,
    now,
    providers: createProviderRegistry({ repo: { fake: provider } }),
    verifier: { verify: async () => baseline },
  };
  const bind = () =>
    bindSeoRepository(deps, "owner", {
      botId: "bot",
      connectionId: "connection",
      repoId: "1",
      baseBranch: "main",
      siteRoot: "",
      siteUrl: "https://example.com/",
      expectedVersion: null,
    });
  const prepare = (over: Partial<SeoPrepareInput> = {}) =>
    prepareSeoChange(deps, "owner", {
      botId: "bot",
      sourceSha,
      title: "Improve title",
      summary: "Clarify the product page title.",
      files: [{ path: "index.html", content: updatedHtml() }],
      expectations: [{ path: "/", kind: "title", value: "Product marketing" }],
      ...over,
    });
  return {
    deps,
    repos,
    bind,
    prepare,
    now,
    clock: (ms: number) => {
      at = new Date(at.getTime() + ms);
    },
    counts: () => ({ commits, pulls }),
    source: (value: string) => {
      sourceSha = value;
    },
    failPr: () => {
      failAfterPr = true;
    },
    observe: (value: Partial<RepoPullInspection>) => {
      observed = { ...observed, ...value };
    },
    baseline: (value: boolean | null) => {
      baseline = value;
    },
    pause: (work: () => Promise<void>) => {
      pauseCommit = work;
    },
  };
}
async function enable(t: Awaited<ReturnType<typeof fixture>>, cap = 1) {
  const workspace = await getSeoWorkspace(t.deps, "owner", "bot");
  return configureSeoAutopilot(t.deps, "owner", {
    botId: "bot",
    enabled: true,
    weeklyPrCap: cap,
    expectedVersion: workspace.binding!.version,
  });
}
const open = (
  t: Awaited<ReturnType<typeof fixture>>,
  change: { id: string; version: number },
  authority: "owner" | "autopilot" = "owner",
) =>
  openSeoPullRequest(t.deps, "owner", {
    botId: "bot",
    changeId: change.id,
    expectedVersion: change.version,
    authority,
  });

describe("durable SEO workflow", () => {
  it("is readable unconfigured and enforces ownership", async () => {
    const t = await fixture();
    expect(await getSeoWorkspace(t.deps, "owner", "bot")).toEqual({
      binding: null,
      changes: [],
      weeklyPrsUsed: 0,
      schedule: null,
      defaultTimeZone: "UTC",
      autopilotPaused: false,
    });
    await expect(getSeoWorkspace(t.deps, "other", "bot")).rejects.toThrow();
  });
  it("pins source, records honest checks, and deduplicates immutable patches", async () => {
    const t = await fixture();
    await t.bind();
    const first = await t.prepare();
    expect(first.risk).toBe("routine");
    expect(first.checks).toContainEqual({
      id: "build",
      status: "not_run",
      label: "Application build has not run",
    });
    expect(await t.prepare()).toEqual(first);
    expect(t.counts()).toEqual({ commits: 0, pulls: 0 });
  });
  it("lists paths without patch bodies and loads only the selected owner's full diff", async () => {
    const t = await fixture();
    await t.bind();
    const change = await t.prepare();
    const workspace = await getSeoWorkspace(t.deps, "owner", "bot");
    expect(workspace.changes[0]?.files).toEqual([{ path: "index.html" }]);
    expect(JSON.stringify(workspace)).not.toContain(ORIGINAL);
    expect(JSON.stringify(workspace)).not.toContain(updatedHtml());
    expect(
      await getSeoChange({ repos: t.repos }, "owner", { botId: "bot", changeId: change.id }),
    ).toEqual(change);
    await expect(
      getSeoChange({ repos: t.repos }, "other", { botId: "bot", changeId: change.id }),
    ).rejects.toThrow();
    await expect(
      getSeoChange({ repos: t.repos }, "owner", { botId: "bot", changeId: "missing" }),
    ).rejects.toThrow(SeoWorkflowError);
    // Reading a full diff cannot mutate the durable proposal.
    const detail = await getSeoChange({ repos: t.repos }, "owner", {
      botId: "bot",
      changeId: change.id,
    });
    detail.files[0]!.after = "changed outside repository";
    expect(
      (await getSeoChange({ repos: t.repos }, "owner", { botId: "bot", changeId: change.id }))
        .files[0]?.after,
    ).toBe(updatedHtml());
  });
  it("allows framework manifests to be read but never edited", async () => {
    const t = await fixture();
    await t.bind();
    await expect(
      readSeoSource(t.deps, "owner", { botId: "bot", paths: ["package.json"] }),
    ).resolves.toBeDefined();
    await expect(t.prepare({ files: [{ path: "package.json", content: "{}" }] })).rejects.toThrow(
      SeoWorkflowError,
    );
  });
  it.each([
    "../outside.html",
    ".github/workflows/a.yml",
    ".env",
    "api/page.ts",
    "secrets/key.json",
  ])("rejects unsafe write %s", async (path) => {
    const t = await fixture();
    await t.bind();
    await expect(t.prepare({ files: [{ path, content: "x" }] })).rejects.toThrow();
  });
  it("requires a current source revision and a real change", async () => {
    const t = await fixture();
    await t.bind();
    await expect(t.prepare({ sourceSha: "f".repeat(40) })).rejects.toThrow(SeoWorkflowError);
    await expect(t.prepare({ files: [{ path: "index.html", content: ORIGINAL }] })).rejects.toThrow(
      SeoWorkflowError,
    );
  });
  it("classifies executable and metadata attribute changes for owner review", async () => {
    const t = await fixture();
    await t.bind();
    for (const content of [
      updatedHtml().replace("<title>", '<title onclick="run()">'),
      `${updatedHtml()}<script>run()</script>`,
      `${updatedHtml()}<!-- <title>nested</title> -->`,
    ]) {
      const change = await t.prepare({ files: [{ path: "index.html", content }] });
      expect(change.risk).toBe("review_required");
      await enable(t);
      await expect(open(t, change, "autopilot")).rejects.toThrow(SeoWorkflowError);
    }
  });
  it("cannot enable autopilot or replace a binding with a stale version", async () => {
    const t = await fixture();
    await t.bind();
    await expect(t.bind()).rejects.toThrow();
    await expect(
      configureSeoAutopilot(t.deps, "owner", {
        botId: "bot",
        enabled: true,
        weeklyPrCap: 1,
        expectedVersion: 8,
      }),
    ).rejects.toThrow();
  });
  it("requires opt-in and reserves the weekly budget before external writes", async () => {
    const t = await fixture();
    await t.bind();
    const first = await t.prepare();
    await expect(open(t, first, "autopilot")).rejects.toThrow();
    await enable(t);
    await open(t, first, "autopilot");
    const second = await t.prepare({
      files: [{ path: "index.html", content: updatedHtml("Another title") }],
    });
    await expect(open(t, second, "autopilot")).rejects.toThrow(SeoWorkflowError);
    expect((await getSeoWorkspace(t.deps, "owner", "bot")).weeklyPrsUsed).toBe(1);
    expect(t.counts()).toEqual({ commits: 1, pulls: 1 });
  });
  it("checks the exact owner-reviewed version and never opens twice", async () => {
    const t = await fixture();
    await t.bind();
    const change = await t.prepare();
    await expect(open(t, { ...change, version: 99 })).rejects.toThrow();
    const first = await open(t, change);
    expect(first.status).toBe("pr_open");
    expect(await open(t, change)).toEqual(first);
    expect(t.counts()).toEqual({ commits: 1, pulls: 1 });
  });
  it.each(["disabled", "missing"] as const)(
    "cannot automatically open a prepared patch when the SEO task is %s",
    async (mode) => {
      const t = await fixture();
      await t.bind();
      const workspace = await enable(t);
      const input = { userId: "owner", botId: "bot", scheduleId: workspace.schedule!.id };
      if (mode === "disabled") await updateSchedule(t.deps, { ...input, enabled: false });
      else await deleteSchedule(t.deps, input);
      expect((await getSeoWorkspace(t.deps, "owner", "bot")).autopilotPaused).toBe(true);
      const answer = await executeSeoTool(
        { ...t.deps, connections: { ...t.deps, stateKey: Buffer.alloc(32, 1) } },
        (await t.repos.bots.findById("bot"))!,
        "seo_prepare",
        {
          sourceSha: "a".repeat(40),
          title: "Improve title",
          summary: "Clarify product metadata.",
          files: [{ path: "index.html", content: updatedHtml() }],
        },
      );
      expect(answer.isError).not.toBe(true);
      expect(answer.parts[0]).toMatchObject({
        type: "text",
        text: expect.stringContaining('"needsAttention":"paused"'),
      });
      const saved = (await t.repos.seo.changes("bot", 1))[0]!.data;
      expect(saved).toMatchObject({
        status: "prepared",
        approval: null,
        autopilotReservedAt: null,
      });
      expect(t.counts()).toEqual({ commits: 0, pulls: 0 });
      // Pausing recurring authority does not prevent a new explicit owner approval.
      expect((await open(t, saved, "owner")).status).toBe("pr_open");
    },
  );
  it("does not retry an automatic PR after the owner disables its task", async () => {
    const t = await fixture();
    await t.bind();
    const workspace = await enable(t);
    t.failPr();
    const waiting = await open(t, await t.prepare(), "autopilot");
    expect(waiting).toMatchObject({ status: "blocked", approval: { authority: "autopilot" } });
    await updateSchedule(t.deps, {
      userId: "owner",
      botId: "bot",
      scheduleId: workspace.schedule!.id,
      enabled: false,
    });
    t.clock(600_000);
    const resumed = await resumeSeoChange(t.deps, "owner", { botId: "bot", changeId: waiting.id });
    expect(resumed.pullRequest).toBeNull();
    expect(resumed.deliveryAttempts).toBe(waiting.deliveryAttempts);
    expect(t.counts()).toEqual({ commits: 1, pulls: 1 });
  });
  it("recovers owner approval after a crash-shaped failure without duplicate commits", async () => {
    const t = await fixture();
    await t.bind();
    const change = await t.prepare();
    t.failPr();
    const waiting = await open(t, change);
    expect(waiting.status).toBe("blocked");
    expect(waiting.approval?.authority).toBe("owner");
    t.clock(600_000);
    const restarted = { ...t.deps, locks: createBotLocks() };
    const recovered = await resumeSeoChange(restarted, "owner", {
      botId: "bot",
      changeId: change.id,
    });
    expect(recovered.status).toBe("pr_open");
    expect(t.counts()).toEqual({ commits: 1, pulls: 1 });
  });
  it("does not replay a changed source", async () => {
    const t = await fixture();
    await t.bind();
    const change = await t.prepare();
    t.source("f".repeat(40));
    expect((await open(t, change)).status).toBe("stale");
    expect(t.counts().commits).toBe(0);
  });
  it("keeps an old proposal mapped to its original repository after rebinding", async () => {
    const t = await fixture();
    await t.bind();
    const change = await t.prepare();
    await bindSeoRepository(t.deps, "owner", {
      botId: "bot",
      connectionId: "connection",
      repoId: "1",
      baseBranch: "main",
      siteRoot: "docs",
      siteUrl: "https://example.com/",
      expectedVersion: 1,
    });
    expect((await open(t, change)).status).toBe("stale");
    expect(t.counts().commits).toBe(0);
  });
  it("serializes global pause behind an in-flight mutation", async () => {
    const t = await fixture();
    await t.bind();
    await enable(t);
    const change = await t.prepare();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    t.pause(async () => {
      entered();
      await gate;
    });
    const opening = open(t, change, "autopilot");
    await started;
    let pauseFinished = false;
    const pause = t.deps.locks.withLock(autopilotLockKey("bot"), async () => {
      pauseFinished = true;
    });
    await Promise.resolve();
    expect(pauseFinished).toBe(false);
    release();
    await Promise.all([opening, pause]);
    expect(pauseFinished).toBe(true);
  });
  it("serializes task disable behind a PR already in flight, then blocks later writes", async () => {
    const t = await fixture();
    await t.bind();
    const workspace = await enable(t, 2);
    const first = await t.prepare();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    t.pause(async () => {
      entered();
      await gate;
    });
    const opening = open(t, first, "autopilot");
    await started;
    let disabled = false;
    const disable = updateSchedule(t.deps, {
      userId: "owner",
      botId: "bot",
      scheduleId: workspace.schedule!.id,
      enabled: false,
    }).then(() => {
      disabled = true;
    });
    await Promise.resolve();
    expect(disabled).toBe(false);
    release();
    await Promise.all([opening, disable]);
    const second = await t.prepare({
      files: [{ path: "index.html", content: updatedHtml("Another title") }],
    });
    await expect(open(t, second, "autopilot")).rejects.toThrow(SeoWorkflowError);
    expect(t.counts()).toEqual({ commits: 1, pulls: 1 });
  });
  it("separates merged, deployed, and proven live outcomes", async () => {
    const t = await fixture();
    await t.bind();
    let change = await open(t, await t.prepare());
    t.observe({ state: "merged", mergeSha: "c".repeat(40) });
    change = await refreshSeoChange(t.deps, "owner", { botId: "bot", changeId: change.id });
    expect(change.status).toBe("merged");
    t.observe({ deployment: { sha: "c".repeat(40), url: "https://example.com/" } });
    t.baseline(false);
    change = await refreshSeoChange(t.deps, "owner", { botId: "bot", changeId: change.id });
    expect(change.status).toBe("deployed");
    t.baseline(true);
    change = await refreshSeoChange(t.deps, "owner", { botId: "bot", changeId: change.id });
    expect(change.status).toBe("verified");
  });
  it.each([null, true])(
    "does not claim live success without a different pre-change baseline (%s)",
    async (value) => {
      const t = await fixture();
      await t.bind();
      t.baseline(value);
      const change = await open(t, await t.prepare());
      t.observe({
        state: "merged",
        mergeSha: "c".repeat(40),
        deployment: { sha: "c".repeat(40), url: "https://example.com/" },
      });
      t.baseline(true);
      expect(
        (await refreshSeoChange(t.deps, "owner", { botId: "bot", changeId: change.id })).status,
      ).toBe("deployed");
    },
  );
  it("does not confuse another deployment or later PR edits with the reviewed change", async () => {
    const t = await fixture();
    await t.bind();
    const change = await open(t, await t.prepare());
    t.observe({
      state: "merged",
      mergeSha: "c".repeat(40),
      deployment: { sha: "c".repeat(40), url: "https://elsewhere.example/" },
    });
    expect(
      (await refreshSeoChange(t.deps, "owner", { botId: "bot", changeId: change.id })).status,
    ).toBe("merged");
    t.observe({ headSha: "d".repeat(40) });
    expect(
      (await refreshSeoChange(t.deps, "owner", { botId: "bot", changeId: change.id })).status,
    ).toBe("stale");
  });
  it("creates one real weekly schedule, preserves an edited cadence, and pauses it", async () => {
    const t = await fixture();
    await t.bind();
    let workspace = await enable(t);
    expect(workspace.schedule).toMatchObject({
      enabled: true,
      days: ["mon"],
      time: "09:00",
      timeZone: "UTC",
    });
    const stored = await t.repos.schedules.findById("bot", workspace.schedule!.id);
    await t.repos.schedules.update({ ...stored!, days: ["fri"], time: "10:30" });
    workspace = await configureSeoAutopilot(t.deps, "owner", {
      botId: "bot",
      enabled: false,
      weeklyPrCap: 1,
      expectedVersion: workspace.binding!.version,
    });
    expect(workspace.autopilotPaused).toBe(true);
    expect(workspace.schedule?.enabled).toBe(false);
    workspace = await enable(t);
    expect(workspace.schedule).toMatchObject({ enabled: true, days: ["fri"], time: "10:30" });
    expect(await t.repos.schedules.listByBot("bot")).toHaveLength(1);
  });
  it("backs off paused pending writes so other bots are not starved", async () => {
    const t = await fixture();
    await t.bind();
    const change = await t.prepare();
    t.failPr();
    await open(t, change);
    t.clock(600_000);
    await t.repos.marketingAutopilot.save(
      {
        botId: "bot",
        pausedAt: null,
        workPausedAt: t.now(),
        quietFrom: 1260,
        quietTo: 480,
        discloseAi: false,
        version: 0,
        createdAt: t.now(),
        updatedAt: t.now(),
      },
      null,
    );
    const counts = t.counts();
    const result = await resumeSeoChange(t.deps, "owner", { botId: "bot", changeId: change.id });
    expect(result.lastCheckedAt).toBe(t.now().toISOString());
    expect(t.counts()).toEqual(counts);
    expect(await t.repos.seo.pending(new Date(t.now().getTime() - 300_000), 5)).toEqual([]);
  });
  it("stops external writes when a connection has been revoked", async () => {
    const t = await fixture();
    await t.bind();
    const change = await t.prepare();
    const connection = await t.repos.connections.findById("bot", "connection");
    await t.repos.connections.update({ ...connection!, status: "revoked", revokedAt: t.now() });
    const result = await open(t, change);
    expect(result.status).toBe("blocked");
    expect(t.counts()).toEqual({ commits: 0, pulls: 0 });
  });
});
