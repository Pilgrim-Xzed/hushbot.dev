import { describe, expect, it } from "vitest";
import type { Critic, CriticInput, CriticVerdict } from "./critic.js";
import { CRITIC_ARTICLE_BODY_MAX_LENGTH } from "./critic.js";
import type { ProposalReviewContext, PublishCard } from "./proposal-review.js";
import { createCriticMemory, reviewPublishCopy } from "./proposal-review.js";

const ctx: ProposalReviewContext = {
  voice: { neverSay: [] },
  learned: async () => [],
  again: "propose",
  signal: new AbortController().signal,
};

const card = (body: string, title = "Launch note"): PublishCard => ({
  type: "publish",
  objective: title,
  items: [{ id: "p1", kind: "post", channel: "x", title, body, path: "api" }],
});

/** A critic that answers from a script, by body, and notes each copy it read. */
function scriptedCritic(answer: (body: string) => CriticVerdict) {
  const read: CriticInput[] = [];
  const critic: Critic = {
    async review(input) {
      read.push(input);
      return answer(input.items[0]?.body ?? "");
    },
  };
  return { critic, read };
}

const FLAGGED = "Tide tables you can read at a glance, made for harbour masters.";

describe("reviewPublishCopy", () => {
  it("is sure only on an explicit PASS this run", async () => {
    const { critic, read } = scriptedCritic(() => ({ verdict: "pass" }));
    const memory = createCriticMemory();
    expect(await reviewPublishCopy({ critic }, ctx, card("Slack water at noon."), memory)).toEqual({
      ok: true,
      sure: true,
    });
    // The same copy again is not read again, and stays sure.
    expect(await reviewPublishCopy({ critic }, ctx, card("Slack water at noon."), memory)).toEqual({
      ok: true,
      sure: true,
    });
    expect(read).toHaveLength(1);
  });

  it("lets unsure copy and copy without a critic through, never sure", async () => {
    const unsure = scriptedCritic(() => ({ verdict: "unsure" }));
    expect(
      await reviewPublishCopy(
        { critic: unsure.critic },
        ctx,
        card("Slack water at noon."),
        createCriticMemory(),
      ),
    ).toEqual({ ok: true, sure: false });
    expect(
      await reviewPublishCopy({ critic: null }, ctx, card("Slack water."), createCriticMemory()),
    ).toEqual({ ok: true, sure: false });
    expect(
      await reviewPublishCopy({}, ctx, card("Slack water at noon."), createCriticMemory()),
    ).toEqual({ ok: true, sure: false });
  });

  it("sends flagged copy back once; the same copy again goes through, never sure", async () => {
    const { critic, read } = scriptedCritic((body) =>
      body === FLAGGED
        ? { verdict: "flag", reasons: ["p1: reads like an ad"] }
        : { verdict: "pass" },
    );
    const memory = createCriticMemory();
    expect(await reviewPublishCopy({ critic }, ctx, card(FLAGGED), memory)).toEqual({
      ok: false,
      error:
        "The critic flagged this copy. Fix what it names and propose again, or propose the same copy again to send it as is:\n- p1: reads like an ad",
    });
    expect(await reviewPublishCopy({ critic }, ctx, card(FLAGGED), memory)).toEqual({
      ok: true,
      sure: false,
    });
    expect(read).toHaveLength(1);
  });

  it("is never sure of copy like copy it flagged this run, even after a fresh PASS", async () => {
    // Flagged once; then the same body under a new title reads as new copy and the
    // critic passes it, but it is the flagged body all the same.
    let first = true;
    const { critic, read } = scriptedCritic(() => {
      if (first) {
        first = false;
        return { verdict: "flag", reasons: ["p1: reads like an ad"] };
      }
      return { verdict: "pass" };
    });
    const memory = createCriticMemory();
    expect((await reviewPublishCopy({ critic }, ctx, card(FLAGGED), memory)).ok).toBe(false);
    expect(await reviewPublishCopy({ critic }, ctx, card(FLAGGED, "A new label"), memory)).toEqual({
      ok: true,
      sure: false,
    });
    // Barely changed copy is still the flagged copy.
    expect(
      await reviewPublishCopy({ critic }, ctx, card(FLAGGED.replace(".", "!")), memory),
    ).toEqual({ ok: true, sure: false });
    // Copy that says something else is new.
    expect(
      await reviewPublishCopy({ critic }, ctx, card("Spring tides and your moorings."), memory),
    ).toEqual({ ok: true, sure: true });
    expect(read).toHaveLength(4);
  });

  it("stops being sure of passed copy once copy like it is flagged", async () => {
    const { critic } = scriptedCritic((body) =>
      body.endsWith("!") ? { verdict: "flag", reasons: ["p1: shouty"] } : { verdict: "pass" },
    );
    const memory = createCriticMemory();
    expect(await reviewPublishCopy({ critic }, ctx, card(FLAGGED), memory)).toEqual({
      ok: true,
      sure: true,
    });
    expect((await reviewPublishCopy({ critic }, ctx, card(`${FLAGGED}!`), memory)).ok).toBe(false);
    expect(await reviewPublishCopy({ critic }, ctx, card(FLAGGED), memory)).toEqual({
      ok: true,
      sure: false,
    });
  });

  it("is sure of an article only when the critic read it whole", async () => {
    const article = (body: string): PublishCard => ({
      type: "publish",
      objective: "Reading tides",
      items: [
        { id: "p1", kind: "article", channel: "cms", title: "Reading tides", body, path: "api" },
      ],
    });
    const { critic, read } = scriptedCritic(() => ({ verdict: "pass" }));
    const memory = createCriticMemory();
    // Longer than a post's share of the prompt, still read whole.
    const whole = "Slack water comes twice a day. ".repeat(200);
    expect(await reviewPublishCopy({ critic }, ctx, article(whole), memory)).toEqual({
      ok: true,
      sure: true,
    });
    // Past what the critic reads, a PASS covers only part of what goes live.
    const long = "a".repeat(CRITIC_ARTICLE_BODY_MAX_LENGTH + 1);
    expect(await reviewPublishCopy({ critic }, ctx, article(long), memory)).toEqual({
      ok: true,
      sure: false,
    });
    expect(await reviewPublishCopy({ critic }, ctx, article(long), memory)).toEqual({
      ok: true,
      sure: false,
    });
    expect(read).toHaveLength(2);
  });

  it("lints before the critic, every time", async () => {
    const { critic, read } = scriptedCritic(() => ({ verdict: "pass" }));
    const reviewed = await reviewPublishCopy(
      { critic },
      { ...ctx, voice: { neverSay: ["game-changing"] } },
      card("A game-changing tide app."),
      createCriticMemory(),
    );
    expect(reviewed.ok).toBe(false);
    expect(read).toHaveLength(0);
  });
});
