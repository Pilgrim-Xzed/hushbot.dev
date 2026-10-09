import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { config } from "dotenv";
import { resolveAccessCode } from "./access.js";
import { resolveAgentResources } from "./agent-resources.js";
import { createApp } from "./app.js";
import { resolveBillingProvider } from "./billing.js";
import {
  keepAliveBehind,
  resolveDesktopUpdatesUpstream,
  resolveListenHost,
  resolveTrustedProxy,
  resolveWebDist,
} from "./hosting.js";
import { resolveRepos } from "./repos.js";
import { resolveWebOrigins } from "./request-guard.js";
import {
  resolveAgentRuntime,
  resolveChatImageStore,
  resolveComputerIdleMs,
  resolveComputerProviders,
  resolveHostProvider,
  resolvePrivateRuntime,
} from "./runtime.js";
import { startSessionSweeper } from "./sweeper.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const rootEnv = path.resolve(here, "../../../.env");
if (existsSync(rootEnv)) config({ path: rootEnv, quiet: true });

const port = Number.parseInt(process.env.API_PORT ?? "", 10) || 3102;
const listenHost = resolveListenHost(process.env);
const trustedProxy = resolveTrustedProxy(process.env);
const repos = await resolveRepos(process.env);
const resolved = resolveAgentRuntime(process.env);
const privateRuntime = resolvePrivateRuntime(process.env);
const computers = resolveComputerProviders(process.env, { privateModel: privateRuntime !== null });
const host = resolveHostProvider(process.env);
const computerIdleMs = resolveComputerIdleMs(process.env);
const billing = resolveBillingProvider(process.env);
const agentResources = resolveAgentResources(process.env);
const app = createApp({
  repos,
  port,
  allowedOrigins: resolveWebOrigins(process.env),
  billing,
  mailProvider: agentResources.mailProvider,
  cardProvider: agentResources.cardProvider,
  cardReturnUrl: agentResources.cardReturnUrl,
  runtime: resolved?.runtime ?? null,
  model: resolved?.model ?? null,
  privateRuntime: privateRuntime?.runtime ?? null,
  secrets: [
    ...(resolved?.secrets ?? []),
    ...(privateRuntime?.secrets ?? []),
    ...computers.secrets,
    ...host.secrets,
    ...agentResources.secrets,
  ],
  computers: computers.providers,
  localComputers: host.provider,
  computerIdleMs,
  images: resolveChatImageStore(process.env),
  webDist: resolveWebDist(process.env),
  trustedProxy,
  accessCode: resolveAccessCode(process.env),
  desktopUpdatesUpstream: resolveDesktopUpdatesUpstream(process.env),
});

// Expired sessions are deleted at boot and hourly; the timer never holds the process open.
startSessionSweeper({ repos, now: () => new Date() });

const server = serve({ fetch: app.fetch, hostname: listenHost, port }, (info) => {
  // Bootstrap-only log; carries no identifiers.
  console.log(`hush api listening on http://${info.address}:${info.port}`);
});
const keepAliveTimeout = keepAliveBehind(trustedProxy);
if (keepAliveTimeout !== null) Object.assign(server, { keepAliveTimeout });
