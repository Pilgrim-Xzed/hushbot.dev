import type { AutopilotScope, AutopilotView } from "@hush/contracts";
import { CONSENT_INTRO, CONSENT_VERSION } from "@hush/contracts";
import { ORPCError } from "@orpc/client";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { beforeEach, expect, test, vi } from "vitest";
import { AutopilotSheet } from "./AutopilotSheet";
import { allowEndsOn, minuteLabel } from "./lib/autopilot";
import {
  AUTOPILOT_NOW,
  AUTOPILOT_OFF,
  AUTOPILOT_ON,
  ROW_ARTICLES_OFF,
  ROW_X_OFF,
} from "./test-autopilot";

const autopilot = vi.hoisted(() => ({ allow: vi.fn(), turnOff: vi.fn() }));
vi.mock("./lib/rpc", () => ({ rpc: { autopilot } }));

const BOT_ID = "test-cmo";
const NOW = AUTOPILOT_NOW;
const ZONE = "UTC";

function renderSheet(
  view: AutopilotView,
  options: { scopes?: AutopilotScope[]; title?: string; canTurnOff?: boolean } = {},
) {
  const onView = vi.fn();
  const onClose = vi.fn();
  render(() => (
    <AutopilotSheet
      botId={BOT_ID}
      view={view}
      scopes={options.scopes ?? ["x_posts", "cms_publish"]}
      title={options.title ?? "Turn on autopilot"}
      canTurnOff={options.canTurnOff ?? false}
      now={NOW}
      timeZone={ZONE}
      onView={onView}
      onClose={onClose}
    />
  ));
  const sheet = within(screen.getByRole("dialog", { name: options.title ?? "Turn on autopilot" }));
  return { onView, onClose, sheet };
}

const linesOf = (sheet: ReturnType<typeof within>, index: number) =>
  [...sheet.getAllByRole("group")[index]!.querySelectorAll(".autopilot-lines > li")].map(
    (line) => line.textContent,
  );
const pick = (sheet: ReturnType<typeof within>, label: string, index: number, value: string) =>
  fireEvent.change(sheet.getAllByRole("combobox", { name: label })[index]!, { target: { value } });

beforeEach(() => {
  vi.resetAllMocks();
});

test("the consent text, per channel, from the defaults", () => {
  const { sheet } = renderSheet(AUTOPILOT_OFF);
  expect(sheet.getByText(CONSENT_INTRO)).toBeTruthy();
  const quiet = `${minuteLabel(1260)}–${minuteLabel(480)}`;
  expect(linesOf(sheet, 0)).toEqual([
    "Original posts and threads from your plan. No replies, likes, follows, reposts or messages.",
    `Up to 2 a day, at least 3 h apart, never ${quiet}.`,
    "Each waits 2 h in Going out, where you can stop or edit it.",
    "Up to $5 in X fees every 30 days.",
  ]);
  expect(linesOf(sheet, 1)).toEqual([
    "Live articles from your Space.",
    `Up to 1 a day, never ${quiet}.`,
    "Each waits 4 h in Going out, where you can stop or edit it.",
    "Take down puts it back to draft.",
  ]);
  // One blog: named, no picker.
  expect(sheet.getByText("Morrow blog")).toBeTruthy();
  expect(sheet.queryByRole("combobox", { name: "Blog" })).toBeNull();
  expect(sheet.queryByRole("combobox", { name: "X account" })).toBeNull();
  expect(
    sheet.getByText(
      `Ends ${allowEndsOn({ timeZone: ZONE, now: NOW })}. Pause or turn off any time.`,
    ),
  ).toBeTruthy();
  // No first post line: the owner already published on both.
  expect(sheet.queryByText(/first .* waits for your tap/)).toBeNull();
});

