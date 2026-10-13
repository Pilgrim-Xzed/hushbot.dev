import type { JSX } from "solid-js";
import {
  createMemo,
  createSignal,
  createUniqueId,
  For,
  Index,
  Match,
  Show,
  Switch,
} from "solid-js";
import type { PostFold, PostLimit, PostPart, PostPlatform } from "./lib/post-preview";
import {
  articleOpening,
  displayUrl,
  firstLink,
  firstSentence,
  foldText,
  hashtagCount,
  INSTAGRAM_FOLD,
  LINKEDIN_FOLD,
  linkHost,
  needsShowHnLink,
  POST_LIMITS,
  postHandle,
  postLimit,
  postTokens,
  preheaderOf,
  subredditOf,
  threadLimits,
  threadsThread,
  xCostNote,
  xThread,
} from "./lib/post-preview";
import { monogramOf } from "./lib/serp";
import { SerpMeters, SerpPreview, SiteIcon } from "./SerpPreview";

export type PostPreviewProps = {
  platform: PostPlatform;
  /** Reddit's and Hacker News' title, the email's subject, the article's headline. */
  title: string;
  body: string;
  /** Who posts (`postBrand`); the handle is derived from it (`postHandle`). */
  brand: string;
  /** LinkedIn's line under the name: the brief's promise when the document knows it. */
  pitch?: string | undefined;
  /** The brand's avatar: the site's icon on the app's origin; its monogram until it loads. */
  iconSrc?: string | undefined;
  /** The owner's site: links to it card with `iconSrc`, and an article lists under it. */
  siteUrl?: string | undefined;
  /** The icon of a linked page elsewhere (`siteIconSrc(botId, url)`); the monogram without one. */
  linkIconSrc?: ((url: string) => string | undefined) | undefined;
  /** A linked page's title when the document names that page; its card shows the domain otherwise. */
  pageTitle?: ((url: string) => string | undefined) | undefined;
  /** The community rule a publish item carries; Reddit shows it under the post. */
  rule?: string | undefined;
  /** A draft's own channel label, which may name its community ("r/SaaS"). */
  channel?: string | undefined;
  /** The community a Reddit item goes to ("r/SaaS"); it wins over one the text names. */
  community?: string | undefined;
  /** A comment on a thread, not a new post (`isComment`): Reddit shows it without a title. */
  comment?: boolean | undefined;
  /** The item's cost estimate, in cents; X notes it under its limits. */
  estimateCents?: number | undefined;
  /** When it went out, as the header's time ("Oct 12"); "now" for what has yet to. */
  timeLabel?: string | undefined;
};

/** The header's time: "now" until it went out. */
const timeOf = (props: PostPreviewProps) => props.timeLabel ?? "now";

/** A line under the limits: plain, or a hint that something may not land as written. */
type PostNote = { text: string; hint?: boolean };

/**
 * A post as its network would show it, under a "… preview" caption so nobody
 * takes it for a live one: the brand as the author, "now" (or when it went
 * out) as the time, links and tags coloured, a thread where the network
 * would make one, and the network's limits underneath. Nothing in it links
 * anywhere or loads anything but the site icon from the app's own origin.
 */
export function PostPreview(props: PostPreviewProps) {
  return (
    <Switch>
      <Match when={props.platform === "x"}>
        <XPreview {...props} />
      </Match>
      <Match when={props.platform === "threads"}>
        <ThreadsPreview {...props} />
      </Match>
      <Match when={props.platform === "linkedin"}>
        <LinkedInPreview {...props} />
      </Match>
      <Match when={props.platform === "reddit"}>
        <RedditPreview {...props} />
      </Match>
      <Match when={props.platform === "hacker_news"}>
        <HackerNewsPreview {...props} />
      </Match>
      <Match when={props.platform === "instagram"}>
        <InstagramPreview {...props} />
      </Match>
      <Match when={props.platform === "mail"}>
        <MailPreview {...props} />
      </Match>
      <Match when={props.platform === "article"}>
        <ArticlePreview {...props} />
      </Match>
    </Switch>
  );
}

