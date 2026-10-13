import type { Message, ModelOption } from "@hush/contracts";
import { createRoot } from "solid-js";
import { afterEach, expect, test, vi } from "vitest";
import {
  COMPOSER_SETTINGS_DEFAULTS,
  composerSettingsKey,
  contextLabel,
  contextPercent,
  contextShare,
  createComposerSettings,
  latestContextTokens,
  loadComposerSettings,
  replyOptions,
  selectedModel,
  storeComposerSettings,
} from "./composer-settings";

const MODELS: readonly ModelOption[] = [
  { id: "test/default-model", name: "Default Model", contextWindow: 200_000 },
  { id: "test/other-model", name: "Other Model", contextWindow: null },
];

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

function message(role: Message["role"], seq: number, contextTokens?: number): Message {
  return {
    id: `test-message-${seq}`,
    seq,
    role,
    blocks: [],
    ...(contextTokens === undefined ? {} : { contextTokens }),
    createdAt: "2026-01-01T00:00:00.000Z",
  };
}

test("settings default to asking first at medium effort on the server's model", () => {
  expect(loadComposerSettings("test-bot")).toEqual({ effort: "medium", autoApprove: false });
  expect(COMPOSER_SETTINGS_DEFAULTS).toEqual({ effort: "medium", autoApprove: false });
});

test("settings are saved per bot and malformed values fall back field by field", () => {
  storeComposerSettings("test-bot", {
    model: "test/other-model",
    effort: "high",
    autoApprove: true,
  });
  expect(loadComposerSettings("test-bot")).toEqual({
    model: "test/other-model",
    effort: "high",
    autoApprove: true,
  });
  expect(loadComposerSettings("test-other-bot")).toEqual({ effort: "medium", autoApprove: false });

  localStorage.setItem(
    composerSettingsKey("test-bot"),
    JSON.stringify({ model: "", effort: "extreme", autoApprove: "yes" }),
  );
  expect(loadComposerSettings("test-bot")).toEqual({ effort: "medium", autoApprove: false });
  localStorage.setItem(composerSettingsKey("test-bot"), JSON.stringify({ effort: "low" }));
  expect(loadComposerSettings("test-bot")).toEqual({ effort: "low", autoApprove: false });
  localStorage.setItem(composerSettingsKey("test-bot"), "not-json");
  expect(loadComposerSettings("test-bot")).toEqual({ effort: "medium", autoApprove: false });
  localStorage.setItem(composerSettingsKey("test-bot"), JSON.stringify(["high"]));
  expect(loadComposerSettings("test-bot")).toEqual({ effort: "medium", autoApprove: false });
});

test("blocked storage means the defaults, and changes still apply for the session", () => {
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
    throw new Error("Blocked");
  });
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("Blocked");
  });
  expect(loadComposerSettings("test-bot")).toEqual({ effort: "medium", autoApprove: false });
  expect(() =>
    storeComposerSettings("test-bot", { effort: "high", autoApprove: true }),
  ).not.toThrow();

  createRoot((dispose) => {
    const settings = createComposerSettings();
    settings.update("test-bot", { autoApprove: true });
    settings.update("test-bot", { effort: "low" });
    expect(settings.of("test-bot")).toEqual({ effort: "low", autoApprove: true });
    expect(settings.of("test-other-bot")).toEqual({ effort: "medium", autoApprove: false });
    dispose();
  });
});

test("a screen's changes are saved for the next screen on this device", () => {
  createRoot((dispose) => {
    const first = createComposerSettings();
    expect(first.of("test-bot")).toEqual({ effort: "medium", autoApprove: false });
    first.update("test-bot", { model: "test/other-model" });
    first.update("test-bot", { autoApprove: true });
    dispose();
  });
  createRoot((dispose) => {
    expect(createComposerSettings().of("test-bot")).toEqual({
      model: "test/other-model",
      effort: "medium",
      autoApprove: true,
    });
    dispose();
  });
});

test("a saved model the server no longer offers falls back to its default", () => {
  const settings = { model: "test/retired-model", effort: "high", autoApprove: true } as const;
  expect(selectedModel(settings, MODELS)?.id).toBe("test/default-model");
  // The server applies its own default, so a list changed since it loaded can't refuse the send.
  expect(replyOptions(settings, MODELS)).toEqual({ effort: "high", autoApprove: true });
  expect(replyOptions({ effort: "high", autoApprove: true }, MODELS)).toEqual({
    effort: "high",
    autoApprove: true,
  });
  expect(replyOptions({ ...settings, model: "test/other-model" }, MODELS)).toEqual({
    model: "test/other-model",
    effort: "high",
    autoApprove: true,
  });
  // Picking the default is a pick too, and it stays.
  expect(replyOptions({ ...settings, model: "test/default-model" }, MODELS).model).toBe(
    "test/default-model",
  );
  // No list, as from an older server: the server picks.
  expect(replyOptions({ ...settings, model: "test/other-model" }, [])).toEqual({
    effort: "high",
    autoApprove: true,
  });
});

test("context comes from the latest reply that reported it", () => {
  expect(latestContextTokens([])).toBeUndefined();
  expect(latestContextTokens([message("user", 1), message("bot", 2)])).toBeUndefined();
  expect(
    latestContextTokens([
      message("bot", 1, 900),
      message("user", 2),
      message("bot", 3, 2_400),
      message("user", 4),
      // The reply in progress has not reported yet.
      message("bot", 5),
    ]),
  ).toBe(2_400);
});

test("the ring's share and label", () => {
  expect(contextShare(undefined, 200_000)).toBeUndefined();
  expect(contextShare(24_000, null)).toBeUndefined();
  expect(contextShare(24_000, undefined)).toBeUndefined();
  expect(contextShare(24_000, 0)).toBeUndefined();
  expect(contextShare(24_000, 200_000)).toBe(0.12);
  expect(contextShare(400_000, 200_000)).toBe(1);

  expect(contextLabel(undefined)).toBe("Context use unknown");
  expect(contextLabel(0)).toBe("0% of context used");
  expect(contextLabel(0.12)).toBe("12% of context used");
  expect(contextLabel(0.0004)).toBe("1% of context used");
  expect(contextLabel(0.998)).toBe("99% of context used");
  expect(contextLabel(1)).toBe("100% of context used");
  expect(contextPercent(0.5)).toBe(50);
});
