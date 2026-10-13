import type { Destination } from "@hush/contracts";
import { appContract } from "@hush/contracts";
import type { BotLocks, ConnectionDeps, Connection as CoreConnection, Repos } from "@hush/core";
import {
  authenticate,
  BotNotFoundError,
  beginConnection,
  ConnectionConflictError,
  ConnectionNotFoundError,
  checkConnection,
  connectWithToken,
  deliveryReasonOf,
  listConnectionDestinations,
  listConnections,
  listStandingGrants,
  ProviderUnavailableError,
  revokeConnection,
  revokeStandingGrant,
  StandingGrantNotFoundError,
  wireConnection,
  wireStandingGrant,
} from "@hush/core";
import { implement, ORPCError } from "@orpc/server";
import type { RequestContext } from "./router.js";

/**
 * The connections hub's RPC: owner-scoped, every error fixed text, tokens
 * never on the wire. `hub` is null on a server with no provider configured
 * (nothing to connect with, and no vault to hold a token); listing still
 * works, so the view can show what was connected before.
 */
export interface ConnectionsRouterDeps {
  repos: Repos;
  now: () => Date;
  locks: BotLocks;
  hub: ConnectionDeps | null;
}

export function createConnectionsRouter(deps: ConnectionsRouterDeps) {
  const { repos, now, locks, hub } = deps;
  const services = { repos, now, locks };
  const os = implement(appContract).$context<RequestContext>();
  const authed = os.use(async ({ context, next }) => {
    const token = context.cookies.token;
    if (!token) throw new ORPCError("UNAUTHORIZED");
    const session = await authenticate(services, token);
    if (!session) {
      context.cookies.clear();
      throw new ORPCError("UNAUTHORIZED");
    }
    if (session.renewed) context.cookies.set(token, session.expiresAt);
    return next({ context: { userId: session.user.id } });
  });
  /** The hub, or the typed refusal a view can explain. */
  const requireHub = (): ConnectionDeps => {
    if (!hub) throw new ProviderUnavailableError();
    return hub;
  };
  /** Maps service errors onto the contract's codes; a provider's own words never cross. */
  async function service<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (
        error instanceof BotNotFoundError ||
        error instanceof ConnectionNotFoundError ||
        error instanceof StandingGrantNotFoundError
      ) {
        throw new ORPCError("NOT_FOUND");
      }
      if (error instanceof ProviderUnavailableError) {
        throw new ORPCError("PROVIDER_UNAVAILABLE", {
          status: 412,
          message: "Provider not available",
        });
      }
      if (error instanceof ConnectionConflictError) throw new ORPCError("CONFLICT");
      const reason = deliveryReasonOf(error);
      if (reason) {
        throw new ORPCError("CONNECTION_FAILED", {
          status: 502,
          message: "Connection failed",
          data: { reason },
        });
      }
      throw error;
    }
  }
  const wire = (connection: CoreConnection) => wireConnection(connection, now());
  const wired = (result: { connection: CoreConnection; destinations: Destination[] }) => ({
    connection: wire(result.connection),
    destinations: result.destinations,
  });
  return {
    connections: {
      list: authed.connections.list.handler(async ({ context, input }) => {
        const listed = await service(() =>
          listConnections(services, { userId: context.userId, botId: input.botId }),
        );
        return { connections: listed.connections.map(wire), destinations: listed.destinations };
      }),
      begin: authed.connections.begin.handler(async ({ context, input }) => {
        const started = await service(() =>
          beginConnection(requireHub(), {
            userId: context.userId,
            botId: input.botId,
            provider: input.provider,
            ...(input.target ? { target: input.target } : {}),
          }),
        );
        // The state rides only inside the URL the owner's browser opens.
        return { authorizeUrl: started.authorizeUrl };
      }),
      connectToken: authed.connections.connectToken.handler(async ({ context, input }) =>
        wired(
          await service(() =>
            connectWithToken(requireHub(), {
              userId: context.userId,
              botId: input.botId,
              provider: input.provider,
              secret: input.secret,
              ...(input.target ? { target: input.target } : {}),
            }),
          ),
        ),
      ),
      check: authed.connections.check.handler(async ({ context, input }) => {
        const checked = await service(() =>
          checkConnection(requireHub(), { userId: context.userId, ...input }),
        );
        // Returned once for display; the label is never stored.
        return { connection: wire(checked.connection), label: checked.label };
      }),
      revoke: authed.connections.revoke.handler(async ({ context, input }) => ({
        connection: wire(
          await service(() => revokeConnection(requireHub(), { userId: context.userId, ...input })),
        ),
      })),
      destinations: authed.connections.destinations.handler(async ({ context, input }) => ({
        destinations: (
          await service(() =>
            listConnectionDestinations(requireHub(), { userId: context.userId, ...input }),
          )
        ).destinations,
      })),
    },
    // The card grants alone: an autopilot mandate is never listed here (older
    // desktops would show it as a grant), and revoking one by its id is its
    // channel's Turn off, its queued items back to the owner.
    grants: {
      list: authed.grants.list.handler(async ({ context, input }) => ({
        grants: await service(() =>
          listStandingGrants(services, { userId: context.userId, botId: input.botId }),
        ),
      })),
      revoke: authed.grants.revoke.handler(async ({ context, input }) => ({
        grant: wireStandingGrant(
          await service(() => revokeStandingGrant(services, { userId: context.userId, ...input })),
        ),
      })),
    },
  };
}
