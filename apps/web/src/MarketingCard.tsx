import type {
  CmoSetupIntent,
  ComputerAppId,
  MarketingAnswer,
  MarketingBlock,
  MarketingCard as MarketingCardContent,
  MarketingFix,
  MarketingPublishItem,
  Message,
  StandingGrantRequest,
  StandingGrantScope,
} from "@hush/contracts";
import {
  CMO_SLOTS,
  COMPUTER_APPS,
  channelSkill,
  cmoBrowserChannels,
  connectionProviderLabel,
  isOwnerPostedChannel,
  MARKETING_DRAFT_MAX_LENGTH,
  MARKETING_ITEM_BODY_MAX_LENGTH,
  MARKETING_NOTE_MAX_LENGTH,
} from "@hush/contracts";
import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  on,
  onCleanup,
  Show,
} from "solid-js";
import { cmoBrand, withCmoBrand } from "./lib/cmo-brand";
import {
  destinationName,
  destinationsFor,
  GRANT_CAP,
  GRANT_DAYS,
  grantScopeFor,
  grantVerb,
} from "./lib/connections";
import { channelName, formatCents, httpHref, pathName } from "./lib/item-urls";
import { isComment, platformOf, postBrand, previewShowsTitle } from "./lib/post-preview";
import type { QuestionState } from "./lib/question";
import { formatNextRun } from "./lib/schedule-format";
import type { SerpMode, SerpRichResult, SerpSide, SerpVersions } from "./lib/serp";
import { brandOf, charCount, hostOf, richResultOf, siteIconSrc } from "./lib/serp";
import { effectiveTimeZone } from "./lib/time-zone";
import type { MarketingTrayItem } from "./MarketingReview";
import { ChannelGlyph, MarketingGlyph, TRAY_STATUS, useMarketingReview } from "./MarketingReview";
import { PostPreview } from "./PostPreview";
import { SerpMeters, SerpModeSwitch, SerpPreview } from "./SerpPreview";

export type RespondToMarketing = (
  messageId: string,
  answer: MarketingAnswer,
  clientNonce: string,
) => Promise<boolean>;

type MarketingCardProps = {
  block: MarketingBlock;
  state: QuestionState;
  disabled?: boolean;
  onRespond: (answer: MarketingAnswer, clientNonce: string) => Promise<boolean>;
  /** Arrived live; one loaded with the conversation sits still. */
  entering?: boolean;
  /**
   * Opens an app's private sign-in on the bot's computer, as Connect apps
   * does. Absent where the card has no computer to reach: no sign-in chips.
   */
  onConnectApp?: ((appId: ComputerAppId) => void) | undefined;
};

export const MARKETING_TITLES = {
  brief: "Product brief",
  plan: "Campaign plan",
  drafts: "Draft review",
  results: "Results & next test",
  publish: "Ready to publish",
  fixes: "Site fixes",
} as const satisfies Record<MarketingCardContent["type"], string>;

const KIND_NAMES = {
  post: "Post",
  article: "Article",
  comment: "Comment",
  outreach: "Outreach",
  reply: "Reply",
} as const;
/** UI-only choice: keeping the card's own-site browser route sends no destination override. */
const BROWSER_DESTINATION = "__browser__";

const FIX_KIND_NAMES: Record<MarketingFix["kind"], string> = {
  title: "Title",
  meta: "Meta description",
  h1: "H1",
  canonical: "Canonical",
  schema: "Schema",
  alt: "Alt text",
  link: "Link",
  other: "Other",
};

const FIX_PATH_NAMES: Record<MarketingFix["path"], string> = {
  cms: "CMS",
  pr: "Pull request",
  manual: "By hand",
};

/** A document's heading is short: the brief's product up to this length, else the card's name. */
const HEADING_MAX_LENGTH = 60;
/** A product name a results page could show as a site's name. */
const SITE_NAME_MAX_LENGTH = 30;

/**
 * Who a conversation's posts come from, as far as it says: its newest brief's
 * product and promise, and the owner's site.
 */
export type MarketingIdentity = {
  product?: string | undefined;
  pitch?: string | undefined;
  siteUrl?: string | undefined;
  setupIntent?: CmoSetupIntent | undefined;
};

/**
 * The newest brief's product and promise, and the newest website the owner
 * handed over (else the newest fixes card's first page): the author every
 * post preview shows, and the site whose icon is its avatar.
 */
export function marketingIdentity(messages: readonly Message[] | undefined): MarketingIdentity {
  let brief: { product: string; promise: string } | undefined;
  let site: string | undefined;
  let setupIntent: CmoSetupIntent | undefined;
  let fixPage: string | undefined;
  const list = messages ?? [];
  for (let index = list.length - 1; index >= 0 && !(brief && site && setupIntent); index -= 1) {
    const blocks = list[index]?.blocks ?? [];
    for (let at = blocks.length - 1; at >= 0; at -= 1) {
      const block = blocks[at];
      if (block?.kind === "site") site ??= block.url;
      if (list[index]?.role === "user" && block?.kind === "text")
        setupIntent ??= block.cmoSetupIntent;
      if (block?.kind !== "marketing") continue;
      const card = block.response?.snapshot ?? block.card;
      if (card.type === "brief") brief ??= card;
      if (card.type === "fixes") fixPage ??= card.fixes[0]?.url;
    }
  }
  const siteUrl = site ?? fixPage;
  return {
    ...(brief ? { product: brief.product, pitch: brief.promise } : {}),
    ...(siteUrl ? { siteUrl } : {}),
    ...(setupIntent ? { setupIntent } : {}),
  };
}

/** One page a fixes card changes, with its fixes in card order. */
type FixPage = { key: string; url: string; fixes: MarketingFix[] };

