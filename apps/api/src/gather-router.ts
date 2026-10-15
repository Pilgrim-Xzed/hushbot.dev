import { gatherContract } from "@hush/contracts";
import type { ChatDeps, Repos, RunExecutor } from "@hush/core";
import {
  authenticate,
  BotNotFoundError,
  createGatherRooms,
  GatherError,
  LimitReachedError,
  RunActiveError,
  SubscriptionRequiredError,
} from "@hush/core";
import { implement, ORPCError } from "@orpc/server";
import type { GatherTurnConfig } from "./gather-turn.js";
import { gatherIceServers } from "./gather-turn.js";
import type { RequestContext } from "./router.js";

export function createGatherRouter(deps: {
  repos: Repos;
  now: () => Date;
  turn?: GatherTurnConfig | null;
  chat?: ChatDeps;
  executor?: Pick<RunExecutor, "start">;
}) {
  const rooms = createGatherRooms({
    repos: deps.repos,
    now: deps.now,
    chat: deps.chat,
    executor: deps.executor,
  });
  const os = implement(gatherContract).$context<RequestContext>();
  const authed = os.use(async ({ context, next }) => {
    const token = context.cookies.token;
    const session = token ? await authenticate(deps, token) : null;
    if (!session) {
      if (token) context.cookies.clear();
      throw new ORPCError("UNAUTHORIZED", { message: "Sign in required" });
    }
    if (session.renewed) context.cookies.set(token!, session.expiresAt);
    return next({ context: { ...context, gatherUserId: session.user.id } });
  });
  async function safe<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof GatherError) {
        if (error.code === "not_found")
          throw new ORPCError("NOT_FOUND", { message: "Gather unavailable" });
        if (error.code === "invalid")
          throw new ORPCError("BAD_REQUEST", { message: "Invalid Gather request" });
        if (error.code === "busy")
          throw new ORPCError("CONFLICT", { message: "Gather is busy. Try again." });
        if (error.code === "forbidden")
          throw new ORPCError("FORBIDDEN", { message: "Only the bot’s owner can invite it." });
      }
      if (error instanceof BotNotFoundError)
        throw new ORPCError("NOT_FOUND", { message: "Gather unavailable" });
      if (error instanceof RunActiveError || error instanceof LimitReachedError)
        throw new ORPCError("CONFLICT", { message: "Gather is busy. Try again." });
      if (error instanceof SubscriptionRequiredError)
        throw new ORPCError("PRECONDITION_FAILED", { message: "The bot is unavailable." });
      // No provider errors, transport descriptions, account ids, or user text escape.
      throw new ORPCError("PRECONDITION_FAILED", { message: "The bot is unavailable." });
    }
  }
  return authed.router({
    status: authed.status.handler(({ context, input }) =>
      safe(() => rooms.status({ ...input, userId: context.gatherUserId })),
    ),
    join: authed.join.handler(({ context, input }) =>
      safe(async () => {
        const joined = await rooms.join({ ...input, userId: context.gatherUserId });
        return {
          ...joined,
          iceServers: gatherIceServers(deps.turn ?? null, joined.participantId, deps.now()),
        };
      }),
    ),
    poll: authed.poll.handler(({ context, input }) =>
      safe(async () => ({
        ...(await rooms.poll({ ...input, userId: context.gatherUserId })),
        iceServers: gatherIceServers(deps.turn ?? null, input.participantId, deps.now()),
      })),
    ),
    signal: authed.signal.handler(({ context, input }) =>
      safe(() => rooms.signal({ ...input, userId: context.gatherUserId })),
    ),
    leave: authed.leave.handler(({ context, input }) =>
      safe(() => rooms.leave({ ...input, userId: context.gatherUserId })),
    ),
    ask: authed.ask.handler(({ context, input }) =>
      safe(() => rooms.ask({ ...input, userId: context.gatherUserId })),
    ),
  });
}
