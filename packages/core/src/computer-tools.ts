import type { ComputerSurface } from "@hush/contracts";
import {
  BrowserUrl,
  COMPUTER_HANDOFF_REASON_MAX_LENGTH,
  ComputerSurfaceSchema,
  isPrivateSocialUrl,
} from "@hush/contracts";
import * as z from "zod";
import type { AgentToolDef, AgentToolResult } from "./agent.js";
import type { Computer, ComputerAction, ComputerChallenge, ComputerPage } from "./computer.js";
import {
  ComputerActionSchema,
  ComputerChallengeError,
  ComputerChallengeSchema,
  ComputerHandsOffError,
  ComputerPageUnsupportedError,
} from "./computer.js";

const EXEC_TIMEOUT_MAX_MS = 120_000;
const OUTPUT_TAIL_CHARS = 8_000;
/** Screenshots the model sees are scaled to this width; actions scale back up. */
export const OBSERVE_MAX_WIDTH = 1280;
/** After input, the screenshot waits for the screen to stop changing, this long at most. */
export const OBSERVE_SETTLE_MS = 300;
/** Ceiling of ComputerActionSchema's coordinates. */
const COORDINATE_MAX = 4096;

export const ASK_OWNER_TOOL = "ask_owner";

/** Told to the model with every screenshot of a human check; the policy itself lives in the harness. */
export const CHALLENGE_OBSERVE_NOTICE =
  "This page is a human verification check. Do not attempt it: call ask_owner.";
/** computer_act is refused while a human check stands, by the computer itself and by the last screenshot. */
export const CHALLENGE_ACT_REFUSAL =
  "This site is asking for a human check. Call ask_owner so your owner can complete it.";
/** The owner's request when the bot asks during a human check without saying why. */
export const HUMAN_CHECK_REASON = "Verify you are human";
/** A run asks its owner to pass this many human checks; the next ask ends the task instead. */
export const HUMAN_CHECK_HANDOFF_LIMIT = 2;
/** The model's answer when the owner does not come for a human check: there is no retry. */
export const HUMAN_CHECK_TIMEOUT = "Your owner did not take over. Stop this task.";
/** The model's answer once the run's human-check handoffs are spent. */
export const HUMAN_CHECK_EXHAUSTED = "This site keeps asking for human checks. Stop this task.";
/** An older computer runtime still enforces the retired site-based input policy. */
export const HANDS_OFF_ACT_REFUSAL =
  "This computer is running an older Hush runtime that still blocks browser input on this site. Update the computer runtime to enable full browser operation; signing in or handing back control will not remove the old gate. Do not claim the website refused the action or retry the blocked input.";
/** A computer action needs a current screenshot for its coordinates. */
export const OBSERVE_BEFORE_ACTING = "Observe the screen before acting.";
/** Reading a page as text, when this computer cannot: the owner's own machine. */
export const PAGE_READ_UNAVAILABLE =
  "This computer cannot read pages as text; use computer_observe and computer_act.";
/** The computer image predates the page route; the model works from screenshots until it is updated. */
export const PAGE_READ_OUTDATED =
  "This computer is running an older Hush runtime that cannot read pages as text or open addresses. Use computer_observe and computer_act (click the address bar, type the address, press Return); your owner can update the computer runtime.";
/** The bot neither reads nor writes private messages, settings or sign-in pages. */
export const PRIVATE_PAGE_REFUSAL =
  "That page is private messaging, account settings or a sign-in page; it is not read.";
export const NO_PAGE_OPEN =
  "No web page is open on this screen. Open one with computer_read url, or computer_act with an open action.";
/** The most text one computer_read returns. */
export const PAGE_READ_LIMIT_MAX = 12_000;
export const PAGE_READ_LIMIT_DEFAULT = 8_000;
const PAGE_LINKS_MAX = 120;

const relativePath = z
  .string()
  .min(1)
  .max(512)
  .describe("Path relative to the computer home directory");

export const ComputerObserveInput = z.object({
  share: z
    .boolean()
    .default(false)
    .describe(
      "Attach this screenshot to your reply only when your owner explicitly asked to see the computer or a screenshot",
    ),
});

const ComputerActInput = z.object({
  actions: z.array(ComputerActionSchema).min(1).max(16),
  observe: z
    .boolean()
    .default(true)
    .describe(
      "Return a fresh screenshot after the actions; false only when no visual verification is needed yet",
    ),
});

