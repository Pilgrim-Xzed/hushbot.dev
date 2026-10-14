import { appContract } from "@hush/contracts";
import type { BotLocks, ConnectionDeps, Repos, SafeFetch, SeoDeps } from "@hush/core";
import {
  authenticate,
  BotNotFoundError,
  bindSeoRepository,
  configureSeoAutopilot,
  createSeoLiveVerifier,
  DeliveryError,
  getSeoChange,
  getSeoWorkspace,
  LimitReachedError,
  listSeoRepositories,
  openSeoPullRequest,
  ProviderUnavailableError,
  prepareSeoChange,
  refreshSeoChange,
  SeoConflictError,
  SeoWorkflowError,
  SubscriptionRequiredError,
} from "@hush/core";
import { implement, ORPCError } from "@orpc/server";
import { ZodError } from "zod";
import type { RequestContext } from "./router.js";

interface SeoRouterDeps {
  repos: Repos;
  now: () => Date;
  locks: BotLocks;
  hub: ConnectionDeps | null;
  fetch: SafeFetch | null;
}

const REASONS: Record<SeoWorkflowError["reason"], string> = {
  binding: "Choose the product repository first.",
  scope: "Keep this change within the selected website files.",
  stale: "The source changed. Prepare a fresh review.",
  checks: "The patch needs corrections before a pull request can be opened.",
  paused: "SEO autopilot is paused.",
  quota: "The weekly pull request limit has been reached.",
  review: "This change needs your review.",
  connection: "Reconnect the repository to continue.",
  missing: "SEO change not found.",
};

/** Owner-only operations. Model tools never reach repository binding or approval endpoints. */
export function createSeoRouter(deps: SeoRouterDeps) {
  const os = implement(appContract).$context<RequestContext>();
  const authed = os.use(async ({ context, next }) => {
    const token = context.cookies.token;
    if (!token) throw new ORPCError("UNAUTHORIZED");
    const session = await authenticate(deps, token);
    if (!session) {
      context.cookies.clear();
      throw new ORPCError("UNAUTHORIZED");
    }
    if (session.renewed) context.cookies.set(token, session.expiresAt);
    return next({ context: { userId: session.user.id } });
  });
  const connected = (): SeoDeps => {
    if (!deps.hub) throw new ProviderUnavailableError();
    return { ...deps.hub, ...(deps.fetch ? { verifier: createSeoLiveVerifier(deps.fetch) } : {}) };
  };
  async function service<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof LimitReachedError)
        throw new ORPCError("LIMIT_REACHED", {
          status: 409,
          message: "Limit reached",
          data: { limit: error.limit },
        });
      if (error instanceof SubscriptionRequiredError)
        throw new ORPCError("SUBSCRIPTION_REQUIRED", {
          status: 402,
          message: "Subscription required",
          data: { reason: error.reason },
        });
      if (
        error instanceof BotNotFoundError ||
        (error instanceof SeoWorkflowError && error.reason === "missing")
      )
        throw new ORPCError("NOT_FOUND");
      if (error instanceof SeoConflictError)
        throw new ORPCError("CONFLICT", {
          message: "This review changed. Refresh it before continuing.",
        });
      if (error instanceof SeoWorkflowError)
        throw new ORPCError(error.reason === "stale" ? "CONFLICT" : "BAD_REQUEST", {
          message: REASONS[error.reason],
        });
      if (error instanceof ProviderUnavailableError)
        throw new ORPCError("SERVICE_UNAVAILABLE", {
          message: "Repository access is not configured on this server.",
        });
      if (error instanceof DeliveryError)
        throw new ORPCError("BAD_GATEWAY", {
          message: "Repository access needs attention. Reconnect and try again.",
        });
      if (error instanceof ZodError)
        throw new ORPCError("BAD_REQUEST", {
          message: "Check the repository settings and try again.",
        });
      // No raw provider responses, source code, token or URL crosses an error boundary.
      throw new ORPCError("INTERNAL_SERVER_ERROR", {
        message: "Repository work could not finish. Try again.",
      });
    }
  }
  return {
    get: authed.seo.get.handler(({ context, input }) =>
      service(() => getSeoWorkspace(deps, context.userId, input.botId)),
    ),
    change: authed.seo.change.handler(({ context, input }) =>
      service(async () => ({ change: await getSeoChange(deps, context.userId, input) })),
    ),
    repositories: authed.seo.repositories.handler(({ context, input }) =>
      service(async () => ({
        repositories: await listSeoRepositories(connected(), context.userId, input),
      })),
    ),
    bindRepository: authed.seo.bindRepository.handler(({ context, input }) =>
      service(async () => {
        const workspace = await bindSeoRepository(connected(), context.userId, input);
        if (!workspace.binding) throw new SeoWorkflowError("binding");
        return { binding: workspace.binding };
      }),
    ),
    prepare: authed.seo.prepare.handler(({ context, input }) =>
      service(async () => ({ change: await prepareSeoChange(connected(), context.userId, input) })),
    ),
    openPr: authed.seo.openPr.handler(({ context, input }) =>
      service(async () => ({
        change: await openSeoPullRequest(connected(), context.userId, {
          ...input,
          authority: "owner",
        }),
      })),
    ),
    refresh: authed.seo.refresh.handler(({ context, input }) =>
      service(async () => ({ change: await refreshSeoChange(connected(), context.userId, input) })),
    ),
    configureAutopilot: authed.seo.configureAutopilot.handler(({ context, input }) =>
      service(async () => {
        const workspace = await configureSeoAutopilot(deps, context.userId, input);
        if (!workspace.binding) throw new SeoWorkflowError("binding");
        return { binding: workspace.binding };
      }),
    ),
  };
}
