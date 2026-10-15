import type { QuestionBlock } from "@hush/contracts";
import {
  QUESTION_DESCRIPTION_MAX_LENGTH,
  QUESTION_LABEL_MAX_LENGTH,
  QUESTION_OPTIONS_MAX,
  QUESTION_OPTIONS_MIN,
  QUESTION_TEXT_MAX_LENGTH,
} from "@hush/contracts";
import * as z from "zod";
import type { AgentToolDef } from "./agent.js";

export const ASK_TOOL = "ask";

/**
 * Lenient on purpose: a strict schema turns a slightly-off question into a
 * failed call, so the bounds are applied by `normalizeQuestion` instead.
 */
const QUESTION_TOOL_SCHEMAS = {
  [ASK_TOOL]: z.object({
    question: z.string().describe("One short question, in plain words"),
    options: z
      .array(
        z.object({
          label: z.string().describe("The choice, in one to five words"),
          description: z
            .string()
            .optional()
            .describe("One short line on what picking it means, when the label needs it"),
        }),
      )
      .describe("Two to four distinct choices, your recommendation first"),
    multiple: z.boolean().optional().describe("True when your owner may pick more than one option"),
    recommended: z
      .number()
      .optional()
      .describe("The index of the option you recommend, counting from 0"),
  }),
} as const;

export type QuestionToolName = keyof typeof QUESTION_TOOL_SCHEMAS;

export function isQuestionToolName(name: string): name is QuestionToolName {
  return Object.hasOwn(QUESTION_TOOL_SCHEMAS, name);
}

/**
 * The tool that puts a question to the owner, offered only where someone is
 * watching: the executor leaves it out of scheduled runs and sub tasks.
 * Asking ends the reply; the owner's answer is their next message.
 */
export function questionToolDefs(options: { enabled: boolean }): AgentToolDef[] {
  if (!options.enabled) return [];
  return [
    {
      name: ASK_TOOL,
      description:
        'Put one question to your owner, with options they pick from. Ask only when you are blocked on a choice that is theirs to make; otherwise take the sensible default and go on. Give two to four distinct options of one to five words, your recommendation first. Don\'t add an "Other" option: your owner can always answer in their own words. Never ask for personal details, passwords or codes. Asking ends your reply. Add a short lead-in only when it gives context the question needs.',
      inputSchema: QUESTION_TOOL_SCHEMAS.ask,
      endsTurn: true,
    },
  ];
}

/** A question as the model put it, within the block's bounds; the executor adds kind and id. */
export type QuestionDraft = Omit<QuestionBlock, "kind" | "id" | "answer">;

export type NormalizedQuestion =
  | { ok: true; question: QuestionDraft }
  | { ok: false; error: string };

const TOO_FEW_OPTIONS =
  "A question needs two to four distinct options. Don't ask again: pick the sensible default, say which in one line, and continue.";

/**
 * Fits the model's question into a question block: text trimmed and clipped
 * to the block's limits, empty and repeated (case-insensitive) options
 * dropped, the first four kept, and the recommendation following its option
 * or dropped with it. Never throws. Question text is user-facing content and
 * goes only into the block, never into errors or logs.
 */
export function normalizeQuestion(input: unknown): NormalizedQuestion {
  const parsed = QUESTION_TOOL_SCHEMAS.ask.safeParse(input ?? {});
  if (!parsed.success) {
    return {
      ok: false,
      error: `Invalid ${ASK_TOOL} input: ${parsed.error.issues[0]?.message ?? "bad shape"}`,
    };
  }
  const question = clipText(parsed.data.question, QUESTION_TEXT_MAX_LENGTH);
  if (question.length === 0) return { ok: false, error: `Invalid ${ASK_TOOL} input: no question` };

  const options: QuestionDraft["options"] = [];
  const positions = new Map<string, number>();
  let recommended: number | undefined;
  for (const [index, option] of parsed.data.options.entries()) {
    const label = clipText(option.label, QUESTION_LABEL_MAX_LENGTH);
    if (label.length === 0) continue;
    const key = label.toLowerCase();
    let position = positions.get(key);
    if (position === undefined && options.length < QUESTION_OPTIONS_MAX) {
      position = options.length;
      positions.set(key, position);
      const description = clipText(option.description ?? "", QUESTION_DESCRIPTION_MAX_LENGTH);
      options.push(description ? { label, description } : { label });
    }
    if (index === parsed.data.recommended) recommended = position;
  }
  if (options.length < QUESTION_OPTIONS_MIN) return { ok: false, error: TOO_FEW_OPTIONS };
  return {
    ok: true,
    question: {
      question,
      options,
      ...(parsed.data.multiple ? { multiple: true } : {}),
      ...(recommended !== undefined ? { recommended } : {}),
    },
  };
}

/** Trimmed, and cut to `max` with an ellipsis; never splits a surrogate pair. */
export function clipText(text: string, max: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= max) return trimmed;
  let end = max - 1;
  if (/[\uD800-\uDBFF]/.test(trimmed.charAt(end - 1))) end -= 1;
  return `${trimmed.slice(0, end).trimEnd()}…`;
}
