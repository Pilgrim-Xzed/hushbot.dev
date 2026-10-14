import type { Destination, MarketingFeedBrand, MarketingItem } from "@hush/contracts";
import {
  AI_DISCLOSURE_LINE,
  MARKETING_ITEM_BODY_MAX_LENGTH,
  MARKETING_ITEM_URL_MAX_LENGTH,
  marketingNeedLabel,
  openTarget,
} from "@hush/contracts";
import type { JSX } from "solid-js";
import {
  children,
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  onCleanup,
  Show,
} from "solid-js";
import { goingOutLine } from "./lib/autopilot";
import { destinationName } from "./lib/connections";
import { autopilotQueued, clockLabel, editProblem, xCostLabel } from "./lib/feed";
import type { ItemActions } from "./lib/item-actions";
import { channelName } from "./lib/item-urls";
import { isComment, postBrand, previewPlatform, previewShowsTitle } from "./lib/post-preview";
import { siteIconSrc } from "./lib/serp";
import { ChannelGlyph } from "./MarketingReview";
import { PostPreview } from "./PostPreview";

export type FeedPostProps = {
  item: MarketingItem;
  botId: string;
  /** Who the previews show as the author; the placeholder brand without one. */
  brand?: MarketingFeedBrand | undefined;
  /** Names for a CMS destination; its id stands in while they load. */
  destinations: readonly Destination[];
  timeZone: string;
  now: Date;
  /** What the row can do, and whether it is busy, failed or carries a notice. */
  actions: ItemActions;
  /** Opens the Space page an article comes from; without it, a page-bound item has no Edit. */
  onOpenPage?: ((pageId: string) => void) | undefined;
  /** Drawn in place of the item's own preview, such as a fix as a search result. */
  preview?: JSX.Element;
  /** Live articles end with the AI line (the owner's autopilot setting): an article says so. */
  discloseAi?: boolean | undefined;
  /** The Feed's compact queue; other surfaces keep the full review. */
  compact?: boolean | undefined;
  hidden?: boolean | undefined;
  /** Keeps an open review mounted when the owner filters or changes views. */
  onRetain?: ((retain: boolean) => void) | undefined;
  /** Opens the item's composer on the bot's screen for the owner; absent without a computer. */
  onOpenPost?: ((item: MarketingItem) => Promise<void>) | undefined;
};

const KIND_BADGES: Partial<Record<MarketingItem["kind"], string>> = {
  comment: "Comment",
  reply: "Reply",
};

/** Bodies without a preview start folded past this; Copy carries the whole text anyway. */
const FOLD_AT = 280;

/**
 * One item that needs the owner, drawn as its network will show it, with
 * what can happen to it next. A proposal for a connected account goes out
 * with one tap (Post, Publish, or Post at its time), can be edited first,
 * or set aside; one autopilot held back carries why as a chip. An autopilot
 * item waiting out its hold in Going out can be stopped, edited (it keeps
 * its time) or sent now. Everything else the owner posts by hand: the text
 * is copied, then the network opens, and "I posted it" keeps the link as
 * the receipt.
 */
