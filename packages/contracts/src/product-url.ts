/** The longest website address a site message or block carries. */
export const PRODUCT_URL_MAX_LENGTH = 2048;

/** One DNS label: letters, digits and inner hyphens, at most 63 characters. */
const LABEL = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
/** A top-level domain is letters, or punycode for one that is not. */
const TLD = "(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})";
/**
 * A public host as the URL parser hands it over (lowercased, punycoded): at
 * least one label under a top-level domain. An address ("127.0.0.1",
 * "[::1]"), a bare name ("localhost"), an empty or malformed label and a
 * pasted host with punctuation stuck to it ("acme.example,") all fail.
 */
const PUBLIC_HOST = new RegExp(`^(?:${LABEL}\\.)+${TLD}$`);
const HOST_MAX_LENGTH = 253;
/** Names that never reach the public web: local suffixes, Tor, and the home network's zone. */
const LOCAL_TLDS = /\.(localhost|local|internal|lan|home|test|onion|home\.arpa)$/;

/**
 * A public product page as the canonical `https://host/path` the transcript
 * stores: a dotted public host, never a sign-in link, a credential-bearing
 * URL, a port, an address, a local name or text with spaces. A bare domain
 * gets `https://`.
 * The query and fragment are dropped, not refused: a tracking link still
 * names the site. Null means the text is not a public website address.
 */
export function normalizeProductUrl(value: string): string | null {
  const text = value.trim();
  // An address has no spaces: the parser would fold "acme.example/ a CRM" into a path
  // and "acme.example\ncrm" into one host, swallowing the owner's words.
  if (!text || text.length > PRODUCT_URL_MAX_LENGTH || /\s/.test(text)) return null;
  try {
    const url = new URL(text.includes("://") ? text : `https://${text}`);
    const host = url.hostname.toLowerCase().replace(/\.+$/, "");
    if (
      !["https:", "http:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.port ||
      host.length > HOST_MAX_LENGTH ||
      !PUBLIC_HOST.test(host) ||
      LOCAL_TLDS.test(host)
    ) {
      return null;
    }
    url.hostname = host;
    url.search = "";
    url.hash = "";
    const href = url.href;
    return href.length > PRODUCT_URL_MAX_LENGTH ? null : href;
  } catch {
    return null;
  }
}

/**
 * How a site is named in the chat: its host, with the path appended only when
 * there is one ("acme.example", "example.com/product"). Text that is not a URL
 * is shown as given, trimmed.
 */
export function productSiteHost(url: string): string {
  try {
    const parsed = new URL(url);
    return parsed.pathname === "/" ? parsed.hostname : `${parsed.hostname}${parsed.pathname}`;
  } catch {
    return url.trim();
  }
}
