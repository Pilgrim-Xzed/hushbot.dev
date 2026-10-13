import type { MarketingFeed } from "@hush/contracts";
import { createMemo, createUniqueId, For, Show } from "solid-js";
import { weekStory } from "./lib/cmo-results";
import { effectiveTimeZone } from "./lib/time-zone";

type WeekCardProps = {
  /** The ledger's read: the stored weekly review and the plan it set. */
  feed: Pick<MarketingFeed, "review" | "plan"> | null | undefined;
  now: Date;
  /** Opens the Results page the review was written to; without it the card offers no Open Results. */
  onOpenResults?: ((pageId: string) => void) | undefined;
};

/**
 * This week (A§2.8): what the CMO's weekly review found in last week's
 * numbers, the experiment it judged, what it learned, and the plan it set
 * for this week: posts per channel, topics and this week's X experiment.
 * One card, drawn the same under the Autopilot card in the Feed and atop
 * Space › Results. Hidden until the first review, and when the stored review
 * does not parse. Every number is one the review measured; a channel shows
 * only the figures it has.
 */
export function WeekCard(props: WeekCardProps) {
  const id = createUniqueId();
  const story = createMemo(() =>
    weekStory(props.feed, { now: props.now, timeZone: effectiveTimeZone() }),
  );
  return (
    <Show when={story()}>
      {(week) => (
        <section
          class="week-card"
          aria-labelledby={id}
          data-current={week().current ? "" : undefined}
        >
          <header class="week-card-head">
            <h3 id={id}>
              {week().title}
              <span class="week-card-range"> · review of {week().range}</span>
            </h3>
            <Show when={props.onOpenResults ? week().pageId : null}>
              {(pageId) => (
                <button
                  type="button"
                  class="btn quiet"
                  onClick={() => props.onOpenResults?.(pageId())}
                >
                  Open Results
                </button>
              )}
            </Show>
          </header>
          <Show when={week().channels.length > 0}>
            <ul class="week-card-channels" aria-label="Last week by channel">
              <For each={week().channels}>
                {(line) => (
                  <li data-channel={line.channel}>
                    <span class="week-card-channel">{line.name}</span>{" "}
                    <span class="week-card-out">{line.out}</span>
                    <Show when={line.facts.length > 0}>
                      <span class="week-card-facts">
                        <span class="week-card-sep" aria-hidden="true">
                          {" · "}
                        </span>
                        {line.facts.join(" · ")}
                      </span>
                    </Show>
                  </li>
                )}
              </For>
            </ul>
          </Show>
          <dl class="week-card-lines">
            <Show when={week().tried}>
              {(tried) => (
                <div>
                  <dt>Tried</dt>
                  <dd>
                    {tried().change} — <strong>{tried().verdict}</strong>
                    {tried().rates ? `, ${tried().rates}` : ""}
                  </dd>
                </div>
              )}
            </Show>
            <div>
              <dt>Learned</dt>
              <dd>{week().learned}</dd>
            </div>
            <Show when={week().running}>
              {(running) => (
                <div>
                  <dt>Now</dt>
                  <dd>{running()}</dd>
                </div>
              )}
            </Show>
            <Show when={week().plan}>
              {(plan) => (
                <div>
                  <dt>Plan</dt>
                  <dd>{plan()}</dd>
                </div>
              )}
            </Show>
          </dl>
          <Show when={week().ask}>
            {(ask) => (
              <p class="week-card-ask">
                <span>Your CMO suggests:</span> {ask()}
              </p>
            )}
          </Show>
        </section>
      )}
    </Show>
  );
}
