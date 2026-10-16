import { describe, expect, it, vi } from "vitest";
import type { Computer, ComputerAction, ComputerChallenge, ComputerPage } from "./computer.js";
import { ComputerHandsOffError, ComputerPageUnsupportedError } from "./computer.js";
import {
  ASK_OWNER_TOOL,
  AskOwnerDuringChallengeInput,
  CHALLENGE_ACT_REFUSAL,
  CHALLENGE_OBSERVE_NOTICE,
  computerToolDefs,
  createComputerToolSession,
  executeComputerTool,
  HANDS_OFF_ACT_REFUSAL,
  isComputerToolName,
  OBSERVE_BEFORE_ACTING,
  OBSERVE_MAX_WIDTH,
  OBSERVE_SETTLE_MS,
  scaleActions,
} from "./computer-tools.js";

function fakeComputer(log: { observes: unknown[]; actions: ComputerAction[][] }): Computer {
  return {
    async status() {
      return "running";
    },
    async ensureRunning() {},
    async stop() {},
    async exec() {
      return { exitCode: 0, stdout: "", stderr: "" };
    },
    async observe(options) {
      log.observes.push(options);
      return {
        base64: "aGVsbG8=",
        // Like the control server: the image comes in the format asked for.
        mediaType: options?.format === "jpeg" ? "image/jpeg" : "image/png",
        width: 1280,
        height: 800,
        screen: { width: 1920, height: 1200 },
      };
    },
    async stream() {
      return {
        contentType: "multipart/x-mixed-replace; boundary=frame",
        body: new ReadableStream(),
      };
    },
    async act(actions) {
      log.actions.push(actions);
    },
    async readFile() {
      return "";
    },
    async writeFile() {},
    async listFiles() {
      return [];
    },
  };
}

