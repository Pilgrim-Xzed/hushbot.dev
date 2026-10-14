/**
 * Builds the Daytona snapshot the cloud computer boots from:
 *
 *   pnpm computer:daytona-snapshot [<image>] [<name>]
 *
 * Daytona pulls the published desktop image, which must be linux/amd64: its
 * runners refuse any other architecture. Every sandbox runs the snapshot's
 * entrypoint (start.sh) on every start. No token is baked in: each sandbox
 * carries its own machine's control token as a sandbox env var, which
 * start.sh reads. No overlay: a Daytona snapshot is the published image as
 * is, so it carries the hands-off gate only from v0.0.7.
 *
 * Talks to Daytona's REST API directly, without the SDK, so nothing opens a
 * WebSocket or sends telemetry. Reads DAYTONA_API_KEY, which needs
 * write:snapshots (the runtime key's write:sandboxes is not enough; the
 * Daytona dashboard can create the snapshot instead), plus the optional
 * DAYTONA_API_URL and DAYTONA_TARGET (the snapshot's region; sandboxes must be
 * created in the same one). Idempotent: an active snapshot is left alone and
 * an inactive one is reactivated. A snapshot's resources never change, so one
 * built with other resources is refused rather than reused. Prints only the
 * snapshot's id, name, and state.
 */
import { setTimeout as sleep } from "node:timers/promises";
import { COMPUTER_IMAGE } from "./computer-image.ts";

const DEFAULT_NAME = "hush-computer";
const DEFAULT_API_URL = "https://app.daytona.io/api";
// Every sandbox gets the snapshot's resources. One sandbox serves all of an
// owner's cloud bots, a screen and a browser each, so it gets Daytona's
// per-sandbox maximum.
const CPU = 4;
const MEMORY_GIB = 8;
const DISK_GIB = 10;
// Daytona's daemon is PID 1 and runs this in the sandbox's entrypoint
// session, so tini runs as a subreaper (-s) to keep reaping zombies.
const ENTRYPOINT = ["/usr/bin/tini", "-s", "--", "/opt/hush/start.sh"];
// Daytona polls a build forever; this script gives up after 30 minutes.
const DEADLINE_MS = 30 * 60_000;
const POLL_INTERVAL_MS = 5_000;
const REQUEST_TIMEOUT_MS = 60_000;

interface Snapshot {
  id: string;
  name: string;
  state: string;
  imageName?: string;
  errorReason?: string | null;
  cpu?: number;
  /** GiB, like `memory` on create. */
  mem?: number;
  disk?: number;
}

const [image = COMPUTER_IMAGE, name = DEFAULT_NAME] = process.argv.slice(2);
const apiKey = process.env.DAYTONA_API_KEY;
if (!apiKey) {
  console.error("Set DAYTONA_API_KEY (a key with write:snapshots) to build the snapshot.");
  process.exit(1);
}
const apiUrl = (process.env.DAYTONA_API_URL || DEFAULT_API_URL).replace(/\/+$/, "");
if (!apiUrl.startsWith("https://")) {
  console.error("DAYTONA_API_URL must be an https URL.");
  process.exit(1);
}
const target = process.env.DAYTONA_TARGET || undefined;
const deadline = Date.now() + DEADLINE_MS;

