import type { Bot, ChatPreview, Me, SystemStatus } from "@hush/contracts";
import { Match, Show, Switch } from "solid-js";
import { ChatStarters } from "./ChatStarters";
import type { AnswerQuestion } from "./ChatThread";
import { ChatThread } from "./ChatThread";
import { ChatWallpaper } from "./ChatWallpaper";
import { ComposerMascot } from "./ComposerMascot";
import { Dashboard } from "./Dashboard";
import { botArt } from "./lib/bot-identity";
import { hasConversation, isRunActive } from "./lib/chat-state";
import { Keyed } from "./lib/solid";
import type { StageView, ViewCounts } from "./lib/types";
import type { BotChat } from "./lib/workspace-store";
import { MessageComposer } from "./MessageComposer";
import { ScheduleView } from "./ScheduleView";
import { SkillsView } from "./SkillsView";

/** The selected bot's schedule and skill counts; null while unknown. */
export type SelectionCounts = { botId: string } & ViewCounts;

type WorkspaceStageProps = {
  me: Me;
  bot: Bot | undefined;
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
  onRetryChat: () => void;
  onSend: () => Promise<void>;
  onVoiceSend: (text: string) => Promise<void>;
  onAnswer: AnswerQuestion;
  /** The bot created moments ago here, whose introduction is still to arrive. */
  revealIntro: string | undefined;
  onIntroRevealed: () => void;
  onStop: () => void;
  onSkills: () => void;
  onConnectApps: () => void;
  onOpenBot: (botId: string) => void;
  onCreateBot: () => void;
};

/** The stage: the selected bot's schedule, skills or chat, or the overview without one. */
export function WorkspaceStage(props: WorkspaceStageProps) {
  const waiting = () => !props.chatFailed && props.chat !== null && !hasConversation(props.chat);

  return (
    <main class={props.bot ? "stage workspace-stage" : "stage dashboard-stage"}>
      <Switch
        fallback={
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
        }
      >
        <Match when={props.stageView === "schedule" ? props.bot : undefined}>
          {(bot) => (
            <Keyed by={() => bot().id}>
              {() => (
                <ScheduleView
                  bot={bot()}
                  locked={props.locked}
                  onPlans={() => props.onPlans()}
                  onCount={(count) => props.onReportCount(bot().id, "schedules", count)}
                />
              )}
            </Keyed>
          )}
        </Match>
        <Match when={props.stageView === "skills" ? props.bot : undefined}>
          {(bot) => (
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
          )}
        </Match>
        <Match when={props.bot}>
          {(bot) => (
            <>
              <ChatWallpaper />
              <div class="stage-main">
                <Switch>
                  <Match when={props.chatFailed}>
                    <div class="chat-load-error" role="alert">
                      <p>Couldn’t load this chat.</p>
                      <button class="btn quiet" type="button" onClick={() => props.onRetryChat()}>
                        Try again
                      </button>
                    </div>
                  </Match>
                  <Match when={props.chat && hasConversation(props.chat) ? props.chat : undefined}>
                    {(chat) => (
                      <ChatThread
                        bot={bot()}
                        chat={chat()}
                        // Without a model nothing could answer yet: the question waits.
                        onAnswer={
                          props.system?.modelConnected
                            ? (messageId, blockId, answer) =>
                                props.onAnswer(messageId, blockId, answer)
                            : undefined
                        }
                        revealIntro={props.revealIntro === bot().id}
                        onIntroRevealed={() => props.onIntroRevealed()}
                      />
                    )}
                  </Match>
                </Switch>
              </div>
              <div class="chat-compose-dock" data-waiting={waiting() || undefined}>
                {/* A bot just created has its introduction on the way, not starters. */}
                <Show
                  when={
                    !props.chatFailed &&
                    (props.chat ? !hasConversation(props.chat) : props.revealIntro !== bot().id)
                  }
                >
                  <ChatStarters
                    onPick={(text) => {
                      if (!props.draftOf(bot().id)?.trim()) props.onDraft(bot().id, text);
                    }}
                  />
                </Show>
                <Keyed by={() => bot().id}>
                  {(botId) => (
                    <MessageComposer
                      botName={bot().name}
                      value={props.draftOf(botId) ?? ""}
                      onChange={(value) => props.onDraft(botId, value)}
                      modelConnected={props.system?.modelConnected ?? false}
                      running={props.chat ? isRunActive(props.chat) : false}
                      disabled={!props.chat || props.chatFailed}
                      locked={props.locked}
                      onPlans={() => props.onPlans()}
                      onSend={() => props.onSend()}
                      onStop={() => props.onStop()}
                      onVoiceSend={(text) => props.onVoiceSend(text)}
                      reply={props.voiceReply}
                      onSkills={() => props.onSkills()}
                      onConnectApps={() => props.onConnectApps()}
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
            </>
          )}
        </Match>
      </Switch>
    </main>
  );
}