test("the lines follow the selects as they change", () => {
  const { sheet } = renderSheet(AUTOPILOT_OFF);
  pick(sheet, "A day", 0, "1");
  pick(sheet, "Waits", 0, "30");
  pick(sheet, "Fees", 0, "2000000");
  const quiet = `${minuteLabel(1260)}–${minuteLabel(480)}`;
  expect(linesOf(sheet, 0)).toEqual([
    "Original posts and threads from your plan. No replies, likes, follows, reposts or messages.",
    `Up to 1 a day, never ${quiet}.`,
    "Each waits 30 min in Going out, where you can stop or edit it.",
    "Up to $20 in X fees every 30 days.",
  ]);
  pick(sheet, "A day", 1, "2");
  expect(linesOf(sheet, 1)[1]).toBe(`Up to 2 a day, at least 12 h apart, never ${quiet}.`);
});

test("equal quiet hours read as none, and the lines drop the quiet range", () => {
  const { sheet } = renderSheet(AUTOPILOT_OFF);
  fireEvent.change(sheet.getByRole("combobox", { name: "Quiet to" }), {
    target: { value: "1260" },
  });
  expect(sheet.getByText("No quiet hours")).toBeTruthy();
  expect(linesOf(sheet, 0)[1]).toBe("Up to 2 a day, at least 3 h apart.");
  expect(linesOf(sheet, 1)[1]).toBe("Up to 1 a day.");
});

test("Allow sends each checked channel, the consent version, and quiet hours only when moved", async () => {
  autopilot.allow.mockResolvedValue(structuredClone(AUTOPILOT_ON));
  const { sheet, onView, onClose } = renderSheet(AUTOPILOT_OFF);
  fireEvent.click(sheet.getByRole("button", { name: "Allow" }));
  await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  expect(autopilot.allow).toHaveBeenCalledExactlyOnceWith({
    botId: BOT_ID,
    consentVersion: CONSENT_VERSION,
    mandates: [
      {
        scope: "x_posts",
        destinationId: "conn-x:me",
        cap: 2,
        holdMinutes: 120,
        feeCapMillicents: 500_000,
      },
      { scope: "cms_publish", destinationId: "conn-wp:site", cap: 1, holdMinutes: 240 },
    ],
  });
  expect(onView).toHaveBeenCalledExactlyOnceWith(AUTOPILOT_ON);
});

test("unchecking a channel leaves it out of the Allow; with none checked, nothing to allow", async () => {
  autopilot.allow.mockResolvedValue(structuredClone(AUTOPILOT_ON));
  const { sheet } = renderSheet(AUTOPILOT_OFF);
  fireEvent.click(sheet.getByRole("checkbox", { name: "X" }));
  fireEvent.change(sheet.getByRole("combobox", { name: "Quiet from" }), {
    target: { value: "1320" },
  });
  fireEvent.click(sheet.getByRole("button", { name: "Allow" }));
  await waitFor(() => expect(autopilot.allow).toHaveBeenCalledOnce());
  expect(autopilot.allow).toHaveBeenCalledWith({
    botId: BOT_ID,
    consentVersion: CONSENT_VERSION,
    mandates: [{ scope: "cms_publish", destinationId: "conn-wp:site", cap: 1, holdMinutes: 240 }],
    quietFrom: 1320,
    quietTo: 480,
  });
  fireEvent.click(sheet.getByRole("checkbox", { name: "Articles on" }));
  expect(sheet.getByRole<HTMLButtonElement>("button", { name: "Allow" }).disabled).toBe(true);
});