function PostFigure(props: {
  platform: PostPlatform;
  caption: string;
  limits?: readonly PostLimit[];
  notes?: readonly PostNote[];
  children: JSX.Element;
}) {
  // Named by its caption outright: not every reader takes a figure's name from a figcaption.
  const captionId = createUniqueId();
  return (
    <figure class="post-preview" data-platform={props.platform} aria-labelledby={captionId}>
      <figcaption class="post-preview-caption">
        <PlatformMark platform={props.platform} />
        <span id={captionId}>{props.caption}</span>
      </figcaption>
      {props.children}
      <Show when={props.limits?.length || props.notes?.length}>
        <div class="post-limits">
          <Show when={props.limits?.length}>
            <div class="serp-meters">
              <Index each={props.limits}>{(limit) => <LimitMeter limit={limit()} />}</Index>
            </div>
          </Show>
          <For each={props.notes}>
            {(note) => (
              <p class="post-limit-note" data-hint={note.hint || undefined}>
                {note.text}
              </p>
            )}
          </For>
        </div>
      </Show>
    </figure>
  );
}

/** One limit as the search meters show theirs: the count, and a slim bar in its state's color. */
function LimitMeter(props: { limit: PostLimit }) {
  const over = () => props.limit.count - props.limit.limit;
  const name = () =>
    `${props.limit.label}: ${props.limit.count} of ${props.limit.limit} ${props.limit.unit}${
      over() > 0 ? `, ${over()} over` : ""
    }`;
  return (
    // biome-ignore lint/a11y/useSemanticElements: a native meter stops at its max, and this one names how far over the limit a post runs.
    <div
      class="serp-meter post-limit"
      role="meter"
      aria-label={name()}
      aria-valuemin={0}
      aria-valuemax={props.limit.limit}
      aria-valuenow={Math.min(props.limit.count, props.limit.limit)}
      data-state={props.limit.state}
    >
      <span class="serp-meter-label">{props.limit.label}</span>
      <span class="serp-meter-count">
        {props.limit.count} / {props.limit.limit}
      </span>
      <span class="serp-meter-bar">
        <span
          style={{
            "inline-size": `${Math.min(props.limit.count / props.limit.limit, 1) * 100}%`,
          }}
        />
      </span>
    </div>
  );
}

/** A network's mark as a letter tile in its accent, never its logo. */
export function PlatformMark(props: { platform: PostPlatform }) {
  return (
    <span class="post-mark" data-platform={props.platform} aria-hidden="true">
      <Switch fallback={<span>{MARK_LETTERS[props.platform]}</span>}>
        <Match when={props.platform === "instagram"}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <rect x="4" y="4" width="16" height="16" rx="5" />
            <circle cx="12" cy="12" r="3.6" />
            <circle cx="16.8" cy="7.2" r="0.6" />
          </svg>
        </Match>
        <Match when={props.platform === "mail"}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <rect x="3.5" y="5.5" width="17" height="13" rx="2.5" />
            <path d="m4 7 8 6 8-6" />
          </svg>
        </Match>
        <Match when={props.platform === "article"}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M14 3.5H7a1.5 1.5 0 0 0-1.5 1.5v14A1.5 1.5 0 0 0 7 20.5h10a1.5 1.5 0 0 0 1.5-1.5V8z" />
            <path d="M14 3.5V8h4.5M9 12.5h6M9 16h6" />
          </svg>
        </Match>
      </Switch>
    </span>
  );
}

const MARK_LETTERS: Partial<Record<PostPlatform, string>> = {
  x: "X",
  linkedin: "in",
  reddit: "r/",
  hacker_news: "Y",
  threads: "@",
};

