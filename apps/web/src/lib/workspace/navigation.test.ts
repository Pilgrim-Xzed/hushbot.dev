import { expect, test } from "vitest";
import { intentStep, stageViewFor, takeDeepLink } from "./navigation";

test("a link without a bot is spent at once; one for a bot waits for the list", () => {
  expect(intentStep(null, true, () => true)).toBeNull();
  expect(intentStep({ view: "chat", phase: "apply", botId: "a" }, true, () => true)).toBeNull();
  expect(intentStep({ view: "chat", phase: "select" }, false, () => true)).toEqual({
    kind: "clear",
  });
  expect(intentStep({ view: "call", phase: "select", botId: "a" }, false, () => true)).toEqual({
    kind: "wait",
  });
});

test("only a bot in the account's own list is ever selected", () => {
  const has = (id: string) => id === "a";
  expect(intentStep({ view: "call", phase: "select", botId: "a" }, true, has)).toEqual({
    kind: "select",
    botId: "a",
  });
  expect(intentStep({ view: "call", phase: "select", botId: "zzz" }, true, has)).toEqual({
    kind: "clear",
  });
});

test("an invitation fragment is left for the app; any other fragment is consumed", () => {
  expect(takeDeepLink("#invite=abc")).toEqual({ link: null, clear: false });
  expect(takeDeepLink("")).toEqual({ link: null, clear: false });
  expect(takeDeepLink("#something-else")).toEqual({ link: null, clear: true });
  expect(takeDeepLink("#view=call&bot=test-bot")).toEqual({
    link: { view: "call", botId: "test-bot" },
    clear: true,
  });
});

test("a chosen view belongs to its bot; another bot starts on Chat", () => {
  expect(stageViewFor(null, "a")).toBe("chat");
  expect(stageViewFor({ botId: "a", stageView: "skills" }, "a")).toBe("skills");
  expect(stageViewFor({ botId: "a", stageView: "skills" }, "b")).toBe("chat");
  expect(stageViewFor({ botId: "a", stageView: "schedule" }, undefined)).toBe("chat");
});
