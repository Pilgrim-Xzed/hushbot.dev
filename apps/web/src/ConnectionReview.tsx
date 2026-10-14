import type { Bot, ConnectionProvider } from "@hush/contracts";
import { connectionProviderLabel } from "@hush/contracts";
import { createEffect, on, onCleanup } from "solid-js";
import { ConnectionsView } from "./ConnectionsView";
import { useMarketingReview } from "./MarketingReview";

export type ConnectionReviewRequest = {
  id: number;
  botId: string;
  provider?: ConnectionProvider | undefined;
  returnTo: "chat" | "feed";
};

/** Account permissions required by a task stay beside that task's conversation. */
export function ConnectionReview(props: {
  bot: Bot;
  providers: readonly ConnectionProvider[];
  request: ConnectionReviewRequest;
  onReturn: () => void;
}) {
  const review = useMarketingReview();
  const id = `connection:${props.bot.id}:${props.request.id}`;
  let trigger!: HTMLButtonElement;
  let disposed = false;
  const name = () =>
    props.request.provider ? connectionProviderLabel(props.request.provider) : "Publishing account";
  const open = () => {
    if (disposed || !trigger?.isConnected) return;
    review?.open({
      id,
      title: name(),
      eyebrow: "Publishing access",
      closeLabel: "Close connection",
      size: "panel",
      trigger,
      content: () => (
        <div class="connection-review">
          <ConnectionsView
            bot={props.bot}
            providers={props.providers}
            provider={props.request.provider}
            onReturn={() => {
              review.close(id);
              props.onReturn();
            }}
          />
        </div>
      ),
    });
  };
  createEffect(
    on(
      () => props.request.id,
      () => queueMicrotask(open),
    ),
  );
  onCleanup(() => {
    disposed = true;
    review?.close(id);
  });
  return (
    <div class="cmo-work-entry">
      <button
        ref={trigger}
        class="text-btn"
        type="button"
        aria-expanded={review?.activeId() === id}
        onClick={open}
      >
        Connect {name()}
      </button>
    </div>
  );
}