/** The brand's mark as an avatar: the site icon in a circle, its first letter until it loads. */
function Avatar(props: { src?: string | undefined; name: string }) {
  return (
    <span class="post-avatar">
      <SiteIcon src={props.src} name={props.name} />
    </span>
  );
}

/** Text with links, hashtags and mentions coloured; X and Threads print links short. */
function PostText(props: { text: string; short?: boolean; communities?: boolean }) {
  const tokens = createMemo(() => postTokens(props.text, { communities: props.communities }));
  return (
    <For each={tokens()}>
      {(token) =>
        token.kind === "text" ? (
          token.text
        ) : (
          <span class={`post-${token.kind}`}>
            {token.kind === "link" && props.short ? displayUrl(token.text) : token.text}
          </span>
        )
      }
    </For>
  );
}

/** A body folded where its network folds it, with a real button to open the rest. */
function FoldedText(props: {
  text: string;
  fold: PostFold;
  label: string;
  before?: JSX.Element;
  class: string;
}) {
  const [open, setOpen] = createSignal(false);
  const fold = createMemo(() => foldText(props.text, props.fold));
  const shut = () => fold().folded && !open();
  let text: HTMLParagraphElement | undefined;
  // The button goes once the rest shows; focus moves to the text it opened, never to the page.
  const expand = () => {
    setOpen(true);
    text?.focus();
  };
  return (
    <p ref={text} class={`post-text ${props.class}`} tabindex={open() ? -1 : undefined}>
      {props.before}
      <PostText text={shut() ? fold().head : props.text.trim()} />
      <Show when={shut()}>
        <span aria-hidden="true">…</span>
        <button type="button" class="post-more" onClick={expand}>
          {props.label}
        </button>
      </Show>
    </p>
  );
}

/** A linked page as a card: its icon, its domain, and its title when the document names the page. */
function LinkCard(props: { url: string; post: PostPreviewProps }) {
  const host = () => linkHost(props.url) ?? props.url;
  const own = () => {
    const site = props.post.siteUrl ? linkHost(props.post.siteUrl) : null;
    return site !== null && site === linkHost(props.url);
  };
  const icon = () => (own() ? props.post.iconSrc : props.post.linkIconSrc?.(props.url));
  const title = () => props.post.pageTitle?.(props.url)?.trim() || undefined;
  return (
    <div class="post-link-card">
      <span class="post-link-card-media">
        <SiteIcon src={icon()} name={host()} />
      </span>
      <span class="post-link-card-text">
        <Show when={title()} fallback={<span class="post-link-card-title">{host()}</span>}>
          {(text) => (
            <>
              <span class="post-link-card-host">{host()}</span>
              <span class="post-link-card-title">{text()}</span>
            </>
          )}
        </Show>
      </span>
    </div>
  );
}

type IconName =
  | "reply"
  | "repost"
  | "like"
  | "views"
  | "bookmark"
  | "share"
  | "send"
  | "thumb"
  | "up"
  | "down"
  | "globe"
  | "more";

