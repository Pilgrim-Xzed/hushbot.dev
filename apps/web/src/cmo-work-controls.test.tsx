import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { beforeEach, expect, test, vi } from "vitest";
import { CmoWorkControls } from "./CmoWorkControls";
import { MarketingReviewProvider } from "./MarketingReview";
import { AUTOPILOT_OFF, AUTOPILOT_ON, ROW_X_OFF } from "./test-autopilot";
import { DESTINATIONS } from "./test-marketing";
import { flush } from "./test-solid";

const autopilot = vi.hoisted(() => ({
  get: vi.fn(),
  pause: vi.fn(),
  resume: vi.fn(),
  allow: vi.fn(),
}));
const connections = vi.hoisted(() => ({ list: vi.fn() }));
vi.mock("./lib/rpc", () => ({ rpc: { autopilot, connections } }));
beforeEach(() => {
  vi.resetAllMocks();
  autopilot.get.mockResolvedValue(structuredClone(AUTOPILOT_OFF));
  connections.list.mockResolvedValue({ connections: [], destinations: DESTINATIONS });
});
function show(intent: "autopilot" | "review" = "autopilot") {
  const connect = vi.fn();
  render(() => (
    <MarketingReviewProvider scope="test-cmo">
      <CmoWorkControls
        botId="test-cmo"
        intent={intent}
        modelConnected
        onOpenConnections={connect}
        onOpenPlans={() => {}}
      />
    </MarketingReviewProvider>
  ));
  return connect;
}

test("creation intent remains setting up until actual scheduled work or a publishing mandate exists", async () => {
  show();
  const trigger = await screen.findByRole("button", {
    name: "Work controls: Autopilot · Setting up",
  });
  expect(connections.list).not.toHaveBeenCalled();
  fireEvent.click(trigger);
  const dialog = within(await screen.findByRole("dialog", { name: "Work controls" }));
  expect(dialog.getByText("Preparing your product brief and work schedule.")).toBeTruthy();
  expect(dialog.getByRole("button", { name: "Turn on" })).toBeTruthy();
  expect(autopilot.allow).not.toHaveBeenCalled();
  expect(connections.list).toHaveBeenCalledExactlyOnceWith({ botId: "test-cmo" });
  autopilot.get.mockResolvedValue(structuredClone(AUTOPILOT_ON));
  fireEvent(window, new Event("focus"));
  await waitFor(() => expect(trigger.textContent).toContain("Autopilot on"));
});

test("scheduled preparation shows autopilot on without allowing any publishing", async () => {
  autopilot.get.mockResolvedValue({
    ...structuredClone(AUTOPILOT_OFF),
    work: { enabledSchedules: 3, nextRunAt: "2026-10-14T09:00:00.000Z" },
  });
  show();
  fireEvent.click(await screen.findByRole("button", { name: "Work controls: Autopilot on" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Work controls" }));
  expect(dialog.getByText(/Preparing on schedule/)).toBeTruthy();
  expect(
    dialog.getByText(/Publishing stays off until you allow a destination and limits/),
  ).toBeTruthy();
  expect(dialog.queryByText(/Preparing your product brief/)).toBeNull();
  expect(dialog.getByRole("button", { name: "Turn on" })).toBeTruthy();
  expect(autopilot.allow).not.toHaveBeenCalled();
});

test("completed setup with no enabled schedules stays off instead of preparing again", async () => {
  autopilot.get.mockResolvedValue({
    ...structuredClone(AUTOPILOT_OFF),
    work: { enabledSchedules: 0, nextRunAt: null, setupPending: false },
  });
  show();
  fireEvent.click(await screen.findByRole("button", { name: "Work controls: Recurring work off" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Work controls" }));
  expect(dialog.queryByText(/Preparing your product brief/)).toBeNull();
  expect(screen.queryByRole("button", { name: /Work controls:.*Setting up/ })).toBeNull();
  expect(autopilot.allow).not.toHaveBeenCalled();
});

test("authoritative pending setup does not depend on an older local preference", async () => {
  autopilot.get.mockResolvedValue({
    ...structuredClone(AUTOPILOT_OFF),
    work: { enabledSchedules: 0, nextRunAt: null, setupPending: true },
  });
  show("review");
  fireEvent.click(
    await screen.findByRole("button", { name: "Work controls: Autopilot · Setting up" }),
  );
  const dialog = within(await screen.findByRole("dialog", { name: "Work controls" }));
  expect(dialog.getByText("Preparing your product brief and work schedule.")).toBeTruthy();
});

test("review mode remains prepare for review after a once-only plan", async () => {
  autopilot.get.mockResolvedValue({
    ...structuredClone(AUTOPILOT_OFF),
    work: { enabledSchedules: 0, nextRunAt: null, setupPending: false },
  });
  show("review");
  fireEvent.click(await screen.findByRole("button", { name: "Work controls: Prepare for review" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Work controls" }));
  expect(dialog.queryByText(/Preparing your product brief/)).toBeNull();
});

test("publishing pause does not claim that scheduled preparation is paused", async () => {
  autopilot.get.mockResolvedValue({
    ...structuredClone(AUTOPILOT_OFF),
    settings: { ...AUTOPILOT_OFF.settings, pausedAt: "2026-10-13T10:00:00.000Z" },
    work: { enabledSchedules: 3, nextRunAt: "2026-10-14T09:00:00.000Z" },
  });
  show();
  fireEvent.click(await screen.findByRole("button", { name: "Work controls: Autopilot on" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Work controls" }));
  expect(dialog.getByText(/Preparing on schedule/)).toBeTruthy();
  expect(dialog.getByText("Publishing paused. Nothing goes out on its own.")).toBeTruthy();
  expect(dialog.getByRole("button", { name: "Resume publishing" })).toBeTruthy();
  expect(autopilot.resume).not.toHaveBeenCalled();
});

test("the native panel targets the exact app and full pause changes status only after confirmation", async () => {
  autopilot.get.mockResolvedValue({
    ...structuredClone(AUTOPILOT_OFF),
    rows: [{ ...ROW_X_OFF, destinations: [] }],
  });
  const connect = show();
  fireEvent.click(await screen.findByRole("button", { name: /Work controls: Autopilot/ }));
  const dialog = within(await screen.findByRole("dialog", { name: "Work controls" }));
  fireEvent.click(dialog.getByRole("button", { name: "Connect" }));
  expect(connect).toHaveBeenCalledExactlyOnceWith("x");
  let finish: ((value: typeof AUTOPILOT_OFF) => void) | undefined;
  autopilot.pause.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  fireEvent.click(dialog.getByRole("button", { name: "Pause all work" }));
  expect(screen.queryByRole("button", { name: "Work controls: All work paused" })).toBeNull();
  finish?.({
    ...AUTOPILOT_OFF,
    settings: { ...AUTOPILOT_OFF.settings, workPausedAt: "2026-10-13T10:00:00.000Z" },
  });
  await flush(3);
  expect(screen.getByRole("button", { name: "Work controls: All work paused" })).toBeTruthy();
  expect(autopilot.pause).toHaveBeenCalledExactlyOnceWith({ botId: "test-cmo", work: "all" });
});
