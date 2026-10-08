import { createHash } from "node:crypto";
import type { AgentCardGate } from "@hush/contracts";
import { AgentCardGateSchema, AgentCardStatusSchema } from "@hush/contracts";
import type { AgentCardProvider, ProviderAgentCard } from "@hush/core";
import { AgentCardsError } from "@hush/core";

const API = "https://api.agentcard.sh";
const MCP = "https://mcp.agentcard.sh/mcp";
const BODY_LIMIT = 2_000_000;
const TIMEOUT_MS = 20_000;
type ObjectValue = Record<string, unknown>;
interface OrgAuthorization {
  token: string;
  expiresAt: number;
  organizationId: string;
  testMode: boolean;
}
interface McpSession {
  token: string;
  sessionId: string | null;
  protocol: string;
}

function object(value: unknown): ObjectValue {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new AgentCardsError("unavailable");
  return value as ObjectValue;
}
function text(value: unknown): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 2048)
    throw new AgentCardsError("unavailable");
  return value;
}
function cents(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
    throw new AgentCardsError("unavailable");
  return value;
}

/** Only provider-hosted setup pages are allowed to leave this adapter. */
function hostedUrl(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  const url = new URL(text(value));
  const host = url.hostname.toLowerCase();
  const allowed =
    host === "agentcard.sh" ||
    host.endsWith(".agentcard.sh") ||
    host === "in.sumsub.com" ||
    host === "checkout.stripe.com";
  if (!allowed || url.protocol !== "https:" || url.username || url.password || url.port) {
    throw new AgentCardsError("unavailable");
  }
  return url.href;
}

function cardSummary(value: unknown): ProviderAgentCard {
  const row = object(value);
  const last4 = text(row.last4);
  if (!/^\d{4}$/.test(last4)) throw new AgentCardsError("unavailable");
  const rawStatus = typeof row.status === "string" ? row.status.toLowerCase() : "unknown";
  const status = AgentCardStatusSchema.safeParse(rawStatus);
  return {
    id: text(row.id),
    accountId: text(row.cardholderId),
    last4,
    expiry: typeof row.expiry === "string" && row.expiry.length <= 16 ? row.expiry : null,
    limitCents: cents(row.spendLimitCents),
    balanceCents: cents(row.balanceCents),
    status: status.success ? status.data : "unknown",
    type: row.type === "single_use" || row.type === "multi_use" ? row.type : null,
  };
}

export interface AgentCardProviderOptions {
  clientId: string;
  clientSecret: string;
  expectedMode?: "sandbox" | "production";
  fetch?: typeof globalThis.fetch;
  now?: () => number;
}

