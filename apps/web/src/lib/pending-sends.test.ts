import type { Message } from "@hush/contracts";
import { ORPCError } from "@orpc/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { PendingSend } from "./pending-sends";
import {
  classifySendError,
  clearPendingSends,
  loadPendingSends,
  matchesPendingSend,
  PENDING_SENDS_KEY,
  storePendingSends,
} from "./pending-sends";

const RECORD: PendingSend = {
  nonce: "test-nonce-1",
  text: "Sample words",
  options: { model: "test/model", effort: "high", autoApprove: false },
  startedAt: 1_000,
  afterSeq: 3,
};
const SITE_RECORD: PendingSend = {
  nonce: "test-nonce-2",
  text: "https://acme.example/",
  site: "https://acme.example/",
  answering: { blockId: "test-block", selected: [] },
  options: {},
  startedAt: 2_000,
  afterSeq: 0,
};

const stored = () => sessionStorage.getItem(PENDING_SENDS_KEY);
const seed = (value: unknown) => sessionStorage.setItem(PENDING_SENDS_KEY, JSON.stringify(value));

beforeEach(() => {
  sessionStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
  sessionStorage.clear();
});

test("load keeps only well-formed records with exactly their seven fields under the same user id", () => {
  seed({
    userId: "test-user",
    sends: {
      "bot-one": { ...RECORD, phase: "refused", extra: "dropped" },
      "bot-two": SITE_RECORD,
      "bot/three": RECORD,
      "bot-blank": { ...RECORD, text: "   " },
      "bot-long": { ...RECORD, text: "a".repeat(4001) },
      "bot-nonce": { ...RECORD, nonce: "not a nonce" },
      "bot-model": { ...RECORD, options: { model: "" } },
      "bot-effort": { ...RECORD, options: { effort: "maximum" } },
      "bot-approve": { ...RECORD, options: { autoApprove: "yes" } },
      "bot-options": { ...RECORD, options: null },
      "bot-site": { ...RECORD, site: 5 },
      "bot-answering": { ...RECORD, answering: { blockId: "test-block", selected: [0.5] } },
      "bot-started": { ...RECORD, startedAt: "soon" },
      "bot-after": { ...RECORD, afterSeq: -1 },
      "bot-null": null,
    },
  });
  const records = loadPendingSends("test-user");
  expect(records).toEqual({ "bot-one": RECORD, "bot-two": SITE_RECORD });
  expect(Object.keys(records["bot-one"] ?? {}).sort()).toEqual(
    ["afterSeq", "nonce", "options", "startedAt", "text"].sort(),
  );
  expect(Object.keys(records["bot-two"] ?? {})).toHaveLength(7);
});

test("load survives a throwing getItem and invalid JSON", () => {
  sessionStorage.setItem(PENDING_SENDS_KEY, "not-json");
  expect(loadPendingSends("test-user")).toEqual({});
  expect(stored()).toBeNull();
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
    throw new Error("Blocked");
  });
  vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
    throw new Error("Blocked");
  });
  expect(loadPendingSends("test-user")).toEqual({});
});

test("a value stored under another user id is removed and reads empty", () => {
  seed({ userId: "test-other-user", sends: { "bot-one": RECORD } });
  expect(loadPendingSends("test-user")).toEqual({});
  expect(stored()).toBeNull();
  seed({ userId: "test-user", sends: [RECORD] });
  expect(loadPendingSends("test-user")).toEqual({});
  expect(stored()).toBeNull();
  seed([RECORD]);
  expect(loadPendingSends("test-user")).toEqual({});
  expect(stored()).toBeNull();
});

test("store writes the user id and the records' fields only, and removes the key when empty", () => {
  storePendingSends("test-user", {
    "bot-one": { ...RECORD, phase: "sending" } as PendingSend,
    "bot-two": SITE_RECORD,
  });
  expect(JSON.parse(stored() ?? "null")).toEqual({
    userId: "test-user",
    sends: { "bot-one": RECORD, "bot-two": SITE_RECORD },
  });
  storePendingSends("test-user", {});
  expect(stored()).toBeNull();
});

test("store swallows a throwing setItem", () => {
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("Blocked");
  });
  expect(() => storePendingSends("test-user", { "bot-one": RECORD })).not.toThrow();
  expect(stored()).toBeNull();
});

test("clear removes the key and swallows a throwing removeItem", () => {
  storePendingSends("test-user", { "bot-one": RECORD });
  clearPendingSends();
  expect(stored()).toBeNull();
  vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
    throw new Error("Blocked");
  });
  expect(() => clearPendingSends()).not.toThrow();
});

const message = (patch: Partial<Message>): Message => ({
  id: "test-message",
  seq: 4,
  role: "user",
  blocks: [{ kind: "text", text: RECORD.text }],
  createdAt: "2026-01-01T00:00:00.000Z",
  ...patch,
});

