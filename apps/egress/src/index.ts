import { resolveEgressConfig } from "./config.js";
import { createDestinationPolicy } from "./policy.js";
import { createEgressServer } from "./server.js";
import { loadTlsMaterial } from "./tls.js";

// A crash names its error code only: a socket error's message carries the
// destination, and nothing per connection is ever printed.
process.on("uncaughtException", (error) => {
  console.error(`hush egress stopped (${(error as NodeJS.ErrnoException).code ?? error.name})`);
  process.exit(1);
});

const SHUTDOWN_GRACE_MS = 1_000;

async function main(): Promise<void> {
  const config = resolveEgressConfig(process.env);
  const tls = loadTlsMaterial(config.certPath, config.keyPath);
  const server = createEgressServer({
    secret: config.secret,
    secureContext: tls.secureContext,
    policy: createDestinationPolicy({ ports: config.ports, publicIp: config.publicIp }),
  });
  await server.listen(config.listenPort, config.listenHost);
  console.log(
    `hush egress listening on ${config.listenHost}:${config.listenPort} (certificate sha256 ${tls.fingerprint})`,
  );
  const stop = (): void => {
    server.close();
    // A moment for each link's GOAWAY to leave; the process ends sooner once nothing is open.
    setTimeout(() => process.exit(0), SHUTDOWN_GRACE_MS).unref();
  };
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
}

main().catch((error: unknown) => {
  // Message only: the resolvers name a variable, never its value.
  console.error("hush egress startup failed:", error instanceof Error ? error.message : error);
  process.exit(1);
});
