import { describe, expect, it } from "vitest";
import type { Computer, ComputerProvider, ScreenRef } from "./computer.js";
import { botComputerFor, botScreen, localComputerFor, sharedMachineId } from "./computer.js";
import type { Bot } from "./domain.js";

const OWNER = "3f2c8a1e-5b7d-4c9e-8a6f-1d2e3b4c5a6f";

const bot = (id: string, userId = OWNER) => ({ id, userId });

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
  it("is stable: providers name sandboxes and homes after it", () => {
    expect(sharedMachineId(OWNER)).toBe(sharedMachineId(OWNER));
    // Pinned to the former Cloud derivation: a different one would orphan every machine and home.
    expect(sharedMachineId("user-1")).toBe("m03af06e13bcaad5e425d411d828a0674");
    expect(sharedMachineId(OWNER)).toMatch(/^m[0-9a-f]{32}$/);
  });

  it("is distinct per owner", () => {
    expect(sharedMachineId(OWNER)).not.toBe(sharedMachineId("user-2"));
  });

  it("never reveals the owner's id to a vendor", () => {
    for (const userId of [OWNER, "user-1"]) {
      const machineId = sharedMachineId(userId);
      expect(machineId).not.toContain(userId);
      expect(machineId).not.toContain(userId.replaceAll("-", ""));
    }
  });
});

describe("botScreen", () => {
  it("puts every bot of an owner on one machine, a screen each", () => {
    const machineId = sharedMachineId(OWNER);
    expect(botScreen(bot("bot-1"))).toEqual({ machineId, screenId: "bot-1" });
    expect(botScreen(bot("bot-2"))).toEqual({ machineId, screenId: "bot-2" });
    // Another owner's bots are on another machine.
    expect(botScreen(bot("bot-3", "user-2")).machineId).toBe(sharedMachineId("user-2"));
  });

  it("keeps concurrent task desktops separate while reusing the parent's machine", () => {
    const parent = bot("parent-bot");
    const first = { ...bot("task-one"), parentBotId: parent.id };
    const second = { ...bot("task-two"), parentBotId: parent.id };
    const screens = [botScreen(parent), botScreen(first), botScreen(second)];
    expect(new Set(screens.map((screen) => screen.machineId)).size).toBe(1);
    expect(screens.map((screen) => screen.screenId)).toEqual([parent.id, first.id, second.id]);
  });

  it("needs only the bot's id and owner", () => {
    const full: Bot = {
      ...bot("bot-1"),
      name: "Testbot",
      description: "",
      character: "hush",
      createdAt: new Date("2026-01-02T03:04:05.000Z"),
    };
    expect(botScreen(full)).toEqual(botScreen(bot("bot-1")));
  });
});

describe("botComputerFor", () => {
  it("names one machine for every bot that shares it, with a handle per screen", () => {
    const { provider, asked, handles } = recordingProvider();

    const first = botComputerFor(provider, bot("bot-1"));
    const second = botComputerFor(provider, bot("bot-2"));

    expect(first).toEqual({ machineId: sharedMachineId(OWNER), computer: handles[0] });
    expect(second?.machineId).toBe(first?.machineId);
    expect(second?.computer).not.toBe(first?.computer);
    expect(asked.map((screen) => screen.screenId)).toEqual(["bot-1", "bot-2"]);
  });

  it("is null without a cloud backend", () => {
    expect(botComputerFor(null, bot("bot-1"))).toBeNull();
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
