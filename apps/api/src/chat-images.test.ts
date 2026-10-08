import { createMemoryChatImageStore } from "@hush/adapters";
import type { ChatImageMediaType, ChatImageStore } from "@hush/core";
import {
  CHAT_IMAGE_MAX_BYTES,
  createMemoryRepos,
  hashSessionToken,
  logout,
  onboard,
} from "@hush/core";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "./app.js";

const PNG = new Uint8Array(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  ),
);
const BOT_ID = "00000000-0000-4000-8000-000000000001";
const IMAGE_ID = "00000000-0000-4000-8000-000000000002";
const URL = `/chat-images/${BOT_ID}/${IMAGE_ID}`;

async function harness() {
  const repos = createMemoryRepos();
  const now = () => new Date("2026-01-01T00:00:00.000Z");
  const services = { repos, now };
  const owner = await onboard(services);
  const other = await onboard(services);
  await repos.bots.create({
    id: BOT_ID,
    userId: owner.user.id,
    name: "Scout",
    description: "",
    character: "lens",
    computerType: "container",
    createdAt: now(),
  });
  const images = createMemoryChatImageStore({ id: () => IMAGE_ID });
  await images.put({ botId: BOT_ID, bytes: PNG, width: 1, height: 1, mediaType: "image/png" });
  const app = createApp({ repos, now, images, secureCookies: false, scheduleTickMs: 0 });
  const headers = { cookie: `hush_session_3102=${owner.session.token}` };
  return { app, services, owner, other, images, headers };
}

describe("private chat screenshots", () => {
  it("serves an owned screenshot without starting a computer or requiring an active plan", async () => {
    const { app, headers } = await harness();
    const response = await app.request(URL, { headers });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(response.headers.get("content-length")).toBe(String(PNG.byteLength));
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("cross-origin-resource-policy")).toBe("same-origin");
    expect(response.headers.get("content-security-policy")).toContain("sandbox");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(PNG);
  });

  it("rejects absent sessions, foreign owners, cross-site callers and invalid ids before reading bytes", async () => {
    const { app, headers, other, images } = await harness();
    const read = vi.spyOn(images, "get");
    expect((await app.request(URL)).status).toBe(401);
    expect(
      (await app.request(URL, { headers: { cookie: `hush_session_3102=${other.session.token}` } }))
        .status,
    ).toBe(404);
    expect(
      (await app.request(URL, { headers: { ...headers, origin: "https://untrusted.test" } }))
        .status,
    ).toBe(403);
    expect(
      (await app.request(URL, { headers: { ...headers, "sec-fetch-site": "cross-site" } })).status,
    ).toBe(403);
    for (const path of [
      `/chat-images/${BOT_ID}/not-an-image`,
      `/chat-images/${BOT_ID}/..%2Fsecret`,
      `/chat-images/..%2Fbot/${IMAGE_ID}`,
      `/chat-images/unknown-bot/${IMAGE_ID}`,
    ]) {
      expect((await app.request(path, { headers })).status).toBe(404);
    }
    expect(read).not.toHaveBeenCalled();
  });

  it("rechecks logout after a pending storage read", async () => {
    const { app, services, headers, owner, images } = await harness();
    const saved = await images.get(BOT_ID, IMAGE_ID);
    vi.spyOn(images, "get").mockImplementationOnce(async () => {
      await logout(services, owner.session.token);
      return saved;
    });
    const response = await app.request(URL, { headers });
    expect(response.status).toBe(401);
    expect(response.headers.get("content-type")).not.toBe("image/png");
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("rejects expired sessions and ownership changes during a read", async () => {
    const { app, services, headers, owner, other, images } = await harness();
    const saved = await images.get(BOT_ID, IMAGE_ID);
    const bot = await services.repos.bots.findById(BOT_ID);
    if (!bot) throw new Error("Missing test bot");
    vi.spyOn(images, "get").mockImplementationOnce(async () => {
      await services.repos.bots.create({ ...bot, userId: other.user.id });
      return saved;
    });
    expect((await app.request(URL, { headers })).status).toBe(404);
    const session = await services.repos.sessions.findByTokenHash(
      hashSessionToken(owner.session.token),
    );
    if (!session) throw new Error("Missing test session");
    await services.repos.sessions.create({ ...session, expiresAt: new Date(0) });
    expect((await app.request(URL, { headers })).status).toBe(401);
  });

  it("returns a private 404 for deleted, corrupt or oversized images", async () => {
    const { app, headers, images } = await harness();
    const image = {
      id: IMAGE_ID,
      mediaType: "image/png" as const,
      width: 1,
      height: 1,
      bytes: PNG,
    };
    const invalid: Awaited<ReturnType<ChatImageStore["get"]>>[] = [
      null,
      { ...image, id: "00000000-0000-4000-8000-000000000099" },
      { ...image, width: 8_192 },
      { ...image, mediaType: "text/html" as ChatImageMediaType },
      { ...image, bytes: new Uint8Array(CHAT_IMAGE_MAX_BYTES + 1) },
      { ...image, bytes: new TextEncoder().encode("<svg>invalid</svg>") },
    ];
    const get = vi.spyOn(images, "get");
    for (const result of invalid) {
      get.mockResolvedValueOnce(result);
      const response = await app.request(URL, { headers });
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: "not found" });
      expect(response.headers.get("cache-control")).toBe("no-store");
    }
    get.mockRestore();
    await images.delete(BOT_ID, IMAGE_ID);
    expect((await app.request(URL, { headers })).status).toBe(404);
  });
});