export function FeedPost(props: FeedPostProps) {
  const id = createUniqueId();
  const [editing, setEditing] = createSignal(false);
  const [draft, setDraft] = createSignal("");
  const [posting, setPosting] = createSignal(false);
  const [link, setLink] = createSignal("");
  const [expanded, setExpanded] = createSignal(false);
  const [copied, setCopied] = createSignal<"done" | "failed" | null>(null);
  const [reviewing, setReviewing] = createSignal(false);
  const open = () => !props.compact || reviewing();
  createEffect(() => props.onRetain?.(reviewing() || editing() || posting()));
  onCleanup(() => props.onRetain?.(false));
  let copyTimer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(copyTimer));

  const item = () => props.item;
  const busy = () => props.actions.busy(item().id);
  const preview = children(() => props.preview);
  const platform = createMemo(() =>
    item().kind === "fix" || item().kind === "pr" ? null : previewPlatform(item().channel),
  );
  /** A proposal one tap sends: the bot's, for an account the owner connected. */
  const sendable = () =>
    item().status === "proposed" && item().path === "api" && item().destinationId !== undefined;
  /** An autopilot item in Going out: the owner can stop it, edit it or send it now. */
  const queued = () => autopilotQueued(item());
  /** Why autopilot left it for the owner, as a chip; nothing for a plain proposal or an unknown code. */
  const chip = () => {
    const code = item().status === "proposed" ? item().needs : undefined;
    return code ? marketingNeedLabel(code) : null;
  };
  const article = () => item().kind === "article" || item().channel === "cms";
  const body = () => (editing() ? draft() : item().body);
  const brand = () =>
    postBrand({ product: props.brand?.product, siteUrl: props.brand?.siteUrl ?? null });
  const iconSrc = () =>
    props.brand?.siteUrl ? siteIconSrc(props.botId, props.brand.siteUrl) : undefined;
  /** A comment answers a thread: Reddit shows it under the thread, without a title. */
  const comment = () => isComment(item());
  const titled = () => previewShowsTitle(platform(), comment());
  const target = createMemo(() => (sendable() ? null : openTarget(item())));
  /** The server opens a composer only for a waiting handoff; the button shows only there. */
  const onComputer = () =>
    target() && item().status === "waiting" && item().path === "handoff"
      ? props.onOpenPost
      : undefined;
  /** "Post", "Publish", or the time the proposal carries: "Post at 10:30 AM". */
  const primary = () => {
    const verb = article() ? "Publish" : "Post";
    const at = item().scheduledFor;
    return at && Date.parse(at) > props.now.getTime()
      ? `${verb} at ${clockLabel(at, { timeZone: props.timeZone, now: props.now })}`
      : verb;
  };
  /** Where one tap sends it, and on X what that costs; in Going out, when it goes. */
  const quietLine = () => {
    if (queued())
      return goingOutLine(item().scheduledFor, { now: props.now, timeZone: props.timeZone });
    const where =
      item().channel === "cms" || item().channel === "site"
        ? destinationName(props.destinations, item().destinationId)
        : channelName(item().channel);
    const parts = [`To ${where ?? channelName(item().channel)}`];
    if (item().channel === "x") parts.push(xCostLabel(body()));
    return parts.join(" · ");
  };
  const problem = () => (editing() ? editProblem(platform(), draft()) : null);
  const canSave = () =>
    !busy() && draft().trim().length > 0 && draft().trim() !== item().body && !problem();
  const canMarkPosted = () => link().trim().length > 0 && !busy();
  const long = () => [...item().body].length > FOLD_AT;

  /** Edit, so focus has somewhere to go back to once the editor closes. */
  let editButton: HTMLButtonElement | undefined;
  let editor: HTMLDivElement | undefined;
  const startEdit = () => {
    setDraft(item().body);
    setEditing(true);
  };
  const stopEdit = () => {
    const active = document.activeElement;
    const restore =
      !props.hidden && open() && (!active || active === document.body || editor?.contains(active));
    setEditing(false);
    if (restore) editButton?.focus({ preventScroll: true });
  };
  const focusOpenedField = (element: HTMLElement) => {
    const before = document.activeElement;
    queueMicrotask(() => {
      const active = document.activeElement;
      if (
        element.isConnected &&
        !props.hidden &&
        open() &&
        (active === before || active === document.body)
      ) {
        element.focus({ preventScroll: true });
      }
    });
  };
  const save = async () => {
    if (!canSave()) return;
    if (await props.actions.edit(item(), draft().trim())) stopEdit();
  };
  const writeClipboard = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  };
  const copy = async () => {
    clearTimeout(copyTimer);
    setCopied((await writeClipboard(item().body)) ? "done" : "failed");
    copyTimer = setTimeout(() => setCopied(null), 1500);
  };
  // The link opens on its own; what the page lacks is on the clipboard by the time it has loaded.
  const copyAndOpen = async (text: string) => {
    if (!text) return;
    props.actions.showToast(
      (await writeClipboard(text)) ? "Copied. Paste it there." : "Couldn’t copy.",
    );
  };

  /** Edit in place, or Edit page for an item a Space page backs (where pages can open). */
  const editControl = () => (
    <Show
      when={item().pageId}
      fallback={
        <button
          ref={editButton}
          type="button"
          class="btn quiet"
          disabled={busy()}
          onClick={startEdit}
        >
          Edit
        </button>
      }
    >
      {(pageId) => (
        <Show when={props.onOpenPage}>
          {(open) => (
            <button type="button" class="btn quiet" onClick={() => open()(pageId())}>
              Edit page
            </button>
          )}
        </Show>
      )}
    </Show>
  );

  /** One tap sends it, or it is on its way under autopilot: either way the row speaks for it. */
  const owned = () => sendable() || queued();

  return (
    <li
      class="feed-post"
      data-item-id={item().id}
      aria-label={item().title}
      aria-busy={busy()}
      data-state={editing() ? "editing" : queued() ? "going" : sendable() ? "send" : "handoff"}
      data-platform={platform() ?? undefined}
      data-compact={props.compact ? "" : undefined}
      data-open={open() ? "" : undefined}
      hidden={props.hidden}
    >
      <Show when={props.compact}>
        <button
          type="button"
          class="feed-post-review"
          aria-label={`Review ${item().title}`}
          aria-expanded={open()}
          aria-controls={`${id}-review`}
          aria-describedby={`${id}-review-meta ${id}-review-state`}
          onClick={() => setReviewing((value) => !value)}
        >
          <span class="feed-post-mark">
            <ChannelGlyph channel={item().channel} />
          </span>
          <span class="feed-post-review-text">
            <span class="feed-post-review-meta" id={`${id}-review-meta`}>
              {channelName(item().channel)}
              <span>v{item().version}</span>
            </span>
            <span class="feed-post-review-title">{item().title}</span>
            <Show when={!open()}>
              <span class="feed-post-review-excerpt">{item().body.slice(0, 180)}</span>
            </Show>
          </span>
          <span class="feed-post-review-state" id={`${id}-review-state`}>
            {editing()
              ? "Editing"
              : posting()
                ? "Add link"
                : queued()
                  ? "Going out"
                  : (chip() ?? "Review")}
          </span>
          <svg class="feed-post-chevron" viewBox="0 0 20 20" aria-hidden="true">
            <path d="m7 8 3 3 3-3" />
          </svg>
        </button>
      </Show>
      <div id={`${id}-review`} class="feed-post-detail" hidden={!open()}>
        <Show when={(!props.compact && (!titled() || chip())) || KIND_BADGES[item().kind]}>
          <div class="feed-post-head">
            <Show when={!props.compact && !titled()}>
              <h5 class="feed-post-title">{item().title}</h5>
            </Show>
            <Show when={KIND_BADGES[item().kind]}>
              {(badge) => <span class="marketing-badge">{badge()}</span>}
            </Show>
            <Show when={!props.compact && chip()}>
              {(label) => (
                <span class="marketing-badge feed-post-chip" data-need={item().needs}>
                  {label()}
                </span>
              )}
            </Show>
          </div>
        </Show>
        <Show
          when={preview()}
          fallback={
            <Show
              when={platform()}
              fallback={
                <Show when={!editing()}>
                  <p class="feed-post-text" data-folded={long() && !expanded() ? "" : undefined}>
                    {item().body}
                  </p>
                  <Show when={long()}>
                    <button
                      type="button"
                      class="text-btn feed-post-fold"
                      aria-expanded={expanded()}
                      onClick={() => setExpanded((value) => !value)}
                    >
                      {expanded() ? "Less" : "More"}
                    </button>
                  </Show>
                </Show>
              }
            >
              {(shown) => (
                <PostPreview
                  platform={shown()}
                  title={item().title}
                  body={body()}
                  brand={brand()}
                  iconSrc={iconSrc()}
                  siteUrl={props.brand?.siteUrl}
                  linkIconSrc={(url) => siteIconSrc(props.botId, url)}
                  rule={item().rule}
                  community={item().community}
                  comment={comment()}
                />
              )}
            </Show>
          }
        >
          {preview()}
        </Show>
        <Show when={props.discloseAi && article() && owned()}>
          <p class="feed-post-notice">Ends with “{AI_DISCLOSURE_LINE}”</p>
        </Show>
        <Show when={platform() !== "reddit" ? item().rule : undefined}>
          {(rule) => (
            <p class="marketing-item-rule">
              <span class="marketing-item-rule-label">Rule</span> {rule()}
            </p>
          )}
        </Show>
        <Show
          when={!editing()}
          fallback={
            <div class="feed-post-editor" ref={editor}>
              <textarea
                class="feed-post-input"
                aria-label="Edit post"
                aria-describedby={problem() ? `${id}-problem` : undefined}
                rows={6}
                maxlength={MARKETING_ITEM_BODY_MAX_LENGTH}
                value={draft()}
                readonly={busy()}
                ref={focusOpenedField}
                onInput={(event) => setDraft(event.currentTarget.value)}
              />
              <Show when={problem()}>
                {(text) => (
                  <p id={`${id}-problem`} class="feed-post-problem">
                    {text()}
                  </p>
                )}
              </Show>
              <div class="feed-post-actions">
                <button type="button" class="btn" disabled={!canSave()} onClick={() => void save()}>
                  Save
                </button>
                <button type="button" class="btn quiet" disabled={busy()} onClick={stopEdit}>
                  Cancel
                </button>
                <Show when={owned()}>
                  <p class="feed-post-line">{quietLine()}</p>
                </Show>
              </div>
            </div>
          }
        >
          <Show when={queued()}>
            <div class="feed-post-actions">
              <button
                type="button"
                class="btn quiet"
                disabled={busy()}
                onClick={() => void props.actions.stop(item())}
              >
                Stop
              </button>
              {editControl()}
              <button
                type="button"
                class="btn quiet"
                disabled={busy()}
                onClick={() => void props.actions.postNow(item())}
              >
                {article() ? "Publish now" : "Post now"}
              </button>
              <p class="feed-post-line">{quietLine()}</p>
            </div>
          </Show>
          <Show when={!queued()}>
            <div class="feed-post-actions">
              <Show
                when={sendable()}
                fallback={
                  <>
                    <Show when={target()}>
                      {(open) => (
                        <a
                          class="btn quiet"
                          href={open().url}
                          target="_blank"
                          rel="noreferrer"
                          onClick={() => void copyAndOpen(open().copy)}
                        >
                          {open().label}
                        </a>
                      )}
                    </Show>
                    <Show when={onComputer()}>
                      {(open) => (
                        <button
                          type="button"
                          class="btn quiet"
                          disabled={busy()}
                          onClick={() => {
                            void copyAndOpen(target()!.copy);
                            void props.actions.act(item().id, () => open()(item()), "computer");
                          }}
                        >
                          Open on the bot computer
                        </button>
                      )}
                    </Show>
                    <button
                      type="button"
                      class="btn quiet"
                      aria-label={`Copy ${item().title}`}
                      onClick={() => void copy()}
                    >
                      {copied() === "done"
                        ? "Copied"
                        : copied() === "failed"
                          ? "Couldn’t copy"
                          : "Copy"}
                    </button>
                    <button
                      type="button"
                      class="btn quiet"
                      aria-expanded={posting()}
                      aria-controls={posting() ? `${id}-posted` : undefined}
                      onClick={() => setPosting((value) => !value)}
                    >
                      I posted it
                    </button>
                  </>
                }
              >
                <button
                  type="button"
                  class="btn feed-post-send"
                  disabled={busy()}
                  onClick={() => void props.actions.approve(item())}
                >
                  {primary()}
                </button>
                {editControl()}
              </Show>
              <button
                type="button"
                class="text-btn feed-post-dismiss"
                disabled={busy()}
                onClick={() => void props.actions.dismiss(item())}
              >
                Not now
              </button>
              <Show when={sendable()}>
                <p class="feed-post-line">{quietLine()}</p>
              </Show>
            </div>
          </Show>
          <Show when={!sendable() && posting()}>
            <form
              id={`${id}-posted`}
              class="feed-post-posted"
              aria-busy={busy()}
              onSubmit={(event) => {
                event.preventDefault();
                if (canMarkPosted()) void props.actions.markPosted(item(), link().trim());
              }}
            >
              <input
                type="url"
                class="feed-post-posted-input"
                aria-label={`Link to ${item().title}`}
                placeholder="Paste the post's link"
                maxlength={MARKETING_ITEM_URL_MAX_LENGTH}
                readonly={busy()}
                value={link()}
                ref={focusOpenedField}
                onInput={(event) => setLink(event.currentTarget.value)}
              />
              <button type="submit" class="btn" disabled={!canMarkPosted()}>
                Save
              </button>
            </form>
          </Show>
        </Show>
        <Show when={props.actions.notice(item().id)}>
          {(text) => <p class="feed-post-notice">{text()}</p>}
        </Show>
        <Show when={props.actions.failure(item().id)}>
          {(text) => (
            <p class="feed-post-error" role="alert">
              {text()}
            </p>
          )}
        </Show>
      </div>
    </li>
  );
}
