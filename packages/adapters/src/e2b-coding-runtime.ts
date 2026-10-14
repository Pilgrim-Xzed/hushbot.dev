import { createHash, createHmac } from "node:crypto";
import * as z from "zod";
import type { CodingFile, CodingResult } from "@hush/contracts";
import { CodingCheckSchema, CodingFileSchema, CODING_SOURCE_BYTES_MAX } from "@hush/contracts";
import type { CodingRunnerRequest, CodingVerification } from "@hush/core";
import type * as E2bSdk from "e2b";
import type { CodingRuntime } from "./opencode-coding-runner.js";
import { OPENCODE_CODING_VERSION } from "./opencode-coding-runner.js";

export interface E2bCodingSandbox {
  id: string;
  domain: string;
  trafficAccessToken: string;
  write(path: string, content: string): Promise<void>;
  run(command: string, background?: boolean): Promise<string>;
  kill(): Promise<void>;
}
export interface E2bCodingSandboxApi {
  find(metadata: Record<string, string>): Promise<{ id: string; metadata: Record<string, string> }[]>;
  create(input: { metadata: Record<string, string>; timeoutMs: number; allowOut: string[] }): Promise<E2bCodingSandbox>;
  connect(id: string): Promise<E2bCodingSandbox>;
}
export interface E2bCodingRuntimeOptions {
  apiKey: string;
  template: string;
  controlSecret: string;
  domain?: string;
  modelAccess(taskId: string): Promise<{ baseUrl: string; token: string; model: string }>;
  /** Explicit outbound destinations for dependency installs. Broker host is added for the engine only. */
  networkAllowOut?: string[];
  sandboxApi?: E2bCodingSandboxApi;
}

const ROOT = "/var/lib/hush-coding";
const DRIVER = "/opt/hush-coding/control.py";
const ID = /^[A-Za-z0-9_-]{1,128}$/;
const Snapshot = z.array(CodingFileSchema);
const Verification = z.object({ state: z.enum(["running", "completed"]), checks: z.array(CodingCheckSchema).max(10) });

function createSdkApi(options: E2bCodingRuntimeOptions): E2bCodingSandboxApi {
  const connection = { apiKey: options.apiKey, logger: {}, ...(options.domain ? { domain: options.domain } : {}) };
  function wrap(sandbox: E2bSdk.Sandbox): E2bCodingSandbox {
    if (!sandbox.trafficAccessToken) throw new Error("Coding sandbox requires private ingress");
    return {
      id: sandbox.sandboxId, domain: sandbox.sandboxDomain, trafficAccessToken: sandbox.trafficAccessToken,
      async write(path, content) { await sandbox.files.write(path, content, { user: "root" }); },
      async run(command, background = false) {
        if (background) {
          const handle = await sandbox.commands.run(command, { user: "root", background: true, timeoutMs: 0 });
          await handle.disconnect();
          return "";
        }
        const response = await sandbox.commands.run(command, { user: "root", timeoutMs: 30_000 });
        if (response.exitCode !== 0) throw new Error("Coding sandbox command failed");
        return response.stdout;
      },
      async kill() { await sandbox.kill(); },
    };
  }
  return {
    async find(metadata) {
      const sdk = await import("e2b");
      const paginator = sdk.Sandbox.list({ ...connection, query: { metadata, state: ["running", "paused"] }, order: "asc" });
      const rows: { id: string; metadata: Record<string, string> }[] = [];
      while (paginator.hasNext) {
        const page = await paginator.nextItems();
        for (const item of page) if (Object.entries(metadata).every(([key, value]) => item.metadata[key] === value)) rows.push({ id: item.sandboxId, metadata: item.metadata });
        if (rows.length > 10) throw new Error("Ambiguous coding workspace");
      }
      return rows;
    },
    async create(input) {
      const sdk = await import("e2b");
      return wrap(await sdk.Sandbox.create(options.template, { ...connection, metadata: input.metadata,
        timeoutMs: input.timeoutMs, lifecycle: { onTimeout: "kill" },
        network: { allowPublicTraffic: false, allowOut: input.allowOut, denyOut: ["0.0.0.0/0", "::/0"] },
      }));
    },
    async connect(id) { const sdk = await import("e2b"); return wrap(await sdk.Sandbox.connect(id, connection)); },
  };
}