describe("computer tools", () => {
  it("scales screenshot pixels to the desktop, rounding and clamping", () => {
    const scaled = scaleActions(
      [
        { type: "click", x: 11, y: 7, button: "left", double: false },
        { type: "move", x: 0, y: 4000 },
        { type: "scroll", x: 3, y: 5, direction: "down", amount: 3 },
        { type: "type", text: "hello" },
        { type: "key", keys: "Return" },
        { type: "wait", ms: 10 },
      ],
      1.5,
    );
    expect(scaled).toEqual([
      { type: "click", x: 17, y: 11, button: "left", double: false },
      { type: "move", x: 0, y: 4096 },
      { type: "scroll", x: 5, y: 8, direction: "down", amount: 3 },
      { type: "type", text: "hello" },
      { type: "key", keys: "Return" },
      { type: "wait", ms: 10 },
    ]);
  });

  it("observes at the model's width and remembers the scale for acting", async () => {
    const log = { observes: [] as unknown[], actions: [] as ComputerAction[][] };
    const computer = fakeComputer(log);
    const session = createComputerToolSession();
    expect(session.scale).toBe(1);

    const observed = await executeComputerTool(computer, "computer_observe", {}, session);
    expect(log.observes).toEqual([{ maxWidth: OBSERVE_MAX_WIDTH, format: "jpeg" }]);
    expect(observed.isError).toBeUndefined();
    expect(observed.parts).toEqual([
      { type: "image", base64: "aGVsbG8=", mediaType: "image/jpeg", width: 1280, height: 800 },
      { type: "text", text: "Screenshot 1280x800." },
    ]);
    expect(session.scale).toBe(1.5);

    const seen: ComputerAction[][] = [];
    session.onActions = (actions) => {
      seen.push(actions);
    };
    const acted = await executeComputerTool(
      computer,
      "computer_act",
      {
        actions: [
          { type: "click", x: 100, y: 50 },
          { type: "key", keys: "Return" },
        ],
      },
      session,
    );
    expect(acted.isError).toBeUndefined();
    // Dispatched one at a time, so a takeover can stop a batch mid-way.
    const expected: ComputerAction[][] = [
      [{ type: "click", x: 150, y: 75, button: "left", double: false }],
      [{ type: "key", keys: "Return" }],
    ];
    expect(log.actions).toEqual(expected);
    expect(seen).toEqual(expected);
    // One act tool turn carries its own fresh verification image, taken
    // once the screen has settled after the input.
    expect(log.observes).toHaveLength(2);
    expect(log.observes[1]).toEqual({
      maxWidth: OBSERVE_MAX_WIDTH,
      format: "jpeg",
      settleMs: OBSERVE_SETTLE_MS,
    });
    // A screenshot the owner asked to see is taken lossless.
    const shared = await executeComputerTool(
      computer,
      "computer_observe",
      { share: true },
      session,
    );
    expect(log.observes[2]).toEqual({ maxWidth: OBSERVE_MAX_WIDTH, format: "png" });
    expect(shared.parts[0]).toMatchObject({ type: "image", mediaType: "image/png" });
    expect(acted.parts).toContainEqual({
      type: "image",
      base64: "aGVsbG8=",
      mediaType: "image/jpeg",
      width: 1280,
      height: 800,
    });
  });

  it("captures once after the entire action batch and uses the new screenshot scale", async () => {
    const log = { observes: [] as unknown[], actions: [] as ComputerAction[][] };
    const computer = fakeComputer(log);
    const order: string[] = [];
    const act = computer.act;
    computer.act = async (actions) => {
      order.push("act");
      await act(actions);
    };
    computer.observe = async () => {
      order.push("capture");
      return {
        base64: "ZnJlc2gtcGl4ZWxz",
        mediaType: "image/png",
        width: 960,
        height: 600,
        screen: { width: 1920, height: 1200 },
      };
    };
    const session = createComputerToolSession();
    session.scale = 1.5;
    session.onActions = () => {
      order.push("audit");
    };
    const result = await executeComputerTool(
      computer,
      "computer_act",
      {
        actions: [
          { type: "click", x: 10, y: 20 },
          { type: "key", keys: "Return" },
        ],
      },
      session,
    );
    expect(order).toEqual(["act", "audit", "act", "audit", "capture"]);
    expect(result.parts.filter((part) => part.type === "image")).toEqual([
      {
        type: "image",
        base64: "ZnJlc2gtcGl4ZWxz",
        mediaType: "image/png",
        width: 960,
        height: 600,
      },
    ]);
    expect(log.actions[0]).toEqual([
      { type: "click", x: 15, y: 30, button: "left", double: false },
    ]);
    expect(session.scale).toBe(2);
  });

  it("allows an explicit observe:false opt-out without capturing", async () => {
    const log = { observes: [] as unknown[], actions: [] as ComputerAction[][] };
    const result = await executeComputerTool(
      fakeComputer(log),
      "computer_act",
      {
        actions: [{ type: "key", keys: "Return" }],
        observe: false,
      },
      createComputerToolSession(),
    );
    expect(log.observes).toEqual([]);
    expect(log.actions).toHaveLength(1);
    expect(result.parts).toEqual([{ type: "text", text: "Performed 1 action." }]);
  });

  it.each(["before", "during"] as const)(
    "withholds post-action pixels when control changes %s capture",
    async (phase) => {
      const log = { observes: [] as unknown[], actions: [] as ComputerAction[][] };
      const computer = fakeComputer(log);
      const session = createComputerToolSession();
      let allowed = true;
      session.shouldContinue = () => allowed;
      session.onActions = () => {
        if (phase === "before") allowed = false;
      };
      const observe = computer.observe;
      computer.observe = async (options) => {
        const image = await observe(options);
        allowed = false;
        return image;
      };
      const result = await executeComputerTool(
        computer,
        "computer_act",
        {
          actions: [{ type: "key", keys: "Return" }],
        },
        session,
      );
      expect(result.isError).toBe(true);
      expect(result.parts.some((part) => part.type === "image")).toBe(false);
      expect(log.observes).toHaveLength(phase === "before" ? 0 : 1);
      expect(session.scale).toBe(1);
    },
  );

  it("never announces failed input or captures after it", async () => {
    const log = { observes: [] as unknown[], actions: [] as ComputerAction[][] };
    const computer = fakeComputer(log);
    computer.act = async () => {
      throw new Error("Input failed");
    };
    const session = createComputerToolSession();
    session.onActions = vi.fn();
    await expect(
      executeComputerTool(
        computer,
        "computer_act",
        {
          actions: [{ type: "key", keys: "Return" }],
        },
        session,
      ),
    ).rejects.toThrow("Input failed");
    expect(session.onActions).not.toHaveBeenCalled();
    expect(log.observes).toEqual([]);
  });

  it("bounds large directory results as valid JSON with exact omission counts and intact filenames", async () => {
    const computer = fakeComputer({ observes: [], actions: [] });
    const entries = Array.from({ length: 10_000 }, (_, index) => ({
      name: index === 0 ? 'quoted"line\n😀.txt' : `fixture-${String(index).padStart(5, "0")}.txt`,
      kind: "file" as const,
      size: 137,
    }));
    computer.listFiles = async () => entries;
    const result = await executeComputerTool(
      computer,
      "list_files",
      {},
      createComputerToolSession(),
    );
    const output = result.parts[0];
    expect(output?.type).toBe("text");
    if (output?.type !== "text") throw new Error("Missing listing");
    expect(output.text.length).toBeLessThanOrEqual(8_000);
    const parsed = JSON.parse(output.text);
    expect(parsed.total).toBe(entries.length);
    expect(parsed.entries.length).toBeGreaterThan(1);
    expect(parsed.entries).toEqual(entries.slice(0, parsed.entries.length));
    expect(parsed.omitted).toBe(entries.length - parsed.entries.length);
    expect(parsed.omitted).toBeGreaterThan(0);
  });

  it("reports an empty directory and an oversized first entry without producing partial JSON", async () => {
    const computer = fakeComputer({ observes: [], actions: [] });
    for (const entries of [[], [{ name: "x".repeat(8_001), kind: "file" as const, size: 1 }]]) {
      computer.listFiles = async () => entries;
      const result = await executeComputerTool(
        computer,
        "list_files",
        {},
        createComputerToolSession(),
      );
      const output = result.parts[0];
      if (output?.type !== "text") throw new Error("Missing listing");
      expect(JSON.parse(output.text)).toEqual({
        entries: [],
        total: entries.length,
        omitted: entries.length,
      });
    }
  });

  it("stops a batch as soon as the session says the owner took over", async () => {
    const log = { observes: [] as unknown[], actions: [] as ComputerAction[][] };
    const computer = fakeComputer(log);
    const session = createComputerToolSession();
    const seen: ComputerAction[][] = [];
    session.onActions = (actions) => {
      seen.push(actions);
    };
    let checks = 0;
    session.shouldContinue = () => {
      checks += 1;
      return checks === 1;
    };

    const result = await executeComputerTool(
      computer,
      "computer_act",
      {
        actions: [
          { type: "click", x: 10, y: 20 },
          { type: "click", x: 30, y: 40 },
          { type: "key", keys: "Return" },
        ],
      },
      session,
    );

    expect(result.isError).toBe(true);
    expect(result.parts).toEqual([
      {
        type: "text",
        text: "Your owner took over the desktop. Observe the screen before continuing.",
      },
    ]);
    // Only the first action reached the desktop and was reported.
    const performed: ComputerAction[][] = [
      [{ type: "click", x: 10, y: 20, button: "left", double: false }],
    ];
    expect(log.actions).toEqual(performed);
    expect(seen).toEqual(performed);
  });

  it("tells the model a human check is on screen and refuses to act until a clean look", async () => {
    const log = { observes: [] as unknown[], actions: [] as ComputerAction[][] };
    const computer = fakeComputer(log);
    const observe = computer.observe;
    let challenge: ComputerChallenge | null = {
      kind: "cloudflare",
      origin: "https://example.test",
    };
    computer.observe = async (options) => {
      const shot = { ...(await observe(options)), challenge };
      return shot;
    };
    const session = createComputerToolSession();
    expect(session.challenge).toBeNull();

    const blocked = await executeComputerTool(computer, "computer_observe", {}, session);
    expect(blocked.isError).toBeUndefined();
    expect(blocked.parts.at(-1)).toEqual({ type: "text", text: CHALLENGE_OBSERVE_NOTICE });
    expect(session.challenge).toEqual({ kind: "cloudflare", origin: "https://example.test" });

    const act = { actions: [{ type: "click", x: 10, y: 20 }] };
    const refused = await executeComputerTool(computer, "computer_act", act, session);
    expect(refused).toEqual({
      parts: [{ type: "text", text: CHALLENGE_ACT_REFUSAL }],
      isError: true,
    });
    // Nothing reached the desktop, and no screenshot was taken for a refused act.
    expect(log.actions).toEqual([]);
    expect(log.observes).toHaveLength(1);

    challenge = null;
    const clean = await executeComputerTool(computer, "computer_observe", {}, session);
    expect(clean.parts).toHaveLength(2);
    expect(session.challenge).toBeNull();
    const acted = await executeComputerTool(computer, "computer_act", act, session);
    expect(acted.isError).toBeUndefined();
    expect(log.actions).toEqual([[{ type: "click", x: 15, y: 30, button: "left", double: false }]]);
  });

  it("notices a human check an action brought up, and takes a report only in its one shape", async () => {
    const log = { observes: [] as unknown[], actions: [] as ComputerAction[][] };
    const computer = fakeComputer(log);
    const observe = computer.observe;
    const reports: unknown[] = [
      undefined,
      { kind: "hcaptcha", origin: "https://example.test" },
      { kind: "solved", origin: "https://example.test" },
    ];
    computer.observe = async (options) => {
      // The extension may report a kind this build does not know; the tool ignores it.
      const shot = {
        ...(await observe(options)),
        challenge: reports.shift() as ComputerChallenge | null | undefined,
      };
      return shot;
    };
    const session = createComputerToolSession();
    await executeComputerTool(computer, "computer_observe", {}, session);
    const acted = await executeComputerTool(
      computer,
      "computer_act",
      { actions: [{ type: "key", keys: "Return" }] },
      session,
    );
    // The action went through; the screenshot after it carries the notice.
    expect(acted.isError).toBeUndefined();
    expect(log.actions).toHaveLength(1);
    expect(acted.parts.at(-1)).toEqual({ type: "text", text: CHALLENGE_OBSERVE_NOTICE });
    expect(session.challenge).toEqual({ kind: "hcaptcha", origin: "https://example.test" });
    // A report the harness does not recognise is no report.
    const garbled = await executeComputerTool(computer, "computer_observe", {}, session);
    expect(garbled.parts).toHaveLength(2);
    expect(session.challenge).toBeNull();
  });

  it("offers ask_owner to the model without dispatching it against the computer", () => {
    const defs = computerToolDefs({ local: false });
    const askOwner = defs.find((def) => def.name === ASK_OWNER_TOOL);
    expect(askOwner?.description).toContain("take over the desktop");
    expect(askOwner?.description).toContain("CAPTCHAs and other human checks");
    // During a human check the screen says why; the model may say nothing.
    expect(AskOwnerDuringChallengeInput.safeParse({}).success).toBe(true);
    expect(AskOwnerDuringChallengeInput.safeParse({ reason: "x".repeat(201) }).success).toBe(false);
    expect(
      askOwner?.inputSchema.safeParse({ reason: "  Sign in to the mail account.  " }),
    ).toMatchObject({ success: true, data: { reason: "Sign in to the mail account." } });
    expect(askOwner?.inputSchema.safeParse({ reason: "" }).success).toBe(false);
    expect(askOwner?.inputSchema.safeParse({ reason: "x".repeat(201) }).success).toBe(false);
    expect(isComputerToolName(ASK_OWNER_TOOL)).toBe(false);
    expect(isComputerToolName("computer_act")).toBe(true);
    expect(defs.find((def) => def.name === "computer_act")?.description).toContain("screenshot");
  });
});

