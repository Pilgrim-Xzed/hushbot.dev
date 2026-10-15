import type { Message, Run } from "@hush/contracts";
import { expect, test } from "vitest";
import { MARKETING_BRIEF } from "../test-marketing";
import { getMessageReceipt, getMessageReceipts } from "./message-receipt";

const user: Message = {
  id: "message-user",
  seq: 1,
  role: "user",
  blocks: [{ kind: "text", text: "Sort these sample notes." }],
  runId: "run-one",
  createdAt: "2026-10-05T08:00:00.000Z",
};
const reply: Message = {
  id: "message-reply",
  seq: 2,
  role: "bot",
  blocks: [{ kind: "text", text: "The sample notes are sorted." }],
  runId: "run-one",
  createdAt: "2026-10-05T08:00:10.000Z",
};

test("a native marketing review is a visible bot reply", () => {
  expect(
    getMessageReceipt(user, [user, { ...reply, blocks: [MARKETING_BRIEF] }], null)?.delivery,
  ).toBe("read");
});

test.each(["queued", "running", "done", "failed", "cancelled"] as const)(
  "a persisted message with a %s run stays Sent without a matching reply",
  (status) => {
    const run: Run = { id: "run-one", status, createdAt: user.createdAt };
    expect(getMessageReceipt(user, [user], run)).toEqual({
      delivery: "sent",
      runStatus: status === "done" ? null : status,
    });
  },
);

test("a message whose run waits its turn behind the chat's run reads Queued", () => {
  const later: Message = { ...user, id: "message-later", seq: 3, runId: "run-two" };
  const running: Run = { id: "run-one", status: "running", createdAt: user.createdAt };
  const waiting: Run = { id: "run-two", status: "queued", createdAt: later.createdAt };
  expect(getMessageReceipts([user, reply, later], running, [waiting])).toEqual([
    { delivery: "read", runStatus: "running" },
    null,
    { delivery: "sent", runStatus: "queued" },
  ]);
  expect(getMessageReceipt(later, [user, reply, later], running, [waiting])).toEqual({
    delivery: "sent",
    runStatus: "queued",
  });
  // Its turn come, the chat's run is its own; nothing waits.
  expect(getMessageReceipts([user, reply, later], { ...waiting, status: "running" }, [])).toEqual([
    { delivery: "read", runStatus: null },
    null,
    { delivery: "sent", runStatus: "running" },
  ]);
});

test("only a later bot reply from the same run proves Read", () => {
  expect(getMessageReceipt(user, [user, reply], null)).toEqual({
    delivery: "read",
    runStatus: null,
  });
  expect(getMessageReceipt(user, [user, { ...reply, runId: "another-run" }], null)?.delivery).toBe(
    "sent",
  );
  expect(getMessageReceipt(user, [{ ...reply, seq: 1 }, user], null)?.delivery).toBe("sent");
  expect(getMessageReceipt(user, [user, { ...reply, role: "user" }], null)?.delivery).toBe("sent");
});

test("missing run ids and empty bot messages do not imply Read", () => {
  expect(
    getMessageReceipt({ ...user, runId: undefined }, [{ ...reply, runId: undefined }], null),
  ).toEqual({ delivery: "sent", runStatus: null });
  expect(getMessageReceipt(user, [user, { ...reply, blocks: [] }], null)?.delivery).toBe("sent");
  expect(
    getMessageReceipt(user, [user, { ...reply, blocks: [{ kind: "text", text: "  " }] }], null)
      ?.delivery,
  ).toBe("sent");
});

test("a reply that only asks a question proves Read", () => {
  const asking: Message = {
    ...reply,
    blocks: [
      {
        kind: "question",
        id: "question-start",
        question: "Where should we start?",
        options: [{ label: "Quick summary" }, { label: "Deep dive" }],
      },
    ],
  };
  expect(getMessageReceipt(user, [user, asking], null)?.delivery).toBe("read");
  expect(getMessageReceipts([user, asking], null)[0]?.delivery).toBe("read");
});

test("a reply that opens on its workflow card proves the owner's site was read", () => {
  const site: Message = {
    ...user,
    blocks: [{ kind: "site", id: "site", url: "https://acme.example/" }],
  };
  const working: Message = {
    ...reply,
    blocks: [
      { kind: "workflow", id: "research", title: "acme.example", status: "running", phases: [] },
    ],
  };
  const run: Run = { id: "run-one", status: "running", createdAt: user.createdAt };
  expect(getMessageReceipt(site, [site, working], run)).toEqual({
    delivery: "read",
    runStatus: "running",
  });
  expect(getMessageReceipts([site, working], run)[0]?.delivery).toBe("read");
  // An empty reply shell is not yet a reply.
  expect(getMessageReceipts([site, { ...working, blocks: [] }], run)[0]?.delivery).toBe("sent");
});

test("durable tool activity proves Read while cancellation remains a separate fact", () => {
  const toolReply: Message = {
    ...reply,
    blocks: [{ kind: "steps", steps: [{ label: "Read file", count: 1 }] }],
  };
  expect(
    getMessageReceipt(user, [user, toolReply], {
      id: "run-one",
      status: "cancelled",
      createdAt: user.createdAt,
    }),
  ).toEqual({ delivery: "read", runStatus: "cancelled" });
});

test("another run's state cannot label this message, and incoming messages have no receipt", () => {
  expect(
    getMessageReceipt(user, [user], {
      id: "another-run",
      status: "failed",
      createdAt: user.createdAt,
    }),
  ).toEqual({ delivery: "sent", runStatus: null });
  expect(getMessageReceipt(reply, [user, reply], null)).toBeNull();
});

test("a schedule's instruction was never sent by the owner, so it has no receipt", () => {
  const scheduled: Message = { ...user, scheduleId: "schedule-one" };
  const run: Run = { id: "run-one", status: "failed", createdAt: user.createdAt };
  expect(getMessageReceipt(scheduled, [scheduled, reply], null)).toBeNull();
  expect(getMessageReceipt(scheduled, [scheduled], run)).toBeNull();
});

test("linear receipt derivation matches individual receipts and treats owned images as a durable reply", () => {
  const imageReply: Message = {
    ...reply,
    blocks: [
      {
        kind: "image",
        imageId: "image-one",
        width: 800,
        height: 600,
        mediaType: "image/png",
        alt: "Computer screenshot",
      },
    ],
  };
  const later: Message = { ...user, id: "later-user", seq: 5, runId: "another-run" };
  const scheduled: Message = { ...later, id: "scheduled-user", scheduleId: "schedule-one" };
  const messages = [user, imageReply, later, scheduled];
  const run: Run = { id: "another-run", status: "running", createdAt: user.createdAt };
  const receipts = getMessageReceipts(messages, run);
  expect(receipts).toEqual(messages.map((message) => getMessageReceipt(message, messages, run)));
  expect(receipts).toEqual([
    { delivery: "read", runStatus: null },
    null,
    { delivery: "sent", runStatus: "running" },
    null,
  ]);
});
