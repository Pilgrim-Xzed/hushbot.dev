export type AgentResourceTab = "mailbox" | "cards";

export function ResourceIcon({ kind }: { kind: AgentResourceTab | "close" | "arrow" }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      {kind === "mailbox" ? (
        <>
          <rect x="3" y="5" width="18" height="14" rx="3" />
          <path d="m3 6 9 7 9-7" />
        </>
      ) : kind === "cards" ? (
        <>
          <rect x="3" y="4" width="18" height="16" rx="3" />
          <path d="M3 9h18M7 15h4" />
        </>
      ) : kind === "close" ? (
        <path d="m6 6 12 12M18 6 6 18" />
      ) : (
        <path d="M5 12h14m-5-5 5 5-5 5" />
      )}
    </svg>
  );
}

/** Provider redirects are displayed as explicit links; only HTTPS navigation is allowed. */
export function hostedResourceURL(value: string | null): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}
