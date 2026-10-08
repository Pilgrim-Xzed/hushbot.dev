/** Explicitly shared chat screenshots, independent of the live screen stream. */
export const CHAT_IMAGE_MAX_BYTES = 2 * 1024 * 1024;
export const CHAT_IMAGE_MAX_DIMENSION = 16_384;
export const CHAT_IMAGE_MAX_PIXELS = 16_777_216;
export const CHAT_IMAGE_MAX_PER_BOT = 20;
export const CHAT_IMAGE_MAX_BOT_BYTES = CHAT_IMAGE_MAX_BYTES * CHAT_IMAGE_MAX_PER_BOT;

export type ChatImageMediaType = "image/png" | "image/jpeg";

export interface ChatImageReference {
  id: string;
  width: number;
  height: number;
  mediaType: ChatImageMediaType;
}

export interface StoredChatImage extends ChatImageReference {
  bytes: Uint8Array;
}

export interface ChatImageInput {
  botId: string;
  bytes: Uint8Array;
  mediaType: ChatImageMediaType;
  width: number;
  height: number;
}

/** Implementations bound storage per bot and never expose filesystem paths. */
export interface ChatImageStore {
  put(image: ChatImageInput): Promise<ChatImageReference>;
  get(botId: string, id: string): Promise<StoredChatImage | null>;
  /** Discard a capture whose share was cancelled before its message was saved. */
  delete(botId: string, id: string): Promise<void>;
}

export class InvalidChatImageError extends Error {
  constructor() {
    super("Invalid chat image");
    this.name = "InvalidChatImageError";
  }
}

/** IDs are opaque UUIDs, never paths, URLs, or a user-supplied filename. */
export function isChatImageId(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

export function isChatImageBotId(value: string): boolean {
  return /^[A-Za-z0-9_-]{1,128}$/.test(value);
}

type ImageShape = Omit<ChatImageReference, "id">;

function shape(mediaType: ChatImageMediaType, width: number, height: number): ImageShape {
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width < 1 ||
    height < 1 ||
    width > CHAT_IMAGE_MAX_DIMENSION ||
    height > CHAT_IMAGE_MAX_DIMENSION ||
    width * height > CHAT_IMAGE_MAX_PIXELS
  ) {
    throw new InvalidChatImageError();
  }
  return { mediaType, width, height };
}

/**
 * Sniff the encoded format and dimensions rather than trusting a MIME label.
 * No decoding or decompression happens here. Animated PNGs are not screenshots.
 */
export function inspectChatImage(bytes: Uint8Array): ImageShape {
  if (!(bytes instanceof Uint8Array) || bytes.length < 12 || bytes.length > CHAT_IMAGE_MAX_BYTES) {
    throw new InvalidChatImageError();
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const signature = [137, 80, 78, 71, 13, 10, 26, 10];
  if (signature.every((byte, index) => bytes[index] === byte)) {
    let result: ImageShape | undefined;
    let pixels = false;
    for (let offset = 8; offset + 12 <= bytes.length; ) {
      const length = view.getUint32(offset);
      const end = offset + length + 12;
      if (end > bytes.length) throw new InvalidChatImageError();
      const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
      if (offset === 8) {
        if (type !== "IHDR" || length !== 13) throw new InvalidChatImageError();
        result = shape("image/png", view.getUint32(offset + 8), view.getUint32(offset + 12));
      } else if (type === "IHDR" || type === "acTL" || type === "fcTL" || type === "fdAT") {
        throw new InvalidChatImageError();
      }
      if (type === "IDAT" && length > 0) pixels = true;
      if (type === "IEND") {
        if (!result || !pixels || length !== 0 || end !== bytes.length) {
          throw new InvalidChatImageError();
        }
        return result;
      }
      offset = end;
    }
    throw new InvalidChatImageError();
  }
  if (
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[bytes.length - 2] === 0xff &&
    bytes[bytes.length - 1] === 0xd9
  ) {
    let result: ImageShape | undefined;
    for (let offset = 2; offset + 4 < bytes.length; ) {
      if (bytes[offset] !== 0xff) throw new InvalidChatImageError();
      while (bytes[offset] === 0xff) offset += 1;
      const marker = bytes[offset++];
      if (marker === undefined || offset + 2 > bytes.length) throw new InvalidChatImageError();
      const length = view.getUint16(offset);
      if (length < 2 || offset + length > bytes.length) throw new InvalidChatImageError();
      if (marker === 0xda) {
        if (!result) throw new InvalidChatImageError();
        return result;
      }
      if (
        marker >= 0xc0 &&
        marker <= 0xcf &&
        marker !== 0xc4 &&
        marker !== 0xc8 &&
        marker !== 0xcc
      ) {
        if (length < 8) throw new InvalidChatImageError();
        result = shape("image/jpeg", view.getUint16(offset + 5), view.getUint16(offset + 3));
      }
      offset += length;
    }
  }
  throw new InvalidChatImageError();
}

export function validateChatImage(image: ChatImageInput): ImageShape {
  if (!isChatImageBotId(image.botId)) throw new InvalidChatImageError();
  const actual = inspectChatImage(image.bytes);
  if (
    actual.mediaType !== image.mediaType ||
    actual.width !== image.width ||
    actual.height !== image.height
  ) {
    throw new InvalidChatImageError();
  }
  return actual;
}
