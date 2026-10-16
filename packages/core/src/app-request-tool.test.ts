import type { AppRequestBlock, StreamFrame } from "@hush/contracts";
import { describe, expect, it, vi } from "vitest";
import type { AgentRunRequest, AgentRuntime, AgentToolResult } from "./agent.js";
import { appRequestTask } from "./app-answer.js";
import { appRequestToolDefs, normalizeAppRequest } from "./app-request-tool.js";
import { pauseAutopilot } from "./autopilot-service.js";
import { enqueueUserMessage, sendMessage } from "./chat.js";
import type { Computer, ComputerProvider } from "./computer.js";
import { createComputerBoots } from "./computer-boot.js";
import { createComputerControl } from "./computer-control.js";
import {
  beginComputerSignIn,
  finishComputerSignIn,
  SIGN_IN_RELEASE_IDLE_MS,
  sweepComputerSignIns,
} from "./computer-signin.js";
import type { Schedule } from "./domain.js";
import { createBotEvents } from "./events.js";
import { createRunExecutor } from "./executor.js";
import { createLiveRuns } from "./live-runs.js";
import { createBotLocks } from "./locks.js";
import { createMemoryRepos } from "./memory.js";
import { createBot, createBotSession } from "./services.js";
import { seedEntitlement } from "./test-support.js";

const now = () => new Date("2026-10-11T00:00:00.000Z");
const requestInput = { appId: "linkedin" as const, reason: "Check the destination for this draft" };
const requestBlock: AppRequestBlock = { kind: "app", id: "pending-app", ...requestInput };
const resultsCard = {
  type: "results",
  period: "Week one",
  source: "Owner supplied",
  metrics: [{ label: "Visits", value: "12" }],
  learning: "Uncertain",
  nextExperiment: "Test one title",
};

async function fixture(runtime: AgentRuntime, available = true, clock: () => Date = now) {
  const repos = createMemoryRepos();
  const locks = createBotLocks();
  const events = createBotEvents(repos.events, repos.bots);
  const liveRuns = createLiveRuns();
  const deps = { repos, locks, events, liveRuns, now: clock };
  await seedEntitlement(repos, "owner");
  const bot = await createBot(deps, { userId: "owner", name: "CMO", templateId: "cmo" });
  const control = createComputerControl({ events, idleReturnMs: 0 });
  const computer: Computer = {
    status: async () => "running",
    ensureRunning: vi.fn(async () => {}),
    stop: async () => {},
    exec: vi.fn(async () => ({ exitCode: 0, stdout: "", stderr: "" })),
    observe: vi.fn(async () => ({
      base64: "aGVsbG8=",
      mediaType: "image/png" as const,
      width: 800,
      height: 500,
      screen: { width: 800, height: 500 },
    })),
    act: vi.fn(async () => {}),
    stream: async () => ({ contentType: "image/png", body: new ReadableStream() }),
    readFile: vi.fn(async () => ""),
    writeFile: vi.fn(async () => {}),
    listFiles: vi.fn(async () => []),
  };
  const provider: ComputerProvider = { kind: "fake", computer: () => computer };
  const executor = createRunExecutor({
    ...deps,
    runtime,
    computers: available ? provider : null,
    localComputers: null,
    control,
    boots: createComputerBoots({ events, control }),
  });
  const frames: StreamFrame[] = [];
  events.subscribeAccount("owner", (frame) => frames.push(frame));
  return { ...deps, deps, bot, control, computer, executor, frames };
}

