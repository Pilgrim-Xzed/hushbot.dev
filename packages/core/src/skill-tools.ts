import type { Skill } from "@hush/contracts";
import * as z from "zod";
import type { AgentToolDef, AgentToolResult } from "./agent.js";

const SKILL_TOOL_SCHEMAS = {
  skill_read: z.object({
    skillId: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .describe("The id of one of your skills, as your instructions list it"),
  }),
} as const;

export type SkillToolName = keyof typeof SKILL_TOOL_SCHEMAS;

export function isSkillToolName(name: string): name is SkillToolName {
  return Object.hasOwn(SKILL_TOOL_SCHEMAS, name);
}

/**
 * The tool that loads a skill's playbook, offered only to a bot with at least
 * one enabled skill. Like the space tools, it never needs a computer.
 */
export function skillToolDefs(skills: readonly Skill[]): AgentToolDef[] {
  if (skills.length === 0) return [];
  return [
    {
      name: "skill_read",
      description:
        "Read the playbook of one of your skills: the method your owner chose for that kind of work. Read it before you start work that matches the skill, then follow it.",
      inputSchema: SKILL_TOOL_SCHEMAS.skill_read,
    },
  ];
}

function failure(message: string): AgentToolResult {
  return { parts: [{ type: "text", text: message }], isError: true };
}

/**
 * Validates input and returns the playbook of one of the run's enabled
 * skills; never throws. Playbooks are first-party library text, but results
 * still go only to the model, never into events or logs.
 */
export function executeSkillTool(
  skills: readonly Skill[],
  name: SkillToolName,
  input: unknown,
): AgentToolResult {
  const parsed = SKILL_TOOL_SCHEMAS[name].safeParse(input ?? {});
  if (!parsed.success) {
    return failure(`Invalid ${name} input: ${parsed.error.issues[0]?.message ?? "bad shape"}`);
  }
  const skill = skills.find((candidate) => candidate.id === parsed.data.skillId);
  if (!skill) return failure("That skill isn't on this bot.");
  return { parts: [{ type: "text", text: skill.playbook }] };
}
