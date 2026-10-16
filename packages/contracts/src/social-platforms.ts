import type { CmoBrowserChannel } from "./cmo-slots.js";
import { CMO_BROWSER_CHANNELS } from "./cmo-slots.js";
import { LINKEDIN_POST_MAX_LENGTH } from "./marketing-items.js";
import { X_POST_WEIGHT_MAX } from "./x-thread.js";

/**
 * What the CMO's browser work knows about each social platform, as pure
 * data: the one source for the caps and spacing the journal enforces, the
 * length the copy lint checks, and the mechanics sheet a browser-slot run
 * reads in its instructions so it navigates by address instead of by
 * screenshot. First-party text, never user content.
 */

/**
 * Browser actions a day on one platform, per owner day; the journal refuses
 * the next. Ceilings, not targets: a run posts when it has something to say.
 */
export interface SocialCadence {
  /** Original posts (on Discord, new messages that answer nobody). */
  posts: number;
  /** Replies and comments. */
  replies: number;
  reactions: number;
  /** Follows; 0 everywhere until the owner raises it, since mass follows get accounts limited. */
  follows: number;
  /** The least time between two original posts on the platform. */
  gapMinutes: number;
  /** Posts and comments a day in one community (a subreddit), when the platform has communities. */
  perCommunity?: number;
  /** The least time between two of the bot's messages in one channel (Discord). */
  channelGapMinutes?: number;
}

export interface SocialPlatform {
  id: CmoBrowserChannel;
  name: string;
  /** The hosts the platform's public addresses live on; the journal accepts no others. */
  hosts: readonly string[];
  /** Characters in one post, reply or message; X by its own weighting. */
  postMaxLength: number;
  /** Hashtags that still read as a person wrote it. */
  hashtagsMax: number;
  cadence: SocialCadence;
  /** The mechanics sheet: addresses, where things are, what reads native, what gets accounts limited. */
  sheet: readonly string[];
}

/** The most the sheet lines of one platform add to a system prompt. */
export const SOCIAL_SHEET_MAX_LENGTH = 1_400;
/** Posts, replies and comments a day across every platform under one campaign. */
export const BROWSER_DAILY_TOTAL = 40;

