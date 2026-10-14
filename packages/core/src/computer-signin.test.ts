import type { BotEvent, ComputerSurface } from "@hush/contracts";
import { describe, expect, it, vi } from "vitest";
import { createComputerControl } from "./computer-control.js";
import type { ComputerSignInDeps } from "./computer-signin.js";
import {
  beginComputerSignIn,
  ComputerSignInRequiredError,
  effectiveComputerControl,
  finishComputerSignIn,
  SIGN_IN_RELEASE_IDLE_MS,
  SIGN_IN_REMIND_IDLE_MS,
  SIGN_IN_TOUCH_MS,
  sweepComputerSignIns,
  touchComputerSignIn,
  wireComputerSignIn,
  withComputerAccess,
  withSharedComputerLock,
} from "./computer-signin.js";
import { createBotEvents } from "./events.js";
import { createBotLocks } from "./locks.js";
import { createMemoryRepos } from "./memory.js";

const now = () => new Date("2026-01-02T00:00:00Z");

async function setup() {
  const repos = createMemoryRepos();
  for (const userId of ["owner", "other"]) {
    await repos.users.create({
      id: userId,
      accountHash: userId,
      createdAt: now(),
      backupConfirmedAt: null,
    });
  }
  for (const [id, userId] of [
    ["one", "owner"],
    ["two", "owner"],
    ["foreign", "other"],
  ]) {
    await repos.bots.create({
      id: id!,
      userId: userId!,
      name: "Bot",
      description: "",
      character: "hush",
      createdAt: now(),
    });
  }
  const events = createBotEvents(repos.events, repos.bots);
  const control = createComputerControl({ events, idleReturnMs: 1 });
  return { repos, events, control, locks: createBotLocks(), now };
}

const start = {
  userId: "owner",
  botId: "one",
  appId: "linkedin" as const,
  requestBlockId: "request",
};

/** Computer work for one bot that stays inside the shared section until `end`. */
function blockedAccess(
  deps: Pick<ComputerSignInDeps, "repos" | "locks">,
  userId: string,
  botId: string,
) {
  let end!: () => void;
  let enter!: () => void;
  const entered = new Promise<void>((resolve) => {
    enter = resolve;
  });
  const result = withComputerAccess(deps, userId, async () => {
    enter();
    await new Promise<void>((resolve) => {
      end = resolve;
    });
    return botId;
  });
  return { entered, end: () => end(), result };
}

/**
 * Every pending promise chain has run to completion (the memory repos and
 * control never wait on I/O); whatever is still pending is queued on a lock
 * or a deferred. One microtask tick cannot tell those apart.
 */
const settled = () => new Promise<void>((resolve) => setImmediate(resolve));

const MINUTE = 60_000;

/** The same deps on a clock the test moves. */
async function timed() {
  const clock = { ms: now().getTime() };
  const deps = { ...(await setup()), now: () => new Date(clock.ms) };
  return { deps, clock };
}

/** Every control announced on one surface of a bot, in order. */
async function controls(
  deps: Pick<ComputerSignInDeps, "repos">,
  botId: string,
  surface: ComputerSurface,
) {
  return (await deps.repos.events.listSince(botId, 0))
    .filter(
      (event): event is Extract<BotEvent, { type: "computer.control" }> =>
        event.type === "computer.control" && event.surface === surface,
    )
    .map((event) => event.control);
}

