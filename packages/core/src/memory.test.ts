import type { MarketingItemFix, WeeklyPlan, WeeklyReview } from "@hush/contracts";
import { QUIET_FROM_DEFAULT, QUIET_TO_DEFAULT, SCHEDULE_OPTION_DEFAULTS } from "@hush/contracts";
import { describe, expect, it } from "vitest";
import type {
  Bot,
  BotSkill,
  MarketingAutopilot,
  MarketingItem,
  MarketingMeasure,
  Message,
  Page,
  Schedule,
  Session,
  Space,
  Subscription,
  Team,
  User,
} from "./domain.js";
import { marketingBodyHash } from "./marketing-items.js";
import { createMemoryRepos, MemoryCheckViolationError } from "./memory.js";
import { TeamExistsError } from "./repos.js";

const createdAt = new Date("2026-01-01T00:00:00.000Z");

const user: User = { id: "u1", accountHash: "hash-1", createdAt, backupConfirmedAt: null };
const session: Session = {
  tokenHash: "token-hash-1",
  userId: "u1",
  createdAt,
  expiresAt: new Date("2026-01-31T00:00:00.000Z"),
};
const bot: Bot = {
  id: "b1",
  userId: "u1",
  name: "alpha",
  description: "Find useful references.",
  character: "lens",
  createdAt,
};

const schedule: Schedule = {
  id: "s1",
  botId: "b1",
  instruction: "Summarize the news.",
  days: ["mon", "wed", "fri"],
  time: "09:00",
  timeZone: "Europe/London",
  enabled: true,
  nextRunAt: new Date("2026-01-05T09:00:00.000Z"),
  lastRunAt: null,
  lastOutcome: null,
  ...SCHEDULE_OPTION_DEFAULTS,
  createdAt,
  updatedAt: createdAt,
};

const space: Space = { id: "sp1", teamId: "t1", name: "Notes", createdAt, updatedAt: createdAt };

const page: Page = {
  id: "p1",
  teamId: "t1",
  spaceId: "sp1",
  parentId: null,
  title: "Reading list",
  body: "Fake body about Tide tables.",
  position: 0,
  revision: 1,
  updatedBy: "owner",
  createdAt,
  updatedAt: createdAt,
};

const skill: BotSkill = {
  botId: "b1",
  skillId: "researcher",
  enabled: true,
  createdAt,
  updatedAt: createdAt,
};

