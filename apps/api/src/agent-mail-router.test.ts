import type { AgentMailProvider } from "@hush/core";
import { createMemoryRepos, hashSessionToken } from "@hush/core";
import { createRouterClient } from "@orpc/server";
import { describe, expect, it, vi } from "vitest";
import { createAgentMailRouter } from "./agent-mail-router.js";

async function setup(configured = true, token: string | undefined = "fake-session") {
  const repos = createMemoryRepos();
  const now = () => new Date("2026-01-01T12:00:00.000Z");
  await repos.users.create({
    id: "owner",
    accountHash: "fake-hash",
    backupConfirmedAt: null,
    createdAt: now(),
  });
  await repos.sessions.create({
    userId: "owner",
    tokenHash: hashSessionToken("fake-session"),
    createdAt: now(),
    expiresAt: new Date("2026-01-31T12:00:00.000Z"),
  });
  const mailbox = { id: "a".repeat(64), address: "helper@example.test" };
  const provider: AgentMailProvider = {
    get: vi.fn(async () => mailbox),
    list: vi.fn(async () => [mailbox]),
    create: vi.fn(async () => mailbox),
    threads: vi.fn(async () => ({ threads: [] })),
    thread: vi.fn(async () => ({ messages: [] })),
  };
  const cookies = { token, set: vi.fn(), clear: vi.fn() };
  await repos.agentMailBindings.claim({ workspaceId: "owner", mailboxId: mailbox.id }, null);
  const router = createAgentMailRouter({ repos, now, mailProvider: configured ? provider : null });
  const client = createRouterClient(router, { context: { cookies, clientAddress: undefined } });
  return { client, provider, cookies };
}

describe("agent mail router", () => {
  it("authenticates before calling the optional integration", async () => {
    const { client, provider, cookies } = await setup(true, "stale-session");
    await expect(client.get()).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(cookies.clear).toHaveBeenCalledOnce();
    expect(provider.get).not.toHaveBeenCalled();
  });
  it("supports disconnected state, but rejects writes without configuration", async () => {
    const { client } = await setup(false);
    expect(await client.get()).toEqual({ available: false, mailbox: null });
    await expect(client.create()).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
  });
  it("opens a shared workspace mailbox without requiring any bots", async () => {
    const { client, provider } = await setup();
    expect(await client.get()).toMatchObject({ available: true, mailbox: { id: "a".repeat(64) } });
    await client.threads({});
    await client.thread({ threadId: "thread-a" });
    expect(provider.get).toHaveBeenCalledWith({ workspaceId: "owner", mailboxId: "a".repeat(64) });
    expect(provider.threads).toHaveBeenCalledWith(
      { workspaceId: "owner", mailboxId: "a".repeat(64) },
      undefined,
    );
    expect(provider.thread).toHaveBeenCalledWith(
      { workspaceId: "owner", mailboxId: "a".repeat(64) },
      "thread-a",
      undefined,
    );
  });
  it("returns fixed errors without provider content or credentials", async () => {
    const { client, provider } = await setup();
    vi.mocked(provider.get).mockRejectedValueOnce(new Error("sensitive provider response"));
    await expect(client.get()).rejects.toMatchObject({
      code: "BAD_GATEWAY",
      message: "Mail service unavailable",
    });
  });
});