describe("durable private computer sign-in", () => {
  it("drains an in-flight operation before showing private sign-in and blocks every owner bot", async () => {
    const deps = await setup();
    let end!: () => void;
    let entered!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const running = withComputerAccess(deps, "owner", async () => {
      entered();
      await new Promise<void>((resolve) => {
        end = resolve;
      });
      return "finished";
    });
    await started;
    let ready = false;
    const opening = beginComputerSignIn(deps, start, async () => {
      ready = true;
    });
    await Promise.resolve();
    expect(ready).toBe(false);
    end();
    expect(await running).toBe("finished");
    const hold = await opening;
    expect(ready).toBe(true);
    for (const botId of ["one", "two"]) {
      for (const surface of ["own", "local"] as const) {
        expect(
          await effectiveComputerControl(deps, { userId: "owner", botId, surface }),
        ).toMatchObject({ holder: "owner", signIn: { id: hold.id } });
      }
    }
    let accessed = false;
    await expect(
      withComputerAccess(deps, "owner", async () => {
        accessed = true;
      }),
    ).rejects.toBeInstanceOf(ComputerSignInRequiredError);
    expect(accessed).toBe(false);
    expect(await withComputerAccess(deps, "other", async () => "allowed")).toBe("allowed");
  });

  it("survives control restart, reset and idle, then finishes only the exact hold", async () => {
    const deps = await setup();
    const hold = await beginComputerSignIn(deps, start);
    deps.control.touch("one");
    await deps.control.reset("one");
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(deps.control.snapshot("one").signIn?.id).toBe(hold.id);
    await expect(deps.control.returnControl("two")).rejects.toThrow("Finish private sign-in");
    const restarted = { ...deps, control: createComputerControl({ events: deps.events }) };
    expect(
      (await effectiveComputerControl(restarted, { userId: "owner", botId: "two" })).signIn?.id,
    ).toBe(hold.id);
    expect(
      await finishComputerSignIn(restarted, { userId: "owner", botId: "two", signInId: hold.id }),
    ).toBe(false);
    expect(
      await finishComputerSignIn(restarted, {
        ...start,
        signInId: hold.id,
        requestBlockId: "wrong",
      }),
    ).toBe(false);
    expect(await finishComputerSignIn(restarted, { ...start, signInId: hold.id })).toBe(true);
    // The original process reconciles a completion made by a different process.
    expect(await effectiveComputerControl(deps, { userId: "owner", botId: "one" })).toEqual({
      holder: "bot",
      request: null,
    });
    expect(
      await effectiveComputerControl(deps, { userId: "owner", botId: "two", surface: "local" }),
    ).toEqual({ holder: "owner", request: null });
    expect(await withComputerAccess(deps, "owner", async () => "allowed")).toBe("allowed");
  });

  it("is idempotent for the same destination and prevents stale receipt or foreign owner release", async () => {
    const deps = await setup();
    const hold = await beginComputerSignIn(deps, start);
    expect((await beginComputerSignIn(deps, start)).id).toBe(hold.id);
    await expect(beginComputerSignIn(deps, { ...start, botId: "two" })).rejects.toBeInstanceOf(
      ComputerSignInRequiredError,
    );
    await expect(beginComputerSignIn(deps, { ...start, userId: "other" })).rejects.toThrow(
      "Bot not found",
    );
    await expect(
      finishComputerSignIn(deps, { userId: "other", botId: "one", signInId: hold.id }),
    ).rejects.toThrow("Bot not found");
    await finishComputerSignIn(deps, { ...start, signInId: hold.id });
    const newer = await beginComputerSignIn(deps, { ...start, appId: "reddit" });
    expect(await finishComputerSignIn(deps, { ...start, signInId: hold.id })).toBe(false);
    expect((await deps.repos.computerSignIns.findByUserId("owner"))?.id).toBe(newer.id);
  });

  it("keeps the hold when opening fails and rejects content if the durable barrier changes", async () => {
    const deps = await setup();
    await expect(
      beginComputerSignIn(deps, start, async () => {
        throw new Error("Opening failed");
      }),
    ).rejects.toThrow("Opening failed");
    const hold = await deps.repos.computerSignIns.findByUserId("owner");
    expect(hold).not.toBeNull();
    await finishComputerSignIn(deps, { ...start, signInId: hold!.id });
    await expect(
      withComputerAccess(deps, "owner", async () => {
        // A storage writer outside the shared lock is still caught before return.
        await deps.repos.computerSignIns.create(hold!);
        return "private screen";
      }),
    ).rejects.toBeInstanceOf(ComputerSignInRequiredError);
  });

  it("cannot clear a newer local hold that starts during a stale durable snapshot read", async () => {
    const deps = await setup();
    const old = await beginComputerSignIn(deps, start);
    // Another process completed the old hold; this process still has its mirror.
    await deps.repos.computerSignIns.delete("owner", old.id);
    const read = deps.repos.computerSignIns.findByUserId.bind(deps.repos.computerSignIns);
    let newerId = "";
    vi.spyOn(deps.repos.computerSignIns, "findByUserId").mockImplementationOnce(async () => {
      const staleResult = await read("owner");
      const newer = await beginComputerSignIn(deps, { ...start, appId: "reddit" });
      newerId = newer.id;
      return staleResult;
    });
    const state = await effectiveComputerControl(deps, { userId: "owner", botId: "one" });
    expect(state.signIn?.id).toBe(newerId);
    expect(deps.control.snapshot("one").signIn?.id).toBe(newerId);
    expect((await read("owner"))?.id).toBe(newerId);
  });

  it("retries a failed protection event before allowing the owner to use the sign-in screen", async () => {
    const deps = await setup();
    vi.spyOn(deps.events, "append").mockRejectedValueOnce(new Error("Event unavailable"));
    let ready = false;
    await expect(
      beginComputerSignIn(deps, start, async () => {
        ready = true;
      }),
    ).rejects.toThrow("Event unavailable");
    expect(ready).toBe(false);
    const hold = await beginComputerSignIn(deps, start, async () => {
      ready = true;
    });
    expect(ready).toBe(true);
    for (const botId of ["one", "two"]) {
      const events = await deps.repos.events.listSince(botId, 0);
      expect(
        events.filter(
          (event) => event.type === "computer.control" && event.control.signIn?.id === hold.id,
        ),
      ).toHaveLength(2);
    }
  });

  it("a new private hold interrupts ordinary desktop waiting instead of waiting on another process", async () => {
    const deps = await setup();
    await deps.control.takeOver("two");
    const waiting = deps.control.waitForBot("two", new AbortController().signal);
    const rejected = expect(waiting).rejects.toThrow("Private sign-in");
    await beginComputerSignIn(deps, start);
    await rejected;
  });

  it("runs two owner bots' computer work at the same time", async () => {
    const deps = await setup();
    const one = blockedAccess(deps, "owner", "one");
    const two = blockedAccess(deps, "owner", "two");
    await Promise.all([one.entered, two.entered]);
    one.end();
    two.end();
    expect(await Promise.all([one.result, two.result])).toEqual(["one", "two"]);
  });

  it("drains every in-flight bot before the private screen opens", async () => {
    const deps = await setup();
    const one = blockedAccess(deps, "owner", "one");
    const two = blockedAccess(deps, "owner", "two");
    await Promise.all([one.entered, two.entered]);
    let ready = false;
    const opening = beginComputerSignIn(deps, start, async () => {
      ready = true;
    });
    one.end();
    expect(await one.result).toBe("one");
    await settled();
    expect(ready).toBe(false);
    expect(await deps.repos.computerSignIns.findByUserId("owner")).toBeNull();
    two.end();
    expect(await two.result).toBe("two");
    const hold = await opening;
    expect(ready).toBe(true);
    for (const botId of ["one", "two"]) {
      for (const surface of ["own", "local"] as const) {
        expect(
          await effectiveComputerControl(deps, { userId: "owner", botId, surface }),
        ).toMatchObject({ holder: "owner", signIn: { id: hold.id } });
      }
    }
  });

  it("refuses work requested behind a queued sign-in while another owner keeps working", async () => {
    const deps = await setup();
    const running = blockedAccess(deps, "owner", "one");
    await running.entered;
    const opening = beginComputerSignIn(deps, start);
    let accessed = false;
    const refusal = expect(
      withComputerAccess(deps, "owner", async () => {
        accessed = true;
      }),
    ).rejects.toBeInstanceOf(ComputerSignInRequiredError);
    expect(await withComputerAccess(deps, "other", async () => "allowed")).toBe("allowed");
    await settled();
    expect(accessed).toBe(false);
    running.end();
    expect(await running.result).toBe("one");
    await opening;
    await refusal;
    expect(accessed).toBe(false);
  });

  it("lets an owner route share the computer with a bot's in-flight work", async () => {
    const deps = await setup();
    const running = blockedAccess(deps, "owner", "one");
    await running.entered;
    expect(await withSharedComputerLock(deps.locks, "owner", async () => "owner route")).toBe(
      "owner route",
    );
    running.end();
    expect(await running.result).toBe("one");
  });

  it("finish waits for an in-flight owner route, then lets queued work through", async () => {
    const deps = await setup();
    const hold = await beginComputerSignIn(deps, start);
    const log: string[] = [];
    let endRoute!: () => void;
    let enterRoute!: () => void;
    const routeEntered = new Promise<void>((resolve) => {
      enterRoute = resolve;
    });
    const route = withSharedComputerLock(deps.locks, "owner", async () => {
      log.push("route entered");
      enterRoute();
      await new Promise<void>((resolve) => {
        endRoute = resolve;
      });
      log.push("route ended");
    });
    await routeEntered;
    let finished = false;
    const finishing = finishComputerSignIn(deps, { ...start, signInId: hold.id }).then((result) => {
      finished = true;
      return result;
    });
    const access = withComputerAccess(deps, "owner", async () => {
      log.push("access");
      return "allowed";
    });
    await settled();
    expect(finished).toBe(false);
    expect(log).toEqual(["route entered"]);
    expect((await deps.repos.computerSignIns.findByUserId("owner"))?.id).toBe(hold.id);
    endRoute();
    await route;
    expect(await finishing).toBe(true);
    expect(await access).toBe("allowed");
    expect(log).toEqual(["route entered", "route ended", "access"]);
    expect(await deps.repos.computerSignIns.findByUserId("owner")).toBeNull();
    expect(await effectiveComputerControl(deps, { userId: "owner", botId: "one" })).toEqual({
      holder: "bot",
      request: null,
    });
  });
});

