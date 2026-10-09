import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";

/**
 * The tiny JSON files the shell keeps in userData (pet position, last theme,
 * last seen version). Reads are non-blocking and size-capped, so a FIFO or a
 * huge file in their place can neither stall startup nor be parsed; writes are
 * atomic (temp file + rename). Both are best effort: a failure leaves the
 * caller with its in-memory value and is never logged.
 */

/** The file's text, or null when it is missing, not a regular file, or larger than `maxBytes`. */
export function readSmallFile(file: string, maxBytes: number): string | null {
  try {
    const fd = openSync(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.size > maxBytes) return null;
      return readFileSync(fd, "utf8");
    } finally {
      closeSync(fd);
    }
  } catch {
    return null;
  }
}

/** Replaces the file in one step; false when it could not be written. */
export function writeSmallFile(file: string, text: string): boolean {
  const temp = `${file}.tmp`;
  try {
    writeFileSync(temp, text);
    renameSync(temp, file);
    return true;
  } catch {
    return false;
  }
}
