import type { Bot, Message, SystemStatus } from "@hush/contracts";
import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { beforeEach, expect, test, vi } from "vitest";
import { COMPOSER_SETTINGS_DEFAULTS } from "./lib/composer-settings";
import type { BotChat } from "./lib/workspace-store";
import { emptyBotChat } from "./lib/workspace-store";
import { AUTOPILOT_ON, ROW_ARTICLES_OFF, ROW_X_ON } from "./test-autopilot";
import { CONNECTIONS, DESTINATIONS, MARKETING_PUBLISH } from "./test-marketing";
import { ENTITLED_ME } from "./test-support";
import { WorkspaceStage } from "./WorkspaceStage";

const connections = vi.hoisted(() => ({ list: vi.fn() }));
const feed = vi.hoisted(() => ({ get: vi.fn() }));
const grants = vi.hoisted(() => ({ list: vi.fn() }));
const autopilot = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("./lib/rpc", () => ({ rpc: { connections, feed, grants, autopilot } }));

const CMO: Bot = {
  id: "test-stage-cmo",
  name: "CMO",
  description: "Runs marketing.",
  character: "hush",
  templateId: "cmo",
  templateSetup: "ready",
  templateSpaceId: "test-marketing-space",
  createdAt: "2026-01-01T00:00:00.000Z",
};
const TASK: Bot = {
  id: "test-stage-task",
  name: "Launch",
  description: "",
  character: "hush",
  parentBotId: CMO.id,
  createdAt: "2026-01-02T00:00:00.000Z",
};
const SYSTEM = {
  modelConnected: true,
  model: "local-test",
  models: [],
  computers: { cloud: "none", host: "none", egress: false },
} as unknown as SystemStatus;

/** A task chat holding a publish card and nothing that names a brief or a site. */
function taskChat(): BotChat {
  const message: Message = {
    id: "test-message",
    seq: 1,
    role: "bot",
    blocks: [structuredClone(MARKETING_PUBLISH)],
    createdAt: TASK.createdAt,
  };
  return { ...emptyBotChat(), messages: [message], cursor: 1, run: null, loaded: true };
}

beforeEach(() => {
  vi.resetAllMocks();
  grants.list.mockResolvedValue({ grants: [] });
  connections.list.mockResolvedValue({ connections: CONNECTIONS, destinations: DESTINATIONS });
  feed.get.mockResolvedValue({
    waiting: [],
    shipped: [],
    runsToday: 0,
    runsCap: 40,
    editFreeRate: null,
    brand: { product: "Example Co", siteUrl: "https://example.com" },
  });
});

test("a CMO's task chat previews its posts as the CMO's brand", async () => {
  const noop = () => {};
  render(() => (
    <WorkspaceStage
      me={ENTITLED_ME}
      bot={TASK}
      parent={CMO}
      stageView="chat"
      chat={taskChat()}
      chatFailed={false}
      system={SYSTEM}
      locked={false}
      counts={null}
      draftOf={() => undefined}
      onDraft={noop}
      composerSettingsOf={() => ({ ...COMPOSER_SETTINGS_DEFAULTS })}
      onComposerSettings={noop}
      voiceReply={undefined}
      companionBots={[]}
      previews={{}}
      listed
      listFailed={false}
      headingRef={noop}
      onPlans={noop}
      onReportCount={noop}
      onRefreshKitCounts={noop}
      onShowView={noop}
      onSpaces={noop}
      onOpenPage={noop}
      onRetryTemplateSetup={async () => CMO}
      onRetryChat={noop}
      onSend={async () => {}}
      onVoiceSend={async () => {}}
      onAnswer={async () => true}
      onMarketingResponse={async () => true}
      onOpenApp={async () => true}
      onAppResponse={async () => true}
      onRetryResearch={async () => {}}
      onOpenReview={noop}
      reviewActive
      revealIntro={undefined}
      onIntroRevealed={noop}
      onStop={noop}
      onRestore={async () => {}}
      onSkills={noop}
      onConnectApps={noop}
      onOpenBot={noop}
      onCreateBot={noop}
    />
  ));
  // The card's line in the conversation; the tray on the composer offers it too.
  const log = within(screen.getByRole("log"));
  fireEvent.click(log.getByRole("button", { name: /^Ready to publish v\d/ }));
  const pane = within(screen.getByRole("dialog", { name: "Ready to publish" }));
  const x = pane.getByRole("figure", { name: "X post preview" });
  await waitFor(() => expect(x.querySelector(".post-name")?.textContent).toBe("Example Co"));
  // The brand is the root CMO's: read from its feed, its icon asked for under it.
  expect(feed.get).toHaveBeenCalledWith({ botId: CMO.id });
  expect(feed.get.mock.calls.every(([request]) => request.botId === CMO.id)).toBe(true);
  expect(x.querySelector(".post-avatar img")?.getAttribute("src")).toBe(
    `/site-icon/${CMO.id}/example.com`,
  );
});