const ComputerReadInput = z.object({
  url: BrowserUrl.optional().describe(
    "Open this address first, in the current tab; omit to read the page already on screen",
  ),
  newTab: z.boolean().default(false).describe("Open url in a new tab instead of the current one"),
  offset: z.number().int().min(0).default(0).describe("Start of the text slice, in characters"),
  limit: z
    .number()
    .int()
    .min(200)
    .max(PAGE_READ_LIMIT_MAX)
    .default(PAGE_READ_LIMIT_DEFAULT)
    .describe("Characters of text to return"),
  links: z.boolean().default(false).describe("Also list the page's links with their addresses"),
});

const TOOL_SCHEMAS = {
  shell: z.object({
    command: z.string().min(1).max(4000).describe("Bash command run in the home directory"),
    timeoutSeconds: z.number().int().min(1).max(120).default(60),
  }),
  computer_observe: ComputerObserveInput,
  computer_act: ComputerActInput,
  computer_read: ComputerReadInput,
  read_file: z.object({ path: relativePath }),
  write_file: z.object({ path: relativePath, content: z.string().max(200_000) }),
  list_files: z.object({ path: relativePath.default(".") }),
} as const;

/**
 * Which computer an observe/act targets: the bot's own (default) or the
 * owner's own machine. Only advertised when a local grant is active; the
 * executor reads it to pick the computer. Unknown keys are stripped on
 * execution, so a stray `target` on a base schema is harmless.
 */
const targetField = ComputerSurfaceSchema.default("own");
const OBSERVE_WITH_TARGET = ComputerObserveInput.extend({ target: targetField });
const ACT_WITH_TARGET = ComputerActInput.extend({ target: targetField });
const TargetInput = z.object({ target: ComputerSurfaceSchema.default("own") });

/** The surface a computer tool call targets, defaulting to the bot's own computer. */
export function computerToolTarget(input: unknown): ComputerSurface {
  const parsed = TargetInput.safeParse(input ?? {});
  return parsed.success ? parsed.data.target : "own";
}

/** Handled by the executor, not dispatched against the computer: it needs the control seam. */
export const AskOwnerInput = z.object({
  reason: z
    .string()
    .trim()
    .min(1)
    .max(COMPUTER_HANDOFF_REASON_MAX_LENGTH)
    .describe("What you need your owner to do on the desktop"),
});

/** During a human check the screen says why; the model may leave the reason out. */
export const AskOwnerDuringChallengeInput = z.object({
  reason: z.string().trim().max(COMPUTER_HANDOFF_REASON_MAX_LENGTH).optional(),
});

export type ComputerToolName = keyof typeof TOOL_SCHEMAS;

export function isComputerToolName(name: string): name is ComputerToolName {
  return Object.hasOwn(TOOL_SCHEMAS, name);
}

/**
 * Per-run state shared by the computer tools: the model acts in the pixels of
 * the screenshot it last saw, so every coordinate is scaled back to the
 * desktop before it is performed.
 */
export interface ComputerToolSession {
  scale: number;
  /**
   * The human check the last screenshot showed, or null. While set,
   * computer_act is refused: solving it is the owner's, never the model's.
   */
  challenge: ComputerChallenge | null;
  /** Whether this is a scheduled or Auto approve run; sent as runtime context. */
  unattended?: boolean;
  /** This run has looked at the screen at least once. */
  observed: boolean;
  /** Called with scaled actions after they succeed, before the next action. */
  onActions?(actions: ComputerAction[]): Promise<void> | void;
  /** Checked before each action of a batch; false stops the remainder. */
  shouldContinue?(): boolean;
}

export function createComputerToolSession(): ComputerToolSession {
  return { scale: 1, challenge: null, observed: false };
}

/**
 * The tool surface every bot gets against its computer. When `local` is true
 * the owner has handed over their own machine, so observe/act advertise a
 * `target` field; otherwise it is omitted and the model never sees a target it
 * cannot use. Shell and file tools are always the bot's own computer only.
 */
