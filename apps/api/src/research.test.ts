import { randomUUID } from "node:crypto";
import type { appContract, Message, StreamFrame, WorkflowBlock } from "@hush/contracts";
import {
  INTRO_QUESTION_BLOCK_ID,
  WORKFLOW_BRIEF_PHASE,
  WORKFLOW_SITE_PHASE,
  workflowSummary,
} from "@hush/contracts";
import type { AgentRunRequest, AgentRuntime, Repos, SafeFetch } from "@hush/core";
import {
  createMemoryRepos,
  productResearchPrompt,
  RESEARCH_PAGES_HEADING,
  RESEARCH_UNREAD_NOTE,
} from "@hush/core";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { ContractRouterClient } from "@orpc/contract";
import { describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import { resolveJobQueue } from "./runtime.js";

type AppClient = ContractRouterClient<typeof appContract>;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const ORIGIN = "https://example.com";
const SITE = `${ORIGIN}/`;
/** The deterministic nonce the web sends when the introduction's field is answered. */
const INTRO_NONCE = `cmo-site:${INTRO_QUESTION_BLOCK_ID}`;
const LONG_TITLE = `Pricing · ${"p".repeat(100)}`;
/** Words that live only in the site's pages: never in a message, an event or a frame. */
const PAGE_WORDS = [
  "nine dollars",
  "Team plans",
  "First post",
  "never stored",
  "<html",
  "plan=team",
];

const sitePage = (title: string, body: string, links: readonly string[] = []) =>
  `<html><head><title>${title}</title><script>var secret = "never stored";</script></head><body><h1>${title}</h1><p>${body}</p>${links
    .map((href) => `<a href="${href}">${href}</a>`)
    .join("")}</body></html>`;
const sitemap = (urls: readonly string[]) =>
  `<urlset>${urls.map((url) => `<url><loc>${url}</loc></url>`).join("")}</urlset>`;

interface FakeRoute {
  status?: number;
  text?: string;
  contentType?: string;
  /** Throws instead of answering, as a network failure would. */
  error?: Error;
  /** Answers only once this resolves: a page still in flight. */
  hold?: Promise<void>;
}

/** A SafeFetch over canned pages keyed by exact URL; anything else is a 404. Records every URL asked. */
function createFakeFetch(
  routes: Record<string, FakeRoute | string>,
): SafeFetch & { urls: string[] } {
  const urls: string[] = [];
  return {
    urls,
    async fetchText(url, options) {
      urls.push(url);
      const route = routes[url];
      const entry =
        route === undefined ? { status: 404 } : typeof route === "string" ? { text: route } : route;
      if (entry.hold) await entry.hold;
      if (entry.error) throw entry.error;
      const text = entry.text ?? "";
      return {
        status: entry.status ?? 200,
        finalUrl: url,
        text: text.slice(0, options.maxBytes),
        contentType: entry.contentType ?? "text/html; charset=utf-8",
      };
    },
  };
}

function siteRoutes(): Record<string, FakeRoute | string> {
  return {
    [SITE]: sitePage("Home", "Plans from nine dollars.", ["/about", "/blog/one"]),
    [`${ORIGIN}/sitemap.xml`]: {
      text: sitemap([`${ORIGIN}/pricing?plan=team`, `${ORIGIN}/docs`, `${ORIGIN}/logo.png`]),
      contentType: "application/xml",
    },
    [`${ORIGIN}/pricing`]: sitePage(LONG_TITLE, "Team plans."),
    [`${ORIGIN}/about`]: sitePage("About", "A small team."),
    [`${ORIGIN}/docs`]: { status: 404, text: "" },
    [`${ORIGIN}/blog/one`]: sitePage("One", "First post."),
  };
}

/**
 * Records every request, then checks the Space once and finishes; `hold`
 * keeps the first turn waiting after the site was read, so the in-flight
 * reply can be looked at.
 */
function createResearchRuntime(requests: AgentRunRequest[], hold?: Promise<void>): AgentRuntime {
  return {
    inference: "standard",
    async *run(request) {
      requests.push(request);
      if (requests.length === 1 && hold) await hold;
      yield { type: "text", delta: "Reading. " };
      yield { type: "step.finished" };
      yield { type: "tool.called", name: "spaces_list", callId: "c1" };
      const result = await request.executeTool("spaces_list", {});
      yield {
        type: "tool.completed",
        name: "spaces_list",
        callId: "c1",
        outcome: result.isError ? "error" : "ok",
        durationMs: 1,
      };
      yield { type: "text", delta: "Brief drafted." };
      yield { type: "step.finished" };
      yield { type: "done", text: "Brief drafted." };
    },
  };
}

/** A clock that never moves: every duration the executor measures is 0. */
const FIXED_NOW = new Date("2026-10-12T09:00:00.000Z");

async function setup(
  options: {
    fetch?: SafeFetch | null;
    runtime?: AgentRuntime | null;
    /** A restart: the same storage, session and bot, so nothing is created again. */
    resume?: { repos: Repos; cookie: string | undefined; botId: string };
  } = {},
) {
  const repos: Repos = options.resume?.repos ?? createMemoryRepos();
  const requests: AgentRunRequest[] = [];
  const app = createApp({
    repos,
    runtime: options.runtime === undefined ? createResearchRuntime(requests) : options.runtime,
    model: "scripted",
    fetch: options.fetch ?? null,
    now: () => new Date(FIXED_NOW),
    scheduleTickMs: 0,
    computerIdleMs: 0,
    secureCookies: false,
  });
  let cookie: string | undefined = options.resume?.cookie;
  const client: AppClient = createORPCClient(
    new RPCLink({
      url: "http://hush.test/rpc",
      fetch: async (input, init) => {
        const request = new Request(input, init);
        if (cookie) request.headers.set("cookie", cookie);
        const response = await app.request(request);
        const changed = response.headers.getSetCookie().at(-1);
        if (changed) cookie = changed.split(";", 1)[0];
        return response;
      },
    }),
  );
  let bot: { id: string };
  if (options.resume) {
    bot = { id: options.resume.botId };
  } else {
    await client.auth.onboard();
    await client.auth.confirmBackup();
    await client.teams.create({ name: "Fictional workspace" });
    await client.billing.subscribe({ planId: "top_secret", term: "month" });
    bot = (await client.bots.create({ name: "CMO", templateId: "cmo", clientNonce: "cmo" })).bot;
  }
  /** Waits until the bot's chat holds `count` messages and no run is live. */
  const settled = async (count: number) => {
    for (let attempt = 0; attempt < 5000; attempt += 1) {
      const { messages, run } = await client.chat.get({ botId: bot.id });
      if (messages.length >= count && run?.status !== "queued" && run?.status !== "running") {
        return messages;
      }
      await sleep(1);
    }
    throw new Error("The run did not settle");
  };
  /**
   * Follows the account stream from the bot's first event until its run
   * settles; `onOpen` fires once the stream is connected and hears live frames.
   */
  const frames = async (onOpen: () => void = () => {}): Promise<StreamFrame[]> => {
    const controller = new AbortController();
    const collected: StreamFrame[] = [];
    try {
      const stream = await client.events.subscribe(
        { cursors: { [bot.id]: 0 } },
        { signal: controller.signal },
      );
      for await (const frame of stream) {
        if (frame.kind === "connected") onOpen();
        if (frame.kind === "heartbeat") continue;
        collected.push(frame);
        if (
          frame.kind === "event" &&
          (frame.event.type === "run.completed" ||
            frame.event.type === "run.failed" ||
            frame.event.type === "run.cancelled")
        )
          break;
      }
    } finally {
      controller.abort();
    }
    return collected;
  };
  /** The in-flight reply as the chat hands it out, once `ready` says so; null when the run is over. */
  const liveReply = async (ready: (message: Message) => boolean): Promise<Message | null> => {
    for (let attempt = 0; attempt < 5000; attempt += 1) {
      const { live, run } = await client.chat.get({ botId: bot.id });
      if (live?.message && ready(live.message)) return live.message;
      if (run?.status !== "queued" && run?.status !== "running") return null;
      await sleep(1);
    }
    throw new Error("The reply never got there");
  };
  return { repos, client, bot, requests, settled, frames, liveReply, cookie: () => cookie };
}

/** The introduction's field answered with the site: what the web sends. */
function siteInput(botId: string, site: string, text = site) {
  return {
    botId,
    text,
    site,
    clientNonce: INTRO_NONCE,
    answering: { blockId: INTRO_QUESTION_BLOCK_ID, selected: [] },
    questions: true,
    marketingCards: true,
    appRequests: true,
  };
}

const workflowOf = (message: Message | null | undefined): WorkflowBlock | undefined =>
  message?.blocks[0]?.kind === "workflow" ? message.blocks[0] : undefined;

/** What a refused call rejected with, for inspection. */
const failure = (call: Promise<unknown>): Promise<unknown> =>
  call.then(
    () => {
      throw new Error("expected a refusal");
    },
    (error: unknown) => error,
  );

describe("chat.send with a site", () => {
  it("stores the address, reads the site before the model, and keeps the pages off the wire", async () => {
    const requests: AgentRunRequest[] = [];
    let release = (): void => {};
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fetch = createFakeFetch(siteRoutes());
    const { client, bot, repos, settled, frames, liveReply } = await setup({
      fetch,
      runtime: createResearchRuntime(requests, hold),
    });
    // The owner pasted a tracking link; the client cleaned it into `text`.
    const sent = await client.chat.send(siteInput(bot.id, `${SITE}?utm_source=newsletter`, SITE));

    // The site was read before the model's turn: the in-flight reply opens
    // on the workflow block, its Site phase settled, its Brief phase open.
    const live = await liveReply(
      (message) =>
        workflowOf(message)?.phases.some((phase) => phase.id === WORKFLOW_BRIEF_PHASE.id) === true,
    );
    const sitePhase = {
      ...WORKFLOW_SITE_PHASE,
      status: "done",
      durationMs: 0,
      steps: [
        {
          id: "sitemap",
          label: "Sitemap",
          detail: "3 pages listed",
          status: "done",
          durationMs: 0,
        },
        { id: "page-1", label: "/", detail: "Home", status: "done", durationMs: 0 },
        {
          id: "page-2",
          label: "/pricing",
          detail: `Pricing - ${"p".repeat(69)}…`,
          status: "done",
          durationMs: 0,
        },
        { id: "page-3", label: "/about", detail: "About", status: "done", durationMs: 0 },
        { id: "page-4", label: "/docs", status: "error", durationMs: 0 },
        { id: "page-5", label: "/blog/one", detail: "One", status: "done", durationMs: 0 },
      ],
    };
    expect(workflowOf(live)).toEqual({
      kind: "workflow",
      id: expect.any(String),
      title: "example.com",
      status: "running",
      phases: [sitePhase, { ...WORKFLOW_BRIEF_PHASE, status: "running", steps: [] }],
    });
    expect(workflowSummary(workflowOf(live) as WorkflowBlock)).toBe("Reading example.com…");
    // The query never reached the site; the picked pages were read by their path.
    expect(fetch.urls).toEqual([
      `${ORIGIN}/sitemap.xml`,
      SITE,
      `${ORIGIN}/pricing`,
      `${ORIGIN}/about`,
      `${ORIGIN}/docs`,
      `${ORIGIN}/blog/one`,
    ]);
    expect(requests).toHaveLength(1);

    // Listening before the model's turn resumes, so every live frame is heard.
    const streaming = frames(release);
    const streamed = await streaming;
    const messages = await settled(3);
    expect(streamed.at(-1)).toMatchObject({
      kind: "event",
      event: { type: "run.completed", runId: sent.runId },
    });

    // The introduction's question is answered; the owner's message is the
    // address alone, in its canonical form; the reply opens on the workflow.
    expect(messages[0]?.blocks.at(-1)).toMatchObject({
      kind: "question",
      id: INTRO_QUESTION_BLOCK_ID,
      answer: { selected: [] },
    });
    expect(messages[1]).toMatchObject({
      role: "user",
      runId: sent.runId,
      blocks: [{ kind: "site", id: "site", url: SITE }],
    });
    const reply = messages[2];
    expect(reply).toMatchObject({ role: "bot", runId: sent.runId });
    const workflow = workflowOf(reply);
    expect(workflow).toEqual({
      kind: "workflow",
      id: expect.any(String),
      title: "example.com",
      status: "done",
      durationMs: 0,
      phases: [
        sitePhase,
        {
          ...WORKFLOW_BRIEF_PHASE,
          status: "done",
          durationMs: 0,
          steps: [{ id: "tool-1", label: "Listing spaces", status: "done", durationMs: 1 }],
        },
      ],
    });
    expect(workflowSummary(workflow as WorkflowBlock)).toBe("Read example.com · 4 pages · 0.0s");
    // The tool blocks and the prose follow as in any reply.
    expect(reply?.blocks.slice(1)).toMatchObject([
      { kind: "text", text: "Reading." },
      { kind: "tool", name: "spaces_list", status: "complete", durationMs: 1 },
      { kind: "text", text: "Brief drafted." },
    ]);

    // The model's prompt: the instruction, then the pages as sections.
    const [request] = requests;
    expect(request?.prompt.startsWith(productResearchPrompt(SITE))).toBe(true);
    expect(request?.prompt).toContain(
      "\n\n## Site pages\n\n### / — Home\nHome\nPlans from nine dollars.",
    );
    expect(request?.prompt).toContain(`### /pricing — Pricing - ${"p".repeat(69)}…\nPricing`);
    expect(request?.prompt).toContain("### /blog/one — One\nOne\nFirst post.");
    expect(request?.prompt).not.toContain("never stored");
    expect(request?.prompt).not.toContain("/docs");
    // Nothing stored, announced or streamed carries page text, the tracking
    // query or the instruction: the transcript holds the address only.
    const durable = JSON.stringify([
      messages,
      await repos.events.listSince(bot.id, 0),
      streamed,
      live,
    ]);
    for (const word of [...PAGE_WORDS, "utm_source", "Research my product website"]) {
      expect(durable).not.toContain(word);
    }
    // Live, the workflow block came first and was settled last.
    const liveWorkflows = streamed.flatMap((frame) =>
      frame.kind === "live" &&
      frame.event.type === "block.updated" &&
      frame.event.block.kind === "workflow"
        ? [frame.event.block]
        : [],
    );
    expect(liveWorkflows.at(-1)).toEqual(workflow);

    // A later turn reads the site message as the instruction, never the pages.
    await client.chat.send({ botId: bot.id, text: "What next?", clientNonce: "next" });
    await settled(5);
    expect(requests[1]?.prompt).toBe("What next?");
    expect(requests[1]?.history).toContainEqual({
      role: "user",
      text: productResearchPrompt(SITE),
    });
    for (const word of PAGE_WORDS) expect(JSON.stringify(requests[1]?.history)).not.toContain(word);
  });

  it("refuses an address that is not a public website without repeating it, storing nothing", async () => {
    const { client, bot, repos, requests } = await setup({ fetch: createFakeFetch(siteRoutes()) });
    // Refused on the wire: a local name, an address, a credential, and the names the
    // bot's URL policy never fetches (Tor, the home network's zone), which the shared
    // check refuses too, so the server's own refusal stays a backstop.
    const refused = [
      "http://localhost/admin",
      "https://10.0.0.8/",
      "https://user:secret@example.com/",
      "https://hidden.onion/",
      "https://router.home.arpa/",
    ];
    for (const site of refused) {
      const error = await failure(client.chat.send(siteInput(bot.id, site)));
      expect(error).toMatchObject({ code: "BAD_REQUEST", status: 400 });
      expect(JSON.stringify(error)).not.toContain(site);
      expect(JSON.stringify(error)).not.toContain("secret");
    }
    expect(
      await failure(client.chat.send(siteInput(bot.id, "https://hidden.onion/"))),
    ).toMatchObject({
      data: { issues: [{ path: ["site"], message: "Use a public website address." }] },
    });
    // The words must be the address: a site message carries no prose.
    expect(
      await failure(client.chat.send(siteInput(bot.id, SITE, "Have a look at my site"))),
    ).toMatchObject({ code: "BAD_REQUEST" });
    // The introduction stays open for the next try; no run, no model call.
    const { messages, run } = await client.chat.get({ botId: bot.id });
    expect(messages).toHaveLength(1);
    expect(messages[0]?.blocks.at(-1)).not.toHaveProperty("answer");
    expect(run).toBeNull();
    expect(await repos.runs.findLatestByBot(bot.id)).toBeNull();
    expect(requests).toEqual([]);
  });

  it("refuses a site on a blank bot or a task session", async () => {
    const { client, bot, requests } = await setup({ fetch: createFakeFetch(siteRoutes()) });
    const { bot: blank } = await client.bots.create({ name: "Scout", clientNonce: "scout" });
    const { bot: task } = await client.bots.createSession({
      botId: bot.id,
      name: "Side task",
      task: "Draft a fictional post.",
    });
    for (const target of [blank, task]) {
      const error = await failure(
        client.chat.send({ botId: target.id, text: SITE, site: SITE, clientNonce: "site" }),
      );
      expect(error).toMatchObject({
        code: "BAD_REQUEST",
        status: 400,
        message: "Use a public website address.",
      });
      expect(JSON.stringify(error)).not.toContain("example.com");
      expect((await client.chat.get({ botId: target.id })).messages).toEqual([]);
    }
    expect(requests).toEqual([]);
  });

  it("replays a lost send to the same run, and runs the Brief phase alone without a fetch", async () => {
    const { client, bot, repos, requests, settled } = await setup();
    const input = siteInput(bot.id, "example.com", SITE);
    const sent = await client.chat.send(input);
    // An uncertain transport retry returns its original run: nothing doubles.
    expect(await client.chat.send(input)).toEqual({ ...sent, replayed: true });
    const messages = await settled(3);
    expect(await client.chat.send(input)).toEqual({ ...sent, replayed: true });
    expect(messages.filter((message) => message.role === "user")).toEqual([
      expect.objectContaining({ blocks: [{ kind: "site", id: "site", url: SITE }] }),
    ]);
    expect(await repos.runs.findLatestByBot(bot.id)).toMatchObject({
      id: sent.runId,
      status: "done",
    });
    // The server never tried the site: no Site phase, no page claim, the bare instruction.
    const workflow = workflowOf(messages[2]);
    expect(workflow).toEqual({
      kind: "workflow",
      id: expect.any(String),
      title: "example.com",
      status: "done",
      durationMs: 0,
      phases: [
        {
          ...WORKFLOW_BRIEF_PHASE,
          status: "done",
          durationMs: 0,
          steps: [{ id: "tool-1", label: "Listing spaces", status: "done", durationMs: 1 }],
        },
      ],
    });
    expect(workflowSummary(workflow as WorkflowBlock)).toBe("Read example.com · 0.0s");
    expect(requests).toHaveLength(1);
    // Never tried: the instruction and the brief's two steps, no pages and no unread note.
    const prompt = requests[0]?.prompt ?? "";
    expect(prompt.startsWith(productResearchPrompt(SITE))).toBe(true);
    expect(prompt).not.toContain(RESEARCH_PAGES_HEADING);
    expect(prompt).not.toContain(RESEARCH_UNREAD_NOTE);
  });

  it("tells the model the site could not be read, naming no reason anywhere", async () => {
    const { client, bot, repos, requests, settled } = await setup({
      fetch: createFakeFetch({
        [SITE]: { error: new Error("connection refused by fixture") },
        [`${ORIGIN}/sitemap.xml`]: { status: 404, text: "" },
      }),
    });
    await client.chat.send(siteInput(bot.id, SITE));
    const messages = await settled(3);
    const workflow = workflowOf(messages[2]);
    expect(workflow?.phases[0]).toEqual({
      ...WORKFLOW_SITE_PHASE,
      status: "failed",
      durationMs: 0,
      steps: [
        { id: "sitemap", label: "Sitemap", detail: "none found", status: "done", durationMs: 0 },
        { id: "page-1", label: "/", status: "error", durationMs: 0 },
      ],
    });
    expect(workflow?.status).toBe("done");
    expect(workflowSummary(workflow as WorkflowBlock)).toBe("Couldn't read example.com · 0.0s");
    // Tried and read nothing: the instruction, then the unread note last.
    const prompt = requests[0]?.prompt ?? "";
    expect(prompt.startsWith(productResearchPrompt(SITE))).toBe(true);
    expect(prompt.endsWith(RESEARCH_UNREAD_NOTE)).toBe(true);
    expect(prompt).not.toContain(RESEARCH_PAGES_HEADING);
    const durable = JSON.stringify([messages, await repos.events.listSince(bot.id, 0)]);
    expect(durable).not.toContain("connection refused");
  });

  it("fails fast without a model, never reading the site", async () => {
    const fetch = createFakeFetch(siteRoutes());
    const { client, bot, repos, settled } = await setup({ fetch, runtime: null });
    const sent = await client.chat.send(siteInput(bot.id, SITE));
    const messages = await settled(3);
    expect(await repos.runs.findById(sent.runId)).toMatchObject({
      status: "failed",
      error: "No model connected.",
    });
    // Nothing was read for a brief nobody could write: the site was not touched.
    expect(fetch.urls).toEqual([]);
    const workflow = workflowOf(messages[2]);
    expect(messages[2]?.blocks).toHaveLength(1);
    expect(workflow).toMatchObject({
      status: "failed",
      phases: [{ ...WORKFLOW_BRIEF_PHASE, status: "failed", steps: [] }],
    });
    expect(workflowSummary(workflow as WorkflowBlock)).toBe("Stopped before the brief");
  });

  it("stops the crawl when the owner stops the run, before any model call", async () => {
    let release = (): void => {};
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fetch = createFakeFetch({
      ...siteRoutes(),
      [SITE]: { text: sitePage("Home", "Plans from nine dollars."), hold },
    });
    const { client, bot, repos, requests, settled, liveReply, frames } = await setup({ fetch });
    // Listening from before the send, so every live frame of the crawl is heard.
    let open = (): void => {};
    const opened = new Promise<void>((resolve) => {
      open = resolve;
    });
    const streaming = frames(open);
    await opened;
    const sent = await client.chat.send(siteInput(bot.id, SITE));
    // The home page is still in flight when the owner stops.
    const inFlight = await liveReply(
      (message) =>
        workflowOf(message)?.phases[0]?.steps.some(
          (step) => step.id === "page-1" && step.status === "running",
        ) === true,
    );
    expect(workflowOf(inFlight)).toMatchObject({ status: "running" });
    await client.chat.stop({ botId: bot.id });
    const streamed = await streaming;
    const messages = await settled(3);
    release();

    expect(await repos.runs.findById(sent.runId)).toMatchObject({ status: "cancelled" });
    expect(requests).toEqual([]);
    // The reply holds the workflow alone: the Site phase failed with the page
    // in flight marked an error, and the Brief phase never opened.
    const workflow = workflowOf(messages[2]);
    expect(messages[2]?.blocks).toHaveLength(1);
    expect(workflow).toEqual({
      kind: "workflow",
      id: expect.any(String),
      title: "example.com",
      status: "stopped",
      durationMs: 0,
      phases: [
        {
          ...WORKFLOW_SITE_PHASE,
          status: "failed",
          durationMs: 0,
          steps: [
            {
              id: "sitemap",
              label: "Sitemap",
              detail: "3 pages listed",
              status: "done",
              durationMs: 0,
            },
            { id: "page-1", label: "/", status: "error", durationMs: 0 },
          ],
        },
      ],
    });
    expect(workflowSummary(workflow as WorkflowBlock)).toBe("Stopped");
    const events = await repos.events.listSince(bot.id, 0);
    expect(events.slice(-2)).toMatchObject([
      { type: "message.updated", message: { id: messages[2]?.id } },
      { type: "run.cancelled", runId: sent.runId },
    ]);
    // Live, the crawl was announced step by step: the empty workflow first,
    // then the Site phase and its steps, settled last; only paths and titles.
    const liveWorkflows = streamed.flatMap((frame) =>
      frame.kind === "live" &&
      frame.event.type === "block.updated" &&
      frame.event.block.kind === "workflow"
        ? [frame.event.block]
        : [],
    );
    expect(liveWorkflows[0]).toMatchObject({ status: "running", phases: [] });
    expect(liveWorkflows.at(-1)).toEqual(workflow);
    expect(
      liveWorkflows.some((block) =>
        block.phases[0]?.steps.some((step) => step.id === "page-1" && step.status === "running"),
      ),
    ).toBe(true);
    for (const word of PAGE_WORDS) {
      expect(JSON.stringify([messages, events, streamed])).not.toContain(word);
    }
    // A retry of the stopped send replays it; a new message is taken: the
    // stopped run no longer holds the bot.
    expect(await client.chat.send(siteInput(bot.id, SITE))).toEqual({ ...sent, replayed: true });
    const next = await client.chat.send({
      botId: bot.id,
      text: "Plan the launch.",
      clientNonce: "after-stop",
    });
    expect(next).toMatchObject({ replayed: false });
    expect(next.runId).not.toBe(sent.runId);
    const after = await settled(5);
    expect(after).toHaveLength(5);
    expect(after.slice(-2)).toEqual([
      expect.objectContaining({ role: "user", runId: next.runId }),
      expect.objectContaining({ role: "bot", runId: next.runId }),
    ]);
  });

  it("settles a workflow a crashed process left running when the next one starts", async () => {
    const first = await setup();
    const { repos, bot } = first;
    const runId = randomUUID();
    const at = new Date(FIXED_NOW);
    // The process died mid-brief: the run is still "running", the reply
    // holds the workflow with its Brief phase and a tool call open.
    await repos.messages.append(bot.id, (seq) => ({
      id: randomUUID(),
      botId: bot.id,
      seq,
      role: "user",
      blocks: [{ kind: "site", id: "site", url: SITE }],
      runId,
      clientNonce: "stranded",
      createdAt: at,
    }));
    const sitePhase = {
      ...WORKFLOW_SITE_PHASE,
      status: "done" as const,
      durationMs: 40,
      steps: [
        { id: "sitemap", label: "Sitemap", detail: "none found", status: "done" as const },
        { id: "page-1", label: "/", detail: "Home", status: "done" as const, durationMs: 30 },
      ],
    };
    const reply = await repos.messages.append(bot.id, (seq) => ({
      id: randomUUID(),
      botId: bot.id,
      seq,
      role: "bot",
      blocks: [
        {
          kind: "workflow",
          id: randomUUID(),
          title: "example.com",
          status: "running",
          phases: [
            sitePhase,
            {
              ...WORKFLOW_BRIEF_PHASE,
              status: "running",
              steps: [{ id: "tool-1", label: "Checking the Space", status: "running" }],
            },
          ],
        },
        { kind: "tool", id: randomUUID(), name: "spaces_list", callId: "c1", status: "running" },
      ],
      runId,
      createdAt: at,
    }));
    await repos.runs.create({ id: runId, botId: bot.id, status: "running", createdAt: at });

    const restarted = await setup({ resume: { repos, cookie: first.cookie(), botId: bot.id } });
    let snapshot = await restarted.client.chat.get({ botId: bot.id });
    for (let attempt = 0; attempt < 5000 && snapshot.run?.status !== "cancelled"; attempt += 1) {
      await sleep(1);
      snapshot = await restarted.client.chat.get({ botId: bot.id });
    }
    expect(snapshot.run).toMatchObject({ id: runId, status: "cancelled" });
    expect(snapshot.live).toBeNull();
    // The reply reads as stopped: the open step and phase closed out, the
    // finished Site phase as it was, and the tool call stopped like any other.
    expect(snapshot.messages[2]).toMatchObject({ id: reply.id, role: "bot", runId });
    expect(snapshot.messages[2]?.blocks).toEqual([
      {
        kind: "workflow",
        id: expect.any(String),
        title: "example.com",
        status: "stopped",
        phases: [
          sitePhase,
          {
            ...WORKFLOW_BRIEF_PHASE,
            status: "failed",
            steps: [{ id: "tool-1", label: "Checking the Space", status: "error" }],
          },
        ],
      },
      {
        kind: "tool",
        id: expect.any(String),
        name: "spaces_list",
        callId: "c1",
        status: "stopped",
      },
    ]);
    expect(workflowSummary(workflowOf(snapshot.messages[2]) as WorkflowBlock)).toBe("Stopped");
    const events = await repos.events.listSince(bot.id, 0);
    expect(events.slice(-2)).toMatchObject([
      { type: "message.updated", message: { id: reply.id } },
      { type: "run.cancelled", runId },
    ]);
  });
});

describe("resolveJobQueue", () => {
  it("hands the in-process jobs the fetch it is given, so a snapshot reads through it", async () => {
    const { repos, bot } = await setup();
    const fetch = createFakeFetch(siteRoutes());
    const jobs = await resolveJobQueue({}, { repos, now: () => new Date(FIXED_NOW), fetch });
    try {
      await jobs.queue.enqueue("site.snapshot", { botId: bot.id, url: SITE });
      for (let attempt = 0; attempt < 5000 && fetch.urls.length === 0; attempt += 1) {
        await sleep(1);
      }
      // The crawl went through the fetch handed over, not one of the queue's own.
      expect(fetch.urls[0]).toBe(SITE);
    } finally {
      jobs.stop();
    }
  });
});
