import * as z from "zod";
import {
  MARKETING_ITEM_BODY_MAX_LENGTH,
  MARKETING_ITEM_TITLE_MAX_LENGTH,
  REDDIT_COMMUNITY,
} from "./marketing-items.js";

/**
 * A post draft kept on a page, as a fenced block whose info string starts
 * with `post`:
 *
 *     ```post channel="x" title="Launch week, day 1"
 *     We shipped offline sync today…
 *     ```
 *
 * The page preview renders it as the real post, the Library lists it, and a
 * CMS never gets it (`markdownToHtml` omits it). Pages may be bot-written, so
 * the grammar is bounded: `post`, then ` key="value"` pairs whose values hold
 * no `"` or backtick. Unknown keys are ignored and the first of a duplicate
 * key wins; an optional key with an invalid value is ignored; an invalid
 * channel, title or body, or any stray token, makes it not a post block.
 */
export const POST_FENCES_PER_PAGE_MAX = 50;

export const PostFenceSchema = z.object({
  channel: z.string().trim().min(1).max(60),
  title: z.string().trim().min(1).max(MARKETING_ITEM_TITLE_MAX_LENGTH),
  community: z.string().regex(REDDIT_COMMUNITY).optional(),
  /** Set by code on an approved draft it kept; never by the model. */
  status: z.literal("approved").optional(),
  /** Code's own id for a kept draft, so it is written once. */
  id: z
    .string()
    .regex(/^[0-9a-f]{16}$/)
    .optional(),
  body: z.string().trim().min(1).max(MARKETING_ITEM_BODY_MAX_LENGTH),
});
export type PostFence = z.infer<typeof PostFenceSchema>;

const POST_INFO = /^post(?:\s|$)/;
const PAIR = /^\s+([A-Za-z][\w-]*)="([^"`]*)"/;

/** Whether a fenced block's info string marks a post block, valid or not. */
export function isPostInfo(info: string | undefined): boolean {
  return info !== undefined && POST_INFO.test(info.trim());
}

/** The post a fenced block holds; null when it is not a valid post block. */
export function postFenceOf(block: { info?: string; text: string }): PostFence | null {
  const info = block.info?.trim();
  if (info === undefined || !POST_INFO.test(info)) return null;
  const values = new Map<string, string>();
  let rest = info.slice("post".length);
  for (let pair = PAIR.exec(rest); pair; pair = PAIR.exec(rest)) {
    const [whole, key = "", value = ""] = pair;
    if (!values.has(key)) values.set(key, value);
    rest = rest.slice(whole.length);
  }
  if (rest.trim() !== "") return null;
  const parsed = PostFenceSchema.pick({ channel: true, title: true, body: true }).safeParse({
    channel: values.get("channel"),
    title: values.get("title"),
    body: block.text,
  });
  if (!parsed.success) return null;
  const fence: PostFence = parsed.data;
  // An optional key with an invalid value is ignored, not fatal.
  const community = PostFenceSchema.shape.community.safeParse(values.get("community"));
  if (community.success && community.data) fence.community = community.data;
  const status = PostFenceSchema.shape.status.safeParse(values.get("status"));
  if (status.success && status.data) fence.status = status.data;
  const id = PostFenceSchema.shape.id.safeParse(values.get("id"));
  if (id.success && id.data) fence.id = id.data;
  return fence;
}

/** A value as the info string can hold it: one line, with no `"` or backtick. */
function infoValue(value: string): string {
  return value
    .replace(/\s*[\r\n]+\s*/g, " ")
    .replaceAll('"', "”")
    .replaceAll("`", "'");
}

/**
 * A post as the markdown block `postFenceOf` reads back: the fence is one
 * backtick longer than the longest run in the body (at least three), so no
 * line of the body can close it.
 */
export function postFenceText(fence: PostFence): string {
  const longest = (fence.body.match(/`+/g) ?? []).reduce(
    (most, run) => Math.max(most, run.length),
    0,
  );
  const ticks = "`".repeat(Math.max(3, longest + 1));
  const pairs: [string, string | undefined][] = [
    ["channel", fence.channel],
    ["title", fence.title],
    ["community", fence.community],
    ["status", fence.status],
    ["id", fence.id],
  ];
  const info = pairs
    .flatMap(([key, value]) => (value === undefined ? [] : [` ${key}="${infoValue(value)}"`]))
    .join("");
  return `${ticks}post${info}\n${fence.body}\n${ticks}`;
}