const PLATFORMS: Record<CmoBrowserChannel, Omit<SocialPlatform, "id">> = {
  x: {
    name: "X",
    hosts: ["x.com", "www.x.com", "twitter.com", "www.twitter.com", "mobile.twitter.com"],
    postMaxLength: X_POST_WEIGHT_MAX,
    hashtagsMax: 1,
    cadence: { posts: 2, replies: 8, reactions: 10, follows: 0, gapMinutes: 180 },
    sheet: [
      "Home https://x.com/home · compose https://x.com/compose/post · search https://x.com/search?q=<query>&f=live (Latest) · notifications https://x.com/notifications · a post https://x.com/i/status/<id>.",
      "280 weighted characters a post (a link counts 23); a thread is at most 6 parts: reserve the first as a post and each next part as a reply to the part before; one hashtag at most; a link costs reach, so it goes in a reply or the last part.",
      "Open a post's /status/ address to read the whole thread and its replies; Reply opens a box under the post, or compose one at https://x.com/intent/post?in_reply_to=<id>&text=<text> and send with ctrl+Return; the Post button sits at the bottom right of the compose box.",
      "Native: one concrete idea a post, plain words, a number or a specific beats an adjective; a reply adds an answer, a how or a counterexample, never praise alone.",
      "Near-identical posts are spam; no bulk follows or likes; verify a post by opening it from your profile and take its /status/ address.",
    ],
  },
  threads: {
    name: "Threads",
    hosts: ["www.threads.com", "threads.com", "www.threads.net", "threads.net"],
    postMaxLength: 500,
    hashtagsMax: 1,
    cadence: { posts: 2, replies: 8, reactions: 10, follows: 0, gapMinutes: 180 },
    sheet: [
      "Home https://www.threads.com/ · compose: the box at the top of the home feed, or https://www.threads.com/intent/post?text=<text> · search https://www.threads.com/search?q=<query>&serp_type=default · a post https://www.threads.com/@<user>/post/<id>, journaled as https://www.threads.com/t/<id>.",
      "500 characters a post, one link; a thread is a post and then each next part reserved as a reply to the part before; search shows Top first and Recent when offered; Reply sits under each post.",
      "Native: conversational and a little warmer than X; a question does well; one topic tag at most, no hashtag walls.",
      "Threads shares the Instagram account; a sign-in there covers both.",
    ],
  },
  reddit: {
    name: "Reddit",
    hosts: ["www.reddit.com", "reddit.com", "old.reddit.com", "new.reddit.com"],
    postMaxLength: 10_000,
    hashtagsMax: 0,
    cadence: { posts: 1, replies: 3, reactions: 5, follows: 0, gapMinutes: 360, perCommunity: 1 },
    sheet: [
      "A subreddit https://www.reddit.com/r/<name>/ · its rules https://www.reddit.com/r/<name>/about/rules/ · newest https://www.reddit.com/r/<name>/new/ · search https://www.reddit.com/r/<name>/search/?q=<query>&restrict_sr=1&sort=new · submit https://www.reddit.com/r/<name>/submit · a thread https://www.reddit.com/r/<name>/comments/<id>/.",
      "old.reddit.com shows the same thread with far less on screen; sort a thread by New to find unanswered questions; a thread older than three days is rarely read.",
      "Titles 300 characters, comments 10,000, markdown; read the subreddit's rules and pinned posts before the first comment there; many subreddits ban self-promotion or AI-written text outright, so skip them.",
      'Native: answer the question completely first; say "I work on <product>" in the one sentence that names it; a link only when the rules allow it and it is the answer; never the same comment in two threads.',
      "At most one post or comment in each subreddit a day, three comments in all, spread across subreddits; reserve with the thread's full address (https://www.reddit.com/r/<name>/comments/<id>/...) so the subreddit is known; a removed comment costs more than a missed one.",
    ],
  },
  instagram: {
    name: "Instagram",
    hosts: ["www.instagram.com", "instagram.com"],
    postMaxLength: 2_200,
    hashtagsMax: 5,
    cadence: { posts: 1, replies: 6, reactions: 10, follows: 0, gapMinutes: 720 },
    sheet: [
      "Home https://www.instagram.com/ · Create: the + in the left rail (a feed post needs an image or video file from the computer's home; the file dialog takes a typed path) · search https://www.instagram.com/explore/search/keyword/?q=<query> · a tag https://www.instagram.com/explore/tags/<tag>/ · a post https://www.instagram.com/p/<code>/.",
      'Captions up to 2,200 characters; the first line shows before "more"; three to five relevant hashtags read best; add alt text.',
      "Comments open under a post; Reply sits under each comment; the account's own posts are at https://www.instagram.com/<handle>/.",
      "An image you make yourself: python3 with Pillow and the Inter and Noto fonts are on the computer; a 1080x1350 card with one line and the product name is enough for a tip; save it under ~/media/ and upload from there. Never post an image you did not make or were not given; with no image, do comments and replies only.",
    ],
  },
  discord: {
    name: "Discord",
    hosts: ["discord.com", "www.discord.com"],
    postMaxLength: 2_000,
    hashtagsMax: 0,
    cadence: {
      posts: 2,
      replies: 10,
      reactions: 20,
      follows: 0,
      gapMinutes: 0,
      channelGapMinutes: 20,
    },
    sheet: [
      "App https://discord.com/app · a server https://discord.com/channels/<serverId> · a channel https://discord.com/channels/<serverId>/<channelId> · a message https://discord.com/channels/<serverId>/<channelId>/<messageId> (right-click a message → Copy Message Link).",
      "Messages up to 2,000 characters, markdown; Reply (hover a message → the arrow) notifies its author; Create Thread moves a long help exchange out of the channel.",
      "The server list is the left rail; an unread channel shows a dot or a bold name; Inbox (top right) lists mentions; read the welcome and rules channels and a channel's pins before posting; scroll up for the day's context.",
      "Stewardship: welcome newcomers in the welcome or general channel, answer in the channel where the question was asked, keep announcements to the announcements channel, note repeated questions for the FAQ; moderate only within the scope your owner granted.",
      "Native: short, friendly, specific, no marketing voice inside the server; never a direct message, never @everyone.",
      "This is your owner's own Discord account, and Discord forbids automating user accounts: keep to a few human-paced messages a day; heavy stewardship belongs to a Discord bot account your owner sets up.",
    ],
  },
  linkedin: {
    name: "LinkedIn",
    hosts: ["www.linkedin.com", "linkedin.com"],
    postMaxLength: LINKEDIN_POST_MAX_LENGTH,
    hashtagsMax: 3,
    cadence: { posts: 1, replies: 3, reactions: 5, follows: 0, gapMinutes: 720 },
    sheet: [
      "Home https://www.linkedin.com/feed/ · compose: Start a post at the top of the feed · search https://www.linkedin.com/search/results/content/?keywords=<query>&sortBy=%22date_posted%22 · a post https://www.linkedin.com/feed/update/urn:li:activity:<id>/.",
      '3,000 characters; the first 210 show before "see more"; three hashtags at most; the page loads slowly, so verify a post under Recent activity before recording it.',
      'Native: a lesson or a concrete result, written for the product ("we"), never a personal story your owner did not tell you; replies add a perspective.',
    ],
  },
  facebook: {
    name: "Facebook",
    hosts: ["www.facebook.com", "facebook.com", "m.facebook.com"],
    postMaxLength: 5_000,
    hashtagsMax: 3,
    cadence: { posts: 1, replies: 3, reactions: 5, follows: 0, gapMinutes: 720 },
    sheet: [
      "Home https://www.facebook.com/ · a page https://www.facebook.com/<page>/ · a group https://www.facebook.com/groups/<id>/ · a post https://www.facebook.com/<page>/posts/<id>.",
      "Groups have their own rules and admins; read them first; a group post that reads as an ad is removed.",
    ],
  },
  tiktok: {
    name: "TikTok",
    hosts: ["www.tiktok.com", "tiktok.com"],
    postMaxLength: 2_200,
    hashtagsMax: 5,
    cadence: { posts: 1, replies: 3, reactions: 5, follows: 0, gapMinutes: 720 },
    sheet: [
      "Home https://www.tiktok.com/ · a video https://www.tiktok.com/@<user>/video/<id> · comments open under a video.",
      "A post needs a video file; without one, comments and replies only.",
    ],
  },
  youtube: {
    name: "YouTube",
    hosts: ["www.youtube.com", "youtube.com", "m.youtube.com", "youtu.be"],
    postMaxLength: 10_000,
    hashtagsMax: 3,
    cadence: { posts: 1, replies: 3, reactions: 5, follows: 0, gapMinutes: 720 },
    sheet: [
      "Home https://www.youtube.com/ · a video https://youtu.be/<id> · comments open under a video and sort by Newest.",
      "A post needs a video or a community post; without one, comments and replies only.",
    ],
  },
};