describe("contextual request_app runtime lifecycle", () => {
  it("offers a terminal tool and rejects model identity/response/URL/credential injection", () => {
    expect(appRequestToolDefs({ enabled: false })).toEqual([]);
    expect(appRequestToolDefs({ enabled: true })[0]).toMatchObject({
      name: "request_app",
      endsTurn: true,
    });
    expect(normalizeAppRequest(requestInput)).toEqual({ ok: true, request: requestInput });
    for (const change of [
      { response: { action: "continue" } },
      { url: "https://example.test/" },
      { id: "fixture-private-value" },
      { token: "fixture-private-value" },
    ]) {
      const result = normalizeAppRequest({ ...requestInput, ...change });
      expect(result.ok).toBe(false);
      expect(JSON.stringify(result)).not.toContain("fixture-private-value");
    }
  });

  it("persists/streams one request and refuses all following interactions, writes and prose", async () => {
    const results: AgentToolResult[] = [];
    let reachedProse = false;
    const runtime: AgentRuntime = {
      inference: "standard",
      async *run(request) {
        expect(request.tools.find((tool) => tool.name === "request_app")?.endsTurn).toBe(true);
        expect(request.system).toContain("shared by all this owner's bots");
        yield { type: "tool.called", name: "request_app", callId: "app-call" };
        results.push(await request.executeTool("request_app", requestInput));
        results.push(await request.executeTool("space_create", { name: "Unauthorized" }));
        results.push(
          await request.executeTool("ask", {
            question: "Another?",
            options: [{ label: "Yes" }, { label: "No" }],
          }),
        );
        results.push(
          await request.executeTool("present_marketing", {
            intro: "Here are the results.",
            card: resultsCard,
          }),
        );
        yield {
          type: "tool.completed",
          name: "request_app",
          callId: "app-call",
          outcome: "ok",
          durationMs: 1,
        };
        reachedProse = true;
        yield { type: "done", text: "Misleading connected claim" };
      },
    };
    const f = await fixture(runtime);
    const { runId } = await sendMessage(f.deps, {
      userId: "owner",
      botId: f.bot.id,
      text: "Review destination",
      clientNonce: "request",
    });
    f.executor.start(runId, { appRequests: true, questions: true, marketingCards: true });
    await f.executor.wait(runId);
    expect(results.map((result) => result.isError ?? false)).toEqual([false, true, true, true]);
    expect(reachedProse).toBe(false);
    const reply = (await f.repos.messages.listByBot(f.bot.id)).at(-1)!;
    expect(reply.blocks).toEqual([
      expect.objectContaining({ kind: "tool", name: "request_app", status: "complete" }),
      { kind: "app", id: expect.any(String), ...requestInput },
    ]);
    expect(JSON.stringify(reply)).not.toContain("Misleading");
    expect(
      f.frames.filter(
        (frame) =>
          frame.kind === "live" &&
          frame.event.type === "block.updated" &&
          frame.event.block.kind === "app",
      ),
    ).toHaveLength(1);
    // The request waits on its owner: the run says so, and so does its terminal event.
    expect(await f.repos.runs.findById(runId)).toMatchObject({
      status: "done",
      outcome: "awaiting_input",
      reason: "app_request",
    });
    expect((await f.repos.events.listSince(f.bot.id, 0)).at(-1)).toMatchObject({
      type: "run.completed",
      runId,
      outcome: "awaiting_input",
      reason: "app_request",
    });
    expect(f.computer.ensureRunning).not.toHaveBeenCalled();
  });

  it("still hands sign-ins and human checks to an owner who auto-approves", async () => {
    const requests: AgentRunRequest[] = [];
    const results: AgentToolResult[] = [];
    const runtime: AgentRuntime = {
      inference: "standard",
      async *run(request) {
        requests.push(request);
        yield { type: "tool.called", name: "request_app", callId: "app-call" };
        results.push(await request.executeTool("request_app", requestInput));
        yield {
          type: "tool.completed",
          name: "request_app",
          callId: "app-call",
          outcome: "ok",
          durationMs: 1,
        };
        yield { type: "done", text: "Signed in, carrying on." };
      },
    };
    const f = await fixture(runtime);
    const { runId } = await sendMessage(f.deps, {
      userId: "owner",
      botId: f.bot.id,
      text: "Post the launch thread",
      clientNonce: "auto-approve",
    });
    f.executor.start(runId, {
      appRequests: true,
      questions: true,
      marketingCards: true,
      autoApprove: true,
    });
    await f.executor.wait(runId);

    const names = requests[0]?.tools.map((tool) => tool.name) ?? [];
    expect(names).toEqual(expect.arrayContaining(["request_app", "ask_owner"]));
    expect(names).not.toContain("ask");
    expect(names).not.toContain("present_marketing");
    expect(requests[0]?.system).toContain(
      "Still call ask_owner for human checks, and call request_app for app sign-ins.",
    );
    expect(requests[0]?.system).toContain(
      "never invent a connection, accept a custom URL through request_app, or request credentials through an ordinary takeover",
    );
    expect(requests[0]?.system).toContain(
      "Never publish, send, accept, book or pay without your owner's explicit instruction.",
    );
    expect(results.map((result) => result.isError ?? false)).toEqual([false]);
    const reply = (await f.repos.messages.listByBot(f.bot.id)).at(-1)!;
    expect(reply.blocks.at(-1)).toEqual({ kind: "app", id: expect.any(String), ...requestInput });
    expect(JSON.stringify(reply)).not.toContain("carrying on");
    expect((await f.repos.runs.findById(runId))?.status).toBe("done");
  });

  it("is unavailable to old clients, scheduled runs, subtasks and unconfigured computers", async () => {
    const requests: AgentRunRequest[] = [];
    const results: AgentToolResult[] = [];
    const runtime: AgentRuntime = {
      inference: "standard",
      async *run(request) {
        requests.push(request);
        results.push(await request.executeTool("request_app", requestInput));
        yield { type: "done", text: "Continue from supplied facts." };
      },
    };
    const f = await fixture(runtime);
    const run = async (bot = f.bot, appRequests = true, scheduled = false) => {
      const sent = await enqueueUserMessage(f.deps, {
        bot,
        text: "Review",
        clientNonce: `gated-${requests.length}`,
        ...(scheduled ? { scheduleId: "schedule" } : {}),
      });
      f.executor.start(sent.runId, { appRequests });
      await f.executor.wait(sent.runId);
    };
    await run(f.bot, false);
    await run(await createBot(f.deps, { userId: "owner", name: "Ordinary" }), true, true);
    await run(
      await createBotSession(f.deps, { userId: "owner", botId: f.bot.id, task: "Research" }),
    );
    const offline = await fixture(runtime, false);
    const sent = await sendMessage(offline.deps, {
      userId: "owner",
      botId: offline.bot.id,
      text: "Review",
      clientNonce: "offline",
    });
    offline.executor.start(sent.runId, { appRequests: true });
    await offline.executor.wait(sent.runId);
    expect(results.map((result) => result.isError)).toEqual([true, true, true, true]);
    expect(
      requests.every((request) => !request.tools.some((tool) => tool.name === "request_app")),
    ).toBe(true);
  });

  it("blocks every computer tool across owner bots while unrelated work still runs", async () => {
    const results: AgentToolResult[] = [];
    const runtime: AgentRuntime = {
      inference: "standard",
      async *run(request) {
        for (const [name, input] of [
          ["shell", { command: "pwd" }],
          ["read_file", { path: "notes.txt" }],
          ["write_file", { path: "notes.txt", content: "text" }],
          ["list_files", {}],
          ["computer_observe", {}],
          ["computer_observe", { target: "local" }],
          ["computer_act", { actions: [{ type: "click", x: 1, y: 1 }] }],
          ["ask_owner", { reason: "Check access" }],
        ] as const) {
          results.push(await request.executeTool(name, input));
        }
        results.push(await request.executeTool("skill_read", { skillId: "product_marketing" }));
        yield { type: "done", text: "The outline can continue without computer access." };
      },
    };
    const f = await fixture(runtime);
    const other = await createBot(f.deps, { userId: "owner", name: "Other" });
    await beginComputerSignIn(
      { ...f.deps, control: f.control },
      {
        userId: "owner",
        botId: other.id,
        appId: "linkedin",
      },
    );
    const sent = await sendMessage(f.deps, {
      userId: "owner",
      botId: f.bot.id,
      text: "Prepare",
      clientNonce: "protected",
    });
    f.executor.start(sent.runId, { appRequests: true });
    await f.executor.wait(sent.runId);
    expect(
      results
        .slice(0, 8)
        .every((result) => result.isError && JSON.stringify(result).includes("Private sign-in")),
    ).toBe(true);
    expect(results[8]?.isError).not.toBe(true);
    for (const operation of [
      f.computer.ensureRunning,
      f.computer.exec,
      f.computer.observe,
      f.computer.act,
      f.computer.readFile,
      f.computer.writeFile,
      f.computer.listFiles,
    ]) {
      expect(operation).not.toHaveBeenCalled();
    }
    expect((await f.repos.runs.findById(sent.runId))?.status).toBe("done");
  });

  it("requires fresh observation after another process begins and finishes a private hold", async () => {
    const results: AgentToolResult[] = [];
    let f: Awaited<ReturnType<typeof fixture>>;
    const runtime: AgentRuntime = {
      inference: "standard",
      async *run(request) {
        results.push(await request.executeTool("computer_observe", {}));
        const otherProcess = {
          ...f.deps,
          control: createComputerControl({ events: createBotEvents(f.repos.events, f.repos.bots) }),
        };
        const hold = await beginComputerSignIn(otherProcess, {
          userId: "owner",
          botId: f.bot.id,
          appId: "linkedin",
        });
        await finishComputerSignIn(otherProcess, {
          userId: "owner",
          botId: f.bot.id,
          signInId: hold.id,
        });
        expect(f.control.snapshot(f.bot.id)).toEqual({ holder: "bot", request: null });
        results.push(
          await request.executeTool("computer_act", { actions: [{ type: "click", x: 1, y: 1 }] }),
        );
        results.push(await request.executeTool("computer_observe", {}));
        results.push(
          await request.executeTool("computer_act", { actions: [{ type: "click", x: 1, y: 1 }] }),
        );
        yield { type: "done", text: "Checked access." };
      },
    };
    f = await fixture(runtime);
    const sent = await sendMessage(f.deps, {
      userId: "owner",
      botId: f.bot.id,
      text: "Check",
      clientNonce: "across-processes",
    });
    f.executor.start(sent.runId);
    await f.executor.wait(sent.runId);
    expect(results.map((result) => result.isError ?? false)).toEqual([false, true, false, false]);
    expect(f.computer.act).toHaveBeenCalledTimes(1);
  });

  it("a Continue receipt replays as a no-op after an idle release", async () => {
    const results: AgentToolResult[] = [];
    const runtime: AgentRuntime = {
      inference: "standard",
      async *run(request) {
        results.push(await request.executeTool("computer_observe", {}));
        yield { type: "done", text: "Carrying on." };
      },
    };
    const clock = { ms: now().getTime() };
    const f = await fixture(runtime, true, () => new Date(clock.ms));
    const signInDeps = { ...f.deps, control: f.control };
    await f.repos.messages.append(f.bot.id, (seq) => ({
      id: "app-proposal",
      botId: f.bot.id,
      seq,
      role: "bot",
      blocks: [requestBlock],
      createdAt: now(),
    }));
    const hold = await beginComputerSignIn(signInDeps, {
      userId: "owner",
      botId: f.bot.id,
      appId: "linkedin",
      requestBlockId: requestBlock.id,
    });
    const sent = await sendMessage(f.deps, {
      userId: "owner",
      botId: f.bot.id,
      text: "Continue",
      clientNonce: "owner-continue",
      appAnswer: { blockId: requestBlock.id, action: "continue" },
    });
    // The owner walked away before the run started; the hold ended on its own.
    clock.ms += SIGN_IN_RELEASE_IDLE_MS + 60_000;
    expect(await sweepComputerSignIns(signInDeps)).toEqual({ reminded: 0, released: 1 });
    const ended = { holder: "bot", request: null, notice: "sign-in-ended" };
    expect(f.control.snapshot(f.bot.id)).toEqual(ended);
    f.executor.start(sent.runId, { appRequests: true });
    await f.executor.wait(sent.runId);
    expect((await f.repos.runs.findById(sent.runId))?.status).toBe("done");
    expect(results.map((result) => result.isError ?? false)).toEqual([false]);
    expect(f.computer.observe).toHaveBeenCalledTimes(1);
    expect(
      await finishComputerSignIn(signInDeps, {
        userId: "owner",
        botId: f.bot.id,
        signInId: hold.id,
        requestBlockId: requestBlock.id,
      }),
    ).toBe(false);
    expect(await f.repos.computerSignIns.findByUserId("owner")).toBeNull();
    expect(f.control.snapshot(f.bot.id)).toEqual(ended);
  });

  it("persists a scheduled CMO app request and skips a duplicate queued occurrence", async () => {
    let calls = 0;
    const runtime: AgentRuntime = {
      inference: "standard",
      async *run(request) {
        calls += 1;
        expect(request.tools.some((tool) => tool.name === "request_app")).toBe(true);
        yield { type: "tool.called", name: "request_app", callId: "scheduled-app" };
        expect((await request.executeTool("request_app", requestInput)).isError).not.toBe(true);
        yield {
          type: "tool.completed",
          name: "request_app",
          callId: "scheduled-app",
          outcome: "ok",
          durationMs: 1,
        };
      },
    };
    const f = await fixture(runtime);
    await f.repos.schedules.create({
      id: "scheduled-research",
      botId: f.bot.id,
      instruction: "Research one public discussion",
      days: ["mon"],
      time: "09:00",
      timeZone: "UTC",
      enabled: true,
      nextRunAt: null,
      lastRunAt: null,
      lastOutcome: null,
      useComputer: true,
      freshStart: true,
      effort: "low",
      createdAt: now(),
      updatedAt: now(),
    });
    const send = async (nonce: string) => {
      const sent = await enqueueUserMessage(f.deps, {
        bot: f.bot,
        text: "Research one public discussion",
        clientNonce: nonce,
        scheduleId: "scheduled-research",
      });
      f.executor.start(sent.runId);
      await f.executor.wait(sent.runId);
      return sent.runId;
    };
    const first = await send("scheduled-1");
    const card = (await f.repos.messages.listByBot(f.bot.id))
      .at(-1)
      ?.blocks.find((block) => block.kind === "app");
    expect(card).toMatchObject({
      kind: "app",
      task: { scheduleId: "scheduled-research", runId: first, fingerprint: expect.any(String) },
    });
    expect((await f.repos.schedules.findById(f.bot.id, "scheduled-research"))?.lastOutcome).toBe(
      "needs_owner",
    );
    const next = await send("scheduled-2");
    expect(calls).toBe(1);
    expect((await f.repos.runs.findById(next))?.status).toBe("done");
    // Silent: the wait is recorded on the reply and the schedule, not spoken.
    expect((await f.repos.messages.listByBot(f.bot.id)).at(-1)).toMatchObject({
      runId: next,
      outcome: "waiting_app",
    });
    expect((await f.repos.schedules.findById(f.bot.id, "scheduled-research"))?.lastOutcome).toBe(
      "waiting_app",
    );
    expect(f.computer.ensureRunning).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    "Continue ends the exact hold even with a full slot or paused work (%s)",
    async (paused) => {
      let calls = 0;
      const f = await fixture({
        inference: "standard",
        async *run(request) {
          calls += 1;
          expect(request.prompt).toContain("Research a useful post");
          yield { type: "done", text: "Continued exact task." };
        },
      });
      const schedule: Schedule = {
        id: "social",
        botId: f.bot.id,
        instruction: "Research a useful post",
        slot: "social",
        days: ["mon"],
        time: "09:00",
        timeZone: "UTC",
        enabled: true,
        nextRunAt: null,
        lastRunAt: null,
        lastOutcome: null,
        useComputer: true,
        freshStart: true,
        effort: "low",
        createdAt: now(),
        updatedAt: now(),
      };
      await f.repos.schedules.create(schedule);
      // No Social skills are enabled: the ordinary no-due shortcut would skip.
      for (const skill of await f.repos.skills.listByBot(f.bot.id)) {
        if (skill.skillId === "x" || skill.skillId === "linkedin")
          await f.repos.skills.update({ ...skill, enabled: false });
      }
      await f.repos.messages.append(f.bot.id, (seq) => ({
        id: "source",
        botId: f.bot.id,
        seq,
        role: "user",
        blocks: [{ kind: "text", text: schedule.instruction }],
        runId: "source-run",
        scheduleId: schedule.id,
        createdAt: now(),
      }));
      const card: AppRequestBlock = {
        ...requestBlock,
        task: appRequestTask(schedule, "source-run"),
      };
      await f.repos.messages.append(f.bot.id, (seq) => ({
        id: "request",
        botId: f.bot.id,
        seq,
        role: "bot",
        blocks: [card],
        runId: "source-run",
        createdAt: now(),
      }));
      await beginComputerSignIn(
        { ...f.deps, control: f.control },
        { userId: "owner", botId: f.bot.id, appId: "linkedin", requestBlockId: card.id },
      );
      if (paused) await pauseAutopilot(f.deps, { userId: "owner", botId: f.bot.id, work: "all" });
      const sent = await sendMessage(f.deps, {
        userId: "owner",
        botId: f.bot.id,
        text: "",
        clientNonce: "resumed",
        appAnswer: { blockId: card.id, action: "continue" },
      });
      f.executor.start(sent.runId);
      await f.executor.wait(sent.runId);
      expect(await f.repos.computerSignIns.findByUserId("owner")).toBeNull();
      expect(calls).toBe(paused ? 0 : 1);
      expect((await f.repos.runs.findById(sent.runId))?.status).toBe("done");
    },
  );

  it("does not bind an in-flight app request to a newly edited scheduled task", async () => {
    let f: Awaited<ReturnType<typeof fixture>>;
    const results: AgentToolResult[] = [];
    const runtime: AgentRuntime = {
      inference: "standard",
      async *run(request) {
        const current = (await f.repos.schedules.findById(f.bot.id, "edited"))!;
        await f.repos.schedules.update({ ...current, instruction: "A different task" });
        results.push(await request.executeTool("request_app", requestInput));
        yield { type: "done", text: "Task changed." };
      },
    };
    f = await fixture(runtime);
    await f.repos.schedules.create({
      id: "edited",
      botId: f.bot.id,
      instruction: "Original task",
      days: ["mon"],
      time: "09:00",
      timeZone: "UTC",
      enabled: true,
      nextRunAt: null,
      lastRunAt: null,
      lastOutcome: null,
      useComputer: true,
      freshStart: true,
      effort: "low",
      createdAt: now(),
      updatedAt: now(),
    });
    const sent = await enqueueUserMessage(f.deps, {
      bot: f.bot,
      text: "Original task",
      clientNonce: "edited",
      scheduleId: "edited",
    });
    f.executor.start(sent.runId);
    await f.executor.wait(sent.runId);
    expect(results[0]?.isError).toBe(true);
    expect(
      (await f.repos.messages.listByBot(f.bot.id))
        .flatMap((message) => message.blocks)
        .some((block) => block.kind === "app"),
    ).toBe(false);
  });

  it.each(["ask", "present_marketing"])(
    "refuses an app request after %s claimed the reply",
    async (first) => {
      const results: AgentToolResult[] = [];
      const runtime: AgentRuntime = {
        inference: "standard",
        async *run(request) {
          results.push(
            await request.executeTool(
              first,
              first === "ask"
                ? { question: "Next?", options: [{ label: "Plan" }, { label: "Draft" }] }
                : { intro: "Here are the results.", card: resultsCard },
            ),
          );
          results.push(await request.executeTool("request_app", requestInput));
          yield { type: "done", text: "Do not append" };
        },
      };
      const f = await fixture(runtime);
      const sent = await sendMessage(f.deps, {
        userId: "owner",
        botId: f.bot.id,
        text: "Review",
        clientNonce: first,
      });
      f.executor.start(sent.runId, { appRequests: true, marketingCards: true, questions: true });
      await f.executor.wait(sent.runId);
      expect(results.map((result) => result.isError ?? false)).toEqual([false, true]);
      expect(
        (await f.repos.messages.listByBot(f.bot.id))
          .at(-1)
          ?.blocks.some((block) => block.kind === "app"),
      ).toBe(false);
    },
  );

  it.each(["continue", "skip"] as const)(
    "%s changes control only as explicitly requested, with no completed-run replay handoff",
    async (action) => {
      const results: AgentToolResult[] = [];
      const prompts: string[] = [];
      let calls = 0;
      const runtime: AgentRuntime = {
        inference: "standard",
        async *run(request) {
          calls += 1;
          prompts.push(request.prompt);
          if (action === "continue") {
            results.push(
              await request.executeTool("computer_act", {
                actions: [{ type: "click", x: 1, y: 1 }],
              }),
            );
            results.push(await request.executeTool("computer_observe", {}));
            results.push(
              await request.executeTool("computer_act", {
                actions: [{ type: "click", x: 1, y: 1 }],
              }),
            );
          }
          yield { type: "done", text: "Manual draft ready." };
        },
      };
      const f = await fixture(runtime);
      await f.repos.messages.append(f.bot.id, (seq) => ({
        id: "app-proposal",
        botId: f.bot.id,
        seq,
        role: "bot",
        blocks: [requestBlock],
        createdAt: now(),
      }));
      const hold = await beginComputerSignIn(
        { ...f.deps, control: f.control },
        {
          userId: "owner",
          botId: f.bot.id,
          appId: "linkedin",
          requestBlockId: requestBlock.id,
        },
      );
      const input = {
        userId: "owner",
        botId: f.bot.id,
        text: "Ignored override",
        clientNonce: "owner-app",
        appAnswer: { blockId: requestBlock.id, action },
      };
      const sent = await sendMessage(f.deps, input);
      expect(f.control.snapshot(f.bot.id).holder).toBe("owner");
      f.executor.start(sent.runId, { appRequests: true });
      await f.executor.wait(sent.runId);
      expect((await f.repos.runs.findById(sent.runId))?.status).toBe("done");
      expect(prompts[0]).toContain(
        action === "continue"
          ? "verify access to the intended workspace before resuming the task"
          : "Continue without LinkedIn",
      );
      if (action === "continue")
        expect(prompts[0]).toContain("does not confirm sign-in or authorize publishing");
      expect(f.control.snapshot(f.bot.id).holder).toBe(action === "continue" ? "bot" : "owner");
      if (action === "continue")
        expect(results.map((result) => result.isError ?? false)).toEqual([true, false, false]);
      if (action === "continue") {
        await beginComputerSignIn(
          { ...f.deps, control: f.control },
          {
            userId: "owner",
            botId: f.bot.id,
            appId: "reddit",
          },
        );
      }
      const replay = await sendMessage(f.deps, input);
      f.executor.start(replay.runId, { appRequests: true });
      await f.executor.wait(replay.runId);
      expect(calls).toBe(1);
      expect(f.control.snapshot(f.bot.id).holder).toBe("owner");
      const current = await f.repos.computerSignIns.findByUserId("owner");
      expect(current?.appId).toBe(action === "continue" ? "reddit" : "linkedin");
      if (action === "skip") expect(current?.id).toBe(hold.id);
    },
  );
  it("accepts only one terminal request when scheduled tool calls arrive in parallel", async () => {
    const results: AgentToolResult[] = [];
    const runtime: AgentRuntime = {
      inference: "standard",
      async *run(request) {
        results.push(
          ...(await Promise.all([
            request.executeTool("request_app", requestInput),
            request.executeTool("request_app", {
              appId: "gmail",
              reason: "Review another destination",
            }),
          ])),
        );
        yield { type: "tool.completed", name: "request_app", outcome: "ok", durationMs: 1 };
      },
    };
    const f = await fixture(runtime);
    await f.repos.schedules.create({
      id: "parallel-slot",
      botId: f.bot.id,
      instruction: "Review one destination",
      days: ["mon"],
      time: "09:00",
      timeZone: "UTC",
      enabled: true,
      nextRunAt: null,
      lastRunAt: null,
      lastOutcome: null,
      useComputer: true,
      freshStart: true,
      effort: "low",
      createdAt: now(),
      updatedAt: now(),
    });
    const sent = await enqueueUserMessage(f.deps, {
      bot: f.bot,
      text: "Review one destination",
      clientNonce: "parallel-request",
      scheduleId: "parallel-slot",
    });
    f.executor.start(sent.runId);
    await f.executor.wait(sent.runId);
    expect(results.filter((result) => !result.isError)).toHaveLength(1);
    expect(results.filter((result) => result.isError)).toHaveLength(1);
    const cards = (await f.repos.messages.listByBot(f.bot.id)).flatMap((message) =>
      message.blocks.filter((block) => block.kind === "app"),
    );
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ task: { scheduleId: "parallel-slot", runId: sent.runId } });
    expect(
      f.frames.filter(
        (frame) =>
          frame.kind === "live" &&
          frame.event.type === "block.updated" &&
          frame.event.block.kind === "app",
      ),
    ).toHaveLength(1);
  });
});