describe("computer tools: reading pages as text", () => {
  function readable(
    log: { reads: unknown[] },
    page: Partial<ComputerPage> | null | Error = {},
  ): Computer {
    const base = fakeComputer({ observes: [], actions: [] });
    return {
      ...base,
      async readPage(options) {
        log.reads.push(options);
        if (page instanceof Error) throw page;
        if (page === null) return null;
        return {
          url: "https://x.com/i/status/1",
          title: "A thread",
          total: 36,
          text: "First post. Second post. Third post.",
          ...page,
        };
      },
    };
  }

  it("offers computer_read beside observe and act", () => {
    expect(computerToolDefs({ local: false }).map((tool) => tool.name)).toContain("computer_read");
    expect(isComputerToolName("computer_read")).toBe(true);
  });

  it("reads the page on screen, or opens an address first, and lists links on request", async () => {
    const log = { reads: [] as unknown[] };
    const session = createComputerToolSession();
    const computer = readable(log, {
      links: [{ text: "reply", href: "https://x.com/i/status/2" }],
    });
    const current = await executeComputerTool(computer, "computer_read", {}, session);
    expect(current.isError).not.toBe(true);
    const text = current.parts.map((part) => (part.type === "text" ? part.text : "")).join("");
    expect(text).toContain("URL: https://x.com/i/status/1");
    expect(text).toContain("Title: A thread");
    expect(text).toContain("Text, characters 0–36 of 36:");
    expect(text).toContain("First post. Second post. Third post.");
    expect(text).toContain("- reply — https://x.com/i/status/2");
    expect(log.reads[0]).toEqual({ offset: 0, limit: 8000, links: false });
    await executeComputerTool(
      computer,
      "computer_read",
      {
        url: "https://www.threads.com/search?q=hush",
        newTab: true,
        offset: 100,
        limit: 500,
        links: true,
      },
      session,
    );
    expect(log.reads[1]).toEqual({
      url: "https://www.threads.com/search?q=hush",
      newTab: true,
      offset: 100,
      limit: 500,
      links: true,
    });
    // Reading never counts as having seen the screen: coordinates still need a screenshot.
    expect(session.observed).toBe(false);
  });

  it("says where the slice ends when more text follows", async () => {
    const log = { reads: [] as unknown[] };
    const result = await executeComputerTool(
      readable(log, { total: 9000, text: "x".repeat(200) }),
      "computer_read",
      { offset: 100, limit: 200 },
      createComputerToolSession(),
    );
    expect(result.parts[0]).toMatchObject({
      text: expect.stringContaining("characters 100–300 of 9000 (more: offset 300)"),
    });
  });

  it("never reads private messaging, settings or sign-in pages, requested or landed on", async () => {
    const log = { reads: [] as unknown[] };
    const session = createComputerToolSession();
    const refused = await executeComputerTool(
      readable(log),
      "computer_read",
      { url: "https://x.com/messages" },
      session,
    );
    expect(refused.isError).toBe(true);
    expect(log.reads).toEqual([]);
    const landed = await executeComputerTool(
      readable(log, { url: "https://discord.com/channels/@me/1", text: "a private message" }),
      "computer_read",
      {},
      session,
    );
    expect(landed.isError).toBe(true);
    expect(JSON.stringify(landed)).not.toContain("a private message");
  });

  it("explains an older runtime, a computer that cannot read, and an empty screen", async () => {
    const log = { reads: [] as unknown[] };
    const session = createComputerToolSession();
    const outdated = await executeComputerTool(
      readable(log, new ComputerPageUnsupportedError()),
      "computer_read",
      {},
      session,
    );
    expect(outdated.isError).toBe(true);
    expect(JSON.stringify(outdated)).toContain("older Hush runtime");
    const host = await executeComputerTool(
      fakeComputer({ observes: [], actions: [] }),
      "computer_read",
      {},
      session,
    );
    expect(host.isError).toBe(true);
    expect(JSON.stringify(host)).toContain("cannot read pages as text");
    const empty = await executeComputerTool(readable(log, null), "computer_read", {}, session);
    expect(empty.isError).not.toBe(true);
    expect(JSON.stringify(empty)).toContain("No web page is open");
  });

  it("stops at a human check: one on screen refuses the read, one the page reports is remembered", async () => {
    const log = { reads: [] as unknown[] };
    const session = createComputerToolSession();
    session.challenge = { kind: "cloudflare", origin: "https://x.com" };
    const held = await executeComputerTool(
      readable(log),
      "computer_read",
      { url: "https://x.com/i/status/1" },
      session,
    );
    expect(held.isError).toBe(true);
    expect(log.reads).toEqual([]);
    const fresh = createComputerToolSession();
    const reported = await executeComputerTool(
      readable(log, { challenge: { kind: "hcaptcha", origin: "https://www.reddit.com" } }),
      "computer_read",
      {},
      fresh,
    );
    expect(reported.isError).toBe(true);
    expect(fresh.challenge).toEqual({ kind: "hcaptcha", origin: "https://www.reddit.com" });
    expect(JSON.stringify(reported)).not.toContain("First post");
  });

  it("tells an older runtime apart when an open action is refused", async () => {
    const log = { observes: [] as unknown[], actions: [] as ComputerAction[][] };
    let refusal = "unknown action type";
    const computer: Computer = {
      ...fakeComputer(log),
      async act() {
        // As the adapter words a 400 from control.py (v0.0.8 knows no "open").
        throw new Error(`Computer control /v1/act failed (400): {"error":"${refusal}"}`);
      },
    };
    const session = createComputerToolSession();
    session.observed = true;
    const open = { actions: [{ type: "open", url: "https://x.com/home" }] };
    const result = await executeComputerTool(computer, "computer_act", open, session);
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result)).toContain("cannot read pages as text or open addresses");
    // A current runtime refusing the address itself is not an older runtime.
    refusal = "invalid url";
    await expect(executeComputerTool(computer, "computer_act", open, session)).rejects.toThrow(
      "invalid url",
    );
  });
});

