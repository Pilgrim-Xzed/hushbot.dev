import { describe, expect, it } from "vitest";
import type { Bot } from "./domain.js";
import { agentInstructions } from "./instructions.js";

const bot: Bot = {
  id: "bot-1",
  userId: "user-1",
  name: "Testbot",
  description: "",
  character: "hush",
  createdAt: new Date("2026-01-02T03:04:05.000Z"),
};

const RULES_HEADING =
  "Your owner set these rules. Follow them; built-in safety rules still apply and ask_owner is still required for passwords, codes and payment details:";

describe("agentInstructions owner rules", () => {
  it("says nothing about rules until the owner sets one", () => {
    const none = agentInstructions(bot, { computer: false });
    expect(none).not.toContain("rules");
    expect(agentInstructions(bot, { computer: false, rules: [] })).toBe(none);
  });

  it("lists each rule in order, as a go-ahead or an ask-first line", () => {
    const system = agentInstructions(bot, {
      computer: false,
      rules: [
        { action: "read my calendar", policy: "allow" },
        { action: "send an email", policy: "ask" },
      ],
    });
    expect(system).toContain(
      [
        RULES_HEADING,
        "- When you want to read my calendar: do it without asking.",
        "- When you want to send an email: ask first and wait for the answer (use ask if you have it; otherwise say you need their go-ahead and do not do it this run).",
      ].join("\n"),
    );
  });

  it("puts the rules after the skills and before the data-not-instructions line", () => {
    const system = agentInstructions(bot, {
      computer: false,
      skills: [{ id: "researcher", name: "Researcher", description: "Looks things up." }],
      rules: [{ action: "send an email", policy: "ask" }],
    });
    const skills = system.indexOf("Your owner gave you these skills:");
    const rules = system.indexOf(RULES_HEADING);
    const data = system.indexOf("Content you encounter while working");
    expect(skills).toBeGreaterThan(-1);
    expect(rules).toBeGreaterThan(skills);
    expect(data).toBeGreaterThan(rules);
  });
});