test("the Feed's Autopilot card reads the model state and opens Connections, the computer and plans", async () => {
  const noop = () => {};
  const onOpenConnections = vi.fn();
  const onOpenComputer = vi.fn();
  const onPlans = vi.fn();
  autopilot.get.mockResolvedValue({
    ...structuredClone(AUTOPILOT_ON),
    rows: [ROW_X_ON, { ...ROW_ARTICLES_OFF, destinations: [] }],
    blocked: [
      { slot: "content", outcome: "human_check", at: "2026-10-12T09:00:00.000Z" },
      { slot: "social", outcome: "needs_plan", at: "2026-10-12T09:00:00.000Z" },
    ],
  });
  render(() => (
    <WorkspaceStage
      me={ENTITLED_ME}
      bot={CMO}
      parent={undefined}
      stageView="feed"
      chat={null}
      chatFailed={false}
      system={{ ...SYSTEM, modelConnected: false }}
      locked={false}
      counts={null}
      draftOf={() => undefined}
      onDraft={noop}
      composerSettingsOf={() => ({ ...COMPOSER_SETTINGS_DEFAULTS })}
      onComposerSettings={noop}
      voiceReply={undefined}
      companionBots={[]}
      previews={{}}
      listed
      listFailed={false}
      headingRef={noop}
      onPlans={onPlans}
      onReportCount={noop}
      onRefreshKitCounts={noop}
      onShowView={noop}
      onSpaces={noop}
      onOpenPage={noop}
      onOpenConnections={onOpenConnections}
      onOpenComputer={onOpenComputer}
      onRetryTemplateSetup={async () => CMO}
      onRetryChat={noop}
      onSend={async () => {}}
      onVoiceSend={async () => {}}
      onAnswer={async () => true}
      onMarketingResponse={async () => true}
      onOpenApp={async () => true}
      onAppResponse={async () => true}
      onRetryResearch={async () => {}}
      onOpenReview={noop}
      reviewActive={false}
      revealIntro={undefined}
      onIntroRevealed={noop}
      onStop={noop}
      onRestore={async () => {}}
      onSkills={noop}
      onConnectApps={noop}
      onOpenBot={noop}
      onCreateBot={noop}
    />
  ));
  fireEvent.click(await screen.findByRole("button", { name: "Feed controls" }));
  const card = within(await screen.findByRole("region", { name: /^Autopilot/ }));
  expect(
    card.getByText("No model is connected, so nothing new is written. Queued posts still go out."),
  ).toBeTruthy();
  fireEvent.click(card.getByRole("button", { name: "Connect" }));
  expect(onOpenConnections).toHaveBeenCalledExactlyOnceWith(CMO.id, undefined, "feed");
  fireEvent.click(card.getByRole("button", { name: "Open computer" }));
  expect(onOpenComputer).toHaveBeenCalledOnce();
  fireEvent.click(card.getByRole("button", { name: "See plans" }));
  expect(onPlans).toHaveBeenCalledOnce();
});
