/**
 * How X measures and prices a post, and how a long body becomes a thread. Pure
 * rules shared by the X adapter (what a post costs) and the web's post preview
 * (what the owner sees before authorizing), so both sides agree.
 */

/** The longest post X takes, in weighted characters. */
export const X_POST_WEIGHT_MAX = 280;
/** Every link counts as this many characters, however long it is (X wraps it in t.co). */
export const X_URL_WEIGHT = 23;
/**
 * X's pay-per-use price of one post, in millicents (a thousandth of a cent),
 * so the 1.5-cent price stays a whole number; a post with a link costs more.
 */
export const X_POST_MILLICENTS = 1_500;
export const X_LINK_POST_MILLICENTS = 20_000;
/**
 * One paid API read of a post (metrics or liveness), in millicents. Assumed:
 * confirm it against X's current pay-per-use price before shipping; it lives
 * only here.
 */
export const X_READ_MILLICENTS = 500;
/** The same prices in cents, as the adapter estimates them. */
export const X_POST_CENTS = X_POST_MILLICENTS / 1000;
export const X_LINK_POST_CENTS = X_LINK_POST_MILLICENTS / 1000;
/** The most posts one X thread may run to; lint refuses a longer one. */
export const X_THREAD_PARTS_MAX = 6;

/** A link in a body, by its offsets into the text as given. */
export interface PostLink {
  /** As written: a scheme URL, or a bare domain such as "example.com/pricing". */
  url: string;
  start: number;
  end: number;
}

/** Top-level domains a bare "name.tld" must end in to read as a link; anything else stays text. */
const BARE_TLDS =
  "com|org|net|io|ai|co|dev|app|so|xyz|tech|info|me|tv|gg|sh|ly|eu|uk|us|ca|de|fr|in|au|ng";
/**
 * A scheme URL, or a bare domain under a common top-level domain that does not
 * belong to an address ("hi@example.com") or a longer name.
 */
