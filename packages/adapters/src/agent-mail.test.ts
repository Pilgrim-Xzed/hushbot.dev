import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { createAgentMailProvider } from "./agent-mail.js";

const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const address = "helper@example.test";
const mailboxId = hash(address);
const scope = { workspaceId: "workspace-one", mailboxId };
const podClient = `hush-workspace-${hash(scope.workspaceId)}`;
const stamp = "2026-01-02T00:00:00.000Z";
type FakeInbox = {
  pod_id: string;
  inbox_id: string;
  email: string;
  metadata: Record<string, string>;
};

function harness(options: { existing?: boolean; assigned?: boolean; sendStatus?: number } = {}) {
  let podExists = options.existing ?? true;
  let sends = 0;
  const inboxes: FakeInbox[] = podExists
    ? [
        {
          pod_id: "pod-one",
          inbox_id: address,
          email: address,
          metadata: options.assigned === false ? {} : { hush_bot_id: "legacy-bot" },
        },
      ]
    : [];
  const calls: {
    method: string;
    url: URL;
    body: Record<string, unknown> | undefined;
    headers: Headers;
  }[] = [];
  const fetcher = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const body = init?.body
      ? (JSON.parse(String(init.body)) as Record<string, unknown>)
      : undefined;
    calls.push({ method, url, body, headers: new Headers(init?.headers) });
    const json = (data: unknown) => new Response(JSON.stringify(data), { status: 200 });
    if (url.pathname === "/v0/pods" && method === "GET")
      return json({
        pods: podExists
          ? [
              { pod_id: "pod-other", client_id: "other" },
              { pod_id: "pod-one", client_id: podClient },
            ]
          : [],
      });
    if (url.pathname === "/v0/pods" && method === "POST") {
      podExists = true;
      return json({ pod_id: "pod-one", client_id: body?.client_id });
    }
    if (url.pathname === "/v0/pods/pod-one/inboxes" && method === "GET") return json({ inboxes });
    if (url.pathname === "/v0/pods/pod-one/inboxes" && method === "POST") {
      const inbox = { pod_id: "pod-one", inbox_id: address, email: address, metadata: {} };
      inboxes.push(inbox);
      return json(inbox);
    }
    if (url.pathname.startsWith("/v0/pods/pod-one/inboxes/") && method === "PATCH") {
      const id = decodeURIComponent(url.pathname.split("/").at(-1)!);
      const inbox = inboxes.find((item) => item.inbox_id === id)!;
      Object.assign(inbox.metadata, body?.metadata);
      return json(inbox);
    }
    if (url.pathname === `/v0/inboxes/${encodeURIComponent(address)}/threads`)
      return json({
        threads: [
          {
            inbox_id: address,
            thread_id: "thread-one",
            subject: "A draft",
            preview: "For review",
            senders: ["sender@example.test"],
            recipients: [address],
            labels: ["unread"],
            timestamp: stamp,
          },
        ],
        next_page_token: "older",
      });
    if (url.pathname === `/v0/inboxes/${encodeURIComponent(address)}/threads/thread-one`)
      return json({
        inbox_id: address,
        thread_id: "thread-one",
        messages: [
          {
            inbox_id: address,
            thread_id: "thread-one",
            message_id: "message-one",
            from: "sender@example.test",
            to: [address],
            timestamp: stamp,
            text: "Full history",
            extracted_text: "New reply",
            html: '<img src="https://tracker.example.test/pixel">',
          },
        ],
        next_page_token: "older-message",
      });
    if (
      url.pathname === `/v0/inboxes/${encodeURIComponent(address)}/messages/send` &&
      method === "POST"
    ) {
      if (options.sendStatus && options.sendStatus !== 200)
        return new Response("sensitive provider error", { status: options.sendStatus });
      sends += 1;
      return json({ message_id: `sent-${sends}`, thread_id: "thread-one" });
    }
    return new Response("sensitive provider error", { status: 500 });
  });
  return {
    provider: createAgentMailProvider({ apiKey: "fake-test-key", fetch: fetcher }),
    fetcher,
    calls,
    inboxes,
  };
}