describe("createMemoryRepos", () => {
  it("returns null for unknown lookups", async () => {
    const repos = createMemoryRepos();
    expect(await repos.users.findById("missing")).toBeNull();
    expect(await repos.users.findByAccountHash("missing")).toBeNull();
    expect(await repos.sessions.findByTokenHash("missing")).toBeNull();
    expect(await repos.bots.listByUserId("missing")).toEqual([]);
    expect(await repos.bots.listAll()).toEqual([]);
  });

  it("stores and finds users by id and account hash", async () => {
    const repos = createMemoryRepos();
    await repos.users.create(user);
    expect(await repos.users.findById("u1")).toEqual(user);
    expect(await repos.users.findByAccountHash("hash-1")).toEqual(user);
  });

  it("deletes sessions idempotently", async () => {
    const repos = createMemoryRepos();
    await repos.sessions.create(session);
    expect(await repos.sessions.findByTokenHash("token-hash-1")).toEqual(session);
    await repos.sessions.delete("token-hash-1");
    expect(await repos.sessions.findByTokenHash("token-hash-1")).toBeNull();
    await expect(repos.sessions.delete("token-hash-1")).resolves.toBeUndefined();
  });

  it("returns copies so callers cannot mutate stored state", async () => {
    const repos = createMemoryRepos();
    await repos.users.create(user);
    await repos.bots.create(bot);

    const foundUser = await repos.users.findById("u1");
    foundUser!.accountHash = "tampered";
    expect((await repos.users.findById("u1"))!.accountHash).toBe("hash-1");

    const [foundBot] = await repos.bots.listByUserId("u1");
    expect(foundBot).toEqual(bot);
    foundBot!.name = "tampered";
    foundBot!.description = "tampered";
    foundBot!.character = "patch";
    expect((await repos.bots.listByUserId("u1"))[0]).toEqual(bot);
    expect(await repos.bots.listAll()).toEqual([bot]);
  });

  it("round-trips a message's recorded inference and leaves it absent when unset", async () => {
    const repos = createMemoryRepos();
    const message = (seq: number, inference?: Message["inference"]): Message => ({
      id: `m${seq}`,
      botId: "b1",
      seq,
      role: "bot",
      blocks: [{ kind: "text", text: "Done." }],
      runId: "r1",
      ...(inference ? { inference } : {}),
      createdAt,
    });
    await repos.messages.append("b1", (seq) => message(seq, "confidential"));
    await repos.messages.append("b1", (seq) => message(seq, "standard"));
    await repos.messages.append("b1", (seq) => message(seq));
    const stored = await repos.messages.listByBot("b1");
    expect(stored.map((entry) => entry.inference)).toEqual(["confidential", "standard", undefined]);
    expect(stored[2]).not.toHaveProperty("inference");
    expect((await repos.messages.findLatestByBot("b1"))?.inference).toBeUndefined();
  });

  it("stores a reply's context tokens with its blocks, and none until it has some", async () => {
    const repos = createMemoryRepos();
    const reply = await repos.messages.append("b1", (seq) => ({
      id: "m1",
      botId: "b1",
      seq,
      role: "bot",
      blocks: [],
      runId: "r1",
      createdAt,
    }));
    await repos.messages.update({ ...reply, blocks: [{ kind: "text", text: "Reading." }] });
    expect((await repos.messages.listByBot("b1"))[0]).not.toHaveProperty("contextTokens");
    await repos.messages.update({ ...reply, contextTokens: 1850 });
    expect((await repos.messages.findLatestByBot("b1"))?.contextTokens).toBe(1850);
    // A later write that doesn't carry a count keeps the last one.
    await repos.messages.update({ ...reply, blocks: [{ kind: "text", text: "Done." }] });
    expect(await repos.messages.listByBot("b1")).toEqual([
      { ...reply, blocks: [{ kind: "text", text: "Done." }], contextTokens: 1850 },
    ]);
  });

  it("keeps stores independent of the caller's objects", async () => {
    const repos = createMemoryRepos();
    const mutable: Bot = { ...bot, id: "b2" };
    await repos.bots.create(mutable);
    mutable.name = "tampered";
    expect((await repos.bots.listByUserId("u1")).map((entry) => entry.name)).toEqual(["alpha"]);
  });

  it("creates a user and its session together", async () => {
    const repos = createMemoryRepos();
    await repos.users.createWithSession(user, session);
    expect(await repos.users.findById("u1")).toEqual(user);
    expect(await repos.sessions.findByTokenHash("token-hash-1")).toEqual(session);
  });

  it("marks the backup confirmed only once", async () => {
    const repos = createMemoryRepos();
    await repos.users.create(user);
    const first = new Date("2026-01-02T00:00:00.000Z");
    await repos.users.markBackupConfirmed("u1", first);
    await repos.users.markBackupConfirmed("u1", new Date("2026-01-03T00:00:00.000Z"));
    expect((await repos.users.findById("u1"))?.backupConfirmedAt).toEqual(first);
    await expect(repos.users.markBackupConfirmed("missing", first)).resolves.toBeUndefined();
    expect(await repos.users.findById("missing")).toBeNull();
  });

  it("touches a session's expiry and ignores unknown sessions", async () => {
    const repos = createMemoryRepos();
    await repos.sessions.create(session);
    const later = new Date("2026-03-01T00:00:00.000Z");
    await repos.sessions.touch("token-hash-1", later);
    expect(await repos.sessions.findByTokenHash("token-hash-1")).toEqual({
      ...session,
      expiresAt: later,
    });
    await repos.sessions.touch("missing", later);
    expect(await repos.sessions.findByTokenHash("missing")).toBeNull();
  });

  it("deletes sessions expiring at or before now and counts them", async () => {
    const repos = createMemoryRepos();
    const at = (hash: string, expiresAt: string): Session => ({
      ...session,
      tokenHash: hash,
      expiresAt: new Date(expiresAt),
    });
    await repos.sessions.create(at("past", "2026-01-09T00:00:00.000Z"));
    await repos.sessions.create(at("now", "2026-01-10T00:00:00.000Z"));
    await repos.sessions.create(at("future", "2026-01-10T00:00:00.001Z"));
    expect(await repos.sessions.deleteExpired(new Date("2026-01-10T00:00:00.000Z"))).toBe(2);
    expect(await repos.sessions.findByTokenHash("past")).toBeNull();
    expect(await repos.sessions.findByTokenHash("now")).toBeNull();
    expect(await repos.sessions.findByTokenHash("future")).not.toBeNull();
    expect(await repos.sessions.deleteExpired(new Date("2026-01-10T00:00:00.000Z"))).toBe(0);
  });

  it("stores one team per owner", async () => {
    const repos = createMemoryRepos();
    const team: Team = { id: "t1", ownerId: "u1", name: "Quiet Harbor", createdAt };
    expect(await repos.teams.findByOwnerId("u1")).toBeNull();
    await repos.teams.create(team);
    expect(await repos.teams.findByOwnerId("u1")).toEqual(team);
    expect(await repos.teams.findById("t1")).toEqual(team);
    await expect(repos.teams.create({ ...team, id: "t2" })).rejects.toBeInstanceOf(TeamExistsError);
    expect(await repos.teams.findById("t2")).toBeNull();
    const found = await repos.teams.findById("t1");
    found!.name = "tampered";
    expect((await repos.teams.findById("t1"))?.name).toBe("Quiet Harbor");
  });

  it("upserts one subscription per team", async () => {
    const repos = createMemoryRepos();
    const subscription: Subscription = {
      teamId: "t1",
      planId: "classified",
      term: "month",
      provider: "local",
      currentPeriodEnd: new Date("2026-01-31T00:00:00.000Z"),
      createdAt,
      updatedAt: createdAt,
    };
    expect(await repos.subscriptions.findByTeamId("t1")).toBeNull();
    await repos.subscriptions.save(subscription);
    expect(await repos.subscriptions.findByTeamId("t1")).toEqual(subscription);
    const replaced = { ...subscription, planId: "top_secret" as const, term: "year" as const };
    await repos.subscriptions.save(replaced);
    expect(await repos.subscriptions.findByTeamId("t1")).toEqual(replaced);
    expect(await repos.subscriptions.findByTeamId("t2")).toBeNull();
  });

  it("round-trips the schedule that fired a message and leaves it absent on sends", async () => {
    const repos = createMemoryRepos();
    const message = (seq: number, scheduleId?: string): Message => ({
      id: `m${seq}`,
      botId: "b1",
      seq,
      role: "user",
      blocks: [{ kind: "text", text: "Summarize the news." }],
      runId: `r${seq}`,
      clientNonce: `n${seq}`,
      ...(scheduleId ? { scheduleId } : {}),
      createdAt,
    });
    await repos.messages.append("b1", (seq) => message(seq, "s1"));
    await repos.messages.append("b1", (seq) => message(seq));
    const stored = await repos.messages.listByBot("b1");
    expect(stored.map((entry) => entry.scheduleId)).toEqual(["s1", undefined]);
    expect(stored[1]).not.toHaveProperty("scheduleId");
    expect((await repos.messages.findByClientNonce("b1", "n1"))?.scheduleId).toBe("s1");
  });

  it("round-trips schedules within their bot and returns copies", async () => {
    const repos = createMemoryRepos();
    const input: Schedule = { ...schedule, days: [...schedule.days] };
    await repos.schedules.create(input);
    input.days.push("sun");
    expect(await repos.schedules.findById("b1", "s1")).toEqual(schedule);
    expect(await repos.schedules.findById("b2", "s1")).toBeNull();
    expect(await repos.schedules.findById("b1", "missing")).toBeNull();

    const found = await repos.schedules.findById("b1", "s1");
    found!.days.push("sun");
    found!.instruction = "tampered";
    const [listed] = await repos.schedules.listByBot("b1");
    listed!.days.pop();
    expect(await repos.schedules.findById("b1", "s1")).toEqual(schedule);
  });

  it("lists a bot's schedules by creation, then id", async () => {
    const repos = createMemoryRepos();
    const later = new Date(createdAt.getTime() + 1_000);
    await repos.schedules.create({ ...schedule, id: "s3", createdAt: later });
    await repos.schedules.create({ ...schedule, id: "s2" });
    await repos.schedules.create({ ...schedule, id: "s1" });
    await repos.schedules.create({ ...schedule, id: "s-other", botId: "b2" });
    const listed = await repos.schedules.listByBot("b1");
    expect(listed.map((entry) => entry.id)).toEqual(["s1", "s2", "s3"]);
    expect(await repos.schedules.listByBot("b3")).toEqual([]);
  });

  it("updates and deletes a schedule only through its own bot", async () => {
    const repos = createMemoryRepos();
    await repos.schedules.create(schedule);
    const edited: Schedule = {
      ...schedule,
      instruction: "Plan the week.",
      days: ["sat"],
      enabled: false,
      nextRunAt: null,
      useComputer: false,
      freshStart: true,
      effort: "high",
      updatedAt: new Date(createdAt.getTime() + 1_000),
    };
    await repos.schedules.update({ ...edited, botId: "b2" });
    expect(await repos.schedules.findById("b1", "s1")).toEqual(schedule);
    await repos.schedules.update(edited);
    expect(await repos.schedules.findById("b1", "s1")).toEqual(edited);

    await repos.schedules.delete("b2", "s1");
    expect(await repos.schedules.findById("b1", "s1")).not.toBeNull();
    await repos.schedules.delete("b1", "s1");
    await expect(repos.schedules.delete("b1", "s1")).resolves.toBeUndefined();
    // Updating a deleted schedule never brings it back.
    await repos.schedules.update(edited);
    expect(await repos.schedules.findById("b1", "s1")).toBeNull();
  });

  it("lists due enabled schedules by next run, then id, up to the limit", async () => {
    const repos = createMemoryRepos();
    const now = new Date("2026-01-05T09:00:00.000Z");
    const at = (ms: number) => new Date(now.getTime() + ms);
    await repos.schedules.create({ ...schedule, id: "s-c", nextRunAt: now });
    await repos.schedules.create({ ...schedule, id: "s-a", nextRunAt: now });
    await repos.schedules.create({ ...schedule, id: "s-b", nextRunAt: at(-1_000) });
    await repos.schedules.create({ ...schedule, id: "s-future", nextRunAt: at(1) });
    await repos.schedules.create({
      ...schedule,
      id: "s-off",
      enabled: false,
      nextRunAt: at(-5_000),
    });
    await repos.schedules.create({ ...schedule, id: "s-unset", nextRunAt: null });
    const ids = (list: Schedule[]) => list.map((entry) => entry.id);
    expect(ids(await repos.schedules.listDue(now, 10))).toEqual(["s-b", "s-a", "s-c"]);
    expect(ids(await repos.schedules.listDue(now, 2))).toEqual(["s-b", "s-a"]);
    expect(await repos.schedules.listDue(at(-2_000), 10)).toEqual([]);
  });

  it("claims an occurrence once, only while enabled and still due then", async () => {
    const repos = createMemoryRepos();
    const dueAt = schedule.nextRunAt!;
    await repos.schedules.create(schedule);
    await repos.schedules.create({ ...schedule, id: "s-off", enabled: false });
    const patch = {
      nextRunAt: new Date("2026-01-07T09:00:00.000Z"),
      lastRunAt: dueAt,
      lastOutcome: null,
      updatedAt: dueAt,
    };
    expect(await repos.schedules.claim("s1", dueAt, patch)).toBe(true);
    expect(await repos.schedules.claim("s1", dueAt, patch)).toBe(false);
    expect(await repos.schedules.claim("s-off", dueAt, patch)).toBe(false);
    expect(await repos.schedules.claim("missing", dueAt, patch)).toBe(false);
    expect(await repos.schedules.findById("b1", "s1")).toEqual({ ...schedule, ...patch });

    const recordedAt = new Date("2026-01-05T09:00:01.000Z");
    await repos.schedules.setOutcome("s1", "ran", recordedAt);
    await repos.schedules.setOutcome("missing", "busy", recordedAt);
    expect(await repos.schedules.findById("b1", "s1")).toEqual({
      ...schedule,
      ...patch,
      lastOutcome: "ran",
      updatedAt: recordedAt,
    });
    expect(await repos.schedules.findById("b1", "missing")).toBeNull();
  });
  it("round-trips spaces within their workspace and returns copies", async () => {
    const repos = createMemoryRepos();
    const input: Space = { ...space };
    await repos.spaces.create(input);
    input.name = "tampered";
    expect(await repos.spaces.findById("t1", "sp1")).toEqual(space);
    expect(await repos.spaces.findById("t2", "sp1")).toBeNull();
    expect(await repos.spaces.findById("t1", "missing")).toBeNull();
    const [listed] = await repos.spaces.listByTeamId("t1");
    listed!.name = "tampered";
    expect(await repos.spaces.findById("t1", "sp1")).toEqual(space);
  });

  it("lists a workspace's spaces by creation, then id", async () => {
    const repos = createMemoryRepos();
    const later = new Date(createdAt.getTime() + 1_000);
    await repos.spaces.create({ ...space, id: "sp3", createdAt: later });
    await repos.spaces.create({ ...space, id: "sp2" });
    await repos.spaces.create({ ...space, id: "sp1" });
    await repos.spaces.create({ ...space, id: "sp-other", teamId: "t2" });
    const listed = await repos.spaces.listByTeamId("t1");
    expect(listed.map((entry) => entry.id)).toEqual(["sp1", "sp2", "sp3"]);
    expect(await repos.spaces.listByTeamId("t3")).toEqual([]);
  });

  it("renames and deletes a space only through its own workspace, its pages with it", async () => {
    const repos = createMemoryRepos();
    await repos.spaces.create(space);
    await repos.spaces.create({ ...space, id: "sp2" });
    await repos.pages.create(page);
    await repos.pages.create({ ...page, id: "p2", parentId: "p1" });
    await repos.pages.create({ ...page, id: "p3", spaceId: "sp2" });
    const renamed: Space = { ...space, name: "Work", updatedAt: new Date(createdAt.getTime() + 1) };
    await repos.spaces.update({ ...renamed, teamId: "t2" });
    expect(await repos.spaces.findById("t1", "sp1")).toEqual(space);
    await repos.spaces.update(renamed);
    expect(await repos.spaces.findById("t1", "sp1")).toEqual(renamed);

    await repos.spaces.delete("t2", "sp1");
    expect(await repos.pages.countBySpace("t1", "sp1")).toBe(2);
    await repos.spaces.delete("t1", "sp1");
    await expect(repos.spaces.delete("t1", "sp1")).resolves.toBeUndefined();
    expect(await repos.spaces.findById("t1", "sp1")).toBeNull();
    expect(await repos.pages.findById("t1", "p1")).toBeNull();
    expect(await repos.pages.findById("t1", "p2")).toBeNull();
    expect(await repos.pages.findById("t1", "p3")).not.toBeNull();
    // Updating a deleted space never brings it back.
    await repos.spaces.update(renamed);
    expect(await repos.spaces.findById("t1", "sp1")).toBeNull();
  });

  it("lists a space's pages root first, then by parent, position and id", async () => {
    const repos = createMemoryRepos();
    await repos.pages.create({ ...page, id: "p-child-b", parentId: "p-root-a", position: 0 });
    await repos.pages.create({ ...page, id: "p-root-b", position: 1 });
    await repos.pages.create({ ...page, id: "p-child-a", parentId: "p-root-a", position: 1 });
    await repos.pages.create({ ...page, id: "p-root-a", position: 0 });
    await repos.pages.create({ ...page, id: "p-root-c", position: 1 });
    await repos.pages.create({ ...page, id: "p-other-space", spaceId: "sp2" });
    await repos.pages.create({ ...page, id: "p-other-workspace", teamId: "t2" });
    const listed = await repos.pages.listBySpace("t1", "sp1");
    expect(listed.map((entry) => entry.id)).toEqual([
      "p-root-a",
      "p-root-b",
      "p-root-c",
      "p-child-b",
      "p-child-a",
    ]);
    expect(await repos.pages.countBySpace("t1", "sp1")).toBe(5);
    expect(await repos.pages.countBySpace("t2", "sp1")).toBe(1);
    expect(await repos.pages.listBySpace("t2", "sp2")).toEqual([]);
    expect(await repos.pages.findById("t2", "p-root-a")).toBeNull();
    listed[0]!.title = "tampered";
    expect((await repos.pages.findById("t1", "p-root-a"))?.title).toBe("Reading list");
  });

  it("searches a workspace's page titles and bodies ignoring case, newest first", async () => {
    const repos = createMemoryRepos();
    const at = (ms: number) => new Date(createdAt.getTime() + ms);
    await repos.pages.create({
      ...page,
      id: "p-title",
      title: "TIDE times",
      body: "",
      updatedAt: at(1),
    });
    await repos.pages.create({ ...page, id: "p-body", updatedAt: at(3) });
    await repos.pages.create({ ...page, id: "p-tie", updatedAt: at(3) });
    await repos.pages.create({ ...page, id: "p-miss", title: "Other", body: "Nothing." });
    await repos.pages.create({ ...page, id: "p-other-workspace", teamId: "t2", updatedAt: at(9) });
    const ids = (list: Page[]) => list.map((entry) => entry.id);
    expect(ids(await repos.pages.searchByTeamId("t1", "tide", 10))).toEqual([
      "p-body",
      "p-tie",
      "p-title",
    ]);
    expect(ids(await repos.pages.searchByTeamId("t1", "tide", 2))).toEqual(["p-body", "p-tie"]);
    expect(await repos.pages.searchByTeamId("t1", "absent", 10)).toEqual([]);
  });

  it("updates a page only at the expected revision and through its own workspace", async () => {
    const repos = createMemoryRepos();
    await repos.pages.create(page);
    const edited: Page = { ...page, body: "Edited.", revision: 2, updatedBy: "bot" };
    expect(await repos.pages.update(edited, 2)).toBe(false);
    expect(await repos.pages.update({ ...edited, teamId: "t2" }, 1)).toBe(false);
    expect(await repos.pages.update({ ...edited, id: "missing" }, 1)).toBe(false);
    expect(await repos.pages.findById("t1", "p1")).toEqual(page);
    expect(await repos.pages.update(edited, 1)).toBe(true);
    expect(await repos.pages.update(edited, 1)).toBe(false);
    expect(await repos.pages.findById("t1", "p1")).toEqual(edited);
  });

  it("deletes only the workspace's pages among the given ids", async () => {
    const repos = createMemoryRepos();
    await repos.pages.create(page);
    await repos.pages.create({ ...page, id: "p2" });
    await repos.pages.create({ ...page, id: "p3" });
    await repos.pages.create({ ...page, id: "p-other", teamId: "t2" });
    await repos.pages.deleteMany("t1", ["p1", "p3", "p-other", "missing"]);
    await repos.pages.deleteMany("t1", []);
    expect((await repos.pages.listBySpace("t1", "sp1")).map((entry) => entry.id)).toEqual(["p2"]);
    expect(await repos.pages.findById("t2", "p-other")).not.toBeNull();
  });

  it("round-trips a bot's skills and returns copies", async () => {
    const repos = createMemoryRepos();
    const input: BotSkill = { ...skill };
    await repos.skills.upsert(input);
    input.enabled = false;
    expect(await repos.skills.find("b1", "researcher")).toEqual(skill);
    expect(await repos.skills.find("b2", "researcher")).toBeNull();
    expect(await repos.skills.find("b1", "note_keeper")).toBeNull();
    const [listed] = await repos.skills.listByBot("b1");
    listed!.enabled = false;
    expect(await repos.skills.find("b1", "researcher")).toEqual(skill);
  });

  it("lists a bot's skills by when they were added, then id", async () => {
    const repos = createMemoryRepos();
    const later = new Date(createdAt.getTime() + 1_000);
    await repos.skills.upsert({ ...skill, skillId: "bug_triage", createdAt: later });
    await repos.skills.upsert({ ...skill, skillId: "researcher" });
    await repos.skills.upsert({ ...skill, skillId: "note_keeper" });
    await repos.skills.upsert({ ...skill, botId: "b2", skillId: "paid_media" });
    const listed = await repos.skills.listByBot("b1");
    expect(listed.map((entry) => entry.skillId)).toEqual([
      "note_keeper",
      "researcher",
      "bug_triage",
    ]);
    expect(await repos.skills.listByBot("b3")).toEqual([]);
  });

  it("upserts a skill keeping when it was added, and updates only one the bot has", async () => {
    const repos = createMemoryRepos();
    const later = new Date(createdAt.getTime() + 1_000);
    const off: BotSkill = { ...skill, enabled: false, createdAt: later, updatedAt: later };
    await repos.skills.update(off);
    expect(await repos.skills.find("b1", "researcher")).toBeNull();
    await repos.skills.upsert(skill);
    await repos.skills.upsert(off);
    expect(await repos.skills.find("b1", "researcher")).toEqual({
      ...skill,
      enabled: false,
      updatedAt: later,
    });
    await repos.skills.update({ ...off, enabled: true, createdAt: new Date(0) });
    expect(await repos.skills.find("b1", "researcher")).toEqual({ ...skill, updatedAt: later });
    await repos.skills.update({ ...off, botId: "b2" });
    expect(await repos.skills.find("b2", "researcher")).toBeNull();
  });

  it("deletes a skill only from its own bot, idempotently", async () => {
    const repos = createMemoryRepos();
    await repos.skills.upsert(skill);
    await repos.skills.upsert({ ...skill, botId: "b2" });
    await repos.skills.delete("b1", "researcher");
    await expect(repos.skills.delete("b1", "researcher")).resolves.toBeUndefined();
    await repos.skills.delete("b1", "note_keeper");
    expect(await repos.skills.find("b1", "researcher")).toBeNull();
    expect(await repos.skills.find("b2", "researcher")).not.toBeNull();
  });
});