function parseOutput(text: string): unknown {
  if (Buffer.byteLength(text) > CODING_SOURCE_BYTES_MAX * 3) throw new Error("Coding evidence too large");
  return JSON.parse(text) as unknown;
}

/** Dedicated machines: no owner browser state, no GitHub key, no deployment credentials. */
export function createE2bCodingRuntime(options: E2bCodingRuntimeOptions): CodingRuntime {
  if (options.controlSecret.length < 32) throw new Error("Coding control secret must have at least 32 characters");
  const api = options.sandboxApi ?? createSdkApi(options);
  const active = new Map<string, E2bCodingSandbox>();
  const opening = new Map<string, Promise<string>>();
  const verifierOpening = new Map<string, Promise<CodingVerification>>();
  const token = (taskId: string) => createHmac("sha256", options.controlSecret).update(`coding:${taskId}`).digest("hex");
  const metadataFor = (taskId: string, role: string) => ({ hushCodingTask: taskId, hushCodingRole: role });
  async function engine(taskId: string): Promise<E2bCodingSandbox> {
    if (!ID.test(taskId)) throw new Error("Invalid coding workspace");
    const cached = active.get(taskId);
    if (cached) return cached;
    const rows = await api.find(metadataFor(taskId, "engine"));
    if (rows.length !== 1) throw new Error("Coding workspace unavailable");
    const sandbox = await api.connect(rows[0]!.id);
    active.set(taskId, sandbox);
    return sandbox;
  }
  async function initialize(request: CodingRunnerRequest): Promise<string> {
    if (!ID.test(request.taskId)) throw new Error("Invalid coding workspace");
    const digest = createHash("sha256").update(JSON.stringify({ source: request.source, config: request.config, mode: request.mode })).digest("hex");
    const labels = metadataFor(request.taskId, "engine");
    const existing = await api.find(labels);
    if (existing.length > 1 || existing.some((row) => row.metadata.hushCodingDigest !== digest)) throw new Error("Ambiguous coding workspace");
    const access = await options.modelAccess(request.taskId);
    const broker = new URL(access.baseUrl);
    if (broker.protocol !== "https:" || broker.username || broker.password || broker.hash || broker.search || !access.token || !access.model) throw new Error("Invalid coding model access");
    const sandbox = existing[0] ? await api.connect(existing[0].id) : await api.create({ metadata: { ...labels, hushCodingDigest: digest },
      timeoutMs: request.config.maxDurationMinutes * 60_000,
      allowOut: [...new Set([broker.hostname, ...(options.networkAllowOut ?? [])])],
    });
    active.set(request.taskId, sandbox);
    // A root-owned atomic marker prevents a retry from rewriting an active source tree.
    const state = z.object({ prepared: z.boolean(), digest: z.string().optional() }).parse(parseOutput(await sandbox.run(`${DRIVER} state`)));
    if (state.prepared && state.digest !== digest) throw new Error("Coding workspace mismatch");
    if (!state.prepared) {
      await sandbox.write(`${ROOT}/plan.json`, JSON.stringify({ digest, request, access, password: token(request.taskId), version: OPENCODE_CODING_VERSION }));
      await sandbox.run(`${DRIVER} prepare`);
    }
    await sandbox.run(`${DRIVER} start`, true);
    // Readiness is bounded and authenticated, and verifies the pinned version.
    await sandbox.run(`${DRIVER} ready`);
    return request.taskId;
  }
  async function verify(taskId: string, request: CodingRunnerRequest, result: CodingResult): Promise<CodingVerification> {
    if (request.config.verificationCommands.length === 0) return { state: "completed", checks: [] };
    const digest = createHash("sha256").update(JSON.stringify({ patch: result.patchDigest, source: request.source.sourceSha, commands: request.config.verificationCommands, cwd: request.config.workingDirectory })).digest("hex");
    const metadata = { ...metadataFor(taskId, "verification"), hushCodingDigest: digest };
    const existing = await api.find(metadata);
    if (existing.length > 1) throw new Error("Ambiguous coding verification");
    const sandbox = existing[0] ? await api.connect(existing[0].id) : await api.create({ metadata, timeoutMs: Math.min(request.config.maxDurationMinutes, 15) * 60_000,
      allowOut: options.networkAllowOut ?? [],
    });
    const state = z.object({ prepared: z.boolean(), digest: z.string().optional() }).parse(parseOutput(await sandbox.run(`${DRIVER} state`)));
    if (!state.prepared) {
      const files = new Map(request.source.files.map((file) => [file.path, file]));
      for (const change of result.files) {
        if (change.after === null) files.delete(change.path);
        else files.set(change.path, { path: change.path, content: change.after, mode: change.mode });
      }
      // No modelAccess callback, provider configuration, token or engine password enters this machine.
      await sandbox.write(`${ROOT}/plan.json`, JSON.stringify({ digest, files: [...files.values()], workingDirectory: request.config.workingDirectory,
        commands: request.config.verificationCommands, patchDigest: result.patchDigest,
        commandTimeoutMs: Math.floor(Math.min(request.config.maxDurationMinutes * 60_000, 14 * 60_000) / request.config.verificationCommands.length),
      }));
      await sandbox.run(`${DRIVER} prepare-verification`);
    } else if (state.digest !== digest) throw new Error("Coding verification mismatch");
    await sandbox.run(`${DRIVER} verify`, true);
    const evidence = Verification.parse(parseOutput(await sandbox.run(`${DRIVER} verification-status`)));
    if (evidence.checks.some((check, index) => check.patchDigest !== result.patchDigest || check.command !== request.config.verificationCommands[index])) throw new Error("Invalid coding verification evidence");
    return evidence;
  }

  return {
    async open(request) {
      let current = opening.get(request.taskId);
      if (!current) { current = initialize(request).finally(() => opening.delete(request.taskId)); opening.set(request.taskId, current); }
      try { return await current; } catch { throw new Error("Coding workspace could not start"); }
    },
    async connect(workspaceId) {
      const sandbox = await engine(workspaceId);
      if (!ID.test(sandbox.id) || !/^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(sandbox.domain) || !sandbox.trafficAccessToken) throw new Error("Invalid coding endpoint");
      return { baseUrl: `https://4096-${sandbox.id}.${sandbox.domain}`, headers: {
        authorization: `Basic ${Buffer.from(`opencode:${token(workspaceId)}`).toString("base64")}`,
        "e2b-traffic-access-token": sandbox.trafficAccessToken,
      } };
    },
    async snapshot(workspaceId): Promise<CodingFile[]> { return Snapshot.parse(parseOutput(await (await engine(workspaceId)).run(`${DRIVER} snapshot`))); },
    async verify(workspaceId, request, result) {
      if (workspaceId !== request.taskId) throw new Error("Coding workspace mismatch");
      const key = `${workspaceId}:${result.patchDigest}`;
      let current = verifierOpening.get(key);
      if (!current) { current = verify(workspaceId, request, result).finally(() => verifierOpening.delete(key)); verifierOpening.set(key, current); }
      return current;
    },
    async close(workspaceId) {
      if (!ID.test(workspaceId)) throw new Error("Invalid coding workspace");
      active.delete(workspaceId);
      const rows = await api.find({ hushCodingTask: workspaceId });
      for (const row of rows) await (await api.connect(row.id)).kill();
    },
  };
}
