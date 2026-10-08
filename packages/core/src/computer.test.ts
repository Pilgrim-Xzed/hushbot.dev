import type { BotComputerType } from "@hush/contracts";
import { BOT_COMPUTER_TYPES } from "@hush/contracts";
import { describe, expect, it } from "vitest";
import type { Computer, ComputerProvider, ComputerProviders, ScreenRef } from "./computer.js";
import { botComputerFor, botScreen, localComputerFor, sharedMachineId } from "./computer.js";
import type { Bot } from "./domain.js";

const OWNER = "3f2c8a1e-5b7d-4c9e-8a6f-1d2e3b4c5a6f";

const bot = (id: string, computerType: BotComputerType, userId = OWNER) => ({
  id,
  userId,
  computerType,
});

/** A provider that hands out a fresh handle per screen and remembers what it was asked for. */
function recordingProvider(kind: ComputerProvider["kind"] = "fake") {
  const asked: ScreenRef[] = [];
  const handles: Computer[] = [];
  const provider: ComputerProvider = {
    kind,
    computer(screen) {
      asked.push(screen);
      const handle = {} as Computer;
      handles.push(handle);
      return handle;
    },
  };
  return { provider, asked, handles };
}

describe("sharedMachineId", () => {
  it("is stable: providers name containers, sandboxes and homes after it", () => {
    expect(sharedMachineId(OWNER, "cloud")).toBe(sharedMachineId(OWNER, "cloud"));
    // Pinned: a different derivation would orphan every existing machine and home.
    expect(sharedMachineId("user-1", "cloud")).toBe("m03af06e13bcaad5e425d411d828a0674");
    expect(sharedMachineId("user-1", "container")).toBe("ma80fee1c650973676c8980bad8c5a7c6");
    for (const type of BOT_COMPUTER_TYPES) {
      expect(sharedMachineId(OWNER, type)).toMatch(/^m[0-9a-f]{32}$/);
    }
  });

  it("is distinct per owner and per computer type", () => {
    const ids = [
      sharedMachineId(OWNER, "cloud"),
      sharedMachineId(OWNER, "container"),
      sharedMachineId("user-2", "cloud"),
      sharedMachineId("user-2", "container"),
    ];
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("never reveals the owner's id to a vendor", () => {
    for (const userId of [OWNER, "user-1"]) {
      for (const type of BOT_COMPUTER_TYPES) {
        const machineId = sharedMachineId(userId, type);
        expect(machineId).not.toContain(userId);
        expect(machineId).not.toContain(userId.replaceAll("-", ""));
      }
    }
  });
});

describe("botScreen", () => {
  it("gives a confidential bot a machine of its own, on its default screen", () => {
    expect(botScreen(bot("bot-1", "confidential"))).toEqual({
      machineId: "bot-1",
      screenId: null,
    });
    expect(botScreen(bot("bot-2", "confidential")).machineId).toBe("bot-2");
  });

  it("puts every cloud or container bot of an owner on one machine, a screen each", () => {
    for (const type of ["cloud", "container"] as const) {
      const machineId = sharedMachineId(OWNER, type);
      expect(botScreen(bot("bot-1", type))).toEqual({ machineId, screenId: "bot-1" });
      expect(botScreen(bot("bot-2", type))).toEqual({ machineId, screenId: "bot-2" });
    }
    // Another owner's bots, and the owner's bots of another type, are on other machines.
    expect(botScreen(bot("bot-3", "cloud", "user-2")).machineId).toBe(
      sharedMachineId("user-2", "cloud"),
    );
    expect(botScreen(bot("bot-1", "cloud")).machineId).not.toBe(
      botScreen(bot("bot-1", "container")).machineId,
    );
  });

  it("keeps concurrent task desktops separate while reusing the parent's machine", () => {
    for (const type of BOT_COMPUTER_TYPES) {
      const parent = bot("parent-bot", type);
      const first = { ...bot("task-one", type), parentBotId: parent.id };
      const second = { ...bot("task-two", type), parentBotId: parent.id };
      const parentScreen = botScreen(parent);
      const firstScreen = botScreen(first);
      const secondScreen = botScreen(second);
      expect(firstScreen.machineId).toBe(parentScreen.machineId);
      expect(secondScreen.machineId).toBe(parentScreen.machineId);
      expect(
        new Set([parentScreen.screenId, firstScreen.screenId, secondScreen.screenId]).size,
      ).toBe(3);
      expect(firstScreen.screenId).toBe(first.id);
      expect(secondScreen.screenId).toBe(second.id);
    }
    expect(
      botScreen({ ...bot("task-one", "confidential"), parentBotId: "private-parent" }).machineId,
    ).not.toBe(botScreen(bot("other-parent", "confidential")).machineId);
  });

  it("needs only the bot's id, owner and computer type", () => {
    const full: Bot = {
      ...bot("bot-1", "cloud"),
      name: "Testbot",
      description: "",
      character: "hush",
      createdAt: new Date("2026-01-02T03:04:05.000Z"),
    };
    expect(botScreen(full)).toEqual(botScreen(bot("bot-1", "cloud")));
  });
});

describe("botComputerFor", () => {
  it("asks the bot's type's provider for the bot's screen on its machine", () => {
    for (const type of BOT_COMPUTER_TYPES) {
      const slots = {
        confidential: recordingProvider(),
        cloud: recordingProvider(),
        container: recordingProvider(),
      };
      const providers: ComputerProviders = {
        confidential: slots.confidential.provider,
        cloud: slots.cloud.provider,
        container: slots.container.provider,
      };
      const subject = bot("bot-1", type);

      const target = botComputerFor(providers, subject);

      const screen = botScreen(subject);
      expect(target).toEqual({ machineId: screen.machineId, computer: slots[type].handles[0] });
      expect(target?.computer).toBe(slots[type].handles[0]);
      for (const slot of BOT_COMPUTER_TYPES) {
        expect(slots[slot].asked).toEqual(slot === type ? [screen] : []);
      }
    }
  });

  it("names one machine for every bot that shares it, with a handle per screen", () => {
    const { provider, asked } = recordingProvider();
    const providers: ComputerProviders = {
      confidential: provider,
      cloud: provider,
      container: provider,
    };

    const first = botComputerFor(providers, bot("bot-1", "cloud"));
    const second = botComputerFor(providers, bot("bot-2", "cloud"));

    expect(first?.machineId).toBe(sharedMachineId(OWNER, "cloud"));
    expect(second?.machineId).toBe(first?.machineId);
    expect(second?.computer).not.toBe(first?.computer);
    expect(asked.map((screen) => screen.screenId)).toEqual(["bot-1", "bot-2"]);
  });

  it("is null when the bot's type is unavailable", () => {
    const { provider, asked } = recordingProvider();
    expect(botComputerFor(null, bot("bot-1", "cloud"))).toBeNull();
    expect(
      botComputerFor(
        { confidential: provider, cloud: null, container: provider },
        bot("bot-1", "cloud"),
      ),
    ).toBeNull();
    expect(asked).toEqual([]);
  });
});

describe("localComputerFor", () => {
  it("is the owner's one machine for the account, on its single screen", () => {
    const { provider, asked, handles } = recordingProvider("host");

    const computer = localComputerFor(provider, true);

    expect(computer).toBe(handles[0]);
    expect(asked).toEqual([{ machineId: "host", screenId: null }]);
    expect(localComputerFor(provider, false)).toBeNull();
    expect(asked).toHaveLength(1);
  });
});