test("the matcher takes only the owner's own message with the record's words or site", () => {
  expect(matchesPendingSend(RECORD, message({}))).toBe(true);
  expect(matchesPendingSend(RECORD, message({ role: "bot" }))).toBe(false);
  expect(matchesPendingSend(RECORD, message({ scheduleId: "test-schedule" }))).toBe(false);
  expect(
    matchesPendingSend(
      RECORD,
      message({
        blocks: [
          {
            kind: "text",
            text: RECORD.text,
            marketingReceipt: { blockId: "test-block", version: 1, decisions: [] },
          } as never,
        ],
      }),
    ),
  ).toBe(false);
  expect(
    matchesPendingSend(
      RECORD,
      message({
        blocks: [
          {
            kind: "text",
            text: RECORD.text,
            appReceipt: { blockId: "test-block", appId: "linkedin", action: "continue" },
          } as never,
        ],
      }),
    ),
  ).toBe(false);
  expect(matchesPendingSend(RECORD, message({ blocks: [{ kind: "text", text: "Other" }] }))).toBe(
    false,
  );
  expect(matchesPendingSend(RECORD, message({ blocks: [] }))).toBe(false);
  // A site send matches its site block only, never words that read the same.
  const site = message({ blocks: [{ kind: "site", url: "https://acme.example/" }] });
  expect(matchesPendingSend(SITE_RECORD, site)).toBe(true);
  expect(
    matchesPendingSend(
      SITE_RECORD,
      message({ blocks: [{ kind: "text", text: SITE_RECORD.text }] }),
    ),
  ).toBe(false);
  expect(matchesPendingSend(RECORD, site)).toBe(false);
  expect(
    matchesPendingSend(
      SITE_RECORD,
      message({ blocks: [{ kind: "site", url: "https://other.example/" }] }),
    ),
  ).toBe(false);
});

test.each([
  ["BAD_REQUEST", 400, "refused"],
  ["NOT_FOUND", 404, "refused"],
  ["CONFLICT", 409, "refused"],
  ["RUN_ACTIVE", 409, "refused"],
  ["SEND_MISMATCH", 409, "refused"],
  ["FORBIDDEN", 403, "refused"],
  ["PAYLOAD_TOO_LARGE", 413, "refused"],
  ["SUBSCRIPTION_REQUIRED", 402, "deferred"],
  ["ARCHIVED", 409, "deferred"],
  ["UNAUTHORIZED", 401, "deferred"],
  ["INTERNAL_SERVER_ERROR", 500, "unknown"],
  // A proxy's answer, or the client's reading of a body it could not parse, says nothing of
  // an earlier try the server may have kept.
  ["TIMEOUT", 408, "unknown"],
  ["TOO_MANY_REQUESTS", 429, "unknown"],
  ["CLIENT_CLOSED_REQUEST", 499, "unknown"],
  ["UNPROCESSABLE_CONTENT", 422, "unknown"],
  ["MALFORMED_ORPC_ERROR_RESPONSE", 418, "unknown"],
] as const)("a %s (%i) answer is %s", (code, status, outcome) => {
  expect(classifySendError(new ORPCError(code, { status }))).toBe(outcome);
});

test("a retry is refused only by the API's own answer, never by a front end's 4xx", () => {
  // What oRPC makes of a 4xx whose body was not the API's: the common code for its status.
  const foreign = (code: string, status: number) =>
    new ORPCError(code, {
      status,
      data: { status, headers: { "content-type": "text/html" }, body: "<html>Not found</html>" },
    });
  for (const [code, status] of [
    ["BAD_REQUEST", 400],
    ["FORBIDDEN", 403],
    ["NOT_FOUND", 404],
    ["CONFLICT", 409],
    ["PAYLOAD_TOO_LARGE", 413],
  ] as const) {
    // A fresh first attempt was the only one: nothing the server holds is lost by refusing it.
    expect(classifySendError(foreign(code, status))).toBe("refused");
    expect(classifySendError(foreign(code, status), true)).toBe("unknown");
    // The API's own answer refuses a retry as it does a first try.
    expect(classifySendError(new ORPCError(code, { status }), true)).toBe("refused");
  }
  // Codes only the API's typed errors carry count only when the API declared them.
  for (const code of ["RUN_ACTIVE", "SEND_MISMATCH"]) {
    expect(classifySendError(new ORPCError(code, { status: 409 }), true)).toBe("unknown");
    expect(classifySendError(new ORPCError(code, { status: 409, defined: true }), true)).toBe(
      "refused",
    );
  }
  expect(classifySendError(new ORPCError("ARCHIVED", { status: 409 }), true)).toBe("deferred");
});

test("anything that is not a typed 4xx answer is unknown", () => {
  expect(classifySendError(new TypeError("Failed to fetch"))).toBe("unknown");
  expect(classifySendError(new DOMException("Aborted", "AbortError"))).toBe("unknown");
  expect(classifySendError(new ORPCError("RUN_ACTIVE"))).toBe("unknown");
  expect(classifySendError(undefined)).toBe("unknown");
});
