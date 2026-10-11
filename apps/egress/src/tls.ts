import type { KeyObject } from "node:crypto";
import { createHash, createPrivateKey, X509Certificate } from "node:crypto";
import { readFileSync } from "node:fs";
import type { SecureContext } from "node:tls";
import { createSecureContext } from "node:tls";

/** What a sandbox speaks inside TLS: SOCKS5 with a login. */
export const ALPN = "hush-egress/1";
/** What an owner's desktop speaks on the same port: the link protocol (link.ts). Anything else is cut. */
export const RELAY_ALPN = "hush-relay/1";

export interface TlsMaterial {
  secureContext: SecureContext;
  /** Lowercase hex SHA-256 of the certificate's DER: what sandboxes pin. */
  fingerprint: string;
}

function readPem(path: string, variable: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch {
    throw new Error(`${variable} does not name a readable file`);
  }
}

/** TLS 1.3 only, from PEM text. Throws naming the variable that is wrong. */
export function createTlsMaterial(certPem: string, keyPem: string): TlsMaterial {
  let certificate: X509Certificate;
  try {
    certificate = new X509Certificate(certPem);
  } catch {
    throw new Error("HUSH_EGRESS_TLS_CERT is not a PEM certificate");
  }
  let key: KeyObject;
  try {
    key = createPrivateKey(keyPem);
  } catch {
    throw new Error("HUSH_EGRESS_TLS_KEY is not an unencrypted PEM private key");
  }
  if (!certificate.checkPrivateKey(key)) {
    throw new Error("HUSH_EGRESS_TLS_KEY does not match HUSH_EGRESS_TLS_CERT");
  }
  const secureContext = createSecureContext({
    cert: certPem,
    key: keyPem,
    minVersion: "TLSv1.3",
    maxVersion: "TLSv1.3",
  });
  return {
    secureContext,
    fingerprint: createHash("sha256").update(certificate.raw).digest("hex"),
  };
}

export function loadTlsMaterial(certPath: string, keyPath: string): TlsMaterial {
  return createTlsMaterial(
    readPem(certPath, "HUSH_EGRESS_TLS_CERT"),
    readPem(keyPath, "HUSH_EGRESS_TLS_KEY"),
  );
}
