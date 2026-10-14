/** An app-only document reference. It is never an external URL or a publishing link. */
export function pageReferenceId(destination: string): string | null {
  if (!/^hush-page:[A-Za-z0-9._~!%'-]+$/.test(destination)) return null;
  try {
    const id = decodeURIComponent(destination.slice("hush-page:".length));
    return id.length > 0 && id.length <= 256 && /^[A-Za-z0-9._~!:'-]+$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

/** Escape the label so a page title cannot add markdown or change the destination. */
export function pageReferenceLink(page: { id: string; title: string }): string {
  const label = page.title.replace(/[\r\n]/g, " ").replace(/[\\`*_[\]<>!]/g, "\\$&");
  const destination = `hush-page:${encodeURIComponent(page.id)}`;
  return pageReferenceId(destination) ? `[${label}](${destination})` : label;
}
