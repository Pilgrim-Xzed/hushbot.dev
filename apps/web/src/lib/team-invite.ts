/** Invitation secrets live in a fragment, never a query string or browser storage. */
const INVITE_TOKEN = /^[A-Za-z0-9_-]{43}$/;

export function parseTeamInvite(hash: string): string | null {
  const params = new URLSearchParams(hash.startsWith("#") ? hash.slice(1) : hash);
  if ([...params.keys()].some((key) => key !== "invite")) return null;
  const tokens = params.getAll("invite");
  const token = tokens[0];
  return tokens.length === 1 && token !== undefined && INVITE_TOKEN.test(token) ? token : null;
}

export function clearTeamInvite(): void {
  window.history.replaceState(
    window.history.state,
    "",
    window.location.pathname + window.location.search,
  );
}