export function computerToolDefs({ local }: { local: boolean }): AgentToolDef[] {
  const targetNote = local
    ? ' Set target "local" to see or act on your owner\'s own computer, but only after they have handed it to you; omit target (or use "own") for your own computer.'
    : "";
  return [
    {
      name: "shell",
      description:
        "Run a bash command on your computer. Returns exit code and the tail of stdout/stderr.",
      inputSchema: TOOL_SCHEMAS.shell,
    },
    {
      name: "computer_observe",
      description:
        "Take a screenshot of your computer's desktop. Use it to see the screen before and after acting; computer_act coordinates refer to this screenshot's pixels. Set share true only when your owner explicitly asks to see the computer or a screenshot; otherwise keep share false." +
        targetNote,
      inputSchema: local ? OBSERVE_WITH_TARGET : TOOL_SCHEMAS.computer_observe,
    },
    {
      name: "computer_act",
      description:
        "Perform mouse and keyboard actions on the desktop, in order, and return a fresh screenshot of the result in this same tool call. Coordinates are pixels of the latest screenshot, so observe before your first action. Use the returned screenshot to verify; call computer_observe again only when the UI is still changing or you need new information. Batch known sequential actions, but do not guess through a new visual decision. Set observe false only when you intentionally do not need a screenshot yet. These routine screenshots are not attached to chat." +
        targetNote,
      inputSchema: local ? ACT_WITH_TARGET : TOOL_SCHEMAS.computer_act,
    },
    {
      name: "computer_read",
      description:
        "Read the web page in your computer's browser as text instead of pixels: the page on screen, or url opened first (in the current tab, or a new one with newTab). Returns the address, the title, a slice of the page's text (offset, limit, with the total) and, with links true, its links with their addresses. One call reads a thread, a search page or a channel; page through long pages with offset. Private messaging, account settings and sign-in pages are never read. To click or type afterwards, take a screenshot first (coordinates come from it); computer_act also takes an open action to navigate.",
      inputSchema: TOOL_SCHEMAS.computer_read,
    },
    {
      name: ASK_OWNER_TOOL,
      description:
        "Pause and ask your owner to take over the desktop themselves — for sign-ins, passwords, verification codes, payments, CAPTCHAs and other human checks, or anything you must not do yourself. Returns when they hand the desktop back.",
      inputSchema: AskOwnerInput,
    },
    {
      name: "read_file",
      description: "Read a text file from your computer's home directory.",
      inputSchema: TOOL_SCHEMAS.read_file,
    },
    {
      name: "write_file",
      description: "Write a text file inside your computer's home directory.",
      inputSchema: TOOL_SCHEMAS.write_file,
    },
    {
      name: "list_files",
      description:
        "List a directory inside your computer's home directory. Returns bounded JSON with entries, total and omitted counts; use a narrower path or shell to inspect omitted entries.",
      inputSchema: TOOL_SCHEMAS.list_files,
    },
  ];
}

function text(value: string): AgentToolResult {
  return { parts: [{ type: "text", text: value }] };
}

function failure(message: string): AgentToolResult {
  return { parts: [{ type: "text", text: message }], isError: true };
}

function tail(value: string): string {
  return value.length <= OUTPUT_TAIL_CHARS ? value : value.slice(-OUTPUT_TAIL_CHARS);
}

function scaleCoordinate(value: number, scale: number): number {
  return Math.min(COORDINATE_MAX, Math.max(0, Math.round(value * scale)));
}

function performedText(count: number): string {
  return `Performed ${count} action${count === 1 ? "" : "s"}.`;
}

function controlChanged(): AgentToolResult {
  return failure("Your owner took over the desktop. Observe the screen before continuing.");
}

type ObserveOptions = {
  /** Mid-batch: the owner may have taken the desktop since the last look. */
  checkControl?: boolean;
  /** Right after input: let the screen settle first. */
  settle?: boolean;
  /** A screenshot the owner will see stays a PNG; the model's own look is a JPEG. */
  format?: "png" | "jpeg";
};

