import type { Bot, Channel, TeamMember, TeamSummary } from "@hush/contracts";
import { CHANNEL_NAME_MAX_LENGTH, ChannelNameInput } from "@hush/contracts";
import { createSignal, createUniqueId, For, onCleanup, Show } from "solid-js";
import { rpc } from "./lib/rpc";
import { createModalDialog } from "./lib/solid";

type CreateChannelDialogProps = {
  team: TeamSummary;
  members: readonly TeamMember[];
  bots: readonly Bot[];
  onCreated: (channel: Channel) => void;
  onClose: () => void;
};

/** Membership choices come from the selected workspace, never another bot list. */
export function CreateChannelDialog(props: CreateChannelDialogProps) {
  const id = createUniqueId();
  const [name, setName] = createSignal("");
  const [visibility, setVisibility] = createSignal<"public" | "private">("public");
  const [memberIds, setMemberIds] = createSignal<string[]>([]);
  const [botIds, setBotIds] = createSignal<string[]>([]);
  const [busy, setBusy] = createSignal(false);
  const [failed, setFailed] = createSignal(false);
  let dialog: HTMLDialogElement | undefined;
  let nameInput: HTMLInputElement | undefined;
  let disposed = false;
  onCleanup(() => {
    disposed = true;
  });
  createModalDialog(() => dialog, {
    open: () => true,
    onRequestClose: () => {
      if (!busy()) props.onClose();
    },
    initialFocus: () => nameInput,
  });
  const validName = () => ChannelNameInput.safeParse(name()).success;
  const toggle = (values: string[], value: string, checked: boolean) =>
    checked ? [...values, value] : values.filter((item) => item !== value);
  const create = async (event: SubmitEvent) => {
    event.preventDefault();
    if (busy() || !validName()) return;
    setBusy(true);
    setFailed(false);
    try {
      const { channel } = await rpc.channels.create({
        teamId: props.team.id,
        name: name().trim(),
        visibility: visibility(),
        memberIds: visibility() === "private" ? memberIds() : [],
        botIds: botIds(),
      });
      if (!disposed) props.onCreated(channel);
    } catch {
      if (!disposed) setFailed(true);
    } finally {
      if (!disposed) setBusy(false);
    }
  };
  return (
    <dialog ref={dialog} class="channel-create" aria-labelledby={`${id}-title`}>
      <form onSubmit={create}>
        <header class="channel-create-head">
          <h2 id={`${id}-title`}>Create a channel</h2>
          <button
            type="button"
            class="channel-icon-button"
            aria-label="Close"
            disabled={busy()}
            onClick={() => props.onClose()}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="m6 6 12 12M6 18 18 6" />
            </svg>
          </button>
        </header>
        <div class="channel-field">
          <label for={`${id}-name`}>Channel name</label>
          <input
            ref={nameInput}
            id={`${id}-name`}
            value={name()}
            maxLength={CHANNEL_NAME_MAX_LENGTH}
            required
            placeholder="e.g. project-notes"
            autocomplete="off"
            disabled={busy()}
            aria-describedby={`${id}-name-help`}
            onInput={(event) => setName(event.currentTarget.value.toLowerCase())}
          />
          <small id={`${id}-name-help`}>Lowercase letters, numbers, and hyphens.</small>
        </div>
        <fieldset class="channel-visibility" disabled={busy()}>
          <legend>Visibility</legend>
          <label>
            <input
              type="radio"
              name={`${id}-visibility`}
              value="public"
              checked={visibility() === "public"}
              onChange={() => setVisibility("public")}
            />
            <span>
              <strong>Public</strong>
              <small>Everyone in {props.team.name}</small>
            </span>
          </label>
          <label>
            <input
              type="radio"
              name={`${id}-visibility`}
              value="private"
              checked={visibility() === "private"}
              onChange={() => setVisibility("private")}
            />
            <span>
              <strong>Private</strong>
              <small>Only selected members and bots</small>
            </span>
          </label>
        </fieldset>
        <Show when={visibility() === "private"}>
          <fieldset class="channel-picks" disabled={busy()}>
            <legend>Members</legend>
            <For each={props.members}>
              {(member, index) => (
                <label>
                  <input
                    type="checkbox"
                    checked={member.isYou || memberIds().includes(member.id)}
                    disabled={member.isYou || busy()}
                    onChange={(event) =>
                      setMemberIds((current) =>
                        toggle(current, member.id, event.currentTarget.checked),
                      )
                    }
                  />
                  <span>
                    {member.isYou
                      ? "You"
                      : member.role === "owner"
                        ? "Owner"
                        : `Member ${index() + 1}`}
                  </span>
                </label>
              )}
            </For>
          </fieldset>
        </Show>
        <Show when={props.bots.length > 0}>
          <fieldset class="channel-picks" disabled={busy()}>
            <legend>
              Bots <span>Optional</span>
            </legend>
            <For each={props.bots}>
              {(bot) => (
                <label>
                  <input
                    type="checkbox"
                    checked={botIds().includes(bot.id)}
                    onChange={(event) =>
                      setBotIds((current) => toggle(current, bot.id, event.currentTarget.checked))
                    }
                  />
                  <span>{bot.name}</span>
                </label>
              )}
            </For>
          </fieldset>
        </Show>
        <Show when={failed()}>
          <p class="channel-error" role="alert">
            Couldn’t create the channel. Check the name and try again.
          </p>
        </Show>
        <footer class="channel-create-actions">
          <button type="button" class="btn quiet" disabled={busy()} onClick={() => props.onClose()}>
            Cancel
          </button>
          <button type="submit" class="btn" disabled={busy() || !validName()}>
            {busy() ? "Creating…" : "Create channel"}
          </button>
        </footer>
      </form>
    </dialog>
  );
}
