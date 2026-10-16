import { createHash } from "node:crypto";
import type {
  BootProgress,
  ComputerAction,
  ComputerFrameMeta,
  ComputerFrameRequest,
  ComputerState,
} from "@hush/contracts";
import * as z from "zod";
import type { Bot } from "./domain.js";

export type { BootProgress, ComputerAction } from "@hush/contracts";
export { ComputerActionSchema } from "@hush/contracts";

/**
 * Provider-neutral computer boundary. A machine is one computer (a cloud
 * sandbox) with one home; each bot on it drives a screen of its own. The E2B
 * and Daytona adapters live outside core; tests use an in-memory fake. All paths are relative to the machine's home
 * directory and must stay inside it.
 */
export interface ComputerProvider {
  readonly kind: "e2b" | "daytona" | "host" | "fake";
  /**
   * One screen on a machine. Handles that name the same machine share its
   * state, boot and stop, home, shell and browser sessions; observe, act and
   * stream reach only their own screen, and exec runs on it.
   */
  computer(screen: ScreenRef): Computer;
}

/** Which machine, and which screen on it. */
export interface ScreenRef {
  /** Names the machine: its sandbox, and its home. */
  machineId: string;
  /**
   * The bot's own screen on a shared machine; null is the machine's default
   * screen, for a machine that serves a single bot.
   */
  screenId: string | null;
}

/**
 * The Confidential machine every bot an owner has lives on. Opaque and
 * stable: providers name sandboxes and homes after it, and it never reveals
 * the owner's id. The "cloud" salt keeps the machines owners already had.
 */
export function sharedMachineId(userId: string): string {
  const digest = createHash("sha256").update(`hush.machine.v1\0${userId}\0cloud`).digest("hex");
  return `m${digest.slice(0, 32)}`;
}

/**
 * Where a bot's computer lives: one machine per owner, shared by all their
 * bots and task sessions, with a screen per bot. Files, shell credentials
 * and browser sign-ins are common to them; screens are not.
 */
export function botScreen(bot: Pick<Bot, "id" | "userId">): ScreenRef {
  return { machineId: sharedMachineId(bot.userId), screenId: bot.id };
}

/** A bot's screen together with the machine it is on, as the boot registry tracks it. */
export interface BotComputer {
  machineId: string;
  computer: Computer;
}

/** The bot's computer, or null when no cloud backend is configured. */
export function botComputerFor(
  provider: ComputerProvider | null,
  bot: Pick<Bot, "id" | "userId">,
): BotComputer | null {
  if (!provider) return null;
  const screen = botScreen(bot);
  return { machineId: screen.machineId, computer: provider.computer(screen) };
}

/** The owner's own machine: one for the account, on its single screen. */
const HOST_SCREEN: ScreenRef = { machineId: "host", screenId: null };

/**
 * The owner's own machine for a bot, additive to its Confidential one.
 * Resolved only when the host backend is present AND the owner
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
  /**
   * Runs in the shared home, with GUI programs opening on this screen.
   * Attended and unattended runs have the same desktop access.
   */
  exec(command: string, options?: ComputerExecOptions): Promise<ExecResult>;
  /**
   * Screenshot of this screen as a PNG, scaled down to `maxWidth` when given.
   * Actions always take screen coordinates; callers that act on a scaled
   * screenshot scale their coordinates back up by `screen.width / width`.
   */
  observe(options?: ComputerObserveOptions): Promise<ComputerScreenshot>;
  /** Live view of this screen as a multipart image stream, until the signal aborts. */
  stream(signal: AbortSignal): Promise<ComputerStream>;
  /**
   * A latest image or patch relative to the viewer's last drawn frame, held
   * for `waitMs` until the screen changes when asked; never boots.
   */
  frame?(options: ComputerFrameRequest, signal: AbortSignal): Promise<ComputerFrameAnswer>;
  /**
   * Hands a running machine its browsers' egress again, with every screen's
   * route as the grants stand now; a machine that is off gets them at its
   * next boot. Never boots.
   */
  refreshEgress?(): Promise<void>;
  /**
   * Takes every screen's browsers and desktops down and brings the default
   * desktop back; files and browser profiles stay. Needs a running machine.
   * Absent on a computer that cannot (the owner's own machine, by design).
   */
  restartDesktop?(): Promise<void>;
  /**
   * Quits every browser and removes every browser profile, so every sign-in
   * is forgotten; files stay and screens stay up. Needs a running machine.
   */
  signOut?(): Promise<void>;
  /**
   * Machine and home gone, paused or running; the next `ensureRunning`
   * creates a fresh one. One provider call, no wait for the provider to
   * finish; the next boot waits that out.
   */
  destroy?(): Promise<void>;
  /**
   * Performs the actions in order. While the screen shows a human check
   * (`ComputerChallenge`), the computer performs none of the bot's and throws
   * `ComputerChallengeError`; the owner's, from their takeover, go through.
   * Site-based input restrictions are retired. Older computer runtimes may
   * still return `ComputerHandsOffError` until they are updated.
   */
  act(actions: ComputerAction[], options?: ComputerActOptions): Promise<void>;
  /**
   * The text of the page on this screen's browser, through the hush
   * extension (no DevTools): after opening `url` when given. Null when no
   * web page is open. Absent on a computer that cannot (the owner's own
   * machine); an older computer runtime throws ComputerPageUnsupportedError.
   */
  readPage?(options: ComputerPageOptions): Promise<ComputerPage | null>;
  readFile(path: string): Promise<string>;
  writeFile(path: string, content: string): Promise<void>;
  listFiles(path: string): Promise<FileEntry[]>;
}