/** A page across fixes: scheme, host, path and query; a trailing slash or a fragment aside. */
function pageKey(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}${parsed.search}`;
  } catch {
    return url.trim();
  }
}

/** A card's fixes by page, in the order the card first names each page. */
function fixPages(fixes: readonly MarketingFix[]): FixPage[] {
  const pages = new Map<string, FixPage>();
  for (const fix of fixes) {
    const key = pageKey(fix.url);
    const page = pages.get(key);
    if (page) page.fixes.push(fix);
    else pages.set(key, { key, url: fix.url, fixes: [fix] });
  }
  return [...pages.values()];
}

/** A page's address as the owner reads it: no scheme, no trailing slash. */
const pageLabel = (url: string) =>
  url
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/$/, "");

const bareHost = (url: string | undefined) => (url ? hostOf(url)?.replace(/^www\./, "") : null);

/** A browser channel's name as Connect apps shows it; the id where no app carries it. */
const appName = (id: string) => COMPUTER_APPS.find((app) => app.id === id)?.name ?? id;

/** Whether a channel's preview prints the title itself; a heading over it would say it twice. */
const showsTitle = (channel: string, comment = false) =>
  previewShowsTitle(platformOf(channel), comment);

type PostBodyProps = {
  channel: string;
  title: string;
  body: string;
  identity: MarketingIdentity;
  /** The site icon on the app's own origin, for a page's host; undefined without one. */
  iconFor: (url: string | undefined) => string | undefined;
  rule?: string | undefined;
  estimateCents?: number | undefined;
  /** Icons for linked pages beyond the owner's site: a publish card names their hosts. */
  linkIcons?: boolean;
  /** A comment or reply on a thread (`isComment`), not a new post. */
  comment?: boolean;
};

/** A post as its network shows it, from the conversation's brand; its text alone where no network fits. */
function PostBody(props: PostBodyProps) {
  const brand = () =>
    postBrand({ product: props.identity.product, siteUrl: props.identity.siteUrl });
  return (
    <Show
      when={platformOf(props.channel)}
      fallback={<p class="marketing-draft-body">{props.body}</p>}
    >
      {(platform) => (
        <PostPreview
          platform={platform()}
          title={props.title}
          body={props.body}
          brand={brand()}
          pitch={props.identity.pitch}
          iconSrc={props.iconFor(props.identity.siteUrl)}
          siteUrl={props.identity.siteUrl}
          rule={props.rule}
          channel={props.channel}
          estimateCents={props.estimateCents}
          linkIconSrc={props.linkIcons ? (url) => props.iconFor(url) : undefined}
          comment={props.comment}
        />
      )}
    </Show>
  );
}

/** A fix's before and after in full, to copy: title and meta as text with their lengths, the rest as code. */
function FixValues(props: { fix: MarketingFix }) {
  const text = () => props.fix.kind === "title" || props.fix.kind === "meta";
  const length = (value: string) => (text() ? ` · ${charCount(value)} characters` : "");
  return (
    <dl class="marketing-diff" data-code={text() ? undefined : ""}>
      <div>
        <dt>Before{length(props.fix.before)}</dt>
        <dd>
          <del>{props.fix.before}</del>
        </dd>
      </div>
      <div>
        <dt>After{length(props.fix.after)}</dt>
        <dd>
          <ins>{props.fix.after}</ins>
        </dd>
      </div>
    </dl>
  );
}

/** What a card preselects: a plan's channels and everything a publish or fixes card proposes. */
function initialSelection(card: MarketingCardContent): string[] {
  switch (card.type) {
    case "plan":
      return card.channels.map((channel) => channel.id);
    case "publish":
      return card.items.map((item) => item.id);
    case "fixes":
      return card.fixes.map((fix) => fix.id);
    default:
      return [];
  }
}

/**
 * A durable review snapshot: one line in the conversation, the document in the
 * review pane, and a bar on the composer while it waits on the owner. Working
 * drafts stay local until the owner submits them.
 */
export function MarketingCard(props: MarketingCardProps) {
  const review = useMarketingReview();
  const reviewId = `${props.block.id}:${props.block.version}`;
  /** An autopilot CMO's plan with browser channels starts out publishing and replying; the owner can untick. */
  const autopilotBrowser = () =>
    review?.identity().setupIntent === "autopilot" &&
    props.block.card.type === "plan" &&
    cmoBrowserChannels(props.block.card.channels).length > 0;
  const initialState = () => ({
    selected: createSignal<string[]>(initialSelection(props.block.card)),
    edits: createSignal<Record<string, string>>({}),
    editing: createSignal<string>(),
    activeDraft: createSignal<string>(),
    revising: createSignal(false),
    note: createSignal(""),
    workMode: createSignal<"once" | "recurring">(
      review?.identity().setupIntent ? "recurring" : "once",
    ),
    executionMode: createSignal<"review" | "publish_and_reply">(
      autopilotBrowser() ? "publish_and_reply" : "review",
    ),
    /** The owner's destination per publish item: an id, or null for handoff; absent keeps the card's. */
    picks: createSignal<Record<string, string | null>>({}),
    /** The publish item whose destination gets a standing grant. */
    grant: createSignal<string>(),
    /** Each page's search preview side in a fixes document, After unless the owner picked Now. */
    sides: createSignal<Record<string, SerpSide>>({}),
    /** The fixes document's one Desktop / Mobile choice. */
    serpMode: createSignal<SerpMode>("desktop"),
    phase: createSignal<"idle" | "sending" | "sent" | "retry">("idle"),
    pending: createSignal<{ answer: MarketingAnswer; nonce: string }>(),
  });
  const local = review?.retain(reviewId, initialState) ?? initialState();
  const [selected, setSelected] = local.selected;
  const [edits, setEdits] = local.edits;
  const [editing, setEditing] = local.editing;
  const [activeDraft, setActiveDraft] = local.activeDraft;
  const [revising, setRevising] = local.revising;
  const [note, setNote] = local.note;
  const [workMode, setWorkMode] = local.workMode;
  const [executionMode, setExecutionMode] = local.executionMode;
  const chosenExecutionMode = () =>
    props.block.response ? (props.block.response.executionMode ?? "review") : executionMode();
  const chosenWorkMode = () =>
    props.block.response?.workMode ?? (props.block.response ? "recurring" : workMode());
  const [picks, setPicks] = local.picks;
  const [grant, setGrant] = local.grant;
  const [sides, setSides] = local.sides;
  const [serpMode, setSerpMode] = local.serpMode;
  const [phase, setPhase] = local.phase;
  const [pending, setPending] = local.pending;
  onCleanup(() => review?.close(reviewId));
  /** A server-saved internal artifact continues without an owner approval. */
  const decided = () => props.block.auto !== undefined;
  createEffect(
    on(
      () => props.entering && props.block.auto?.workMode === "recurring",
      (arrived) => {
        const botId = review?.cmoId() ?? review?.botId();
        if (arrived && botId) review?.refreshWorkCounts?.(botId);
      },
    ),
  );
  const state = (): QuestionState => (decided() ? "answered" : props.state);
  const card = () => props.block.response?.snapshot ?? props.block.card;
  const open = () => state() === "open" && !props.block.response;
  const locked = () => !open() || props.disabled === true || phase() !== "idle";
  const brief = createMemo(() => {
    const value = card();
    return value.type === "brief" ? value : null;
  });
  const plan = createMemo(() => {
    const value = card();
    return value.type === "plan" ? value : null;
  });
  const drafts = createMemo(() => {
    const value = card();
    return value.type === "drafts" ? value : null;
  });
  const results = createMemo(() => {
    const value = card();
    return value.type === "results" ? value : null;
  });
  const publish = createMemo(() => {
    const value = card();
    return value.type === "publish" ? value : null;
  });
  const fixes = createMemo(() => {
    const value = card();
    return value.type === "fixes" ? value : null;
  });
  const currentDraft = createMemo(
    () => drafts()?.drafts.find((draft) => draft.id === activeDraft()) ?? drafts()?.drafts[0],
  );
  const planCadence = () => {
    const skills = new Set((props.block.response?.selectedIds ?? selected()).map(channelSkill));
    const slots = CMO_SLOTS.filter((slot) =>
      slot.browserExecution
        ? chosenExecutionMode() === "publish_and_reply" && browserChannels().length > 0
        : slot.id === "measure" || slot.skills.some((skill) => skills.has(skill)),
    );
    return slots
      .map((slot) => `${slot.name}: ${slot.days.length === 7 ? "daily" : "Tue, Thu, Sat"}`)
      .join(" · ");
  };
  const browserChannels = () =>
    cmoBrowserChannels(
      (plan()?.channels ?? []).filter((channel) =>
        (props.block.response?.selectedIds ?? selected()).includes(channel.id),
      ),
    );
  /**
   * Where to sign in before the first Growth run: a confirmed publish-and-reply
   * plan's browser channels, each opening its private sign-in on the bot's
   * computer. Outside the fieldset, which a confirmed plan disables.
   */
  const signIn = (labelId: string) => (
    <Show
      when={
        props.onConnectApp &&
        props.block.response &&
        chosenExecutionMode() === "publish_and_reply" &&
        browserChannels().length > 0
      }
    >
      <div class="marketing-sign-in">
        <span id={labelId}>Sign in on the bot’s computer</span>
        <For each={browserChannels()}>
          {(channel) => (
            <button
              type="button"
              class="btn quiet"
              aria-describedby={labelId}
              onClick={() => props.onConnectApp?.(channel)}
            >
              {appName(channel)}
            </button>
          )}
        </For>
        <p>Each opens a private sign-in. Choose Done when you’re in.</p>
      </div>
    </Show>
  );
  const modeChoice = () => {
    const name = createUniqueId();
    return (
      <>
        <fieldset class="marketing-work-mode" disabled={locked()}>
          <legend>Work mode</legend>
          <div>
            <label>
              <input
                type="radio"
                name={name}
                checked={chosenWorkMode() === "once"}
                onChange={() => setWorkMode("once")}
              />
              Run once
            </label>
            <label>
              <input
                type="radio"
                name={name}
                checked={chosenWorkMode() === "recurring"}
                onChange={() => setWorkMode("recurring")}
              />
              Keep working
            </label>
          </div>
          <Show
            when={
              chosenWorkMode() === "recurring" &&
              browserChannels().length > 0 &&
              (!locked() || chosenExecutionMode() === "publish_and_reply")
            }
          >
            <label>
              <input
                type="checkbox"
                checked={chosenExecutionMode() === "publish_and_reply"}
                onChange={(event) =>
                  setExecutionMode(event.currentTarget.checked ? "publish_and_reply" : "review")
                }
              />
              Publish and reply
            </label>
            <Show when={chosenExecutionMode() === "publish_and_reply"}>
              <p>
                Runs the campaign on {browserChannels().join(", ")} using your signed-in accounts.
                No approval for each post or reply. No paid spend.
              </p>
            </Show>
          </Show>
          <p>
            {chosenWorkMode() === "recurring"
              ? planCadence()
              : "No new recurring work. Existing schedules stay as they are."}
          </p>
          <p>
            {chosenWorkMode() === "recurring"
              ? chosenExecutionMode() === "publish_and_reply" && browserChannels().length > 0
                ? "Use plan starts daily Growth and Follow-up. You can pause work at any time."
                : "Use plan sets recurring preparation. Paused work stays paused. Publishing still needs your permission."
              : "Publishing still needs your permission."}
          </p>
        </fieldset>
        {signIn(`${name}-sign-in`)}
      </>
    );
  };
  const status = () => {
    const response = props.block.response;
    if (response?.action === "revise") return "Changes requested";
    if (response?.action === "approve") return `${response.selectedIds?.length ?? 0} approved`;
    if (response?.action === "authorize") return `${response.selectedIds?.length ?? 0} authorized`;
    if (response?.action === "apply") return `${response.selectedIds?.length ?? 0} applied`;
    if (response?.action === "experiment") return "Experiment selected";
    if (response) return "Confirmed";
    if (decided()) return "Saved by autopilot";
    if (phase() === "sent") return "Sent";
    return state() === "passed" ? "Earlier snapshot" : TRAY_STATUS.review;
  };

  const toggle = (id: string) => {
    if (locked()) return;
    setSelected((values) =>
      values.includes(id) ? values.filter((value) => value !== id) : [...values, id],
    );
  };
  const body = (id: string, original: string) => {
    if (props.block.response || decided()) return original;
    if (state() === "passed")
      return pending()?.answer.edits?.find((edit) => edit.id === id)?.body ?? original;
    return edits()[id] ?? original;
  };
  /** The entries whose copy the owner may change: drafts, or publish items. */
  const editable = () => drafts()?.drafts ?? publish()?.items ?? [];
  const changedBodies = () =>
    editable().flatMap((entry) => {
      const changed = edits()[entry.id];
      return changed !== undefined && changed !== entry.body
        ? [{ id: entry.id, body: changed }]
        : [];
    });
  const canApprove = () =>
    selected().length > 0 &&
    editable()
      .filter((entry) => selected().includes(entry.id))
      .every((entry) => body(entry.id, entry.body).trim());
  // Connected destinations are read only once the publish pane shows them; null until known.
  const destinations = () => review?.destinations() ?? null;
  const optionsFor = (item: MarketingPublishItem) =>
    destinationsFor(destinations() ?? [], item.channel);
  /** Where the card itself sends an item: its proposal, which only an "api" item carries. */
  const proposed = (item: MarketingPublishItem): string | null =>
    item.path === "api" ? (item.destinationId ?? null) : null;
  /** The bot may work this item from its browser: the owner's own site or CMS, never a social post. */
  const ownBrowser = (item: MarketingPublishItem) =>
    item.path === "browser" && !isOwnerPostedChannel(item.channel);
  /**
   * Where an item goes now: the owner's pick, else the card's proposal while
   * it is connected. With the connections not known yet, the card's word
   * stands: the server checks the connection itself and hands off without one.
   */
  const placed = (item: MarketingPublishItem): string | null => {
    const pick = picks()[item.id];
    if (pick !== undefined) return pick;
    const proposal = proposed(item);
    if (!proposal || destinations() === null) return proposal;
    return optionsFor(item).some((entry) => entry.id === proposal) ? proposal : null;
  };
  /** A pick makes the path "api"; a proposal nobody can carry falls back to the owner's hands. */
  const pathOf = (item: MarketingPublishItem) =>
    !open()
      ? item.path === "browser" && !ownBrowser(item)
        ? "handoff"
        : item.path
      : picks()[item.id] === null
        ? "handoff"
        : placed(item)
          ? "api"
          : item.path === "api" || (item.path === "browser" && !ownBrowser(item))
            ? "handoff"
            : item.path;
  /**
   * Picks travel wherever the pane's choice differs from the card's, the
   * owner's own or the fallback to their hands alike: what was shown as
   * authorized is what gets authorized, never a proposal the pane could not see.
   */
  const picked = () =>
    (publish()?.items ?? []).flatMap((item) => {
      if (!selected().includes(item.id)) return [];
      const destinationId = placed(item);
      return destinationId === proposed(item) && pathOf(item) === item.path
        ? []
        : [{ id: item.id, destinationId }];
    });
  const grantRequest = (): StandingGrantRequest | undefined => {
    const item = publish()?.items.find((entry) => entry.id === grant());
    if (!item || !selected().includes(item.id)) return undefined;
    const destinationId = placed(item);
    const scope = grantScopeFor(item.channel);
    return destinationId && scope
      ? { scope, destinationId, days: GRANT_DAYS, cap: GRANT_CAP }
      : undefined;
  };
  const grantLabel = (scope: StandingGrantScope) =>
    `Let ${review?.botName() ?? "the bot"} ${grantVerb(scope)} here for ${GRANT_DAYS} days`;
  const send = async (attempt: { answer: MarketingAnswer; nonce: string }) => {
    setPending(attempt);
    setPhase("sending");
    try {
      const sent = await props.onRespond(attempt.answer, attempt.nonce);
      setPhase(sent ? "sent" : "idle");
      if (!sent) setPending(undefined);
    } catch {
      // Keep both payload and nonce: a lost response cannot approve different copy on retry.
      setPhase("retry");
    }
  };
  const submit = (action: MarketingAnswer["action"]) => {
    if (locked()) return;
    const picks = action === "approve" || action === "authorize";
    const changed = changedBodies().filter((entry) =>
      picks ? selected().includes(entry.id) : entry.body.trim().length > 0,
    );
    const answer: MarketingAnswer = {
      blockId: props.block.id,
      version: props.block.version,
      action,
      ...(picks || action === "apply" || (action === "confirm" && plan())
        ? { selectedIds: selected() }
        : {}),
      ...(changed.length ? { edits: changed } : {}),
      ...(action === "authorize" && picked().length ? { destinations: picked() } : {}),
      ...(action === "authorize" && grantRequest() ? { standingGrant: grantRequest() } : {}),
      ...(note().trim() ? { note: note().trim() } : {}),
      ...(action === "confirm" && plan()
        ? {
            timeZone: effectiveTimeZone(),
            workMode: workMode(),
            ...(workMode() === "recurring" &&
            executionMode() === "publish_and_reply" &&
            browserChannels().length > 0
              ? { executionMode: executionMode() }
              : {}),
          }
        : {}),
    };
    void send({ answer, nonce: crypto.randomUUID() });
  };
  const chosen = (id: string) =>
    props.block.response
      ? (props.block.response.selectedIds ?? []).includes(id)
      : selected().includes(id);
  const count = () => selected().length;
  const whenLabel = (iso: string | undefined) =>
    iso ? formatNextRun(new Date(iso), { timeZone: effectiveTimeZone(), now: new Date() }) : null;

  /** What the document is about: its summary on the row, its lead in the pane. */
  const summary = () => {
    const value = card();
    return value.type === "brief"
      ? value.product
      : value.type === "results"
        ? value.period
        : value.objective;
  };
  /** A short heading, as a Spaces page has: the brief's product, else the card's name. */
  const heading = () => {
    const value = card();
    return value.type === "brief" && Array.from(value.product.trim()).length <= HEADING_MAX_LENGTH
      ? value.product
      : MARKETING_TITLES[value.type];
  };
  /** The summary the heading does not already say, under it at body size. */
  const lead = () => (heading() === summary() ? null : summary());
  const savedDescription = () => {
    const value = card();
    return value.type === "brief" ? `${value.product} · ${value.promise}` : summary();
  };
  const savedContext = () => {
    const value = card();
    return value.type === "brief"
      ? `For ${value.audience}`
      : value.type === "plan"
        ? value.channels.map((channel) => channel.label).join(" · ")
        : "";
  };

  const answered = () => props.block.response !== undefined || decided();
  const ownIdentity = (): MarketingIdentity => review?.identity() ?? {};
  /**
   * The CMO's brand, asked for only while the conversation lacks a product or
   * a site: a task chat has neither, and must not preview as "Your brand".
   */
  const cmoFallback = () => {
    const cmo = review?.cmoId();
    const own = ownIdentity();
    return cmo && (!own.product?.trim() || !own.siteUrl) ? cmoBrand(cmo) : undefined;
  };
  const identity = (): MarketingIdentity => withCmoBrand(ownIdentity(), cmoFallback());
  /**
   * A page's site icon, served by the app's own origin under the bot that
   * names its host: the CMO for the site its brand lent, this bot otherwise.
   * None without a host.
   */
  const iconFor = (url: string | undefined) => {
    const lent = ownIdentity().siteUrl ? undefined : cmoFallback()?.siteUrl;
    const botId =
      lent && url && bareHost(url) === bareHost(lent) ? review?.cmoId() : review?.botId();
    return botId && url ? siteIconSrc(botId, url) : undefined;
  };
  /**
   * Pages from every fix the card offered: an applied card's snapshot keeps
   * only what went out, yet its results still show the rest as they stand.
   * A page with nothing in the snapshot is left out; its rows are the snapshot's.
   */
  const pages = createMemo(() => {
    const offered = props.block.card.type === "fixes" ? props.block.card.fixes : [];
    const shown = new Set(fixes()?.fixes.map((fix) => fix.id));
    return fixPages(offered).flatMap((page) => {
      const rows = page.fixes.filter((fix) => shown.has(fix.id));
      return rows.length ? [{ ...page, rows }] : [];
    });
  });
  /** One field of a page's result: its first fix's old value now, its last chosen fix's after. */
  const versionsOf = (page: FixPage, kind: "title" | "meta"): SerpVersions | undefined => {
    const touching = page.fixes.filter((fix) => fix.kind === kind);
    const first = touching[0];
    if (!first) return undefined;
    const applied = touching.findLast((fix) => chosen(fix.id));
    return { now: first.before, after: applied?.after ?? first.before };
  };
  /** An answered card shows what was applied; an open one the side the owner picked, After first. */
  const sideOf = (page: FixPage): SerpSide =>
    answered() ? "after" : (sides()[page.key] ?? "after");
  /** What a chosen schema fix adds under the page's result, on After only. */
  const richOf = (page: FixPage): SerpRichResult | null => {
    if (sideOf(page) !== "after") return null;
    for (const fix of page.fixes) {
      if (fix.kind !== "schema" || !chosen(fix.id)) continue;
      const rich = richResultOf(fix.after);
      if (rich) return rich;
    }
    return null;
  };
  /** The title's brand, else the brief's product on its own site; the preview's host rule after that. */
  const siteNameOf = (page: FixPage, title: SerpVersions | undefined) => {
    const host = bareHost(page.url);
    const fromTitle = brandOf(title?.after, hostOf(page.url));
    if (fromTitle) return fromTitle;
    const product = identity().product?.trim();
    return product &&
      Array.from(product).length <= SITE_NAME_MAX_LENGTH &&
      host &&
      host === bareHost(identity().siteUrl)
      ? product
      : undefined;
  };

  const document = () => (
    <div class="marketing-document" data-kind={card().type}>
      {/* Opens as a Spaces page does: a short heading, how it stands, then the body. */}
      <div class="marketing-document-head">
        <h3 class="marketing-document-title">{heading()}</h3>
        <p class="marketing-document-meta">
          <span>{status()}</span> · <span>Version {props.block.version}</span>
        </p>
        <Show when={fixes()}>
          <SerpModeSwitch mode={serpMode()} onModeChange={setSerpMode} />
        </Show>
      </div>
      <div class="marketing-review-content">
        <Show when={lead()}>
          {(text) => <p class="marketing-lead marketing-document-lead">{text()}</p>}
        </Show>
        <Show when={brief()}>
          {(value) => (
            <div class="marketing-card-content">
              <p class="marketing-lead">{value().promise}</p>
              <dl class="marketing-facts">
                <div>
                  <dt>Audience</dt>
                  <dd>{value().audience}</dd>
                </div>
                <div>
                  <dt>Voice</dt>
                  <dd>{value().voice}</dd>
                </div>
              </dl>
              <Show when={value().facts.length}>
                <details class="marketing-evidence">
                  <summary>
                    Claims & evidence <span>{value().facts.length}</span>
                  </summary>
                  <For each={value().facts}>
                    {(fact) => (
                      <div>
                        <p>{fact.claim}</p>
                        <small>{fact.evidence}</small>
                      </div>
                    )}
                  </For>
                </details>
              </Show>
              <Show when={value().constraints.length}>
                <div class="marketing-detail">
                  <h4>Constraints</h4>
                  <ul>
                    <For each={value().constraints}>{(item) => <li>{item}</li>}</For>
                  </ul>
                </div>
              </Show>
              <Show when={value().assumptions.length}>
                <div class="marketing-detail">
                  <h4>To validate</h4>
                  <ul>
                    <For each={value().assumptions}>{(item) => <li>{item}</li>}</For>
                  </ul>
                </div>
              </Show>
            </div>
          )}
        </Show>
        <Show when={plan()}>
          {(value) => (
            <div class="marketing-card-content">
              <fieldset class="marketing-channels" disabled={locked()}>
                <legend>Channels</legend>
                <For each={value().channels}>
                  {(channel) => (
                    <label class="marketing-channel">
                      <Show when={open()}>
                        <input
                          type="checkbox"
                          aria-label={channel.label}
                          checked={selected().includes(channel.id)}
                          onChange={() => toggle(channel.id)}
                        />
                      </Show>
                      <span>
                        <strong>{channel.label}</strong>
                        <span>{channel.deliverable}</span>
                        <small>{channel.rationale}</small>
                      </span>
                    </label>
                  )}
                </For>
              </fieldset>
              <dl class="marketing-facts">
                <div>
                  <dt>Success</dt>
                  <dd>{value().metric}</dd>
                </div>
                <div>
                  <dt>Budget</dt>
                  <dd>{value().budget}</dd>
                </div>
              </dl>
              <Show
                when={!decided()}
                fallback={
                  <Show when={props.block.auto?.workMode === "recurring"}>
                    <p class="marketing-lead">
                      Preparation follows your schedule settings. Publishing still needs permission.
                    </p>
                  </Show>
                }
              >
                {modeChoice()}
              </Show>
            </div>
          )}
        </Show>
        <Show when={drafts()}>
          {(value) => (
            <div class="marketing-card-content">
              <nav class="marketing-draft-tabs" aria-label="Drafts">
                <For each={value().drafts}>
                  {(draft) => (
                    <button
                      type="button"
                      aria-pressed={currentDraft()?.id === draft.id}
                      onClick={() => setActiveDraft(draft.id)}
                    >
                      {draft.channel}
                      <Show when={selected().includes(draft.id)}>
                        <span aria-hidden="true">✓</span>
                      </Show>
                    </button>
                  )}
                </For>
              </nav>
              <div class="marketing-drafts">
                <Show when={currentDraft()}>
                  {(draft) => (
                    <section class="marketing-draft" aria-label={`${draft().channel} draft`}>
                      <div class="marketing-draft-head">
                        <span class="marketing-channel-name">{draft().channel}</span>
                        <Show when={open()}>
                          <label class="marketing-select">
                            <input
                              type="checkbox"
                              aria-label={`Approve ${draft().title}`}
                              checked={selected().includes(draft().id)}
                              disabled={locked()}
                              onChange={() => toggle(draft().id)}
                            />
                            Approve
                          </label>
                        </Show>
                      </div>
                      <Show when={open()}>
                        <fieldset
                          class="spaces-mode marketing-document-mode"
                          aria-label="Draft view"
                        >
                          <button
                            type="button"
                            aria-pressed={editing() !== draft().id}
                            onClick={() => setEditing(undefined)}
                          >
                            Preview
                          </button>
                          <button
                            type="button"
                            aria-label="Edit draft"
                            aria-pressed={editing() === draft().id}
                            disabled={locked()}
                            onClick={() => setEditing(draft().id)}
                          >
                            Edit
                          </button>
                        </fieldset>
                      </Show>
                      <Show
                        when={(editing() === draft().id && open()) || !showsTitle(draft().channel)}
                      >
                        <h4>{draft().title}</h4>
                      </Show>
                      <Show
                        when={editing() === draft().id && open()}
                        fallback={
                          <PostBody
                            channel={draft().channel}
                            title={draft().title}
                            body={body(draft().id, draft().body)}
                            identity={identity()}
                            iconFor={iconFor}
                          />
                        }
                      >
                        <textarea
                          class="marketing-draft-editor"
                          ref={(element) =>
                            queueMicrotask(() => {
                              if (element.isConnected) element.focus({ preventScroll: true });
                            })
                          }
                          aria-label={`Edit ${draft().title}`}
                          rows={6}
                          maxlength={MARKETING_DRAFT_MAX_LENGTH}
                          value={body(draft().id, draft().body)}
                          disabled={locked()}
                          onInput={(event) =>
                            setEdits((current) => ({
                              ...current,
                              [draft().id]: event.currentTarget.value,
                            }))
                          }
                        />
                      </Show>
                      <Show when={draft().evidence}>
                        <details class="marketing-evidence">
                          <summary>Evidence</summary>
                          <small>{draft().evidence}</small>
                        </details>
                      </Show>
                    </section>
                  )}
                </Show>
              </div>
            </div>
          )}
        </Show>
        <Show when={publish()}>
          {(value) => (
            <div class="marketing-card-content">
              <ul class="marketing-items">
                <For each={value().items}>
                  {(item) => {
                    const previewing = () => !(editing() === item.id && open());
                    const platform = platformOf(item.channel);
                    const comment = isComment(item);
                    // X notes the cost under its preview; elsewhere the meta line says it.
                    const costShown = () => !(platform === "x" && previewing());
                    return (
                      <li>
                        <section
                          class="marketing-item"
                          aria-label={item.title}
                          data-chosen={chosen(item.id) || undefined}
                        >
                          <div class="marketing-item-head">
                            <ChannelGlyph channel={item.channel} />
                            <span class="marketing-channel-name">
                              {channelName(item.channel)} · {KIND_NAMES[item.kind]}
                            </span>
                            <span class="marketing-badge">{pathName(pathOf(item))}</span>
                            <Show when={open()}>
                              <label class="marketing-select">
                                <input
                                  type="checkbox"
                                  aria-label={`Authorize ${item.title}`}
                                  checked={selected().includes(item.id)}
                                  disabled={locked()}
                                  onChange={() => toggle(item.id)}
                                />
                                Authorize
                              </label>
                            </Show>
                          </div>
                          <Show when={!previewing() || !showsTitle(item.channel, comment)}>
                            <h4>{item.title}</h4>
                          </Show>
                          <Show when={open()}>
                            <fieldset
                              class="spaces-mode marketing-document-mode"
                              aria-label={`${item.title} view`}
                            >
                              <button
                                type="button"
                                aria-pressed={editing() !== item.id}
                                onClick={() => setEditing(undefined)}
                              >
                                Preview
                              </button>
                              <button
                                type="button"
                                aria-label="Edit copy"
                                aria-pressed={editing() === item.id}
                                disabled={locked()}
                                onClick={() => setEditing(item.id)}
                              >
                                Edit
                              </button>
                            </fieldset>
                          </Show>
                          <Show
                            when={!previewing()}
                            fallback={
                              <PostBody
                                channel={item.channel}
                                title={item.title}
                                body={body(item.id, item.body)}
                                identity={identity()}
                                iconFor={iconFor}
                                rule={item.rule}
                                estimateCents={item.estimateCents}
                                linkIcons
                                comment={comment}
                              />
                            }
                          >
                            <textarea
                              class="marketing-draft-editor"
                              ref={(element) =>
                                queueMicrotask(() => {
                                  if (element.isConnected) element.focus({ preventScroll: true });
                                })
                              }
                              aria-label={`Edit ${item.title}`}
                              rows={6}
                              maxlength={MARKETING_ITEM_BODY_MAX_LENGTH}
                              value={body(item.id, item.body)}
                              disabled={locked()}
                              onInput={(event) =>
                                setEdits((current) => ({
                                  ...current,
                                  [item.id]: event.currentTarget.value,
                                }))
                              }
                            />
                          </Show>
                          {/* Reddit's preview quotes the rule under the post. */}
                          <Show
                            when={platform === "reddit" && previewing() ? undefined : item.rule}
                          >
                            {(rule) => (
                              <p class="marketing-item-rule">
                                <span class="marketing-item-rule-label">Rule</span> {rule()}
                              </p>
                            )}
                          </Show>
                          <Show when={open() && (optionsFor(item).length > 0 || ownBrowser(item))}>
                            <div class="marketing-item-destination">
                              <label class="marketing-destination-pick">
                                <span>Send to</span>
                                <select
                                  aria-label={`Destination for ${item.title}`}
                                  disabled={locked()}
                                  value={
                                    pathOf(item) === "browser"
                                      ? BROWSER_DESTINATION
                                      : (placed(item) ?? "")
                                  }
                                  onChange={(event) => {
                                    const value = event.currentTarget.value;
                                    setPicks((current) => {
                                      const next = { ...current };
                                      if (value === BROWSER_DESTINATION) delete next[item.id];
                                      else next[item.id] = value || null;
                                      return next;
                                    });
                                  }}
                                >
                                  <Show when={ownBrowser(item)}>
                                    <option value={BROWSER_DESTINATION}>Bot’s browser</option>
                                  </Show>
                                  <option value="">You post it</option>
                                  <For each={optionsFor(item)}>
                                    {(destination) => (
                                      <option value={destination.id}>
                                        {destination.name} ·{" "}
                                        {connectionProviderLabel(destination.provider)}
                                      </option>
                                    )}
                                  </For>
                                </select>
                              </label>
                              <Show when={placed(item) ? grantScopeFor(item.channel) : null}>
                                {(scope) => (
                                  <label class="marketing-select marketing-grant">
                                    <input
                                      type="checkbox"
                                      aria-label={grantLabel(scope())}
                                      checked={grant() === item.id}
                                      disabled={locked()}
                                      onChange={(event) =>
                                        setGrant(event.currentTarget.checked ? item.id : undefined)
                                      }
                                    />
                                    {grantLabel(scope())}
                                  </label>
                                )}
                              </Show>
                            </div>
                          </Show>
                          <Show when={open() && pathOf(item) === "browser"}>
                            <p class="marketing-item-meta">
                              Publish this to {channelName(item.channel)} from the bot’s browser.
                            </p>
                          </Show>
                          <Show
                            when={
                              item.scheduledFor ||
                              (costShown() && item.estimateCents !== undefined) ||
                              (!open() && item.destinationId)
                            }
                          >
                            <p class="marketing-item-meta">
                              <Show when={!open() ? item.destinationId : undefined}>
                                {(id) => (
                                  <span>To {destinationName(destinations() ?? [], id())}</span>
                                )}
                              </Show>
                              <Show when={whenLabel(item.scheduledFor)}>
                                {(when) => <span>{when()}</span>}
                              </Show>
                              <Show when={costShown() ? formatCents(item.estimateCents) : null}>
                                {(cost) => <span>About {cost()}</span>}
                              </Show>
                            </p>
                          </Show>
                        </section>
                      </li>
                    );
                  }}
                </For>
              </ul>
            </div>
          )}
        </Show>
        <Show when={fixes()}>
          {/* Page by page: the page as a results page would list it, then its fixes. */}
          <div class="marketing-card-content marketing-fix-pages">
            <For each={pages()}>
              {(page) => {
                const title = () => versionsOf(page, "title");
                const description = () => versionsOf(page, "meta");
                const side = () => sideOf(page);
                const headingId = createUniqueId();
                return (
                  <section class="marketing-fix-page" aria-labelledby={headingId}>
                    <h4 class="marketing-fix-page-title" id={headingId}>
                      <Show
                        when={httpHref(page.url)}
                        fallback={<span class="marketing-fix-url">{page.url}</span>}
                      >
                        {(href) => (
                          <a
                            class="marketing-fix-url"
                            href={href()}
                            target="_blank"
                            rel="noreferrer"
                          >
                            {pageLabel(page.url)}
                          </a>
                        )}
                      </Show>
                    </h4>
                    <SerpPreview
                      url={page.url}
                      siteName={siteNameOf(page, title())}
                      title={title()}
                      description={description()}
                      side={side()}
                      onSideChange={
                        answered()
                          ? undefined
                          : (next) => setSides((current) => ({ ...current, [page.key]: next }))
                      }
                      mode={serpMode()}
                      rich={richOf(page)}
                      iconSrc={iconFor(page.url)}
                    />
                    <SerpMeters title={title()?.[side()]} description={description()?.[side()]} />
                    <ul class="marketing-fixes">
                      <For each={page.rows}>
                        {(fix) => (
                          <li
                            class="marketing-fix"
                            data-kind={fix.kind}
                            data-chosen={chosen(fix.id) || undefined}
                          >
                            <div class="marketing-item-head">
                              <Show when={open()}>
                                <input
                                  type="checkbox"
                                  aria-label={`Apply ${FIX_KIND_NAMES[fix.kind]} on ${fix.url}`}
                                  checked={selected().includes(fix.id)}
                                  disabled={locked()}
                                  onChange={() => toggle(fix.id)}
                                />
                              </Show>
                              <span class="marketing-fix-kind">{FIX_KIND_NAMES[fix.kind]}</span>
                              <span class="marketing-badge">{FIX_PATH_NAMES[fix.path]}</span>
                            </div>
                            <p class="marketing-fix-why">{fix.why}</p>
                            {/* The preview shows a title or description; its text waits behind a disclosure, to copy. */}
                            <Show
                              when={fix.kind === "title" || fix.kind === "meta"}
                              fallback={<FixValues fix={fix} />}
                            >
                              <details class="marketing-fix-text">
                                <summary>
                                  <svg viewBox="0 0 20 20" aria-hidden="true">
                                    <path d="m8 5.5 4.5 4.5L8 14.5" />
                                  </svg>
                                  Show text
                                </summary>
                                <FixValues fix={fix} />
                              </details>
                            </Show>
                          </li>
                        )}
                      </For>
                    </ul>
                  </section>
                );
              }}
            </For>
          </div>
        </Show>
        <Show when={results()}>
          {(value) => (
            <div class="marketing-card-content">
              <p class="marketing-result-source">{value().source}</p>
              <dl class="marketing-metrics">
                <For each={value().metrics}>
                  {(metric) => (
                    <div>
                      <dt>{metric.label}</dt>
                      <dd>{metric.value}</dd>
                      <Show when={metric.baseline}>
                        <small>Baseline {metric.baseline}</small>
                      </Show>
                    </div>
                  )}
                </For>
              </dl>
              <p class="marketing-lead">{value().learning}</p>
              <div class="marketing-next">
                <h4>Next experiment</h4>
                <p>{value().nextExperiment}</p>
              </div>
            </div>
          )}
        </Show>
        <Show when={props.block.response?.standingGrant}>
          {(granted) => (
            <p class="marketing-owner-note">
              Standing grant: {grantVerb(granted().scope)} at{" "}
              {destinationName(destinations() ?? [], granted().destinationId)} for {granted().days}{" "}
              days, up to {granted().cap} a day.
            </p>
          )}
        </Show>
        <Show when={props.block.response?.note}>
          {(feedback) => <p class="marketing-owner-note">Your note: {feedback()}</p>}
        </Show>
      </div>
      <Show when={review?.openPage && props.block.auto?.page}>
        {(page) => (
          <footer class="marketing-review-actions">
            <button
              type="button"
              class="btn quiet"
              onClick={() => {
                const saved = page();
                review?.close(reviewId);
                review?.openPage?.(saved.spaceId, saved.pageId);
              }}
            >
              Open in Spaces
            </button>
          </footer>
        )}
      </Show>
      <Show when={open() || (phase() === "retry" && !props.block.response && !decided())}>
        <footer class="marketing-review-actions">
          <Show when={phase() === "retry"}>
            <p role="alert">Couldn’t confirm the response.</p>
            <button
              type="button"
              class="btn quiet"
              onClick={() => {
                const attempt = pending();
                if (attempt) void send(attempt);
              }}
            >
              Retry response
            </button>
          </Show>
          <Show when={phase() !== "retry"}>
            <Show when={revising()}>
              <label class="marketing-feedback">
                What should change?
                <textarea
                  rows={3}
                  maxlength={MARKETING_NOTE_MAX_LENGTH}
                  value={note()}
                  disabled={locked()}
                  onInput={(event) => setNote(event.currentTarget.value)}
                />
              </label>
            </Show>
            <div class="marketing-action-row">
              <Show
                when={!revising()}
                fallback={
                  <>
                    <button
                      type="button"
                      class="btn"
                      disabled={locked() || !note().trim()}
                      onClick={() => submit("revise")}
                    >
                      Send changes
                    </button>
                    <button
                      type="button"
                      class="text-btn"
                      disabled={locked()}
                      onClick={() => setRevising(false)}
                    >
                      Cancel
                    </button>
                  </>
                }
              >
                <Show when={brief()}>
                  <button
                    type="button"
                    class="btn"
                    disabled={locked()}
                    onClick={() => submit("confirm")}
                  >
                    Use brief
                  </button>
                </Show>
                <Show when={plan()}>
                  <button
                    type="button"
                    class="btn"
                    disabled={locked() || !canApprove()}
                    onClick={() => submit("confirm")}
                  >
                    Use plan
                  </button>
                </Show>
                <Show when={drafts()}>
                  <button
                    type="button"
                    class="btn"
                    disabled={locked() || !canApprove()}
                    onClick={() => submit("approve")}
                  >
                    Approve {count() || "selected"} {count() === 1 ? "draft" : "drafts"}
                  </button>
                </Show>
                <Show when={publish()}>
                  <button
                    type="button"
                    class="btn"
                    disabled={locked() || !canApprove()}
                    onClick={() => submit("authorize")}
                  >
                    {acceptLabel("Authorize")}
                  </button>
                </Show>
                <Show when={fixes()}>
                  <button
                    type="button"
                    class="btn"
                    disabled={locked() || !canApprove()}
                    onClick={() => submit("apply")}
                  >
                    {acceptLabel("Apply")}
                  </button>
                </Show>
                <Show when={results()}>
                  <button
                    type="button"
                    class="btn"
                    disabled={locked()}
                    onClick={() => submit("experiment")}
                  >
                    Select experiment
                  </button>
                </Show>
                <button
                  type="button"
                  class="text-btn"
                  disabled={locked()}
                  onClick={() => setRevising(true)}
                >
                  Request changes
                </button>
              </Show>
              <Show when={phase() === "sending"}>
                <span role="status">Sending…</span>
              </Show>
            </div>
          </Show>
        </footer>
      </Show>
    </div>
  );

  /** "Authorize 3", or the bare verb while nothing is selected. */
  function acceptLabel(verb: "Authorize" | "Apply"): string {
    return count() ? `${verb} ${count()}` : verb;
  }
  const openReview = (trigger: HTMLElement) => {
    if (review?.activeId() === reviewId) {
      review.close(reviewId);
      return;
    }
    review?.open({
      id: reviewId,
      title: MARKETING_TITLES[card().type],
      content: document,
      trigger,
    });
  };
  // The pane's own decision, offered on the composer when it needs no choices.
  // Drafts do: the owner picks which ones to approve. A publish or fixes card
  // proposes everything selected, so the bar authorizes what the pane shows.
  const accept = (): MarketingTrayItem["accept"] => {
    if (brief()) return { label: "Use brief", disabled: locked(), run: () => submit("confirm") };
    if (plan())
      return {
        label: "Use plan",
        disabled: locked() || !canApprove(),
        run: () => submit("confirm"),
      };
    if (publish())
      return {
        label: acceptLabel("Authorize"),
        disabled: locked() || !canApprove(),
        run: () => submit("authorize"),
      };
    if (fixes())
      return {
        label: acceptLabel("Apply"),
        disabled: locked() || !canApprove(),
        run: () => submit("apply"),
      };
    if (results())
      return {
        label: "Select experiment",
        disabled: locked(),
        run: () => submit("experiment"),
      };
    return undefined;
  };
  const trayItem = createMemo((): MarketingTrayItem | undefined => {
    if (props.block.response || decided()) return undefined;
    const current = phase();
    const status =
      current === "retry"
        ? "retry"
        : current === "sending"
          ? "sending"
          : current === "idle" && state() === "open"
            ? "review"
            : undefined;
    if (!status) return undefined;
    return {
      id: reviewId,
      type: card().type,
      title: MARKETING_TITLES[card().type],
      version: props.block.version,
      status,
      entering: props.entering === true,
      open: openReview,
      retry: () => {
        const attempt = pending();
        if (attempt) void send(attempt);
      },
      accept: accept(),
    };
  });
  review?.offer(reviewId, trayItem);
  onCleanup(() => review?.withdraw(reviewId, trayItem));
  // The workflow's result links open this document whatever its state.
  const unregisterOpener = review?.registerOpener(props.block.id, openReview);
  onCleanup(() => unregisterOpener?.());

  return (
    <Show when={decided() ? null : plan()} fallback={documentRow()}>
      {(value) => (
        // A plan reads as its steps: the owner picks channels right here, the
        // pane holds the rationale, and the bar on the composer confirms.
        <section class="marketing-plan" data-state={state()} aria-label={MARKETING_TITLES.plan}>
          <button
            type="button"
            class="marketing-plan-head"
            aria-label={`${MARKETING_TITLES.plan} v${props.block.version}: ${status()}`}
            aria-expanded={review?.activeId() === reviewId}
            onClick={(event) => openReview(event.currentTarget)}
          >
            <MarketingGlyph type="plan" />
            <span class="marketing-row-title">{MARKETING_TITLES.plan}</span>
            <span class="marketing-row-version">v{props.block.version}</span>
            <span class="marketing-plan-status">{status()}</span>
            <svg class="marketing-row-arrow" viewBox="0 0 20 20" aria-hidden="true">
              <path d="M7 13 13 7M8 7h5v5" />
            </svg>
          </button>
          <p class="marketing-plan-objective">{value().objective}</p>
          <ul class="marketing-plan-steps">
            <For each={value().channels}>
              {(channel) => (
                <li>
                  <label>
                    <input
                      type="checkbox"
                      aria-label={channel.label}
                      checked={chosen(channel.id)}
                      disabled={locked()}
                      onChange={() => toggle(channel.id)}
                    />
                    <span>
                      <strong>{channel.label}</strong>
                      <span>{channel.deliverable}</span>
                    </span>
                  </label>
                </li>
              )}
            </For>
          </ul>
          <p class="marketing-plan-meta">
            <span>Success</span> {value().metric}
            <span aria-hidden="true"> · </span>
            <span>Budget</span> {value().budget}
          </p>
          {modeChoice()}
        </section>
      )}
    </Show>
  );

  function documentRow() {
    return (
      <button
        type="button"
        class="marketing-row"
        data-state={state()}
        data-saved={decided() || undefined}
        aria-label={`${MARKETING_TITLES[card().type]} v${props.block.version}: ${summary()}`}
        aria-expanded={review?.activeId() === reviewId}
        onClick={(event) => openReview(event.currentTarget)}
      >
        <Show
          when={decided()}
          fallback={
            <>
              <MarketingGlyph type={card().type} />
              <span class="marketing-row-title">{MARKETING_TITLES[card().type]}</span>
              <span class="marketing-row-version">v{props.block.version}</span>
              <span class="marketing-row-summary">{summary()}</span>
            </>
          }
        >
          <span class="marketing-row-icon" aria-hidden="true">
            <MarketingGlyph type={card().type} />
          </span>
          <span class="marketing-row-document">
            <span class="marketing-row-heading">
              <span class="marketing-row-title">{MARKETING_TITLES[card().type]}</span>
              <span class="marketing-row-version">Saved</span>
            </span>
            <span class="marketing-row-description">{savedDescription()}</span>
            <span class="marketing-row-context">{savedContext()}</span>
          </span>
        </Show>
        <svg class="marketing-row-arrow" viewBox="0 0 20 20" aria-hidden="true">
          <path d="M7 13 13 7M8 7h5v5" />
        </svg>
      </button>
    );
  }
}
