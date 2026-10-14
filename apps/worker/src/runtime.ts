import { createSafeFetch, resolveCodingRuntime, resolveConnectionCredentials, resolveConnections } from "@hush/adapters";
import type { BotLocks, JobDeps, Repos, SafeFetch } from "@hush/core";

/** No bootstrap, environment reads or network work: both processes use the same registry. */
export function resolveWorkerRuntime(
  env: NodeJS.ProcessEnv,
  deps: { repos: Repos; now: () => Date; locks: BotLocks; fetch?: SafeFetch },
): JobDeps {
  const fetch = deps.fetch ?? createSafeFetch();
  const credentials = resolveConnectionCredentials(env);
  const { hub } = resolveConnections(credentials, {
    repos: deps.repos,
    now: deps.now,
    safeFetch: fetch,
    psiApiKey: env.HUSH_PSI_API_KEY?.trim() || null,
  });
  const connections=hub ? {repos:deps.repos,now:deps.now,locks:deps.locks,...hub} : null;
  const codingRuntime=resolveCodingRuntime(env,{repos:deps.repos,now:deps.now});
  return {
    coding:{repos:deps.repos,now:deps.now,locks:deps.locks,connections,runner:codingRuntime.runner},
    repos: deps.repos,
    now: deps.now,
    fetch,
    connections,
  };
}
