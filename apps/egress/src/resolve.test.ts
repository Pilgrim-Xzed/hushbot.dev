import type { Socket } from "node:dgram";
import { createSocket } from "node:dgram";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createLookup } from "./resolve.js";

/**
 * A loopback DNS server: every A query is answered with 192.0.2.10, except
 * names starting "slow", which are never answered.
 */
let dns: Socket;
let servers: string[];
const queried: string[] = [];

function questionName(message: Buffer): { name: string; end: number } {
  const labels: string[] = [];
  let at = 12;
  for (let length = message[at] ?? 0; length > 0; length = message[at] ?? 0) {
    labels.push(message.subarray(at + 1, at + 1 + length).toString("latin1"));
    at += length + 1;
  }
  // The root label, then the question's type and class.
  return { name: labels.join("."), end: at + 5 };
}

beforeAll(async () => {
  dns = createSocket("udp4");
  dns.on("message", (message, peer) => {
    const { name, end } = questionName(message);
    queried.push(name);
    if (name.startsWith("slow")) return;
    // A response with the query's id: no error, one question, one answer.
    const header = Buffer.from([0, 0, 0x81, 0x80, 0, 1, 0, 1, 0, 0, 0, 0]);
    message.copy(header, 0, 0, 2);
    // A pointer to the question's name, type A, class IN, a TTL of 60 s and 4 bytes of address.
    const answer = Buffer.from([0xc0, 12, 0, 1, 0, 1, 0, 0, 0, 60, 0, 4, 192, 0, 2, 10]);
    dns.send(Buffer.concat([header, message.subarray(12, end), answer]), peer.port, peer.address);
  });
  await new Promise<void>((resolve) => dns.bind(0, "127.0.0.1", resolve));
  servers = [`127.0.0.1:${dns.address().port}`];
});

afterAll(() => {
  dns.close();
});

describe("c-ares lookup", () => {
  it("answers a name's IPv4 addresses from the configured servers", async () => {
    const lookup = createLookup({ servers });
    expect(await lookup("site.test", new AbortController().signal)).toEqual(["192.0.2.10"]);
  });

  it("cancels only the aborted lookup's query", async () => {
    const lookup = createLookup({ servers, timeoutMs: 5_000 });
    const gone = new AbortController();
    const started = Date.now();
    const abandoned = lookup("slow.test", gone.signal);
    const kept = lookup("kept.test", new AbortController().signal);
    setTimeout(() => gone.abort(), 20);
    await expect(abandoned).rejects.toMatchObject({ code: "ECANCELLED" });
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(await kept).toEqual(["192.0.2.10"]);
  });

  it("gives up after its own timeout", async () => {
    const lookup = createLookup({ servers, timeoutMs: 100, tries: 1 });
    await expect(lookup("slow.timeout.test", new AbortController().signal)).rejects.toMatchObject({
      code: "ETIMEOUT",
    });
  });

  it("sends nothing for an already aborted signal", async () => {
    const lookup = createLookup({ servers });
    const gone = new AbortController();
    gone.abort(new Error("gone"));
    await expect(lookup("never.test", gone.signal)).rejects.toThrow("gone");
    expect(queried).not.toContain("never.test");
  });
});
