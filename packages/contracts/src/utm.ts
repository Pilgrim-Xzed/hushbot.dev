/**
 * UTM tags on links to the owner's own site, so the owner's own analytics can
 * tell which post brought a visit. Pure text work: nothing here fetches a
 * link, and only `utm_*` parameters are ever added or removed.
 */

/** The medium every tagged post link carries. */
export const UTM_MEDIUM = "social";
const CAMPAIGN_TAG_LENGTH = 16;

/** The campaign a post's links carry: the first 16 characters of its item id. */
export function campaignTag(itemId: string): string {
  return itemId.slice(0, CAMPAIGN_TAG_LENGTH);
}

/** What `tagOwnLinks` writes: the owner's host, the channel as the source, and the campaign tag. */
export type OwnLinkTag = { host: string; source: string; campaign: string };

/** An http(s) link in running text, up to whitespace or a quote. */
const LINK = /\bhttps?:\/\/[^\s<>"'`]+/gi;
/** Punctuation that ends a sentence, not a link. */
const TRAILING = new Set([".", ",", ";", ":", "!", "?", "*", "'", '"']);
const OPENERS: Readonly<Record<string, string>> = { ")": "(", "]": "[", "}": "{" };

const occurrences = (text: string, char: string) => text.split(char).length - 1;

/** The link without the punctuation after it: a closing bracket stays only when the link opened one. */
function trimLink(raw: string): string {
  let link = raw;
  for (;;) {
    const last = link.at(-1);
    if (last === undefined) return link;
    const opener = OPENERS[last];
    const unbalanced = opener !== undefined && occurrences(link, last) > occurrences(link, opener);
    if (!TRAILING.has(last) && !unbalanced) return link;
    link = link.slice(0, -1);
  }
}

/** Each link in `body` through `rewrite`; null leaves the link exactly as written. */
function rewriteLinks(body: string, rewrite: (link: string) => string | null): string {
  return body.replace(LINK, (raw) => {
    const link = trimLink(raw);
    const next = rewrite(link);
    return next === null ? raw : next + raw.slice(link.length);
  });
}

function isUtm(param: string): boolean {
  const key = param.split("=", 1)[0] ?? "";
  let name = key;
  try {
    name = decodeURIComponent(key.replace(/\+/g, " "));
  } catch {
    // A malformed escape is compared as written.
  }
  return name.toLowerCase().startsWith("utm_");
}

/**
 * The link with every `utm_*` parameter removed and `tags` appended; other
 * parameters, the path and the fragment stay as written. Null when there is
 * nothing to remove or add.
 */
function retagged(link: string, tags: readonly string[]): string | null {
  const hashAt = link.indexOf("#");
  const fragment = hashAt >= 0 ? link.slice(hashAt) : "";
  const beforeHash = hashAt >= 0 ? link.slice(0, hashAt) : link;
  const queryAt = beforeHash.indexOf("?");
  const base = queryAt >= 0 ? beforeHash.slice(0, queryAt) : beforeHash;
  const params = queryAt >= 0 ? beforeHash.slice(queryAt + 1).split("&") : [];
  if (tags.length === 0 && !params.some(isUtm)) return null;
  const kept = [...params.filter((param) => param !== "" && !isUtm(param)), ...tags];
  return `${base}${kept.length > 0 ? `?${kept.join("&")}` : ""}${fragment}`;
}

/** A host as compared: lower case, without a leading "www." or a trailing dot. */
const bareHost = (host: string) =>
  host
    .trim()
    .toLowerCase()
    .replace(/^www\./, "")
    .replace(/\.$/, "");

function isOwnLink(link: string, own: string): boolean {
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return false;
  }
  if (url.username || url.password) return false;
  const host = url.hostname.toLowerCase();
  return host === own || host === `www.${own}`;
}

/**
 * Tags every http(s) link to the owner's host, or "www." plus it, with
 * `utm_source={source}&utm_medium=social&utm_campaign={campaign}`. Existing
 * `utm_*` parameters are replaced and others kept; links elsewhere are left
 * exactly as written. Tagging a tagged body changes nothing.
 */
export function tagOwnLinks(body: string, tag: OwnLinkTag): string {
  const own = bareHost(tag.host);
  if (!own) return body;
  const tags = [
    `utm_source=${encodeURIComponent(tag.source)}`,
    `utm_medium=${UTM_MEDIUM}`,
    `utm_campaign=${encodeURIComponent(tag.campaign)}`,
  ];
  return rewriteLinks(body, (link) => (isOwnLink(link, own) ? retagged(link, tags) : null));
}

/** The body with every `utm_*` parameter removed from every link: what the duplicate guard compares. */
export function stripUtm(body: string): string {
  return rewriteLinks(body, (link) => retagged(link, []));
}