async function observeComputer(
  computer: Computer,
  session: ComputerToolSession,
  { checkControl = false, settle = false, format = "jpeg" }: ObserveOptions = {},
): Promise<AgentToolResult> {
  if (checkControl && session.shouldContinue?.() === false) return controlChanged();
  const shot = await computer.observe({
    maxWidth: OBSERVE_MAX_WIDTH,
    format,
    ...(settle ? { settleMs: OBSERVE_SETTLE_MS } : {}),
  });
  if (checkControl && session.shouldContinue?.() === false) return controlChanged();
  session.scale = shot.width > 0 ? shot.screen.width / shot.width : 1;
  // The report crossed from the machine: take it only in its one shape.
  const challenge = ComputerChallengeSchema.safeParse(shot.challenge);
  session.challenge = challenge.success ? challenge.data : null;
  session.observed = true;
  return {
    parts: [
      {
        type: "image",
        base64: shot.base64,
        mediaType: shot.mediaType,
        width: shot.width,
        height: shot.height,
      },
      { type: "text", text: `Screenshot ${shot.width}x${shot.height}.` },
      ...(session.challenge ? [{ type: "text" as const, text: CHALLENGE_OBSERVE_NOTICE }] : []),
    ],
  };
}

/** Screenshot pixels to desktop pixels; actions without a position pass through. */
export function scaleActions(actions: ComputerAction[], scale: number): ComputerAction[] {
  return actions.map((action) =>
    "x" in action
      ? { ...action, x: scaleCoordinate(action.x, scale), y: scaleCoordinate(action.y, scale) }
      : action,
  );
}

/** A page as the model reads it: address, title, the slice and its place, then the links. */
function pageText(page: ComputerPage, offset: number): string {
  const end = offset + page.text.length;
  const head = [
    `URL: ${page.url}`,
    `Title: ${page.title}`,
    page.total === 0
      ? "Text: (none)"
      : `Text, characters ${offset}–${end} of ${page.total}${end < page.total ? ` (more: offset ${end})` : ""}:`,
    page.text,
  ];
  const links = (page.links ?? []).slice(0, PAGE_LINKS_MAX);
  const tail =
    page.links === undefined
      ? []
      : links.length === 0
        ? ["Links: (none)"]
        : ["Links:", ...links.map((link) => `- ${link.text} — ${link.href}`)];
  return [...head, ...tail].join("\n");
}

/**
 * Whether a batch tried the open action an older runtime does not know: its
 * 400 names the action type. Any other refusal (a current runtime's "invalid
 * url") is the action's own and is not blamed on the runtime.
 */
function openRefused(actions: readonly ComputerAction[], error: unknown): boolean {
  return (
    actions.some((action) => action.type === "open") &&
    error instanceof Error &&
    /\/v1\/act failed \(400\).*unknown action type/.test(error.message)
  );
}

