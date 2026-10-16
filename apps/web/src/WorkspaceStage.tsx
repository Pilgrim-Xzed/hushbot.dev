import type {
  Bot,
  ChatPreview,
  ComputerAppId,
  ConnectionProvider,
  MarketingItem,
  Me,
  Message,
  SystemStatus,
} from "@hush/contracts";
import type { JSX } from "solid-js";
import { Match, Show, Switch } from "solid-js";
import type { OpenRequestedApp, RespondToAppRequest } from "./AppRequestCard";
import { ChatDocuments } from "./ChatDocuments";
import { ChatStarters } from "./ChatStarters";
import type { AnswerQuestion } from "./ChatThread";
import { ChatThread } from "./ChatThread";
import { CmoFeed } from "./CmoFeed";
import { CmoSetupBar, cmoReady } from "./CmoSpaceEntry";
import { CmoWorkControls } from "./CmoWorkControls";
import { CodingWorkflow } from "./CodingWorkflow";
import { ComposerMascot } from "./ComposerMascot";
import type { ConnectionReviewRequest } from "./ConnectionReview";
import { ConnectionReview } from "./ConnectionReview";
import { CMO_WORKFLOWS } from "./cmo-workflows";
import { Dashboard } from "./Dashboard";
import { botArt } from "./lib/bot-identity";
import { hasConversation, isRunActive } from "./lib/chat-state";
import type { ComposerSettings } from "./lib/composer-settings";
import { latestContextTokens } from "./lib/composer-settings";
import { Keyed } from "./lib/solid";
import type { StageView, ViewCounts } from "./lib/types";
import type { BotChat } from "./lib/workspace-store";
import type { RespondToMarketing } from "./MarketingCard";
import { marketingIdentity } from "./MarketingCard";
import { MarketingReviewProvider, MarketingTray } from "./MarketingReview";
import type { StopPhase } from "./MessageComposer";
import { MessageComposer } from "./MessageComposer";
import { ScheduleView } from "./ScheduleView";
import { SkillsView } from "./SkillsView";
import { ThreadOrigin } from "./ThreadOrigin";

/** The selected bot's schedule and skill counts; null while unknown. */
export type SelectionCounts = { botId: string } & ViewCounts;

