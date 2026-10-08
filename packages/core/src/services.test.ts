import { describe, expect, it } from "vitest";
import type { BotLocks, ServiceDeps } from "./index.js";
import {
  authenticate,
  confirmBackup,
  createBot,
  createBotLocks,
  createMemoryRepos,
  encodeAccountNumber,
  hashAccountNumber,
  hashSessionToken,
  isSessionValid,
  listBots,
  login,
  logout,
  normalizeAccountNumber,
  onboard,
  SESSION_RENEW_AFTER_MS,
  SESSION_TTL_MS,
  SubscriptionRequiredError,
  sweepExpiredSessions,
} from "./index.js";
import { seedEntitlement } from "./test-support.js";

const T0 = Date.UTC(2026, 0, 1);
const DAY_MS = 24 * 60 * 60 * 1000;

function makeDeps(start = T0): ServiceDeps & { locks: BotLocks; advance: (ms: number) => void } {
  let current = start;
  return {
    repos: createMemoryRepos(),
    locks: createBotLocks(),
    now: () => new Date(current),
    advance: (ms: number) => {
      current += ms;
    },
  };
}

/** A valid formatted number that no test ever onboards. */
const UNREGISTERED = encodeAccountNumber(
  new Uint8Array([
    0xde, 0xad, 0xbe, 0xef, 0x00, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88, 0x99, 0xaa,
  ]),
);

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => {
      throw new Error("expected a rejection");
    },
    (error: unknown) => error,
  );
}

describe("onboard", () => {
  it("returns the account number once and stores only its hash", async () => {
    const deps = makeDeps();
    const { user, accountNumber } = await onboard(deps);
    expect(accountNumber).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}(?:-[0-9A-HJKMNP-TV-Z]{4}){5}$/);
    expect(user.accountHash).toBe(hashAccountNumber(normalizeAccountNumber(accountNumber)));
    expect(user.accountHash).not.toContain(normalizeAccountNumber(accountNumber));
    expect(user.createdAt.getTime()).toBe(T0);
    expect(user.backupConfirmedAt).toBeNull();
    expect(await deps.repos.users.findById(user.id)).toEqual(user);
  });

  it("signs the new user in with a 30-day session stored only as a hash", async () => {
    const deps = makeDeps();
    const { user, session } = await onboard(deps);
    expect(session.expiresAt.getTime()).toBe(T0 + SESSION_TTL_MS);
    expect(await deps.repos.sessions.findByTokenHash(session.token)).toBeNull();
    expect(await deps.repos.sessions.findByTokenHash(hashSessionToken(session.token))).toEqual({
      tokenHash: hashSessionToken(session.token),
      userId: user.id,
      createdAt: new Date(T0),
      expiresAt: session.expiresAt,
    });
    expect((await authenticate(deps, session.token))?.user.id).toBe(user.id);
  });

  it("revokes a presented session before creating the new account", async () => {
    const deps = makeDeps();
    const first = await onboard(deps);
    const second = await onboard(deps, { revokeToken: first.session.token });
    expect(await authenticate(deps, first.session.token)).toBeNull();
    expect((await authenticate(deps, second.session.token))?.user.id).toBe(second.user.id);
    // The first account still exists; only its session was revoked.
    expect(await deps.repos.users.findById(first.user.id)).not.toBeNull();
  });

  it("writes the user and its session in one atomic call", async () => {
    const deps = makeDeps();
    const calls: string[] = [];
    const users = deps.repos.users;
    const sessions = deps.repos.sessions;
    deps.repos.users = {
      ...users,
      create: async (user) => {
        calls.push("users.create");
        await users.create(user);
      },
      createWithSession: async (user, session) => {
        calls.push("users.createWithSession");
        await users.createWithSession(user, session);
      },
    };
    deps.repos.sessions = {
      ...sessions,
      create: async (session) => {
        calls.push("sessions.create");
        await sessions.create(session);
      },
    };
    await onboard(deps);
    expect(calls).toEqual(["users.createWithSession"]);
  });
});

