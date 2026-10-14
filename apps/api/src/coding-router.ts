import { appContract } from "@hush/contracts";
import type { CodingDeps } from "@hush/core";
import { authenticate, BotNotFoundError, CodingConflictError, CodingWorkflowError, cancelCodingTask, codingReadOnly, configureCoding, getCodingTask, getCodingWorkspace, listCodingRepositories, openCodingPullRequest, respondCodingTask, startCodingTask, LimitReachedError, SubscriptionRequiredError } from "@hush/core";
import { implement, ORPCError } from "@orpc/server";
import { ZodError } from "zod";
import type { RequestContext } from "./router.js";

const messages: Record<string, string> = {
  connection: "Connect GitHub and choose a repository to continue.", runtime: "The coding runtime is not configured on this server.",
  source: "This repository could not be prepared within the source limits.", scope: "This action is outside the task's scope.",
  timeout: "This task reached its time limit.", verification: "The checks need attention before a pull request can be opened.",
  stale: "The repository or configuration changed. Start a fresh task.", quota: "The coding task limit has been reached.", paused: "Coding work is paused.",
  submission_unknown: "The task needs recovery before it can be submitted again.", delivery: "The pull request could not be delivered. Try again.",
};
export function createCodingRouter(deps: CodingDeps) {
  const os = implement(appContract).$context<RequestContext>();
  const authed = os.use(async ({context,next}) => {
    const token = context.cookies.token;
    if (!token) throw new ORPCError("UNAUTHORIZED");
    const session = await authenticate(deps, token);
    if (!session) { context.cookies.clear(); throw new ORPCError("UNAUTHORIZED"); }
    if (session.renewed) context.cookies.set(token, session.expiresAt);
    return next({context:{userId:session.user.id}});
  });
  async function service<T>(run:()=>Promise<T>):Promise<T> {
    try { return await run(); } catch(error) {
      if (error instanceof BotNotFoundError || (error instanceof CodingWorkflowError && error.reason === "missing")) throw new ORPCError("NOT_FOUND");
      if (error instanceof CodingConflictError) throw new ORPCError("CONFLICT",{message:"This task changed. Refresh and try again."});
      if (error instanceof CodingWorkflowError) throw new ORPCError("BAD_REQUEST",{message:messages[error.reason] ?? "Coding work needs attention."});
      if (error instanceof SubscriptionRequiredError) throw new ORPCError("FORBIDDEN",{message:"Your current plan does not include this work."});
      if (error instanceof LimitReachedError) throw new ORPCError("FORBIDDEN",{message:"The task limit has been reached."});
      if (error instanceof ZodError) throw new ORPCError("BAD_REQUEST",{message:"Check the task settings and try again."});
      throw new ORPCError("INTERNAL_SERVER_ERROR",{message:"Coding work could not finish. Try again."});
    }
  }
  return {
    get: authed.coding.get.handler(({context,input})=>service(()=>getCodingWorkspace(deps,context.userId,input.botId))),
    task: authed.coding.task.handler(({context,input})=>service(async()=>({task:await getCodingTask(deps,context.userId,input)}))),
    repositories: authed.coding.repositories.handler(({context,input})=>service(async()=>({repositories:await listCodingRepositories(deps,context.userId,{botId:input.botId,connectionId:input.connectionId,access:codingReadOnly(input.mode)?"read":"write"})}))),
    configure: authed.coding.configure.handler(({context,input})=>service(()=>configureCoding(deps,context.userId,input))),
    start: authed.coding.start.handler(({context,input})=>service(async()=>({task:await startCodingTask(deps,context.userId,input,{authority:"owner"})}))),
    cancel: authed.coding.cancel.handler(({context,input})=>service(async()=>({task:await cancelCodingTask(deps,context.userId,input)}))),
    respond: authed.coding.respond.handler(({context,input})=>service(async()=>({task:await respondCodingTask(deps,context.userId,input)}))),
    openPr: authed.coding.openPr.handler(({context,input})=>service(async()=>({task:await openCodingPullRequest(deps,context.userId,input)}))),
  };
}
