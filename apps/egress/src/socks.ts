import type { Duplex } from "node:stream";
import { addressText, ipv6Bytes } from "./policy.js";

/** SOCKS5 reply codes (RFC 1928 section 6). */
export const REPLY = {
  OK: 0x00,
  GENERAL: 0x01,
  RULESET: 0x02,
  NETWORK: 0x03,
  HOST: 0x04,
  REFUSED: 0x05,
  TTL: 0x06,
  COMMAND: 0x07,
  ADDRESS: 0x08,
} as const;

export const METHOD_LOGIN = Buffer.from([5, 2]);
export const NO_ACCEPTABLE_METHODS = Buffer.from([5, 0xff]);
export const LOGIN_OK = Buffer.from([1, 0]);
export const LOGIN_FAILED = Buffer.from([1, 1]);

/** A reply to a request; the bound address is always 0.0.0.0:0, which says nothing. */
export function reply(code: number): Buffer {
  return Buffer.from([5, code, 0, 1, 0, 0, 0, 0, 0, 0]);
}

/** A peer that breaks the protocol is cut without a reply. */
export class ProtocolError extends Error {}

/** More than any well-formed negotiation sends before the reply. */
const MAX_PENDING_BYTES = 64 * 1024;

export interface Reader {
  /** Exactly `n` bytes; rejects when the socket ends first. */
  read(n: number): Promise<Buffer>;
  /** Stops reading and hands back what arrived beyond the last read. */
  detach(): Buffer;
}

export function createReader(socket: Duplex): Reader {
  let buffer: Buffer = Buffer.alloc(0);
  let waiting: {
    n: number;
    resolve: (bytes: Buffer) => void;
    reject: (error: Error) => void;
  } | null = null;
  let ended = false;
  const pump = (): void => {
    if (!waiting) return;
    if (buffer.length >= waiting.n) {
      const out = buffer.subarray(0, waiting.n);
      buffer = buffer.subarray(waiting.n);
      const { resolve } = waiting;
      waiting = null;
      resolve(out);
    } else if (ended) {
      const { reject } = waiting;
      waiting = null;
      reject(new ProtocolError("closed"));
    }
  };
  const onData = (chunk: Buffer): void => {
    buffer = buffer.length === 0 ? chunk : Buffer.concat([buffer, chunk]);
    if (buffer.length > MAX_PENDING_BYTES) socket.destroy();
    pump();
  };
  const onEnd = (): void => {
    ended = true;
    pump();
  };
  socket.on("data", onData);
  socket.on("end", onEnd);
  socket.on("close", onEnd);
  return {
    read(n) {
      return new Promise((resolve, reject) => {
        waiting = { n, resolve, reject };
        pump();
      });
    },
    detach() {
      socket.off("data", onData);
      socket.off("end", onEnd);
      socket.off("close", onEnd);
      const rest = buffer;
      buffer = Buffer.alloc(0);
      return rest;
    },
  };
}

/** Whether the greeting offers username/password (0x02), the only method the proxy accepts. */
export async function readGreeting(reader: Reader): Promise<boolean> {
  const [version, count = 0] = await reader.read(2);
  if (version !== 5) throw new ProtocolError("version");
  const methods = await reader.read(count);
  return methods.includes(2);
}

export interface Login {
  username: string;
  password: Buffer;
}

/** An RFC 1929 username/password request. */
export async function readLogin(reader: Reader): Promise<Login> {
  const [version, userLength = 0] = await reader.read(2);
  if (version !== 1) throw new ProtocolError("login version");
  const username = (await reader.read(userLength)).toString("utf8");
  const [passwordLength = 0] = await reader.read(1);
  const password = Buffer.from(await reader.read(passwordLength));
  return { username, password };
}

export interface Destination {
  /** 1 IPv4, 3 a name the proxy resolves, 4 IPv6. */
  atyp: 1 | 3 | 4;
  /** A dotted IPv4, an uncompressed IPv6, or a hostname. */
  host: string;
  port: number;
}

export type Request = { destination: Destination } | { refuse: number };

const HOSTNAME =
  /^[A-Za-z0-9_](?:[A-Za-z0-9_-]{0,62}[A-Za-z0-9_])?(?:\.[A-Za-z0-9_](?:[A-Za-z0-9_-]{0,62}[A-Za-z0-9_])?)*\.?$/;

/**
 * A request ([5, CMD, 0, ATYP, ADDR, PORT]). Only CONNECT is served; an
 * address type the proxy cannot parse ends the exchange with 0x08 before its
 * length is even known.
 */
export async function readRequest(reader: Reader): Promise<Request> {
  const [version, command, , atyp] = await reader.read(4);
  if (version !== 5) throw new ProtocolError("request version");
  let host: string;
  if (atyp === 1) host = addressText(await reader.read(4));
  else if (atyp === 4) host = addressText(await reader.read(16));
  else if (atyp === 3) {
    const [length = 0] = await reader.read(1);
    host = length === 0 ? "" : (await reader.read(length)).toString("latin1");
    if (length > 253 || !HOSTNAME.test(host)) {
      await reader.read(2);
      return { refuse: REPLY.ADDRESS };
    }
  } else return { refuse: REPLY.ADDRESS };
  const port = (await reader.read(2)).readUInt16BE(0);
  if (command !== 1) return { refuse: REPLY.COMMAND };
  return { destination: { atyp, host, port } };
}

/** A destination back in request form ([ATYP][ADDR][PORT]), as an owner's link receives it in OPEN. */
export function encodeAddress(destination: Destination): Buffer {
  let address: Buffer;
  if (destination.atyp === 1) address = Buffer.from(destination.host.split(".").map(Number));
  else if (destination.atyp === 4) address = ipv6Bytes(destination.host) ?? Buffer.alloc(16);
  else {
    const name = Buffer.from(destination.host, "latin1");
    address = Buffer.concat([Buffer.from([name.length]), name]);
  }
  const port = Buffer.alloc(2);
  port.writeUInt16BE(destination.port);
  return Buffer.concat([Buffer.from([destination.atyp]), address, port]);
}

/** The reply for a failed resolution or dial. */
export function replyForError(error: unknown): number {
  const code = (error as { code?: unknown } | null)?.code;
  switch (code) {
    case "ECONNREFUSED":
      return REPLY.REFUSED;
    case "EHOSTUNREACH":
    case "ENOTFOUND":
    case "EAI_AGAIN":
    case "EAI_FAIL":
      return REPLY.HOST;
    case "ENETUNREACH":
      return REPLY.NETWORK;
    case "ETIMEDOUT":
      return REPLY.TTL;
    default:
      return REPLY.GENERAL;
  }
}
