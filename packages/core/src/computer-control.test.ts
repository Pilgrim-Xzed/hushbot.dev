import type { BotEvent } from "@hush/contracts";
import { describe, expect, it, vi } from "vitest";
import { createComputerControl } from "./computer-control.js";
import { createBotEvents } from "./events.js";
import { createMemoryRepos } from "./memory.js";

function setup(options: { idleReturnMs?: number; handoffTimeoutMs?: number } = {}) {
  const repos = createMemoryRepos();
  const events = createBotEvents(repos.events);
  const control = createComputerControl({ events, ...options });
  const controls = async () =>
    (await repos.events.listSince("bot-1", 0))
      .filter(
        (event): event is Extract<BotEvent, { type: "computer.control" }> =>
          event.type === "computer.control",
      )
      .map((event) => event.control);
  return { control, controls };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("computer control", () => {
  it("starts with the bot and announces each hand-over", async () => {
    const { control, controls } = setup();
    expect(control.snapshot("bot-1")).toEqual({ holder: "bot", request: null });

    expect(await control.takeOver("bot-1")).toEqual({ holder: "owner", request: null });
    // Taking over twice is a no-op, not a second announcement.
    await control.takeOver("bot-1");
    expect(await control.returnControl("bot-1")).toEqual({ holder: "bot", request: null });
    await control.returnControl("bot-1");

    expect(await controls()).toEqual([
      { holder: "owner", request: null },
      { holder: "bot", request: null },
    ]);
    expect(control.generation("bot-1")).toBe(1);
  });

  it("holds the bot's tools while the owner has the desktop", async () => {
    const { control } = setup();
    const signal = new AbortController().signal;
    await expect(control.waitForBot("bot-1", signal)).resolves.toBeUndefined();

    await control.takeOver("bot-1");
    let released = false;
    const waiting = control.waitForBot("bot-1", signal).then(() => {
      released = true;
    });
    await sleep(5);
    expect(released).toBe(false);
    await control.returnControl("bot-1");
    await waiting;
    expect(released).toBe(true);
  });

  it("stops waiting when the run is aborted", async () => {
    const { control } = setup();
    await control.takeOver("bot-1");
    const controller = new AbortController();
    const waiting = control.waitForBot("bot-1", controller.signal);
    controller.abort(new Error("stopped"));
    await expect(waiting).rejects.toThrow("stopped");
  });

  it("lets the bot ask its owner and resumes once the desktop comes back", async () => {
    const { control, controls } = setup();
    const signal = new AbortController().signal;
    const asked = control.requestOwner("bot-1", "Sign in to the mail account.", signal);
    await sleep(1);
    expect(control.snapshot("bot-1")).toEqual({
      holder: "bot",
      request: { reason: "Sign in to the mail account." },
    });

    await control.takeOver("bot-1");
    expect(control.snapshot("bot-1").request).toBeNull();
    await sleep(1);
    await control.returnControl("bot-1");
    expect(await asked).toBe("returned");
    expect(await controls()).toEqual([
      { holder: "bot", request: { reason: "Sign in to the mail account." } },
      { holder: "owner", request: null },
      { holder: "bot", request: null },
    ]);
  });

  it("surfaces the reason to an owner who already holds the desktop", async () => {
    const { control, controls } = setup();
    await control.takeOver("bot-1");
    const asked = control.requestOwner(
      "bot-1",
      "Finish the sign-in.",
      new AbortController().signal,
    );
    await sleep(1);
    // The owner has answered, but the reason still reaches their control bar.
    expect(control.snapshot("bot-1")).toEqual({
      holder: "owner",
      request: { reason: "Finish the sign-in." },
    });
    await control.returnControl("bot-1");
    expect(await asked).toBe("returned");
    expect(control.snapshot("bot-1").request).toBeNull();
    expect(await controls()).toEqual([
      { holder: "owner", request: null },
      { holder: "owner", request: { reason: "Finish the sign-in." } },
      { holder: "bot", request: null },
    ]);
  });

  it("withdraws an unanswered request after the hand-off timeout", async () => {
    const { control, controls } = setup({ handoffTimeoutMs: 10 });
    const signal = new AbortController().signal;
    expect(await control.requestOwner("bot-1", "Enter the code.", signal)).toBe("timeout");
    expect(control.snapshot("bot-1").request).toBeNull();
    expect((await controls()).at(-1)).toEqual({ holder: "bot", request: null });
  });

  it("does not time out a request the owner has answered", async () => {
    vi.useFakeTimers();
    try {
      const { control, controls } = setup({ handoffTimeoutMs: 20 });
      const asked = control.requestOwner("bot-1", "Enter the code.", new AbortController().signal);
      await vi.advanceTimersByTimeAsync(5);
      // Taken over before the timeout; handed back only after it would fire.
      await control.takeOver("bot-1");
      await vi.advanceTimersByTimeAsync(30);
      expect(control.snapshot("bot-1")).toEqual({ holder: "owner", request: null });
      await control.returnControl("bot-1");
      expect(await asked).toBe("returned");
      expect(await controls()).toEqual([
        { holder: "bot", request: { reason: "Enter the code." } },
        { holder: "owner", request: null },
        { holder: "bot", request: null },
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("withdraws the request when the run stops", async () => {
    const { control } = setup();
    const controller = new AbortController();
    const asked = control.requestOwner("bot-1", "Approve the login.", controller.signal);
    await sleep(1);
    controller.abort();
    expect(await asked).toBe("aborted");
    expect(control.snapshot("bot-1").request).toBeNull();
  });

  it("hands an idle owner's desktop back to the bot", async () => {
    vi.useFakeTimers();
    try {
      const { control, controls } = setup({ idleReturnMs: 15 });
      await control.takeOver("bot-1");
      await vi.advanceTimersByTimeAsync(8);
      control.touch("bot-1");
      // The touch restarted the idle clock, so the owner still holds past the original deadline.
      await vi.advanceTimersByTimeAsync(8);
      expect(control.snapshot("bot-1").holder).toBe("owner");
      await vi.advanceTimersByTimeAsync(15);
      expect(control.snapshot("bot-1").holder).toBe("bot");
      expect((await controls()).at(-1)).toEqual({ holder: "bot", request: null });
    } finally {
      vi.useRealTimers();
    }
  });

  it("reset revokes an owner's hold, announces it and settles waiters", async () => {
    const { control, controls } = setup();
    await control.takeOver("bot-1");
    const waiting = control.waitForBot("bot-1", new AbortController().signal);
    await control.reset("bot-1");
    await waiting;
    expect(control.snapshot("bot-1")).toEqual({ holder: "bot", request: null });
    expect(await controls()).toEqual([
      { holder: "owner", request: null },
      { holder: "bot", request: null },
    ]);
  });

  it("reset announces nothing when the bot already holds and nothing is pending", async () => {
    const { control, controls } = setup();
    expect(control.snapshot("bot-1")).toEqual({ holder: "bot", request: null });
    await control.reset("bot-1");
    expect(await controls()).toEqual([]);
  });

  it("reset withdraws a pending request and announces the withdrawal", async () => {
    const { control, controls } = setup();
    const asked = control.requestOwner("bot-1", "Enter the code.", new AbortController().signal);
    await sleep(1);
    await control.reset("bot-1");
    expect(await asked).toBe("returned");
    expect(await controls()).toEqual([
      { holder: "bot", request: { reason: "Enter the code." } },
      { holder: "bot", request: null },
    ]);
  });

  it("a notice rides the own release announcement only and clears on the next transition", async () => {
    const { control, controls } = setup({ idleReturnMs: 5 });
    const signIn = {
      id: "hold",
      botId: "bot-1",
      appId: "linkedin" as const,
      startedAt: "2026-01-02T00:00:00.000Z",
    };
    const held = { holder: "owner", request: null, signIn };
    const reminded = { ...held, notice: "sign-in-idle" };
    const ended = { holder: "bot", request: null, notice: "sign-in-ended" };
    await control.protectSignIn("bot-1", signIn);
    await control.protectSignIn("bot-1", signIn, "sign-in-idle");
    // Repeating the reminder announces nothing; local never carries it.
    await control.protectSignIn("bot-1", signIn, "sign-in-idle");
    expect(control.snapshot("bot-1")).toEqual(reminded);
    expect(control.snapshot("bot-1", "local")).toEqual(held);
    // Clearing the reminder is one own announcement.
    await control.protectSignIn("bot-1", signIn);
    expect(control.snapshot("bot-1")).toEqual(held);
    await control.protectSignIn("bot-1", signIn, "sign-in-idle");
    await control.releaseSignIn("bot-1", "hold", "sign-in-ended");
    expect(control.snapshot("bot-1")).toEqual(ended);
    expect(control.snapshot("bot-1", "local")).toEqual({ holder: "owner", request: null });
    // Touches and the idle clock change nothing while the bot holds.
    control.touch("bot-1");
    await sleep(10);
    expect(control.snapshot("bot-1")).toEqual(ended);
    expect(await control.takeOver("bot-1")).toEqual({ holder: "owner", request: null });
    await control.returnControl("bot-1");

    await control.protectSignIn("bot-1", signIn);
    await control.releaseSignIn("bot-1", "hold", "sign-in-ended");
    const controller = new AbortController();
    const asked = control.requestOwner("bot-1", "Approve the login.", controller.signal);
    await sleep(1);
    expect(control.snapshot("bot-1")).toEqual({
      holder: "bot",
      request: { reason: "Approve the login." },
    });
    controller.abort();
    expect(await asked).toBe("aborted");

    await control.protectSignIn("bot-1", signIn);
    await control.releaseSignIn("bot-1", "hold", "sign-in-ended");
    expect(control.snapshot("bot-1")).toEqual(ended);
    await control.reset("bot-1");
    expect(control.snapshot("bot-1")).toEqual({ holder: "bot", request: null });

    // An explicit finish announces the plain return.
    await control.protectSignIn("bot-1", signIn, "sign-in-idle");
    await control.releaseSignIn("bot-1", "hold");
    expect(control.snapshot("bot-1")).toEqual({ holder: "bot", request: null });

    expect(await controls()).toEqual([
      held,
      held, // local
      reminded,
      held,
      reminded,
      ended,
      { holder: "owner", request: null }, // local
      { holder: "owner", request: null },
      { holder: "bot", request: null },
      held,
      held, // local
      ended,
      { holder: "owner", request: null }, // local
      { holder: "bot", request: { reason: "Approve the login." } },
      { holder: "bot", request: null },
      held,
      held, // local
      ended,
      { holder: "owner", request: null }, // local
      reminded,
      held, // local
      { holder: "bot", request: null },
      { holder: "owner", request: null }, // local
    ]);
  });
});

describe("computer control — local surface", () => {
  it("transfers the physical Mac between sessions and invalidates the previous screen observation", async () => {
    const { control, controls } = setup();
    await control.returnControl("bot-1", "local");
    await control.returnControl("task-2", "local");

    expect(control.snapshot("bot-1", "local").holder).toBe("owner");
    expect(control.snapshot("task-2", "local").holder).toBe("bot");
    expect(control.generation("bot-1", "local")).toBe(1);
    expect(await controls()).toEqual([
      { holder: "bot", request: null },
      { holder: "owner", request: null },
    ]);
    expect(control.snapshot("bot-1", "own").holder).toBe("bot");
    expect(control.snapshot("task-2", "own").holder).toBe("bot");
    await control.takeOver("task-2", "local");
  });

  it("never grants the same Mac to simultaneous sessions", async () => {
    const { control } = setup();
    await Promise.all([
      control.returnControl("task-1", "local"),
      control.returnControl("task-2", "local"),
      control.returnControl("task-3", "local"),
    ]);
    expect(
      ["task-1", "task-2", "task-3"].filter((id) => control.snapshot(id, "local").holder === "bot"),
    ).toEqual(["task-3"]);
    await control.takeOver("task-3", "local");
  });

  it("an owner taking over the Mac from any session stops its current driver", async () => {
    const { control } = setup();
    await control.returnControl("task-1", "local");
    await control.takeOver("task-2", "local");
    expect(control.snapshot("task-1", "local").holder).toBe("owner");
    expect(control.snapshot("task-2", "local").holder).toBe("owner");
    expect(control.generation("task-1", "local")).toBe(1);
  });

  it("rests with the owner, inverting the sandbox's default", async () => {
    const { control } = setup();
    expect(control.snapshot("bot-1", "local")).toEqual({ holder: "owner", request: null });
    // The bot's own computer is unaffected and still rests with the bot.
    expect(control.snapshot("bot-1", "own")).toEqual({ holder: "bot", request: null });
  });

  it("hands the machine to the bot on returnControl and back on takeOver", async () => {
    const { control } = setup();
    expect(await control.returnControl("bot-1", "local")).toEqual({ holder: "bot", request: null });
    // Taking back is the owner reclaiming: a bot that observed must look again.
    expect(control.generation("bot-1", "local")).toBe(0);
    expect(await control.takeOver("bot-1", "local")).toEqual({ holder: "owner", request: null });
    expect(control.generation("bot-1", "local")).toBe(1);
  });

  it("keeps the two surfaces fully independent", async () => {
    const { control } = setup();
    await control.takeOver("bot-1", "own");
    // A takeover on the sandbox never touches the local surface.
    expect(control.snapshot("bot-1", "local")).toEqual({ holder: "owner", request: null });
    expect(control.generation("bot-1", "local")).toBe(0);
    expect(control.generation("bot-1", "own")).toBe(1);

    await control.returnControl("bot-1", "local");
    expect(control.snapshot("bot-1", "own")).toEqual({ holder: "owner", request: null });
    expect(control.snapshot("bot-1", "local")).toEqual({ holder: "bot", request: null });
  });

  it("reset returns the local surface to the owner and stops the bot", async () => {
    const { control } = setup();
    await control.returnControl("bot-1", "local"); // bot is driving the owner's machine
    expect(control.snapshot("bot-1", "local").holder).toBe("bot");
    const before = control.generation("bot-1", "local");
    await control.reset("bot-1", "local");
    expect(control.snapshot("bot-1", "local")).toEqual({ holder: "owner", request: null });
    expect(control.generation("bot-1", "local")).toBe(before + 1);
    // The sandbox surface is left alone.
    expect(control.snapshot("bot-1", "own")).toEqual({ holder: "bot", request: null });
  });
});
