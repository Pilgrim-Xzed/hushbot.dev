import type { AppContract } from "@hush/contracts";
import { createORPCClient, ORPCError } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { ContractRouterClient } from "@orpc/contract";
import { reportUnauthorized } from "./auth-events";

const link = new RPCLink({
  url: () =>
    typeof window === "undefined" ? "http://127.0.0.1:5175/rpc" : `${window.location.origin}/rpc`,
  fetch: (request, init) => globalThis.fetch(request, { ...init, credentials: "include" }),
  interceptors: [
    // A refused session on any signed-in procedure signs the app out once.
    async ({ next, path }) => {
      try {
        return await next();
      } catch (error) {
        if (error instanceof ORPCError && error.code === "UNAUTHORIZED") reportUnauthorized(path);
        throw error;
      }
    },
  ],
});

export const rpc: ContractRouterClient<AppContract> = createORPCClient(link);
