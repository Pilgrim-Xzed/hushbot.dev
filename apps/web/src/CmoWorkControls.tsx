import type {
  AutopilotView,
  CmoSetupIntent,
  ConnectionProvider,
  Destination,
} from "@hush/contracts";
import { createEffect, createSignal, on, onCleanup, Show } from "solid-js";
import { AutopilotCard } from "./AutopilotCard";
import { autopilotLive } from "./lib/autopilot";
import { rpc } from "./lib/rpc";
import { createEventListener } from "./lib/solid";
import { useMarketingReview } from "./MarketingReview";
import { SeoWorkflow } from "./SeoWorkflow";
import "./cmo-work-controls.css";

/** The same server-backed controls as the Feed, opened beside the conversation. */
export function CmoWorkControls(props: {
  botId: string;
  epoch?: number | undefined;
  request?: number | undefined;
  onRequestHandled?: (() => void) | undefined;
  intent?: CmoSetupIntent | undefined;
  modelConnected: boolean;
  onOpenConnections?: ((provider?: ConnectionProvider) => void) | undefined;
  onOpenComputer?: (() => void) | undefined;
  onOpenPlans: () => void;
}) {
  const review = useMarketingReview();
  const [view, setView] = createSignal<AutopilotView | null>(null);
  const [destinations, setDestinations] = createSignal<readonly Destination[]>([]);
  const [loading, setLoading] = createSignal(true);
  const [now, setNow] = createSignal(new Date());
  let disposed = false;
  let generation = 0;
  const reload = async () => {
    const current = ++generation;
    try {
      const loaded = await rpc.autopilot.get({ botId: props.botId });
      if (!disposed && generation === current) {
        setView(loaded);
        setNow(new Date());
      }
    } catch {
      /* Retain the last confirmed state; never invent an enabled mode. */
    } finally {
      if (!disposed && generation === current) setLoading(false);
    }
  };
  const placeView = (next: AutopilotView) => {
    generation += 1;
    setView(next);
    setLoading(false);
    setNow(new Date());
  };
  const readDestinations = async () => {
    try {
      const loaded = await rpc.connections.list({ botId: props.botId });
      if (!disposed) setDestinations(loaded.destinations);
    } catch {
      /* Missing account metadata cannot imply a publishing destination. */
    }
  };
  createEffect(
    on(
      () => props.epoch,
      () => void reload(),
    ),
  );
  createEventListener(window, "focus", () => void reload());
  const id = `work-controls:${props.botId}`;
  let trigger!: HTMLButtonElement;
  const setupPending = (current: AutopilotView) =>
    current.work?.setupPending ?? props.intent === "autopilot";
  const label = () => {
    const current = view();
    if (!current) return loading() ? "Loading work status…" : "Work controls";
    if (current.settings.workPausedAt) return "All work paused";
    if (!props.modelConnected) return "Model disconnected";
    if (current.blocked.length) return "Needs attention";
    if ((current.work?.enabledSchedules ?? 0) > 0) return "Autopilot on";
    if (current.settings.pausedAt) return "Publishing paused";
    if (current.rows.some((row) => ["reconnect", "paused", "ended"].includes(row.state)))
      return "Needs attention";
    if (autopilotLive(current)) return "Autopilot on";
    if (setupPending(current)) return "Autopilot · Setting up";
    return props.intent === "autopilot" ? "Recurring work off" : "Prepare for review";
  };
  const content = () => (
    <div class="cmo-work-panel">
      <Show
        when={view()}
        fallback={
          <div class="cmo-work-unavailable">
            <p role="status">{loading() ? "Loading controls…" : "Couldn’t load controls."}</p>
            <button type="button" class="btn quiet" onClick={() => void reload()}>
              Try again
            </button>
          </div>
        }
      >
        {(view) => (
          <>
            <Show
              when={
                setupPending(view()) &&
                !autopilotLive(view()) &&
                !view().work?.enabledSchedules &&
                !view().settings.workPausedAt
              }
            >
              <p class="cmo-work-setup">Preparing your product brief and work schedule.</p>
            </Show>
            <AutopilotCard
              botId={props.botId}
              view={view()}
              now={now()}
              modelConnected={props.modelConnected}
              destinations={destinations()}
              onView={placeView}
              onOpenConnections={props.onOpenConnections}
              onOpenComputer={props.onOpenComputer}
              onOpenPlans={props.onOpenPlans}
            />
          </>
        )}
      </Show>
    </div>
  );
  const open = () => {
    if (disposed || !trigger?.isConnected || !review) return false;
    void reload();
    void readDestinations();
    review?.open({
      id,
      title: "Work controls",
      eyebrow: "CMO",
      closeLabel: "Close work controls",
      size: "panel",
      trigger,
      content,
    });
    return true;
  };
  createEffect(
    on(
      () => props.request,
      (request) => {
        if (request) {
          queueMicrotask(() => {
            if (open()) props.onRequestHandled?.();
          });
        }
      },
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
        type="button"
        class="text-btn"
        aria-label={`Work controls: ${label()}`}
        aria-expanded={review?.activeId() === id}
        onClick={open}
      >
        <span class="cmo-work-dot" aria-hidden="true" />
        {label()}
        <span aria-hidden="true">↗</span>
      </button>
      <SeoWorkflow botId={props.botId} epoch={props.epoch} />
    </div>
  );
}
