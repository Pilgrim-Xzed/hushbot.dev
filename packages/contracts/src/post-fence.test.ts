import { describe, expect, it } from "vitest";
import { parseMarkdown } from "./markdown.js";
import {
  MARKETING_ITEM_BODY_MAX_LENGTH,
  MARKETING_ITEM_TITLE_MAX_LENGTH,
} from "./marketing-items.js";
import type { PostFence } from "./post-fence.js";
import { isPostInfo, POST_FENCES_PER_PAGE_MAX, postFenceOf, postFenceText } from "./post-fence.js";

/** The post blocks of a page, as the Library reads them. */
function fencesOf(markdown: string): (PostFence | null)[] {
  return parseMarkdown(markdown).flatMap((block) =>
    block.kind === "code" && isPostInfo(block.info) ? [postFenceOf(block)] : [],
  );
}

const fence: PostFence = {
  channel: "x",
  title: "Launch week, day 1",
  body: "We shipped offline sync today.\n\nIt works on planes.",
};
const info = (pairs: string) => ({ info: `post${pairs}`, text: "We shipped offline sync today." });

describe("post blocks", () => {
  it("round-trips a post through the page, optional keys included", () => {
    expect(POST_FENCES_PER_PAGE_MAX).toBe(50);
    expect(postFenceText(fence)).toBe(
      '```post channel="x" title="Launch week, day 1"\nWe shipped offline sync today.\n\nIt works on planes.\n```',
    );
    expect(fencesOf(postFenceText(fence))).toEqual([fence]);
    const kept: PostFence = {
      channel: "reddit",
      title: "Weekly thread answer",
      community: "r/SaaS",
      status: "approved",
      id: "0123456789abcdef",
      body: "I work on Example Co. Here is how we handle offline sync.",
    };
    expect(postFenceText(kept)).toBe(
      '```post channel="reddit" title="Weekly thread answer" community="r/SaaS" status="approved" id="0123456789abcdef"\nI work on Example Co. Here is how we handle offline sync.\n```',
    );
    const page = `# Campaign\n\n## Drafts and review\n\n${postFenceText(fence)}\n\nNotes.\n\n${postFenceText(kept)}\n`;
    expect(fencesOf(page)).toEqual([fence, kept]);
  });

  it("writes quotes and backticks so the block still reads back", () => {
    const quoted = { ...fence, title: 'Say "hi" with `code`' };
    expect(postFenceText(quoted).split("\n")[0]).toBe(
      '```post channel="x" title="Say ”hi” with \'code\'"',
    );
    expect(fencesOf(postFenceText(quoted))).toEqual([{ ...fence, title: "Say ”hi” with 'code'" }]);
    expect(fencesOf(postFenceText({ ...fence, title: "Two\nlines" }))).toEqual([
      { ...fence, title: "Two lines" },
    ]);
    for (const [body, ticks] of [
      ["Use `npm i` first.", 3],
      ["A block:\n```\ncode\n```\nafter", 4],
      ["Even ```` four, then ``` three", 5],
    ] as const) {
      const text = postFenceText({ ...fence, body });
      expect(text.startsWith(`${"`".repeat(ticks)}post `), body).toBe(true);
      expect(text.endsWith(`\n${"`".repeat(ticks)}`), body).toBe(true);
      expect(fencesOf(`${text}\n\nAfter the block.`), body).toEqual([{ ...fence, body }]);
      expect(parseMarkdown(`${text}\n\nAfter the block.`).at(-1)).toMatchObject({
        kind: "paragraph",
        text: "After the block.",
      });
    }
  });

  it("ignores unknown keys, keeps the first of a duplicate, and drops invalid optional values", () => {
    expect(
      postFenceOf(info(' mood="glad" channel="x" title="First" channel="linkedin" title="Second"')),
    ).toEqual({
      channel: "x",
      title: "First",
      body: "We shipped offline sync today.",
    });
    expect(
      postFenceOf(info(' channel="reddit" title="T" community="SaaS" status="pending" id="ABC"')),
    ).toEqual({ channel: "reddit", title: "T", body: "We shipped offline sync today." });
    expect(postFenceOf(info(' channel=" x " title="  Spaced  "'))).toMatchObject({
      channel: "x",
      title: "Spaced",
    });
    expect(postFenceOf({ ...info(' channel="x" title="T"'), text: "\n  Body  \n" })?.body).toBe(
      "Body",
    );
    expect(postFenceOf({ info: '  post\tchannel="x" title="T"  ', text: "Body" })).toEqual({
      channel: "x",
      title: "T",
      body: "Body",
    });
  });

  it("is not a post block with a bad channel, title or body, or a stray token", () => {
    for (const pairs of [
      "",
      ' title="No channel"',
      ' channel="x"',
      ' channel="" title="T"',
      ' channel="x" title="   "',
      ` channel="${"c".repeat(61)}" title="T"`,
      ` channel="x" title="${"t".repeat(MARKETING_ITEM_TITLE_MAX_LENGTH + 1)}"`,
      ' channel="x" title="T" stray',
      ' channel=x title="T"',
      ' channel="x" title="T',
      ' channel="x"title="T"',
      ' channel="x" title="T" "loose"',
    ]) {
      expect(postFenceOf(info(pairs)), pairs).toBeNull();
    }
    const valid = info(' channel="x" title="T"');
    expect(postFenceOf({ ...valid, text: "   " })).toBeNull();
    expect(
      postFenceOf({ ...valid, text: "b".repeat(MARKETING_ITEM_BODY_MAX_LENGTH + 1) }),
    ).toBeNull();
    expect(postFenceOf({ info: 'postx channel="x" title="T"', text: "Body" })).toBeNull();
    expect(postFenceOf({ info: 'js channel="x" title="T"', text: "Body" })).toBeNull();
    expect(postFenceOf({ text: "Body" })).toBeNull();
  });

  it("knows a post block by its info string alone", () => {
    for (const value of ["post", " post ", 'post channel="x"', "post\tanything", "post stray"]) {
      expect(isPostInfo(value), value).toBe(true);
    }
    for (const value of [undefined, "", "postgres", "js", "js post", "Post", "posts"]) {
      expect(isPostInfo(value), String(value)).toBe(false);
    }
  });
});