export const SOCIAL_PLATFORMS: readonly SocialPlatform[] = CMO_BROWSER_CHANNELS.map((id) => ({
  id,
  ...PLATFORMS[id],
}));

export function findSocialPlatform(id: string): SocialPlatform | null {
  return SOCIAL_PLATFORMS.find((platform) => platform.id === id) ?? null;
}

/** What holds on every platform; appended once after the platform paragraphs. */
const GENERAL_SHEET = [
  "Everywhere: the caps are ceilings, not targets. One platform at a time; finish and record each action before the next. Two useful replies before one post. Read with computer_read first and take a screenshot only to click or type.",
  "Record only an address you saw. In your notes, pages and reports write links in these handle-free shapes: X https://x.com/i/status/<id>, Reddit https://www.reddit.com/r/<name>/comments/<id>/, Threads https://www.threads.com/t/<id>, Instagram https://www.instagram.com/p/<code>/, Discord https://discord.com/channels/<server>/<channel>/<message>, LinkedIn https://www.linkedin.com/feed/update/urn:li:activity:<id>/.",
  "Never fetch a social site from the shell: it leaves from another address without your sign-in. A human check belongs to your owner: note the platform as blocked and continue elsewhere.",
];

/**
 * The mechanics sheet for the platforms a run covers, one paragraph per
 * platform, bounded per platform, then what holds everywhere: stable per
 * plan, so it sits in the system prompt.
 */
export function socialSheet(ids: readonly CmoBrowserChannel[]): string {
  const platforms = SOCIAL_PLATFORMS.filter((platform) => ids.includes(platform.id)).map(
    (platform) => {
      const lines = [`${platform.name}:`];
      let length = lines[0]?.length ?? 0;
      for (const line of platform.sheet) {
        if (length + line.length + 1 > SOCIAL_SHEET_MAX_LENGTH) break;
        lines.push(line);
        length += line.length + 1;
      }
      return lines.join(" ");
    },
  );
  return platforms.length === 0 ? "" : [...platforms, GENERAL_SHEET.join(" ")].join("\n");
}

/** Paths that are someone's private messages, account settings or sign-in, on any site. */
const PRIVATE_PATH =
  /^\/(?:login|logout|signin|sign-in|signup|oauth|settings|psettings|mypreferences|accounts?|messages?|messaging|direct|direct_messages|inbox|dm|dms|chat|uas|checkpoint|i\/flow|i\/chat|i\/direct_messages|i\/oauth2|notifications\/messages)(?:\/|$)/i;
/** Hosts that are messaging or sign-in as a whole. */
const PRIVATE_HOST =
  /(?:^|\.)(?:mail\.google\.com|accounts\.google\.com|messenger\.com|chat\.reddit\.com|login\.[a-z0-9.-]+)$/i;

/**
 * Whether an address is private messaging, account settings or a sign-in
 * page: the bot neither reads nor writes there, whatever the task. Discord's
 * home (`/channels/@me`) is its direct messages.
 */
export function isPrivateSocialUrl(value: string): boolean {
  try {
    const url = new URL(value);
    // "//messages" reaches the same page on a site that folds its slashes.
    const path = decodeURIComponent(url.pathname).replace(/\/{2,}/g, "/");
    if (PRIVATE_PATH.test(path)) return true;
    if (/(^|\.)discord\.com$/i.test(url.hostname) && /^\/channels\/@me(?:\/|$)/i.test(path))
      return true;
    if (/(^|\.)facebook\.com$/i.test(url.hostname) && /^\/messages(?:\/|$)/i.test(path))
      return true;
    return PRIVATE_HOST.test(url.hostname);
  } catch {
    return true;
  }
}
