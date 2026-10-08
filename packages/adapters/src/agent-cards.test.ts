import { describe, expect, it, vi } from "vitest";
import { createAgentCardProvider } from "./agent-cards.js";

const card = {
  id: "card-test",
  cardholderId: "holder-test",
  last4: "4242",
  expiry: "12/30",
  spendLimitCents: 5000,
  balanceCents: 4500,
  status: "OPEN",
  type: "multi_use",
};

function transport(
  options: {
    testMode?: boolean;
    sse?: boolean;
    toolError?: boolean;
    result?: (name: string, args: Record<string, unknown>) => unknown;
  } = {},
) {
  const calls: { url: string; body: Record<string, unknown>; headers: Headers }[] = [];
  const cancelled = vi.fn();
  const fetcher: typeof fetch = async (input, init) => {
    const url = String(input);
    const raw = String(init?.body ?? "");
    const body = raw.startsWith("{")
      ? JSON.parse(raw)
      : Object.fromEntries(new URLSearchParams(raw));
    calls.push({ url, body, headers: new Headers(init?.headers) });
    expect(init?.redirect).toBe("error");
    if (url.endsWith("/oauth/token"))
      return Response.json({ access_token: "fake-org-token", expires_in: 3600 });
    if (url.endsWith("/api/v2"))
      return Response.json({ organization_id: "test-org", test_mode: options.testMode ?? true });
    if (body.method === "notifications/initialized") return new Response(null, { status: 202 });
    let result: unknown;
    if (body.method === "initialize")
      result = { protocolVersion: "2025-03-26", serverInfo: { name: "fake" } };
    else {
      const value =
        options.result?.(body.params.name, body.params.arguments) ??
        (body.params.name === "list_cards" ? { cards: [card], total: 1 } : { card });
      result = {
        isError: options.toolError ?? false,
        structuredContent: value,
        content: [{ type: "text", text: "Provider commentary deliberately ignored." }],
      };
    }
    const reply = { jsonrpc: "2.0", id: body.id, result };
    if (options.sse) {
      const stream = new ReadableStream({
        start(controller) {
          const text = `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", method: "notifications/progress" })}\n\ndata: ${JSON.stringify(reply)}\n\n`;
          const bytes = new TextEncoder().encode(text);
          controller.enqueue(bytes.slice(0, 31));
          controller.enqueue(bytes.slice(31));
          // A valid response on a persistent stream must finish without waiting for EOF.
        },
        cancel: cancelled,
      });
      return new Response(stream, {
        headers: { "Content-Type": "text/event-stream", "Mcp-Session-Id": "fake-session" },
      });
    }
    return Response.json(reply, { headers: { "Mcp-Session-Id": "fake-session" } });
  };
  return { fetcher, calls, cancelled };
}

function toolParams(call: { body: Record<string, unknown> }) {
  return call.body.params as { name?: string; arguments: Record<string, unknown> } | undefined;
}

function provider(fetcher: typeof fetch, expectedMode?: "sandbox" | "production") {
  return createAgentCardProvider({
    clientId: "fake-client",
    clientSecret: "fake-secret",
    fetch: fetcher,
    expectedMode,
  });
}