export interface ComputerPageOptions {
  /** Open this address first (the current tab, or a new one with `newTab`). */
  url?: string;
  newTab?: boolean;
  /** The slice of the page text to return. */
  offset?: number;
  limit?: number;
  /** Include the page's links (text and address). */
  links?: boolean;
}

/** A web page as the screen's browser shows it: text, not pixels. */
export interface ComputerPage {
  url: string;
  title: string;
  /** Length of the whole text; `text` is the requested slice of it. */
  total: number;
  text: string;
  links?: { text: string; href: string }[];
  /** The human check the screen's browser reports, as on a screenshot. */
  challenge?: ComputerChallenge | null;
}

/** An older computer image has no page route; the model falls back to screenshots. */
export class ComputerPageUnsupportedError extends Error {
  constructor() {
    super("This computer's runtime cannot read pages as text yet.");
    this.name = "ComputerPageUnsupportedError";
  }
}

export interface ComputerObserveOptions {
  maxWidth?: number;
  /** PNG unless asked: the bot's own look is a JPEG, a third of the bytes. */
  format?: "png" | "jpeg";
  /** Wait for the screen to stop changing first, this long at most. */
  settleMs?: number;
}

export interface ComputerScreenshot {
  base64: string;
  mediaType: "image/png" | "image/jpeg";
  /** Pixel size of the image itself. */
  width: number;
  height: number;
  /** Pixel size of the desktop the image was taken from. */
  screen: { width: number; height: number };
  /** The human check the screen's browser reports on it; null or absent is none. */
  challenge?: ComputerChallenge | null;
  /**
   * Legacy site-gate marker from older runtimes. New runtimes omit it;
   * callers must not require it before permitting desktop actions.
   */
  handsOff?: boolean;
}

export interface ComputerActOptions {
  /** The owner driving the desktop from their takeover: a human check is theirs to pass. */
  holder?: "owner";
  /** A run nobody watches: a scheduled run, or one in Auto approve. */
  unattended?: boolean;
}

export interface ComputerExecOptions {
  timeoutMs?: number;
  /** Run context retained for wire compatibility; no desktop restriction. */
  unattended?: boolean;
}

/**
 * A human-verification page on screen, as the computer's own browser reports
 * it (infra/computer/control.py `challenge`): a CAPTCHA, Turnstile or managed
 * challenge the bot must leave to its owner. The origin names the site only
 * (browser.py bounds it at scheme, host and port), never a path, query or
 * title; it reaches the owner's request and nothing else.
 */
export const ComputerChallengeSchema = z.object({
  kind: z.enum(["cloudflare", "hcaptcha", "recaptcha", "other"]),
  origin: z.string().min(1).max(268),
});
export type ComputerChallenge = z.infer<typeof ComputerChallengeSchema>;

/** The computer refused the bot's actions because its screen shows a human check. */
export class ComputerChallengeError extends Error {
  readonly challenge: ComputerChallenge;
  /** How many of the batch's actions ran before the refusal. */
  readonly performed: number;

  constructor(challenge: ComputerChallenge, performed = 0) {
    super("The computer is showing a human check.");
    this.name = "ComputerChallengeError";
    this.challenge = challenge;
    this.performed = performed;
  }
}

/**
 * An older runtime refused input under the retired site policy.
 * Kept for wire compatibility during computer upgrades; names no site.
 */
export class ComputerHandsOffError extends Error {
  /** How many of the batch's actions ran before the refusal. */
  readonly performed: number;

  constructor(performed = 0) {
    super("The computer's older runtime still enforces site-based input restrictions.");
    this.name = "ComputerHandsOffError";
    this.performed = performed;
  }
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

export interface ComputerFrameAnswer {
  /** The frame, or null while the screen still matches the request's `after`. */
  frame: ComputerFrame | null;
  /** The computer held the request as asked; a runtime from before holds answers at once. */
  waited: boolean;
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