describe("AgentMail server adapter", () => {
  it("reads without provisioning anything and returns hashed inbox handles", async () => {
    const { provider, calls } = harness();
    expect(await provider.get(scope)).toEqual({ id: mailboxId, address });
    expect(await provider.list(scope)).toEqual([{ id: mailboxId, address }]);
    expect(calls.every((call) => call.method === "GET")).toBe(true);
    expect(calls.every((call) => call.url.origin === "https://api.agentmail.to")).toBe(true);
    expect(
      calls.every((call) => call.headers.get("Authorization") === "Bearer fake-test-key"),
    ).toBe(true);
  });
  it("returns no mailbox on a fresh workspace without any POST", async () => {
    const { provider, calls } = harness({ existing: false });
    expect(await provider.get(scope)).toBeNull();
    expect(await provider.list(scope)).toEqual([]);
    expect(calls.every((call) => call.method === "GET")).toBe(true);
  });
  it("provisions only on request with deterministic opaque IDs and no display name", async () => {
    const { provider, calls } = harness({ existing: false });
    const [first, second] = await Promise.all([provider.create(scope), provider.create(scope)]);
    expect(first).toEqual({ id: mailboxId, address });
    expect(second).toEqual(first);
    const writes = calls.filter((call) => call.method === "POST");
    expect(writes).toHaveLength(2);
    expect(writes[0]!.body).toEqual({ client_id: podClient });
    expect(writes[1]!.body).toEqual({
      client_id: `hush-workspace-mailbox-${hash(scope.workspaceId)}`,
    });
  });
  it("never trusts remote assignment metadata or mutates unrelated provider metadata", async () => {
    const { provider, inboxes, calls } = harness({ assigned: false });
    inboxes[0]!.metadata = { hush_bot_id: "legacy-bot", unrelated: "keep" };
    expect(await provider.get({ workspaceId: scope.workspaceId })).toBeNull();
    expect(calls).toHaveLength(0);
    expect(await provider.get({ ...scope, mailboxId: "f".repeat(64) })).toBeNull();
    expect(calls.some((call) => call.method === "PATCH")).toBe(false);
    expect(inboxes[0]!.metadata).toEqual({ hush_bot_id: "legacy-bot", unrelated: "keep" });
  });
  it("reads threads and text-only messages with pagination and no HTML leakage", async () => {
    const { provider, calls } = harness();
    expect(await provider.threads(scope, "older & token")).toEqual({
      threads: [
        {
          id: "thread-one",
          subject: "A draft",
          preview: "For review",
          participants: ["sender@example.test", address],
          updatedAt: stamp,
          unread: true,
        },
      ],
      nextCursor: "older",
    });
    expect(await provider.thread(scope, "thread-one")).toEqual({
      messages: [
        {
          id: "message-one",
          from: "sender@example.test",
          to: [address],
          text: "New reply",
          createdAt: stamp,
        },
      ],
      nextCursor: "older-message",
    });
    expect(
      calls
        .find((call) => call.url.pathname.endsWith("/threads"))!
        .url.searchParams.get("page_token"),
    ).toBe("older & token");
    expect(calls.every((call) => call.method === "GET")).toBe(true);
  });
  it("rejects provider data from another pod or inbox", async () => {
    const { provider, inboxes } = harness();
    inboxes[0]!.pod_id = "foreign-pod";
    await expect(provider.get(scope)).rejects.toThrow("Mail service unavailable");
  });
  it("confines arbitrary thread lookups to the assigned inbox and validates nested message scope", async () => {
    const h = harness();
    const provider = createAgentMailProvider({
      apiKey: "test",
      fetch: async (input, init) => {
        const url = new URL(String(input));
        if (url.pathname.includes("/threads/")) {
          expect(url.pathname).toBe(
            `/v0/inboxes/${encodeURIComponent(address)}/threads/foreign-thread`,
          );
          return new Response(
            JSON.stringify({
              inbox_id: address,
              thread_id: "foreign-thread",
              messages: [
                {
                  inbox_id: "foreign@example.test",
                  thread_id: "foreign-thread",
                  message_id: "message",
                  from: "sender@example.test",
                  to: [address],
                  timestamp: stamp,
                  text: "Should not reach the client.",
                },
              ],
            }),
          );
        }
        return h.fetcher(input, init);
      },
    });
    await expect(provider.thread(scope, "foreign-thread")).rejects.toThrow(
      /^Mail service unavailable$/,
    );
  });
  it("cancels oversized provider bodies while reading, before JSON parsing", async () => {
    const cancel = vi.fn();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(2_000_001));
      },
      cancel,
    });
    const provider = createAgentMailProvider({
      apiKey: "test",
      fetch: async () => new Response(stream),
    });
    await expect(provider.list(scope)).rejects.toThrow(/^Mail service unavailable$/);
    expect(cancel).toHaveBeenCalledOnce();
  });
  it("drops provider failures and malformed payloads instead of exposing their bodies", async () => {
    for (const response of [
      new Response("private response", { status: 403 }),
      new Response('{"pods":"private response"}'),
    ]) {
      const provider = createAgentMailProvider({ apiKey: "test", fetch: async () => response });
      await expect(provider.get(scope)).rejects.toThrow(/^Mail service unavailable$/);
    }
    const provider = createAgentMailProvider({
      apiKey: "test",
      fetch: async () => {
        throw new Error("credential in network error");
      },
    });
    await expect(provider.get(scope)).rejects.toThrow(/^Mail service unavailable$/);
  });
  it("follows empty pages with cursors, but rejects looping pagination", async () => {
    let page = 0;
    const fetcher: typeof fetch = async () =>
      new Response(
        JSON.stringify(++page === 1 ? { pods: [], next_page_token: "next" } : { pods: [] }),
      );
    expect(await createAgentMailProvider({ apiKey: "test", fetch: fetcher }).get(scope)).toBeNull();
    expect(page).toBe(2);
    const looping: typeof fetch = async () =>
      new Response(JSON.stringify({ pods: [], next_page_token: "loop" }));
    await expect(
      createAgentMailProvider({ apiKey: "test", fetch: looping }).get(scope),
    ).rejects.toThrow(/^Mail service unavailable$/);
  });
});