const ICON_PATHS: Record<IconName, string> = {
  reply:
    "M12 19.5c4.7 0 8.5-3.2 8.5-7.25S16.7 5 12 5s-8.5 3.2-8.5 7.25c0 1.66.66 3.18 1.77 4.4L4.5 20l3.8-1.3c1.1.52 2.36.8 3.7.8Z",
  repost: "M7 4 4 7l3 3M4 7h11a4 4 0 0 1 4 4v1M17 20l3-3-3-3M20 17H9a4 4 0 0 1-4-4v-1",
  like: "M12 20s-7.5-4.6-7.5-10.2A4.3 4.3 0 0 1 12 7.2a4.3 4.3 0 0 1 7.5 2.6C19.5 15.4 12 20 12 20Z",
  views: "M5 20v-6M10 20V9M15 20V4M20 20v-9",
  bookmark: "M6.5 4h11v16L12 16.2 6.5 20Z",
  share: "M12 4v11M7.5 8.5 12 4l4.5 4.5M5 14v4.5A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5V14",
  send: "M20.5 3.5 3.5 10l6.8 3.2L13.5 20Zm-10.2 9.7 10.2-9.7",
  thumb:
    "M7.5 10.5v9h-3v-9Zm0 0 3.8-6.3a1.6 1.6 0 0 1 2.9 1.2L13.5 9h5.2a1.8 1.8 0 0 1 1.8 2.1l-1.2 6.8a2 2 0 0 1-2 1.6H7.5",
  up: "M12 4.5 5 12.5h4.2v7h5.6v-7H19Z",
  down: "M12 19.5 19 11.5h-4.2v-7H9.2v7H5Z",
  globe:
    "M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17ZM3.5 12h17M12 3.5c2.3 2.3 2.3 14.7 0 17M12 3.5c-2.3 2.3-2.3 14.7 0 17",
  more: "M5.5 12h.01M12 12h.01M18.5 12h.01",
};

function Icon(props: { name: IconName }) {
  return (
    <svg class="post-icon" data-icon={props.name} viewBox="0 0 24 24" aria-hidden="true">
      <path d={ICON_PATHS[props.name]} />
    </svg>
  );
}

/** A network's action row, drawn and muted; it does nothing, so it is hidden from assistive tech. */
function Actions(props: { class?: string; children: JSX.Element }) {
  return (
    <div class={`post-actions ${props.class ?? ""}`} aria-hidden="true">
      {props.children}
    </div>
  );
}

/** The posts of an X or Threads thread, each beside its avatar, joined by a line. */
function ThreadPosts(props: {
  posts: readonly PostPart[];
  post: PostPreviewProps;
  /** Called once per post: an element can stand in one place only. */
  head: () => JSX.Element;
  actions: () => JSX.Element;
  class: string;
}) {
  return (
    <div class={`post-card ${props.class}`}>
      <For each={props.posts}>
        {(part, index) => (
          <div class="post-thread-item" data-joined={index() < props.posts.length - 1 || undefined}>
            <div class="post-rail">
              <Avatar src={props.post.iconSrc} name={props.post.brand} />
              <Show when={index() < props.posts.length - 1}>
                <span class="post-thread-line" aria-hidden="true" />
              </Show>
            </div>
            <div class="post-main">
              {props.head()}
              <p class="post-text">
                <PostText text={part.text} short />
              </p>
              <Show when={part.link}>{(url) => <LinkCard url={url()} post={props.post} />}</Show>
              {props.actions()}
            </div>
          </div>
        )}
      </For>
    </div>
  );
}

const threadCaption = (network: string, posts: number) =>
  posts > 1 ? `${network} thread preview, ${posts} posts` : `${network} post preview`;

function XPreview(props: PostPreviewProps) {
  const posts = createMemo(() => xThread(props.body));
  const handle = () => postHandle(props.brand);
  const notes = (): PostNote[] => {
    const cost = xCostNote(posts(), props.estimateCents);
    return cost ? [{ text: cost }] : [];
  };
  return (
    <PostFigure
      platform="x"
      caption={threadCaption("X", posts().length)}
      limits={threadLimits(posts(), POST_LIMITS.x)}
      notes={notes()}
    >
      <ThreadPosts
        class="post-x"
        posts={posts()}
        post={props}
        head={() => (
          <p class="post-head">
            <span class="post-name">{props.brand}</span>
            <span class="post-meta">
              @{handle()} · {timeOf(props)}
            </span>
            <Icon name="more" />
          </p>
        )}
        actions={() => (
          <Actions>
            <Icon name="reply" />
            <Icon name="repost" />
            <Icon name="like" />
            <Icon name="views" />
            <span class="post-actions-end">
              <Icon name="bookmark" />
              <Icon name="share" />
            </span>
          </Actions>
        )}
      />
    </PostFigure>
  );
}

