import { expect, test } from "vitest";
import { readComposerTextFile } from "./composer-text-file";

test.each(["note.txt", "note.MD", "data.csv", "data.json"])(
  "reads UTF-8 content from %s locally",
  async (name) => {
    const content = "A short note.\nUnicode café\t📝\r\n";
    await expect(readComposerTextFile(new File([content], name))).resolves.toBe(content);
  },
);

test("accepts a UTF-8 BOM without putting it in the draft", async () => {
  await expect(readComposerTextFile(new File(["\uFEFFHello"], "note.txt"))).resolves.toBe("Hello");
});

test.each([
  ["picture.png", ["content"], "UTF-8 text file"],
  ["note.txt", [new Uint8Array([0xc3, 0x28])], "UTF-8 text file"],
  ["binary.txt", ["text\0binary"], "UTF-8 text file"],
  ["binary.json", ["text\u001bhidden"], "UTF-8 text file"],
  ["empty.csv", [" \t\r\n"], "empty"],
  ["long.md", ["x".repeat(4_001)], "4,000 characters"],
  ["large.txt", ["x".repeat(16 * 1024 + 1)], "16 KB"],
] satisfies [string, BlobPart[], string][])(
  "rejects invalid content in %s",
  async (name, content, message) => {
    await expect(readComposerTextFile(new File(content, name))).rejects.toThrow(message);
  },
);

test("accepts the character limit and rejects an already-cancelled read", async () => {
  const file = new File(["x".repeat(4_000)], "note.txt");
  await expect(readComposerTextFile(file)).resolves.toHaveLength(4_000);
  const controller = new AbortController();
  controller.abort();
  await expect(readComposerTextFile(file, controller.signal)).rejects.toMatchObject({
    name: "AbortError",
  });
});

test("cancels a file read in progress", async () => {
  const controller = new AbortController();
  const pending = readComposerTextFile(new File(["A draft"], "note.txt"), controller.signal);
  controller.abort();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
});