describe("login", () => {
  it("issues a session token for the exact number", async () => {
    const deps = makeDeps();
    const { user, accountNumber } = await onboard(deps);
    const result = await login(deps, accountNumber);
    expect(result).not.toBeNull();
    expect(result!.expiresAt.getTime()).toBe(T0 + SESSION_TTL_MS);
    expect((await authenticate(deps, result!.token))?.user.id).toBe(user.id);
  });

  it("accepts lowercase, separator-free, and O/I/L-confused input", async () => {
    const deps = makeDeps();
    const { user, accountNumber } = await onboard(deps);
    const messy = accountNumber
      .toLowerCase()
      .replaceAll("-", " ")
      .replaceAll("0", "o")
      .replaceAll("1", "l");
    const result = await login(deps, messy);
    expect(result).not.toBeNull();
    expect((await authenticate(deps, result!.token))?.user.id).toBe(user.id);
  });

  it("returns null for a well-formed but unknown number", async () => {
    const deps = makeDeps();
    await onboard(deps);
    expect(await login(deps, UNREGISTERED)).toBeNull();
  });

  it("returns null for malformed input instead of throwing", async () => {
    const deps = makeDeps();
    await onboard(deps);
    expect(await login(deps, "not-a-number")).toBeNull();
    expect(await login(deps, "")).toBeNull();
    expect(await login(deps, "U123-4567-89AB-CDEF-GHJK-MNPQ")).toBeNull();
  });

  it("revokes the presented session on success", async () => {
    const deps = makeDeps();
    const alice = await onboard(deps);
    const bob = await onboard(deps);
    const result = await login(deps, alice.accountNumber, { revokeToken: bob.session.token });
    expect(await authenticate(deps, bob.session.token)).toBeNull();
    expect((await authenticate(deps, result!.token))?.user.id).toBe(alice.user.id);
    // Other sessions of the same user are untouched.
    expect((await authenticate(deps, alice.session.token))?.user.id).toBe(alice.user.id);
  });

  it("keeps the presented session when the login fails", async () => {
    const deps = makeDeps();
    const { session } = await onboard(deps);
    expect(await login(deps, UNREGISTERED, { revokeToken: session.token })).toBeNull();
    expect(await login(deps, "garbage", { revokeToken: session.token })).toBeNull();
    expect(await authenticate(deps, session.token)).not.toBeNull();
  });

  it("confirms the backup, because the caller proved they hold the number", async () => {
    const deps = makeDeps();
    const { user, accountNumber } = await onboard(deps);
    deps.advance(1000);
    await login(deps, accountNumber);
    expect((await deps.repos.users.findById(user.id))?.backupConfirmedAt).toEqual(
      new Date(T0 + 1000),
    );
    // A later login keeps the first confirmation time.
    deps.advance(1000);
    await login(deps, accountNumber);
    expect((await deps.repos.users.findById(user.id))?.backupConfirmedAt).toEqual(
      new Date(T0 + 1000),
    );
  });

  it("does not confirm the backup on a failed login", async () => {
    const deps = makeDeps();
    const { user } = await onboard(deps);
    await login(deps, UNREGISTERED);
    expect((await deps.repos.users.findById(user.id))?.backupConfirmedAt).toBeNull();
  });
});

describe("confirmBackup", () => {
  it("records the first confirmation and ignores repeats", async () => {
    const deps = makeDeps();
    const { user } = await onboard(deps);
    deps.advance(5);
    await confirmBackup(deps, user.id);
    deps.advance(5);
    await confirmBackup(deps, user.id);
    expect((await deps.repos.users.findById(user.id))?.backupConfirmedAt).toEqual(new Date(T0 + 5));
  });

  it("is a no-op for an unknown user", async () => {
    const deps = makeDeps();
    await expect(confirmBackup(deps, "nobody")).resolves.toBeUndefined();
  });
});

