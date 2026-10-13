import { createHash } from "node:crypto";
import type { AgentMailbox } from "@hush/contracts";
import { AgentMailThreadMessagesSchema, AgentMailThreadsSchema } from "@hush/contracts";
import type { AgentMailProvider, AgentMailScope } from "@hush/core";
import { AgentMailNotFoundError, AgentMailProviderError, createBotLocks } from "@hush/core";
import * as z from "zod";

/** One outbound message from the workspace's assigned inbox; the address is used once and never kept. */
export interface AgentMailSendInput {
  to: string;
  subject: string;
  text: string;
  /** The provider's id of the message this answers, so the reply threads. */
  inReplyTo?: string;
  /** Repeats with the same key send once: the first message id is returned again. */
  idempotencyKey: string;
}
export interface AgentMailSender {
  send(scope: AgentMailScope, input: AgentMailSendInput): Promise<{ messageId: string }>;
}

const ORIGIN = "https://api.agentmail.to/v0";
const opaque = (value: string) => createHash("sha256").update(value).digest("hex");
const podClientId = (scope: AgentMailScope) => `hush-workspace-${opaque(scope.workspaceId)}`;
const inboxClientId = (scope: AgentMailScope) =>
  `hush-workspace-mailbox-${opaque(scope.workspaceId)}`;
const identifier = z.string().min(1).max(1000);
const cursor = z.string().min(1).max(4000).optional();
const podSchema = z.object({ pod_id: identifier, client_id: identifier.optional() });
const inboxSchema = z.object({
  pod_id: identifier,
  inbox_id: identifier,
  email: z.string().min(1).max(320).optional(),
});
type Inbox = z.infer<typeof inboxSchema>;
const podsSchema = z.object({ pods: z.array(podSchema).max(1000), next_page_token: cursor });
const inboxesSchema = z.object({
  inboxes: z.array(inboxSchema).max(1000),
  next_page_token: cursor,
});
const threadSchema = z.object({
  inbox_id: identifier,
  thread_id: identifier,
  subject: z.string().optional(),
  preview: z.string().optional(),
  senders: z.array(z.string()).default([]),
  recipients: z.array(z.string()).default([]),
  timestamp: z.string().datetime({ offset: true }),
  labels: z.array(z.string()).default([]),
});
const threadsSchema = z.object({
  threads: z.array(threadSchema).max(100),
  next_page_token: cursor,
});
const messageSchema = z.object({
  inbox_id: identifier,
  thread_id: identifier,
  message_id: identifier,
  from: z.string(),
  to: z.array(z.string()),
  text: z.string().optional(),
  extracted_text: z.string().optional(),
  preview: z.string().optional(),
  timestamp: z.string().datetime({ offset: true }),
});
const messagesSchema = z.object({
  inbox_id: identifier,
  thread_id: identifier,
  messages: z.array(messageSchema).max(100),
  next_page_token: cursor,
});
const sentSchema = z.object({ message_id: identifier });
const sendInputSchema = z.object({
  to: z
    .string()
    .trim()
    .min(3)
    .max(320)
    .refine((value) => value.includes("@") && !/[\s,;<>]/.test(value)),
  subject: z.string().trim().min(1).max(2000),
  text: z.string().min(1).max(200000),
  inReplyTo: identifier.optional(),
  idempotencyKey: z.string().min(1).max(200),
});
/** Sent message ids remembered per process, so a retried job never mails twice. */
const SENT_MAX = 1000;

function mailbox(inbox: Inbox): AgentMailbox {
  const address = inbox.email ?? (inbox.inbox_id.includes("@") ? inbox.inbox_id : null);
  if (!address || address.length > 320) throw new AgentMailProviderError();
  return { id: opaque(inbox.inbox_id), address };
}
function query(pageToken?: string): string {
  const parameters = new URLSearchParams({ limit: "50" });
  if (pageToken) parameters.set("page_token", pageToken);
  return parameters.toString();
}