function ThreadsPreview(props: PostPreviewProps) {
  const posts = createMemo(() => threadsThread(props.body));
  const handle = () => postHandle(props.brand);
  return (
    <PostFigure
      platform="threads"
      caption={threadCaption("Threads", posts().length)}
      limits={threadLimits(posts(), POST_LIMITS.threads)}
    >
      <ThreadPosts
        class="post-threads"
        posts={posts()}
        post={props}
        head={() => (
          <p class="post-head">
            <span class="post-name">{handle()}</span>
            <span class="post-meta">{timeOf(props)}</span>
            <Icon name="more" />
          </p>
        )}
        actions={() => (
          <Actions>
            <Icon name="like" />
            <Icon name="reply" />
            <Icon name="repost" />
            <Icon name="send" />
          </Actions>
        )}
      />
    </PostFigure>
  );
}

function LinkedInPreview(props: PostPreviewProps) {
  const link = () => firstLink(props.body);
  const length = () => [...props.body.trim()].length;
  return (
    <PostFigure
      platform="linkedin"
      caption="LinkedIn post preview"
      limits={[postLimit("Post", length(), POST_LIMITS.linkedin, { hard: true })]}
    >
      <div class="post-card post-linkedin">
        <div class="post-linkedin-head">
          <Avatar src={props.iconSrc} name={props.brand} />
          <div class="post-linkedin-who">
            <span class="post-name">{props.brand}</span>
            <span class="post-meta post-line-clamp">{props.pitch?.trim() || "Company"}</span>
            <span class="post-meta">
              {timeOf(props)} · <Icon name="globe" />
            </span>
          </div>
          <Icon name="more" />
        </div>
        <FoldedText
          class="post-linkedin-text"
          text={props.body}
          fold={LINKEDIN_FOLD}
          label="see more"
        />
        <Show when={link()}>{(url) => <LinkCard url={url()} post={props} />}</Show>
        <Actions class="post-linkedin-actions">
          <span>
            <Icon name="thumb" /> Like
          </span>
          <span>
            <Icon name="reply" /> Comment
          </span>
          <span>
            <Icon name="repost" /> Repost
          </span>
          <span>
            <Icon name="send" /> Send
          </span>
        </Actions>
      </div>
    </PostFigure>
  );
}

/** A Reddit item's community: its own, else the one its text names. */
const redditCommunity = (props: PostPreviewProps) => props.community?.trim() || subredditOf(props);

const redditNotes = (props: PostPreviewProps): PostNote[] =>
  props.rule?.trim() ? [{ text: "Rule checked" }] : [];

/** The community's rule, quoted under the post or comment it governs. */
function RedditRule(props: { rule?: string | undefined }) {
  return (
    <Show when={props.rule?.trim()}>
      {(rule) => (
        <blockquote class="post-rule">
          <span class="post-rule-label">Community rule</span>
          <span>{rule()}</span>
        </blockquote>
      )}
    </Show>
  );
}

function RedditPreview(props: PostPreviewProps) {
  return (
    <Show when={props.comment} fallback={<RedditPostPreview {...props} />}>
      <RedditCommentPreview {...props} />
    </Show>
  );
}

function RedditPostPreview(props: PostPreviewProps) {
  const community = () => redditCommunity(props);
  const handle = () => postHandle(props.brand);
  return (
    <PostFigure
      platform="reddit"
      caption={`Reddit post preview in ${community()}`}
      limits={[
        postLimit("Title", [...props.title.trim()].length, POST_LIMITS.redditTitle, { hard: true }),
      ]}
      notes={redditNotes(props)}
    >
      <div class="post-card post-reddit">
        <div class="post-reddit-head">
          <span class="post-reddit-community-icon" aria-hidden="true">
            r/
          </span>
          <span class="post-reddit-who">
            <span class="post-name">{community()}</span>
            <span class="post-meta">
              u/{handle()} · {timeOf(props)}
            </span>
          </span>
          <Icon name="more" />
        </div>
        <h4 class="post-reddit-title">{props.title}</h4>
        <p class="post-text">
          <PostText text={props.body.trim()} communities />
        </p>
        <Actions class="post-reddit-actions">
          <span>
            <Icon name="up" />1<Icon name="down" />
          </span>
          <span>
            <Icon name="reply" />0
          </span>
          <span>
            <Icon name="share" />
            Share
          </span>
        </Actions>
      </div>
      <RedditRule rule={props.rule} />
    </PostFigure>
  );
}

