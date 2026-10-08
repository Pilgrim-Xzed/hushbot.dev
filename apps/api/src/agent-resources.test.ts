import { describe, expect, it } from "vitest";
import { resolveAgentResources } from "./agent-resources.js";

describe("optional agent resources", () => {
  it("is entirely disabled in the offline first-run configuration", () => {
    expect(resolveAgentResources({})).toEqual({
      mailProvider: null,
      cardProvider: null,
      cardReturnUrl: null,
      secrets: [],
    });
  });

  it("constructs optional adapters without making provider requests", () => {
    const config = resolveAgentResources({
      AGENTMAIL_API_KEY: "fixture-mail-key",
      AGENTCARD_CLIENT_ID: "fixture-client",
      AGENTCARD_CLIENT_SECRET: "fixture-secret",
      AGENTCARD_RETURN_URL: "http://127.0.0.1:5175/",
    });
    expect(config.mailProvider).not.toBeNull();
    expect(config.cardProvider).not.toBeNull();
    expect(config.secrets).toEqual(["fixture-mail-key", "fixture-secret"]);
  });

  it("will not enable real cards with volatile repositories", () => {
    const credentials = {
      AGENTCARD_CLIENT_ID: "fixture-client",
      AGENTCARD_CLIENT_SECRET: "fixture-secret",
      AGENTCARD_MODE: "production",
    };
    expect(() => resolveAgentResources(credentials)).toThrow("persistent Prisma");
    expect(() => resolveAgentResources({ ...credentials, HUSH_REPOS: "memory" })).toThrow(
      "persistent Prisma",
    );
    expect(
      resolveAgentResources({ ...credentials, HUSH_REPOS: "prisma" }).cardProvider,
    ).not.toBeNull();
  });

  it("rejects incomplete credentials and unsafe redirect configuration without exposing values", () => {
    expect(() => resolveAgentResources({ AGENTCARD_CLIENT_SECRET: "fixture-secret" })).toThrow(
      "both client credentials",
    );
    expect(() => resolveAgentResources({ AGENTCARD_MODE: "unexpected" })).toThrow(
      "sandbox or production",
    );
    for (const url of [
      "javascript:alert(1)",
      "http://example.com/",
      "https://name:password@example.com/",
    ]) {
      expect(() => resolveAgentResources({ AGENTCARD_RETURN_URL: url })).toThrow(
        "valid registered return URL",
      );
    }
    expect(() =>
      resolveAgentResources({
        AGENTCARD_MODE: "production",
        AGENTCARD_RETURN_URL: "http://localhost:5175/",
      }),
    ).toThrow("valid registered return URL");
  });
});