const LINK = new RegExp(
  `\\bhttps?:\\/\\/[^\\s<>"'\`]+|(?<![\\p{L}\\p{N}_@.\\/-])(?:www\\.)?(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.)+(?:${BARE_TLDS})(?![\\p{L}\\p{N}_-])(?:\\/[^\\s<>"'\`]*)?`,
  "giu",
);
/** Punctuation that closes a sentence after a link rather than belonging to it. */
const TRAILING = /[.,;:!?…'"’”\]}]$/u;
/** What the adapter has always priced as a link post: a scheme URL anywhere in the text. */
const PRICED_LINK = /https?:\/\/\S+/i;

/** The links in a text, in order, without trailing sentence punctuation. */
export function postLinks(text: string): PostLink[] {
  const links: PostLink[] = [];
  for (const match of text.matchAll(LINK)) {
    let url = match[0];
    for (;;) {
      if (TRAILING.test(url)) url = url.slice(0, -1);
      // A closing parenthesis belongs to the link only when the link opened one.
      else if (url.endsWith(")") && !url.includes("(")) url = url.slice(0, -1);
      else break;
    }
    if (/^https?:\/\/$/i.test(url)) continue;
    links.push({ url, start: match.index, end: match.index + url.length });
  }
  return links;
}

/**
 * An emoji counts as two characters whatever it is made of: a flag (two
 * regional indicators), a keycap, or a pictograph with its variation
 * selector, skin tone and joined parts. Latin-1 symbols such as © stay text.
 */
const EMOJI =
  /\p{Regional_Indicator}{2}|[#*0-9]\uFE0F?\u20E3|(?![\p{ASCII}\u00A0-\u00FF])\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?(?:\u200D(?![\p{ASCII}\u00A0-\u00FF])\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?)*/gu;

/** Code points X counts once; every other code point counts twice. */
function light(codePoint: number): boolean {
  return (
    codePoint <= 4351 ||
    (codePoint >= 8192 && codePoint <= 8205) ||
    (codePoint >= 8208 && codePoint <= 8223) ||
    (codePoint >= 8242 && codePoint <= 8247)
  );
}

function plainWeight(text: string): number {
  let weight = 0;
  for (const char of text) weight += light(char.codePointAt(0) ?? 0) ? 1 : 2;
  return weight;
}

function textWeight(text: string): number {
  let weight = 0;
  let last = 0;
  for (const match of text.matchAll(EMOJI)) {
    weight += plainWeight(text.slice(last, match.index)) + 2;
    last = match.index + match[0].length;
  }
  return weight + plainWeight(text.slice(last));
}

/**
 * A post's length as X counts it: NFC text, Latin and common punctuation once,
 * CJK and other scripts twice, an emoji twice, and every link 23.
 */
export function xWeightedLength(text: string): number {
  const normalized = text.normalize("NFC");
  let weight = 0;
  let last = 0;
  for (const link of postLinks(normalized)) {
    weight += textWeight(normalized.slice(last, link.start)) + X_URL_WEIGHT;
    last = link.end;
  }
  return weight + textWeight(normalized.slice(last));
}

/** A post's length in code points, as Threads and most networks count it. */
export function plainLength(text: string): number {
  return [...text].length;
}

/** What one post costs on X: more when it carries a link. */
export function xPostCents(text: string): number {
  return PRICED_LINK.test(text) ? X_LINK_POST_CENTS : X_POST_CENTS;
}

/** What one post costs on X, in millicents. */
export function xPostMillicents(text: string): number {
  return PRICED_LINK.test(text) ? X_LINK_POST_MILLICENTS : X_POST_MILLICENTS;
}

/** A thread marker the author wrote at a line's start: "1/", "2/5", "3 /". */
const MARKER = /^[ \t]*\d{1,2}[ \t]?\/(?:\d{1,2})?(?=\s|$)/gm;

/** The body cut at the author's own "1/", "2/" markers; null when it has none. */
function numberedParts(text: string): string[] | null {
  const starts = [...text.matchAll(MARKER)];
  const first = starts[0];
  if (starts.length < 2 || !first || !/^\s*1\s?\//.test(first[0])) return null;
  const cuts = [0, ...starts.map((match) => match.index), text.length];
  const parts: string[] = [];
  for (let index = 0; index < cuts.length - 1; index += 1) {
    const part = text.slice(cuts[index], cuts[index + 1]).trim();
    if (part) parts.push(part);
  }
  return parts;
}

/** The longest prefix of `text`, in whole code points, that `measure` keeps within `limit`. */
function hardCut(text: string, limit: number, measure: (part: string) => number): string {
  const chars = [...text];
  let low = 1;
  let high = chars.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (measure(chars.slice(0, mid).join("")) <= limit) low = mid;
    else high = mid - 1;
  }
  return chars.slice(0, low).join("");
}

/**
 * The text cut after each `separator` (a pattern with one capture group),
 * every piece keeping the whitespace that followed it, so pieces joined back
 * give the text exactly.
 */
function piecesOf(text: string, separator: RegExp): string[] {
  const raw = text.split(separator);
  const pieces: string[] = [];
  for (let index = 0; index < raw.length; index += 2) {
    const piece = (raw[index] ?? "") + (raw[index + 1] ?? "");
    if (piece.trim()) pieces.push(piece);
    else if (pieces.length > 0) pieces[pieces.length - 1] += piece;
  }
  return pieces;
}

/**
 * Packs pieces into as few parts as fit, in order; a piece too long on its own
 * is cut finer by `finer` (paragraphs into sentences, sentences into words, a
 * word into characters). Parts are trimmed; whitespace inside one is kept.
 */
function pack(
  pieces: readonly string[],
  limit: number,
  measure: (part: string) => number,
  finer: (piece: string) => string[],
): string[] {
  const parts: string[] = [];
  let current = "";
  const flush = () => {
    const part = current.trim();
    if (part) parts.push(part);
    current = "";
  };
  for (const piece of pieces) {
    if (measure((current + piece).trim()) <= limit) {
      current += piece;
      continue;
    }
    flush();
    const trimmed = piece.trim();
    if (measure(trimmed) <= limit) {
      current = piece;
      continue;
    }
    const cut = finer(trimmed);
    // The last cut leaves room for what follows it.
    current = (cut.pop() ?? "") + piece.slice(piece.trimEnd().length);
    parts.push(...cut);
  }
  flush();
  return parts;
}

function splitLong(text: string, limit: number, measure: (part: string) => number): string[] {
  const byChars = (word: string): string[] => {
    const parts: string[] = [];
    let rest = word;
    while (rest && measure(rest) > limit) {
      const head = hardCut(rest, limit, measure);
      parts.push(head);
      rest = rest.slice(head.length);
    }
    if (rest) parts.push(rest);
    return parts;
  };
  const byWords = (sentence: string) => pack(piecesOf(sentence, /(\s+)/), limit, measure, byChars);
  const bySentences = (paragraph: string) =>
    pack(piecesOf(paragraph, /((?<=[.!?…])\s+)/u), limit, measure, byWords);
  return pack(piecesOf(text, /(\n[ \t]*\n\s*)/), limit, measure, bySentences);
}

/**
 * A body as the posts of a thread, in order, each within `limit` by
 * `measure`. The author's own "1/", "2/" numbering decides the cuts when it is
 * there; a body that fits stays one post; otherwise it is cut at paragraphs,
 * then sentences, then words, never mid-link. The text is never rewritten:
 * nothing is numbered or added.
 */
export function splitPostThread(
  text: string,
  limit: number,
  measure: (part: string) => number,
): string[] {
  const body = text.replace(/\r\n?/g, "\n").trim();
  if (!body) return [];
  const numbered = numberedParts(body);
  if (numbered) {
    return numbered.flatMap((part) =>
      measure(part) <= limit ? [part] : splitLong(part, limit, measure),
    );
  }
  return measure(body) <= limit ? [body] : splitLong(body, limit, measure);
}

/** A body as X posts it: one post, or a thread of posts within 280 weighted characters. */
export function splitXThread(text: string): string[] {
  return splitPostThread(text, X_POST_WEIGHT_MAX, xWeightedLength);
}

/** What a body costs on X as it posts: each post of its thread priced on its own. */
export function xThreadCents(text: string): number {
  return splitXThread(text).reduce((cents, part) => cents + xPostCents(part), 0);
}

/** What a body costs on X as it posts, in millicents: each post of its thread priced on its own. */
export function xThreadMillicents(text: string): number {
  return splitXThread(text).reduce((total, part) => total + xPostMillicents(part), 0);
}