describe("authenticate", () => {
  it("returns null for an unknown token", async () => {
    const deps = makeDeps();
    expect(await authenticate(deps, "never-issued")).toBeNull();
  });

  it("accepts a session until just before the 30-day boundary", async () => {
    const deps = makeDeps();
    const { user, accountNumber } = await onboard(deps);
    const { token } = (await login(deps, accountNumber))!;
    deps.advance(SESSION_TTL_MS - 1);
    expect((await authenticate(deps, token))?.user.id).toBe(user.id);
  });

  it("rejects and removes the session exactly at the boundary", async () => {
    const deps = makeDeps();
    const { accountNumber } = await onboard(deps);
    const { token } = (await login(deps, accountNumber))!;
    deps.advance(SESSION_TTL_MS);
    expect(await authenticate(deps, token)).toBeNull();
    expect(await deps.repos.sessions.findByTokenHash(hashSessionToken(token))).toBeNull();
    // The expired session was deleted, so even an earlier clock cannot revive it.
    deps.advance(-SESSION_TTL_MS);
    expect(await authenticate(deps, token)).toBeNull();
  });

  it("returns null when the session's user no longer exists", async () => {
    const deps = makeDeps();
    await deps.repos.sessions.create({
      tokenHash: hashSessionToken("orphan"),
      userId: "gone",
      createdAt: new Date(T0),
      expiresAt: new Date(T0 + SESSION_TTL_MS),
    });
    expect(await authenticate(deps, "orphan")).toBeNull();
  });

  it("does not renew within the first day", async () => {
    const deps = makeDeps();
    const { session } = await onboard(deps);
    expect(await authenticate(deps, session.token)).toMatchObject({
      expiresAt: session.expiresAt,
      renewed: false,
    });
    // Exactly one day in, the remaining time equals the threshold: not yet due.
    deps.advance(SESSION_RENEW_AFTER_MS);
    expect(await authenticate(deps, session.token)).toMatchObject({
      expiresAt: session.expiresAt,
      renewed: false,
    });
  });

  it("renews to a fresh 30 days once more than a day has passed, at most once a day", async () => {
    const deps = makeDeps();
    const { session } = await onboard(deps);
    deps.advance(SESSION_RENEW_AFTER_MS + 1);
    const renewed = await authenticate(deps, session.token);
    const expected = new Date(T0 + SESSION_RENEW_AFTER_MS + 1 + SESSION_TTL_MS);
    expect(renewed).toMatchObject({ expiresAt: expected, renewed: true });
    expect(
      (await deps.repos.sessions.findByTokenHash(hashSessionToken(session.token)))?.expiresAt,
    ).toEqual(expected);
    // Within the next day the renewed session is left alone.
    deps.advance(SESSION_RENEW_AFTER_MS);
    expect(await authenticate(deps, session.token)).toMatchObject({
      expiresAt: expected,
      renewed: false,
    });
  });

  it("keeps an active session alive past the original 30 days", async () => {
    const deps = makeDeps();
    const { user, session } = await onboard(deps);
    for (let day = 0; day < 4; day += 1) {
      deps.advance(20 * DAY_MS);
      expect((await authenticate(deps, session.token))?.user.id).toBe(user.id);
    }
    // An idle session still lapses 30 days after its last renewal.
    deps.advance(SESSION_TTL_MS);
    expect(await authenticate(deps, session.token)).toBeNull();
  });
});

describe("isSessionValid", () => {
  it("answers like authenticate without renewing or removing the session", async () => {
    const deps = makeDeps();
    const { session } = await onboard(deps);
    const stored = async () =>
      (await deps.repos.sessions.findByTokenHash(hashSessionToken(session.token)))?.expiresAt;
    expect(await isSessionValid(deps, "never-issued")).toBe(false);

    // Renewal is due, but only a caller that can re-issue the cookie renews.
    deps.advance(SESSION_RENEW_AFTER_MS + 1);
    expect(await isSessionValid(deps, session.token)).toBe(true);
    expect(await stored()).toEqual(session.expiresAt);
    expect(await authenticate(deps, session.token)).toMatchObject({ renewed: true });

    deps.advance(SESSION_TTL_MS);
    expect(await isSessionValid(deps, session.token)).toBe(false);
    expect(await stored()).toBeDefined();
  });
});

describe("logout", () => {
  it("invalidates the session token", async () => {
    const deps = makeDeps();
    const { accountNumber } = await onboard(deps);
    const { token } = (await login(deps, accountNumber))!;
    expect(await authenticate(deps, token)).not.toBeNull();
    await logout(deps, token);
    expect(await authenticate(deps, token)).toBeNull();
  });

  it("is a no-op for unknown tokens", async () => {
    const deps = makeDeps();
    await expect(logout(deps, "never-issued")).resolves.toBeUndefined();
  });
});

describe("sweepExpiredSessions", () => {
  it("deletes sessions at or past expiry and keeps live ones", async () => {
    const deps = makeDeps();
    const early = await onboard(deps);
    deps.advance(DAY_MS);
    const late = await onboard(deps);
    deps.advance(SESSION_TTL_MS - DAY_MS);
    // `early` expires exactly now; `late` has a day left.
    expect(await sweepExpiredSessions(deps)).toBe(1);
    expect(
      await deps.repos.sessions.findByTokenHash(hashSessionToken(early.session.token)),
    ).toBeNull();
    expect((await authenticate(deps, late.session.token))?.user.id).toBe(late.user.id);
    expect(await sweepExpiredSessions(deps)).toBe(0);
  });
});