test("two X accounts: a picker of each with when it was connected, the newest first chosen", async () => {
  autopilot.allow.mockResolvedValue(structuredClone(AUTOPILOT_ON));
  const view: AutopilotView = {
    ...AUTOPILOT_OFF,
    rows: [
      {
        ...ROW_X_OFF,
        destinations: [
          ...ROW_X_OFF.destinations,
          { id: "conn-x2:me", name: "X", connectedAt: "2026-10-11T08:00:00.000Z" },
        ],
      },
    ],
  };
  const { sheet } = renderSheet(view, { scopes: ["x_posts"], title: "X autopilot" });
  const picker = sheet.getByRole<HTMLSelectElement>("combobox", { name: "X account" });
  expect(picker.value).toBe("conn-x2:me");
  expect([...picker.options].map((option) => option.textContent)).toEqual([
    expect.stringMatching(/^X · connected (3 Oct|Oct 3)$/),
    expect.stringMatching(/^X · connected (11 Oct|Oct 11)$/),
  ]);
  fireEvent.change(picker, { target: { value: "conn-x:me" } });
  fireEvent.click(sheet.getByRole("button", { name: "Allow" }));
  await waitFor(() => expect(autopilot.allow).toHaveBeenCalledOnce());
  expect(autopilot.allow.mock.calls[0]?.[0].mandates[0].destinationId).toBe("conn-x:me");
});

test("a channel's first post waits for the owner's tap, and the sheet says so", () => {
  const view: AutopilotView = {
    ...AUTOPILOT_OFF,
    rows: [
      { ...ROW_X_OFF, firstPostNeeded: true },
      { ...ROW_ARTICLES_OFF, firstPostNeeded: true },
    ],
  };
  const { sheet } = renderSheet(view);
  expect(sheet.getByText("Your first X post waits for your tap.")).toBeTruthy();
  expect(sheet.getByText("Your first article waits for your tap.")).toBeTruthy();
  fireEvent.click(sheet.getByRole("checkbox", { name: "X" }));
  expect(sheet.queryByText("Your first X post waits for your tap.")).toBeNull();
});

test("Change starts from the live mandate, without checkboxes, and can turn it off", async () => {
  autopilot.turnOff.mockResolvedValue(structuredClone(AUTOPILOT_OFF));
  const { sheet, onView, onClose } = renderSheet(AUTOPILOT_ON, {
    scopes: ["cms_publish"],
    title: "Articles autopilot",
    canTurnOff: true,
  });
  expect(sheet.queryByRole("checkbox")).toBeNull();
  expect(sheet.getByRole<HTMLSelectElement>("combobox", { name: "Waits" }).value).toBe("240");
  fireEvent.click(sheet.getByRole("button", { name: "Turn off Articles" }));
  await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  expect(autopilot.turnOff).toHaveBeenCalledExactlyOnceWith({
    botId: BOT_ID,
    scope: "cms_publish",
  });
  expect(onView).toHaveBeenCalledExactlyOnceWith(AUTOPILOT_OFF);
});

test("a refused account and any other failure read in fixed words; the sheet stays", async () => {
  autopilot.allow.mockRejectedValueOnce(
    new ORPCError("MANDATE_REFUSED", { status: 400, message: "provider detail" }),
  );
  const { sheet, onClose } = renderSheet(AUTOPILOT_OFF);
  fireEvent.click(sheet.getByRole("button", { name: "Allow" }));
  expect((await sheet.findByRole("alert")).textContent).toBe(
    "That account can’t run on autopilot.",
  );
  autopilot.allow.mockRejectedValueOnce(new Error("offline"));
  fireEvent.click(sheet.getByRole("button", { name: "Allow" }));
  await waitFor(() =>
    expect(sheet.getByRole("alert").textContent).toBe("Couldn’t turn it on. Try again."),
  );
  expect(onClose).not.toHaveBeenCalled();
  expect(document.body.textContent).not.toContain("provider detail");
});

test("focus starts on the first choice, never on Allow", () => {
  const first = renderSheet(AUTOPILOT_OFF).sheet;
  expect(document.activeElement).toBe(first.getAllByRole("checkbox")[0]);
  cleanup();
  const change = renderSheet(AUTOPILOT_ON, { scopes: ["x_posts"], title: "X autopilot" }).sheet;
  expect(document.activeElement).toBe(change.getByRole("combobox", { name: "A day" }));
});
