/** Every file path in the archive's header, as `dir/file`. */
export function asarEntries(archive: Buffer): string[];
/** One file's bytes, or null when the path is missing, a directory, or unpacked. */
export function asarFile(archive: Buffer, path: string): Buffer | null;
/** An archive for tests, from `{ "dir/file": "content" }`. */
export function asarArchive(files: Record<string, string>): Buffer;