describe("bots", () => {
  async function entitledUser(deps: ServiceDeps) {
    const { user } = await onboard(deps);
    await seedEntitlement(deps.repos, user.id);
    return user;
  }

  it("scopes bots to their owner", async () => {
    const deps = makeDeps();
    const alice = await entitledUser(deps);
    const bob = await entitledUser(deps);

    await createBot(deps, { userId: alice.id, name: "alpha" });
    deps.advance(1);
    await createBot(deps, { userId: alice.id, name: "beta" });
    deps.advance(1);
    await createBot(deps, { userId: bob.id, name: "gamma" });

    const aliceBots = await listBots(deps, alice.id);
    const bobBots = await listBots(deps, bob.id);
    expect(aliceBots.map((bot) => bot.name)).toEqual(["alpha", "beta"]);
    expect(bobBots.map((bot) => bot.name)).toEqual(["gamma"]);
    expect(aliceBots.every((bot) => bot.userId === alice.id)).toBe(true);
    expect(bobBots.every((bot) => bot.userId === bob.id)).toBe(true);
    expect(await listBots(deps, "nobody")).toEqual([]);
  });

  it("orders bots by creation time", async () => {
    const deps = makeDeps();
    const user = await entitledUser(deps);
    deps.advance(1000);
    await createBot(deps, { userId: user.id, name: "later" });
    deps.advance(-500);
    await createBot(deps, { userId: user.id, name: "earlier" });
    expect((await listBots(deps, user.id)).map((bot) => bot.name)).toEqual(["earlier", "later"]);
  });

  it("trims names and enforces 1..64 characters", async () => {
    const deps = makeDeps();
    const user = await entitledUser(deps);
    const bot = await createBot(deps, { userId: user.id, name: "  spaced  " });
    expect(bot.name).toBe("spaced");
    expect(bot).toMatchObject({ description: "", character: "hush", computerType: "confidential" });
    expect(bot.createdAt.getTime()).toBe(T0);
    await expect(createBot(deps, { userId: user.id, name: "   " })).rejects.toThrow();
    await expect(createBot(deps, { userId: user.id, name: "a".repeat(65) })).rejects.toThrow();
    const longest = await createBot(deps, { userId: user.id, name: "a".repeat(64) });
    expect(longest.name).toHaveLength(64);
  });

  it("stores selected character, description, and computer type with the owner's bot", async () => {
    const deps = makeDeps();
    const user = await entitledUser(deps);
    const bot = await createBot(deps, {
      userId: user.id,
      name: "Research",
      description: "  Find useful references.  ",
      character: "lens",
      computerType: "container",
    });
    expect(bot).toMatchObject({
      description: "Find useful references.",
      character: "lens",
      computerType: "container",
    });
    expect(await listBots(deps, user.id)).toEqual([bot]);
    expect(await listBots(deps, "another-user")).toEqual([]);
  });

  it("rejects overlong descriptions before persisting any bot", async () => {
    const deps = makeDeps();
    const user = await entitledUser(deps);
    await expect(
      createBot(deps, { userId: user.id, name: "Research", description: "x".repeat(281) }),
    ).rejects.toThrow("Invalid bot settings");
    expect(await listBots(deps, user.id)).toEqual([]);
  });
});