/** Agentcard Issuing. No PAN/CVC endpoint or arbitrary MCP tool is exposed. */
export function createAgentCardProvider(options: AgentCardProviderOptions): AgentCardProvider {
  const request = options.fetch ?? globalThis.fetch;
  const now = options.now ?? Date.now;
  const expectedTestMode = options.expectedMode !== "production";
  let auth: OrgAuthorization | null = null;
  let authPending: Promise<OrgAuthorization> | null = null;
  let session: McpSession | null = null;
  let sessionPending: Promise<McpSession> | null = null;
  let requestId = 0;

  async function readResponse(response: Response, expectedId?: unknown): Promise<ObjectValue> {
    if (!response.ok) throw new AgentCardsError("unavailable");
    const reader = response.body?.getReader();
    if (!reader) throw new AgentCardsError("unavailable");
    const decoder = new TextDecoder();
    const isStream = response.headers.get("content-type")?.includes("text/event-stream");
    let value = "";
    let size = 0;
    function streamFrame(frame: string): ObjectValue | null {
      const data = frame
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trimStart())
        .join("\n");
      if (!data) return null;
      const candidate = object(JSON.parse(data));
      return ("result" in candidate || "error" in candidate) &&
        (expectedId === undefined || candidate.id === expectedId)
        ? candidate
        : null;
    }
    try {
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        size += chunk.value.byteLength;
        if (size > BODY_LIMIT) throw new AgentCardsError("unavailable");
        value += decoder.decode(chunk.value, { stream: true });
        if (isStream) {
          const frames = value.split(/\r?\n\r?\n/);
          value = frames.pop() ?? "";
          for (const frame of frames) {
            const result = streamFrame(frame);
            if (result) return result;
          }
        }
      }
      value += decoder.decode();
      if (isStream) {
        const result = streamFrame(value);
        if (result) return result;
        throw new AgentCardsError("unavailable");
      }
      return object(JSON.parse(value));
    } finally {
      await reader.cancel().catch(() => {});
    }
  }

  async function authorize(): Promise<OrgAuthorization> {
    if (auth && auth.expiresAt > now()) return auth;
    if (authPending) return authPending;
    authPending = (async () => {
      const response = await request(`${API}/api/v2/oauth/token`, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "client_credentials",
          client_id: options.clientId,
          client_secret: options.clientSecret,
        }),
      });
      const granted = await readResponse(response);
      const token = text(granted.access_token);
      const identity = await readResponse(
        await request(`${API}/api/v2`, {
          redirect: "error",
          signal: AbortSignal.timeout(TIMEOUT_MS),
          headers: { Authorization: `Bearer ${token}` },
        }),
      );
      if (identity.test_mode !== expectedTestMode) throw new AgentCardsError("unavailable");
      const duration =
        typeof granted.expires_in === "number" ? Math.min(granted.expires_in, 3600) : 3600;
      auth = {
        token,
        organizationId: text(identity.organization_id),
        testMode: expectedTestMode,
        expiresAt: now() + Math.max(0, duration - 60) * 1000,
      };
      session = null;
      return auth;
    })();
    try {
      return await authPending;
    } finally {
      authPending = null;
    }
  }

  async function rpc(
    body: ObjectValue,
    credential: { token: string; sessionId?: string | null; protocol?: string },
    notification = false,
  ) {
    const response = await request(MCP, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: {
        Authorization: `Bearer ${credential.token}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        ...(credential.sessionId ? { "Mcp-Session-Id": credential.sessionId } : {}),
        ...(credential.protocol ? { "MCP-Protocol-Version": credential.protocol } : {}),
      },
      body: JSON.stringify({ jsonrpc: "2.0", ...body }),
    });
    if (response.status === 401) {
      auth = null;
      session = null;
    }
    if (!response.ok) throw new AgentCardsError("unavailable");
    if (notification) {
      await response.body?.cancel();
      return { result: {}, sessionId: null };
    }
    const envelope = await readResponse(response, body.id);
    if (envelope.error || (body.id !== undefined && envelope.id !== body.id))
      throw new AgentCardsError("unavailable");
    return { result: object(envelope.result), sessionId: response.headers.get("mcp-session-id") };
  }

  async function connectedSession(): Promise<McpSession> {
    const credential = await authorize();
    if (session?.token === credential.token) return session;
    if (sessionPending) return sessionPending;
    sessionPending = (async () => {
      const response = await rpc(
        {
          id: ++requestId,
          method: "initialize",
          params: {
            protocolVersion: "2025-03-26",
            capabilities: {},
            clientInfo: { name: "hush", version: "0.1.0" },
          },
        },
        credential,
      );
      const protocol = text(response.result.protocolVersion);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(protocol)) throw new AgentCardsError("unavailable");
      const next = { token: credential.token, sessionId: response.sessionId, protocol };
      await rpc({ method: "notifications/initialized" }, next, true);
      session = next;
      return next;
    })();
    try {
      return await sessionPending;
    } finally {
      sessionPending = null;
    }
  }

  async function tool(name: string, args: ObjectValue) {
    const connection = await connectedSession();
    const { result } = await rpc(
      { id: ++requestId, method: "tools/call", params: { name, arguments: args } },
      connection,
    );
    const checked = (value: unknown): ObjectValue => {
      const parsed = object(value);
      // Readiness is an actionable typed result, even when an MCP server marks it as an error.
      if (
        result.isError &&
        !(name === "create_card" && AgentCardGateSchema.safeParse(parsed.status).success)
      ) {
        throw new AgentCardsError("unavailable");
      }
      return parsed;
    };
    if (result.structuredContent) return checked(result.structuredContent);
    if (Array.isArray(result.content)) {
      for (const block of result.content) {
        const item = object(block);
        if (item.type !== "text" || typeof item.text !== "string") continue;
        try {
          return checked(JSON.parse(item.text));
        } catch {
          /* Human text is never returned. */
        }
      }
    }
    throw new AgentCardsError("unavailable");
  }

  async function safe<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (
        error instanceof AgentCardsError &&
        (error.code === "sandbox_verification_pending" || error.code === "sandbox_payment_pending")
      )
        throw error;
      throw new AgentCardsError("unavailable");
    }
  }

  return {
    info: () =>
      safe(async () => {
        const { organizationId, testMode } = await authorize();
        return { organizationId, testMode };
      }),
    provisionSandboxAccount: (externalUserId) =>
      safe(async () => {
        const identity = await authorize();
        // This must remain a second check even with production-configured adapters.
        // Synthetic identities and simulated funding are never sent in live mode.
        if (!identity.testMode || !externalUserId) throw new AgentCardsError("unavailable");
        const scope = await tool("whoami", {});
        if (scope.mode !== "sandbox" || scope.organizationId !== identity.organizationId)
          throw new AgentCardsError("unavailable");
        const fixtureId = createHash("sha256")
          .update(`hush-sandbox-v1:${externalUserId}`)
          .digest("hex")
          .slice(0, 48);
        const holder = await tool("create_cardholder", {
          first_name: "Hush",
          last_name: "Sandbox",
          date_of_birth: "2000-01-01",
          email: `hush-${fixtureId}@example.com`,
        });
        if (holder.identityMismatch === true) throw new AgentCardsError("unavailable");
        const accountId = text(holder.cardholderId);
        if (!/^[a-zA-Z0-9_-]{1,128}$/.test(accountId)) throw new AgentCardsError("unavailable");
        const verified = await tool("start_cardholder_kyc", { cardholder_id: accountId });
        if (["pending", "not_started", "requires_input"].includes(String(verified.status)))
          throw new AgentCardsError("sandbox_verification_pending");
        if (verified.status !== "verified") throw new AgentCardsError("unavailable");
        const funded = await tool("setup_cardholder_payment_method", {
          cardholder_id: accountId,
        });
        if (funded.status === "pending" || funded.status === "requires_action")
          throw new AgentCardsError("sandbox_payment_pending");
        if (funded.status !== "attached") throw new AgentCardsError("unavailable");
        return { accountId };
      }),
    setup: (input) =>
      safe(async () => {
        const result = await tool("create_onboarding_session", {
          return_url: input.returnUrl,
          external_user_id: input.externalUserId,
          state: input.state,
        });
        const url = hostedUrl(result.url);
        if (!url) throw new AgentCardsError("unavailable");
        return { id: text(result.sessionId), url };
      }),
    setupStatus: (sessionId) =>
      safe(async () => {
        const result = await tool("get_onboarding_session", { session_id: sessionId });
        const status = result.status;
        if (
          status !== "pending" &&
          status !== "verified" &&
          status !== "completed" &&
          status !== "expired"
        )
          throw new AgentCardsError("unavailable");
        return { status, accountId: status === "completed" ? text(result.cardholderId) : null };
      }),
    continueSetup: (accountId, step) =>
      safe(async () => {
        const result = await tool(
          step === "verification" ? "start_cardholder_kyc" : "setup_cardholder_payment_method",
          { cardholder_id: accountId },
        );
        return {
          url: hostedUrl(step === "verification" ? result.verificationUrl : result.checkoutUrl),
          complete: result.status === "verified" || result.status === "attached",
        };
      }),
    list: (accountId) =>
      safe(async () => {
        const cards: ProviderAgentCard[] = [];
        for (let offset = 0; offset < 1000; offset += 100) {
          const result = await tool("list_cards", { cardholder_id: accountId, limit: 100, offset });
          if (!Array.isArray(result.cards)) throw new AgentCardsError("unavailable");
          cards.push(
            ...result.cards.map(cardSummary).filter((card) => card.accountId === accountId),
          );
          if (
            result.cards.length < 100 ||
            (typeof result.total === "number" && offset + 100 >= result.total)
          )
            return cards;
        }
        // Do not silently represent a partial list as the complete account.
        throw new AgentCardsError("unavailable");
      }),
    get: (cardId) =>
      safe(async () => cardSummary((await tool("get_card", { card_id: cardId })).card)),
    create: (input) =>
      safe(async () => {
        const result = await tool("create_card", {
          cardholder_id: input.accountId,
          amount_cents: input.amountCents,
          type: input.type,
          funds_source: "onramp_flow",
          idempotency_key: input.idempotencyKey,
        });
        if (result.status === "created")
          return {
            cardId: text(result.cardId),
            gate: null,
            actionUrl: null,
            retryAfterSeconds: null,
          };
        const parsedGate = AgentCardGateSchema.safeParse(result.status);
        const gate: AgentCardGate = parsedGate.success ? parsedGate.data : "unavailable";
        const retryAfterSeconds =
          typeof result.retryAfterSeconds === "number" &&
          Number.isSafeInteger(result.retryAfterSeconds) &&
          result.retryAfterSeconds > 0
            ? result.retryAfterSeconds
            : null;
        return {
          cardId: null,
          gate,
          actionUrl: hostedUrl(result.verificationUrl),
          retryAfterSeconds,
        };
      }),
  };
}
