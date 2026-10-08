import { createHash } from "node:crypto";
import type {
  BootProgress,
  BotComputerType,
  ComputerAction,
  ComputerFrameMeta,
  ComputerFrameRequest,
  ComputerState,
} from "@hush/contracts";
import type { Bot } from "./domain.js";

export type { BootProgress, ComputerAction } from "@hush/contracts";
export { ComputerActionSchema } from "@hush/contracts";

/**
 * Provider-neutral computer boundary. A machine is one computer (container
 * or sandbox) with one home; each bot on it drives a screen of its own. The
 * Docker, microsandbox, E2B, and Daytona adapters live outside core; tests
 * use an in-memory fake. All paths are relative to the machine's home
 * directory and must stay inside it.
 */
export interface ComputerProvider {
  readonly kind: "docker" | "microsandbox" | "e2b" | "daytona" | "host" | "fake";
  /**
   * One screen on a machine. Handles that name the same machine share its
   * state, boot and stop, home, shell and browser sessions; observe, act and
   * stream reach only their own screen, and exec runs on it.
   */
  computer(screen: ScreenRef): Computer;
}

/** Which machine, and which screen on it. */
export interface ScreenRef {
  /** Names the machine: its container or sandbox, and its home. */
  machineId: string;
  /**
   * The bot's own screen on a shared machine; null is the machine's default
   * screen, for a machine that serves a single bot.
   */
  screenId: string | null;
}

/** One provider slot per computer type; a null slot means that type is unavailable. */
export type ComputerProviders = {
  readonly [T in BotComputerType]: ComputerProvider | null;
};

/** The provider serving a bot's computer type, or null when that slot is empty. */
export function computerProviderFor(
  providers: ComputerProviders | null,
  computerType: BotComputerType,
): ComputerProvider | null {
  return providers?.[computerType] ?? null;
}

/**
 * The machine every bot an owner has of one shared computer type lives on.
 * Opaque and stable: providers name containers, sandboxes and homes after it,
 * and it never reveals the owner's id.
 */
export function sharedMachineId(userId: string, computerType: BotComputerType): string {
  const digest = createHash("sha256")
    .update(`hush.machine.v1\0${userId}\0${computerType}`)
    .digest("hex");
  return `m${digest.slice(0, 32)}`;
}

/**
 * Where a bot's computer lives. A confidential bot gets a cloud machine of
 * its own, on its default screen. Its task sessions use separate screens on
 * that same machine, keeping their files and sign-ins within the same
 * confidential bot. Every other type is one machine per owner, shared by
 * all their bots of that type, with a screen per bot: files, shell
 * credentials and browser sign-ins are common to them; screens are not.
 */
export function botScreen(
  bot: Pick<Bot, "id" | "userId" | "computerType" | "parentBotId">,
): ScreenRef {
  if (bot.computerType === "confidential") {
    return { machineId: bot.parentBotId ?? bot.id, screenId: bot.parentBotId ? bot.id : null };
  }
  return { machineId: sharedMachineId(bot.userId, bot.computerType), screenId: bot.id };
}

/** A bot's screen together with the machine it is on, as the boot registry tracks it. */
export interface BotComputer {
  machineId: string;
  computer: Computer;
}

/** The bot's computer on its type's provider, or null when that type is unavailable. */
export function botComputerFor(
  providers: ComputerProviders | null,
  bot: Pick<Bot, "id" | "userId" | "computerType" | "parentBotId">,
): BotComputer | null {
  const provider = computerProviderFor(providers, bot.computerType);
  if (!provider) return null;
  const screen = botScreen(bot);
  return { machineId: screen.machineId, computer: provider.computer(screen) };
}

/** The owner's own machine: one for the account, on its single screen. */
const HOST_SCREEN: ScreenRef = { machineId: "host", screenId: null };

/**
 * The owner's own machine for a bot, additive to and independent of its
 * computerType. Resolved only when the host backend is present AND the owner
 * has an active grant — the single place consent gates any access to the Mac,
 * so a missing host or a revoked grant returns null and no boot or action is
 * possible. The same machine and screen back every bot.
 */
export function localComputerFor(
  host: ComputerProvider | null,
  grantActive: boolean,
): Computer | null {
  if (!host || !grantActive) return null;
  return host.computer(HOST_SCREEN);
}

/** How every adapter words a computer that is off, unreachable, or not up yet. */
const COMPUTER_GONE = /\b(?:is off|unreachable|not available yet|was deleted)\b/i;

/**
 * True when a computer call failed because the computer itself went away,
 * not because the command did: only then is a boot worth rejoining.
 */
export function isComputerGone(error: unknown): boolean {
  return error instanceof Error && COMPUTER_GONE.test(error.message);
}

export interface EnsureRunningOptions {
  /** Called as the boot advances; providers that cannot tell never call it. */
  onProgress?: (progress: BootProgress) => void;
}

export interface Computer {
  /** The machine's state; every screen on it shares it. */
  status(): Promise<ComputerState>;
  /** Boots the machine when it is off; resolves once it accepts commands. */
  ensureRunning(options?: EnsureRunningOptions): Promise<void>;
  /** Stops the whole machine, every screen on it. */
  stop(): Promise<void>;
  /** Runs in the shared home, with GUI programs opening on this screen. */
  exec(command: string, options?: { timeoutMs?: number }): Promise<ExecResult>;
  /**
   * Screenshot of this screen as a PNG, scaled down to `maxWidth` when given.
   * Actions always take screen coordinates; callers that act on a scaled
   * screenshot scale their coordinates back up by `screen.width / width`.
   */
  observe(options?: { maxWidth?: number }): Promise<ComputerScreenshot>;
  /** Live view of this screen as a multipart image stream, until the signal aborts. */
  stream(signal: AbortSignal): Promise<ComputerStream>;
  /** A latest image or patch relative to the viewer's last drawn frame; never boots. */
  frame?(options: ComputerFrameRequest, signal: AbortSignal): Promise<ComputerFrame | null>;
  act(actions: ComputerAction[]): Promise<void>;
  readFile(path: string): Promise<string>;
  writeFile(path: string, content: string): Promise<void>;
  listFiles(path: string): Promise<FileEntry[]>;
}

export interface ComputerScreenshot {
  pngBase64: string;
  /** Pixel size of the PNG itself. */
  width: number;
  height: number;
  /** Pixel size of the desktop the PNG was taken from. */
  screen: { width: number; height: number };
}

export interface ComputerStream {
  /** e.g. "multipart/x-mixed-replace; boundary=frame" */
  contentType: string;
  body: ReadableStream<Uint8Array>;
}

export interface ComputerFrame {
  meta: ComputerFrameMeta;
  contentType: "image/jpeg" | "image/png";
  bytes: Uint8Array;
}

/** An older computer image can still serve its legacy multipart stream. */
export class ComputerFrameUnsupportedError extends Error {
  constructor() {
    super("The computer does not support incremental frames.");
    this.name = "ComputerFrameUnsupportedError";
  }
}

export interface ExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface FileEntry {
  name: string;
  kind: "file" | "dir";
  size: number;
}