describe("Agentcard Issuing adapter", () => {
  it("provisions only deterministic synthetic sandbox identities and returns an opaque binding", async () => {
    const { fetcher, calls } = transport({
      result: (name) => {
        if (name === "whoami") return { organizationId: "test-org", mode: "sandbox" };
        if (name === "create_cardholder")
          return { cardholderId: "sandbox-holder", email: "ignored@example.test" };
        if (name === "start_cardholder_kyc") return { status: "verified" };
        if (name === "setup_cardholder_payment_method") return { status: "attached" };
        throw new Error("Unexpected tool");
      },
    });
    const adapter = provider(fetcher);
    expect(await adapter.provisionSandboxAccount("opaque-owner")).toEqual({
      accountId: "sandbox-holder",
    });
    await adapter.provisionSandboxAccount("opaque-owner");
    await adapter.provisionSandboxAccount("another-owner");
    const holders = calls
      .filter((call) => toolParams(call)?.name === "create_cardholder")
      .map((call) => toolParams(call)!.arguments);
    expect(holders[0]).toEqual({
      first_name: "Hush",
      last_name: "Sandbox",
      date_of_birth: "2000-01-01",
      email: expect.stringMatching(/^hush-[a-f0-9]{48}@example\.com$/),
    });
    expect(holders[1]).toEqual(holders[0]);
    expect(holders[2]?.email).not.toBe(holders[0]?.email);
    expect(JSON.stringify(holders)).not.toContain("opaque-owner");
    expect(calls.some((call) => toolParams(call)?.name === "create_onboarding_session")).toBe(
      false,
    );
  });

  it("refuses automatic provisioning even when the adapter is intentionally configured for production", async () => {
    const { fetcher, calls } = transport({ testMode: false });
    await expect(
      provider(fetcher, "production").provisionSandboxAccount("opaque-owner"),
    ).rejects.toMatchObject({ code: "unavailable" });
    expect(calls.every((call) => !call.url.includes("mcp."))).toBe(true);
  });

  it.each([
    { organizationId: "test-org", mode: "production" },
    { organizationId: "other-org", mode: "sandbox" },
  ])("stops before mutations when MCP disagrees with the API credential scope", async (scope) => {
    const { fetcher, calls } = transport({ result: () => scope });
    await expect(provider(fetcher).provisionSandboxAccount("opaque-owner")).rejects.toMatchObject({
      code: "unavailable",
    });
    expect(
      calls
        .filter((call) => call.body.method === "tools/call")
        .map((call) => toolParams(call)!.name),
    ).toEqual(["whoami"]);
  });

  it.each(["identity", "verification", "payment"])(
    "stops sandbox provisioning at an unexpected %s gate",
    async (failure) => {
      const { fetcher, calls } = transport({
        result: (name) => {
          if (name === "whoami") return { organizationId: "test-org", mode: "sandbox" };
          if (name === "create_cardholder")
            return { cardholderId: "sandbox-holder", identityMismatch: failure === "identity" };
          if (name === "start_cardholder_kyc")
            return { status: failure === "verification" ? "pending" : "verified" };
          return { status: "pending", checkoutUrl: "https://checkout.stripe.com/unused" };
        },
      });
      await expect(provider(fetcher).provisionSandboxAccount("opaque-owner")).rejects.toMatchObject(
        {
          code:
            failure === "verification"
              ? "sandbox_verification_pending"
              : failure === "payment"
                ? "sandbox_payment_pending"
                : "unavailable",
        },
      );
      const mutations = calls.filter((call) => call.body.method === "tools/call");
      expect(mutations).toHaveLength(
        failure === "identity" ? 2 : failure === "verification" ? 3 : 4,
      );
    },
  );

  it("checks credential mode before MCP and drops all non-display fields", async () => {
    const extra = {
      ...card,
      credentials: { number: "4242424242424242", cvc: "123" },
      email: "fake@example.test",
      name: "Fake Person",
    };
    const { fetcher, calls } = transport({ result: () => ({ cards: [extra], total: 1 }) });
    const adapter = provider(fetcher);
    const [first, second] = await Promise.all([
      adapter.list("holder-test"),
      adapter.list("holder-test"),
    ]);
    expect(first).toEqual([
      {
        id: "card-test",
        accountId: "holder-test",
        last4: "4242",
        expiry: "12/30",
        limitCents: 5000,
        balanceCents: 4500,
        status: "open",
        type: "multi_use",
      },
    ]);
    expect(second).toEqual(first);
    expect(JSON.stringify(first)).not.toContain("4242424242424242");
    expect(JSON.stringify(first)).not.toContain("fake@example.test");
    expect(calls.filter((call) => call.url.endsWith("/oauth/token"))).toHaveLength(1);
    expect(calls.filter((call) => call.body.method === "initialize")).toHaveLength(1);
    const commands = calls.filter((call) => call.body.method === "tools/call");
    expect(commands[0]?.headers.get("Mcp-Session-Id")).toBe("fake-session");
    expect(
      commands.every((call) => JSON.stringify(call.body).includes('"cardholder_id":"holder-test"')),
    ).toBe(true);
  });

  it("rejects a production credential by default before any provider mutation", async () => {
    const { fetcher, calls } = transport({ testMode: false });
    await expect(
      provider(fetcher).create({
        accountId: "holder-test",
        amountCents: 5000,
        type: "multi_use",
        idempotencyKey: "stable-key",
      }),
    ).rejects.toMatchObject({ code: "unavailable" });
    expect(calls.every((call) => !call.url.includes("mcp."))).toBe(true);
    expect(await provider(fetcher, "production").info()).toEqual({
      organizationId: "test-org",
      testMode: false,
    });
  });

  it("stops persistent SSE readers as soon as the matching response arrives", async () => {
    const { fetcher, cancelled } = transport({ sse: true });
    expect((await provider(fetcher).list("holder-test"))[0]?.id).toBe("card-test");
    expect(cancelled).toHaveBeenCalledTimes(2);
  });

  it("uses issued-card MCP with a stable key and never calls the credential or attached-card endpoints", async () => {
    const { fetcher, calls } = transport({
      result: (name, args) => {
        expect(name).toBe("create_card");
        expect(args).toEqual({
          cardholder_id: "holder-test",
          amount_cents: 5000,
          type: "multi_use",
          funds_source: "onramp_flow",
          idempotency_key: "stable-key",
        });
        return { status: "created", cardId: "card-test", last4: "4242" };
      },
    });
    expect(
      await provider(fetcher).create({
        accountId: "holder-test",
        amountCents: 5000,
        type: "multi_use",
        idempotencyKey: "stable-key",
      }),
    ).toEqual({ cardId: "card-test", gate: null, actionUrl: null, retryAfterSeconds: null });
    expect(calls.some((call) => call.url.includes("/api/v2/cards"))).toBe(false);
    expect(calls.some((call) => JSON.stringify(call.body).includes("get_card_details"))).toBe(
      false,
    );
  });

  it("preserves readiness gates without leaking arbitrary provider text", async () => {
    const { fetcher } = transport({
      result: () => ({
        status: "deposit_confirming",
        retryAfterSeconds: 30,
        message: "fake-secret fake@example.test",
      }),
    });
    expect(
      await provider(fetcher).create({
        accountId: "holder-test",
        amountCents: 5000,
        type: "multi_use",
        idempotencyKey: "stable-key",
      }),
    ).toEqual({ cardId: null, gate: "deposit_confirming", actionUrl: null, retryAfterSeconds: 30 });
  });

  it("recognizes only allowlisted readiness statuses on MCP error results", async () => {
    const blocked = transport({
      toolError: true,
      result: () => ({ status: "insufficient_balance", message: "fake-secret fake@example.test" }),
    });
    const input = {
      accountId: "holder-test",
      amountCents: 5000,
      type: "multi_use" as const,
      idempotencyKey: "stable-key",
    };
    expect(await provider(blocked.fetcher).create(input)).toEqual({
      cardId: null,
      gate: "insufficient_balance",
      actionUrl: null,
      retryAfterSeconds: null,
    });
    const unexpected = transport({
      toolError: true,
      result: () => ({ status: "internal_error", message: "fake-secret fake@example.test" }),
    });
    await expect(provider(unexpected.fetcher).create(input)).rejects.toMatchObject({
      code: "unavailable",
      message: "Card operation unavailable",
    });
  });

  it("keeps contact details out of hosted-onboarding responses", async () => {
    const { fetcher } = transport({
      result: () => ({
        status: "completed",
        cardholderId: "holder-test",
        email: "fake@example.test",
      }),
    });
    expect(await provider(fetcher).setupStatus("setup-test")).toEqual({
      status: "completed",
      accountId: "holder-test",
    });
  });

  it.each([
    "http://app.agentcard.sh/setup",
    "https://evil.example.test/setup",
    "https://app.agentcard.sh.evil.example.test/setup",
    "https://fake:secret@app.agentcard.sh/setup",
  ])("rejects unsafe hosted URL %s", async (url) => {
    const { fetcher } = transport({ result: () => ({ sessionId: "setup-test", url }) });
    await expect(
      provider(fetcher).setup({
        returnUrl: "https://hush.example.test/return",
        externalUserId: "opaque",
        state: "opaque-state",
      }),
    ).rejects.toMatchObject({ code: "unavailable", message: "Card operation unavailable" });
  });

  it("sanitizes transport and invalid provider payload failures", async () => {
    const fetcher: typeof fetch = async () => {
      throw new Error("fake-secret fake@example.test");
    };
    await expect(provider(fetcher).info()).rejects.toMatchObject({
      message: "Card operation unavailable",
    });
    const { fetcher: malformed } = transport({
      result: () => ({ card: { ...card, last4: "full-card-number" } }),
    });
    await expect(provider(malformed).get("card-test")).rejects.toMatchObject({
      code: "unavailable",
    });
  });
});