type WorkspaceStageProps = {
  me: Me;
  bot: Bot | undefined;
  /**
   * The selected bot's header rows. They sit in the chat column, so a pane
   * opened beside the chat runs from the top and the header ends at the
   * chat's edge; the overview has none.
   */
  header?: JSX.Element;
  /** The bot's parent for a task session; the bot itself otherwise. */
  parent: Bot | undefined;
  stageView: StageView;
  chat: BotChat | null;
  chatFailed: boolean;
  system: SystemStatus | null;
  locked: boolean;
  counts: SelectionCounts | null;
  draftOf: (botId: string) => string | undefined;
  onDraft: (botId: string, value: string) => void;
  /** What the composer invites while the bot waits on something in particular. */
  composerPlaceholder?: string;
  /** How the bot's replies run: approval, model and effort. */
  composerSettingsOf: (botId: string) => ComposerSettings;
  onComposerSettings: (botId: string, patch: Partial<ComposerSettings>) => void;
  voiceReply: { id: string; text: string } | undefined;
  companionBots: readonly Bot[];
  previews: Record<string, ChatPreview>;
  listed: boolean;
  listFailed: boolean;
  headingRef: (element: HTMLHeadingElement) => void;
  onPlans: () => void;
  onReportCount: (botId: string, kind: keyof ViewCounts, count: number) => void;
  onRefreshKitCounts: (botId: string) => void;
  onShowView: (view: StageView) => void;
  onSpaces: () => void;
  /** Opens a page of a bot's bound workspace: an article proposal's own page. */
  onOpenPage: (spaceId: string, pageId: string) => void;
  spaceChanges?: number | undefined;
  /** Bumped per root CMO when one of its runs completed: its ledger reads again. */
  ledgerEpoch?: ((botId: string) => number) | undefined;
  /** Opens Connections for a bot: the Autopilot card's Connect and Reconnect. */
  onOpenConnections?:
    | ((botId: string, provider?: ConnectionProvider, returnTo?: "chat" | "feed") => void)
    | undefined;
  workControlsRequest?: number | undefined;
  feedControlsRequest?: number | undefined;
  onWorkControlsShown?: (() => void) | undefined;
  onFeedControlsShown?: (() => void) | undefined;
  connectionRequest?: ConnectionReviewRequest | undefined;
  onConnectionReturn?: (() => void) | undefined;
  /** Brings the bot's computer forward: where a scheduled run stopped for the owner. */
  onOpenComputer?: (() => void) | undefined;
  /** Opens a Feed item's composer on the bot's screen, where the workspace has a computer. */
  onOpenPost?: ((item: MarketingItem) => Promise<void>) | undefined;
  setupRequest?: { phase: "sending" | "failed"; retry: () => void } | undefined;
  /** The open chat's send on its way, waiting to retry, or refused; the composer says so. */
  pendingSend?:
    | {
        phase: "sending" | "unsent" | "refused";
        refusal?: "busy" | "failed";
        retry: () => void;
      }
    | undefined;
  onRetryTemplateSetup: (botId: string) => Promise<Bot>;
  onRetryChat: () => void;
  onSend: () => Promise<void>;
  onVoiceSend: (text: string) => Promise<void>;
  onRequestSeo?: ((botId: string, clientNonce: string) => Promise<void>) | undefined;
  onAnswer: AnswerQuestion;
  onMarketingResponse: RespondToMarketing;
  /** Opens an app's private sign-in on a bot's computer, as Connect apps does. */
  onConnectApp?: ((botId: string, appId: ComputerAppId) => void) | undefined;
  onOpenApp: OpenRequestedApp;
  onAppResponse: RespondToAppRequest;
  /** Hands the bot its owner's website again after a research run stopped short. */
  onRetryResearch: (url: string) => Promise<void>;
  onOpenReview: () => void;
  reviewActive: boolean;
  /** The bot created moments ago here, whose introduction is still to arrive. */
  revealIntro: string | undefined;
  onIntroRevealed: () => void;
  onStop: () => void;
  stopPhase?: StopPhase;
  /** Reinstates the open archived task; its composer offers it. */
  onRestore: (botId: string) => Promise<void>;
  onSkills: () => void;
  onConnectApps: () => void;
  /** Opens a separate chat with the bot (or its parent). */
  onSubTask?: () => void;
  subTaskBusy?: boolean;
  onReplyInThread?: (messageId: string) => Promise<void>;
  threadForMessage?: (messageId: string) => Bot | undefined;
  focusMessageId?: string;
  threadSource?: { name: string; message?: Message };
  onThreadSource?: (botId: string, messageId: string) => void;
  onOpenBot: (botId: string) => void;
  onCreateBot: () => void;
};