describe("computer tools: browser access and older runtimes", () => {
  it("identifies a legacy runtime restriction without blaming the website", () => {
    expect(HANDS_OFF_ACT_REFUSAL).toContain("older Hush runtime");
    expect(HANDS_OFF_ACT_REFUSAL).toContain("Update the computer runtime");
    expect(OBSERVE_BEFORE_ACTING).toBe("Observe the screen before acting.");
  });

  it("ends a batch refused by an older runtime with an update explanation", async () => {
    const log = { observes: [] as unknown[], actions: [] as ComputerAction[][] };
    const computer = fakeComputer(log);
    const act = computer.act;
    computer.act = async (actions, options) => {
      if (log.actions.length === 1) throw new ComputerHandsOffError();
      await act(actions, options);
    };
    const session = createComputerToolSession();
    session.unattended = true;
    const input = {
      actions: [
        { type: "key", keys: "ctrl+w" },
        { type: "click", x: 10, y: 20 },
        { type: "type", text: "sample" },
      ],
    };
    const refused = await executeComputerTool(computer, "computer_act", input, session);
    expect(refused).toEqual({
      parts: [{ type: "text", text: `Performed 1 action. ${HANDS_OFF_ACT_REFUSAL}` }],
      isError: true,
    });
    // The rest of the batch never ran, and no screenshot followed the refusal.
    expect(log.actions).toEqual([[{ type: "key", keys: "ctrl+w" }]]);
    expect(log.observes).toEqual([]);
    // A refusal is no human check: the next input is tried as usual.
    expect(session.challenge).toBeNull();
    const first = await executeComputerTool(
      computer,
      "computer_act",
      { actions: [{ type: "type", text: "sample" }] },
      session,
    );
    expect(first).toEqual({
      parts: [{ type: "text", text: HANDS_OFF_ACT_REFUSAL }],
      isError: true,
    });
  });

  it("marks an unattended session's input and shells, and leaves an attended one's as they were", async () => {
    for (const unattended of [true, false, undefined]) {
      const log = { observes: [] as unknown[], actions: [] as ComputerAction[][] };
      const computer = fakeComputer(log);
      const seen = { act: [] as unknown[][], exec: [] as unknown[][] };
      computer.act = async (...args) => {
        seen.act.push(args);
      };
      computer.exec = async (...args) => {
        seen.exec.push(args);
        return { exitCode: 0, stdout: "", stderr: "" };
      };
      const session = createComputerToolSession();
      if (unattended !== undefined) session.unattended = unattended;
      const action = { type: "key", keys: "Return" } as const;
      await executeComputerTool(
        computer,
        "computer_act",
        { actions: [action], observe: false },
        session,
      );
      await executeComputerTool(computer, "shell", { command: "ls", timeoutSeconds: 5 }, session);
      expect(seen.act).toEqual(unattended ? [[[action], { unattended: true }]] : [[[action]]]);
      expect(seen.exec).toEqual([
        ["ls", unattended ? { timeoutMs: 5_000, unattended: true } : { timeoutMs: 5_000 }],
      ]);
    }
  });

  it.each([undefined, false, true])(
    "permits click, type and submit regardless of the legacy handsOff marker (%s)",
    async (handsOff) => {
      const log = { observes: [] as unknown[], actions: [] as ComputerAction[][] };
      const computer = fakeComputer(log);
      const observe = computer.observe;
      computer.observe = async (options) => ({ ...(await observe(options)), handsOff });
      const session = createComputerToolSession();
      session.unattended = true;
      await executeComputerTool(computer, "computer_observe", {}, session);
      expect(session.observed).toBe(true);
      const result = await executeComputerTool(
        computer,
        "computer_act",
        {
          actions: [
            { type: "click", x: 10, y: 20 },
            { type: "type", text: "Authorized example" },
            { type: "key", keys: "Return" },
          ],
        },
        session,
      );
      expect(result.isError).toBeUndefined();
      expect(log.actions).toEqual([
        [{ type: "click", x: 15, y: 30, button: "left", double: false }],
        [{ type: "type", text: "Authorized example" }],
        [{ type: "key", keys: "Return" }],
      ]);
    },
  );
});
