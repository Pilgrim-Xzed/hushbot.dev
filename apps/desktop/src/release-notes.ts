/**
 * The feed's release notes for an update that is ready, as the plain lines
 * the ready state carries (bridge.ts). electron-updater hands them over as
 * `UpdateInfo.releaseNotes`: a Markdown string (our feed writes "- line" per
 * line from CHANGELOG.md, see .github/workflows/desktop-mac.yml), an array of
 * `{version, note}` entries from providers that list every release, or
 * nothing. Held to the same cap as "What's new": at most WHATS_NEW_CAP lines,
 * each plain text and short. Pure; updater.ts calls it.
 */

import { WHATS_NEW_CAP } from "./whats-new.js";

/** A line of release notes is cut here; the feed's are one sentence each. */
export const MAX_NOTE_CHARS = 200;
/**
 * What is read of a body, and of a line, before any pattern runs: the
 * patterns below backtrack on a long run of unmatched markers, so a hostile
 * or corrupt feed must never hand them more than this. A real body is a few
 * short lines; nothing a cap this size loses would have fit the notes anyway.
 */
export const MAX_BODY_CHARS = 16 * 1024;
const MAX_LINE_CHARS = 4 * MAX_NOTE_CHARS;

const LIST_ITEM = /^\s*[-*]\s+/;
const TAG = /<[^>]*>/g;
const LINK = /\[([^\]]*)\]\([^)]*\)/g;
/** `**strong**`, `__strong__`, `*em*`, `_em_` and `` `code` `` around some text. */
const WRAPPED = /(\*\*|__|[*_`])(\S(?:.*?\S)?)\1/g;
const STRAY_MARKERS = /[*`]/g;

/** One line as plain text: no tags, no Markdown, one space between words. */
function plain(line: string): string {
  let text = line.slice(0, MAX_LINE_CHARS).replace(TAG, "").replace(LINK, "$1");
  // Nested emphasis (`**_both_**`) unwraps a layer per pass; two passes cover what a feed writes.
  for (let pass = 0; pass < 2; pass += 1) text = text.replace(WRAPPED, "$2");
  return text.replace(STRAY_MARKERS, "").replace(/\s+/g, " ").trim().slice(0, MAX_NOTE_CHARS);
}

/** The lines of one Markdown body: its list items when it has any, else every line. */
function linesOf(markdown: string): string[] {
  const lines = markdown.slice(0, MAX_BODY_CHARS).split(/\r?\n/);
  const items = lines.filter((line) => LIST_ITEM.test(line));
  return (items.length > 0 ? items : lines).map((line) => plain(line.replace(LIST_ITEM, "")));
}

/**
 * The notes as plain lines, capped; empty for anything that is not notes.
 * The array form is read in the feed's order, which lists the newest release
 * first, so its lines come first and an older release's fill the cap.
 */
export function parseReleaseNotes(raw: unknown): string[] {
  const bodies: string[] = [];
  if (typeof raw === "string") {
    bodies.push(raw);
  } else if (Array.isArray(raw)) {
    for (const entry of raw) {
      if (typeof entry !== "object" || entry === null) continue;
      const note = (entry as { note?: unknown }).note;
      if (typeof note === "string") bodies.push(note);
    }
  }
  const notes: string[] = [];
  for (const body of bodies) {
    for (const line of linesOf(body)) {
      if (line === "") continue;
      notes.push(line);
      if (notes.length === WHATS_NEW_CAP) return notes;
    }
  }
  return notes;
}