describe("createBot gate", () => {
  async function reasonFor(promise: Promise<unknown>): Promise<string> {
    const error = await rejection(promise);
    expect(error).toBeInstanceOf(SubscriptionRequiredError);
    return (error as SubscriptionRequiredError).reason;
  }

  it("requires a team", async () => {
    const deps = makeDeps();
    const { user } = await onboard(deps);
    expect(await reasonFor(createBot(deps, { userId: user.id, name: "a" }))).toBe("no_team");
    expect(await listBots(deps, user.id)).toEqual([]);
  });

  it("requires a subscription", async () => {
    const deps = makeDeps();
    const { user } = await onboard(deps);
    await deps.repos.teams.create({
      id: "t1",
      ownerId: user.id,
      name: "Low Signal",
      createdAt: new Date(T0),
    });
    expect(await reasonFor(createBot(deps, { userId: user.id, name: "a" }))).toBe(
      "no_subscription",
    );
    expect(await listBots(deps, user.id)).toEqual([]);
  });

  it("refuses once the plan has expired, exactly at the period end", async () => {
    const deps = makeDeps();
    const { user } = await onboard(deps);
    await seedEntitlement(deps.repos, user.id, { currentPeriodEnd: new Date(T0 + 10) });
    deps.advance(9);
    await createBot(deps, { userId: user.id, name: "in time" });
    deps.advance(1);
    expect(await reasonFor(createBot(deps, { userId: user.id, name: "late" }))).toBe("expired");
    expect((await listBots(deps, user.id)).map((bot) => bot.name)).toEqual(["in time"]);
  });

  it("holds the plan's bot limit", async () => {
    const deps = makeDeps();
    const { user } = await onboard(deps);
    await seedEntitlement(deps.repos, user.id, { planId: "restricted" });
    await createBot(deps, { userId: user.id, name: "only", computerType: "cloud" });
    expect(
      await reasonFor(createBot(deps, { userId: user.id, name: "second", computerType: "cloud" })),
    ).toBe("bot_limit");
    expect(await listBots(deps, user.id)).toHaveLength(1);
  });

  it("holds the bot limit against concurrent creates", async () => {
    const deps = makeDeps();
    const { user } = await onboard(deps);
    await seedEntitlement(deps.repos, user.id, { planId: "restricted" });
    const results = await Promise.allSettled(
      Array.from({ length: 5 }, (_, index) =>
        createBot(deps, { userId: user.id, name: `bot ${index}`, computerType: "cloud" }),
      ),
    );
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    for (const result of results) {
      if (result.status === "rejected") {
        expect(result.reason).toMatchObject({ reason: "bot_limit" });
      }
    }
    expect(await listBots(deps, user.id)).toHaveLength(1);
  });

  it("counts only the user's own bots toward the limit", async () => {
    const deps = makeDeps();
    const { user: alice } = await onboard(deps);
    const { user: bob } = await onboard(deps);
    await seedEntitlement(deps.repos, alice.id, { planId: "restricted" });
    await seedEntitlement(deps.repos, bob.id, { planId: "restricted" });
    await createBot(deps, { userId: alice.id, name: "a", computerType: "cloud" });
    await expect(
      createBot(deps, { userId: bob.id, name: "b", computerType: "cloud" }),
    ).resolves.toMatchObject({ userId: bob.id });
  });

  it("refuses computer types outside the plan, including the default", async () => {
    const deps = makeDeps();
    const { user } = await onboard(deps);
    await seedEntitlement(deps.repos, user.id, { planId: "restricted" });
    // The default computer type is confidential, which Restricted does not include.
    expect(await reasonFor(createBot(deps, { userId: user.id, name: "a" }))).toBe("computer_type");
    expect(
      await reasonFor(
        createBot(deps, { userId: user.id, name: "a", computerType: "confidential" }),
      ),
    ).toBe("computer_type");
    expect(await listBots(deps, user.id)).toEqual([]);
  });

  it("requires a plan for Local container creation and counts it against the regular bot limit", async () => {
    const deps = makeDeps();
    const { user } = await onboard(deps);
    await deps.repos.teams.create({
      id: "t1",
      ownerId: user.id,
      name: "Low Signal",
      createdAt: new Date(T0),
    });
    expect(
      await reasonFor(createBot(deps, { userId: user.id, name: "one", computerType: "container" })),
    ).toBe("no_subscription");
    expect(await listBots(deps, user.id)).toEqual([]);
    expect(
      await reasonFor(createBot(deps, { userId: user.id, name: "c", computerType: "cloud" })),
    ).toBe("no_subscription");
    // An active Restricted plan includes one regular bot of either allowed type.
    await deps.repos.subscriptions.save({
      teamId: "t1",
      planId: "restricted",
      term: "month",
      provider: "local",
      currentPeriodEnd: new Date(T0 + 1_000_000),
      createdAt: new Date(T0),
      updatedAt: new Date(T0),
    });
    await createBot(deps, { userId: user.id, name: "one", computerType: "container" });
    for (const computerType of ["cloud", "container"] as const) {
      expect(
        await reasonFor(createBot(deps, { userId: user.id, name: "second", computerType })),
      ).toBe("bot_limit");
    }
    expect(await listBots(deps, user.id)).toHaveLength(1);
  });

  it("allows every computer type on the higher plans", async () => {
    const deps = makeDeps();
    const { user } = await onboard(deps);
    await seedEntitlement(deps.repos, user.id, { planId: "classified" });
    for (const computerType of ["cloud", "container", "confidential"] as const) {
      await createBot(deps, { userId: user.id, name: computerType, computerType });
    }
    expect(await listBots(deps, user.id)).toHaveLength(3);
  });
});
