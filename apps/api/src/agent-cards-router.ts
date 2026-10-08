import { agentCardsContract } from "@hush/contracts";
import type { AgentCardProvider, Repos } from "@hush/core";
import {
  AgentCardsError,
  agentCardsStatus,
  assignAgentCard,
  authenticate,
  BotNotFoundError,
  continueAgentCardsSetup,
  createAgentCard,
  createBotLocks,
  ensureSandboxAgentCard,
  listAgentCards,
  refreshAgentCardsSetup,
  setupAgentCards,
} from "@hush/core";
import { implement, ORPCError } from "@orpc/server";
import type { RequestContext } from "./router.js";

export function createAgentCardsRouter(deps: {
  repos: Repos;
  now: () => Date;
  cardProvider: AgentCardProvider | null;
  returnUrl: string | null;
}) {
  const services = { ...deps, locks: createBotLocks() };
  const os = implement(agentCardsContract).$context<RequestContext>();
  const authed = os.use(async ({ context, next }) => {
    const token = context.cookies.token;
    if (!token) throw new ORPCError("UNAUTHORIZED");
    const session = await authenticate(deps, token);
    if (!session) {
      context.cookies.clear();
      throw new ORPCError("UNAUTHORIZED");
    }
    if (session.renewed) context.cookies.set(token, session.expiresAt);
    return next({ context: { ...context, cardUserId: session.user.id } });
  });
  async function service<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      if (
        error instanceof BotNotFoundError ||
        (error instanceof AgentCardsError && error.code === "not_found")
      )
        throw new ORPCError("NOT_FOUND");
      if (error instanceof AgentCardsError && error.code === "conflict")
        throw new ORPCError("CONFLICT");
      if (error instanceof AgentCardsError && error.code === "setup_required")
        throw new ORPCError("PRECONDITION_FAILED");
      if (error instanceof AgentCardsError && error.code === "sandbox_verification_pending")
        throw new ORPCError("SANDBOX_VERIFICATION_PENDING");
      if (error instanceof AgentCardsError && error.code === "sandbox_payment_pending")
        throw new ORPCError("SANDBOX_PAYMENT_PENDING");
      // Provider messages, response bodies and signed URLs never cross this boundary.
      throw new ORPCError("SERVICE_UNAVAILABLE");
    }
  }
  return {
    status: authed.status.handler(({ context }) =>
      service(() => agentCardsStatus(services, context.cardUserId)),
    ),
    ensureSandbox: authed.ensureSandbox.handler(({ context }) =>
      service(() => ensureSandboxAgentCard(services, context.cardUserId)),
    ),
    setup: authed.setup.handler(({ context }) =>
      service(() => setupAgentCards(services, context.cardUserId)),
    ),
    refreshSetup: authed.refreshSetup.handler(({ context }) =>
      service(() => refreshAgentCardsSetup(services, context.cardUserId)),
    ),
    continueSetup: authed.continueSetup.handler(({ context, input }) =>
      service(() => continueAgentCardsSetup(services, context.cardUserId, input.step)),
    ),
    list: authed.list.handler(async ({ context }) => ({
      cards: await service(() => listAgentCards(services, context.cardUserId)),
    })),
    create: authed.create.handler(({ context, input }) =>
      service(() => createAgentCard(services, context.cardUserId, input)),
    ),
    assign: authed.assign.handler(async ({ context, input }) => {
      await service(() => assignAgentCard(services, context.cardUserId, input));
      return { ok: true as const };
    }),
  };
}