describe("the expiring private sign-in hold", () => {
  it("records owner input and clears a reminder at once", async () => {
    const { deps, clock } = await timed();
    const hold = await beginComputerSignIn(deps, start);
    expect(hold.lastInputAt).toEqual(hold.startedAt);
    expect(hold.remindedAt).toBeNull();
    const signIn = wireComputerSignIn(hold);
    clock.ms += 10_000;
    expect(await touchComputerSignIn(deps, "owner", signIn)).toBeNull();
    clock.ms += 21_000;
    expect(await touchComputerSignIn(deps, "owner", signIn)).toEqual(new Date(clock.ms));
    expect((await deps.repos.computerSignIns.findByUserId("owner"))?.lastInputAt).toEqual(
      new Date(clock.ms),
    );
    clock.ms += 16 * MINUTE;
    expect(await sweepComputerSignIns(deps)).toEqual({ reminded: 1, released: 0 });
    for (const botId of ["one", "two"]) {
      const own = await controls(deps, botId, "own");
      expect(own.map((control) => control.notice)).toEqual([undefined, "sign-in-idle"]);
      expect(own.at(-1)).toMatchObject({ holder: "owner", signIn: { id: hold.id } });
      expect((await controls(deps, botId, "local")).map((control) => control.notice)).toEqual([
        undefined,
      ]);
    }
    expect((await deps.repos.computerSignIns.findByUserId("owner"))?.remindedAt).toEqual(
      new Date(clock.ms),
    );
    expect(await touchComputerSignIn(deps, "owner", signIn)).toEqual(new Date(clock.ms));
    expect((await deps.repos.computerSignIns.findByUserId("owner"))?.remindedAt).toBeNull();
    for (const botId of ["one", "two"]) {
      const own = await controls(deps, botId, "own");
      expect(own).toHaveLength(3);
      expect(own.at(-1)).toEqual({ holder: "owner", request: null, signIn });
      expect(await controls(deps, botId, "local")).toHaveLength(1);
    }
    expect(await touchComputerSignIn(deps, "owner", signIn)).toBeNull();
  });

  it("reminds once and survives restart", async () => {
    const { deps, clock } = await timed();
    const hold = await beginComputerSignIn(deps, start);
    clock.ms += 16 * MINUTE;
    expect(await sweepComputerSignIns(deps)).toEqual({ reminded: 1, released: 0 });
    expect(await sweepComputerSignIns(deps)).toEqual({ reminded: 0, released: 0 });
    for (const botId of ["one", "two"]) {
      expect(
        (await controls(deps, botId, "own")).filter((control) => control.notice === "sign-in-idle"),
      ).toHaveLength(1);
    }
    const restarted = { ...deps, control: createComputerControl({ events: deps.events }) };
    expect(await effectiveComputerControl(restarted, { userId: "owner", botId: "two" })).toEqual({
      holder: "owner",
      request: null,
      signIn: wireComputerSignIn(hold),
      notice: "sign-in-idle",
    });
  });

  it("releases an untouched hold behind a shared owner route and says why", async () => {
    const { deps, clock } = await timed();
    const hold = await beginComputerSignIn(deps, start);
    clock.ms += SIGN_IN_RELEASE_IDLE_MS + MINUTE;
    let endRoute!: () => void;
    let enterRoute!: () => void;
    const routeEntered = new Promise<void>((resolve) => {
      enterRoute = resolve;
    });
    const route = withSharedComputerLock(deps.locks, "owner", async () => {
      enterRoute();
      await new Promise<void>((resolve) => {
        endRoute = resolve;
      });
    });
    await routeEntered;
    let swept = false;
    const sweeping = sweepComputerSignIns(deps).then((result) => {
      swept = true;
      return result;
    });
    await settled();
    expect(swept).toBe(false);
    expect((await deps.repos.computerSignIns.findByUserId("owner"))?.id).toBe(hold.id);
    endRoute();
    await route;
    expect(await sweeping).toEqual({ reminded: 0, released: 1 });
    expect(await deps.repos.computerSignIns.findByUserId("owner")).toBeNull();
    for (const botId of ["one", "two"]) {
      expect(deps.control.snapshot(botId, "own")).toEqual({
        holder: "bot",
        request: null,
        notice: "sign-in-ended",
      });
      expect(deps.control.snapshot(botId, "local")).toEqual({ holder: "owner", request: null });
    }
    expect(await withComputerAccess(deps, "owner", async () => "allowed")).toBe("allowed");
    expect(await deps.control.takeOver("one")).toEqual({ holder: "owner", request: null });
    expect(deps.control.snapshot("one")).toEqual({ holder: "owner", request: null });
  });

  it("the own stream at release is exactly hold, reminder, ended", async () => {
    const { deps, clock } = await timed();
    const hold = await beginComputerSignIn(deps, start);
    const signIn = wireComputerSignIn(hold);
    clock.ms += 16 * MINUTE;
    expect(await sweepComputerSignIns(deps)).toEqual({ reminded: 1, released: 0 });
    clock.ms += 45 * MINUTE;
    expect(await sweepComputerSignIns(deps)).toEqual({ reminded: 0, released: 1 });
    for (const botId of ["one", "two"]) {
      expect(await controls(deps, botId, "own")).toEqual([
        { holder: "owner", request: null, signIn },
        { holder: "owner", request: null, signIn, notice: "sign-in-idle" },
        { holder: "bot", request: null, notice: "sign-in-ended" },
      ]);
      expect(await controls(deps, botId, "local")).toEqual([
        { holder: "owner", request: null, signIn },
        { holder: "owner", request: null },
      ]);
    }
  });

  it("a re-begin after a reminder clears the line with one plain event per bot", async () => {
    const { deps, clock } = await timed();
    const hold = await beginComputerSignIn(deps, start);
    const signIn = wireComputerSignIn(hold);
    clock.ms += 16 * MINUTE;
    expect(await sweepComputerSignIns(deps)).toEqual({ reminded: 1, released: 0 });
    const again = await beginComputerSignIn(deps, start);
    expect(again.id).toBe(hold.id);
    expect(again.remindedAt).toBeNull();
    expect(again.lastInputAt).toEqual(new Date(clock.ms));
    expect((await deps.repos.computerSignIns.findByUserId("owner"))?.remindedAt).toBeNull();
    for (const botId of ["one", "two"]) {
      expect(await controls(deps, botId, "own")).toEqual([
        { holder: "owner", request: null, signIn },
        { holder: "owner", request: null, signIn, notice: "sign-in-idle" },
        { holder: "owner", request: null, signIn },
      ]);
      expect(await controls(deps, botId, "local")).toHaveLength(1);
    }
    expect(await effectiveComputerControl(deps, { userId: "owner", botId: "one" })).toEqual({
      holder: "owner",
      request: null,
      signIn,
    });
  });

  it("input in the last seconds keeps the hold", async () => {
    const { deps, clock } = await timed();
    const hold = await beginComputerSignIn(deps, start);
    clock.ms += SIGN_IN_RELEASE_IDLE_MS - 1_000;
    expect(await touchComputerSignIn(deps, "owner", wireComputerSignIn(hold))).toEqual(
      new Date(clock.ms),
    );
    clock.ms += MINUTE + 1_000;
    expect(await sweepComputerSignIns(deps)).toEqual({ reminded: 0, released: 0 });
    expect((await deps.repos.computerSignIns.findByUserId("owner"))?.id).toBe(hold.id);
    expect(deps.control.snapshot("one").signIn?.id).toBe(hold.id);
  });

  it("never fires before the hour or the quarter", async () => {
    const { deps, clock } = await timed();
    const hold = await beginComputerSignIn(deps, start);
    clock.ms += SIGN_IN_RELEASE_IDLE_MS - 20_000;
    expect(await sweepComputerSignIns(deps)).toEqual({ reminded: 1, released: 0 });
    expect((await deps.repos.computerSignIns.findByUserId("owner"))?.id).toBe(hold.id);
    clock.ms += SIGN_IN_TOUCH_MS + 20_000;
    expect(await sweepComputerSignIns(deps)).toEqual({ reminded: 0, released: 1 });

    const fresh = await beginComputerSignIn(deps, start);
    clock.ms += SIGN_IN_REMIND_IDLE_MS - 20_000;
    // Even a listing that names the hold cannot make the sweep remind early.
    const row = await deps.repos.computerSignIns.findByUserId("owner");
    vi.spyOn(deps.repos.computerSignIns, "listIdle").mockResolvedValueOnce([row!]);
    expect(await sweepComputerSignIns(deps)).toEqual({ reminded: 0, released: 0 });
    expect((await deps.repos.computerSignIns.findByUserId("owner"))?.remindedAt).toBeNull();
    clock.ms += SIGN_IN_TOUCH_MS + 20_000;
    expect(await sweepComputerSignIns(deps)).toEqual({ reminded: 1, released: 0 });
    expect((await deps.repos.computerSignIns.findByUserId("owner"))?.id).toBe(fresh.id);
  });

  it("ignores a hold replaced between listing and locking", async () => {
    const { deps, clock } = await timed();
    const old = await beginComputerSignIn(deps, start);
    clock.ms += SIGN_IN_RELEASE_IDLE_MS + MINUTE;
    const stale = await deps.repos.computerSignIns.findByUserId("owner");
    await finishComputerSignIn(deps, { ...start, signInId: old.id });
    const newer = await beginComputerSignIn(deps, { ...start, appId: "reddit" });
    vi.spyOn(deps.repos.computerSignIns, "listIdle").mockResolvedValueOnce([stale!]);
    expect(await sweepComputerSignIns(deps)).toEqual({ reminded: 0, released: 0 });
    expect((await deps.repos.computerSignIns.findByUserId("owner"))?.id).toBe(newer.id);
    for (const botId of ["one", "two"]) {
      expect(deps.control.snapshot(botId)).toEqual({
        holder: "owner",
        request: null,
        signIn: wireComputerSignIn(newer),
      });
    }
  });

  it("retries a reminder whose announcement failed", async () => {
    const { deps, clock } = await timed();
    await beginComputerSignIn(deps, start);
    clock.ms += 16 * MINUTE;
    const append = deps.events.append.bind(deps.events);
    let announcements = 0;
    const spy = vi.spyOn(deps.events, "append").mockImplementation(async (botId, build) => {
      announcements += 1;
      if (announcements === 2) throw new Error("Event unavailable");
      return append(botId, build);
    });
    expect(await sweepComputerSignIns(deps)).toEqual({ reminded: 0, released: 0 });
    expect((await deps.repos.computerSignIns.findByUserId("owner"))?.remindedAt).toBeNull();
    const reminders = async (botId: string) =>
      (await controls(deps, botId, "own")).filter((control) => control.notice === "sign-in-idle");
    expect([...(await reminders("one")), ...(await reminders("two"))]).toHaveLength(1);
    spy.mockRestore();
    expect(await sweepComputerSignIns(deps)).toEqual({ reminded: 1, released: 0 });
    expect(await reminders("one")).toHaveLength(1);
    expect(await reminders("two")).toHaveLength(1);
    expect((await deps.repos.computerSignIns.findByUserId("owner"))?.remindedAt).toEqual(
      new Date(clock.ms),
    );
  });
});
