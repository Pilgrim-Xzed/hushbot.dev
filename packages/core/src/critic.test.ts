import { CMO_PAGE_TITLES } from "@hush/contracts";
import { describe, expect, it } from "vitest";
import type { AgentRunRequest, AgentRuntime, AgentRuntimeEvent } from "./agent.js";
import { cmoPageId, cmoSectionId } from "./cmo-structure.js";
import type { CriticInput } from "./critic.js";
import {
  CRITIC_ARTICLE_BODY_MAX_LENGTH,
  CRITIC_ITEM_BODY_MAX_LENGTH,
  CRITIC_MAX_STEPS,
  CRITIC_REASON_MAX_LENGTH,
  CRITIC_REASONS_MAX,
  CRITIC_SYSTEM,
  createModelCritic,
  criticItemsOf,
  criticKey,
  criticPrompt,
  criticReadsWhole,
  parseCriticVerdict,
  voiceLearnedLines,
} from "./critic.js";
import { createMemoryRepos } from "./memory.js";
import { seedEntitlement } from "./test-support.js";

const NOW = new Date("2026-10-11T12:00:00.000Z");
const input: CriticInput = {
  objective: "Announce the quiet mode",
  items: [
    { id: "p1", channel: "x", title: "Launch note", body: "We shipped the quiet mode." },
    { id: "p2", channel: "linkedin", title: "Founder note", body: "A longer founder note." },
  ],
  voice: { neverSay: ["game-changing"], learned: ['2026-10-01: x/Launch: cut "very"'] },
  brief: "A calm planner for shared gardens.",
};

function runtimeOf(script: (request: AgentRunRequest) => AgentRuntimeEvent[]) {
  const requests: AgentRunRequest[] = [];
  const runtime: AgentRuntime = {
    inference: "standard",
    run(request) {
      requests.push(request);
      return (async function* () {
        yield* script(request);
      })();
    },
  };
  return { runtime, requests };
}

describe("parseCriticVerdict", () => {
  it("reads PASS or FLAG from the first line, with bounded reasons after a FLAG", () => {
    expect(parseCriticVerdict("PASS")).toEqual({ verdict: "pass" });
    expect(parseCriticVerdict("  pass.\n- not a reason")).toEqual({ verdict: "pass" });
    expect(parseCriticVerdict("FLAG\n- p1: too salesy\n2. p2: overclaims\n\n")).toEqual({
      verdict: "flag",
      reasons: ["p1: too salesy", "p2: overclaims"],
    });
    // Only the first word counts: a PASS with words after it is still a PASS.
    expect(parseCriticVerdict("PASS — reads well.")).toEqual({ verdict: "pass" });
    expect(parseCriticVerdict("**PASS**")).toEqual({ verdict: "pass" });
    // A FLAG with nothing to say, or any other opening, never blocks a card,
    // and never vouches for one either: unsure.
    expect(parseCriticVerdict("FLAG")).toEqual({ verdict: "unsure" });
    expect(parseCriticVerdict("FLAG - p1: on one line")).toEqual({ verdict: "unsure" });
    expect(parseCriticVerdict("")).toEqual({ verdict: "unsure" });
    expect(parseCriticVerdict("I think it is fine.")).toEqual({ verdict: "unsure" });
    expect(parseCriticVerdict("PASSABLE")).toEqual({ verdict: "unsure" });
    const many = `FLAG\n${Array.from({ length: 9 }, (_, i) => `- r${i} ${"x".repeat(300)}`).join("\n")}`;
    const parsed = parseCriticVerdict(many);
    expect(parsed.verdict).toBe("flag");
    if (parsed.verdict === "flag") {
      expect(parsed.reasons).toHaveLength(CRITIC_REASONS_MAX);
      expect(parsed.reasons.every((reason) => reason.length <= CRITIC_REASON_MAX_LENGTH)).toBe(
        true,
      );
    }
  });
});

describe("criticPrompt, criticItemsOf and criticKey", () => {
  it("lays out the objective, the voice notes, the brief and each item as data", () => {
    const prompt = criticPrompt(input);
    expect(prompt).toBe(
      [
        "Objective: Announce the quiet mode",
        'Voice notes:\n- Never say: game-changing\n- Learned: 2026-10-01: x/Launch: cut "very"',
        "Brief: A calm planner for shared gardens.",
        "Items:",
        '<item id="p1" channel="x">\nLaunch note\n\nWe shipped the quiet mode.\n</item>',
        '<item id="p2" channel="linkedin">\nFounder note\n\nA longer founder note.\n</item>',
      ].join("\n\n"),
    );
    expect(
      criticPrompt({ ...input, voice: { neverSay: [], learned: [] }, brief: undefined }),
    ).toContain("Voice notes: none yet.");
    const long = criticPrompt({
      ...input,
      items: [{ id: "p", channel: "x", title: "t", body: "y".repeat(5000) }],
    });
    expect(long).toContain(`${"y".repeat(CRITIC_ITEM_BODY_MAX_LENGTH - 1)}…`);
    // An article for the owner's own site is read whole, up to its own bound.
    const article = criticPrompt({
      ...input,
      items: [{ id: "a", channel: "cms", title: "t", body: "z".repeat(5000) }],
    });
    expect(article).toContain(`${"z".repeat(5000)}\n</item>`);
    const longer = criticPrompt({
      ...input,
      items: [{ id: "a", channel: "cms", title: "t", body: "z".repeat(30_000) }],
    });
    expect(longer).toContain(`${"z".repeat(CRITIC_ARTICLE_BODY_MAX_LENGTH - 1)}…`);
    expect(criticReadsWhole({ channel: "x", body: "y".repeat(CRITIC_ITEM_BODY_MAX_LENGTH) })).toBe(
      true,
    );
    expect(
      criticReadsWhole({ channel: "x", body: "y".repeat(CRITIC_ITEM_BODY_MAX_LENGTH + 1) }),
    ).toBe(false);
    expect(
      criticReadsWhole({ channel: "cms", body: "z".repeat(CRITIC_ARTICLE_BODY_MAX_LENGTH) }),
    ).toBe(true);
    expect(
      criticReadsWhole({ channel: "cms", body: "z".repeat(CRITIC_ARTICLE_BODY_MAX_LENGTH + 1) }),
    ).toBe(false);
  });

  it("takes items from publish cards only and keys them by content", () => {
    const card = {
      type: "publish" as const,
      objective: "o",
      items: [
        {
          id: "p1",
          kind: "post" as const,
          channel: "x" as const,
          title: "t",
          body: "b",
          path: "api" as const,
        },
      ],
    };
    expect(criticItemsOf(card)).toEqual([{ id: "p1", channel: "x", title: "t", body: "b" }]);
    expect(
      criticItemsOf({ type: "plan", objective: "o", channels: [], metric: "m", budget: "b" }),
    ).toEqual([]);
    const key = criticKey(criticItemsOf(card));
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(criticKey([{ id: "p1", channel: "x", title: "t", body: "b" }])).toBe(key);
    expect(criticKey([{ id: "p1", channel: "x", title: "t", body: "b2" }])).not.toBe(key);
  });
});

