import type { Bot } from "@hush/contracts";
import { createSignal, createUniqueId, Show } from "solid-js";
import { ResourceIcon } from "./resource-ui";

export type CmoSpaceEntryProps = {
  /** The root CMO: its task sessions share the same Space. */
  bot: Bot;
  onOpen: (spaceId: string) => void;
  /** Runs the template setup again; resolves with the saved bot. */
  onRetry: (botId: string) => Promise<Bot>;
};

/** True once the CMO's pages exist; until then it can't present documents. */
export function cmoReady(bot: Bot): boolean {
  return bot.templateSetup === "ready" && !!bot.templateSpaceId;
}

/** Runs a CMO's template setup again, one call at a time. */
function createSetupRetry(props: Pick<CmoSpaceEntryProps, "bot" | "onRetry">) {
  const [saving, setSaving] = createSignal(false);
  const [failed, setFailed] = createSignal(false);
  const retry = async () => {
    if (saving()) return;
    setSaving(true);
    setFailed(false);
    try {
      setFailed(!cmoReady(await props.onRetry(props.bot.id)));
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  };
  return { saving, failed, retry };
}

/** The CMO's marketing Space in Chat options, or a retry while its setup is unfinished. */
export function CmoSpaceEntry(props: CmoSpaceEntryProps) {
  const { saving, failed, retry: runRetry } = createSetupRetry(props);
  const copyId = createUniqueId();
  let control: HTMLButtonElement | undefined;
  const spaceId = () => (cmoReady(props.bot) ? props.bot.templateSpaceId : undefined);

  const retry = async () => {
    await runRetry();
    // Disabling Retry dropped focus; it lands on whichever control the row shows now.
    if (document.activeElement === document.body) control?.focus();
  };

  return (
    <Show
      when={spaceId()}
      fallback={
        <div class="agent-resources-entry">
          <FolderGlyph />
          <span id={copyId}>
            Marketing
            <Show when={failed()} fallback={<small>Setup incomplete</small>}>
              <small role="alert">Couldn’t finish setup.</small>
            </Show>
          </span>
          <button
            ref={control}
            type="button"
            class="agent-computer-allow"
            aria-describedby={copyId}
            disabled={saving()}
            onClick={() => void retry()}
          >
            {saving() ? "Setting up…" : "Retry"}
          </button>
        </div>
      }
    >
      {(spaceId) => (
        <button
          ref={control}
          type="button"
          class="agent-resources-entry"
          aria-label="Open marketing space"
          aria-description="Brief · Campaign · Results"
          onClick={() => props.onOpen(spaceId())}
        >
          <FolderGlyph />
          <span>
            Marketing<small>Brief · Campaign · Results</small>
          </span>
          <ResourceIcon kind="arrow" />
        </button>
      )}
    </Show>
  );
}

/**
 * On the composer while a CMO's setup is unfinished, since until then it can't
 * present documents. Leaves on its own once setup succeeds.
 */
export function CmoSetupBar(props: Pick<CmoSpaceEntryProps, "bot" | "onRetry">) {
  const { saving, failed, retry: runRetry } = createSetupRetry(props);
  let root: HTMLElement | undefined;
  let control: HTMLButtonElement | undefined;
  const retry = async () => {
    // The bar leaves once setup succeeds, so find the field first.
    const field = root
      ?.closest(".chat-compose-dock")
      ?.querySelector<HTMLElement>(".message-composer-input");
    await runRetry();
    // Disabling Retry dropped focus: back to Retry, or to the field once the bar is gone.
    if (document.activeElement !== document.body) return;
    (control?.isConnected ? control : field)?.focus({ preventScroll: true });
  };
  return (
    <section ref={root} class="marketing-tray" aria-label="Marketing setup">
      <div class="marketing-tray-item" data-state="retry">
        <span class="marketing-tray-open">
          <FolderGlyph />
          <span class="marketing-tray-title">Marketing</span>
          <span class="marketing-tray-status" role={failed() ? "alert" : undefined}>
            {failed() ? "Couldn’t finish setup." : "Setup incomplete"}
          </span>
        </span>
        <button
          ref={control}
          type="button"
          class="text-btn marketing-tray-retry"
          disabled={saving()}
          onClick={() => void retry()}
        >
          {saving() ? "Setting up…" : "Retry"}
        </button>
      </div>
    </section>
  );
}

function FolderGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M3 7V5h6l2 2h10v13H3V7Z" />
    </svg>
  );
}