describe("AgentMail send", () => {
  const message = {
    to: "owner@example.test",
    subject: "Draft for review",
    text: "The post is ready.",
    idempotencyKey: "item-one:send",
  };
  it("sends once per idempotency key from the assigned inbox, with the key on the wire", async () => {
    const { provider, calls } = harness();
    const first = await provider.send(scope, message);
    const second = await provider.send(scope, message);
    expect(first).toEqual({ messageId: "sent-1" });
    expect(second).toEqual(first);
    const sends = calls.filter((call) => call.method === "POST");
    expect(sends).toHaveLength(1);
    const call = sends[0]!;
    expect(call.url.pathname).toBe(`/v0/inboxes/${encodeURIComponent(address)}/messages/send`);
    expect(call.headers.get("Authorization")).toBe("Bearer fake-test-key");
    expect(call.headers.get("Idempotency-Key")).toBe(message.idempotencyKey);
    expect(call.body).toEqual({ to: [message.to], subject: message.subject, text: message.text });
    const third = await provider.send(scope, { ...message, idempotencyKey: "item-one:again" });
    expect(third).toEqual({ messageId: "sent-2" });
  });
  it("threads a reply through the message it answers", async () => {
    const { provider, calls } = harness();
    await provider.send(scope, { ...message, inReplyTo: "message-one" });
    expect(calls.at(-1)!.body).toMatchObject({
      in_reply_to: "message-one",
      references: ["message-one"],
    });
  });
  it("refuses bad input and an unassigned workspace without calling the provider", async () => {
    const { provider, calls } = harness();
    for (const bad of [
      { ...message, to: "not-an-address" },
      { ...message, to: "two@example.test, three@example.test" },
      { ...message, subject: "" },
      { ...message, text: "" },
      { ...message, idempotencyKey: "" },
    ]) {
      await expect(provider.send(scope, bad)).rejects.toThrow("Mail service unavailable");
    }
    expect(calls).toHaveLength(0);
    await expect(provider.send({ workspaceId: scope.workspaceId }, message)).rejects.toThrow(
      "Mailbox not found",
    );
    expect(calls).toHaveLength(0);
  });
  it("maps a provider failure to fixed text and does not remember it as sent", async () => {
    const { provider, calls } = harness({ sendStatus: 502 });
    const failure = await provider.send(scope, message).catch((error: Error) => error);
    expect((failure as Error).message).toBe("Mail service unavailable");
    expect(String(failure)).not.toContain("sensitive");
    await expect(provider.send(scope, message)).rejects.toThrow("Mail service unavailable");
    expect(calls.filter((call) => call.method === "POST")).toHaveLength(2);
  });
});