/** Validates input and dispatches one tool call against a running computer. */
export async function executeComputerTool(
  computer: Computer,
  name: ComputerToolName,
  input: unknown,
  session: ComputerToolSession,
): Promise<AgentToolResult> {
  const parsed = TOOL_SCHEMAS[name].safeParse(input ?? {});
  if (!parsed.success) {
    return failure(`Invalid ${name} input: ${parsed.error.issues[0]?.message ?? "bad shape"}`);
  }
  switch (name) {
    case "shell": {
      const { command, timeoutSeconds } = parsed.data as z.infer<typeof TOOL_SCHEMAS.shell>;
      const result = await computer.exec(command, {
        timeoutMs: Math.min(timeoutSeconds * 1000, EXEC_TIMEOUT_MAX_MS),
        ...(session.unattended ? { unattended: true } : {}),
      });
      const body = [
        `exit code: ${result.exitCode}`,
        result.stdout.trim() ? `stdout:\n${tail(result.stdout)}` : "stdout: (empty)",
        result.stderr.trim() ? `stderr:\n${tail(result.stderr)}` : "",
      ]
        .filter(Boolean)
        .join("\n");
      return result.exitCode === 0 ? text(body) : { ...text(body), isError: true };
    }
    case "computer_observe": {
      // A screenshot the owner asked to see stays lossless; the model's own look is a JPEG.
      const { share } = parsed.data as z.infer<typeof ComputerObserveInput>;
      return observeComputer(computer, session, { format: share ? "png" : "jpeg" });
    }
    case "computer_act": {
      // The harness, not the model, keeps a human check untouched: nothing is
      // performed until a later screenshot shows the check gone.
      if (session.challenge) return failure(CHALLENGE_ACT_REFUSAL);
      const { actions, observe } = parsed.data as z.infer<typeof TOOL_SCHEMAS.computer_act>;
      const scaled = scaleActions(actions, session.scale);
      // One action at a time, so a takeover stops the batch within an action.
      let done = 0;
      for (const action of scaled) {
        if (session.shouldContinue?.() === false) {
          return controlChanged();
        }
        try {
          if (session.unattended) await computer.act([action], { unattended: true });
          else await computer.act([action]);
        } catch (error) {
          if (openRefused([action], error)) {
            return failure(
              done ? `${performedText(done)} ${PAGE_READ_OUTDATED}` : PAGE_READ_OUTDATED,
            );
          }
          // Older machines can retain the retired site gate until their
          // runtime is updated. Do not misreport it as a website refusal.
          if (error instanceof ComputerHandsOffError) {
            return failure(
              done ? `${performedText(done)} ${HANDS_OFF_ACT_REFUSAL}` : HANDS_OFF_ACT_REFUSAL,
            );
          }
          // The computer itself saw the check, whatever the last screenshot
          // showed: the batch ends here and the model hears the one answer.
          if (!(error instanceof ComputerChallengeError)) throw error;
          session.challenge = error.challenge;
          return failure(
            done ? `${performedText(done)} ${CHALLENGE_ACT_REFUSAL}` : CHALLENGE_ACT_REFUSAL,
          );
        }
        done += 1;
        await session.onActions?.([action]);
      }
      const performed = performedText(actions.length);
      if (!observe) return text(performed);
      const result = await observeComputer(computer, session, { checkControl: true, settle: true });
      if (result.isError) return result;
      return { parts: [{ type: "text", text: performed }, ...result.parts] };
    }
    case "computer_read": {
      const request = parsed.data as z.infer<typeof ComputerReadInput>;
      if (!computer.readPage) return failure(PAGE_READ_UNAVAILABLE);
      // A human check on screen is the owner's: nothing navigates or reads past it.
      if (session.challenge) return failure(CHALLENGE_ACT_REFUSAL);
      if (request.url && isPrivateSocialUrl(request.url)) return failure(PRIVATE_PAGE_REFUSAL);
      let page: ComputerPage | null;
      try {
        page = await computer.readPage({
          ...(request.url ? { url: request.url, newTab: request.newTab } : {}),
          offset: request.offset,
          limit: request.limit,
          links: request.links,
        });
      } catch (error) {
        if (error instanceof ComputerPageUnsupportedError) return failure(PAGE_READ_OUTDATED);
        if (error instanceof ComputerChallengeError) {
          session.challenge = error.challenge;
          return failure(CHALLENGE_ACT_REFUSAL);
        }
        throw error;
      }
      if (session.shouldContinue?.() === false) return controlChanged();
      const challenge = ComputerChallengeSchema.safeParse(page?.challenge);
      if (challenge.success) {
        session.challenge = challenge.data;
        return failure(CHALLENGE_ACT_REFUSAL);
      }
      if (page === null) return text(NO_PAGE_OPEN);
      if (isPrivateSocialUrl(page.url)) return failure(PRIVATE_PAGE_REFUSAL);
      return text(pageText(page, request.offset));
    }
    case "read_file": {
      const { path } = parsed.data as z.infer<typeof TOOL_SCHEMAS.read_file>;
      return text(tail(await computer.readFile(path)));
    }
    case "write_file": {
      const { path, content } = parsed.data as z.infer<typeof TOOL_SCHEMAS.write_file>;
      await computer.writeFile(path, content);
      return text(`Wrote ${content.length} characters to ${path}.`);
    }
    case "list_files": {
      const { path } = parsed.data as z.infer<typeof TOOL_SCHEMAS.list_files>;
      const entries = await computer.listFiles(path);
      const included: string[] = [];
      // Reserve the envelope using the largest possible omitted count. Encode
      // whole entries so truncation never cuts JSON, Unicode or filenames.
      const envelope = JSON.stringify({
        entries: [],
        total: entries.length,
        omitted: entries.length,
      });
      let length = envelope.length;
      for (const entry of entries) {
        const encoded = JSON.stringify(entry);
        const addition = encoded.length + (included.length > 0 ? 1 : 0);
        if (length + addition > OUTPUT_TAIL_CHARS) break;
        included.push(encoded);
        length += addition;
      }
      return text(
        `{"entries":[${included.join(",")}],"total":${entries.length},"omitted":${entries.length - included.length}}`,
      );
    }
  }
}
