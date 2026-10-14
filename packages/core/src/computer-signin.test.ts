import { describe, expect, it, vi } from "vitest";
import { createComputerControl } from "./computer-control.js";
import {
  beginComputerSignIn,
  ComputerSignInRequiredError,
  effectiveComputerControl,
  finishComputerSignIn,
  withComputerAccess,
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
});
