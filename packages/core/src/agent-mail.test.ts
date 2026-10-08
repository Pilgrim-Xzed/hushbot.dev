import { describe, expect, it, vi } from "vitest";
import type { AgentMailProvider } from "./agent-mail.js";
import {
  assignAgentMailbox,
  createAgentMailbox,
  getAgentMailbox,
  getAgentMailThread,
  listAgentMailboxes,
  listAgentMailThreads,
} from "./agent-mail.js";
import { createMemoryRepos } from "./memory.js";

async function setup() {
  const repos = createMemoryRepos();
  const mailbox = { id: "a".repeat(64), address: "helper@example.test" };
  const foreign = { id: "b".repeat(64), address: "other@example.test" };
  const mailboxes = new Map([
    ["owner", mailbox],
    ["stranger", foreign],
  ]);
  const mailProvider: AgentMailProvider = {
    get: vi.fn(async (scope) => {
      const own = mailboxes.get(scope.workspaceId);
      return own && own.id === scope.mailboxId ? own : null;
    }),
    list: vi.fn(async (scope) => [mailboxes.get(scope.workspaceId)!]),
    create: vi.fn(async (scope) => mailboxes.get(scope.workspaceId)!),
    threads: vi.fn(async () => ({ threads: [] })),
    thread: vi.fn(async () => ({ messages: [] })),
  };
  return { repos, mailProvider, mailbox, foreign };
}

describe("workspace mail services", () => {
  it("works without bots and reports the optional provider honestly", async () => {
    const { repos } = await setup();
    const deps = { repos, mailProvider: null };
    expect(await getAgentMailbox(deps, "owner")).toEqual({ available: false, mailbox: null });
    await expect(createAgentMailbox(deps, "owner")).rejects.toThrow("not configured");
    expect(await repos.bots.listAll()).toEqual([]);
  });

  it("uses one workspace binding for every mailbox action", async () => {
    const deps = await setup();
    await createAgentMailbox(deps, "owner");
    await getAgentMailbox(deps, "owner");
    await listAgentMailboxes(deps, "owner");
    await createAgentMailbox(deps, "owner");
    await assignAgentMailbox(deps, "owner", deps.mailbox.id);
    await listAgentMailThreads(deps, "owner", "cursor");
    await getAgentMailThread(deps, "owner", "thread", "cursor");
    const scope = { workspaceId: "owner", mailboxId: deps.mailbox.id };
    expect(deps.mailProvider.get).toHaveBeenCalledWith(scope);
    expect(deps.mailProvider.list).toHaveBeenCalledWith(scope);
    expect(deps.mailProvider.create).toHaveBeenCalledExactlyOnceWith({ workspaceId: "owner" });
    expect(deps.mailProvider.threads).toHaveBeenCalledWith(scope, "cursor");
    expect(deps.mailProvider.thread).toHaveBeenCalledWith(scope, "thread", "cursor");
    expect(await deps.repos.agentMailBindings.findByWorkspace("owner")).toEqual({
      workspaceId: "owner",
      mailboxId: deps.mailbox.id,
    });
  });

  it("never exposes another workspace's binding or accepts its inbox handle", async () => {
    const deps = await setup();
    await createAgentMailbox(deps, "owner");
    expect(await getAgentMailbox(deps, "stranger")).toEqual({ available: true, mailbox: null });
    await expect(listAgentMailThreads(deps, "stranger")).rejects.toThrow("Mailbox not found");
    await expect(getAgentMailThread(deps, "stranger", "known-thread")).rejects.toThrow(
      "Mailbox not found",
    );
    await expect(assignAgentMailbox(deps, "owner", deps.foreign.id)).rejects.toThrow(
      "Mailbox not found",
    );
    expect(deps.mailProvider.threads).not.toHaveBeenCalled();
    expect(deps.mailProvider.thread).not.toHaveBeenCalled();
    expect(await deps.repos.agentMailBindings.findByWorkspace("owner")).toMatchObject({
      mailboxId: deps.mailbox.id,
    });
  });

  it("derives the active inbox locally and leaves other provider inboxes available", async () => {
    const deps = await setup();
    const second = { id: "c".repeat(64), address: "second@example.test" };
    vi.mocked(deps.mailProvider.list).mockResolvedValue([
      Object.assign({ ...deps.mailbox }, { active: true }),
      second,
    ]);
    expect(await listAgentMailboxes(deps, "owner")).toEqual({
      inboxes: [
        { ...deps.mailbox, active: false },
        { ...second, active: false },
      ],
    });
    await assignAgentMailbox(deps, "owner", second.id);
    expect(await listAgentMailboxes(deps, "owner")).toEqual({
      inboxes: [
        { ...deps.mailbox, active: false },
        { ...second, active: true },
      ],
    });
    await assignAgentMailbox(deps, "owner", deps.mailbox.id);
    expect(await listAgentMailboxes(deps, "owner")).toEqual({
      inboxes: [
        { ...deps.mailbox, active: true },
        { ...second, active: false },
      ],
    });
  });

  it("allows one winner for competing workspace inbox selections across instances", async () => {
    const deps = await setup();
    const second = { id: "c".repeat(64), address: "second@example.test" };
    vi.mocked(deps.mailProvider.list).mockResolvedValue([deps.mailbox, second]);
    const results = await Promise.allSettled([
      assignAgentMailbox(deps, "owner", deps.mailbox.id),
      assignAgentMailbox({ ...deps }, "owner", second.id),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(await deps.repos.agentMailBindings.findByWorkspace("owner")).toMatchObject({
      mailboxId: deps.mailbox.id,
    });
  });

  it("recovers concurrent idempotent creates without duplicating the workspace binding", async () => {
    const deps = await setup();
    expect(
      await Promise.all([
        createAgentMailbox(deps, "owner"),
        createAgentMailbox({ ...deps }, "owner"),
      ]),
    ).toEqual([{ mailbox: deps.mailbox }, { mailbox: deps.mailbox }]);
    expect(await deps.repos.agentMailBindings.findByWorkspace("owner")).toEqual({
      workspaceId: "owner",
      mailboxId: deps.mailbox.id,
    });
    expect(await deps.repos.agentMailBindings.findByWorkspace("stranger")).toBeNull();
  });

  it("rejects provider replies that disagree with the stored mailbox handle", async () => {
    const deps = await setup();
    await createAgentMailbox(deps, "owner");
    vi.mocked(deps.mailProvider.get).mockResolvedValue(deps.foreign);
    await expect(getAgentMailbox(deps, "owner")).rejects.toThrow("Mail service unavailable");
    await expect(createAgentMailbox(deps, "owner")).rejects.toThrow("Mail service unavailable");
  });
});
