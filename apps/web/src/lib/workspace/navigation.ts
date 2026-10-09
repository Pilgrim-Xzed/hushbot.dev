import type { Accessor, Setter } from "solid-js";
import { batch, createEffect, createSignal } from "solid-js";
import type { WorkspaceArea } from "../../WorkspaceRail";
import type { DeepLink } from "../deep-link";
import { clearDeepLink, parseDeepLink } from "../deep-link";
import { createEventListener } from "../solid";
import type { StageView } from "../types";

/** A link from the desktop pet: its bot is selected, then its view applies after the switch. */
export type Intent = DeepLink & { phase: "select" | "apply" };

export type IntentStep =
  /** The list is not in yet; the link waits for it. */
  | { kind: "wait" }
  /** Nothing to select, or a bot this account does not own: the link is spent. */
  | { kind: "clear" }
  | { kind: "select"; botId: string };

/** What the select phase does now, if anything. */
export function intentStep(
  intent: Intent | null,
  listed: boolean,
  has: (botId: string) => boolean,
): IntentStep | null {
  if (intent?.phase !== "select") return null;
  if (intent.botId === undefined) return { kind: "clear" };
  if (!listed) return { kind: "wait" };
  if (!has(intent.botId)) return { kind: "clear" };
  return { kind: "select", botId: intent.botId };
}

/**
 * The deep link in a fragment, if any. An invitation fragment belongs to the
 * app's routing and is left alone; any other fragment is consumed, so the
 * same link fired again still lands.
 */
export function takeDeepLink(hash: string): { link: DeepLink | null; clear: boolean } {
  if (new URLSearchParams(hash.slice(1)).has("invite")) return { link: null, clear: false };
  return { link: parseDeepLink(hash), clear: hash !== "" };
}

/** A view belongs to the bot it was chosen for; another bot starts on Chat. */
export type ChosenView = { botId: string; stageView: StageView };

export function stageViewFor(views: ChosenView | null, selectedId: string | undefined): StageView {
  return views !== null && views.botId === selectedId ? views.stageView : "chat";
}

export type NavigationOptions = {
  initialArea?: WorkspaceArea;
  initialCreating?: boolean;
  /** Open the bot prepared during setup once it appears in the saved list. */
  initialBotId?: string;
  /** Only bots in this account's own list are ever selected. */
  hasBot: (botId: string) => boolean;
  /** A link is about to select its bot: close whatever covers the workspace. */
  onSelectIntent?: () => void;
};

export type Navigation = {
  area: Accessor<WorkspaceArea>;
  setArea: Setter<WorkspaceArea>;
  selectedId: Accessor<string | undefined>;
  setSelectedId: Setter<string | undefined>;
  creating: Accessor<boolean>;
  setCreating: Setter<boolean>;
  views: Accessor<ChosenView | null>;
  setViews: Setter<ChosenView | null>;
  stageView: Accessor<StageView>;
  navigationOpen: Accessor<boolean>;
  setNavigationOpen: Setter<boolean>;
  /** The first `bots.list` answered. */
  listed: Accessor<boolean>;
  setListed: Setter<boolean>;
  intent: Accessor<Intent | null>;
  setIntent: Setter<Intent | null>;
  /** The bot the first list should open: setup's bot, else the latest link's. */
  preferredBotId: () => string | undefined;
};

/**
 * The workspace's second-level view model: which area, which bot, which of
 * its views, plus the deep links the desktop pet sends through the fragment.
 */
export function createNavigation(options: NavigationOptions): Navigation {
  const [area, setArea] = createSignal<WorkspaceArea>(options.initialArea ?? "bots");
  const [selectedId, setSelectedId] = createSignal<string | undefined>(undefined);
  const [creating, setCreating] = createSignal(options.initialCreating ?? false);
  const [views, setViews] = createSignal<ChosenView | null>(null);
  const [navigationOpen, setNavigationOpen] = createSignal(false);
  const [listed, setListed] = createSignal(false);
  const [intent, setIntent] = createSignal<Intent | null>(null);
  // The linked bot, readable by the first list load so it wins over the first bot.
  let linkedBotId: string | undefined;

  // The link is read once and cleared, so the same link fired again still lands.
  const take = () => {
    const { link, clear } = takeDeepLink(window.location.hash);
    if (clear) clearDeepLink();
    if (!link) return;
    linkedBotId = link.botId;
    setIntent({ ...link, phase: "select" });
  };
  take();
  createEventListener(window, "hashchange", take);

  createEffect(() => {
    const current = intent();
    const step = intentStep(current, listed(), options.hasBot);
    if (!step || step.kind === "wait") return;
    if (step.kind === "clear") {
      setIntent(null);
      return;
    }
    batch(() => {
      options.onSelectIntent?.();
      setCreating(false);
      setNavigationOpen(false);
      setSelectedId(step.botId);
      setIntent(current ? { ...current, phase: "apply" } : null);
    });
  });

  return {
    area,
    setArea,
    selectedId,
    setSelectedId,
    creating,
    setCreating,
    views,
    setViews,
    stageView: () => stageViewFor(views(), selectedId()),
    navigationOpen,
    setNavigationOpen,
    listed,
    setListed,
    intent,
    setIntent,
    preferredBotId: () => options.initialBotId ?? linkedBotId,
  };
}
