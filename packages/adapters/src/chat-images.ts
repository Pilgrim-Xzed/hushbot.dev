import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { chmod, link, lstat, mkdir, open, readdir, unlink } from "node:fs/promises";
import path from "node:path";
import type {
  ChatImageInput,
  ChatImageReference,
  ChatImageStore,
  StoredChatImage,
} from "@hush/core";
import {
  CHAT_IMAGE_MAX_BOT_BYTES,
  CHAT_IMAGE_MAX_BYTES,
  CHAT_IMAGE_MAX_PER_BOT,
  InvalidChatImageError,
  inspectChatImage,
  isChatImageBotId,
  isChatImageId,
  validateChatImage,
} from "@hush/core";

type StoreOptions = { id?: () => string };

function reference(input: ChatImageInput, id: string): ChatImageReference {
  const image = validateChatImage(input);
  if (!isChatImageId(id)) throw new InvalidChatImageError();
  return { id, ...image };
}

/** Deterministic offline storage when supplied an ID sequence; reads cannot mutate saved bytes. */
export function createMemoryChatImageStore(options: StoreOptions = {}): ChatImageStore {
  const bots = new Map<string, Map<string, StoredChatImage>>();
  return {
    async put(input) {
      const image = reference(input, (options.id ?? randomUUID)());
      const images = bots.get(input.botId) ?? new Map<string, StoredChatImage>();
      if (images.has(image.id)) throw new Error("Chat image could not be saved");
      images.set(image.id, { ...image, bytes: input.bytes.slice() });
      bots.set(input.botId, images);
      while (images.size > CHAT_IMAGE_MAX_PER_BOT) {
        const oldest = images.keys().next().value;
        if (oldest === undefined) break;
        images.delete(oldest);
      }
      return image;
    },
    async get(botId, id) {
      if (!isChatImageBotId(botId) || !isChatImageId(id)) return null;
      const image = bots.get(botId)?.get(id);
      return image ? { ...image, bytes: image.bytes.slice() } : null;
    },
    async delete(botId, id) {
      const images = bots.get(botId);
      images?.delete(id);
      if (images?.size === 0) bots.delete(botId);
    },
  };
}

/** Durable local screenshots. No manifests or user content appear in filenames or errors. */
export function createFileChatImageStore(
  options: StoreOptions & { dataDir: string },
): ChatImageStore {
  const root = path.resolve(options.dataDir, "chat-images");
  const pending = new Map<string, Promise<unknown>>();
  const directory = (botId: string) =>
    path.join(root, createHash("sha256").update(botId).digest("hex"));
  const file = (botId: string, id: string) => path.join(directory(botId), `${id}.image`);
  const exclusive = <T>(botId: string, action: () => Promise<T>): Promise<T> => {
    const previous = pending.get(botId) ?? Promise.resolve();
    const next = previous.catch(() => {}).then(action);
    pending.set(botId, next);
    void next
      .finally(() => {
        if (pending.get(botId) === next) pending.delete(botId);
      })
      .catch(() => {});
    return next;
  };
  const privateDirectory = async (dir: string) => {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const info = await lstat(dir);
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("Invalid image directory");
    await chmod(dir, 0o700);
  };
  const prune = async (dir: string, newest: string) => {
    const names = await readdir(dir);
    const images = [];
    for (const name of names) {
      if (name.endsWith(".pending") && isChatImageId(name.slice(0, -8))) {
        const target = path.join(dir, name);
        const info = await lstat(target).catch(() => null);
        // A process killed during a write may leave a temporary capture.
        if (info && info.mtimeMs < Date.now() - 60 * 60 * 1000) {
          await unlink(target).catch(() => {});
        }
      }
      if (!name.endsWith(".image") || !isChatImageId(name.slice(0, -6))) continue;
      const target = path.join(dir, name);
      const info = await lstat(target).catch(() => null);
      if (!info?.isFile() || info.isSymbolicLink()) continue;
      images.push({ target, bytes: info.size, at: info.mtimeMs });
    }
    images.sort((a, b) =>
      a.target === newest
        ? 1
        : b.target === newest
          ? -1
          : a.at - b.at || a.target.localeCompare(b.target),
    );
    let bytes = images.reduce((total, image) => total + image.bytes, 0);
    while (images.length > CHAT_IMAGE_MAX_PER_BOT || bytes > CHAT_IMAGE_MAX_BOT_BYTES) {
      const oldest = images.shift();
      if (!oldest) break;
      await unlink(oldest.target).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
      });
      bytes -= oldest.bytes;
    }
  };
  return {
    async put(input) {
      const image = reference(input, (options.id ?? randomUUID)());
      // Copy before awaiting so callers cannot change the validated screenshot during IO.
      const bytes = input.bytes.slice();
      return exclusive(input.botId, async () => {
        const dir = directory(input.botId);
        const temporary = path.join(dir, `${image.id}.pending`);
        try {
          await privateDirectory(root);
          await privateDirectory(dir);
          const handle = await open(temporary, "wx", 0o600);
          try {
            await handle.writeFile(bytes);
            await handle.sync();
          } finally {
            await handle.close();
          }
          const destination = file(input.botId, image.id);
          // Linking is atomic and refuses a collision instead of replacing another asset.
          await link(temporary, destination);
          await unlink(temporary);
          await prune(dir, destination);
          return image;
        } catch {
          await unlink(temporary).catch(() => {});
          throw new Error("Chat image could not be saved");
        }
      });
    },
    async get(botId, id) {
      if (!isChatImageBotId(botId) || !isChatImageId(id)) return null;
      try {
        const base = await lstat(root);
        if (!base.isDirectory() || base.isSymbolicLink()) return null;
        const dir = await lstat(directory(botId));
        if (!dir.isDirectory() || dir.isSymbolicLink()) return null;
        const handle = await open(file(botId, id), constants.O_RDONLY | constants.O_NOFOLLOW);
        try {
          const info = await handle.stat();
          if (!info.isFile() || info.size < 1 || info.size > CHAT_IMAGE_MAX_BYTES) return null;
          const bytes = new Uint8Array(await handle.readFile());
          return { id, ...inspectChatImage(bytes), bytes };
        } finally {
          await handle.close();
        }
      } catch {
        return null;
      }
    },
    async delete(botId, id) {
      if (!isChatImageBotId(botId) || !isChatImageId(id)) return;
      await exclusive(botId, async () => {
        try {
          const base = await lstat(root);
          if (!base.isDirectory() || base.isSymbolicLink()) return;
          const dir = await lstat(directory(botId));
          if (dir.isDirectory() && !dir.isSymbolicLink()) await unlink(file(botId, id));
        } catch {
          // A missing or already-evicted capture needs no cleanup.
        }
      });
    },
  };
}
