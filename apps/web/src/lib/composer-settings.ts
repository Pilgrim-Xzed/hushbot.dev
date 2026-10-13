import type { Message, ModelOption, ScheduleEffort, SendMessageInput } from "@hush/contracts";
import { MODEL_ID_MAX_LENGTH, SCHEDULE_EFFORTS } from "@hush/contracts";
import { createStore } from "solid-js/store";

/**
 * How the owner wants a bot's replies run, remembered per bot on this device.
 * Opaque ids and choices only, never names or content.
 */
export type ComposerSettings = {
  /** The owner's pick from the server's models; the server's default when absent. */
  model?: string;
  effort: ScheduleEffort;
  /** The bot decides its own reviews and questions instead of waiting on the owner. */
  autoApprove: boolean;
};

export const COMPOSER_SETTINGS_DEFAULTS: Readonly<ComposerSettings> = {
  effort: "medium",
  autoApprove: false,
};

/** One key per bot, so a task session keeps settings of its own. */
export function composerSettingsKey(botId: string): string {
  return `hush-composer:${botId}`;
}

/** The bot's saved settings; absent, malformed or blocked storage means the defaults. */
export function loadComposerSettings(botId: string): ComposerSettings {
  const settings: ComposerSettings = { ...COMPOSER_SETTINGS_DEFAULTS };
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(composerSettingsKey(botId)) ?? "null");
    if (typeof saved !== "object" || saved === null) return settings;
    const { model, effort, autoApprove } = saved as Record<string, unknown>;
    if (typeof model === "string" && model.length > 0 && model.length <= MODEL_ID_MAX_LENGTH) {
      settings.model = model;
    }
    const known = SCHEDULE_EFFORTS.find((value) => value === effort);
    if (known) settings.effort = known;
    if (typeof autoApprove === "boolean") settings.autoApprove = autoApprove;
  } catch {
    // Unreadable storage: the defaults.
  }
  return settings;
}

export function storeComposerSettings(botId: string, settings: ComposerSettings): void {
  try {
    localStorage.setItem(composerSettingsKey(botId), JSON.stringify(settings));
  } catch {
    // The settings still apply for this session when device storage is unavailable.
  }
}

/** The model a reply runs on: the owner's pick while the server offers it, else the default. */
export function selectedModel(
  settings: ComposerSettings,
  models: readonly ModelOption[],
): ModelOption | undefined {
  return models.find((model) => model.id === settings.model) ?? models[0];
}

/**
 * What a send carries. A model only when the owner picked one the server
 * lists; otherwise none, so the server's current default applies even after
 * its list changed under an open screen.
 */
export function replyOptions(
  settings: ComposerSettings,
  models: readonly ModelOption[],
): Pick<SendMessageInput, "model" | "effort" | "autoApprove"> {
  const model = models.some((option) => option.id === settings.model) ? settings.model : undefined;
  return {
    ...(model ? { model } : {}),
    effort: settings.effort,
    autoApprove: settings.autoApprove,
  };
}

/** Tokens in context after the latest reply that reported them; undefined when none has. */
export function latestContextTokens(messages: readonly Message[]): number | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role === "bot" && message.contextTokens !== undefined) {
      return message.contextTokens;
    }
  }
  return undefined;
}

/** Share of the model's context window in use, 0 to 1; undefined when either side is unknown. */
export function contextShare(
  tokens: number | undefined,
  contextWindow: number | null | undefined,
): number | undefined {
  if (tokens === undefined || !contextWindow || contextWindow <= 0) return undefined;
  return Math.min(1, Math.max(0, tokens / contextWindow));
}

/** Whole percent for the ring: any use shows at least 1%, and only a full window 100%. */
export function contextPercent(share: number): number {
  if (share <= 0) return 0;
  if (share >= 1) return 100;
  return Math.min(99, Math.max(1, Math.round(share * 100)));
}

export function contextLabel(share: number | undefined): string {
  return share === undefined ? "Context use unknown" : `${contextPercent(share)}% of context used`;
}

export type ComposerSettingsStore = {
  /** The bot's settings: changed here, else saved on this device, else the defaults. */
  of: (botId: string) => ComposerSettings;
  update: (botId: string, patch: Partial<ComposerSettings>) => void;
};

/** Every bot's settings for one screen; changes apply at once and are saved per device. */
export function createComposerSettings(): ComposerSettingsStore {
  const [changed, setChanged] = createStore<Record<string, ComposerSettings>>({});
  const of = (botId: string): ComposerSettings => {
    const current = changed[botId];
    return current ? { ...current } : loadComposerSettings(botId);
  };
  return {
    of,
    update: (botId, patch) => {
      const next = { ...of(botId), ...patch };
      setChanged(botId, next);
      storeComposerSettings(botId, next);
    },
  };
}