describe("createModelCritic", () => {
  it("asks the runtime once, with no tools and one low-effort step, and reads its verdict", async () => {
    const { runtime, requests } = runtimeOf(() => [
      { type: "text", delta: "FLAG\n" },
      { type: "text", delta: "- p1: plugs the product" },
      { type: "done", text: "" },
    ]);
    const verdict = await createModelCritic(runtime).review(input, new AbortController().signal);
    expect(verdict).toEqual({ verdict: "flag", reasons: ["p1: plugs the product"] });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      system: CRITIC_SYSTEM,
      history: [],
      prompt: criticPrompt(input),
      tools: [],
      maxSteps: CRITIC_MAX_STEPS,
      reasoning: "low",
    });
    expect(requests[0]?.runId).toMatch(/^critic-/);
    await expect(requests[0]?.executeTool("anything", {})).resolves.toMatchObject({
      isError: true,
    });
    // A runtime that streams nothing hands the verdict over whole.
    const whole = runtimeOf(() => [{ type: "done", text: "PASS" }]);
    expect(
      await createModelCritic(whole.runtime).review(input, new AbortController().signal),
    ).toEqual({ verdict: "pass" });
  });

  it("is unsure when the runtime errors, throws, is stopped, or there is nothing to read", async () => {
    const errored = runtimeOf(() => [{ type: "error", message: "boom" }]);
    expect(
      await createModelCritic(errored.runtime).review(input, new AbortController().signal),
    ).toEqual({ verdict: "unsure" });
    const throwing: AgentRuntime = {
      inference: "standard",
      run() {
        throw new Error("down");
      },
    };
    expect(await createModelCritic(throwing).review(input, new AbortController().signal)).toEqual({
      verdict: "unsure",
    });
    const aborted = new AbortController();
    aborted.abort();
    const untouched = runtimeOf(() => [{ type: "done", text: "FLAG\n- p1: no" }]);
    expect(await createModelCritic(untouched.runtime).review(input, aborted.signal)).toEqual({
      verdict: "unsure",
    });
    expect(untouched.requests).toHaveLength(0);
    expect(
      await createModelCritic(untouched.runtime).review(
        { ...input, items: [] },
        new AbortController().signal,
      ),
    ).toEqual({ verdict: "unsure" });
    // An unreadable answer is unsure too.
    const rambling = runtimeOf(() => [{ type: "done", text: "Looks mostly fine to me." }]);
    expect(
      await createModelCritic(rambling.runtime).review(input, new AbortController().signal),
    ).toEqual({ verdict: "unsure" });
    expect(untouched.requests).toHaveLength(0);
  });
});

describe("voiceLearnedLines", () => {
  it("reads the Voice page's learned lines for a ready template, and nothing otherwise", async () => {
    const repos = createMemoryRepos();
    const { teamId } = await seedEntitlement(repos, "owner");
    const page = {
      teamId,
      spaceId: "space",
      position: 0,
      revision: 1,
      updatedBy: "bot" as const,
      createdAt: NOW,
      updatedAt: NOW,
    };
    // Found by role, nested under Strategy and renamed; a root page titled Voice is not it.
    await repos.pages.create({
      ...page,
      id: cmoPageId("space", "voice"),
      parentId: cmoSectionId("space", "strategy"),
      title: "Tone",
      body: "Voice.\n\n## Learned from your edits\n\n- one\n- two\n\n## Never say\n\n- hype\n",
    });
    await repos.pages.create({
      ...page,
      id: "impostor",
      parentId: null,
      title: CMO_PAGE_TITLES.voice,
      body: "## Learned from your edits\n\n- not this\n",
    });
    const ready = { userId: "owner", templateSpaceId: "space", templateSetup: "ready" as const };
    expect(await voiceLearnedLines({ repos }, ready)).toEqual(["one", "two"]);
    expect(await voiceLearnedLines({ repos }, { ...ready, templateSetup: "pending" })).toEqual([]);
    expect(
      await voiceLearnedLines(
        { repos },
        { userId: "someone-else", templateSpaceId: "space", templateSetup: "ready" },
      ),
    ).toEqual([]);
  });
});