/** The stage: the bot's header over its schedule, skills or chat; the overview without a bot. */
export function WorkspaceStage(props: WorkspaceStageProps) {
  const waiting = () => !props.chatFailed && props.chat !== null && !hasConversation(props.chat);
  /** The open task is shelved: its chat reads only until it is restored. */
  const archived = () => props.bot?.archivedAt !== undefined;
  /** The CMO a chat works for: the bot itself, or a task session's parent. */
  const cmo = () => {
    const root = props.parent ?? props.bot;
    return root?.templateId === "cmo" ? root : undefined;
  };

  /** What the stage shows for the selected bot: the chat unless another view applies. */
  const botView = (): StageView => {
    if (props.stageView === "feed") return cmo() ? "feed" : "chat";
    return props.stageView;
  };

  return (
    <Show
      when={props.bot}
      fallback={
        <main class="stage dashboard-stage">
          <Dashboard
            workspaceName={props.me.team?.name}
            headingRef={(element) => props.headingRef(element)}
            bots={props.companionBots}
            previews={props.previews}
            loading={!props.listed}
            failed={props.listFailed}
            modelConnected={props.system?.modelConnected ?? false}
            onOpenBot={(id) => props.onOpenBot(id)}
            onCreateBot={() => props.onCreateBot()}
          />
        </main>
      }
    >
      {(bot) => (
        // One provider for every view of the bot, so the header keeps its place
        // in the chat column; only the chat shows a pane, and leaving it closes one.
        <MarketingReviewProvider
          scope={bot().id}
          botName={bot().name}
          identity={marketingIdentity(props.chat?.messages)}
          cmo={cmo()?.id}
          connectionSetup={{
            bot: props.parent ?? bot(),
            providers: props.system?.connections?.providers ?? [],
          }}
          onRequestSeo={props.onRequestSeo}
          onRefreshWorkCounts={props.onRefreshKitCounts}
          onOpenPage={props.onOpenPage}
          active={props.reviewActive && botView() === "chat"}
          onOpen={() => props.onOpenReview()}
        >
          {props.header}
          <main class="stage workspace-stage">
            <Switch>
              <Match when={botView() === "schedule"}>
                <Keyed by={() => bot().id}>
                  {() => (
                    <ScheduleView
                      bot={bot()}
                      locked={props.locked}
                      models={props.system?.models ?? []}
                      onPlans={() => props.onPlans()}
                      onCount={(count) => props.onReportCount(bot().id, "schedules", count)}
                    />
                  )}
                </Keyed>
              </Match>
              <Match when={botView() === "feed" ? cmo() : undefined}>
                {(root) => (
                  <Keyed by={() => root().id}>
                    {() => (
                      <CmoFeed
                        bot={root()}
                        epoch={props.ledgerEpoch?.(root().id)}
                        controlsRequest={props.feedControlsRequest}
                        onControlsShown={props.onFeedControlsShown}
                        onOpenPage={
                          root().templateSpaceId
                            ? (pageId) => props.onOpenPage(root().templateSpaceId!, pageId)
                            : undefined
                        }
                        // Unknown until the status loads: no "no model" line meanwhile.
                        modelConnected={props.system ? props.system.modelConnected : true}
                        onOpenConnections={
                          props.onOpenConnections
                            ? (provider) => props.onOpenConnections?.(root().id, provider, "feed")
                            : undefined
                        }
                        onOpenComputer={props.onOpenComputer}
                        onOpenPlans={() => props.onPlans()}
                        onOpenPost={props.onOpenPost}
                      />
                    )}
                  </Keyed>
                )}
              </Match>
              <Match when={botView() === "skills"}>
                <Keyed by={() => (props.parent ?? bot()).id}>
                  {() => (
                    <SkillsView
                      bot={props.parent ?? bot()}
                      locked={props.locked}
                      onPlans={() => props.onPlans()}
                      onBack={() => props.onShowView("chat")}
                      onCount={(count) => {
                        const counts = props.counts;
                        const known = counts && counts.botId === bot().id ? counts.skills : null;
                        props.onReportCount(bot().id, "skills", count);
                        // One more skill in use may be a new one, with its starter kit.
                        if (known !== null && count > known) props.onRefreshKitCounts(bot().id);
                      }}
                      onOpenView={(view) => {
                        props.onRefreshKitCounts(bot().id);
                        if (view === "spaces") props.onSpaces();
                        else props.onShowView(view);
                      }}
                    />
                  )}
                </Keyed>
              </Match>
              <Match when={botView() === "chat"}>
                <div class="stage-main">
                  <Show when={bot().threadSourceMessageId ? props.threadSource : undefined}>
                    {(source) => (
                      <ThreadOrigin
                        thread={bot()}
                        sourceName={source().name}
                        sourceMessage={source().message}
                        onSource={(botId, messageId) => props.onThreadSource?.(botId, messageId)}
                      />
                    )}
                  </Show>
                  <Switch>
                    <Match when={props.chatFailed}>
                      <div class="chat-load-error" role="alert">
                        <p>Couldn’t load this chat.</p>
                        <button class="btn quiet" type="button" onClick={() => props.onRetryChat()}>
                          Try again
                        </button>
                      </div>
                    </Match>
                    <Match
                      when={props.chat && hasConversation(props.chat) ? props.chat : undefined}
                    >
                      {(chat) => (
                        <ChatDocuments
                          scope={bot().id}
                          spaceId={(props.parent ?? bot()).templateSpaceId}
                          changes={props.spaceChanges}
                          onOpenPage={props.onOpenPage}
                        >
                          <ChatThread
                            bot={
                              bot().threadSourceMessageId && props.parent
                                ? { ...bot(), name: props.parent.name }
                                : bot()
                            }
                            chat={chat()}
                            // Without a model nothing could answer yet: the question waits.
                            // An archived task reads only: none of its cards send until restored.
                            onAnswer={
                              props.system?.modelConnected && !archived()
                                ? (messageId, blockId, answer) =>
                                    props.onAnswer(messageId, blockId, answer)
                                : undefined
                            }
                            onMarketingResponse={
                              props.system?.modelConnected && !archived()
                                ? props.onMarketingResponse
                                : undefined
                            }
                            // The chat's own bot signs in; a chat with no computer offers no chips.
                            onConnectApp={
                              props.onConnectApp && chat().computer !== "unavailable"
                                ? (appId) => props.onConnectApp?.(bot().id, appId)
                                : undefined
                            }
                            onOpenApp={props.onOpenApp}
                            onAppResponse={
                              (props.system?.modelConnected || chat().control.signIn) && !archived()
                                ? props.onAppResponse
                                : undefined
                            }
                            // Nothing sends while a run is under way: Try again waits with the composer.
                            onRetryResearch={
                              props.system?.modelConnected && !isRunActive(chat()) && !archived()
                                ? props.onRetryResearch
                                : undefined
                            }
                            revealIntro={props.revealIntro === bot().id}
                            onIntroRevealed={() => props.onIntroRevealed()}
                            onReplyInThread={props.onReplyInThread}
                            threadForMessage={props.threadForMessage}
                            focusMessageId={props.focusMessageId}
                          />
                        </ChatDocuments>
                      )}
                    </Match>
                  </Switch>
                </div>
                <div class="chat-compose-dock" data-waiting={waiting() || undefined}>
                  <Show
                    when={
                      props.connectionRequest?.botId === bot().id
                        ? props.connectionRequest
                        : undefined
                    }
                  >
                    {(request) => (
                      <Keyed by={() => request().id}>
                        {() => (
                          <ConnectionReview
                            bot={props.parent ?? bot()}
                            providers={props.system?.connections?.providers ?? []}
                            request={request()}
                            onReturn={() => props.onConnectionReturn?.()}
                          />
                        )}
                      </Keyed>
                    )}
                  </Show>
                  <Show when={props.setupRequest}>
                    {(request) => (
                      <div class="cmo-setup-send" role="status">
                        <span>
                          {request().phase === "sending"
                            ? "Saving product setup…"
                            : "Bot created. Setup couldn’t be confirmed."}
                        </span>
                        <Show when={request().phase === "failed"}>
                          <button type="button" class="text-btn" onClick={() => request().retry()}>
                            Retry setup
                          </button>
                        </Show>
                      </div>
                    )}
                  </Show>
                  <Show when={cmo() && cmoReady(cmo()!) ? cmo() : undefined}>
                    {(root) => (
                      <Keyed by={() => root().id}>
                        {() => (
                          <CmoWorkControls
                            botId={root().id}
                            epoch={props.ledgerEpoch?.(root().id)}
                            request={props.workControlsRequest}
                            onRequestHandled={props.onWorkControlsShown}
                            intent={marketingIdentity(props.chat?.messages).setupIntent}
                            modelConnected={props.system?.modelConnected ?? false}
                            onOpenConnections={
                              props.onOpenConnections
                                ? (provider) =>
                                    props.onOpenConnections?.(root().id, provider, "chat")
                                : undefined
                            }
                            onOpenComputer={props.onOpenComputer}
                            onOpenPlans={props.onPlans}
                          />
                        )}
                      </Keyed>
                    )}
                  </Show>
                  <Show when={!props.parent && !bot().parentBotId}>
                    <Keyed by={() => bot().id}>
                      {() => <CodingWorkflow botId={bot().id} compact />}
                    </Keyed>
                  </Show>
                  {/* A bot just created has its introduction on the way, not starters. */}
                  <Show
                    when={
                      !props.chatFailed &&
                      !bot().threadSourceMessageId &&
                      !archived() &&
                      (props.chat ? !hasConversation(props.chat) : props.revealIntro !== bot().id)
                    }
                  >
                    <ChatStarters
                      templateId={(props.parent ?? bot()).templateId}
                      onPick={(text) => {
                        if (!props.draftOf(bot().id)?.trim()) props.onDraft(bot().id, text);
                      }}
                    />
                  </Show>
                  {/* Documents waiting on the owner sit on the field, never over the waiting bot. */}
                  <Show when={!waiting()}>
                    <MarketingTray />
                  </Show>
                  {/* Not while the bot peeks over the field: Chat options still offers Retry. */}
                  <Show when={!waiting() && cmo() && !cmoReady(cmo()!) ? cmo() : undefined}>
                    {(root) => (
                      <Keyed by={() => root().id}>
                        {() => (
                          <CmoSetupBar
                            bot={root()}
                            onRetry={(botId) => props.onRetryTemplateSetup(botId)}
                          />
                        )}
                      </Keyed>
                    )}
                  </Show>
                  <Keyed by={() => bot().id}>
                    {(botId) => (
                      <MessageComposer
                        botName={
                          bot().threadSourceMessageId
                            ? (props.parent?.name ?? bot().name)
                            : bot().name
                        }
                        value={props.draftOf(botId) ?? ""}
                        onChange={(value) => props.onDraft(botId, value)}
                        placeholder={
                          bot().threadSourceMessageId
                            ? "Reply in thread…"
                            : props.composerPlaceholder
                        }
                        modelConnected={props.system?.modelConnected ?? false}
                        running={props.chat ? isRunActive(props.chat) : false}
                        disabled={!props.chat || props.chatFailed}
                        locked={props.locked}
                        archived={archived()}
                        onRestore={() => void props.onRestore(botId)}
                        onPlans={() => props.onPlans()}
                        onSend={() => props.onSend()}
                        onStop={() => props.onStop()}
                        stopPhase={props.stopPhase}
                        pending={props.pendingSend}
                        onVoiceSend={(text) => props.onVoiceSend(text)}
                        reply={props.voiceReply}
                        onSkills={() => props.onSkills()}
                        onConnectApps={() => props.onConnectApps()}
                        onSubTask={props.onSubTask}
                        subTaskBusy={props.subTaskBusy}
                        settings={props.composerSettingsOf(botId)}
                        onSettings={(patch) => props.onComposerSettings(botId, patch)}
                        models={props.system?.models ?? []}
                        contextTokens={
                          props.chat ? latestContextTokens(props.chat.messages) : undefined
                        }
                        // Start work needs the pages its setup creates.
                        workflows={cmo() && cmoReady(cmo()!) ? CMO_WORKFLOWS : undefined}
                        // While the loaded chat waits for its first message, the bot peeks over the field.
                        mascot={
                          <ComposerMascot
                            art={botArt(bot())}
                            heard={props.draftOf(botId) ?? ""}
                            waiting={waiting()}
                          />
                        }
                      />
                    )}
                  </Keyed>
                </div>
              </Match>
            </Switch>
          </main>
        </MarketingReviewProvider>
      )}
    </Show>
  );
}