async function responseText(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) throw new AgentMailProviderError();
  const decoder = new TextDecoder();
  let size = 0;
  let text = "";
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) return text + decoder.decode();
      size += chunk.value.byteLength;
      if (size > 2_000_000) {
        await reader.cancel();
        throw new AgentMailProviderError();
      }
      text += decoder.decode(chunk.value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
}

/**
 * Optional server adapter. It sends only through `send`, from the
 * workspace's own inbox, and never stores provider content or exposes
 * credentials.
 */
export function createAgentMailProvider(options: {
  apiKey: string;
  fetch?: typeof fetch;
}): AgentMailProvider & AgentMailSender {
  if (!options.apiKey.trim()) throw new AgentMailProviderError();
  const fetcher = options.fetch ?? fetch;
  const locks = createBotLocks();
  const podIds = new Map<string, string>();
  const sent = new Map<string, string>();
  async function request<T>(
    method: "GET" | "POST" | "PATCH",
    path: string,
    schema: z.ZodType<T>,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<T> {
    try {
      const response = await fetcher(`${ORIGIN}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${options.apiKey}`,
          "Content-Type": "application/json",
          ...headers,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(15000),
        redirect: "error",
      });
      if (response.status === 404) throw new AgentMailNotFoundError();
      if (!response.ok) throw new AgentMailProviderError();
      const text = await responseText(response);
      return schema.parse(JSON.parse(text));
    } catch (error) {
      if (error instanceof AgentMailNotFoundError || error instanceof AgentMailProviderError)
        throw error;
      throw new AgentMailProviderError();
    }
  }
  async function findPod(scope: AgentMailScope): Promise<string | null> {
    const clientId = podClientId(scope);
    const cached = podIds.get(clientId);
    if (cached) return cached;
    let page: string | undefined;
    const seen = new Set<string>();
    for (let count = 0; count < 100; count += 1) {
      const result = await request("GET", `/pods?${query(page)}`, podsSchema);
      const found = result.pods.find((pod) => pod.client_id === clientId);
      if (found) {
        podIds.set(clientId, found.pod_id);
        return found.pod_id;
      }
      page = result.next_page_token;
      if (!page) return null;
      if (seen.has(page)) throw new AgentMailProviderError();
      seen.add(page);
    }
    throw new AgentMailProviderError();
  }
  async function inboxes(scope: AgentMailScope): Promise<{ podId: string | null; items: Inbox[] }> {
    const podId = await findPod(scope);
    if (!podId) return { podId, items: [] };
    const items: Inbox[] = [];
    let page: string | undefined;
    const seen = new Set<string>();
    for (let count = 0; count < 100; count += 1) {
      const result = await request(
        "GET",
        `/pods/${encodeURIComponent(podId)}/inboxes?${query(page)}`,
        inboxesSchema,
      );
      if (result.inboxes.some((inbox) => inbox.pod_id !== podId))
        throw new AgentMailProviderError();
      items.push(...result.inboxes);
      page = result.next_page_token;
      if (!page) return { podId, items };
      if (seen.has(page)) throw new AgentMailProviderError();
      seen.add(page);
    }
    throw new AgentMailProviderError();
  }
  async function assigned(scope: AgentMailScope): Promise<Inbox | null> {
    if (!scope.mailboxId) return null;
    const { items } = await inboxes(scope);
    return items.find((inbox) => opaque(inbox.inbox_id) === scope.mailboxId) ?? null;
  }
  async function requireInbox(scope: AgentMailScope): Promise<Inbox> {
    const inbox = await assigned(scope);
    if (!inbox) throw new AgentMailNotFoundError();
    return inbox;
  }
  return {
    async get(scope) {
      const inbox = await assigned(scope);
      return inbox ? mailbox(inbox) : null;
    },
    async list(scope) {
      return (await inboxes(scope)).items.map(
        (inbox): AgentMailbox => ({
          ...mailbox(inbox),
        }),
      );
    },
    create(scope) {
      return locks.withLock(scope.workspaceId, async () => {
        const known = await assigned(scope);
        if (known) return mailbox(known);
        let podId = await findPod(scope);
        if (!podId) {
          const pod = await request("POST", "/pods", podSchema, { client_id: podClientId(scope) });
          if (pod.client_id !== podClientId(scope)) throw new AgentMailProviderError();
          podId = pod.pod_id;
          podIds.set(podClientId(scope), podId);
        }
        const inbox = await request(
          "POST",
          `/pods/${encodeURIComponent(podId)}/inboxes`,
          inboxSchema,
          {
            client_id: inboxClientId(scope),
          },
        );
        if (inbox.pod_id !== podId) throw new AgentMailProviderError();
        return mailbox(inbox);
      });
    },
    async threads(scope, pageToken) {
      const inbox = await requireInbox(scope);
      const result = await request(
        "GET",
        `/inboxes/${encodeURIComponent(inbox.inbox_id)}/threads?${query(pageToken)}`,
        threadsSchema,
      );
      if (result.threads.some((thread) => thread.inbox_id !== inbox.inbox_id))
        throw new AgentMailProviderError();
      return AgentMailThreadsSchema.parse({
        threads: result.threads.map((thread) => ({
          id: thread.thread_id,
          subject: (thread.subject ?? "").slice(0, 2000),
          preview: (thread.preview ?? "").slice(0, 4000),
          participants: [...new Set([...thread.senders, ...thread.recipients])]
            .slice(0, 100)
            .map((value) => value.slice(0, 1000)),
          updatedAt: thread.timestamp,
          unread: thread.labels.includes("unread"),
        })),
        ...(result.next_page_token ? { nextCursor: result.next_page_token } : {}),
      });
    },
    async thread(scope, threadId, pageToken) {
      const inbox = await requireInbox(scope);
      const result = await request(
        "GET",
        `/inboxes/${encodeURIComponent(inbox.inbox_id)}/threads/${encodeURIComponent(threadId)}?${query(pageToken)}`,
        messagesSchema,
      );
      if (
        result.inbox_id !== inbox.inbox_id ||
        result.thread_id !== threadId ||
        result.messages.some(
          (message) => message.inbox_id !== inbox.inbox_id || message.thread_id !== threadId,
        )
      )
        throw new AgentMailProviderError();
      return AgentMailThreadMessagesSchema.parse({
        messages: result.messages.map((message) => ({
          id: message.message_id,
          from: message.from.slice(0, 1000),
          to: message.to.slice(0, 100).map((value) => value.slice(0, 1000)),
          text: (message.extracted_text ?? message.text ?? message.preview ?? "").slice(0, 200000),
          createdAt: message.timestamp,
        })),
        ...(result.next_page_token ? { nextCursor: result.next_page_token } : {}),
      });
    },
    async send(scope, input) {
      const parsed = sendInputSchema.safeParse(input);
      if (!parsed.success) throw new AgentMailProviderError();
      const message = parsed.data;
      // Serialised per workspace so two retries of one job cannot both miss the sent map.
      return locks.withLock(scope.workspaceId, async () => {
        const inbox = await requireInbox(scope);
        const key = `${inbox.inbox_id}\n${message.idempotencyKey}`;
        const known = sent.get(key);
        if (known) return { messageId: known };
        const result = await request(
          "POST",
          `/inboxes/${encodeURIComponent(inbox.inbox_id)}/messages/send`,
          sentSchema,
          {
            to: [message.to],
            subject: message.subject,
            text: message.text,
            ...(message.inReplyTo
              ? { in_reply_to: message.inReplyTo, references: [message.inReplyTo] }
              : {}),
          },
          { "Idempotency-Key": message.idempotencyKey },
        );
        if (sent.size >= SENT_MAX) sent.delete(sent.keys().next().value as string);
        sent.set(key, result.message_id);
        return { messageId: result.message_id };
      });
    },
  };
}
