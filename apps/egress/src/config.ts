import { isIP } from "node:net";

export const DEFAULT_TLS_CERT = "/var/run/secrets/hush/egress-tls-cert.pem";
export const DEFAULT_TLS_KEY = "/var/run/secrets/hush/egress-tls-key.pem";
export const DEFAULT_LISTEN_HOST = "127.0.0.1";
export const DEFAULT_LISTEN_PORT = 8443;
export const DEFAULT_PORTS: ReadonlySet<number> = new Set([80, 443]);
const MIN_SECRET_LENGTH = 32;

export interface EgressConfig {
  secret: string;
  certPath: string;
  keyPath: string;
  listenHost: string;
  listenPort: number;
  /** The proxy's own public address, refused as a destination. */
  publicIp: string | null;
  /** Destination ports bots may reach. */
  ports: ReadonlySet<number>;
}

// Every error below names its variable and never echoes the value.

/** The HMAC key every machine's password derives from (HUSH_EGRESS_SECRET). */
export function resolveEgressSecret(env: NodeJS.ProcessEnv): string {
  const secret = env.HUSH_EGRESS_SECRET?.trim();
  if (!secret) throw new Error("HUSH_EGRESS_SECRET is not set");
  if (secret.length < MIN_SECRET_LENGTH) {
    throw new Error(`HUSH_EGRESS_SECRET must be at least ${MIN_SECRET_LENGTH} characters`);
  }
  return secret;
}

function parsePort(text: string): number | null {
  if (!/^\d{1,5}$/.test(text)) return null;
  const port = Number(text);
  return port >= 1 && port <= 65_535 ? port : null;
}

export function resolveListenHost(env: NodeJS.ProcessEnv): string {
  return env.HUSH_EGRESS_LISTEN_HOST?.trim() || DEFAULT_LISTEN_HOST;
}

export function resolveListenPort(env: NodeJS.ProcessEnv): number {
  const value = env.HUSH_EGRESS_LISTEN_PORT?.trim();
  if (!value) return DEFAULT_LISTEN_PORT;
  const port = parsePort(value);
  if (port === null) throw new Error("HUSH_EGRESS_LISTEN_PORT must be a port number (1-65535)");
  return port;
}

export function resolvePublicIp(env: NodeJS.ProcessEnv): string | null {
  const value = env.HUSH_EGRESS_PUBLIC_IP?.trim();
  if (!value) return null;
  if (isIP(value) === 0) throw new Error("HUSH_EGRESS_PUBLIC_IP must be an IP address");
  return value;
}

/** HUSH_EGRESS_PORTS: a comma-separated allowlist of destination ports. */
export function resolvePorts(env: NodeJS.ProcessEnv): ReadonlySet<number> {
  const value = env.HUSH_EGRESS_PORTS?.trim();
  if (!value) return DEFAULT_PORTS;
  const ports = new Set<number>();
  for (const part of value.split(",")) {
    const port = parsePort(part.trim());
    if (port === null) {
      throw new Error("HUSH_EGRESS_PORTS must be comma-separated port numbers (1-65535)");
    }
    ports.add(port);
  }
  return ports;
}

export function resolveEgressConfig(env: NodeJS.ProcessEnv): EgressConfig {
  return {
    secret: resolveEgressSecret(env),
    certPath: env.HUSH_EGRESS_TLS_CERT?.trim() || DEFAULT_TLS_CERT,
    keyPath: env.HUSH_EGRESS_TLS_KEY?.trim() || DEFAULT_TLS_KEY,
    listenHost: resolveListenHost(env),
    listenPort: resolveListenPort(env),
    publicIp: resolvePublicIp(env),
    ports: resolvePorts(env),
  };
}
