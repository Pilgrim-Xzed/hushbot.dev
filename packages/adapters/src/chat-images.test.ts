import { createHash } from "node:crypto";
import { mkdtemp, readdir, rm, stat, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ChatImageInput, ChatImageStore } from "@hush/core";
import {
  CHAT_IMAGE_MAX_BYTES,
  CHAT_IMAGE_MAX_PER_BOT,
  InvalidChatImageError,
  inspectChatImage,
} from "@hush/core";
import { afterEach, describe, expect, it } from "vitest";
import { createFileChatImageStore, createMemoryChatImageStore } from "./chat-images.js";

const PNG = new Uint8Array(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  ),
);
const image = (bytes = PNG): ChatImageInput => ({
  botId: "test-bot",
  bytes,
  width: 1,
  height: 1,
  mediaType: "image/png",
});
const sequence = () => {
  let index = 0;
  return () => `00000000-0000-4000-8000-${String(++index).padStart(12, "0")}`;
};
const directories: string[] = [];
const directory = async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "hush-chat-images-"));
  directories.push(dir);
  return dir;
};
afterEach(async () => {
  await Promise.all(directories.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe.each(["memory", "files"] as const)("%s chat image storage", (mode) => {
  const create = async (): Promise<ChatImageStore> =>
    mode === "memory"
      ? createMemoryChatImageStore({ id: sequence() })
      : createFileChatImageStore({ dataDir: await directory(), id: sequence() });

  it("isolates bots, preserves encoded pixels, and returns defensive copies", async () => {
    const store = await create();
    const input = image(PNG.slice());
    const saved = await store.put(input);
    expect(saved).toEqual({
      id: "00000000-0000-4000-8000-000000000001",
      width: 1,
      height: 1,
      mediaType: "image/png",
    });
    input.bytes.fill(0);
    const result = await store.get("test-bot", saved.id);
    expect(result?.bytes).toEqual(PNG);
    result?.bytes.fill(0);
    expect((await store.get("test-bot", saved.id))?.bytes).toEqual(PNG);
    expect(await store.get("other-bot", saved.id)).toBeNull();
    expect(await store.get("../test-bot", saved.id)).toBeNull();
    expect(await store.get("test-bot", "../secret")).toBeNull();
    await store.delete("test-bot", saved.id);
    expect(await store.get("test-bot", saved.id)).toBeNull();
    await store.delete("test-bot", saved.id);
  });

  it("rejects MIME mismatches, invalid dimensions and oversized or malformed data", async () => {
    const store = await create();
    const largeDimensions = PNG.slice();
    new DataView(largeDimensions.buffer).setUint32(16, 16_385);
    for (const candidate of [
      { ...image(), mediaType: "image/jpeg" as const },
      { ...image(), width: 2 },
      { ...image(), botId: "../escape" },
      image(new Uint8Array(CHAT_IMAGE_MAX_BYTES + 1)),
      image(new TextEncoder().encode("<svg><script>invalid</script></svg>")),
      image(PNG.subarray(0, 30)),
      image(largeDimensions),
    ]) {
      await expect(store.put(candidate)).rejects.toBeInstanceOf(InvalidChatImageError);
    }
  });

  it("caps concurrent saves per bot and evicts older captures without affecting another bot", async () => {
    const store = await create();
    const other = await store.put({ ...image(), botId: "other-bot" });
    const saved = await Promise.all(
      Array.from({ length: CHAT_IMAGE_MAX_PER_BOT + 3 }, () => store.put(image())),
    );
    const retained = await Promise.all(saved.map((item) => store.get("test-bot", item.id)));
    expect(retained.filter(Boolean)).toHaveLength(CHAT_IMAGE_MAX_PER_BOT);
    expect(retained[0]).toBeNull();
    expect(retained.at(-1)?.bytes).toEqual(PNG);
    expect((await store.get("other-bot", other.id))?.bytes).toEqual(PNG);
  });
});

it("persists across store instances with private permissions and cleans abandoned writes", async () => {
  const dataDir = await directory();
  const store = createFileChatImageStore({ dataDir, id: sequence() });
  const first = await store.put(image());
  const root = path.join(dataDir, "chat-images");
  const botDir = path.join(root, createHash("sha256").update("test-bot").digest("hex"));
  const asset = path.join(botDir, `${first.id}.image`);
  expect((await stat(root)).mode & 0o777).toBe(0o700);
  expect((await stat(botDir)).mode & 0o777).toBe(0o700);
  expect((await stat(asset)).mode & 0o777).toBe(0o600);
  const reopened = createFileChatImageStore({ dataDir });
  expect((await reopened.get("test-bot", first.id))?.bytes).toEqual(PNG);
  const pending = path.join(botDir, "00000000-0000-4000-8000-999999999999.pending");
  await writeFile(pending, PNG, { mode: 0o600 });
  await utimes(pending, new Date(0), new Date(0));
  await store.put(image());
  expect(await readdir(botDir)).not.toContain(path.basename(pending));
  expect((await readdir(botDir)).every((name) => name.endsWith(".image"))).toBe(true);
});

it("does not follow image symlinks or overwrite an existing image id", async () => {
  const dataDir = await directory();
  const id = sequence()();
  const store = createFileChatImageStore({ dataDir, id: () => id });
  await store.put(image());
  await expect(store.put(image())).rejects.toThrow("Chat image could not be saved");
  const botDir = path.join(
    dataDir,
    "chat-images",
    createHash("sha256").update("test-bot").digest("hex"),
  );
  await rm(path.join(botDir, `${id}.image`));
  const external = path.join(dataDir, "not-an-asset");
  await writeFile(external, PNG);
  await symlink(external, path.join(botDir, `${id}.image`));
  expect(await store.get("test-bot", id)).toBeNull();
});

it("accepts bounded JPEG dimensions and rejects SVG, animated PNG and decoded-pixel bombs", () => {
  const jpeg = new Uint8Array([
    255, 216, 255, 192, 0, 11, 8, 0, 1, 0, 2, 1, 1, 17, 0, 255, 218, 0, 8, 1, 1, 0, 0, 63, 0, 0,
    255, 217,
  ]);
  expect(inspectChatImage(jpeg)).toEqual({ mediaType: "image/jpeg", width: 2, height: 1 });
  const pixels = PNG.slice();
  const view = new DataView(pixels.buffer);
  view.setUint32(16, 8_192);
  view.setUint32(20, 8_192);
  expect(() => inspectChatImage(pixels)).toThrow(InvalidChatImageError);
  const animated = PNG.slice();
  animated.set(new TextEncoder().encode("acTL"), 37);
  expect(() => inspectChatImage(animated)).toThrow(InvalidChatImageError);
});
