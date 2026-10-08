import { agentMailContract } from "@hush/contracts";
import type { AgentMailProvider, Repos } from "@hush/core";
import {
  AgentMailConflictError,
  AgentMailNotFoundError,
  AgentMailUnavailableError,
  assignAgentMailbox,
  authenticate,
  createAgentMailbox,
  getAgentMailbox,
  getAgentMailThread,
  listAgentMailboxes,
  listAgentMailThreads,
} from "@hush/core";
import { implement, ORPCError } from "@orpc/server";
import type { RequestContext } from "./router.js";

export function createAgentMailRouter(deps: {
  repos: Repos;
  now: () => Date;
  mailProvider: AgentMailProvider | null;
}) {
  const os = implement(agentMailContract).$context<RequestContext>();
  const authed = os.use(async ({ context, next }) => {
    const token = context.cookies.token;
    const session = token ? await authenticate(deps, token) : null;
    if (!session) {
      if (token) context.cookies.clear();
      throw new ORPCError("UNAUTHORIZED", { message: "Sign in required" });
    }
    if (session.renewed) context.cookies.set(token!, session.expiresAt);
    return next({ context: { ...context, userId: session.user.id } });
  });
  async function safe<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof AgentMailNotFoundError) {
        throw new ORPCError("NOT_FOUND", { message: "Mailbox not found" });
      }
      if (error instanceof AgentMailUnavailableError) {
        throw new ORPCError("PRECONDITION_FAILED", { message: "Mail is not configured" });
      }
      if (error instanceof AgentMailConflictError) {
        throw new ORPCError("PRECONDITION_FAILED", {
          message: "Mailbox assignment changed. Try again.",
        });
      }
      throw new ORPCError("BAD_GATEWAY", { message: "Mail service unavailable" });
    }
  }
  return authed.router({
    get: authed.get.handler(({ context }) => safe(() => getAgentMailbox(deps, context.userId))),
    availableInboxes: authed.availableInboxes.handler(({ context }) =>
      safe(() => listAgentMailboxes(deps, context.userId)),
    ),
    create: authed.create.handler(({ context }) =>
      safe(() => createAgentMailbox(deps, context.userId)),
    ),
    assign: authed.assign.handler(({ input, context }) =>
      safe(() => assignAgentMailbox(deps, context.userId, input.inboxId)),
    ),
    threads: authed.threads.handler(({ input, context }) =>
      safe(() => listAgentMailThreads(deps, context.userId, input.cursor)),
    ),
    thread: authed.thread.handler(({ input, context }) =>
      safe(() => getAgentMailThread(deps, context.userId, input.threadId, input.cursor)),
    ),
  });
}