async function call(
  method: "GET" | "POST",
  path: string,
  body?: unknown,
): Promise<{ status: number; payload: unknown }> {
  let response: Response;
  try {
    response = await fetch(`${apiUrl}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${apiKey}`,
        accept: "application/json",
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      // Never follow a redirect: the API key must not leave the API origin.
      redirect: "error",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw new Error(`The Daytona API at ${apiUrl} is unreachable.`);
  }
  const text = await response.text();
  let payload: unknown;
  try {
    payload = text.trim() === "" ? {} : JSON.parse(text);
  } catch {
    payload = undefined;
  }
  return { status: response.status, payload };
}

/** Daytona's own error message, never the raw body. */
function errorDetail(payload: unknown): string {
  const message = (payload as { message?: unknown } | undefined)?.message;
  if (typeof message === "string") return message;
  if (Array.isArray(message)) return message.filter((item) => typeof item === "string").join("; ");
  return "";
}

function failure(action: string, status: number, payload: unknown): Error {
  if (status === 401) return new Error("Daytona rejected the API key. Check DAYTONA_API_KEY.");
  if (status === 403) {
    return new Error(
      "The Daytona API key lacks write:snapshots. Use a key that has it, or create the snapshot in the Daytona dashboard.",
    );
  }
  const detail = errorDetail(payload);
  return new Error(`Daytona ${action} failed (${status})${detail ? `: ${detail}` : "."}`);
}

function asSnapshot(payload: unknown): Snapshot {
  const snapshot = payload as Partial<Snapshot> | undefined;
  if (
    typeof snapshot?.id !== "string" ||
    typeof snapshot.name !== "string" ||
    typeof snapshot.state !== "string"
  ) {
    throw new Error("Daytona returned an unexpected snapshot.");
  }
  return snapshot as Snapshot;
}

async function getSnapshot(): Promise<Snapshot | undefined> {
  const { status, payload } = await call("GET", `/snapshots/${encodeURIComponent(name)}`);
  if (status === 404) return undefined;
  if (status !== 200) throw failure("snapshot lookup", status, payload);
  return asSnapshot(payload);
}

async function waitUntilActive(snapshot: Snapshot): Promise<Snapshot> {
  let current = snapshot;
  for (;;) {
    if (current.state === "active") return current;
    if (current.state === "error" || current.state === "build_failed") {
      throw new Error(
        `The snapshot build failed: ${current.errorReason || current.state}. Delete "${name}" in the Daytona dashboard, then run this again.`,
      );
    }
    if (Date.now() >= deadline) {
      throw new Error(
        `The snapshot is still ${current.state} after 30 minutes. Check the Daytona dashboard, then run this again.`,
      );
    }
    await sleep(POLL_INTERVAL_MS);
    const next = await getSnapshot();
    if (!next) throw new Error("The snapshot disappeared while it was building.");
    current = next;
  }
}

/** True when the snapshot reports resources other than the ones this script builds. */
function otherResources(snapshot: Snapshot): boolean {
  const wanted: Array<[number | undefined, number]> = [
    [snapshot.cpu, CPU],
    [snapshot.mem, MEMORY_GIB],
    [snapshot.disk, DISK_GIB],
  ];
  return wanted.some(([actual, value]) => typeof actual === "number" && actual !== value);
}

/** Image references compare without Docker Hub's implicit registry prefix. */
function sameImage(a: string, b: string): boolean {
  const normalize = (ref: string) => ref.replace(/^docker\.io\//, "");
  return normalize(a) === normalize(b);
}

async function build(): Promise<Snapshot> {
  const existing = await getSnapshot();
  if (existing) {
    if (existing.imageName && !sameImage(existing.imageName, image)) {
      throw new Error(
        `Snapshot "${name}" already exists with another image; delete it or pass another name.`,
      );
    }
    if (otherResources(existing)) {
      throw new Error(
        `Snapshot "${name}" already exists with other resources (a machine needs ${CPU} CPUs, ${MEMORY_GIB} GiB of memory and ${DISK_GIB} GiB of disk). Delete it in the Daytona dashboard, or pass another name and set DAYTONA_SNAPSHOT to it.`,
      );
    }
    if (existing.state === "inactive") {
      const path = `/snapshots/${encodeURIComponent(existing.id)}/activate`;
      const { status, payload } = await call("POST", path);
      if (status < 200 || status >= 300) throw failure("snapshot activation", status, payload);
      return waitUntilActive(asSnapshot(payload));
    }
    return waitUntilActive(existing);
  }
  const { status, payload } = await call("POST", "/snapshots", {
    name,
    imageName: image,
    entrypoint: ENTRYPOINT,
    cpu: CPU,
    memory: MEMORY_GIB,
    disk: DISK_GIB,
    ...(target ? { regionId: target } : {}),
  });
  if (status < 200 || status >= 300) throw failure("snapshot create", status, payload);
  return waitUntilActive(asSnapshot(payload));
}

try {
  const snapshot = await build();
  console.log(`${snapshot.id} ${snapshot.name} ${snapshot.state}`);
} catch (error) {
  const message = error instanceof Error ? error.message : "The snapshot build failed.";
  console.error(message.split(apiKey).join("[redacted]"));
  process.exit(1);
}