describe("createMemoryRepos — run metering", () => {
  it("counts a bot's runs created since an instant, any status", async () => {
    const repos = createMemoryRepos();
    const since = new Date("2026-01-02T00:00:00.000Z");
    await repos.runs.create({ id: "r1", botId: "b1", status: "done", createdAt: since });
    await repos.runs.create({
      id: "r2",
      botId: "b1",
      status: "failed",
      createdAt: new Date("2026-01-02T05:00:00.000Z"),
    });
    await repos.runs.create({ id: "r3", botId: "b1", status: "done", createdAt });
    await repos.runs.create({ id: "r4", botId: "b2", status: "done", createdAt: since });
    expect(await repos.runs.countByBotSince("b1", since)).toBe(2);
    expect(await repos.runs.countByBotSince("b1", new Date("2026-01-03T00:00:00.000Z"))).toBe(0);
    expect(await repos.runs.countByBotSince("missing", since)).toBe(0);
  });
});

describe("createMemoryRepos — growth loop", () => {
  const plan: WeeklyPlan = {
    weekOf: "2026-10-12",
    cadence: { x: 14, linkedin: 3 },
    topics: ["Setup at Example Co in five minutes"],
    experiment: {
      channel: "x",
      change: "Open each post with a question",
      startsOn: "2026-10-12",
      endsOn: "2026-10-18",
      baseline: 0.026,
    },
  };
  const review: WeeklyReview = {
    weekOf: "2026-10-05",
    channels: [
      {
        channel: "x",
        out: 12,
        removed: 0,
        measured: 9,
        impressions: 4210,
        engagedRate: 0.029,
        visits: 31,
      },
      { channel: "linkedin", out: 3, removed: 0 },
    ],
    learned: "Questions drew more replies than links.",
  };
  const settings = (over: Partial<MarketingAutopilot> = {}): MarketingAutopilot => ({
    botId: "b1",
    pausedAt: null,
    quietFrom: QUIET_FROM_DEFAULT,
    quietTo: QUIET_TO_DEFAULT,
    discloseAi: false,
    version: 0,
    createdAt,
    updatedAt: createdAt,
    ...over,
  });
  const fix: MarketingItemFix = {
    kind: "title",
    before: "Example Co",
    after: "Example Co: invoices in one minute",
    why: "The title names no benefit.",
  };
  const item = (over: Partial<MarketingItem> = {}): MarketingItem => {
    const body = over.body ?? "Fictional fix for https://example.com/pricing.";
    return {
      id: "item-1",
      botId: "b1",
      kind: "fix",
      channel: "site",
      status: "proposed",
      path: "handoff",
      title: "Pricing title",
      body,
      bodyHash: marketingBodyHash(body),
      checks: [],
      metrics: [],
      version: 1,
      createdAt,
      updatedAt: createdAt,
      ...over,
    };
  };
  const measure = (day: string, over: Partial<MarketingMeasure> = {}): MarketingMeasure => ({
    botId: "b1",
    day,
    clicks: 12,
    impressions: 340,
    sessions: 40,
    ...over,
  });

  it("stores a weekly plan and review on the autopilot row, as copies", async () => {
    const repos = createMemoryRepos();
    const saved = await repos.marketingAutopilot.save(settings({ plan, review }), null);
    expect(saved).toEqual(settings({ plan, review, version: 1 }));
    expect(await repos.marketingAutopilot.find("b1")).toEqual(saved);
    // Neither what save returned nor what a read returned reaches the store.
    saved.plan?.topics.push("Changed");
    const found = await repos.marketingAutopilot.find("b1");
    if (found?.review) found.review.learned = "Changed";
    expect(await repos.marketingAutopilot.find("b1")).toEqual(
      settings({ plan, review, version: 1 }),
    );
    // A settings write spreads the row it read, so the plan and review stay.
    const paused = await repos.marketingAutopilot.save(
      { ...settings({ plan, review }), pausedAt: createdAt },
      1,
    );
    expect(paused).toMatchObject({ plan, review, pausedAt: createdAt, version: 2 });
    // Every field is written as given: a row without them clears both.
    const cleared = await repos.marketingAutopilot.save(settings(), 2);
    expect(cleared).toEqual(settings({ version: 3 }));
    expect(cleared).not.toHaveProperty("plan");
    expect(cleared).not.toHaveProperty("review");
  });

  it("reads an invalid stored plan or review as absent and the rest of the row as stored", async () => {
    const repos = createMemoryRepos();
    const badPlan = { ...plan, topics: [] } as WeeklyPlan;
    const badReview = { ...review, weekOf: "5 Oct" } as WeeklyReview;
    await repos.marketingAutopilot.save(
      settings({ plan: badPlan, review, discloseAi: true }),
      null,
    );
    const withoutPlan = await repos.marketingAutopilot.find("b1");
    expect(withoutPlan).toEqual(settings({ review, discloseAi: true, version: 1 }));
    expect(withoutPlan).not.toHaveProperty("plan");
    const saved = await repos.marketingAutopilot.save(
      settings({ plan, review: badReview, discloseAi: true }),
      1,
    );
    expect(saved).toEqual(settings({ plan, discloseAi: true, version: 2 }));
    expect(await repos.marketingAutopilot.find("b1")).toEqual(saved);
  });

  it("round-trips a fix row's change and reads an invalid one as absent", async () => {
    const repos = createMemoryRepos();
    await repos.marketingItems.create(item({ fix }));
    expect((await repos.marketingItems.findById("item-1"))?.fix).toEqual(fix);
    const [listed] = await repos.marketingItems.listByBot("b1");
    expect(listed?.fix).toEqual(fix);
    // A copy: changing what a read returned never reaches the store.
    if (listed?.fix) listed.fix.after = "Changed";
    const stored = await repos.marketingItems.findById("item-1");
    expect(stored?.fix).toEqual(fix);
    // An update stores a new change; an invalid one reads absent and the item still reads.
    const updated = await repos.marketingItems.update({
      ...stored!,
      fix: { kind: "meta", before: "None", after: "Invoices for Example Co in one minute." },
    });
    expect(updated.fix).toEqual({
      kind: "meta",
      before: "None",
      after: "Invoices for Example Co in one minute.",
    });
    const bad = { ...fix, kind: "bogus" } as unknown as MarketingItemFix;
    const broken = await repos.marketingItems.update({ ...updated, fix: bad });
    expect(broken).not.toHaveProperty("fix");
    expect(await repos.marketingItems.findById("item-1")).toEqual(broken);
    expect(broken).toMatchObject({ id: "item-1", kind: "fix", version: 3 });
    // A row without one has none.
    await repos.marketingItems.create(item({ id: "item-2" }));
    expect(await repos.marketingItems.findById("item-2")).not.toHaveProperty("fix");
  });

  it("upserts one row per bot and day and lists them newest day first", async () => {
    const repos = createMemoryRepos();
    await repos.marketingMeasures.upsert(measure("2026-10-10"));
    await repos.marketingMeasures.upsert(measure("2026-10-12"));
    await repos.marketingMeasures.upsert(measure("2026-10-11"));
    await repos.marketingMeasures.upsert(measure("2026-10-12", { botId: "b2", clicks: 1 }));
    // The same day again replaces its counts.
    await repos.marketingMeasures.upsert(measure("2026-10-11", { clicks: 0, sessions: 41 }));
    expect(await repos.marketingMeasures.list("b1", 10)).toEqual([
      measure("2026-10-12"),
      measure("2026-10-11", { clicks: 0, sessions: 41 }),
      measure("2026-10-10"),
    ]);
    expect(await repos.marketingMeasures.list("b1", 2)).toEqual([
      measure("2026-10-12"),
      measure("2026-10-11", { clicks: 0, sessions: 41 }),
    ]);
    expect(await repos.marketingMeasures.list("b2", 10)).toEqual([
      measure("2026-10-12", { botId: "b2", clicks: 1 }),
    ]);
    expect(await repos.marketingMeasures.list("missing", 10)).toEqual([]);
    // Copies: a caller's change never reaches the store.
    const [newest] = await repos.marketingMeasures.list("b1", 1);
    if (newest) newest.clicks = 999;
    expect((await repos.marketingMeasures.list("b1", 1))[0]?.clicks).toBe(12);
  });

  it("prunes a bot's days before the given day and keeps that day and other bots'", async () => {
    const repos = createMemoryRepos();
    for (const day of ["2026-06-13", "2026-06-14", "2026-06-15", "2026-10-12"]) {
      await repos.marketingMeasures.upsert(measure(day));
    }
    await repos.marketingMeasures.upsert(measure("2026-06-13", { botId: "b2" }));
    expect(await repos.marketingMeasures.prune("b1", "2026-06-14")).toBe(1);
    expect((await repos.marketingMeasures.list("b1", 10)).map((row) => row.day)).toEqual([
      "2026-10-12",
      "2026-06-15",
      "2026-06-14",
    ]);
    expect(await repos.marketingMeasures.prune("b1", "2026-06-14")).toBe(0);
    expect(await repos.marketingMeasures.list("b2", 10)).toHaveLength(1);
  });

  it("refuses what the database refuses: a malformed day, a negative, fractional or too large count", async () => {
    const repos = createMemoryRepos();
    for (const [bad, check] of [
      [measure("12 Oct"), "MarketingMeasure_day_check"],
      [measure("2026-10-12T00:00"), "MarketingMeasure_day_check"],
      [measure("2026-10-12", { clicks: -1 }), "MarketingMeasure_counts_check"],
      [measure("2026-10-12", { impressions: 1.5 }), "MarketingMeasure_counts_check"],
      [measure("2026-10-12", { sessions: Number.NaN }), "MarketingMeasure_counts_check"],
      // Past the INTEGER column's range, which PostgreSQL refuses too.
      [measure("2026-10-12", { sessions: 2_147_483_648 }), "MarketingMeasure_counts_check"],
    ] as const) {
      const refused = repos.marketingMeasures.upsert(bad);
      await expect(refused).rejects.toThrow(MemoryCheckViolationError);
      await expect(refused).rejects.toMatchObject({ check });
    }
    expect(await repos.marketingMeasures.list("b1", 10)).toEqual([]);
  });

  it("keeps a figure nobody read as null, never 0 (R20)", async () => {
    const repos = createMemoryRepos();
    // Search Console alone: no sessions were read.
    const searchOnly = measure("2026-10-12", { sessions: null });
    await repos.marketingMeasures.upsert(searchOnly);
    expect(await repos.marketingMeasures.list("b1", 1)).toEqual([searchOnly]);
  });
});