/**
 * A comment as Reddit lays one out in a thread: the community it answers in
 * on a line above, then the poster's avatar beside their name, the text, and
 * the vote and reply row. A comment has no title, so nothing measures one.
 */
function RedditCommentPreview(props: PostPreviewProps) {
  const community = () => redditCommunity(props);
  const handle = () => postHandle(props.brand);
  return (
    <PostFigure
      platform="reddit"
      caption={`Reddit comment preview in ${community()}`}
      notes={redditNotes(props)}
    >
      <div class="post-card post-reddit post-reddit-comment">
        <p class="post-reddit-context">
          <span class="post-reddit-community-icon" aria-hidden="true">
            r/
          </span>
          <span>
            Replying in <span class="post-reddit-context-name">{community()}</span>
          </span>
        </p>
        <div class="post-reddit-comment-item">
          <Avatar src={props.iconSrc} name={props.brand} />
          <div class="post-main">
            <p class="post-head">
              <span class="post-name">u/{handle()}</span>
              <span class="post-meta">· {timeOf(props)}</span>
            </p>
            <p class="post-text">
              <PostText text={props.body.trim()} communities />
            </p>
            <Actions class="post-reddit-comment-actions">
              <span>
                <Icon name="up" />1<Icon name="down" />
              </span>
              <span>
                <Icon name="reply" />
                Reply
              </span>
              <span>
                <Icon name="share" />
                Share
              </span>
              <Icon name="more" />
            </Actions>
          </div>
        </div>
      </div>
      <RedditRule rule={props.rule} />
    </PostFigure>
  );
}

function HackerNewsPreview(props: PostPreviewProps) {
  const domain = () => {
    const url = firstLink(props.body);
    return url ? linkHost(url) : null;
  };
  const notes = (): PostNote[] =>
    needsShowHnLink(props.title, props.body)
      ? [{ text: "Show HN is for something people can try: add its link.", hint: true }]
      : [];
  return (
    <PostFigure
      platform="hacker_news"
      caption="Hacker News post preview"
      limits={[
        postLimit("Title", [...props.title.trim()].length, POST_LIMITS.hackerNewsTitle, {
          hard: true,
        }),
      ]}
      notes={notes()}
    >
      <div class="post-hn">
        <p class="post-hn-row">
          <span class="post-hn-rank">1.</span>
          <svg class="post-hn-vote" viewBox="0 0 10 10" aria-hidden="true">
            <path d="M5 1 9.5 9h-9Z" />
          </svg>
          <span class="post-hn-title">
            {props.title}
            <Show when={domain()}>{(host) => <span class="post-hn-domain"> ({host()})</span>}</Show>
          </span>
        </p>
        <p class="post-hn-sub">
          1 point by {postHandle(props.brand)} {props.timeLabel ?? "just now"} | discuss
        </p>
        <Show when={props.body.trim()}>
          {(text) => (
            <p class="post-hn-text">
              <PostText text={text()} />
            </p>
          )}
        </Show>
      </div>
    </PostFigure>
  );
}

