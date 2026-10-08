/**
 * What the desktop pet asks the main window to show, carried in the URL
 * fragment (`#view=call&bot=<id>`) so it never reaches a server. Bot ids are
 * opaque; Home acts only on ids in its own list.
 */
export type DeepLinkView = "chat" | "call";
export type DeepLink = { view: DeepLinkView; botId?: string };

const BOT_ID = /^[A-Za-z0-9_-]{1,64}$/;

function isView(value: string | undefined): value is DeepLinkView {
  return value === "chat" || value === "call";
}

/** Anything unexpected (another key, a repeat, a bad id) reads as no link at all. */
export function parseDeepLink(hash: string): DeepLink | null {
  const params = new URLSearchParams(hash.startsWith("#") ? hash.slice(1) : hash);
  if ([...params.keys()].some((key) => key !== "view" && key !== "bot")) return null;
  const views = params.getAll("view");
  const bots = params.getAll("bot");
  const view = views[0];
  if (views.length !== 1 || !isView(view) || bots.length > 1) return null;
  const botId = bots[0];
  if (botId === undefined) return { view };
  return BOT_ID.test(botId) ? { view, botId } : null;
}

export function formatDeepLink(link: DeepLink): string {
  const params = new URLSearchParams({ view: link.view });
  if (link.botId !== undefined) params.set("bot", link.botId);
  return `#${params.toString()}`;
}

/** Drops the fragment without a history entry or a hashchange, so a repeat link fires again. */
export function clearDeepLink(): void {
  window.history.replaceState(
    window.history.state,
    "",
    window.location.pathname + window.location.search,
  );
}
