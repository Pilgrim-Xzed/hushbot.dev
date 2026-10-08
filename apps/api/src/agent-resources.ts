import { createAgentCardProvider, createAgentMailProvider } from "@hush/adapters";
import type { AgentCardProvider, AgentMailProvider } from "@hush/core";

export interface AgentResourcesConfig {
  mailProvider: AgentMailProvider | null;
  cardProvider: AgentCardProvider | null;
  cardReturnUrl: string | null;
  secrets: string[];
}

/** Optional integrations stay off until an operator configures them explicitly. */
export function resolveAgentResources(env: NodeJS.ProcessEnv): AgentResourcesConfig {
  const mailKey = env.AGENTMAIL_API_KEY?.trim() || null;
  const cardClientId = env.AGENTCARD_CLIENT_ID?.trim() || null;
  const cardSecret = env.AGENTCARD_CLIENT_SECRET?.trim() || null;
  if (Boolean(cardClientId) !== Boolean(cardSecret)) {
    throw new Error("Agentcard requires both client credentials");
  }
  const mode = env.AGENTCARD_MODE?.trim() || "sandbox";
  if (mode !== "sandbox" && mode !== "production") {
    throw new Error("AGENTCARD_MODE must be sandbox or production");
  }
  // Issuance retries and ownership bindings must survive process restarts
  // before any real money can be involved.
  if (cardSecret && mode === "production" && env.HUSH_REPOS !== "prisma") {
    throw new Error("Production agent cards require persistent Prisma repositories");
  }
  const cardReturnUrl = env.AGENTCARD_RETURN_URL?.trim() || null;
  if (cardReturnUrl) {
    let valid = false;
    try {
      const url = new URL(cardReturnUrl);
      const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
      valid =
        !url.username &&
        !url.password &&
        (url.protocol === "https:" || (mode === "sandbox" && local && url.protocol === "http:"));
    } catch {
      /* Fixed error below never includes the URL. */
    }
    if (!valid) throw new Error("Agentcard requires a valid registered return URL");
  }
  return {
    mailProvider: mailKey ? createAgentMailProvider({ apiKey: mailKey }) : null,
    cardProvider:
      cardClientId && cardSecret
        ? createAgentCardProvider({
            clientId: cardClientId,
            clientSecret: cardSecret,
            expectedMode: mode,
          })
        : null,
    cardReturnUrl,
    secrets: [mailKey, cardSecret].filter((value): value is string => value !== null),
  };
}
