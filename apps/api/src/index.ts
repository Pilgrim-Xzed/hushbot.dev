import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { createSafeFetch, resolveCodingRuntime } from "@hush/adapters";
import { createModelCritic, egressRoutesFor } from "@hush/core";
import { config } from "dotenv";
import { resolveAccessCode } from "./access.js";
import { resolveAgentResources } from "./agent-resources.js";
import { createApp } from "./app.js";
import { resolveBillingProvider } from "./billing.js";
import { resolveGatherTurn } from "./gather-turn.js";
import {
  keepAliveBehind,
  resolveDesktopUpdatesUpstream,
  resolveListenHost,
  resolveTrustedProxy,
  resolveWebDist,
} from "./hosting.js";
import { resolveLocks, resolveRepos } from "./repos.js";
import { resolveWebOrigins } from "./request-guard.js";
import {
  resolveAgentRuntime,
  resolveChatImageStore,
  resolveComputerIdleMs,
  resolveComputerProvider,
  resolveConnectionCredentials,
  resolveConnections,
  resolveHostProvider,
  resolveJobQueue,
} from "./runtime.js";
import { startSessionSweeper } from "./sweeper.js";

/** Startup waits at most this long for model names; the ids stand in after that. */
const MODEL_CATALOG_TIMEOUT_MS = 3_000;

const here = path.dirname(fileURLToPath(import.meta.url));
const rootEnv = path.resolve(here, "../../../.env");
if (existsSync(rootEnv)) config({ path: rootEnv, quiet: true });

const port = Number.parseInt(process.env.API_PORT ?? "", 10) || 3102;
const listenHost = resolveListenHost(process.env);
const trustedProxy = resolveTrustedProxy(process.env);
const repos = await resolveRepos(process.env);
const resolved = resolveAgentRuntime(process.env);
const computers = resolveComputerProvider(process.env, {
  egressRoutes: (screen) => egressRoutesFor(repos, screen),
});
const host = resolveHostProvider(process.env);
const computerIdleMs = resolveComputerIdleMs(process.env);
const billing = resolveBillingProvider(process.env);
const gatherTurn = resolveGatherTurn(process.env);
const agentResources = resolveAgentResources(process.env);
const now = () => new Date();
// One set of bot locks for the app and its queue: a token refresh and a delivery never race.
const locks = await resolveLocks(process.env);
const credentials = resolveConnectionCredentials(process.env);
// Optional; only raises the PageSpeed Insights quota. Read once, redacted below.
const psiApiKey = process.env.HUSH_PSI_API_KEY?.trim() || null;
// One SSRF-guarded fetch for everything that reads the public web: the
// connections' publishers, the background jobs and the research runs.
const safeFetch = createSafeFetch();
const connections = resolveConnections(credentials, { repos, now, safeFetch, psiApiKey });
// The queue and the app share one hub, so deliveries and the router hold the same locks.
const hub = connections.hub ? { repos, now, locks, ...connections.hub } : null;
const codingRuntime = resolveCodingRuntime(process.env, { repos, now });
const coding = { repos, now, locks, connections: hub, runner: codingRuntime.runner };
const jobs = await resolveJobQueue(process.env, {
  coding,
  repos,
  now,
  connections: hub,
  fetch: safeFetch,
});
// Once, after the configuration checks, and only when a model is configured.
const models = resolved
  ? await resolved.describeModels({ timeoutMs: MODEL_CATALOG_TIMEOUT_MS })
  : [];
const app = createApp({
  gatherTurn,
  repos,
  codingRunner: codingRuntime.runner,
  codingInference: codingRuntime.inference,
  port,
  allowedOrigins: resolveWebOrigins(process.env),
  billing,
  mailProvider: agentResources.mailProvider,
  cardProvider: agentResources.cardProvider,
  cardReturnUrl: agentResources.cardReturnUrl,
  runtime: resolved?.runtime ?? null,
  ...(resolved ? { runtimeFor: resolved.runtimeFor } : {}),
  model: resolved?.model ?? null,
  models,
  // A second read of scheduled copy before it ships; advisory, and never without a model.
  critic: resolved ? createModelCritic(resolved.runtime) : null,
  secrets: [
    ...(resolved?.secrets ?? []),
    ...codingRuntime.secrets,
    ...computers.secrets,
    ...host.secrets,
    ...agentResources.secrets,
    ...credentials.secrets,
    ...(psiApiKey ? [psiApiKey] : []),
  ],
  computers: computers.provider,
  egress: computers.egress,
  localComputers: host.provider,
  computerIdleMs,
  images: resolveChatImageStore(process.env),
  webDist: resolveWebDist(process.env),
  trustedProxy,
  accessCode: resolveAccessCode(process.env),
  desktopUpdatesUpstream: resolveDesktopUpdatesUpstream(process.env),
  jobs: jobs.queue,
  locks,
  connections: connections.hub,
  fetch: safeFetch,
});

// Expired sessions are deleted at boot and hourly; the timer never holds the process open.
startSessionSweeper({ repos, now: () => new Date() });

const server = serve({ fetch: app.fetch, hostname: listenHost, port }, (info) => {
  // Bootstrap-only log; carries no identifiers.
  console.log(`hush api listening on http://${info.address}:${info.port}`);
});
const keepAliveTimeout = keepAliveBehind(trustedProxy);
if (keepAliveTimeout !== null) Object.assign(server, { keepAliveTimeout });