function InstagramPreview(props: PostPreviewProps) {
  const handle = () => postHandle(props.brand);
  return (
    <PostFigure
      platform="instagram"
      caption="Instagram post preview"
      limits={[
        postLimit("Caption", [...props.body.trim()].length, POST_LIMITS.instagramCaption, {
          hard: true,
        }),
        postLimit("Hashtags", hashtagCount(props.body), POST_LIMITS.instagramHashtags, {
          hard: true,
          unit: "hashtags",
        }),
      ]}
    >
      <div class="post-card post-instagram">
        <div class="post-instagram-head">
          <span class="post-instagram-ring">
            <Avatar src={props.iconSrc} name={props.brand} />
          </span>
          <span class="post-name">{handle()}</span>
          <span class="post-meta">· {timeOf(props)}</span>
          <Icon name="more" />
        </div>
        <div class="post-instagram-media">
          <span class="post-instagram-monogram" aria-hidden="true">
            {monogramOf(props.brand)}
          </span>
          <span class="post-instagram-media-note">Image to add</span>
        </div>
        <Actions class="post-instagram-actions">
          <Icon name="like" />
          <Icon name="reply" />
          <Icon name="send" />
          <span class="post-actions-end">
            <Icon name="bookmark" />
          </span>
        </Actions>
        <FoldedText
          class="post-instagram-caption"
          text={props.body}
          fold={INSTAGRAM_FOLD}
          label="more"
          before={<span class="post-name">{handle()} </span>}
        />
      </div>
    </PostFigure>
  );
}

function MailPreview(props: PostPreviewProps) {
  const subject = () => props.title.trim();
  const length = () => [...subject()].length;
  const notes = (): PostNote[] =>
    length() > POST_LIMITS.mailSubject ? [{ text: "May be cut in inboxes", hint: true }] : [];
  return (
    <PostFigure
      platform="mail"
      caption="Email preview"
      limits={[postLimit("Subject", length(), POST_LIMITS.mailSubject, { hard: false })]}
      notes={notes()}
    >
      <div class="post-mail">
        <div class="post-card post-mail-row">
          <Avatar src={props.iconSrc} name={props.brand} />
          <span class="post-mail-sender">{props.brand}</span>
          <span class="post-mail-summary">
            <span class="post-mail-row-subject">{subject()}</span>
            <Show when={preheaderOf(props.body)}>
              {(line) => <span class="post-meta"> — {line()}</span>}
            </Show>
          </span>
          <span class="post-meta">{timeOf(props)}</span>
        </div>
        <div class="post-card post-mail-open">
          <h4 class="post-mail-subject">{subject()}</h4>
          <div class="post-mail-from">
            <Avatar src={props.iconSrc} name={props.brand} />
            <span class="post-mail-who">
              <span class="post-name">{props.brand}</span>
              <span class="post-meta">to me</span>
            </span>
            <span class="post-meta">{timeOf(props)}</span>
          </div>
          <p class="post-text">
            <PostText text={props.body.trim()} />
          </p>
        </div>
      </div>
    </PostFigure>
  );
}

function ArticlePreview(props: PostPreviewProps) {
  const description = () => firstSentence(props.body);
  const versions = (text: string) => ({ now: text, after: text });
  return (
    <PostFigure platform="article" caption="Article preview">
      <SerpPreview
        url={props.siteUrl ?? ""}
        siteName={props.brand}
        title={versions(props.title.trim())}
        description={versions(description())}
        side="after"
        iconSrc={props.iconSrc}
      />
      <SerpMeters title={props.title} description={description()} />
      <article class="post-card post-article">
        <div class="post-article-head">
          <Avatar src={props.iconSrc} name={props.brand} />
          <span class="post-name">{props.brand}</span>
          <span class="post-meta">· {timeOf(props)}</span>
        </div>
        <h4 class="post-article-title">{props.title}</h4>
        <For each={articleOpening(props.body)}>
          {(paragraph) => (
            <p class="post-article-opening">
              <PostText text={paragraph} />
            </p>
          )}
        </For>
      </article>
    </PostFigure>
  );
}
