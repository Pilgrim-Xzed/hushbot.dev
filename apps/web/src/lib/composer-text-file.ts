import { MESSAGE_TEXT_MAX_LENGTH } from "@hush/contracts";

const MAX_FILE_BYTES = 16 * 1024;
const INVALID_TEXT = "Choose a UTF-8 text file (.txt, .md, .csv, or .json).";

export class ComposerTextFileError extends Error {}

/** Imports an editable draft locally. The file itself never leaves the device. */
export async function readComposerTextFile(file: File, signal?: AbortSignal): Promise<string> {
  if (!/\.(txt|md|csv|json)$/i.test(file.name)) throw new ComposerTextFileError(INVALID_TEXT);
  if (file.size > MAX_FILE_BYTES)
    throw new ComposerTextFileError("Choose a text file smaller than 16 KB.");
  if (signal?.aborted) throw new DOMException("Import cancelled.", "AbortError");

  const bytes = await new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader();
    const abort = () => reader.abort();
    const cleanup = () => signal?.removeEventListener("abort", abort);
    reader.onload = () => {
      cleanup();
      if (reader.result instanceof ArrayBuffer) resolve(reader.result);
      else reject(new ComposerTextFileError(INVALID_TEXT));
    };
    reader.onerror = () => {
      cleanup();
      reject(new ComposerTextFileError("Couldn’t read that file. Try again."));
    };
    reader.onabort = () => {
      cleanup();
      reject(new DOMException("Import cancelled.", "AbortError"));
    };
    signal?.addEventListener("abort", abort, { once: true });
    try {
      reader.readAsArrayBuffer(file);
    } catch {
      cleanup();
      reject(new ComposerTextFileError("Couldn’t read that file. Try again."));
    }
  });

  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new ComposerTextFileError(INVALID_TEXT);
  }
  // Only ordinary text whitespace is allowed among the control characters.
  if (
    Array.from(text).some((character) => {
      const code = character.charCodeAt(0);
      return (
        (code < 32 && code !== 9 && code !== 10 && code !== 13) || (code >= 127 && code <= 159)
      );
    })
  )
    throw new ComposerTextFileError(INVALID_TEXT);
  if (text.length > MESSAGE_TEXT_MAX_LENGTH)
    throw new ComposerTextFileError("Choose a file with 4,000 characters or fewer.");
  if (!text.trim()) throw new ComposerTextFileError("That file is empty.");
  return text;
}
